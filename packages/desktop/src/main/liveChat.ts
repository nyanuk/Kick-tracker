import { randomUUID } from 'node:crypto';
import type { ChatBadge, ChatLine, ChatPin, ChatUpdate, KickEmote } from '../shared/chat.js';
import { formatMinutes } from '../shared/chatMod.js';
import { hexColor } from '../shared/chatRewards.js';
import { parseChatModes } from './kickModeration.js';
import { createSevenTvClient, type SevenTvClient } from './sevenTv.js';

/**
 * Live chat of the channel being watched.
 *
 * Kick runs chat over Centrifugo: a guest token comes from `realtime/auth`, and
 * the chatroom channel then pushes the same events kick.com's own page gets.
 * While the socket is down, the public history endpoint is polled instead, so
 * chat slows down rather than stopping.
 */
const WEB_API = 'https://web.kick.com/api/v1';
const DEFAULT_SOCKET_URL = 'wss://realtime.us-west-2.platform.kick.com/connection/websocket';
const TIMEOUT_MS = 10_000;
const FLUSH_MS = 100;
const POLL_MS = 3_000;
/** The server pings every 25s; a socket silent for longer than this is dead. */
const SILENCE_MS = 60_000;
const MAX_RETRY_MS = 30_000;
/** One raid can be announced on two feeds. */
const RAID_REPEAT_MS = 30_000;

type Json = Record<string, unknown>;

function asRecord(value: unknown): Json | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Json)
    : null;
}

function parseMaybeJson(value: unknown): Json | null {
  if (typeof value !== 'string') return asRecord(value);
  try {
    return asRecord(JSON.parse(value));
  } catch {
    return null;
  }
}

function kickImageUrl(value: unknown): string | null {
  return typeof value === 'string' && /^https:\/\/([a-z0-9-]+\.)*kick\.com\//i.test(value)
    ? value
    : null;
}

export interface SubscriberBadge {
  months: number;
  url: string;
}

function parseBadges(identity: Json | null, subscriberBadges: readonly SubscriberBadge[]): ChatBadge[] {
  const found: Array<{ order: number; badge: ChatBadge }> = [];
  const order = (raw: Json): number => (typeof raw.sort_order === 'number' ? raw.sort_order : 99);
  for (const item of Array.isArray(identity?.badges_v2) ? identity.badges_v2 : []) {
    const raw = asRecord(item);
    const url = kickImageUrl(raw?.image_url);
    if (!raw || !url || raw.selected === false || typeof raw.name !== 'string') continue;
    const level = asRecord(raw.metadata)?.level;
    const label = raw.name === 'level' && typeof level === 'number' ? `Level ${level}` : raw.name;
    found.push({ order: order(raw), badge: { id: raw.name, label, url } });
  }
  for (const item of Array.isArray(identity?.badges) ? identity.badges : []) {
    const raw = asRecord(item);
    if (!raw || typeof raw.type !== 'string') continue;
    const text = typeof raw.text === 'string' && raw.text ? raw.text : raw.type;
    const badge: ChatBadge = { id: raw.type, label: text };
    if (typeof raw.count === 'number' && raw.count > 0) {
      badge.label = raw.type === 'subscriber' ? `${text} (${raw.count} months)` : `${text} (${raw.count})`;
      if (raw.type === 'subscriber') {
        const months = raw.count;
        const art = subscriberBadges
          .filter((b) => b.months <= months)
          .sort((a, b) => b.months - a.months)[0];
        if (art) badge.url = art.url;
      }
    }
    found.push({ order: order(raw), badge });
  }
  return found.sort((a, b) => a.order - b.order).map((entry) => entry.badge);
}

/** Read `kick.com/emotes/<slug>`: the channel's own, the global and the emoji sets. */
export function parseKickEmotes(payload: unknown): KickEmote[] {
  const found = new Map<number, KickEmote>();
  for (const set of Array.isArray(payload) ? payload : []) {
    const emotes = asRecord(set)?.emotes;
    for (const item of Array.isArray(emotes) ? emotes : []) {
      const raw = asRecord(item);
      if (typeof raw?.id !== 'number' || typeof raw.name !== 'string' || !/^\w+$/.test(raw.name)) continue;
      found.set(raw.id, {
        id: raw.id,
        name: raw.name,
        ...(raw.subscribers_only === true ? { subscribersOnly: true } : {}),
      });
    }
  }
  return [...found.values()];
}

