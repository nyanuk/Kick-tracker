import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyChatUpdate,
  createChatState,
  parseChatMessage,
  readableNameColor,
  type ChatLine,
  type ChatUpdate,
} from '../src/shared/chat.js';
import { createLiveChat, parseKickChatLine } from '../src/main/liveChat.js';
import { createSevenTvClient, paintToCss, sevenTvColor } from '../src/main/sevenTv.js';

const line = (id: string, at: number, senderId = 1): ChatLine => ({
  id,
  at,
  senderId,
  sender: `u${senderId}`,
  color: null,
  text: id,
  badges: [],
});

const kickMessage = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  content: 'hello',
  created_at: '2027-01-01T20:00:00Z',
  sender: { id: 7, username: 'Groundy', identity: { color: '#72ACED', badges: [], badges_v2: [] } },
  ...extra,
});

describe('chat state', () => {
  it('merges lines without duplicates, oldest first, and ignores another channel', () => {
    let state = createChatState('haiset');
    state = applyChatUpdate(state, { slug: 'haiset', type: 'lines', lines: [line('b', 2), line('a', 1)] });
    state = applyChatUpdate(state, { slug: 'haiset', type: 'lines', lines: [line('b', 2), line('c', 3)] });
    expect(state.lines.map((l) => l.id)).toEqual(['a', 'b', 'c']);
    expect(applyChatUpdate(state, { slug: 'other', type: 'cleared' })).toBe(state);
  });

  it('marks removed messages, and every message of a banned user', () => {
    let state = createChatState('x');
    state = applyChatUpdate(state, {
      slug: 'x',
      type: 'lines',
      lines: [line('a', 1, 1), line('b', 2, 2), line('c', 3, 2)],
    });
    state = applyChatUpdate(state, { slug: 'x', type: 'removedUser', senderId: 2 });
    expect([...state.removed]).toEqual(['b', 'c']);
    state = applyChatUpdate(state, { slug: 'x', type: 'removed', ids: ['a'] });
    expect(state.removed.has('a')).toBe(true);
  });
});

describe('name colours', () => {
  it('keeps readable colours and lightens ones too dark to read', () => {
    expect(readableNameColor('#72ACED')).toBe('#72ACED');
    expect(readableNameColor('#00008B')).not.toBe('#00008B');
    expect(readableNameColor('red; background: url(x)')).toBe('#53FC18');
    expect(readableNameColor(null)).toBe('#53FC18');
  });
});

describe('chat message parts', () => {
  const emotes = { PepeLaugh: { id: 'AAAAAAAAAAAA' }, RainTime: { id: 'BBBBBBBBBBBB', zeroWidth: true } };

  it('splits Kick emotes, 7TV emotes and mentions out of the text', () => {
    expect(parseChatMessage('gg [emote:12:WOW] PepeLaugh @haiset nice', emotes)).toEqual([
      { kind: 'text', text: 'gg ' },
      { kind: 'emote', name: 'WOW', url: 'https://files.kick.com/emotes/12/fullsize', overlays: [] },
      { kind: 'text', text: ' ' },
      { kind: 'emote', name: 'PepeLaugh', url: 'https://cdn.7tv.app/emote/AAAAAAAAAAAA/2x.webp', overlays: [] },
      { kind: 'text', text: ' ' },
      { kind: 'mention', text: '@haiset' },
      { kind: 'text', text: ' nice' },
    ]);
  });

  it('stacks zero-width emotes on the emote before them', () => {
    const parts = parseChatMessage('PepeLaugh RainTime', emotes);
    expect(parts).toHaveLength(1);
    expect(parts[0]).toMatchObject({ name: 'PepeLaugh', overlays: [{ name: 'RainTime' }] });
  });

  it('leaves plain words alone, including ones named like object internals', () => {
    expect(parseChatMessage('just constructor toString', emotes)).toEqual([
      { kind: 'text', text: 'just constructor toString' },
    ]);
  });
});

