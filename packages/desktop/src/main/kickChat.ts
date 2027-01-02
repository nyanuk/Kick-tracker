import type { ChatObservation } from '@kick-tracker/core';
import type { ChatReplyTarget } from '../shared/chat.js';

const CHAT_FETCH_TIMEOUT_MS = 8_000;

export interface ChatChannelInfo {
  channelId: number;
  chatroomId: number;
  isLive: boolean;
}

export interface ChatHistoryLine extends ChatObservation {
  id: string;
  /** Username of the author this line replies to, when it is a reply. */
  replyToSender?: string | null;
}

export interface ChatSendOutcome {
  ok: boolean;
  error?: string;
  /** Kick refused this text itself (a link, too long, a bad emote): another line may go through. */
  lineRefused?: boolean;
}

/** Refusals about the message text, not about the account or the chat. */
const LINE_ERRORS = new Set([
  'FOREIGN_CHANNEL_EMOTE_ERROR',
  'INVALID_EMOTE_ERROR',
  'MAX_SPECIAL_CHARS_ERROR',
  'MESSAGE_CONTENT_LENGTH_ERROR',
  'NO_LINKS_ERROR',
  'ORIGINAL_MESSAGE_NOT_FOUND_ERROR',
  'SUBSCRIBERS_ONLY_EMOTE_ERROR',
]);

