/**
 * Kick's live chat, read straight from their Pusher socket.
 *
 * The renderer is a Chromium page, so it can hold the websocket itself; going
 * through the main process would add a hop and a second copy of every message
 * for no gain. Kick's Pusher app key is public — it ships in the page bundle
 * of kick.com and is what every viewer's browser connects with.
 */

export const KICK_PUSHER_KEY = '32cbd69e4b950bf97679';
export const KICK_PUSHER_CLUSTER = 'us2';

/** Chat scrolls fast; past this the list is trimmed from the top. */
export const MAX_CHAT_MESSAGES = 200;

export interface ChatMessage {
  id: string;
  sender: string;
  /** Hex colour Kick gives the sender, or null for the default. */
  color: string | null;
  text: string;
  /** Epoch ms, for ordering and the timestamp column. */
  at: number;
}

export type ChatConnectionState = 'idle' | 'connecting' | 'open' | 'closed';

export function pusherSocketUrl(
  key: string = KICK_PUSHER_KEY,
  cluster: string = KICK_PUSHER_CLUSTER,
): string {
  return `wss://ws-${cluster}.pusher.com/app/${key}?protocol=7&client=js&version=8.4.0&flash=false`;
}

export function chatroomChannelName(chatroomId: number): string {
  return `chatrooms.${chatroomId}.v2`;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
}

/**
 * Pull a chat message out of a Pusher frame.
 *
 * Pusher double-encodes: the frame's `data` is a JSON *string* holding the
 * event's own payload. Anything that is not a chat message — subscription
 * acks, pings, deletions — comes back null and is skipped.
 */
export function parseChatFrame(raw: string): ChatMessage | null {
  let frame: unknown;
  try {
    frame = JSON.parse(raw);
  } catch {
    return null;
  }
  const outer = asRecord(frame);
  if (!outer) return null;
  const event = typeof outer.event === 'string' ? outer.event : '';
  if (!event.endsWith('ChatMessageEvent')) return null;

  let payload: unknown = outer.data;
  if (typeof payload === 'string') {
    try {
      payload = JSON.parse(payload);
    } catch {
      return null;
    }
  }
  const message = asRecord(payload);
  if (!message) return null;

  const content = typeof message.content === 'string' ? message.content : null;
  if (content === null) return null;

  const sender = asRecord(message.sender);
  const identity = sender ? asRecord(sender.identity) : null;
  const username =
    sender && typeof sender.username === 'string' && sender.username ? sender.username : 'unknown';
  const color =
    identity && typeof identity.color === 'string' && identity.color ? identity.color : null;

  const createdAt = typeof message.created_at === 'string' ? Date.parse(message.created_at) : NaN;
  const id =
    typeof message.id === 'string' && message.id
      ? message.id
      : `${username}-${Number.isFinite(createdAt) ? createdAt : Date.now()}`;

  return {
    id,
    sender: username,
    color,
    text: content,
    at: Number.isFinite(createdAt) ? createdAt : Date.now(),
  };
}

/** Append a message, keeping the list bounded and free of repeats. */
export function appendChatMessage(
  messages: readonly ChatMessage[],
  next: ChatMessage,
  limit: number = MAX_CHAT_MESSAGES,
): ChatMessage[] {
  if (messages.some((m) => m.id === next.id)) return messages as ChatMessage[];
  const grown = [...messages, next];
  return grown.length > limit ? grown.slice(grown.length - limit) : grown;
}

export interface ChatSocketHandlers {
  onMessage(message: ChatMessage): void;
  onState(state: ChatConnectionState): void;
}

export interface ChatSocketHandle {
  close(): void;
}

type SocketFactory = (url: string) => WebSocket;

/**
 * Subscribe to one chatroom until the handle is closed.
 *
 * Pusher wants the subscribe frame only after it has sent back
 * `pusher:connection_established`; subscribing earlier is silently dropped.
 * A closed socket reconnects after a short delay, since a live stream outlasts
 * any single connection.
 */
export function connectChatSocket(
  chatroomId: number,
  handlers: ChatSocketHandlers,
  options: { socketFactory?: SocketFactory; retryDelayMs?: number } = {},
): ChatSocketHandle {
  const factory = options.socketFactory ?? ((url: string) => new WebSocket(url));
  const retryDelayMs = options.retryDelayMs ?? 3_000;
  let socket: WebSocket | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;

  const open = (): void => {
    if (closed) return;
    handlers.onState('connecting');
    const ws = factory(pusherSocketUrl());
    socket = ws;

    ws.onmessage = (event: MessageEvent): void => {
      const raw = typeof event.data === 'string' ? event.data : '';
      if (!raw) return;
      if (raw.includes('pusher:connection_established')) {
        handlers.onState('open');
        ws.send(
          JSON.stringify({
            event: 'pusher:subscribe',
            data: { auth: '', channel: chatroomChannelName(chatroomId) },
          }),
        );
        return;
      }
      const message = parseChatFrame(raw);
      if (message) handlers.onMessage(message);
    };

    ws.onclose = (): void => {
      if (closed) return;
      handlers.onState('closed');
      retryTimer = setTimeout(open, retryDelayMs);
    };
    ws.onerror = (): void => {
      // Let onclose drive the retry; an error without a close is not fatal.
    };
  };

  open();

  return {
    close(): void {
      closed = true;
      if (retryTimer !== null) clearTimeout(retryTimer);
      retryTimer = null;
      handlers.onState('idle');
      try {
        socket?.close();
      } catch {
        // Already gone.
      }
      socket = null;
    },
  };
}
