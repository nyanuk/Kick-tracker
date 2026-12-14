import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { PhoneLinkConfig } from '../shared/desktopConfig.js';
import type { PhoneLinkStatus } from '../shared/ipc.js';

/**
 * Link to the Kick Tracker Remote phone app.
 *
 * Both sides talk through a public ntfy server: the PC publishes to
 * `<topic>-p` and listens on `<topic>-c`, the phone the other way round. Every
 * message is AES-256-GCM encrypted with the key from the pairing QR code, so
 * the relay only ever sees random bytes. The additional data names the sender,
 * so a message cannot be bounced back to the side that wrote it.
 */

export const DEFAULT_PHONE_RELAY_URL = 'https://ntfy.sh';
/** Messages older (or further in the future) than this are ignored. */
const MAX_MESSAGE_AGE_MS = 15 * 60_000;
/** ntfy sends a keepalive every 45 s; silence longer than this means the stream died. */
const STREAM_IDLE_TIMEOUT_MS = 120_000;
const MAX_RECONNECT_DELAY_MS = 60_000;
const MAX_SEEN_IDS = 500;
/** ntfy turns bodies above 4096 bytes into attachments, so lists go out in pieces. */
const PINGS_PER_MESSAGE = 6;
const MAX_PING_TEXT = 300;

export type PhoneSide = 'pc' | 'phone';

export interface PhonePing {
  id: string;
  at: string;
  account: string;
  channel: string;
  sender: string;
  text: string;
  kind: 'mention' | 'reply';
  answered: boolean;
}

/** What the PC sends to the phone. */
export type PcToPhoneMessage =
  | { t: 'ping'; ping: PhonePing }
  | { t: 'pings'; items: PhonePing[]; last: boolean }
  | { t: 'result'; req: string; ok: boolean; error?: string }
  | { t: 'hello'; test: boolean };

/** What the phone sends to the PC. */
export type PhoneToPcMessage =
  | { t: 'hello' }
  | { t: 'sync' }
  | {
      t: 'reply';
      req: string;
      account: string;
      channel: string;
      text: string;
      mentionId: string | null;
    };

interface Envelope {
  v: 1;
  id: string;
  ts: number;
}

export function createPhoneLinkConfig(nowMs = Date.now()): PhoneLinkConfig {
  return {
    relayUrl: DEFAULT_PHONE_RELAY_URL,
    topic: `kt${randomBytes(18).toString('base64url')}`,
    key: randomBytes(32).toString('base64url'),
    pairedAt: new Date(nowMs).toISOString(),
  };
}

function aad(from: PhoneSide): Buffer {
  return Buffer.from(`kt1:${from}`, 'utf8');
}

/** Encrypt one message: base64 of iv (12) + ciphertext + tag (16). */
export function sealPhoneMessage(key: string, from: PhoneSide, payload: object): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(key, 'base64url'), iv);
  cipher.setAAD(aad(from));
  const body = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, body, cipher.getAuthTag()]).toString('base64');
}