describe('Kick chat lines', () => {
  it('reads the colour and badges, with the channel art for the right sub tier', () => {
    const parsed = parseKickChatLine(
      kickMessage('m', {
        metadata: '{"original_sender":{"username":"bob"}}',
        sender: {
          id: 7,
          username: 'Groundy',
          identity: {
            color: '#72ACED',
            badges: [
              { type: 'subscriber', text: 'Subscriber', count: 5, sort_order: 9 },
              { type: 'vip', text: 'VIP', sort_order: 5 },
            ],
            badges_v2: [
              { name: 'level', image_url: 'https://ext.cdn.kick.com/51.png', selected: true, metadata: { level: 51 }, sort_order: 1 },
              { name: 'evil', image_url: 'https://kick.com.evil.example/x.png', selected: true, sort_order: 2 },
            ],
          },
        },
      }),
      [
        { months: 1, url: 'https://files.kick.com/1.png' },
        { months: 3, url: 'https://files.kick.com/3.png' },
        { months: 6, url: 'https://files.kick.com/6.png' },
      ],
    );
    expect(parsed).toMatchObject({ sender: 'Groundy', color: '#72ACED', replyTo: 'bob' });
    expect(parsed?.badges).toEqual([
      { id: 'level', label: 'Level 51', url: 'https://ext.cdn.kick.com/51.png' },
      { id: 'vip', label: 'VIP' },
      { id: 'subscriber', label: 'Subscriber (5 months)', url: 'https://files.kick.com/3.png' },
    ]);
  });
});

describe('7TV paints', () => {
  it('unpacks colours and builds gradients with shadows', () => {
    expect(sevenTvColor(-1)).toBe('rgba(255, 255, 255, 1)');
    expect(
      paintToCss({
        name: 'Test',
        function: 'LINEAR_GRADIENT',
        angle: 45,
        repeat: true,
        stops: [{ at: 0, color: -1 }, { at: 0.5, color: 255 }],
        shadows: [{ x_offset: 1, y_offset: 0, radius: 2, color: 255 }],
      }),
    ).toEqual({
      name: 'Test',
      background: 'repeating-linear-gradient(45deg, rgba(255, 255, 255, 1) 0%, rgba(0, 0, 0, 1) 50%)',
      filter: 'drop-shadow(1px 0px 2px rgba(0, 0, 0, 1))',
    });
    expect(paintToCss({ function: 'URL', image_url: 'https://evil.example/x.png' })).toBeNull();
  });

  it('looks each chatter up once and remembers the answer', async () => {
    const calls: string[] = [];
    const fetchFn = (async (url: string) => {
      calls.push(url);
      if (url.endsWith('/gql')) {
        return Response.json({
          data: { cosmetics: { paints: [], badges: [{ id: '01KB4X7XGZWPSJBP7FTFSRGZ90', tooltip: 'Sub' }] } },
        });
      }
      return Response.json({ user: { style: { badge_id: '01KB4X7XGZWPSJBP7FTFSRGZ90' } } });
    }) as unknown as typeof fetch;
    const client = createSevenTvClient(fetchFn);
    const first = await new Promise<unknown>((resolve) => client.requestStyles([7, 7], resolve));
    expect(first).toMatchObject({ 7: { badge: { label: 'Sub' } } });
    const again = vi.fn();
    client.requestStyles([7], again);
    expect(again).toHaveBeenCalledTimes(1);
    expect(calls.filter((u) => u.includes('/users/'))).toHaveLength(1);
  });
});

class FakeSocket {
  static all: FakeSocket[] = [];
  readyState = 1;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  constructor() {
    FakeSocket.all.push(this);
  }
  send(data: string): void {
    this.sent.push(data);
  }
  close(): void {
    this.onclose?.({ code: 1000 });
  }
  say(...frames: unknown[]): void {
    this.onmessage?.({ data: frames.map((f) => JSON.stringify(f)).join('\n') });
  }
}

