import { describe, expect, it } from 'vitest';
import {
  autoChatSessionKey,
  createDefaultAppState,
  createDefaultAutoChatSchedule,
  createDefaultAutoChatState,
  formatAutoChatMoment,
  formatMinuteOfDay,
  isInTimeWindow,
  isWeeklyTimeAllowed,
  nextScheduledLine,
  parseMinuteOfDay,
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
  type AutoChatSchedule,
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
  it('is off by default and only runs on listed channels', () => {
    expect(createDefaultAutoChatState().config.enabled).toBe(false);
    expect(createDefaultAutoChatState().config.copycat.enabled).toBe(false);
    expect(plan(makeState({ enabled: false })).action).toBe('idle');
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

describe('auto-chat send times', () => {
  // NOW is Friday 11 Dec 2026, 15:00 local time.
  const at = (day: number, h: number, m = 0) => new Date(2026, 11, day, h, m).getTime();
  const evenings = { days: [1, 2, 3, 4, 5], startMinute: 18 * 60, endMinute: 23 * 60 };
  const withSchedule = (schedule: Partial<AutoChatSchedule>, patch: Partial<AutoChatConfig> = {}) =>
    makeState({ schedule: { ...createDefaultAutoChatSchedule(), ...schedule }, ...patch });

  it('only sends inside the send times and says when the next one starts', () => {
    const state = withSchedule({ windows: [evenings] });
    expect(plan(state)).toEqual({ action: 'idle', reason: 'outside your send times, next 18:00.' });
    expect(plan(state, { nowMs: at(11, 18, 0) }).action).toBe('send');
    expect(plan(state, { nowMs: at(11, 23, 0) }).reason).toBe('outside your send times, next Mon 18:00.');
  });

  it('lets "never" times win and runs late windows past midnight', () => {
    const lateNight = { days: [5], startMinute: 22 * 60, endMinute: 2 * 60 };
    const state = withSchedule({
      windows: [lateNight],
      blackouts: [{ days: [6], startMinute: 0, endMinute: 60 }],
    });
    expect(plan(state, { nowMs: at(11, 23, 30) }).action).toBe('send');
    expect(plan(state, { nowMs: at(12, 0, 30) }).reason).toBe('inside a "never send" time, next 01:00.');
    expect(plan(state, { nowMs: at(12, 1, 30) }).action).toBe('send');
    expect(plan(state, { nowMs: at(12, 2, 0) }).action).toBe('idle');
    expect(isWeeklyTimeAllowed(state.config.schedule, 6, 90)).toBe(true);
    expect(isInTimeWindow({ days: [0], startMinute: 0, endMinute: 0 }, 0, 1439)).toBe(true);
  });

  it('keeps to the event dates', () => {
    const before = withSchedule({ startDate: '2026-12-14', windows: [evenings] });
    expect(plan(before).reason).toBe('the start date has not come yet, next Mon 18:00.');
    const over = withSchedule({ endDate: '2026-12-10' });
    expect(plan(over).reason).toBe('the end date has passed.');
    expect(plan(withSchedule({ startDate: '2026-12-11', endDate: '2026-12-11' })).action).toBe('send');
  });

  it('pauses until the given time', () => {
    const paused = makeState({ pausedUntilIso: new Date(NOW + 30 * MINUTE).toISOString() });
    expect(plan(paused).reason).toBe('paused until 15:30.');
    expect(plan(paused, { nowMs: NOW + 31 * MINUTE }).action).toBe('send');
  });

  it('shuffles without repeating the last line', () => {
    let state = makeState({ messages: ['a', 'b', 'c'], order: 'shuffle' });
    const seen = new Set<string>();
    for (let i = 0; i < 12; i += 1) {
      const line = nextScheduledLine(state) as string;
      expect(line).not.toBe(state.runtime.lastSentText);
      seen.add(line);
      state = sent(state, line, NOW + i * 20 * MINUTE);
    }
    expect(seen.size).toBe(3);
  });

  it('cleans stored schedules and reads times', () => {
    const config = normalizeAutoChatConfig({
      order: 'random',
      pausedUntilIso: 'soon',
      schedule: { windows: [{ days: [9, 5, 5, 1], startMinute: 5000, endMinute: -3 }], startDate: '12/24' },
    });
    expect(config.order).toBe('in_order');
    expect(config.pausedUntilIso).toBeNull();
    expect(config.schedule).toEqual({
      windows: [{ days: [1, 5], startMinute: 1439, endMinute: 0 }],
      blackouts: [],
      startDate: null,
      endDate: null,
    });
    expect(parseMinuteOfDay('7:05')).toBe(425);
    expect(parseMinuteOfDay('24:00')).toBeNull();
    expect(formatMinuteOfDay(425)).toBe('07:05');
    expect(formatAutoChatMoment(at(24, 20), NOW)).toBe('24 Dec 20:00');
    expect(formatAutoChatMoment(at(12, 9), NOW)).toBe('tomorrow 09:00');
  });
});
