import { describe, expect, it, vi } from 'vitest';
import {
  createPhoneLink,
  createPhoneLinkConfig,
  openPhoneMessage,
  parsePhoneMessage,
  sealPhoneMessage,
  type PhoneToPcMessage,
} from '../src/main/phoneLink.js';
import { normalizeDesktopConfig } from '../src/shared/desktopConfig.js';
import { phonePairingUri } from '../src/renderer/components/PhonePanels.js';
import type { PhoneLinkStatus } from '../src/shared/ipc.js';

const NOW = Date.parse('2026-12-14T18:00:00.000Z');

/** A streaming ntfy response that yields the given NDJSON lines, then stays open. */
function ndjsonStream(lines: string[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const line of lines) controller.enqueue(encoder.encode(`${line}\n`));
    },
  });
  return new Response(body, { status: 200 });
}

describe('phone link', () => {
  const config = createPhoneLinkConfig(NOW);

  it('creates a pairing the config loader keeps, and a QR link with all of it', () => {
    expect(config.topic).toMatch(/^kt[A-Za-z0-9_-]{24}$/);
    expect(config.key).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(normalizeDesktopConfig({ phoneLink: config }).phoneLink).toEqual(config);
    expect(normalizeDesktopConfig({ phoneLink: { ...config, key: 'short' } }).phoneLink).toBeNull();
    const uri = new URL(phonePairingUri(config));
    expect(uri.protocol).toBe('kicktracker:');
    expect(uri.searchParams.get('t')).toBe(config.topic);
    expect(uri.searchParams.get('k')).toBe(config.key);
    expect(uri.searchParams.get('r')).toBe('https://ntfy.sh');
  });

  it('encrypts so only the other side with the same key can read it', () => {
    const sealed = sealPhoneMessage(config.key, 'phone', { v: 1, id: 'x', ts: NOW, t: 'sync' });
    expect(sealed).not.toContain('sync');
    expect(openPhoneMessage(config.key, 'phone', sealed)).toEqual({ v: 1, id: 'x', ts: NOW, t: 'sync' });
    // Bounced back as if the PC wrote it, a different key, or tampered: all rejected.
    expect(openPhoneMessage(config.key, 'pc', sealed)).toBeNull();
    expect(openPhoneMessage(createPhoneLinkConfig().key, 'phone', sealed)).toBeNull();
    const bytes = Buffer.from(sealed, 'base64');
    bytes[20] ^= 1;
    expect(openPhoneMessage(config.key, 'phone', bytes.toString('base64'))).toBeNull();
  });

  it('only accepts well-formed phone messages', () => {
    const envelope = { v: 1, id: 'i', ts: NOW };
    expect(parsePhoneMessage({ ...envelope, t: 'hello' })).toMatchObject({ t: 'hello' });
    expect(
      parsePhoneMessage({
        ...envelope,
        t: 'reply',
        req: 'r1',
        account: 'a1',
        channel: 'Streamer',
        text: 'hi',
        mentionId: 'm1',
      }),
    ).toMatchObject({ t: 'reply', channel: 'streamer', mentionId: 'm1' });
    expect(parsePhoneMessage({ ...envelope, t: 'reply', req: 'r', account: 'a1', channel: '../x', text: 'hi' })).toBeNull();
    expect(parsePhoneMessage({ ...envelope, t: 'reply', req: 'r', account: 'a1', channel: 'x', text: '  ' })).toBeNull();
    expect(parsePhoneMessage({ t: 'hello' })).toBeNull();
  });

  it('listens on the PC topic, hands over fresh phone messages once, and publishes encrypted', async () => {
    const fromPhone = (id: string, ts: number, msg: object): string =>
      JSON.stringify({
        event: 'message',
        id: `n-${id}`,
        message: sealPhoneMessage(config.key, 'phone', { v: 1, id, ts, ...msg }),
      });
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    const fetchFn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      requests.push({ url: String(url), init });
      if (init?.method === 'POST') return new Response('{}', { status: 200 });
      return ndjsonStream([
        JSON.stringify({ event: 'open' }),
        fromPhone('1', NOW, { t: 'hello' }),
        fromPhone('1', NOW, { t: 'hello' }), // relay re-delivery
        fromPhone('2', NOW - 60 * 60_000, { t: 'sync' }), // too old
        JSON.stringify({ event: 'message', id: 'n-3', message: 'not encrypted' }),
        fromPhone('4', NOW, { t: 'reply', req: 'r', account: 'a1', channel: 'streamer', text: 'yo', mentionId: null }),
        JSON.stringify({ event: 'keepalive' }),
      ]);
    }) as unknown as typeof fetch;

    const received: PhoneToPcMessage[] = [];
    const statuses: PhoneLinkStatus[] = [];
    const link = createPhoneLink({
      fetchFn,
      now: () => NOW,
      onStatus: (s) => statuses.push(s),
      onMessage: (m) => received.push(m),
    });
    link.configure(config);
    await vi.waitFor(() => expect(received).toHaveLength(2));
    expect(received).toEqual([
      { t: 'hello' },
      { t: 'reply', req: 'r', account: 'a1', channel: 'streamer', text: 'yo', mentionId: null },
    ]);
    expect(requests[0].url).toBe(`https://ntfy.sh/${config.topic}-c/json?since=15m`);
    expect(link.getStatus()).toMatchObject({ state: 'online', lastPhoneSeenAt: new Date(NOW).toISOString() });

    expect(await link.send({ t: 'result', req: 'r', ok: true })).toBeNull();
    const post = requests.find((r) => r.init?.method === 'POST');
    expect(post?.url).toBe(`https://ntfy.sh/${config.topic}-p`);
    expect(openPhoneMessage(config.key, 'pc', String(post?.init?.body))).toMatchObject({
      v: 1,
      t: 'result',
      req: 'r',
      ok: true,
    });

    link.configure(null);
    expect(link.getStatus().state).toBe('off');
    expect(await link.send({ t: 'hello', test: true })).toBe('No phone is paired.');
    expect(statuses.map((s) => s.state)).toContain('connecting');
  });

  it('splits a long ping list so each relay message stays small', async () => {
    const bodies: string[] = [];
    const fetchFn = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      if (init?.method === 'POST') {
        bodies.push(String(init.body));
        return new Response('{}', { status: 200 });
      }
      return new Promise<Response>(() => {});
    }) as unknown as typeof fetch;
    const link = createPhoneLink({ fetchFn, now: () => NOW, onStatus: () => {}, onMessage: () => {} });
    link.configure(config);
    const ping = {
      id: 'p',
      at: new Date(NOW).toISOString(),
      account: 'a1',
      channel: 'streamer',
      sender: 'someone_with_a_long_name',
      text: 'x'.repeat(300),
      kind: 'mention' as const,
      answered: false,
    };
    expect(await link.sendPings(Array.from({ length: 14 }, (_, i) => ({ ...ping, id: `p${i}` })))).toBeNull();
    expect(bodies).toHaveLength(3);
    expect(Math.max(...bodies.map((b) => b.length))).toBeLessThan(4096);
    const last = openPhoneMessage(config.key, 'pc', bodies[2]) as { items: unknown[]; last: boolean };
    expect(last.items).toHaveLength(2);
    expect(last.last).toBe(true);
    link.stop();
  });
});
