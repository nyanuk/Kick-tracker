import { describe, expect, it } from 'vitest';
import {
  formatMinutes,
  normalizeModRequest,
  normalizeTimeoutMinutes,
  normalizeUserRoles,
  parseChatCommand,
  parseMinutes,
} from '../src/shared/chatMod.js';
import { applyChatUpdate, createChatState, type ChatState, type ChatUpdate } from '../src/shared/chat.js';
import { moderateKickChat, parseChatModes } from '../src/main/kickModeration.js';
import type { ChatModRequest } from '../src/shared/chatMod.js';

describe('roles and timeout lengths', () => {
  it('keeps only known roles and sane lengths', () => {
    expect(normalizeUserRoles(['stream', 'admin', 'watch'])).toEqual(['watch', 'stream']);
    expect(normalizeUserRoles('mod')).toEqual([]);
    expect(normalizeTimeoutMinutes([60, 5, 5, 0, 99_999, 1.5])).toEqual([5, 60]);
    expect(normalizeTimeoutMinutes([])).toEqual([1, 10, 60, 1440]);
  });

  it('reads and writes lengths', () => {
    expect([parseMinutes('10'), parseMinutes('2h'), parseMinutes('1D')]).toEqual([10, 120, 1440]);
    expect([parseMinutes('abc'), parseMinutes('-5'), parseMinutes('')]).toEqual([null, null, null]);
    expect([formatMinutes(90), formatMinutes(10_080)]).toEqual(['1h 30m', '7d']);
  });
});

describe('slash commands', () => {
  const request = (text: string): unknown => {
    const parsed = parseChatCommand(text);
    return parsed?.kind === 'request' ? parsed.request : parsed;
  };

  it('turns commands into requests', () => {
    expect(parseChatCommand('hello /ban bob')).toBeNull();
    expect(request('/ban @Bob spam links')).toEqual({ type: 'ban', username: 'Bob', reason: 'spam links' });
    expect(request('/timeout bob 1h')).toEqual({ type: 'timeout', username: 'bob', minutes: 60 });
    expect(request('/timeout bob')).toMatchObject({ minutes: 10 });
    expect(request('/slow off')).toEqual({ type: 'modes', patch: { slowSeconds: null } });
    expect(request('/followers 10m')).toEqual({ type: 'modes', patch: { followersMinutes: 10 } });
    expect(request('/subs')).toEqual({ type: 'modes', patch: { subscribersOnly: true } });
  });

  it('never lets a mistyped command through as a ban or a message', () => {
    for (const text of ['/ban', '/timeout bob soon', '/timeout bob 30d', '/slow fast', '/bna bob']) {
      expect(parseChatCommand(text)?.kind, text).toBe('error');
    }
  });
});

