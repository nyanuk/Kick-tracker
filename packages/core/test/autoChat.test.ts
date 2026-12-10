import { describe, expect, it } from 'vitest';
import {
  autoChatSessionKey,
  createDefaultAppState,
  createDefaultAutoChatState,
  exportStateToJson,
  findRepeatedChatMessage,
  importStateFromJson,
  isCopyableChatText,
  normalizeAutoChatConfig,
  normalizeChatText,
  parseAutoChatLines,
  planAutoChatSend,
  recordAutoChatSend,
  type AutoChatConfig,
  type AutoChatPlanInput,
  type AutoChatState,
  type ChatObservation,
} from '../src/index.js';

const NOW = new Date(2026, 11, 11, 15, 0, 0).getTime();
const MINUTE = 60_000;

function makeState(patch: Partial<AutoChatConfig> = {}): AutoChatState {
  const state = createDefaultAutoChatState();
  return {
    ...state,
    config: { ...state.config, enabled: true, messages: ['one', 'two'], jitterSeconds: 0, ...patch },
  };
}

function plan(state: AutoChatState, overrides: Partial<AutoChatPlanInput> = {}) {
  const nowMs = overrides.nowMs ?? NOW;
  const channelSlug = overrides.channelSlug ?? 'streamer';
  return planAutoChatSend({
    config: state.config,
    runtime: state.runtime,
    nowMs,
    channelSlug,
    sessionKey: autoChatSessionKey(channelSlug, nowMs),
    playing: true,
    chatReady: true,
    sessionStartedAtMs: NOW - 10 * MINUTE,
    observations: [],
    ...overrides,
  });
}

function sent(
  state: AutoChatState,
  text: string,
  atMs: number,
  channelSlug = 'streamer',
  source: 'scheduled' | 'copycat' = 'scheduled',
): AutoChatState {
  return recordAutoChatSend(state, {
    atIso: new Date(atMs).toISOString(),
    channelSlug,
    sessionKey: autoChatSessionKey(channelSlug, atMs)!,
    text,
    source,
  });
}

function train(text: string, senders: number, atMs: number): ChatObservation[] {
  return Array.from({ length: senders }, (_, i) => ({ at: atMs, sender: `user${i}`, text }));
}

describe('planAutoChatSend', () => {
  it('is off by default and stays idle when the page is not ready', () => {
    expect(createDefaultAutoChatState().config.enabled).toBe(false);
    expect(createDefaultAutoChatState().config.copycat.enabled).toBe(false);
    expect(plan(makeState({ enabled: false })).action).toBe('idle');
    expect(plan(makeState(), { chatReady: false }).action).toBe('idle');
    expect(plan(makeState(), { playing: false }).action).toBe('idle');
    expect(plan(makeState({ requirePlaying: false }), { playing: false }).action).toBe('send');
    expect(plan(makeState({ channels: ['other'] })).action).toBe('idle');
  });

  it('reads chat first, then rotates through the messages on the interval', () => {
    let state = makeState({ intervalMinutes: 5 });
    expect(plan(state, { sessionStartedAtMs: NOW - 10_000 }).action).toBe('idle');
    expect(plan(state)).toMatchObject({ action: 'send', text: 'one' });

    state = sent(state, 'one', NOW);
    expect(plan(state, { nowMs: NOW + 4 * MINUTE }).action).toBe('idle');
    expect(plan(state, { nowMs: NOW + 5 * MINUTE })).toMatchObject({ action: 'send', text: 'two' });

    // With fewer lines than sends the rotation wraps instead of stalling.
    state = sent(state, 'two', NOW + 5 * MINUTE);
    expect(plan(state, { nowMs: NOW + 10 * MINUTE })).toMatchObject({ action: 'send', text: 'one' });
  });

  it('keeps each channel daily cap when switching channels, and resets the next day', () => {
    let state = makeState({ maxPerSession: 1, intervalMinutes: 1 });
    state = sent(state, 'one', NOW, 'a');
    state = sent(state, 'two', NOW + 2 * MINUTE, 'b');
    expect(plan(state, { nowMs: NOW + 10 * MINUTE, channelSlug: 'a' }).action).toBe('idle');
    expect(plan(state, { nowMs: NOW + 10 * MINUTE, channelSlug: 'c' }).action).toBe('send');
    expect(plan(state, { nowMs: NOW + 24 * 60 * MINUTE, channelSlug: 'a' }).action).toBe('send');
  });

  it('applies the minimum gap across channels', () => {
    const state = sent(makeState({ minGapSeconds: 45 }), 'one', NOW, 'a');
    expect(plan(state, { nowMs: NOW + 30_000, channelSlug: 'b' }).action).toBe('idle');
    expect(plan(state, { nowMs: NOW + 46_000, channelSlug: 'b' }).action).toBe('send');
  });

  it('copies a repeated line once, up to its own cap', () => {
    const base = makeState({ messages: [] });
    const state: AutoChatState = {
      ...base,
      config: { ...base.config, copycat: { ...base.config.copycat, enabled: true } },
    };
    const observations = train('[emote:37226:KEKW]', 4, NOW - 20_000);
    expect(plan(state, { observations })).toMatchObject({
      action: 'send',
      source: 'copycat',
      text: '[emote:37226:KEKW]',
    });

    const after = sent(state, '[emote:37226:KEKW]', NOW, 'streamer', 'copycat');
    const later = NOW + 5 * MINUTE;
    const again = train('[emote:37226:KEKW] [emote:37226:KEKW]', 6, later - 20_000);
    expect(plan(after, { nowMs: later, observations: again }).action).toBe('idle');

    const capped = sent(after, 'gg', NOW + MINUTE, 'streamer', 'copycat');
    const fresh = train('hype', 6, later - 20_000);
    expect(plan(after, { nowMs: later, observations: fresh }).action).toBe('send');
    expect(plan(capped, { nowMs: later, observations: fresh }).action).toBe('idle');
  });
});

