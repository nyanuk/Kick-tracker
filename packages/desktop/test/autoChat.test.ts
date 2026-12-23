import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDefaultAutoChatState, type AutoChatConfig } from '@kick-tracker/core';
import { createAutoChatRunner, type AutoChatActions } from '../src/main/autoChat.js';
import { createDesktopKeeperEngine, type DesktopKeeperActions } from '../src/main/desktopKeeper.js';
import { createFileStore } from '../src/main/fileStore.js';
import { fetchChatChannel, fetchChatHistory, sendKickChatMessage } from '../src/main/kickChat.js';

const START = new Date(2026, 11, 11, 15, 0, 0).getTime();
const TICK_MS = 15_000;

function makeActions(overrides: Partial<AutoChatActions> = {}) {
  const { sendChatMessage, ...rest } = overrides;
  return {
    fetchChatChannel: vi.fn(async () => ({ channelId: 1, chatroomId: 2, isLive: true })),
    fetchChatHistory: vi.fn(async () => []),
    sendChatMessage: vi.fn<AutoChatActions['sendChatMessage']>(
      sendChatMessage ?? (async () => ({ ok: true })),
    ),
    ...rest,
  };
}

function setup(config: Partial<AutoChatConfig>, overrides: Partial<AutoChatActions> = {}) {
  const actions = makeActions(overrides);
  const runner = createAutoChatRunner(actions);
  const base = createDefaultAutoChatState();
  const env = {
    now: START,
    watchedSlug: 'watched' as string | null,
    myUsername: null as string | null,
    status: null as string | null,
    autoChat: {
      ...base,
      config: {
        ...base.config,
        enabled: true,
        messages: ['one', 'two'],
        startDelaySeconds: 30,
        intervalMinutes: 1,
        jitterSeconds: 0,
        ...config,
      },
    },
  };
  const input = () => ({
    autoChat: env.autoChat,
    watchedSlug: env.watchedSlug,
    myUsername: env.myUsername,
    nowMs: env.now,
  });
  const run = async (minutes: number): Promise<void> => {
    for (let t = 0; t < minutes * 60_000; t += TICK_MS) {
      const res = await runner.tick(input());
      env.autoChat = res.autoChat;
      env.status = res.status;
      env.now += TICK_MS;
    }
  };
  return { env, actions, runner, run, input };
}

