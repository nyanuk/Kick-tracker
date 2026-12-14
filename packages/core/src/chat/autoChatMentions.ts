import type { AutoChatMention, AutoChatState } from '../storage/schema.js';

export const MAX_AUTO_CHAT_MENTIONS = 100;
const MAX_MENTION_TEXT_LENGTH = 500;

/** A chat line as read from a channel's history. */
export interface ChatLineForMentions {
  id: string;
  at: number;
  sender: string;
  text: string;
  /** Username of the author this line replies to, when it is a reply. */
  replyToSender?: string | null;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Lines that ping `username`: an `@username` mention or a reply to one of its
 * messages. Its own lines and lines older than `sinceMs` are skipped.
 */
export function findChatMentions(
  lines: ChatLineForMentions[],
  options: { username: string; channelSlug: string; sinceMs: number },
): AutoChatMention[] {
  const me = options.username.trim().toLowerCase();
  if (!me) return [];
  const mentionRe = new RegExp(`(^|[^\\w])@${escapeRegExp(me)}(?![\\w])`, 'i');
  const out: AutoChatMention[] = [];
  for (const line of lines) {
    if (line.at < options.sinceMs || line.sender.trim().toLowerCase() === me) continue;
    const isReply = line.replyToSender?.trim().toLowerCase() === me;
    if (!isReply && !mentionRe.test(line.text)) continue;
    out.push({
      id: line.id,
      at: new Date(line.at).toISOString(),
      channelSlug: options.channelSlug.toLowerCase(),
      sender: line.sender,
      text: line.text.replace(/\s+/g, ' ').trim().slice(0, MAX_MENTION_TEXT_LENGTH),
      kind: isReply ? 'reply' : 'mention',
      answeredAt: null,
    });
  }
  return out;
}

/** Add pings that are not in the list yet; returns the new state and just the new ones. */
export function recordAutoChatMentions(
  state: AutoChatState,
  mentions: AutoChatMention[],
): { state: AutoChatState; added: AutoChatMention[] } {
  const known = new Set(state.runtime.mentions.map((m) => m.id));
  const added = mentions.filter((m) => {
    if (known.has(m.id)) return false;
    known.add(m.id);
    return true;
  });
  if (added.length === 0) return { state, added };
  const merged = [...state.runtime.mentions, ...added]
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
    .slice(-MAX_AUTO_CHAT_MENTIONS);
  return { state: { ...state, runtime: { ...state.runtime, mentions: merged } }, added };
}

/** Mark one ping (or all of them, with `null`) as answered. */
export function markAutoChatMentionsAnswered(
  state: AutoChatState,
  mentionId: string | null,
  atIso: string,
): AutoChatState {
  let changed = false;
  const mentions = state.runtime.mentions.map((m) => {
    if (m.answeredAt || (mentionId !== null && m.id !== mentionId)) return m;
    changed = true;
    return { ...m, answeredAt: atIso };
  });
  return changed ? { ...state, runtime: { ...state.runtime, mentions } } : state;
}

export function normalizeAutoChatMention(raw: unknown): AutoChatMention | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const value = raw as Partial<AutoChatMention>;
  if (
    typeof value.id !== 'string' ||
    value.id === '' ||
    typeof value.at !== 'string' ||
    Number.isNaN(Date.parse(value.at)) ||
    typeof value.channelSlug !== 'string' ||
    typeof value.sender !== 'string' ||
    typeof value.text !== 'string'
  ) {
    return null;
  }
  return {
    id: value.id.slice(0, 100),
    at: value.at,
    channelSlug: value.channelSlug.toLowerCase().slice(0, 64),
    sender: value.sender.slice(0, 64),
    text: value.text.slice(0, MAX_MENTION_TEXT_LENGTH),
    kind: value.kind === 'reply' ? 'reply' : 'mention',
    answeredAt:
      typeof value.answeredAt === 'string' && !Number.isNaN(Date.parse(value.answeredAt))
        ? value.answeredAt
        : null,
  };
}