describe('copycat matching', () => {
  const { copycat } = createDefaultAutoChatState().config;

  it('treats stretched, repeated and emote variants as the same line', () => {
    expect(normalizeChatText('LETSGOOOO!!')).toBe(normalizeChatText('letsgooo'));
    expect(normalizeChatText('[emote:1:KEKW][emote:1:KEKW]')).toBe('kekw');
  });

  it('counts different people, not messages, and waits out the delay', () => {
    const oneSpammer = Array.from({ length: 10 }, () => ({ at: NOW - 20_000, sender: 'a', text: 'gg' }));
    expect(findRepeatedChatMessage(oneSpammer, NOW, copycat)).toBeNull();
    expect(findRepeatedChatMessage(train('gg', 4, NOW - 1000), NOW, copycat)).toBeNull();
    expect(findRepeatedChatMessage(train('gg', 4, NOW - 20_000), NOW, copycat)?.text).toBe('gg');
    expect(findRepeatedChatMessage(train('gg', 4, NOW - 5 * MINUTE), NOW, copycat)).toBeNull();
  });

  it('never copies links, mentions, commands or long lines', () => {
    for (const text of ['https://x.io', '@someone hi', '!drop', '/ban me', 'join discord', 'x'.repeat(41)]) {
      expect(isCopyableChatText(text, copycat)).toBe(false);
    }
  });
});

describe('auto-chat storage', () => {
  it('cleans message lines and clamps bad settings', () => {
    expect(parseAutoChatLines(' hi  there \r\n\nhi there\nyo')).toEqual(['hi there', 'yo']);
    const config = normalizeAutoChatConfig({ enabled: 'yes', intervalMinutes: -5, channels: [' XQC ', ''] });
    expect(config).toMatchObject({ enabled: false, intervalMinutes: 1, channels: ['xqc'] });
  });

  it('survives the save/load round trip and a merge import', () => {
    const autoChat = sent(makeState(), 'one', NOW);
    const state = { ...createDefaultAppState(), autoChat };
    const json = exportStateToJson(state);
    const replaced = importStateFromJson(json, createDefaultAppState(), 'replace');
    expect(replaced.ok && replaced.state.autoChat).toEqual(autoChat);
    const merged = importStateFromJson(exportStateToJson(createDefaultAppState()), state, 'merge');
    expect(merged.ok && merged.state.autoChat).toEqual(autoChat);
  });
});