describe('auto-chat runner', () => {
  it('waits, sends in order on the watched channel, and stops at the daily limit', async () => {
    const { env, actions, run } = setup({ maxPerSession: 3 });
    await run(0.5);
    expect(actions.sendChatMessage).not.toHaveBeenCalled();
    expect(env.status).toBe('watched: starting in about 1 min.');
    await run(10);
    expect(actions.sendChatMessage.mock.calls).toEqual([
      [2, 'one'],
      [2, 'two'],
      [2, 'one'],
    ]);
    expect(env.status).toBe('watched: daily limit reached.');
  });

  it('uses the listed channels even when the player is stopped', async () => {
    const { env, actions, run } = setup({ channels: ['aaa', 'bbb'], maxPerSession: 1 });
    env.watchedSlug = null;
    await run(5);
    expect(env.autoChat.runtime.log.map((entry) => entry.channelSlug)).toEqual(['aaa', 'bbb']);
    expect(actions.sendChatMessage).toHaveBeenCalledTimes(2);
  });

  it('explains itself when there is no channel, and does nothing while off', async () => {
    const idle = setup({});
    idle.env.watchedSlug = null;
    await idle.run(2);
    expect(idle.env.status).toContain('no channel is listed');

    const off = setup({ enabled: false });
    await off.run(2);
    expect(off.env.status).toBeNull();
    expect(off.actions.fetchChatChannel).not.toHaveBeenCalled();
  });

  it('holds back while the stream is offline unless told otherwise', async () => {
    const offline = { fetchChatChannel: async () => ({ channelId: 1, chatroomId: 2, isLive: false }) };
    const waiting = setup({}, offline);
    await waiting.run(3);
    expect(waiting.actions.sendChatMessage).not.toHaveBeenCalled();
    expect(waiting.env.status).toBe('watched: waiting for the stream to go live.');

    const anyway = setup({ liveOnly: false }, offline);
    await anyway.run(1);
    expect(anyway.actions.sendChatMessage).toHaveBeenCalledTimes(1);
  });

  it('shows why Kick refused, waits two minutes, and does not count the message', async () => {
    const sendChatMessage = vi.fn(async () => ({ ok: false, error: 'this chat is subscribers-only' }));
    const { env, run } = setup({}, { sendChatMessage });
    await run(2);
    expect(sendChatMessage).toHaveBeenCalledTimes(1);
    expect(env.status).toBe('watched: not sent, this chat is subscribers-only.');
    expect(env.autoChat.runtime.log).toEqual([]);
    await run(1);
    expect(sendChatMessage).toHaveBeenCalledTimes(2);
  });

  it('skips a line Kick refuses for its text and keeps the rotation going', async () => {
    const sendChatMessage = vi.fn(async (_room: number, text: string) =>
      text === 'see x.al'
        ? { ok: false, error: 'links are not allowed in this chat', lineRefused: true }
        : { ok: true },
    );
    const { env, run } = setup({ messages: ['see x.al', 'two', 'three'] }, { sendChatMessage });
    await run(2);
    expect(sendChatMessage.mock.calls.map((call) => call[1])).toEqual(['see x.al', 'two', 'three']);
    expect(env.status).toContain('skipping "see x.al": links are not allowed in this chat');
    await run(2);
    expect(sendChatMessage.mock.calls.map((call) => call[1]).slice(3)).toEqual(['two', 'three']);

    // Editing the refused line lets it be tried again.
    env.autoChat = {
      ...env.autoChat,
      config: { ...env.autoChat.config, messages: ['see you', 'two', 'three'] },
    };
    await run(1);
    expect(env.status).not.toContain('skipping');
  });

  it('copies a line several people repeat, counting each chat message once', async () => {
    const { copycat } = createDefaultAutoChatState().config;
    const line = (i: number) => ({ id: `m${i}`, at: START + 20_000, sender: `user${i}`, text: 'gg' });
    let visible = [0, 1, 2].map(line);
    const { env, actions, run } = setup(
      { messages: [], copycat: { ...copycat, enabled: true } },
      { fetchChatHistory: vi.fn(async () => visible) },
    );
    env.now = START + 20_000;
    await run(0.75);
    expect(actions.sendChatMessage).not.toHaveBeenCalled();

    env.now = START + 60_000;
    visible = [3, 4, 5, 6].map((i) => ({ ...line(i), at: START + 45_000 }));
    await run(3);
    expect(actions.sendChatMessage.mock.calls).toEqual([[2, 'gg']]);
    expect(env.autoChat.runtime.log[0].source).toBe('copycat');
  });

  it('sends one on demand and reports what is missing', async () => {
    const { actions, runner, input } = setup({ enabled: false });
    const res = await runner.sendNow(input());
    expect(res.error).toBeUndefined();
    expect(res.autoChat.runtime.log).toHaveLength(1);
    expect(actions.sendChatMessage).toHaveBeenCalledWith(2, 'one');

    const empty = setup({ messages: [] });
    expect((await empty.runner.sendNow(empty.input())).error).toContain('at least one message');
  });

  it('catches pings even while paused, and sends replies without using the daily cap', async () => {
    const history = [
      { id: 'old', at: START - 60_000, sender: 'v0', text: '@me from before' },
      { id: 'm1', at: START + 5_000, sender: 'v1', text: 'are you there @Me' },
      { id: 'r1', at: START + 6_000, sender: 'v2', text: 'agreed', replyToSender: 'me' },
      { id: 'x', at: START + 7_000, sender: 'v3', text: 'unrelated' },
    ];
    const { env, runner, input, actions } = setup(
      { pausedUntilIso: new Date(START + 60 * 60_000).toISOString() },
      { fetchChatHistory: vi.fn(async () => history) },
    );
    env.myUsername = 'me';
    const first = await runner.tick(input());
    expect(first.newMentions?.map((m) => m.id)).toEqual(['m1', 'r1']);
    expect(first.status).toContain('paused until');
    env.autoChat = first.autoChat;
    env.now += TICK_MS;
    const second = await runner.tick(input());
    expect(second.newMentions).toBeUndefined();
    expect(second.autoChat.runtime.mentions).toHaveLength(2);

    const replied = await runner.reply(
      { ...input(), autoChat: second.autoChat },
      { channelSlug: 'Watched', text: '  @v1   yes  ', mentionId: 'm1' },
    );
    expect(replied.error).toBeUndefined();
    expect(actions.sendChatMessage).toHaveBeenCalledWith(2, '@v1 yes');
    expect(replied.autoChat.runtime.mentions.find((m) => m.id === 'm1')?.answeredAt).not.toBeNull();
    expect(replied.autoChat.runtime.sessions).toEqual({});
    expect((await runner.reply(input(), { channelSlug: 'x', text: ' ', mentionId: null })).error).toBe(
      'Write a message first.',
    );
  });
});