/** Decrypt one message, or null when it was not written with this key by `from`. */
export function openPhoneMessage(key: string, from: PhoneSide, sealed: string): unknown {
  try {
    const raw = Buffer.from(sealed.trim(), 'base64');
    if (raw.length < 12 + 16 + 2) return null;
    const decipher = createDecipheriv(
      'aes-256-gcm',
      Buffer.from(key, 'base64url'),
      raw.subarray(0, 12),
    );
    decipher.setAAD(aad(from));
    decipher.setAuthTag(raw.subarray(raw.length - 16));
    const text = Buffer.concat([
      decipher.update(raw.subarray(12, raw.length - 16)),
      decipher.final(),
    ]).toString('utf8');
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Validate a decrypted phone message; anything unexpected is dropped. */
export function parsePhoneMessage(value: unknown): (PhoneToPcMessage & Envelope) | null {
  const msg = asRecord(value);
  if (!msg || msg.v !== 1 || typeof msg.id !== 'string' || typeof msg.ts !== 'number') return null;
  const envelope: Envelope = { v: 1, id: msg.id.slice(0, 64), ts: msg.ts };
  if (msg.t === 'hello' || msg.t === 'sync') return { ...envelope, t: msg.t };
  if (
    msg.t === 'reply' &&
    typeof msg.req === 'string' &&
    typeof msg.account === 'string' &&
    typeof msg.channel === 'string' &&
    /^[A-Za-z0-9_-]{1,64}$/.test(msg.channel) &&
    typeof msg.text === 'string' &&
    msg.text.trim() !== ''
  ) {
    return {
      ...envelope,
      t: 'reply',
      req: msg.req.slice(0, 64),
      account: msg.account,
      channel: msg.channel.toLowerCase(),
      text: msg.text.slice(0, 500),
      mentionId: typeof msg.mentionId === 'string' ? msg.mentionId.slice(0, 100) : null,
    };
  }
  return null;
}

export interface PhoneLinkOptions {
  fetchFn: typeof fetch;
  onStatus(status: PhoneLinkStatus): void;
  /** Handle one verified message from the phone. */
  onMessage(message: PhoneToPcMessage): void;
  now?: () => number;
  /** For tests: how long to wait before reconnecting. */
  reconnectDelayMs?: (attempt: number) => number;
}

export interface PhoneLink {
  /** Start, restart or (with null) stop the link. */
  configure(config: PhoneLinkConfig | null): void;
  /** Encrypt and publish one message; resolves to an error text or null. */
  send(message: PcToPhoneMessage): Promise<string | null>;
  /** Send a list of pings in relay-sized pieces. */
  sendPings(items: PhonePing[]): Promise<string | null>;
  getStatus(): PhoneLinkStatus;
  stop(): void;
}

export function toPhonePing(
  account: string,
  mention: {
    id: string;
    at: string;
    channelSlug: string;
    sender: string;
    text: string;
    kind: 'mention' | 'reply';
    answeredAt: string | null;
  },
): PhonePing {
  return {
    id: mention.id,
    at: mention.at,
    account,
    channel: mention.channelSlug,
    sender: mention.sender,
    text: mention.text.slice(0, MAX_PING_TEXT),
    kind: mention.kind,
    answered: mention.answeredAt !== null,
  };
}

export function createPhoneLink(options: PhoneLinkOptions): PhoneLink {
  const now = options.now ?? Date.now;
  const reconnectDelay =
    options.reconnectDelayMs ??
    ((attempt: number) => Math.min(MAX_RECONNECT_DELAY_MS, 2_000 * 2 ** Math.min(attempt, 5)));
  let config: PhoneLinkConfig | null = null;
  let generation = 0;
  let abort: AbortController | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let status: PhoneLinkStatus = { state: 'off', detail: 'No phone paired.', lastPhoneSeenAt: null };
  const seen = new Set<string>();

  const setStatus = (patch: Partial<PhoneLinkStatus>): void => {
    const next = { ...status, ...patch };
    if (
      next.state === status.state &&
      next.detail === status.detail &&
      next.lastPhoneSeenAt === status.lastPhoneSeenAt
    ) {
      return;
    }
    status = next;
    options.onStatus(status);
  };

  const remember = (id: string): boolean => {
    if (seen.has(id)) return false;
    seen.add(id);
    if (seen.size > MAX_SEEN_IDS) seen.delete(seen.values().next().value as string);
    return true;
  };

  const handleBody = (body: string): void => {
    if (!config) return;
    const msg = parsePhoneMessage(openPhoneMessage(config.key, 'phone', body));
    if (!msg || Math.abs(now() - msg.ts) > MAX_MESSAGE_AGE_MS || !remember(msg.id)) return;
    setStatus({ lastPhoneSeenAt: new Date(now()).toISOString() });
    const { v: _v, id: _id, ts: _ts, ...message } = msg;
    options.onMessage(message);
  };

  const stopStream = (): void => {
    generation += 1;
    abort?.abort();
    abort = null;
    if (retryTimer !== null) clearTimeout(retryTimer);
    retryTimer = null;
  };

  const listen = async (gen: number, attempt: number, since: string): Promise<void> => {
    if (!config || gen !== generation) return;
    const controller = new AbortController();
    abort = controller;
    let lastId = since;
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    const bumpIdle = (): void => {
      if (idleTimer !== null) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => controller.abort(), STREAM_IDLE_TIMEOUT_MS);
      idleTimer.unref?.();
    };
    let gotData = false;
    try {
      setStatus({ state: 'connecting', detail: 'Connecting to the relay…' });
      bumpIdle();
      const url = `${config.relayUrl}/${config.topic}-c/json?since=${encodeURIComponent(lastId)}`;
      const res = await options.fetchFn(url, { signal: controller.signal });
      if (!res.ok || !res.body) throw new Error(`relay answered HTTP ${res.status}`);
      setStatus({ state: 'online', detail: 'Connected. Pings go to your phone.' });
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        bumpIdle();
        gotData = true;
        buffer += decoder.decode(value, { stream: true });
        let nl = buffer.indexOf('\n');
        while (nl >= 0) {
          const line = buffer.slice(0, nl).trim();
          buffer = buffer.slice(nl + 1);
          nl = buffer.indexOf('\n');
          const event = asRecord(line ? safeJson(line) : null);
          if (event?.event !== 'message') continue;
          if (typeof event.id === 'string') lastId = event.id;
          if (typeof event.message === 'string') handleBody(event.message);
        }
      }
      throw new Error('the relay closed the connection');
    } catch (err) {
      if (gen !== generation) return;
      const nextAttempt = gotData ? 0 : attempt + 1;
      const detail = err instanceof Error && err.name !== 'AbortError' ? err.message : 'connection lost';
      setStatus({ state: 'error', detail: `Relay: ${detail}. Retrying…` });
      retryTimer = setTimeout(() => {
        retryTimer = null;
        void listen(gen, nextAttempt, lastId);
      }, reconnectDelay(nextAttempt));
      retryTimer.unref?.();
    } finally {
      if (idleTimer !== null) clearTimeout(idleTimer);
    }
  };

  const link: PhoneLink = {
    configure(next) {
      const same =
        next !== null &&
        config !== null &&
        next.relayUrl === config.relayUrl &&
        next.topic === config.topic &&
        next.key === config.key;
      if (same) return;
      stopStream();
      config = next;
      seen.clear();
      if (!config) {
        setStatus({ state: 'off', detail: 'No phone paired.', lastPhoneSeenAt: null });
        return;
      }
      setStatus({ lastPhoneSeenAt: null });
      // Catch up on anything the phone sent while the PC was off.
      void listen(generation, 0, '15m');
    },

    async send(message) {
      if (!config) return 'No phone is paired.';
      const envelope: Envelope = { v: 1, id: randomBytes(9).toString('base64url'), ts: now() };
      const body = sealPhoneMessage(config.key, 'pc', { ...envelope, ...message });
      try {
        const res = await options.fetchFn(`${config.relayUrl}/${config.topic}-p`, {
          method: 'POST',
          body,
          signal: AbortSignal.timeout(10_000),
        });
        if (res.ok) return null;
        return res.status === 429
          ? 'The relay is rate-limiting, try again in a minute.'
          : `The relay answered HTTP ${res.status}.`;
      } catch {
        return 'Could not reach the relay.';
      }
    },

    async sendPings(items) {
      if (items.length === 0) return link.send({ t: 'pings', items: [], last: true });
      for (let i = 0; i < items.length; i += PINGS_PER_MESSAGE) {
        const chunk = items.slice(i, i + PINGS_PER_MESSAGE);
        const error = await link.send({
          t: 'pings',
          items: chunk,
          last: i + PINGS_PER_MESSAGE >= items.length,
        });
        if (error) return error;
      }
      return null;
    },

    getStatus: () => status,

    stop() {
      stopStream();
      config = null;
    },
  };
  return link;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}
