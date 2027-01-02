import {
  autoChatSessionKey,
  findChatMentions,
  normalizeChatText,
  nextScheduledLine,
  planAutoChatSend,
  recordAutoChatMentions,
  recordAutoChatReply,
  recordAutoChatSend,
  type AutoChatMention,
  type AutoChatSource,
  type AutoChatState,
  type ChatObservation,
} from '@kick-tracker/core';
import type { ChatReplyTarget } from '../shared/chat.js';
import type { ChatChannelInfo, ChatHistoryLine, ChatSendOutcome } from './kickChat.js';

/** Wait this long after a refused message before trying that channel again. */
const FAILURE_BACKOFF_MS = 2 * 60_000;
const OFFLINE_RECHECK_MS = 60_000;
const MAX_OBSERVATIONS = 1000;

export interface AutoChatActions {
  fetchChatChannel(slug: string): Promise<ChatChannelInfo | null>;
  fetchChatHistory(channelId: number): Promise<ChatHistoryLine[]>;
  sendChatMessage(
    chatroomId: number,
    text: string,
    replyTo?: ChatReplyTarget,
  ): Promise<ChatSendOutcome>;
}

export interface AutoChatRunInput {
  autoChat: AutoChatState;
  /** Channel the background player is on, used when no channels are listed. */
  watchedSlug: string | null;
  /** The signed-in Kick username, used to spot pings. */
  myUsername: string | null;
  nowMs: number;
}

export interface AutoChatRunResult {
  autoChat: AutoChatState;
  /** One line for the Settings page, or null while switched off. */
  status: string | null;
  error?: string;
  /** Pings found during this step, already added to `autoChat`. */
  newMentions?: AutoChatMention[];
}

export interface AutoChatRunner {
  /** Scheduled step: sends at most one line. */
  tick(input: AutoChatRunInput): Promise<AutoChatRunResult>;
  /** The "send one now" button: skips the schedule and the live check. */
  sendNow(input: AutoChatRunInput): Promise<AutoChatRunResult>;
  /** A line the user wrote (in the app or from the phone), sent to one channel. */
  reply(
    input: AutoChatRunInput,
    reply: {
      channelSlug: string;
      text: string;
      mentionId: string | null;
      replyTo?: ChatReplyTarget;
    },
  ): Promise<AutoChatRunResult>;
}

interface ChannelTracker {
  startedAtMs: number;
  retryAfterMs: number;
  retryReason: string;
  channelId: number | null;
  lines: Map<string, ChatObservation>;
}

function targetSlugs({ autoChat, watchedSlug }: AutoChatRunInput): string[] {
  if (autoChat.config.channels.length > 0) return autoChat.config.channels;
  return watchedSlug ? [watchedSlug.toLowerCase()] : [];
}