describe('kick chat requests', () => {
  const reply = (status: number, body: unknown) =>
    vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      new Response(JSON.stringify(body), { status }),
    );
  const send = (fetchFn: typeof fetch, sessionToken: string | null = 'tok') =>
    sendKickChatMessage({ chatroomId: 42, text: 'hi', sessionToken, fetchFn, nowMs: 1234 });

  it("posts what Kick's own chat box posts", async () => {
    const fetchFn = reply(200, { status: { error: false, code: 200 }, data: { id: 'x' } });
    expect(await send(fetchFn)).toEqual({ ok: true });
    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe('https://kick.com/api/v2/messages/send/42');
    expect(init).toMatchObject({ method: 'POST', headers: { Authorization: 'Bearer tok' } });
    expect(JSON.parse(String(init?.body))).toEqual({
      content: 'hi',
      type: 'message',
      message_ref: '1234',
    });
  });

  it('turns every kind of refusal into a readable reason', async () => {
    const refusal = { status: { error: true, code: 400, message: 'SLOW_MODE_ERROR' } };
    expect((await send(reply(200, refusal))).error).toBe('this chat is in slow mode');
    expect(await send(reply(200, refusal))).not.toHaveProperty('lineRefused');
    const link = { status: { error: true, code: 400, message: 'NO_LINKS_ERROR' } };
    expect(await send(reply(200, link))).toEqual({
      ok: false,
      error: 'links are not allowed in this chat',
      lineRefused: true,
    });
    expect((await send(reply(400, refusal))).error).toBe('this chat is in slow mode');
    expect((await send(reply(403, { message: 'User is not authenticated.' }))).error).toContain(
      'sign in again',
    );
    expect((await send(reply(500, 'oops'))).error).toContain('HTTP 500');
    expect((await send(vi.fn().mockRejectedValue(new Error('offline')))).error).toBe(
      'Kick did not answer',
    );
    const untouched = reply(200, {});
    expect((await send(untouched, null)).error).toContain('not signed in');
    expect(untouched).not.toHaveBeenCalled();
  });

  it('reads channel ids, live state and chat history', async () => {
    const channel = { id: 7, chatroom: { id: 8 }, livestream: { is_live: true } };
    expect(await fetchChatChannel('x', reply(200, channel))).toEqual({
      channelId: 7,
      chatroomId: 8,
      isLive: true,
    });
    expect(
      (await fetchChatChannel('x', reply(200, { ...channel, livestream: null })))?.isLive,
    ).toBe(false);
    expect(await fetchChatChannel('x', reply(404, {}))).toBeNull();

    const messages = [
      { id: 'a', content: 'gg', sender: { username: 'U' }, created_at: '2026-12-11T07:57:32Z' },
      { id: 'b', content: 'no sender', created_at: '2026-12-11T07:57:32Z' },
    ];
    const replyLine = {
      id: 'c',
      content: 'yes',
      sender: { username: 'V' },
      created_at: '2026-12-11T07:57:33Z',
      metadata: JSON.stringify({ original_sender: { id: 1, username: 'Me' } }),
    };
    expect(await fetchChatHistory(7, reply(200, { data: { messages: [...messages, replyLine] } }))).toEqual([
      { id: 'a', at: Date.parse('2026-12-11T07:57:32Z'), sender: 'U', text: 'gg', replyToSender: null },
      { id: 'c', at: Date.parse('2026-12-11T07:57:33Z'), sender: 'V', text: 'yes', replyToSender: 'Me' },
    ]);
  });
});

describe('auto-chat in the engine', () => {
  const dirs: string[] = [];
  afterEach(async () => {
    await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  it('saves settings, sends on its tick, and remembers it on disk', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kt-autochat-'));
    dirs.push(dir);
    const chat = makeActions();
    const actions = {
      navigateWorker: async () => {},
      reloadWorker: async () => {},
      setWorkerMuted: async () => {},
      sendWorkerCommand: async () => {},
      notify: async () => {},
      ...chat,
    } as DesktopKeeperActions;
    const engine = createDesktopKeeperEngine({ store: createFileStore(dir), actions });

    expect(await engine.runAutoChat(START)).toBeNull();
    const patch = { enabled: true, messages: ['hello'], channels: ['Streamer'], startDelaySeconds: 0 };
    await engine.dispatchAction({ type: 'AUTO_CHAT_UPDATE_CONFIG', patch }, START);
    const snap = await engine.runAutoChat(START);
    expect(chat.sendChatMessage).toHaveBeenCalledWith(2, 'hello');
    expect(snap?.status.autoChatStatus).toBe('streamer: sent "hello".');

    const reloaded = await createFileStore(dir).loadAppState();
    expect(reloaded.autoChat?.config.channels).toEqual(['streamer']);
    expect(reloaded.autoChat?.runtime.log).toHaveLength(1);

    chat.sendChatMessage.mockResolvedValue({ ok: false, error: 'this chat is in slow mode' });
    const refused = await engine.dispatchAction({ type: 'AUTO_CHAT_SEND_NOW' }, START + 60_000);
    expect(refused).toMatchObject({ ok: false, error: 'streamer: not sent, this chat is in slow mode.' });

    chat.sendChatMessage.mockResolvedValue({ ok: true });
    const replied = await engine.dispatchAction(
      { type: 'AUTO_CHAT_REPLY', channelSlug: 'streamer', text: 'thanks!' },
      START + 120_000,
    );
    expect(replied.ok).toBe(true);
    expect(replied.snapshot.appState.autoChat?.runtime.log.at(-1)).toMatchObject({
      source: 'reply',
      text: 'thanks!',
    });
    expect(engine.takeAutoChatMentions()).toEqual([]);

    const cleared = await engine.dispatchAction({ type: 'AUTO_CHAT_CLEAR_LOG' });
    expect(cleared.snapshot.appState.autoChat?.runtime.log).toEqual([]);
    const off = await engine.dispatchAction({ type: 'AUTO_CHAT_UPDATE_CONFIG', patch: { enabled: false } });
    expect(off.snapshot.status.autoChatStatus).toBeNull();
  });
});
