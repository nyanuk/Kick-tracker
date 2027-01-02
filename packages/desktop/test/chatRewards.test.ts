import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyChatUpdate, createChatState, parseChatMessage } from '../src/shared/chat.js';
import { pingsUser } from '../src/shared/chatComplete.js';
import { normalizeModRequest } from '../src/shared/chatMod.js';
import { newClaimId, parseRewards } from '../src/shared/chatRewards.js';
import { moderateKickChat } from '../src/main/kickModeration.js';
import { parseKickChatLine, parseKickPin } from '../src/main/liveChat.js';
import { addChatters } from '../src/renderer/chat/chatters.js';

const reward = (id: string, cost: number, extra = {}) => ({
  id,
  title: id,
  cost,
  description: '',
  is_enabled: true,
  is_paused: false,
  is_user_input_required: false,
  prompt: '',
  background_color: '#00a3ff',
  ...extra,
});
const message = {
  id: 'm1',
  content: 'read this https://kick.com/rules',
  created_at: '2027-01-02T08:00:00Z',
  sender: { id: 7, username: 'BotRix', identity: { color: '#75FD46', badges: [], badges_v2: [] } },
};

describe('rewards', () => {
  const claimId = newClaimId(1_798_882_397_503);

  it('lists the ones that are switched on, cheapest first', () => {
    const list = parseRewards({
      data: [reward('b', 500), reward('a', 50, { is_paused: true }), reward('c', 1, { is_enabled: false })],
    });
    expect(list.map((r) => [r.id, r.paused])).toEqual([['a', true], ['b', false]]);
    expect(parseRewards(null)).toEqual([]);
  });

  it('makes claim ids the way Kick expects them', () => {
    expect(claimId).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(newClaimId(1).slice(0, 10)).toBe('0000000001');
    expect(newClaimId()).not.toBe(newClaimId());
  });

  const run = async (request: unknown, sessionToken: string | null, answers: Record<string, [number, unknown]>) => {
    const calls: Array<[string, string, unknown]> = [];
    const fetchFn = (async (url: string, init: RequestInit) => {
      calls.push([String(init.method), url, init.body ? JSON.parse(String(init.body)) : undefined]);
      const [status, body] = answers[url.split('/channels/x')[1]] ?? [404, {}];
      return new Response(JSON.stringify(body), { status });
    }) as unknown as typeof fetch;
    const clean = normalizeModRequest(request);
    if (!clean) throw new Error('request was refused');
    return { calls, result: await moderateKickChat({ slug: 'x', request: clean, sessionToken, fetchFn }) };
  };

  it('shows rewards signed out too, and points only when signed in', async () => {
    const answers = {
      '/rewards': [200, { data: [reward('a', 5)] }],
      '/points': [200, { data: { points: 1234 } }],
    } as Record<string, [number, unknown]>;
    expect((await run({ type: 'rewards' }, 't', answers)).result).toMatchObject({ ok: true, points: 1234 });
    const out = await run({ type: 'rewards' }, null, answers);
    expect(out.result).toMatchObject({ ok: true, points: null, rewards: [{ id: 'a' }] });
    expect(out.calls).toHaveLength(1);
  });

  it('claims with one request, and says so when Kick refuses', async () => {
    const ask = { type: 'claimReward', rewardId: 'r1', claimId, message: ' Ann ' };
    const good = await run(ask, 't', { '/rewards/r1/redeem': [200, { message: 'OK' }] });
    expect(good.result).toEqual({ ok: true });
    expect(good.calls).toEqual([
      ['POST', 'https://kick.com/api/v2/channels/x/rewards/r1/redeem', { transaction_id: claimId, message: 'Ann' }],
    ]);
    expect((await run(ask, 't', { '/rewards/r1/redeem': [400, {}] })).result.ok).toBe(false);
    const signedOut = await run(ask, null, {});
    expect(signedOut.result.ok).toBe(false);
    expect(signedOut.calls).toHaveLength(0);
    expect(normalizeModRequest({ ...ask, rewardId: '../x' })).toBeNull();
    expect(normalizeModRequest({ ...ask, claimId: 'short' })).toBeNull();
  });
});

describe('pinned message', () => {
  const now = Date.parse('2027-01-02T09:00:00Z');
  beforeEach(() => vi.useFakeTimers({ now }));
  afterEach(() => vi.useRealTimers());

  it('reads both shapes, and skips one that has run out', () => {
    expect(parseKickPin({ message, pinned_by: { username: 'Mod' } }, now)).toMatchObject({
      by: 'Mod',
      until: null,
      line: { id: 'm1', sender: 'BotRix' },
    });
    expect(parseKickPin({ message, duration: 20, pinnedBy: { username: 'Mod' } }, now)?.until).toBe(
      now + 20 * 60_000,
    );
    expect(parseKickPin({ message, finish_at: '2027-01-02T08:59:00Z' }, now)).toBeNull();
    expect(parseKickPin(null, now)).toBeNull();
  });

  it('goes up and comes down', () => {
    const pin = parseKickPin({ message }, now);
    const up = applyChatUpdate(createChatState('x'), { slug: 'x', type: 'pinned', pin });
    expect(up.pin?.line.text).toContain('read this');
    expect(applyChatUpdate(up, { slug: 'x', type: 'pinned', pin: null }).pin).toBeNull();
  });
});

describe('what happens in chat', () => {
  it('tells timeouts in chat, once, without counting them as a chatter or a ping', () => {
    const entry = { id: 't1', at: 5, action: 'timeout' as const, by: 'mod', target: 'ann', detail: '5m' };
    let state = applyChatUpdate(createChatState('x'), { slug: 'x', type: 'log', entry });
    state = applyChatUpdate(state, { slug: 'x', type: 'log', entry });
    expect(state.lines.map((l) => l.text)).toEqual(['mod timed out ann for 5m']);
    expect(state.log).toHaveLength(1);
    expect(addChatters([], state.lines)).toEqual([]);
    expect(pingsUser(state.lines[0], 'ann')).toBe(false);
  });

  it('keeps what a reply answers, and finds links', () => {
    const line = parseKickChatLine({
      ...message,
      metadata: { original_sender: { id: 1, username: 'Ann' }, original_message: { id: 'm0', content: 'hm?' } },
    });
    expect(line).toMatchObject({ replyTo: 'Ann', replyText: 'hm?' });
    expect(parseChatMessage('see https://kick.com/rules now', {})).toEqual([
      { kind: 'text', text: 'see ' },
      { kind: 'link', text: 'https://kick.com/rules' },
      { kind: 'text', text: ' now' },
    ]);
    expect(parseChatMessage('javascript:alert(1).x', {})[0].kind).toBe('text');
  });
});