/** Read a chat message, from either the live socket or the history endpoint. */
export function parseKickChatLine(
  raw: unknown,
  subscriberBadges: readonly SubscriberBadge[] = [],
): ChatLine | null {
  const message = asRecord(raw);
  const sender = asRecord(message?.sender);
  const at = typeof message?.created_at === 'string' ? Date.parse(message.created_at) : NaN;
  if (
    !message ||
    typeof message.id !== 'string' ||
    typeof message.content !== 'string' ||
    typeof sender?.username !== 'string' ||
    !Number.isFinite(at)
  ) {
    return null;
  }
  const identity = asRecord(sender.identity);
  const metadata = parseMaybeJson(message.metadata);
  const replyTo = asRecord(metadata?.original_sender)?.username;
  const replyText = asRecord(metadata?.original_message)?.content;
  return {
    id: message.id,
    at,
    senderId: typeof sender.id === 'number' ? sender.id : null,
    sender: sender.username,
    color: typeof identity?.color === 'string' ? identity.color : null,
    text: message.content,
    badges: parseBadges(identity, subscriberBadges),
    ...(typeof replyTo === 'string' ? { replyTo } : {}),
    ...(typeof replyTo === 'string' && typeof replyText === 'string' ? { replyText } : {}),
    ...(typeof message.thread_parent_id === 'string' ? { threadId: message.thread_parent_id } : {}),
  };
}

/** Read a pin, from either the history endpoint or the live event. */
export function parseKickPin(raw: unknown, nowMs: number): ChatPin | null {
  const pin = asRecord(raw);
  const line = parseKickChatLine(pin?.message);
  if (!pin || !line) return null;
  const by = asRecord(pin.pinned_by ?? pin.pinnedBy)?.username;
  const ends = typeof pin.finish_at === 'string' ? Date.parse(pin.finish_at) : NaN;
  // The live event gives minutes from now instead of a time.
  const minutes = Number(pin.duration);
  const until = Number.isFinite(ends)
    ? ends
    : pin.finish_at === undefined && pin.pinnedBy !== undefined && minutes > 0
      ? nowMs + minutes * 60_000
      : null;
  return until !== null && until <= nowMs
    ? null
    : { line, by: typeof by === 'string' ? by : null, until };
}

interface ChatTarget {
  slug: string;
  channelId: number;
  userId: number | null;
  chatroomId: number;
  subscriberBadges: SubscriberBadge[];
}

export interface LiveChat {
  /** Follow a channel's chat, or stop with null. */
  open(slug: string | null): void;
  close(): void;
}

export interface LiveChatOptions {
  fetchFn: typeof fetch;
  emit: (update: ChatUpdate) => void;
  log?: (line: string) => void;
  createSocket?: (url: string) => WebSocket;
  sevenTv?: SevenTvClient;
}