/** Kick's own refusal codes, in words the Settings page can show. */
const SEND_ERRORS: Record<string, string> = {
  ACCOUNT_AGE_MODE_ERROR: 'your account is too new for this chat',
  BANNED_ERROR: 'you are banned or timed out in this chat',
  EMOTES_ONLY_ERROR: 'this chat is emotes-only',
  FOLLOWERS_ONLY_ERROR: 'this chat is followers-only, follow the channel first',
  FOREIGN_CHANNEL_EMOTE_ERROR: 'that emote belongs to another channel',
  INVALID_EMOTE_ERROR: 'that emote does not exist',
  MAX_SPECIAL_CHARS_ERROR: 'the message has too many special characters',
  MESSAGE_CONTENT_LENGTH_ERROR: 'the message is too long',
  NO_LINKS_ERROR: 'links are not allowed in this chat',
  ORIGINAL_MESSAGE_NOT_FOUND_ERROR: 'the message you are replying to is gone',
  RATE_LIMIT_ERROR: 'you are sending messages too fast',
  SLOW_MODE_ERROR: 'this chat is in slow mode',
  SUBSCRIBERS_ONLY_EMOTE_ERROR: 'that emote is for subscribers only',
  SUBSCRIBERS_ONLY_ERROR: 'this chat is subscribers-only',
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Unlike the worker's other request helper, this keeps the body of a refusal. */
async function requestJson(
  fetchFn: typeof fetch,
  url: string,
  init: RequestInit,
): Promise<{ status: number; data: Record<string, unknown> | null }> {
  try {
    const res = await fetchFn(url, { ...init, signal: AbortSignal.timeout(CHAT_FETCH_TIMEOUT_MS) });
    return { status: res.status, data: asRecord(await res.json().catch(() => null)) };
  } catch {
    return { status: 0, data: null };
  }
}

const PUBLIC_GET: RequestInit = {
  method: 'GET',
  credentials: 'omit',
  headers: { Accept: 'application/json' },
};

/** Look up the ids chat needs and whether the channel is live, or null on failure. */
export async function fetchChatChannel(
  slug: string,
  fetchFn: typeof fetch,
): Promise<ChatChannelInfo | null> {
  const { data } = await requestJson(
    fetchFn,
    `https://kick.com/api/v2/channels/${encodeURIComponent(slug)}`,
    PUBLIC_GET,
  );
  const channelId = data?.id;
  const chatroomId = asRecord(data?.chatroom)?.id;
  if (typeof channelId !== 'number' || typeof chatroomId !== 'number') return null;
  const livestream = asRecord(data?.livestream);
  return { channelId, chatroomId, isLive: livestream !== null && livestream.is_live !== false };
}

/** Who a reply line answers. Kick sends the metadata as an object or a JSON string. */
function replyTarget(message: Record<string, unknown>): string | null {
  let metadata: unknown = message.metadata;
  if (typeof metadata === 'string') {
    try {
      metadata = JSON.parse(metadata);
    } catch {
      return null;
    }
  }
  const username = asRecord(asRecord(metadata)?.original_sender)?.username;
  return typeof username === 'string' ? username : null;
}

/** Read the most recent chat lines of a channel. */
export async function fetchChatHistory(
  channelId: number,
  fetchFn: typeof fetch,
): Promise<ChatHistoryLine[]> {
  const { data } = await requestJson(
    fetchFn,
    `https://web.kick.com/api/v1/chat/${channelId}/history`,
    PUBLIC_GET,
  );
  const messages = asRecord(data?.data)?.messages;
  if (!Array.isArray(messages)) return [];
  const lines: ChatHistoryLine[] = [];
  for (const raw of messages) {
    const message = asRecord(raw);
    const sender = asRecord(message?.sender)?.username;
    const at = typeof message?.created_at === 'string' ? Date.parse(message.created_at) : NaN;
    if (
      typeof message?.id === 'string' &&
      typeof message.content === 'string' &&
      typeof sender === 'string' &&
      Number.isFinite(at)
    ) {
      lines.push({ id: message.id, at, sender, text: message.content, replyToSender: replyTarget(message) });
    }
  }
  return lines;
}

/**
 * Post one chat line as the signed-in account, with the same request Kick's
 * own chat box makes (`POST /api/v2/messages/send/{chatroomId}`).
 */
export async function sendKickChatMessage(options: {
  chatroomId: number;
  text: string;
  /** Set to answer a message instead of starting a new line. */
  replyTo?: ChatReplyTarget | null;
  sessionToken: string | null;
  fetchFn: typeof fetch;
  nowMs?: number;
}): Promise<ChatSendOutcome> {
  if (!options.sessionToken) {
    return { ok: false, error: 'you are not signed in to Kick in the app' };
  }
  const { replyTo } = options;
  const { status, data } = await requestJson(
    options.fetchFn,
    `https://kick.com/api/v2/messages/send/${options.chatroomId}`,
    {
      method: 'POST',
      credentials: 'include',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'x-app-platform': 'web',
        Authorization: `Bearer ${options.sessionToken}`,
      },
      body: JSON.stringify({
        content: options.text,
        ...(replyTo
          ? {
              type: 'reply',
              metadata: {
                original_message: { id: replyTo.messageId, content: replyTo.text },
                original_sender: { id: replyTo.senderId, username: replyTo.sender },
              },
              ...(replyTo.threadId ? { thread_parent_id: replyTo.threadId } : {}),
            }
          : { type: 'message' }),
        message_ref: String(options.nowMs ?? Date.now()),
      }),
    },
  );

  // Kick reports refusals both as HTTP errors and as 200 with `status.error`.
  const kickStatus = asRecord(data?.status);
  if (status >= 200 && status < 300 && data !== null && kickStatus?.error !== true) {
    return { ok: true };
  }
  if (status === 0) {
    return { ok: false, error: 'Kick did not answer' };
  }
  const code = [kickStatus?.message, data?.message].find((item) => typeof item === 'string') as
    | string
    | undefined;
  if (code && SEND_ERRORS[code]) {
    return LINE_ERRORS.has(code)
      ? { ok: false, error: SEND_ERRORS[code], lineRefused: true }
      : { ok: false, error: SEND_ERRORS[code] };
  }
  if (status === 401 || code === 'User is not authenticated.') {
    return { ok: false, error: 'your Kick sign-in has expired, sign in again' };
  }
  return { ok: false, error: `${code ?? 'unexpected answer'} (HTTP ${status})` };
}