describe('live chat connection', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakeSocket.all = [];
  });
  afterEach(() => vi.useRealTimers());

  function setup() {
    const updates: ChatUpdate[] = [];
    let historyReads = 0;
    const fetchFn = (async (url: string) => {
      if (url.includes('/api/v2/channels/')) return Response.json({ id: 1, user_id: 2, chatroom: { id: 99 } });
      if (url.endsWith('/realtime/auth/connection')) return Response.json({ data: { token: 't' } });
      if (url.endsWith('/history')) {
        historyReads += 1;
        return Response.json({ data: { messages: [kickMessage('old')] } });
      }
      return Response.json({});
    }) as unknown as typeof fetch;
    const chat = createLiveChat({
      fetchFn,
      emit: (u) => updates.push(u),
      createSocket: () => new FakeSocket() as unknown as WebSocket,
      sevenTv: { loadEmotes: async () => ({}), requestStyles: () => undefined },
    });
    const ids = (): string[] =>
      updates.flatMap((u) => (u.type === 'lines' ? u.lines.map((l) => l.id) : []));
    return { chat, updates, ids, reads: () => historyReads };
  }

  const push = (event: string, data: unknown) => ({
    push: { channel: 'chatrooms.99.v2', pub: { data: { event: `App\\Events\\${event}`, data: JSON.stringify(data) } } },
  });

  it('joins the chatroom, answers pings, and passes on messages and removals', async () => {
    const { chat, updates, ids } = setup();
    chat.open('Haiset');
    await vi.advanceTimersByTimeAsync(50);
    const ws = FakeSocket.all[0];
    ws.onopen?.();
    ws.say({ id: 1, connect: { ttl: 2699 } });
    expect(ws.sent.some((s) => s.includes('chatrooms.99.v2'))).toBe(true);
    ws.say({ id: 2, subscribe: {} }, {});
    expect(ws.sent.at(-1)).toBe('{}');
    ws.say(push('ChatMessageEvent', kickMessage('new')));
    ws.say(push('MessageDeletedEvent', { message: { id: 'new' } }), push('UserBannedEvent', { user: { id: 7 } }));
    await vi.advanceTimersByTimeAsync(200);
    expect(ids()).toContain('new');
    expect(updates).toContainEqual({ slug: 'haiset', type: 'status', status: 'live' });
    // The line has to reach the screen before the note that it was removed.
    const order = updates.map((u) => u.type);
    expect(order.indexOf('removed')).toBeGreaterThan(order.indexOf('lines'));
    expect(updates).toContainEqual({ slug: 'haiset', type: 'removedUser', senderId: 7 });
    ws.say(
      push('UserBannedEvent', {
        id: 'b1',
        user: { id: 8, username: 'bob' },
        banned_by: { username: 'ModA' },
        permanent: false,
        expires_at: new Date(Date.now() + 600_000).toISOString(),
      }),
      push('UserUnbannedEvent', { id: 'b2', user: { username: 'bob' }, unbanned_by: { username: 'ModB' } }),
    );
    const logged = updates.flatMap((u) => (u.type === 'log' ? [u.entry] : []));
    expect(logged).toMatchObject([
      { action: 'timeout', by: 'ModA', target: 'bob', detail: '10m' },
      { action: 'unban', by: 'ModB', target: 'bob' },
    ]);
    // The same raid on both feeds is one line.
    ws.say(
      push('StreamHostedEvent', { message: { numberOfViewers: 16 }, user: { id: 3, username: 'Rampik83' } }),
      push('StreamHostEvent', { host_username: 'Rampik83', number_viewers: 16, optional_message: '' }),
    );
    await vi.advanceTimersByTimeAsync(200);
    const raids = updates.flatMap((u) =>
      u.type === 'lines' ? u.lines.filter((l) => l.event?.kind === 'raid') : [],
    );
    expect(raids).toMatchObject([{ sender: 'Rampik83', event: { kind: 'raid', viewers: 16 } }]);
    expect(ws.sent.some((s) => s.includes('"chatrooms.99"'))).toBe(true);
    // A refused channel feed must not take the chat down with it.
    ws.say({ id: 4, error: { code: 103 } });
    expect(updates.some((u) => u.type === 'status' && u.status === 'polling')).toBe(false);
    chat.close();
  });

  it('reads history while the socket is down, reconnects, and goes quiet when closed', async () => {
    const { chat, updates, reads } = setup();
    chat.open('haiset');
    await vi.advanceTimersByTimeAsync(50);
    const before = reads();
    FakeSocket.all[0].close();
    expect(updates.at(-1)).toMatchObject({ type: 'status', status: 'polling' });
    await vi.advanceTimersByTimeAsync(3_500);
    expect(reads()).toBeGreaterThan(before);
    expect(FakeSocket.all.length).toBeGreaterThan(1);
    chat.close();
    const count = updates.length;
    const sockets = FakeSocket.all.length;
    await vi.advanceTimersByTimeAsync(120_000);
    expect(updates).toHaveLength(count);
    expect(FakeSocket.all).toHaveLength(sockets);
  });
});