export function createLiveChat(options: LiveChatOptions): LiveChat {
  const { fetchFn, emit } = options;
  const log = options.log ?? (() => undefined);
  const createSocket = options.createSocket ?? ((url: string) => new WebSocket(url));
  const sevenTv = options.sevenTv ?? createSevenTvClient(fetchFn);
  const clientId = randomUUID();
  let stopCurrent: (() => void) | null = null;

  const requestRaw = async (url: string, body?: unknown): Promise<unknown> => {
    try {
      const res = await fetchFn(url, {
        method: body === undefined ? 'GET' : 'POST',
        credentials: 'omit',
        headers: {
          Accept: 'application/json',
          ...(body === undefined
            ? {}
            : { 'Content-Type': 'application/json', 'x-app-platform': 'web' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      return res.ok ? await res.json() : null;
    } catch {
      return null;
    }
  };
  const request = async (url: string, body?: unknown): Promise<Json | null> =>
    asRecord(await requestRaw(url, body));

  const loadTarget = async (slug: string): Promise<ChatTarget | null> => {
    const data = await request(`https://kick.com/api/v2/channels/${encodeURIComponent(slug)}`);
    const chatroomId = asRecord(data?.chatroom)?.id;
    if (!data || typeof data.id !== 'number' || typeof chatroomId !== 'number') return null;
    const subscriberBadges: SubscriberBadge[] = [];
    for (const item of Array.isArray(data.subscriber_badges) ? data.subscriber_badges : []) {
      const badge = asRecord(item);
      const url = kickImageUrl(asRecord(badge?.badge_image)?.src);
      if (typeof badge?.months === 'number' && url) {
        subscriberBadges.push({ months: badge.months, url });
      }
    }
    return {
      slug,
      channelId: data.id,
      userId: typeof data.user_id === 'number' ? data.user_id : null,
      chatroomId,
      subscriberBadges,
    };
  };

  const fetchToken = async (): Promise<string | null> => {
    const data = await request(`${WEB_API}/realtime/auth/connection`, { client_id: clientId });
    const token = asRecord(data?.data)?.token;
    return typeof token === 'string' ? token : null;
  };

  const fetchSocketUrl = async (channelId: number): Promise<string> => {
    const data = await request(`${WEB_API}/realtime/channels/${channelId}/chat/connection`, {
      client: { id: clientId, type: 'web' },
      capabilities: { accepted_providers: [{ provider: 'centrifugo' }] },
    });
    const connections = asRecord(data?.data)?.connections;
    for (const item of Array.isArray(connections) ? connections : []) {
      const connection = asRecord(item);
      const url = asRecord(connection?.credentials)?.url;
      if (
        connection?.provider === 'centrifugo' &&
        typeof url === 'string' &&
        /^wss:\/\/([a-z0-9-]+\.)+kick\.com\//i.test(url)
      ) {
        return url;
      }
    }
    return DEFAULT_SOCKET_URL;
  };

  const start = (slug: string): (() => void) => {
    let stopped = false;
    let socket: WebSocket | null = null;
    let target: ChatTarget | null = null;
    let attempt = 0;
    let pinnedId: string | null = null;
    let redeems = 0;
    let lastRaid = { host: '', at: 0 };
    let live = false;
    let pending: ChatLine[] = [];
    let flushTimer: ReturnType<typeof setTimeout> | null = null;
    let pollTimer: ReturnType<typeof setTimeout> | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let silenceTimer: ReturnType<typeof setTimeout> | null = null;
    let refreshTimer: ReturnType<typeof setTimeout> | null = null;

    const flush = (): void => {
      if (flushTimer) clearTimeout(flushTimer);
      flushTimer = null;
      if (stopped || pending.length === 0) return;
      const lines = pending;
      pending = [];
      emit({ slug, type: 'lines', lines });
      const ids = lines.flatMap((line) => (line.senderId === null ? [] : [line.senderId]));
      sevenTv.requestStyles(ids, (styles) => {
        if (!stopped) emit({ slug, type: 'styles', styles });
      });
    };
    const push = (lines: ChatLine[]): void => {
      pending.push(...lines);
      flushTimer ??= setTimeout(flush, FLUSH_MS);
    };

    const showPin = (pin: ChatPin | null): void => {
      const id = pin?.line.id ?? null;
      if (id === pinnedId) return;
      pinnedId = id;
      emit({ slug, type: 'pinned', pin });
    };

    const loadHistory = async (): Promise<void> => {
      if (!target) return;
      const data = await request(`${WEB_API}/chat/${target.channelId}/history`);
      const messages = asRecord(data?.data)?.messages;
      if (stopped || !Array.isArray(messages)) return;
      showPin(parseKickPin(asRecord(data?.data)?.pinned_message, Date.now()));
      const badges = target.subscriberBadges;
      push(messages.flatMap((raw) => parseKickChatLine(raw, badges) ?? []));
    };

    const loadEmotes = async (userId: number | null): Promise<void> => {
      const emotes = await sevenTv.loadEmotes(userId);
      if (!stopped) emit({ slug, type: 'emotes', emotes });
    };

    const loadKickEmotes = async (): Promise<void> => {
      const emotes = parseKickEmotes(await requestRaw(`https://kick.com/emotes/${slug}`));
      if (!stopped && emotes.length > 0) emit({ slug, type: 'kickEmotes', emotes });
    };

    const poll = (): void => {
      if (pollTimer) clearTimeout(pollTimer);
      pollTimer = setTimeout(() => {
        pollTimer = null;
        if (stopped || live) return;
        void loadHistory().finally(() => {
          if (!stopped && !live) poll();
        });
      }, POLL_MS);
    };

    const loadModes = async (): Promise<void> => {
      if (!target) return;
      const data = await request(`${WEB_API}/channels/${target.channelId}/chat/settings`);
      const modes = parseChatModes(data?.data);
      if (!stopped && modes) emit({ slug, type: 'modes', modes, at: Date.now() });
    };

    const logBan = (payload: Json, lifted = false): void => {
      const name = asRecord(payload.user)?.username;
      const by = asRecord(lifted ? payload.unbanned_by : payload.banned_by)?.username;
      if (typeof name !== 'string') return;
      const now = Date.now();
      const until = typeof payload.expires_at === 'string' ? Date.parse(payload.expires_at) : NaN;
      const timeout = !lifted && payload.permanent !== true && Number.isFinite(until);
      emit({
        slug,
        type: 'log',
        entry: {
          id: `ban:${typeof payload.id === 'string' ? payload.id : `${name}:${now}`}:${lifted}`,
          at: now,
          action: lifted ? 'unban' : timeout ? 'timeout' : 'ban',
          by: typeof by === 'string' ? by : null,
          target: name,
          ...(timeout
            ? { detail: formatMinutes(Math.max(1, Math.round((until - now) / 60_000))) }
            : {}),
        },
      });
    };

    const handleEvent = (event: string, payload: Json): void => {
      switch (event.split('\\').pop()) {
        case 'ChatMessageEvent': {
          const line = parseKickChatLine(payload, target?.subscriberBadges ?? []);
          if (line) push([line]);
          return;
        }
        case 'PinnedMessageCreatedEvent': {
          const pin = parseKickPin(payload, Date.now());
          if (pin) showPin(pin);
          return;
        }
        case 'PinnedMessageDeletedEvent':
          showPin(null);
          return;
        // Kick's page listens for the first; the second is the same raid on the chat feed.
        case 'StreamHostedEvent':
        case 'StreamHostEvent': {
          const host = asRecord(payload.user)?.username ?? payload.host_username;
          const viewers = asRecord(payload.message)?.numberOfViewers ?? payload.number_viewers;
          const said = payload.optional_message;
          if (typeof host !== 'string' || !host) return;
          const at = Date.now();
          if (lastRaid.host === host && at - lastRaid.at < RAID_REPEAT_MS) return;
          lastRaid = { host, at };
          push([
            {
              id: `raid:${at}:${host}`,
              at,
              senderId: null,
              sender: host,
              color: null,
              text: typeof said === 'string' ? said : '',
              badges: [],
              event: { kind: 'raid', viewers: Math.max(0, Number(viewers) || 0) },
            },
          ]);
          return;
        }
        case 'RewardRedeemedEvent': {
          const { username, reward_title: title, user_input: said, user_id: userId } = payload;
          if (typeof username !== 'string' || typeof title !== 'string') return;
          const at = Date.now();
          redeems += 1;
          push([
            {
              id: `redeem:${at}:${redeems}`,
              at,
              senderId: typeof userId === 'number' ? userId : null,
              sender: username,
              color: null,
              text: typeof said === 'string' ? said : '',
              badges: [],
              event: { kind: 'redeem', title, color: hexColor(payload.reward_background_color) },
            },
          ]);
          return;
        }
        case 'MessageDeletedEvent': {
          const id = asRecord(payload.message)?.id;
          if (typeof id === 'string') {
            flush();
            emit({
              slug,
              type: 'removed',
              ids: [id],
              at: Date.now(),
              ...(payload.aiModerated === true ? { by: 'Kick AutoMod' } : {}),
            });
          }
          return;
        }
        case 'UserBannedEvent': {
          const senderId = asRecord(payload.user)?.id;
          if (typeof senderId === 'number') {
            flush();
            emit({ slug, type: 'removedUser', senderId });
          }
          logBan(payload);
          return;
        }
        case 'UserUnbannedEvent':
          logBan(payload, true);
          return;
        case 'ChatSettingsChanged': {
          const modes = parseChatModes(payload.settings);
          if (modes) emit({ slug, type: 'modes', modes, at: Date.now() });
          return;
        }
        case 'ChatroomClearEvent':
          flush();
          emit({ slug, type: 'cleared', at: Date.now() });
          return;
      }
    };

    const scheduleRetry = (): void => {
      if (stopped || retryTimer) return;
      const delay = Math.min(MAX_RETRY_MS, 1_000 * 2 ** attempt);
      attempt += 1;
      retryTimer = setTimeout(() => {
        retryTimer = null;
        void connect();
      }, delay);
    };

    const handleDown = (reason: string): void => {
      if (silenceTimer) clearTimeout(silenceTimer);
      if (refreshTimer) clearTimeout(refreshTimer);
      silenceTimer = null;
      refreshTimer = null;
      socket = null;
      if (stopped) return;
      live = false;
      log(`[chat] ${slug}: live connection lost (${reason}), reading history until it is back`);
      emit({ slug, type: 'status', status: 'polling' });
      poll();
      scheduleRetry();
    };

    const connect = async (): Promise<void> => {
      if (stopped) return;
      if (!target) {
        target = await loadTarget(slug);
        if (stopped) return;
        if (!target) {
          scheduleRetry();
          return;
        }
        void loadHistory();
        void loadEmotes(target.userId);
        void loadKickEmotes();
      }
      const room = target;
      const [token, url] = await Promise.all([fetchToken(), fetchSocketUrl(room.channelId)]);
      if (stopped) return;
      if (!token) {
        handleDown('no chat token');
        return;
      }

      let ws: WebSocket;
      try {
        ws = createSocket(url);
      } catch (err) {
        handleDown(err instanceof Error ? err.message : 'could not connect');
        return;
      }
      socket = ws;
      const SUBSCRIBE_ID = 2;
      const CHANNEL_SUBSCRIBE_ID = 4;
      const EVENTS_SUBSCRIBE_ID = 5;
      const RAIDS_SUBSCRIBE_ID = 6;
      const heard = (): void => {
        if (silenceTimer) clearTimeout(silenceTimer);
        silenceTimer = setTimeout(() => ws.close(), SILENCE_MS);
      };
      const scheduleRefresh = (ttlSec: unknown): void => {
        if (refreshTimer) clearTimeout(refreshTimer);
        if (typeof ttlSec !== 'number' || ttlSec <= 0) return;
        refreshTimer = setTimeout(
          () => {
            void fetchToken().then((fresh) => {
              if (fresh && socket === ws && ws.readyState === 1) {
                ws.send(JSON.stringify({ refresh: { token: fresh }, id: 3 }));
              }
            });
          },
          Math.max(10, ttlSec - 60) * 1000,
        );
      };
      const handleReply = (reply: Json): void => {
        // Without these feeds only mode changes, claimed rewards and raids are missed; chat works.
        if (
          reply.id === CHANNEL_SUBSCRIBE_ID ||
          reply.id === EVENTS_SUBSCRIBE_ID ||
          reply.id === RAIDS_SUBSCRIBE_ID
        ) {
          return;
        }
        if (reply.error) {
          ws.close();
          return;
        }
        const connected = asRecord(reply.connect);
        if (connected) {
          scheduleRefresh(connected.ttl);
          ws.send(
            JSON.stringify({
              subscribe: { channel: `chatrooms.${room.chatroomId}.v2` },
              id: SUBSCRIBE_ID,
            }),
          );
          // Chat mode changes are announced on the channel, not the chatroom.
          ws.send(
            JSON.stringify({
              subscribe: { channel: `channel_${room.channelId}` },
              id: CHANNEL_SUBSCRIBE_ID,
            }),
          );
          // Claimed rewards have a feed of their own.
          ws.send(
            JSON.stringify({
              subscribe: { channel: `chatroom_${room.chatroomId}` },
              id: EVENTS_SUBSCRIBE_ID,
            }),
          );
          // So do raids.
          ws.send(
            JSON.stringify({
              subscribe: { channel: `chatrooms.${room.chatroomId}` },
              id: RAIDS_SUBSCRIBE_ID,
            }),
          );
          return;
        }
        if (reply.refresh) {
          scheduleRefresh(asRecord(reply.refresh)?.ttl);
          return;
        }
        if (reply.id === SUBSCRIBE_ID) {
          live = true;
          attempt = 0;
          emit({ slug, type: 'status', status: 'live' });
          // Fill in whatever was said before we joined.
          void loadHistory();
          void loadModes();
          return;
        }
        const data = asRecord(asRecord(asRecord(reply.push)?.pub)?.data);
        const payload = parseMaybeJson(data?.data);
        if (typeof data?.event === 'string' && payload) handleEvent(data.event, payload);
      };

      heard();
      ws.onopen = () => ws.send(JSON.stringify({ connect: { token, name: 'js' }, id: 1 }));
      ws.onmessage = (event) => {
        if (stopped || socket !== ws) return;
        heard();
        for (const frame of String(event.data).split('\n')) {
          if (!frame) continue;
          const reply = parseMaybeJson(frame);
          if (!reply) continue;
          // An empty object is the server's ping; it expects the same back.
          if (Object.keys(reply).length === 0) ws.send('{}');
          else handleReply(reply);
        }
      };
      ws.onclose = (event) => {
        if (socket === ws) handleDown(`code ${event.code}`);
      };
    };

    emit({ slug, type: 'reset' });
    void connect();

    return () => {
      stopped = true;
      for (const timer of [flushTimer, pollTimer, retryTimer, silenceTimer, refreshTimer]) {
        if (timer) clearTimeout(timer);
      }
      const ws = socket;
      socket = null;
      ws?.close();
    };
  };

  const close = (): void => {
    stopCurrent?.();
    stopCurrent = null;
  };

  return {
    open(slug) {
      close();
      const clean = slug?.trim().toLowerCase() ?? '';
      if (/^[a-z0-9_-]{1,64}$/.test(clean)) stopCurrent = start(clean);
    },
    close,
  };
}