/** Decide, send and account for the auto-chat lines of one Kick account. */
export function createAutoChatRunner(actions: AutoChatActions): AutoChatRunner {
  const trackers = new Map<string, ChannelTracker>();
  /** Lines Kick refused, by normalized text, with the reason. Editing a line clears it. */
  const refused = new Map<string, { text: string; reason: string }>();

  function refusedNote(config: AutoChatRunInput['autoChat']['config']): string | null {
    const current = new Set(config.messages.map(normalizeChatText));
    for (const key of refused.keys()) {
      if (!current.has(key)) refused.delete(key);
    }
    const first = refused.values().next().value;
    if (!first) return null;
    const more = refused.size > 1 ? ` (+${refused.size - 1} more)` : '';
    return `skipping "${first.text}"${more}: ${first.reason}, edit that message.`;
  }

  async function readChat(
    slug: string,
    tracker: ChannelTracker,
    nowMs: number,
  ): Promise<ChatHistoryLine[]> {
    tracker.channelId ??= (await actions.fetchChatChannel(slug))?.channelId ?? null;
    if (tracker.channelId === null) return [];
    const history = await actions.fetchChatHistory(tracker.channelId);
    for (const { id, at, sender, text } of history) {
      if (!tracker.lines.has(id)) tracker.lines.set(id, { at: Math.min(at, nowMs), sender, text });
    }
    for (const id of tracker.lines.keys()) {
      if (tracker.lines.size <= MAX_OBSERVATIONS) break;
      tracker.lines.delete(id);
    }
    return history;
  }

  function sent(
    input: AutoChatRunInput,
    slug: string,
    text: string,
    source: Exclude<AutoChatSource, 'reply'>,
  ): AutoChatRunResult {
    return {
      autoChat: recordAutoChatSend(input.autoChat, {
        atIso: new Date(input.nowMs).toISOString(),
        channelSlug: slug,
        sessionKey: autoChatSessionKey(slug, input.nowMs) ?? '',
        text,
        source,
      }),
      status: `${slug}: sent "${text}".`,
    };
  }

  return {
    async tick(rawInput) {
      const { nowMs } = rawInput;
      const { config } = rawInput.autoChat;
      if (!config.enabled) {
        trackers.clear();
        return { autoChat: rawInput.autoChat, status: null };
      }
      const targets = targetSlugs(rawInput);
      for (const slug of trackers.keys()) {
        if (!targets.includes(slug)) trackers.delete(slug);
      }
      if (targets.length === 0) {
        return {
          autoChat: rawInput.autoChat,
          status: 'Waiting: no channel is listed and the app is not watching one.',
        };
      }

      // Read every chat first: pings are caught even while sending is paused.
      let autoChat = rawInput.autoChat;
      const newMentions: AutoChatMention[] = [];
      for (const slug of targets) {
        let tracker = trackers.get(slug);
        if (!tracker) {
          tracker = {
            startedAtMs: nowMs,
            retryAfterMs: 0,
            retryReason: '',
            channelId: null,
            lines: new Map(),
          };
          trackers.set(slug, tracker);
        }
        const history = await readChat(slug, tracker, nowMs);
        if (!rawInput.myUsername) continue;
        const found = findChatMentions(history, {
          username: rawInput.myUsername,
          channelSlug: slug,
          sinceMs: tracker.startedAtMs,
        });
        const recorded = recordAutoChatMentions(autoChat, found);
        autoChat = recorded.state;
        newMentions.push(...recorded.added);
      }
      const input: AutoChatRunInput = { ...rawInput, autoChat };
      const withMentions = (result: AutoChatRunResult): AutoChatRunResult =>
        newMentions.length > 0 ? { ...result, newMentions } : result;

      const waiting: string[] = [];
      for (const slug of targets) {
        const tracker = trackers.get(slug);
        if (!tracker) continue;
        if (nowMs < tracker.retryAfterMs) {
          waiting.push(`${slug}: ${tracker.retryReason}`);
          continue;
        }

        const plan = planAutoChatSend({
          config,
          runtime: autoChat.runtime,
          nowMs,
          channelSlug: slug,
          sessionKey: autoChatSessionKey(slug, nowMs),
          sessionStartedAtMs: tracker.startedAtMs,
          observations: [...tracker.lines.values()],
          refusedLines: new Set(refused.keys()),
        });
        if (plan.action === 'idle') {
          waiting.push(`${slug}: ${plan.reason}`);
          continue;
        }

        const channel = await actions.fetchChatChannel(slug);
        let failure: { reason: string; backoffMs: number };
        if (!channel) {
          failure = {
            reason: 'could not load the channel, check the name.',
            backoffMs: FAILURE_BACKOFF_MS,
          };
        } else if (config.liveOnly && !channel.isLive) {
          failure = {
            reason: 'waiting for the stream to go live.',
            backoffMs: OFFLINE_RECHECK_MS,
          };
        } else {
          const outcome = await actions.sendChatMessage(channel.chatroomId, plan.text);
          if (outcome.ok) {
            const done = sent(input, slug, plan.text, plan.source);
            const note = refusedNote(config);
            return withMentions(note ? { ...done, status: `${done.status} · ${note}` } : done);
          }
          if (outcome.lineRefused) {
            // Retrying the same text fails forever; skip it and try the next line soon.
            refused.set(normalizeChatText(plan.text), {
              text: plan.text,
              reason: outcome.error ?? 'Kick refused it',
            });
            continue;
          }
          failure = {
            reason: `not sent, ${outcome.error ?? 'unknown error'}.`,
            backoffMs: FAILURE_BACKOFF_MS,
          };
        }
        tracker.retryAfterMs = nowMs + failure.backoffMs;
        tracker.retryReason = failure.reason;
        waiting.push(`${slug}: ${failure.reason}`);
      }
      const note = refusedNote(config);
      if (note) waiting.push(note);
      return withMentions({ autoChat, status: waiting.join(' · ') });
    },

    async sendNow(input) {
      const { autoChat } = input;
      const failed = (error: string): AutoChatRunResult => ({ autoChat, status: error, error });
      const slug = targetSlugs(input)[0];
      if (!slug) return failed('Add a channel first, or start watching one.');
      const text = nextScheduledLine(autoChat, new Set(refused.keys()));
      if (!text) return failed('Write at least one message first.');
      const channel = await actions.fetchChatChannel(slug);
      if (!channel) return failed(`${slug}: could not load the channel, check the name.`);
      const outcome = await actions.sendChatMessage(channel.chatroomId, text);
      return outcome.ok
        ? sent(input, slug, text, 'scheduled')
        : failed(`${slug}: not sent, ${outcome.error ?? 'unknown error'}.`);
    },

    async reply(input, { channelSlug, text, mentionId, replyTo }) {
      const { autoChat, nowMs } = input;
      const slug = channelSlug.trim().toLowerCase();
      const line = text.replace(/\s+/g, ' ').trim();
      const failed = (error: string): AutoChatRunResult => ({ autoChat, status: error, error });
      if (!slug) return failed('Pick a channel first.');
      if (!line) return failed('Write a message first.');
      const channel = await actions.fetchChatChannel(slug);
      if (!channel) return failed(`${slug}: could not load the channel, check the name.`);
      const outcome = replyTo
        ? await actions.sendChatMessage(channel.chatroomId, line, replyTo)
        : await actions.sendChatMessage(channel.chatroomId, line);
      if (!outcome.ok) return failed(`${slug}: not sent, ${outcome.error ?? 'unknown error'}.`);
      return {
        autoChat: recordAutoChatReply(autoChat, {
          atIso: new Date(nowMs).toISOString(),
          channelSlug: slug,
          text: line,
          mentionId,
        }),
        status: `${slug}: sent your reply.`,
      };
    },
  };
}
