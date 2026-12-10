import { describe, expect, it, vi } from 'vitest';
import {
  createDefaultAppState,
  createDefaultAutoChatState,
  recordAutoChatSend,
  type AutoChatState,
} from '@kick-tracker/core';
import { applyRuntimeMessage, type KeeperActions } from '../src/background/keeperEngine.js';
import {
  AUTO_CHAT_FAILURE_BACKOFF_MS,
  createAutoChatTick,
  type AutoChatDeps,
} from '../src/content/autoChat.js';
import { createChatWatcher } from '../src/content/chatWatcher.js';

const START = new Date(2026, 11, 11, 15, 0, 0).getTime();

function setup(overrides: Partial<AutoChatDeps> = {}) {
  const base = createDefaultAutoChatState();
  const env = {
    now: START,
    slug: 'streamer',
    stored: {
      ...base,
      config: {
        ...base.config,
        enabled: true,
        messages: ['one', 'two'],
        startDelaySeconds: 10,
        intervalMinutes: 1,
        jitterSeconds: 0,
      },
    } as AutoChatState,
  };
  const send = vi.fn(async (_text: string) => ({ ok: true }) as { ok: boolean; error?: string });
  const deps: AutoChatDeps = {
    now: () => env.now,
    loadState: async () => env.stored,
    readPage: () => ({ channelSlug: env.slug, playing: true, chatReady: true, blocked: false }),
    send,
    reportSent: async (sent) => {
      env.stored = recordAutoChatSend(env.stored, { ...sent, atIso: new Date(env.now).toISOString() });
    },
    withSendLock: (task) => task(),
    watcher: createChatWatcher({} as Document, () => []),
    ...overrides,
  };
  const tick = createAutoChatTick(deps);
  const run = async (seconds: number): Promise<void> => {
    for (let i = 0; i < seconds; i += 2) {
      await tick();
      env.now += 2000;
    }
  };
  return { env, send, run };
}

describe('auto-chat tick', () => {
  it('waits, sends on schedule, and stops at the daily cap', async () => {
    const { env, send, run } = setup();
    env.stored.config.maxPerSession = 3;
    await run(8);
    expect(send).not.toHaveBeenCalled();
    await run(600);
    expect(send.mock.calls.map(([text]) => text)).toEqual(['one', 'two', 'one']);
  });

  it('does not double-send when another tab sent after our last load', async () => {
    const { env, send, run } = setup();
    await run(10);
    env.stored = recordAutoChatSend(env.stored, {
      atIso: new Date(env.now).toISOString(),
      channelSlug: 'streamer',
      sessionKey: 'streamer|2026-12-11',
      text: 'one',
      source: 'scheduled',
    });
    await run(20);
    expect(send).not.toHaveBeenCalled();
  });

  it('backs off after Kick refuses a message and does not count it', async () => {
    const send = vi.fn(async () => ({ ok: false, error: 'refused' }));
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const { env, run } = setup({ send });
    await run(60);
    expect(send).toHaveBeenCalledTimes(1);
    expect(env.stored.runtime.log).toEqual([]);
    await run(AUTO_CHAT_FAILURE_BACKOFF_MS / 1000);
    expect(send).toHaveBeenCalledTimes(2);
    info.mockRestore();
  });

  it('restarts the read-first delay on a channel change', async () => {
    const { env, send, run } = setup();
    await run(8);
    env.slug = 'other';
    await run(8);
    expect(send).not.toHaveBeenCalled();
    await run(8);
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe('chat watcher', () => {
  it('records each rendered row once and forgets on reset', () => {
    const rows = [{ key: '1|a|gg', sender: 'a', text: 'gg' }];
    const watcher = createChatWatcher({} as Document, () => rows);
    watcher.poll(1000);
    rows.push({ key: '2|b|gg', sender: 'b', text: 'gg' });
    watcher.poll(2000);
    expect(watcher.getObservations()).toEqual([
      { at: 1000, sender: 'a', text: 'gg' },
      { at: 2000, sender: 'b', text: 'gg' },
    ]);
    watcher.reset();
    expect(watcher.getObservations()).toEqual([]);
  });
});

describe('auto-chat background messages', () => {
  const actions = {} as KeeperActions;

  it('saves clamped settings, records sends, and clears only the list', async () => {
    const configured = await applyRuntimeMessage(
      createDefaultAppState(),
      { type: 'AUTO_CHAT_UPDATE_CONFIG', patch: { enabled: true, messages: ['hi'], maxPerSession: 999 } },
      START,
      actions,
    );
    expect(configured.state.autoChat?.config).toMatchObject({
      enabled: true,
      messages: ['hi'],
      maxPerSession: 100,
      intervalMinutes: 10,
    });

    const key = 'streamer|2026-12-11';
    const recorded = await applyRuntimeMessage(
      configured.state,
      { type: 'AUTO_CHAT_SENT', channelSlug: 'streamer', sessionKey: key, text: 'hi', source: 'scheduled' },
      START,
      actions,
    );
    expect(recorded.state.autoChat?.runtime.log).toHaveLength(1);

    const cleared = await applyRuntimeMessage(recorded.state, { type: 'AUTO_CHAT_CLEAR_LOG' }, START, actions);
    expect(cleared.state.autoChat?.runtime.log).toEqual([]);
    expect(cleared.state.autoChat?.runtime.sessions[key].sent).toBe(1);
  });
});