describe('moderation requests', () => {
  it('rejects anything that could reach another address', () => {
    expect(normalizeModRequest({ type: 'ban', username: '../../me' })).toBeNull();
    expect(normalizeModRequest({ type: 'delete', messageId: 'a/b' })).toBeNull();
    expect(normalizeModRequest({ type: 'timeout', username: 'bob', minutes: 99_999 })).toBeNull();
    expect(normalizeModRequest({ type: 'modes', patch: { slowSeconds: 'x' } })).toBeNull();
    expect(normalizeModRequest({ type: 'nuke' })).toBeNull();
  });

  async function run(
    request: ChatModRequest,
    answer: (url: string, method: string) => Response = () => Response.json({}),
    sessionToken: string | null = 'token',
  ) {
    const calls: Array<{ method: string; url: string; body: unknown }> = [];
    const fetchFn = (async (url: string, init: RequestInit) => {
      const method = init.method ?? 'GET';
      calls.push({ method, url, body: init.body ? JSON.parse(String(init.body)) : undefined });
      if (method === 'GET' && url.endsWith('/channels/x')) {
        return Response.json({ id: 5, chatroom: { id: 9 } });
      }
      return answer(url, method);
    }) as unknown as typeof fetch;
    const result = await moderateKickChat({ slug: 'x', request, sessionToken, fetchFn });
    return { result, calls };
  }

  it('sends the same requests as kick.com', async () => {
    const timeout = await run({ type: 'timeout', username: 'bob', minutes: 10, reason: 'spam' });
    expect(timeout.calls).toEqual([
      {
        method: 'POST',
        url: 'https://kick.com/api/v2/channels/x/bans',
        body: { banned_username: 'bob', permanent: false, duration: 10, reason: 'spam' },
      },
    ]);
    const ban = await run({ type: 'ban', username: 'bob' });
    expect(ban.calls[0].body).toEqual({ banned_username: 'bob', permanent: true });
    const modes = await run({ type: 'modes', patch: { followersMinutes: 10, slowSeconds: null } });
    expect(modes.calls[1]).toEqual({
      method: 'PATCH',
      url: 'https://web.kick.com/api/v1/channels/5/chat/settings',
      body: {
        slow_mode: { enabled: false },
        followers_only_mode: { enabled: true, duration_seconds: 600 },
      },
    });
  });

  it('falls back to the older delete address', async () => {
    const { result, calls } = await run({ type: 'delete', messageId: 'm1' }, (url) =>
      url.startsWith('https://web.') ? new Response('{}', { status: 404 }) : Response.json({}),
    );
    expect(result.ok).toBe(true);
    expect(calls.at(-1)?.url).toBe('https://kick.com/api/v2/chatrooms/9/messages/m1');
  });

  it('reports refusals, and sends nothing when signed out', async () => {
    const refused = await run({ type: 'ban', username: 'bob' }, () => new Response('{}', { status: 403 }));
    expect(refused.result).toEqual({ ok: false, error: 'Kick says you are not allowed to do that here' });
    const signedOut = await run({ type: 'ban', username: 'bob' }, undefined, null);
    expect(signedOut.result.ok).toBe(false);
    expect(signedOut.calls).toEqual([]);
  });

  it('knows who may moderate', async () => {
    const mod = await run({ type: 'access' }, () => Response.json({ is_moderator: true }));
    expect(mod.result).toEqual({ ok: true, canModerate: true });
    const viewer = await run({ type: 'access' }, () => Response.json({ is_moderator: false }));
    expect(viewer.result.canModerate).toBe(false);
  });
});

describe('mod log', () => {
  const play = (...updates: ChatUpdate[]): ChatState =>
    updates.reduce(applyChatUpdate, createChatState('x'));
  const off = { slowSeconds: null, followersMinutes: null, subscribersOnly: false, emotesOnly: false };

  it('keeps the text of a deleted message', () => {
    const state = play(
      {
        slug: 'x',
        type: 'lines',
        lines: [{ id: 'a', at: 1, senderId: 1, sender: 'bob', color: null, text: 'hi', badges: [] }],
      },
      { slug: 'x', type: 'removed', ids: ['a'], at: 5 },
      { slug: 'x', type: 'removed', ids: ['a'], at: 6 },
    );
    expect(state.log).toEqual([
      { id: 'delete:a', at: 5, action: 'delete', by: null, target: 'bob', detail: 'hi' },
    ]);
  });

  it('logs mode changes, but not the modes that were already on', () => {
    const first = play({ slug: 'x', type: 'modes', modes: { ...off, slowSeconds: 3 }, at: 1 });
    expect(first.log).toEqual([]);
    const next = applyChatUpdate(first, {
      slug: 'x',
      type: 'modes',
      modes: { ...off, emotesOnly: true },
      at: 2,
    });
    expect(next.log.map((e) => e.detail)).toEqual(['Slow mode off', 'Emotes only on']);
  });

  it('reads modes from Kick settings', () => {
    expect(
      parseChatModes({
        slow_mode: { enabled: true, duration_seconds: 1 },
        followers_only_mode: { enabled: true, duration_seconds: 360 },
        subscribers_only_mode: { enabled: false },
        emotes_only_mode: { enabled: false },
      }),
    ).toEqual({ ...off, slowSeconds: 1, followersMinutes: 6 });
    expect(parseChatModes(null)).toBeNull();
  });
});
