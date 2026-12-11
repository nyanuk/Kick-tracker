import {
  autoChatSessionKey,
  nextScheduledLine,
  planAutoChatSend,
  recordAutoChatSend,
  type AutoChatSource,
  type AutoChatState,
  type ChatObservation,
} from '@kick-tracker/core';
import type { ChatChannelInfo, ChatHistoryLine, ChatSendOutcome } from './kickChat.js';

/** Wait this long after a refused message before trying that channel again. */
const FAILURE_BACKOFF_MS = 2 * 60_000;
const OFFLINE_RECHECK_MS = 60_000;
const MAX_OBSERVATIONS = 1000;

export interface AutoChatActions {
  fetchChatChannel(slug: string): Promise<ChatChannelInfo | null>;
  fetchChatHistory(channelId: number): Promise<ChatHistoryLine[]>;
  sendChatMessage(chatroomId: number, text: string): Promise<ChatSendOutcome>;
}

export interface AutoChatRunInput {
  autoChat: AutoChatState;
  /** Channel the background player is on, used when no channels are listed. */
  watchedSlug: string | null;
  nowMs: number;
}

export interface AutoChatRunResult {
  autoChat: AutoChatState;
  /** One line for the Settings page, or null while switched off. */
  status: string | null;
  error?: string;
}

export interface AutoChatRunner {
  /** Scheduled step: sends at most one line. */
  tick(input: AutoChatRunInput): Promise<AutoChatRunResult>;
  /** The "send one now" button: skips the schedule and the live check. */
  sendNow(input: AutoChatRunInput): Promise<AutoChatRunResult>;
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

  async function readChat(slug: string, tracker: ChannelTracker, nowMs: number): Promise<void> {
    tracker.channelId ??= (await actions.fetchChatChannel(slug))?.channelId ?? null;
    if (tracker.channelId === null) return;
    for (const { id, at, sender, text } of await actions.fetchChatHistory(tracker.channelId)) {
      if (!tracker.lines.has(id)) tracker.lines.set(id, { at: Math.min(at, nowMs), sender, text });
    }
    for (const id of tracker.lines.keys()) {
      if (tracker.lines.size <= MAX_OBSERVATIONS) break;
      tracker.lines.delete(id);
    }
  }

  function sent(
    input: AutoChatRunInput,
    slug: string,
    text: string,
    source: AutoChatSource,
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
    async tick(input) {
      const { autoChat, nowMs } = input;
      const { config } = autoChat;
      if (!config.enabled) {
        trackers.clear();
        return { autoChat, status: null };
      }
      const targets = targetSlugs(input);
      for (const slug of trackers.keys()) {
        if (!targets.includes(slug)) trackers.delete(slug);
      }
      if (targets.length === 0) {
        return {
          autoChat,
          status: 'Waiting: no channel is listed and the app is not watching one.',
        };
      }

      const waiting: string[] = [];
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
        if (nowMs < tracker.retryAfterMs) {
          waiting.push(`${slug}: ${tracker.retryReason}`);
          continue;
        }
        if (config.copycat.enabled) await readChat(slug, tracker, nowMs);

        const plan = planAutoChatSend({
          config,
          runtime: autoChat.runtime,
          nowMs,
          channelSlug: slug,
          sessionKey: autoChatSessionKey(slug, nowMs),
          sessionStartedAtMs: tracker.startedAtMs,
          observations: [...tracker.lines.values()],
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
          if (outcome.ok) return sent(input, slug, plan.text, plan.source);
          failure = {
            reason: `not sent, ${outcome.error ?? 'unknown error'}.`,
            backoffMs: FAILURE_BACKOFF_MS,
          };
        }
        tracker.retryAfterMs = nowMs + failure.backoffMs;
        tracker.retryReason = failure.reason;
        waiting.push(`${slug}: ${failure.reason}`);
      }
      return { autoChat, status: waiting.join(' · ') };
    },

    async sendNow(input) {
      const { autoChat } = input;
      const failed = (error: string): AutoChatRunResult => ({ autoChat, status: error, error });
      const slug = targetSlugs(input)[0];
      if (!slug) return failed('Add a channel first, or start watching one.');
      const text = nextScheduledLine(autoChat);
      if (!text) return failed('Write at least one message first.');
      const channel = await actions.fetchChatChannel(slug);
      if (!channel) return failed(`${slug}: could not load the channel, check the name.`);
      const outcome = await actions.sendChatMessage(channel.chatroomId, text);
      return outcome.ok
        ? sent(input, slug, text, 'scheduled')
        : failed(`${slug}: not sent, ${outcome.error ?? 'unknown error'}.`);
    },
  };
}
