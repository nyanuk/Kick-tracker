import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CURRENT_SCHEMA_VERSION,
  computeStreakTimers,
  createDefaultAppState,
  type AppState,
  type ChannelLiveInfo,
} from '@kick-tracker/core';
import type { ExtensionRuntimeMessage, TabCommandMessage } from '../src/shared/messages.js';
import type { StorageAreaLike } from '../src/shared/storageClient.js';
import {
  WATCHDOG_STORAGE_KEY,
  applyRuntimeMessage,
  dispatchCycleNotifications,
  handlePlaybackHeartbeat,
  resetKeeperWatchdogState,
  runKeeperPollCycle,
  runWatchdogCheck,
  type KeeperActions,
} from '../src/background/keeperEngine.js';
import {
  NOTIFIER_STORAGE_KEY,
  createNotifier,
  defaultNotifier,
} from '../src/background/notifier.js';
import {
  createChromeKeeperActions,
  executePollAlarmCycle,
  fetchChannelLiveMap,
  reconcileKeeperStartup,
  reconcileMissingKeeperTab,
} from '../src/background/serviceWorker.js';
import { STORAGE_KEY, createStorageClient } from '../src/shared/storageClient.js';

interface MockActionsHandle {
  actions: KeeperActions;
  sentCommands: Array<{ tabId: number; command: TabCommandMessage }>;
  notifications: Array<{ key: string; title: string; message: string }>;
  reloadedTabIds: number[];
  updatedUrls: Array<{ tabId: number; url: string }>;
  muteChanges: Array<{ tabId: number; muted: boolean }>;
  removedTabIds: number[];
  createdSurfaces: Array<{ mode: string; url: string; muted: boolean }>;
}

function createMockActions(nextTabId = 101, nextWindowId = 201): MockActionsHandle {
  const sentCommands: Array<{ tabId: number; command: TabCommandMessage }> = [];
  const notifications: Array<{ key: string; title: string; message: string }> = [];
  const reloadedTabIds: number[] = [];
  const updatedUrls: Array<{ tabId: number; url: string }> = [];
  const muteChanges: Array<{ tabId: number; muted: boolean }> = [];
  const removedTabIds: number[] = [];
  const createdSurfaces: Array<{ mode: string; url: string; muted: boolean }> = [];

  const actions: KeeperActions = {
    createKeeperSurface: vi.fn(async (mode, url, muted) => {
      createdSurfaces.push({ mode, url, muted });
      return { tabId: nextTabId, windowId: mode === 'compact_window' ? nextWindowId : null };
    }),
    updateTabUrl: vi.fn(async (tabId, url) => {
      updatedUrls.push({ tabId, url });
    }),
    setTabMuted: vi.fn(async (tabId, muted) => {
      muteChanges.push({ tabId, muted });
    }),
    reloadTab: vi.fn(async (tabId) => {
      reloadedTabIds.push(tabId);
    }),
    removeTab: vi.fn(async (tabId) => {
      removedTabIds.push(tabId);
    }),
    sendTabCommand: vi.fn(async (tabId, command) => {
      sentCommands.push({ tabId, command });
    }),
    notify: vi.fn(async (key, title, message) => {
      notifications.push({ key, title, message });
    }),
    openDashboard: vi.fn(async () => {}),
  };

  return {
    actions,
    sentCommands,
    notifications,
    reloadedTabIds,
    updatedUrls,
    muteChanges,
    removedTabIds,
    createdSurfaces,
  };
}

function createMockStorageArea(initial: Record<string, unknown> = {}): {
  area: StorageAreaLike;
  store: Record<string, unknown>;
} {
  const store: Record<string, unknown> = { ...initial };
  const area: StorageAreaLike = {
    async get(keys) {
      if (typeof keys === 'string') {
        return keys in store ? { [keys]: structuredClone(store[keys]) } : {};
      }
      if (Array.isArray(keys)) {
        const out: Record<string, unknown> = {};
        for (const k of keys) {
          if (k in store) out[k] = structuredClone(store[k]);
        }
        return out;
      }
      return structuredClone(store);
    },
    async set(items) {
      for (const [k, v] of Object.entries(items)) {
        store[k] = structuredClone(v);
      }
    },
  };
  return { area, store };
}

function makeHeartbeat(
  overrides: Partial<Extract<ExtensionRuntimeMessage, { type: 'PLAYBACK_HEARTBEAT' }>['heartbeat']>,
  nowMs: number,
): Extract<ExtensionRuntimeMessage, { type: 'PLAYBACK_HEARTBEAT' }> {
  return {
    type: 'PLAYBACK_HEARTBEAT',
    heartbeat: {
      channelSlug: 'xqc',
      videoExists: true,
      paused: false,
      currentTime: 100,
      readyState: 4,
      isLive: true,
      isAuthOrChallengePage: false,
      at: new Date(nowMs).toISOString(),
      ...overrides,
    },
  };
}

describe('keeperEngine & notifier & serviceWorker', () => {
  beforeEach(async () => {
    resetKeeperWatchdogState();
    await defaultNotifier.reset();
  });

  it('detects live playback stall >= 45s, sends SOFT_PLAY_RECOVER first, reloads with exponential backoff (30s->60s->120s->300s) capped at 5 reloads, and resets after 30s healthy playback', async () => {
    const mock = createMockActions();
    let state = createDefaultAppState('2026-11-28T16:00:00.000Z');
    state.keeperConfig.enabled = true;
    state.keeperConfig.priorityChannels = ['xqc'];
    state.keeperRuntime.keeperTabId = 42;
    state.keeperRuntime.activeChannelSlug = 'xqc';
    state.keeperRuntime.activeSource = 'priority';

    const t0 = Date.parse('2026-11-28T16:00:00.000Z');

    // t=0s: initial live heartbeat sets baseline currentTime = 100
    state = await handlePlaybackHeartbeat(state, makeHeartbeat({ currentTime: 100 }, t0), t0, mock.actions, 42);
    expect(mock.sentCommands).toHaveLength(0);
    expect(mock.reloadedTabIds).toHaveLength(0);

    // t=30s: still < 45s threshold -> no recovery yet
    state = await handlePlaybackHeartbeat(
      state,
      makeHeartbeat({ currentTime: 100 }, t0 + 30_000),
      t0 + 30_000,
      mock.actions,
      42,
    );
    expect(mock.sentCommands).toHaveLength(0);

    // t=45s: unchanged for 45s -> sends SOFT_PLAY_RECOVER first
    state = await handlePlaybackHeartbeat(
      state,
      makeHeartbeat({ currentTime: 100 }, t0 + 45_000),
      t0 + 45_000,
      mock.actions,
      42,
    );
    expect(state.keeperRuntime.playbackState).toBe('stalled');
    expect(mock.sentCommands).toEqual([{ tabId: 42, command: { type: 'SOFT_PLAY_RECOVER' } }]);
    expect(mock.reloadedTabIds).toHaveLength(0);
    expect(state.keeperRuntime.healthLog.some((e) => e.event === 'soft_play_recovery')).toBe(true);

    // t=60s (15s after soft recovery): still stalled -> reload #1
    state = await handlePlaybackHeartbeat(
      state,
      makeHeartbeat({ currentTime: 100 }, t0 + 60_000),
      t0 + 60_000,
      mock.actions,
      42,
    );
    expect(mock.reloadedTabIds).toEqual([42]);
    expect(state.keeperRuntime.consecutiveReloads).toBe(1);

    // t=75s (15s after reload #1, backoff requires 30s) -> does NOT reload yet
    state = await handlePlaybackHeartbeat(
      state,
      makeHeartbeat({ currentTime: 100 }, t0 + 75_000),
      t0 + 75_000,
      mock.actions,
      42,
    );
    expect(mock.reloadedTabIds).toHaveLength(1);

    // t=90s (30s after reload #1) -> reload #2
    state = await handlePlaybackHeartbeat(
      state,
      makeHeartbeat({ currentTime: 100 }, t0 + 90_000),
      t0 + 90_000,
      mock.actions,
      42,
    );
    expect(mock.reloadedTabIds).toHaveLength(2);
    expect(state.keeperRuntime.consecutiveReloads).toBe(2);

    // t=135s (45s after reload #2, backoff requires 60s) -> does NOT reload yet
    state = await handlePlaybackHeartbeat(
      state,
      makeHeartbeat({ currentTime: 100 }, t0 + 135_000),
      t0 + 135_000,
      mock.actions,
      42,
    );
    expect(mock.reloadedTabIds).toHaveLength(2);

    // t=150s (60s after reload #2) -> reload #3
    state = await handlePlaybackHeartbeat(
      state,
      makeHeartbeat({ currentTime: 100 }, t0 + 150_000),
      t0 + 150_000,
      mock.actions,
      42,
    );
    expect(mock.reloadedTabIds).toHaveLength(3);
    expect(state.keeperRuntime.consecutiveReloads).toBe(3);

    // t=269s (119s after reload #3, backoff requires 120s) -> does NOT reload yet
    state = await handlePlaybackHeartbeat(
      state,
      makeHeartbeat({ currentTime: 100 }, t0 + 269_000),
      t0 + 269_000,
      mock.actions,
      42,
    );
    expect(mock.reloadedTabIds).toHaveLength(3);

    // t=270s (120s after reload #3) -> reload #4
    state = await handlePlaybackHeartbeat(
      state,
      makeHeartbeat({ currentTime: 100 }, t0 + 270_000),
      t0 + 270_000,
      mock.actions,
      42,
    );
    expect(mock.reloadedTabIds).toHaveLength(4);
    expect(state.keeperRuntime.consecutiveReloads).toBe(4);

    // t=569s (299s after reload #4, backoff requires 300s) -> does NOT reload yet
    state = await handlePlaybackHeartbeat(
      state,
      makeHeartbeat({ currentTime: 100 }, t0 + 569_000),
      t0 + 569_000,
      mock.actions,
      42,
    );
    expect(mock.reloadedTabIds).toHaveLength(4);

    // t=570s (300s after reload #4) -> reload #5 (cap)
    state = await handlePlaybackHeartbeat(
      state,
      makeHeartbeat({ currentTime: 100 }, t0 + 570_000),
      t0 + 570_000,
      mock.actions,
      42,
    );
    expect(mock.reloadedTabIds).toHaveLength(5);
    expect(state.keeperRuntime.consecutiveReloads).toBe(5);

    // Still stalled after 5th reload -> pauses recovery for 5m and sends Action Needed once, no 6th reload
    state = await handlePlaybackHeartbeat(
      state,
      makeHeartbeat({ currentTime: 100 }, t0 + 585_000),
      t0 + 585_000,
      mock.actions,
      42,
    );
    state = await handlePlaybackHeartbeat(
      state,
      makeHeartbeat({ currentTime: 100 }, t0 + 700_000),
      t0 + 700_000,
      mock.actions,
      42,
    );
    expect(mock.reloadedTabIds).toHaveLength(5);
    expect(mock.notifications.filter((n) => n.title === 'Action Needed')).toHaveLength(1);

    // Now test healthy recovery reset: 30s of healthy advancing playback resets consecutiveReloads = 0
    const mock2 = createMockActions();
    resetKeeperWatchdogState();
    let recoverState = createDefaultAppState('2026-11-28T17:00:00.000Z');
    recoverState.keeperConfig.enabled = true;
    recoverState.keeperRuntime.keeperTabId = 55;
    recoverState.keeperRuntime.consecutiveReloads = 3;
    recoverState.keeperRuntime.playbackState = 'stalled';

    const r0 = Date.parse('2026-11-28T17:00:00.000Z');
    recoverState = await handlePlaybackHeartbeat(
      recoverState,
      makeHeartbeat({ currentTime: 10 }, r0),
      r0,
      mock2.actions,
      55,
    );
    recoverState = await handlePlaybackHeartbeat(
      recoverState,
      makeHeartbeat({ currentTime: 25 }, r0 + 15_000),
      r0 + 15_000,
      mock2.actions,
      55,
    );
    expect(recoverState.keeperRuntime.playbackState).toBe('playing');
    expect(recoverState.keeperRuntime.consecutiveReloads).toBe(3);

    recoverState = await handlePlaybackHeartbeat(
      recoverState,
      makeHeartbeat({ currentTime: 40 }, r0 + 30_000),
      r0 + 30_000,
      mock2.actions,
      55,
    );
    expect(recoverState.keeperRuntime.consecutiveReloads).toBe(3);

    recoverState = await handlePlaybackHeartbeat(
      recoverState,
      makeHeartbeat({ currentTime: 55 }, r0 + 45_000),
      r0 + 45_000,
      mock2.actions,
      55,
    );
    expect(recoverState.keeperRuntime.consecutiveReloads).toBe(0);
    expect(recoverState.keeperRuntime.playbackState).toBe('playing');
  });

  it('Review Focus (Auth block): immediately sets playbackState=auth_blocked, disables autoClaimEnabled, runs zero reloads/switches, and emits one deduplicated Action Needed notification', async () => {
    const mock = createMockActions();
    let state = createDefaultAppState('2026-11-28T16:00:00.000Z');
    state.keeperConfig.enabled = true;
    state.keeperConfig.autoClaimEnabled = true;
    state.keeperConfig.priorityChannels = ['xqc', 'summit1g'];
    state.keeperRuntime.keeperTabId = 77;
    state.keeperRuntime.activeChannelSlug = 'summit1g';
    state.keeperRuntime.activeSource = 'priority';
    state.keeperRuntime.playbackState = 'playing';

    const t0 = Date.parse('2026-11-28T16:00:00.000Z');

    // First auth/challenge heartbeat
    state = await handlePlaybackHeartbeat(
      state,
      makeHeartbeat(
        {
          channelSlug: 'summit1g',
          videoExists: false,
          paused: true,
          currentTime: 0,
          isLive: false,
          isAuthOrChallengePage: true,
        },
        t0,
      ),
      t0,
      mock.actions,
      77,
    );

    expect(state.keeperRuntime.playbackState).toBe('auth_blocked');
    expect(state.keeperConfig.autoClaimEnabled).toBe(false);
    expect(state.keeperRuntime.healthLog.some((h) => h.event === 'auth_blocked')).toBe(true);
    expect(mock.reloadedTabIds).toHaveLength(0);
    expect(mock.updatedUrls).toHaveLength(0);
    expect(mock.sentCommands).toHaveLength(0);
    expect(mock.notifications).toHaveLength(1);
    expect(mock.notifications[0].title).toBe('Action Needed');

    // Repeated auth heartbeats + poll cycle + watchdog check must NOT reload, navigate, or spam Action Needed
    state = await handlePlaybackHeartbeat(
      state,
      makeHeartbeat({ isAuthOrChallengePage: true, videoExists: false, paused: true, isLive: false }, t0 + 15_000),
      t0 + 15_000,
      mock.actions,
      77,
    );
    state = await runKeeperPollCycle(
      state,
      { xqc: { slug: 'xqc', isLive: true } },
      t0 + 60_000,
      mock.actions,
    );
    state = await runWatchdogCheck(state, t0 + 120_000, mock.actions);

    expect(state.keeperRuntime.playbackState).toBe('auth_blocked');
    expect(mock.reloadedTabIds).toHaveLength(0);
    expect(mock.updatedUrls).toHaveLength(0);
    expect(mock.sentCommands).toHaveLength(0);
    expect(mock.notifications).toHaveLength(1);
  });

  it('Review Focus (API + DOM unpack merge): TAP_API_PAYLOAD followed within 60s by DOM_REWARDS_SNAPSHOT for the same reward produces exactly 1 entry in rewardUnpacks', async () => {
    const mock = createMockActions();
    let state = createDefaultAppState('2026-11-28T16:00:00.000Z');
    const t0 = Date.parse('2026-11-28T16:00:10.000Z');
    const t1 = t0 + 30_000;

    const apiRes = await applyRuntimeMessage(
      state,
      {
        type: 'TAP_API_PAYLOAD',
        endpointPath: '/api/v2/rewards/open',
        capturedAt: new Date(t0).toISOString(),
        payload: {
          case_type: 'daily',
          case_name: 'Daily Reward',
          item_name: 'FEELSCOMFYMAN',
          item_category: 'emote',
          rarity: 'rare',
          is_duplicate: true,
          bonus_watch_minutes: 25,
        },
      },
      t0,
      mock.actions,
      42,
    );
    state = apiRes.state;
    expect(state.rewardUnpacks).toHaveLength(1);

    const domRes = await applyRuntimeMessage(
      state,
      {
        type: 'DOM_REWARDS_SNAPSHOT',
        capturedAt: new Date(t1).toISOString(),
        snapshot: {
          caseTitle: 'Daily Reward',
          outcomeHeading: 'You Already Have This Reward!',
          bonusWatchText: '+25m watch time to Level 64',
          itemTypeText: 'EMOTE',
          itemNameText: 'FEELSCOMFYMAN',
          activeRarityDotIndex: 2,
          resetFooterText: 'Daily Reward resets at Nov 29, 01:00 AM',
        },
      },
      t1,
      mock.actions,
      42,
    );
    state = domRes.state;

    expect(state.rewardUnpacks).toHaveLength(1);
    expect(state.rewardUnpacks[0]).toMatchObject({
      caseType: 'daily',
      itemName: 'FEELSCOMFYMAN',
      rarity: 'rare',
      isDuplicate: true,
      bonusWatchMinutes: 25,
      source: 'auto_api',
    });
  });

  it('switches to Priority #1 on snap-back via updateTabUrl and emits Priority #1 Live notification when enabled', async () => {
    const mock = createMockActions();
    let state = createDefaultAppState('2026-11-28T16:00:00.000Z');
    state.keeperConfig.enabled = true;
    state.keeperConfig.priorityChannels = ['xqc', 'summit1g'];
    state.keeperConfig.ecoMode160p = true;
    state.keeperConfig.tabMute = true;
    state.keeperRuntime.keeperTabId = 88;
    state.keeperRuntime.activeChannelSlug = 'summit1g';
    state.keeperRuntime.activeSource = 'priority';
    state.uiPrefs.notifications.priorityLive = true;

    const liveMap: Record<string, ChannelLiveInfo> = {
      xqc: { slug: 'xqc', isLive: true, viewerCount: 55000 },
      summit1g: { slug: 'summit1g', isLive: true, viewerCount: 18000 },
    };

    const t0 = Date.parse('2026-11-28T16:10:00.000Z');
    state = await runKeeperPollCycle(state, liveMap, t0, mock.actions);

    expect(mock.updatedUrls).toEqual([{ tabId: 88, url: 'https://kick.com/xqc' }]);
    expect(mock.muteChanges).toContainEqual({ tabId: 88, muted: true });
    expect(mock.sentCommands).toContainEqual({ tabId: 88, command: { type: 'APPLY_ECO_QUALITY' } });
    expect(state.keeperRuntime.activeChannelSlug).toBe('xqc');
    expect(state.keeperRuntime.activeSource).toBe('priority');
    expect(state.keeperRuntime.lastSwitchAt).toBe(new Date(t0).toISOString());
    expect(state.keeperRuntime.healthLog.some((e) => e.event === 'switched_priority')).toBe(true);
    expect(mock.notifications).toHaveLength(1);
    expect(mock.notifications[0].title).toBe('Priority #1 Live');

    // Respects priorityLive = false
    const mockQuiet = createMockActions();
    let quietState = createDefaultAppState('2026-11-28T16:00:00.000Z');
    quietState.keeperConfig.enabled = true;
    quietState.keeperConfig.priorityChannels = ['xqc'];
    quietState.keeperRuntime.keeperTabId = 89;
    quietState.keeperRuntime.activeChannelSlug = 'fallbackguy';
    quietState.keeperRuntime.activeSource = 'fallback';
    quietState.uiPrefs.notifications.priorityLive = false;

    quietState = await runKeeperPollCycle(quietState, liveMap, t0, mockQuiet.actions);
    expect(mockQuiet.updatedUrls).toEqual([{ tabId: 89, url: 'https://kick.com/xqc' }]);
    expect(mockQuiet.notifications).toHaveLength(0);
  });

  it('dispatchCycleNotifications fires Streak Saver and 3-Hour Case Ready once per cycle and deduplicates repeated calls', async () => {
    const state = createDefaultAppState('2026-11-28T20:00:00.000Z');
    state.streakState.currentStreakDays = 90;
    state.streakState.dailyResetAtIso = '2026-11-29T01:00:00.000Z';
    state.streakState.watchCaseName = 'Sunset Reward Case';
    state.streakState.watchCaseProgressMinutes = 180;
    state.streakState.watchCaseTargetMinutes = 180;
    state.streakState.updatedAt = '2026-11-28T23:30:00.000Z';
    state.uiPrefs.notifications.streakWarningHoursBeforeReset = 2;

    const nowMs = Date.parse('2026-11-28T23:30:00.000Z'); // 1.5h before reset (< 2h warning)
    const sent: Array<{ key: string; title: string; message: string }> = [];
    const notifyFn = vi.fn(async (key: string, title: string, message: string) => {
      sent.push({ key, title, message });
    });

    await dispatchCycleNotifications(state, nowMs, notifyFn);
    await dispatchCycleNotifications(state, nowMs + 60_000, notifyFn);

    expect(sent).toHaveLength(2);
    expect(sent.map((s) => s.title).sort()).toEqual(['3-Hour Case Ready', 'Streak Saver']);

    // Next cycle should fire again
    const nextCycleState: AppState = {
      ...state,
      streakState: {
        ...state.streakState,
        dailyResetAtIso: '2026-11-30T01:00:00.000Z',
        updatedAt: '2026-11-29T23:30:00.000Z',
      },
    };
    const nextCycleNowMs = Date.parse('2026-11-29T23:30:00.000Z');
    await dispatchCycleNotifications(nextCycleState, nextCycleNowMs, notifyFn);
    expect(sent).toHaveLength(4);
  });

  it('persists notification deduplication in chrome.storage.local across notifier instances (MV3 restart)', async () => {
    const { area, store } = createMockStorageArea();
    const notifierA = createNotifier(area);
    const notifierB = createNotifier(area);

    const deliverA = vi.fn(async () => {});
    const deliverB = vi.fn(async () => {});

    const first = await notifierA.notifyOnce('streak-saver:2026-11-28', 'Streak Saver', 'Msg', 1000, deliverA);
    const second = await notifierB.notifyOnce('streak-saver:2026-11-28', 'Streak Saver', 'Msg', 2000, deliverB);

    expect(first).toBe(true);
    expect(second).toBe(false);
    expect(deliverA).toHaveBeenCalledTimes(1);
    expect(deliverB).not.toHaveBeenCalled();
    expect(store[NOTIFIER_STORAGE_KEY]).toBeTruthy();
  });

  it('credits watch time on any Kick tab heartbeat and respects MAX_HEARTBEAT_CREDIT_SECONDS without triggering keeper recovery', async () => {
    const mock = createMockActions();
    let state = createDefaultAppState('2026-11-28T16:00:00.000Z');
    state.keeperConfig.priorityChannels = ['xqc'];

    const t0 = Date.parse('2026-11-28T16:00:00.000Z');
    state = await handlePlaybackHeartbeat(
      state,
      makeHeartbeat({ channelSlug: 'xqc', currentTime: 10 }, t0),
      t0,
      mock.actions,
      999,
    );
    state = await handlePlaybackHeartbeat(
      state,
      makeHeartbeat({ channelSlug: 'xqc', currentTime: 25 }, t0 + 15_000),
      t0 + 15_000,
      mock.actions,
      999,
    );

    expect(state.channelStats.xqc.totalWatchSeconds).toBe(15);
    expect(state.channelStats.xqc.isPriority).toBe(true);
    expect(state.watchSessions).toHaveLength(1);
    expect(state.watchSessions[0].keeperManaged).toBe(false);
    expect(state.streakState.watchCaseProgressMinutes).toBeCloseTo(0.25, 5);

    // Even if non-keeper tab stalls 90s, Keeper sends zero recovery commands
    state = await handlePlaybackHeartbeat(
      state,
      makeHeartbeat({ channelSlug: 'xqc', currentTime: 25 }, t0 + 105_000),
      t0 + 105_000,
      mock.actions,
      999,
    );
    expect(mock.sentCommands).toHaveLength(0);
    expect(mock.reloadedTabIds).toHaveLength(0);
  });

  it('routes TAP_API_PAYLOAD progression + debug capture sanitization + DOM_REWARDS_SNAPSHOT auto-claim gating + AUTO_CLAIM_RESULT abort safety', async () => {
    const mock = createMockActions();
    let state = createDefaultAppState('2026-11-28T16:00:00.000Z');
    state.keeperConfig.enabled = true;
    state.keeperConfig.autoClaimEnabled = true;
    state.keeperRuntime.keeperTabId = 42;
    state.uiPrefs.debugCaptureEnabled = true;

    const t0 = Date.parse('2026-11-28T16:00:00.000Z');
    // Progression + sensitive fields
    const tapRes = await applyRuntimeMessage(
      state,
      {
        type: 'TAP_API_PAYLOAD',
        endpointPath: '/api/v2/user/progress',
        capturedAt: new Date(t0).toISOString(),
        payload: {
          authorization: 'Bearer top-secret',
          user: {
            username: 'nanuk007',
            email: 'private@example.com',
            level: 63,
            progress_xp: 3600,
            xp_to_next_level: 1200,
            percent_to_next_level: 75,
          },
        },
      },
      t0,
      mock.actions,
      42,
    );
    state = tapRes.state;

    expect(state.profileProgress).toMatchObject({
      username: 'nanuk007',
      level: 63,
      progressXp: 3600,
      xpToNextLevel: 1200,
      source: 'api',
    });
    expect(state.xpSamples).toHaveLength(1);
    expect(state.debugCaptures).toHaveLength(1);
    const previewJson = JSON.stringify(state.debugCaptures[0].sanitizedPreview);
    expect(previewJson).not.toContain('top-secret');
    expect(previewJson).not.toContain('private@example.com');

    // DOM rewards modal with claimButtonAvailable=true triggers TRIGGER_AUTO_CLAIM once per cycle in keeper tab
    const domClaim = await applyRuntimeMessage(
      state,
      {
        type: 'DOM_REWARDS_SNAPSHOT',
        capturedAt: new Date(t0 + 5_000).toISOString(),
        snapshot: {
          caseTitle: 'Daily Reward',
          claimButtonAvailable: true,
        },
      },
      t0 + 5_000,
      mock.actions,
      42,
    );
    state = domClaim.state;
    expect(mock.sentCommands).toHaveLength(1);
    expect(mock.sentCommands[0].command.type).toBe('TRIGGER_AUTO_CLAIM');
    const cycleKey = state.keeperRuntime.lastAutoClaimAttemptCycleKey!;
    expect(cycleKey).toBeTruthy();

    // Second snapshot in same cycle does NOT re-trigger
    const domClaim2 = await applyRuntimeMessage(
      state,
      {
        type: 'DOM_REWARDS_SNAPSHOT',
        capturedAt: new Date(t0 + 10_000).toISOString(),
        snapshot: {
          caseTitle: 'Daily Reward',
          claimButtonAvailable: true,
        },
      },
      t0 + 10_000,
      mock.actions,
      42,
    );
    state = domClaim2.state;
    expect(mock.sentCommands).toHaveLength(1);

    // Aborted auto-claim due to verification/captcha disables autoClaimEnabled and notifies Action Needed
    const abortRes = await applyRuntimeMessage(
      state,
      {
        type: 'AUTO_CLAIM_RESULT',
        attempted: false,
        cycleKey,
        abortedReason: 'unexpected_verification_or_captcha',
      },
      t0 + 25_000,
      mock.actions,
      42,
    );
    state = abortRes.state;
    expect(state.keeperConfig.autoClaimEnabled).toBe(false);
    expect(state.keeperRuntime.healthLog.some((e) => e.event === 'auto_claim_aborted')).toBe(true);
    expect(mock.notifications.some((n) => n.title === 'Action Needed')).toBe(true);
  });

  it('handles KEEPER_START, KEEPER_STOP, KEEPER_UPDATE_CONFIG, reward CRUD, UI prefs, and IMPORT_STATE', async () => {
    const mock = createMockActions(111, 222);
    let state = createDefaultAppState('2026-11-28T16:00:00.000Z');
    state.keeperConfig.priorityChannels = ['xqc'];
    const t0 = Date.parse('2026-11-28T16:00:00.000Z');

    // Start keeper
    state = (await applyRuntimeMessage(state, { type: 'KEEPER_START' }, t0, mock.actions)).state;
    expect(state.keeperConfig.enabled).toBe(true);
    expect(state.keeperRuntime.keeperTabId).toBe(111);
    expect(state.keeperRuntime.keeperWindowId).toBe(222);
    expect(mock.createdSurfaces[0]).toMatchObject({ mode: 'compact_window', url: 'https://kick.com/xqc' });

    // Update config: unmute and enable ecoMode160p
    state = (
      await applyRuntimeMessage(
        state,
        { type: 'KEEPER_UPDATE_CONFIG', patch: { tabMute: false, ecoMode160p: true } },
        t0 + 1000,
        mock.actions,
      )
    ).state;
    expect(mock.muteChanges).toContainEqual({ tabId: 111, muted: false });
    expect(mock.sentCommands).toContainEqual({ tabId: 111, command: { type: 'APPLY_ECO_QUALITY' } });

    // Reward CRUD
    state = (
      await applyRuntimeMessage(
        state,
        {
          type: 'LOG_MANUAL_REWARD',
          record: {
            openedAt: new Date(t0).toISOString(),
            caseType: 'daily',
            caseName: 'Daily Reward',
            itemName: 'PEPEGA',
            itemCategory: 'emote',
            rarity: 'epic',
            isDuplicate: false,
            bonusWatchMinutes: 0,
          },
        },
        t0 + 2000,
        mock.actions,
      )
    ).state;
    expect(state.rewardUnpacks).toHaveLength(1);
    const id = state.rewardUnpacks[0].id;

    state = (
      await applyRuntimeMessage(
        state,
        { type: 'UPDATE_REWARD', id, patch: { rarity: 'legendary', notes: 'Corrected rarity' } },
        t0 + 3000,
        mock.actions,
      )
    ).state;
    expect(state.rewardUnpacks[0].rarity).toBe('legendary');
    expect(state.rewardUnpacks[0].notes).toBe('Corrected rarity');

    state = (
      await applyRuntimeMessage(state, { type: 'DELETE_REWARD', id }, t0 + 4000, mock.actions)
    ).state;
    expect(state.rewardUnpacks).toHaveLength(0);

    // Partial UI prefs merge preserves untouched notification settings
    state = (
      await applyRuntimeMessage(
        state,
        { type: 'UPDATE_UI_PREFS', patch: { hudCollapsed: true, notifications: { ...state.uiPrefs.notifications, dailyReady: false } } },
        t0 + 5000,
        mock.actions,
      )
    ).state;
    expect(state.uiPrefs.hudCollapsed).toBe(true);
    expect(state.uiPrefs.notifications.dailyReady).toBe(false);
    expect(state.uiPrefs.notifications.watchCaseReady).toBe(true);

    // Invalid JSON import returns error without mutating state
    const badImport = await applyRuntimeMessage(
      state,
      { type: 'IMPORT_STATE', rawJson: '{not json', mode: 'replace' },
      t0 + 6000,
      mock.actions,
    );
    expect(badImport.response).toMatchObject({ ok: false });

    // Valid import replace works
    const exported = createDefaultAppState('2026-11-28T12:00:00.000Z');
    exported.streakState.currentStreakDays = 45;
    const goodImport = await applyRuntimeMessage(
      state,
      { type: 'IMPORT_STATE', rawJson: JSON.stringify(exported), mode: 'replace' },
      t0 + 7000,
      mock.actions,
    );
    expect(goodImport.state.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(goodImport.state.streakState.currentStreakDays).toBe(45);
    expect(mock.removedTabIds).toContain(111);

    // Stop keeper
    state = (await applyRuntimeMessage(state, { type: 'KEEPER_STOP' }, t0 + 8000, mock.actions)).state;
    expect(state.keeperConfig.enabled).toBe(false);
    expect(state.keeperRuntime.keeperTabId).toBeNull();
  });

  it('fetchChannelLiveMap fetches public Kick channel v2 statuses and fails gracefully on network/HTTP errors', async () => {
    const state = createDefaultAppState('2026-11-28T16:00:00.000Z');
    state.keeperConfig.priorityChannels = ['xqc', 'offlineguy'];
    state.keeperConfig.fallbackChannels = ['flakyguy'];

    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/xqc')) {
        return new Response(
          JSON.stringify({
            slug: 'xqc',
            livestream: { is_live: true, viewer_count: 42000, categories: [{ name: 'Just Chatting' }] },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.includes('/offlineguy')) {
        return new Response(JSON.stringify({ slug: 'offlineguy', livestream: null }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      throw new Error('Network offline');
    }) as unknown as typeof fetch;

    const liveMap = await fetchChannelLiveMap(
      state,
      {
        followedfriend: { slug: 'followedfriend', isLive: true, isFollowed: true, viewerCount: 1500 },
      },
      mockFetch,
      Date.parse('2026-11-28T16:00:00.000Z'),
    );

    expect(liveMap.xqc).toMatchObject({ slug: 'xqc', isLive: true, viewerCount: 42000 });
    expect(liveMap.offlineguy).toMatchObject({ slug: 'offlineguy', isLive: false });
    expect(liveMap.flakyguy).toMatchObject({ slug: 'flakyguy', isLive: false, hasError: true });
    expect(liveMap.followedfriend).toMatchObject({ slug: 'followedfriend', isLive: true, isFollowed: true });
  });

  it('triggers soft recovery and reload on live paused stream and supports alarm watchdog-check on silent tabs', async () => {
    const mock = createMockActions();
    let state = createDefaultAppState('2026-11-28T16:00:00.000Z');
    state.keeperConfig.enabled = true;
    state.keeperRuntime.keeperTabId = 33;
    state.keeperRuntime.activeChannelSlug = 'xqc';
    state.keeperRuntime.playbackState = 'playing';

    const t0 = Date.parse('2026-11-28T16:00:00.000Z');
    state = await handlePlaybackHeartbeat(
      state,
      makeHeartbeat({ paused: true, currentTime: 50, isLive: true }, t0),
      t0,
      mock.actions,
      33,
    );
    expect(state.keeperRuntime.playbackState).toBe('paused');
    expect(mock.sentCommands).toEqual([{ tabId: 33, command: { type: 'SOFT_PLAY_RECOVER' } }]);

    state = await handlePlaybackHeartbeat(
      state,
      makeHeartbeat({ paused: true, currentTime: 50, isLive: true }, t0 + 15_000),
      t0 + 15_000,
      mock.actions,
      33,
    );
    expect(mock.reloadedTabIds).toEqual([33]);
    expect(state.keeperRuntime.consecutiveReloads).toBe(1);

    // Silent Keeper tab (no heartbeats for 65s) triggers watchdog recovery
    const silentMock = createMockActions();
    resetKeeperWatchdogState();
    let silentState = createDefaultAppState('2026-11-28T18:00:00.000Z');
    silentState.keeperConfig.enabled = true;
    silentState.keeperRuntime.keeperTabId = 66;
    silentState.keeperRuntime.playbackState = 'playing';
    silentState.keeperRuntime.lastHeartbeatAt = '2026-11-28T18:00:00.000Z';

    const s1 = Date.parse('2026-11-28T18:01:05.000Z');
    silentState = await runWatchdogCheck(silentState, s1, silentMock.actions);
    expect(silentMock.sentCommands).toEqual([{ tabId: 66, command: { type: 'SOFT_PLAY_RECOVER' } }]);

    silentState = await runWatchdogCheck(silentState, s1 + 60_000, silentMock.actions);
    expect(silentMock.reloadedTabIds).toEqual([66]);
  });

  it('marks XpSample.isDuplicateBoost after duplicate reward and preserves exact API progress over unchanged DOM snapshot', async () => {
    const mock = createMockActions();
    let state = createDefaultAppState('2026-11-28T16:00:00.000Z');
    const t0 = Date.parse('2026-11-28T16:00:00.000Z');

    // Duplicate reward unpack arrives
    state = (
      await applyRuntimeMessage(
        state,
        {
          type: 'TAP_API_PAYLOAD',
          endpointPath: '/api/v2/rewards/open',
          capturedAt: new Date(t0).toISOString(),
          payload: {
            case_type: 'daily',
            item_name: 'FEELSCOMFYMAN',
            is_duplicate: true,
            bonus_watch_minutes: 25,
          },
        },
        t0,
        mock.actions,
      )
    ).state;

    // Progression arrives 20s later -> flagged isDuplicateBoost: true
    state = (
      await applyRuntimeMessage(
        state,
        {
          type: 'TAP_API_PAYLOAD',
          endpointPath: '/api/v2/user/progress',
          capturedAt: new Date(t0 + 20_000).toISOString(),
          payload: {
            username: 'nanuk007',
            level: 63,
            progress_xp: 3600,
            xp_to_next_level: 1200,
            percent_to_next_level: 75,
          },
        },
        t0 + 20_000,
        mock.actions,
      )
    ).state;

    expect(state.xpSamples[0].isDuplicateBoost).toBe(true);
    expect(state.profileProgress?.xpToNextLevel).toBe(1200);

    // Unchanged DOM profile snapshot must not overwrite exact API xpToNextLevel with null
    state = (
      await applyRuntimeMessage(
        state,
        {
          type: 'DOM_PROFILE_SNAPSHOT',
          capturedAt: new Date(t0 + 30_000).toISOString(),
          snapshot: {
            username: 'nanuk007',
            progressLine: '75% towards Lvl 64',
            streakText: 'x90',
            freezeText: '1',
          },
        },
        t0 + 30_000,
        mock.actions,
      )
    ).state;

    expect(state.profileProgress?.xpToNextLevel).toBe(1200);
    expect(state.profileProgress?.source).toBe('api');
    expect(state.streakState.currentStreakDays).toBe(90);
    expect(state.streakState.freezeCount).toBe(1);
  });

  it('persists stall-tracking metadata in chrome.storage.local across MV3 service worker resets', async () => {
    const { area } = createMockStorageArea();
    const originalChrome = (globalThis as { chrome?: unknown }).chrome;
    (globalThis as { chrome?: unknown }).chrome = { storage: { local: area } };

    try {
      const mock = createMockActions();
      let state = createDefaultAppState('2026-11-28T16:00:00.000Z');
      state.keeperConfig.enabled = true;
      state.keeperRuntime.keeperTabId = 71;

      const t0 = Date.parse('2026-11-28T16:00:00.000Z');
      state = await handlePlaybackHeartbeat(
        state,
        makeHeartbeat({ currentTime: 100 }, t0),
        t0,
        mock.actions,
        71,
      );
      state = await handlePlaybackHeartbeat(
        state,
        makeHeartbeat({ currentTime: 100 }, t0 + 45_000),
        t0 + 45_000,
        mock.actions,
        71,
      );
      expect(mock.sentCommands).toHaveLength(1);

      // Simulate MV3 worker sleep/restart wiping module memory
      resetKeeperWatchdogState();

      // Next heartbeat 15s later still knows soft recovery already happened and triggers reload
      state = await handlePlaybackHeartbeat(
        state,
        makeHeartbeat({ currentTime: 100 }, t0 + 60_000),
        t0 + 60_000,
        mock.actions,
        71,
      );
      expect(mock.reloadedTabIds).toEqual([71]);
    } finally {
      (globalThis as { chrome?: unknown }).chrome = originalChrome;
    }
  });

  it('Critical 1: createChromeKeeperActions(defaultNotifier) + dispatchCycleNotifications resolves without deadlocking when Streak Saver & 3-Hour Case Ready fire', async () => {
    const { area } = createMockStorageArea();
    const createdNotifications: Array<{ id: string; title: string; message: string }> = [];
    const originalChrome = (globalThis as { chrome?: unknown }).chrome;
    (globalThis as { chrome?: unknown }).chrome = {
      storage: { local: area },
      runtime: {
        getURL: (path: string) => `chrome-extension://test-id/${path}`,
      },
      notifications: {
        create: vi.fn((id: string, opts: { title: string; message: string }, cb?: () => void) => {
          createdNotifications.push({ id, title: opts.title, message: opts.message });
          cb?.();
          return Promise.resolve(id);
        }),
      },
    };

    try {
      await defaultNotifier.reset();
      const actions = createChromeKeeperActions(defaultNotifier);

      const state = createDefaultAppState('2026-11-28T20:00:00.000Z');
      state.streakState.currentStreakDays = 90;
      state.streakState.dailyResetAtIso = '2026-11-29T01:00:00.000Z';
      state.streakState.watchCaseName = 'Sunset Reward Case';
      state.streakState.watchCaseProgressMinutes = 180;
      state.streakState.watchCaseTargetMinutes = 180;
      state.streakState.updatedAt = '2026-11-28T23:30:00.000Z';
      state.uiPrefs.notifications.streakWarningHoursBeforeReset = 2;

      const nowMs = Date.parse('2026-11-28T23:30:00.000Z');
      await dispatchCycleNotifications(state, nowMs);
      await dispatchCycleNotifications(state, nowMs + 60_000);
      await actions.notify('priority-live:xqc:1', 'Priority #1 Live', 'xqc is live');

      expect(createdNotifications.map((n) => n.title)).toEqual([
        'Streak Saver',
        '3-Hour Case Ready',
        'Priority #1 Live',
      ]);
    } finally {
      (globalThis as { chrome?: unknown }).chrome = originalChrome;
    }
  });

  it('Important 1: resets stale lastProgressAtMs on auth_blocked and offline so returning to live establishes a fresh baseline without false stall', async () => {
    const mock = createMockActions();
    let state = createDefaultAppState('2026-11-28T16:00:00.000Z');
    state.keeperConfig.enabled = true;
    state.keeperRuntime.keeperTabId = 81;
    state.keeperRuntime.activeChannelSlug = 'xqc';

    const t0 = Date.parse('2026-11-28T16:00:00.000Z');
    // Healthy at t=0
    state = await handlePlaybackHeartbeat(
      state,
      makeHeartbeat({ currentTime: 100, isLive: true }, t0),
      t0,
      mock.actions,
      81,
    );

    // Enters auth_blocked at t=15s
    state = await handlePlaybackHeartbeat(
      state,
      makeHeartbeat(
        { isAuthOrChallengePage: true, videoExists: false, paused: true, currentTime: 0, isLive: false },
        t0 + 15_000,
      ),
      t0 + 15_000,
      mock.actions,
      81,
    );
    expect(state.keeperRuntime.playbackState).toBe('auth_blocked');

    // Recovers to live 2 minutes later (currentTime restarted at 12): must NOT immediately trigger SOFT_PLAY_RECOVER
    state = await handlePlaybackHeartbeat(
      state,
      makeHeartbeat({ isAuthOrChallengePage: false, videoExists: true, paused: false, currentTime: 12, isLive: true }, t0 + 135_000),
      t0 + 135_000,
      mock.actions,
      81,
    );
    expect(state.keeperRuntime.playbackState).toBe('playing');
    expect(mock.sentCommands).toHaveLength(0);

    // Goes offline at t=150s, then returns live 2 minutes later at t=270s (currentTime 5 < prior 12): still NO false stall
    state = await handlePlaybackHeartbeat(
      state,
      makeHeartbeat({ isLive: false, paused: true, videoExists: false, currentTime: 0 }, t0 + 150_000),
      t0 + 150_000,
      mock.actions,
      81,
    );
    expect(state.keeperRuntime.playbackState).toBe('offline');

    state = await handlePlaybackHeartbeat(
      state,
      makeHeartbeat({ isLive: true, paused: false, videoExists: true, currentTime: 5 }, t0 + 270_000),
      t0 + 270_000,
      mock.actions,
      81,
    );
    expect(state.keeperRuntime.playbackState).toBe('playing');
    expect(mock.sentCommands).toHaveLength(0);
    expect(mock.reloadedTabIds).toHaveLength(0);
  });

  it('Important 2: preserves watchdog SOFT_PLAY_RECOVER state before first heartbeat arrives', async () => {
    const mock = createMockActions();
    let state = createDefaultAppState('2026-11-28T16:00:00.000Z');
    state.keeperConfig.enabled = true;
    state.keeperRuntime.keeperTabId = 91;
    state.keeperRuntime.activeChannelSlug = 'xqc';
    state.keeperRuntime.lastSwitchAt = '2026-11-28T16:00:00.000Z';
    // Note: lastHeartbeatAt is null, consecutiveReloads is 0

    const t1 = Date.parse('2026-11-28T16:01:05.000Z'); // 65s after switch without any heartbeat
    state = await runWatchdogCheck(state, t1, mock.actions);
    expect(mock.sentCommands).toEqual([{ tabId: 91, command: { type: 'SOFT_PLAY_RECOVER' } }]);
    expect(mock.reloadedTabIds).toHaveLength(0);

    // First heartbeat arrives 15s later still paused/stalled -> must NOT wipe softRecoverSentAtMs; proceeds to reload
    state = await handlePlaybackHeartbeat(
      state,
      makeHeartbeat({ paused: true, currentTime: 0, isLive: true }, t1 + 15_000),
      t1 + 15_000,
      mock.actions,
      91,
    );
    expect(mock.sentCommands).toHaveLength(1);
    expect(mock.reloadedTabIds).toEqual([91]);
    expect(state.keeperRuntime.consecutiveReloads).toBe(1);
  });

  it('validates LOG_MANUAL_REWARD, UPDATE_REWARD, DELETE_REWARD, and UPDATE_STREAK_PREFS ok/error responses', async () => {
    const mock = createMockActions();
    let state = createDefaultAppState('2026-11-28T16:00:00.000Z');
    const t0 = Date.parse('2026-11-28T16:00:00.000Z');

    const emptyManual = await applyRuntimeMessage(
      state,
      {
        type: 'LOG_MANUAL_REWARD',
        record: {
          openedAt: new Date(t0).toISOString(),
          caseType: 'daily',
          caseName: 'Daily Reward',
          itemName: '   ',
          itemCategory: 'emote',
          rarity: 'common',
          isDuplicate: false,
          bonusWatchMinutes: 0,
        },
      },
      t0,
      mock.actions,
    );
    expect(emptyManual.response).toMatchObject({ ok: false });
    expect(emptyManual.state.rewardUnpacks).toHaveLength(0);

    const missingDelete = await applyRuntimeMessage(
      state,
      { type: 'DELETE_REWARD', id: 'non-existent' },
      t0 + 1000,
      mock.actions,
    );
    expect(missingDelete.response).toMatchObject({ ok: false });

    const badReset = await applyRuntimeMessage(
      state,
      { type: 'UPDATE_STREAK_PREFS', resetHourLocal: Number.NaN },
      t0 + 2000,
      mock.actions,
    );
    expect(badReset.response).toMatchObject({ ok: false });

    const validReset = await applyRuntimeMessage(
      state,
      { type: 'UPDATE_STREAK_PREFS', resetHourLocal: 27 },
      t0 + 3000,
      mock.actions,
    );
    expect(validReset.response).toMatchObject({ ok: true });
    expect(validReset.state.streakState.resetHourLocal).toBe(23);

    // Simulate MV3 chrome.runtime.sendMessage JSON round-trip clearing notes via empty string ""
    const logged = await applyRuntimeMessage(
      state,
      {
        type: 'LOG_MANUAL_REWARD',
        record: {
          openedAt: new Date(t0).toISOString(),
          caseType: 'daily',
          caseName: 'Daily Reward',
          itemName: 'NOTE_EMOTE',
          itemCategory: 'emote',
          rarity: 'rare',
          isDuplicate: false,
          bonusWatchMinutes: 0,
          notes: 'Initial note',
        },
      },
      t0 + 4000,
      mock.actions,
    );
    state = logged.state;
    const noteId = state.rewardUnpacks[0].id;
    expect(state.rewardUnpacks[0].notes).toBe('Initial note');

    const serializedClearMsg = JSON.parse(
      JSON.stringify({
        type: 'UPDATE_REWARD',
        id: noteId,
        patch: { notes: '' },
      }),
    ) as Parameters<typeof applyRuntimeMessage>[1];
    const cleared = await applyRuntimeMessage(state, serializedClearMsg, t0 + 5000, mock.actions);
    expect(cleared.response).toMatchObject({ ok: true });
    expect(cleared.state.rewardUnpacks[0].notes).toBeUndefined();
    expect('notes' in cleared.state.rewardUnpacks[0]).toBe(false);
  });

  it('resets yesterday 180m watchCaseProgressMinutes on post-reset DOM/API streak updates while preserving same-cycle progress', async () => {
    const mock = createMockActions();

    // Same-cycle DOM_PROFILE_SNAPSHOT preserves in-progress 120m
    let sameCycleState = createDefaultAppState('2026-11-27T23:00:00.000Z');
    sameCycleState.streakState.dailyResetAtIso = '2026-11-28T01:00:00.000Z';
    sameCycleState.streakState.watchCaseProgressMinutes = 120;
    sameCycleState.streakState.watchCaseTargetMinutes = 180;
    sameCycleState.streakState.updatedAt = '2026-11-27T23:00:00.000Z';

    const tSame = Date.parse('2026-11-27T23:30:00.000Z');
    sameCycleState = (
      await applyRuntimeMessage(
        sameCycleState,
        {
          type: 'DOM_PROFILE_SNAPSHOT',
          capturedAt: new Date(tSame).toISOString(),
          snapshot: {
            username: 'nanuk007',
            progressLine: '75% towards Lvl 64',
            streakText: 'x90',
            freezeText: '1',
          },
        },
        tSame,
        mock.actions,
      )
    ).state;
    expect(sameCycleState.streakState.watchCaseProgressMinutes).toBe(120);
    expect(computeStreakTimers(sameCycleState.streakState, 2, tSame).watchCaseMinutesInCycle).toBe(120);

    // Post-reset Day 2: yesterday's 180m MUST reset to 0 on DOM_PROFILE_SNAPSHOT
    const makeYesterdayComplete = (): AppState => {
      const s = createDefaultAppState('2026-11-27T23:00:00.000Z');
      s.streakState.dailyResetAtIso = '2026-11-28T01:00:00.000Z';
      s.streakState.watchCaseProgressMinutes = 180;
      s.streakState.watchCaseTargetMinutes = 180;
      s.streakState.updatedAt = '2026-11-27T23:00:00.000Z';
      return s;
    };

    const tDay2 = Date.parse('2026-11-28T10:00:00.000Z');
    const afterProfile = (
      await applyRuntimeMessage(
        makeYesterdayComplete(),
        {
          type: 'DOM_PROFILE_SNAPSHOT',
          capturedAt: new Date(tDay2).toISOString(),
          snapshot: {
            username: 'nanuk007',
            progressLine: '75% towards Lvl 64',
            streakText: 'x91',
            freezeText: '1',
          },
        },
        tDay2,
        mock.actions,
      )
    ).state;
    expect(afterProfile.streakState.watchCaseProgressMinutes).toBe(0);
    expect(afterProfile.streakState.watchCaseCycleKey).toBe('2026-11-28');
    const timersAfterProfile = computeStreakTimers(afterProfile.streakState, 2, tDay2);
    expect(timersAfterProfile.cycleKey).toBe('2026-11-28');
    expect(timersAfterProfile.watchCaseMinutesInCycle).toBe(0);
    expect(timersAfterProfile.watchCaseReady).toBe(false);

    // Post-reset Day 2 DOM_REWARDS_SNAPSHOT also resets yesterday's 180m
    const afterRewardsDom = (
      await applyRuntimeMessage(
        makeYesterdayComplete(),
        {
          type: 'DOM_REWARDS_SNAPSHOT',
          capturedAt: new Date(tDay2).toISOString(),
          snapshot: {
            caseTitle: 'Sunset Reward Case',
            resetFooterText: 'Sunset Reward Case resets at Nov 29, 01:00 AM',
          },
        },
        tDay2,
        mock.actions,
      )
    ).state;
    expect(afterRewardsDom.streakState.watchCaseProgressMinutes).toBe(0);
    expect(computeStreakTimers(afterRewardsDom.streakState, 2, tDay2).watchCaseMinutesInCycle).toBe(0);

    // Post-reset Day 2 TAP_API_PAYLOAD without watchCaseProgressMinutes also resets yesterday's 180m
    const afterApi = (
      await applyRuntimeMessage(
        makeYesterdayComplete(),
        {
          type: 'TAP_API_PAYLOAD',
          endpointPath: '/api/v2/rewards/streak',
          capturedAt: new Date(tDay2).toISOString(),
          payload: {
            current_streak: 91,
            freeze_count: 1,
          },
        },
        tDay2,
        mock.actions,
      )
    ).state;
    expect(afterApi.streakState.watchCaseProgressMinutes).toBe(0);
    expect(computeStreakTimers(afterApi.streakState, 2, tDay2).watchCaseMinutesInCycle).toBe(0);
  });

  it('Important 2B: DOM % snapshot with changed percent on same level does NOT downgrade API exact XP profile', async () => {
    const mock = createMockActions();
    let state = createDefaultAppState('2026-11-28T16:00:00.000Z');
    const t0 = Date.parse('2026-11-28T16:00:00.000Z');

    // Exact API profile arrives
    state = (
      await applyRuntimeMessage(
        state,
        {
          type: 'TAP_API_PAYLOAD',
          endpointPath: '/api/v2/user/progress',
          capturedAt: new Date(t0).toISOString(),
          payload: {
            username: 'nanuk007',
            level: 63,
            progress_xp: 3600,
            xp_to_next_level: 1200,
            total_xp: 50000,
          },
        },
        t0,
        mock.actions,
      )
    ).state;

    expect(state.profileProgress).toMatchObject({
      source: 'api',
      level: 63,
      progressXp: 3600,
      xpToNextLevel: 1200,
      totalXp: 50000,
      percentToNextLevel: 75,
    });

    // Later DOM snapshot on same level has progressed to 78% (>= 0.5% delta)
    const t1 = t0 + 15 * 60_000;
    state = (
      await applyRuntimeMessage(
        state,
        {
          type: 'DOM_PROFILE_SNAPSHOT',
          capturedAt: new Date(t1).toISOString(),
          snapshot: {
            username: 'nanuk007',
            progressLine: '78% towards Lvl 64',
            streakText: 'x90',
            freezeText: '1',
          },
        },
        t1,
        mock.actions,
      )
    ).state;

    // Must preserve source: 'api' and exact API XP fields (no null overwrite!)
    expect(state.profileProgress).toMatchObject({
      source: 'api',
      username: 'nanuk007',
      level: 63,
      progressXp: 3600,
      xpToNextLevel: 1200,
      totalXp: 50000,
    });
    // Any DOM sample appended must NOT copy stale totalXp from API
    const domSamples = state.xpSamples.filter((s) => s.source === 'dom');
    for (const s of domSamples) {
      expect(s.totalXp).toBeNull();
      expect(s.progressXp).toBeNull();
      expect(s.xpToNextLevel).toBeNull();
    }
  });

  it('Important 4: reconciles stale keeperTabId/keeperWindowId and watchdog store on startup and missing-tab poll cycles', async () => {
    const staleState = createDefaultAppState('2026-11-28T16:00:00.000Z');
    staleState.keeperConfig.enabled = true;
    staleState.keeperConfig.priorityChannels = ['xqc'];
    staleState.keeperRuntime.keeperTabId = 42;
    staleState.keeperRuntime.keeperWindowId = 99;
    staleState.keeperRuntime.activeChannelSlug = 'xqc';
    staleState.keeperRuntime.activeSource = 'priority';
    staleState.keeperRuntime.playbackState = 'playing';
    staleState.keeperRuntime.consecutiveReloads = 3;

    const { area, store } = createMockStorageArea({
      [STORAGE_KEY]: staleState,
      [WATCHDOG_STORAGE_KEY]: {
        tabs: { '42': { channelSlug: 'xqc', prevCurrentTime: 120, lastHeartbeatAtMs: 1000 } },
        keeper: {
          keeperTabId: 42,
          channelSlug: 'xqc',
          lastProgressAtMs: 1000,
          stalledSinceMs: null,
          softRecoverSentAtMs: null,
          lastReloadAtMs: null,
          preReloadCurrentTime: null,
          awaitingFirstPostReloadTick: false,
          healthySinceMs: null,
          recoveryPausedUntilMs: null,
          pauseNotified: false,
        },
      },
    });

    const originalChrome = (globalThis as { chrome?: unknown }).chrome;
    (globalThis as { chrome?: unknown }).chrome = { storage: { local: area } };

    try {
      const storage = createStorageClient(area);
      const afterStartup = await reconcileKeeperStartup(storage);

      expect(afterStartup.keeperRuntime.keeperTabId).toBeNull();
      expect(afterStartup.keeperRuntime.keeperWindowId).toBeNull();
      expect(afterStartup.keeperRuntime.activeChannelSlug).toBeNull();
      expect(afterStartup.keeperRuntime.activeSource).toBe('none');
      expect(afterStartup.keeperRuntime.playbackState).toBe('idle');
      expect(afterStartup.keeperRuntime.consecutiveReloads).toBe(0);

      const persistedWatchdog = store[WATCHDOG_STORAGE_KEY] as {
        tabs: Record<string, unknown>;
        keeper: { keeperTabId: number | null };
      };
      expect(persistedWatchdog.keeper.keeperTabId).toBeNull();
      expect(persistedWatchdog.tabs).toEqual({});

      // Preserves playbackState: 'auth_blocked' on startup while still clearing stale tab/window IDs
      const authBlockedState = createDefaultAppState('2026-11-28T16:00:00.000Z');
      authBlockedState.keeperRuntime.keeperTabId = 77;
      authBlockedState.keeperRuntime.keeperWindowId = 88;
      authBlockedState.keeperRuntime.playbackState = 'auth_blocked';
      const { area: authArea } = createMockStorageArea({ [STORAGE_KEY]: authBlockedState });
      (globalThis as { chrome?: unknown }).chrome = { storage: { local: authArea } };
      const authStorage = createStorageClient(authArea);
      const afterAuthStartup = await reconcileKeeperStartup(authStorage);
      expect(afterAuthStartup.keeperRuntime.keeperTabId).toBeNull();
      expect(afterAuthStartup.keeperRuntime.keeperWindowId).toBeNull();
      expect(afterAuthStartup.keeperRuntime.playbackState).toBe('auth_blocked');

      // Missing-tab verification in poll cycle: if chrome.tabs.get throws for stale tabId 42,
      // Keeper clears stale IDs and creates a fresh surface instead of calling updateTabUrl(42, ...)
      const { area: pollArea } = createMockStorageArea({ [STORAGE_KEY]: staleState });
      (globalThis as { chrome?: unknown }).chrome = { storage: { local: pollArea } };
      const pollStorage = createStorageClient(pollArea);
      const mock = createMockActions(555, 666);

      const mockFetch = vi.fn(async () =>
        new Response(
          JSON.stringify({
            slug: 'xqc',
            livestream: { is_live: true, viewer_count: 50000 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      ) as unknown as typeof fetch;

      const missingGetTab = vi.fn(async () => {
        throw new Error('No tab with id: 42');
      });

      const polled = await executePollAlarmCycle({
        storage: pollStorage,
        actions: mock.actions,
        enqueue: (task) => task(),
        getTab: missingGetTab,
        fetchImpl: mockFetch,
        nowMs: Date.parse('2026-11-28T17:00:00.000Z'),
      });

      expect(missingGetTab).toHaveBeenCalledWith(42);
      expect(mock.updatedUrls).toHaveLength(0);
      expect(mock.createdSurfaces).toHaveLength(1);
      expect(mock.createdSurfaces[0]).toMatchObject({
        mode: 'compact_window',
        url: 'https://kick.com/xqc',
      });
      expect(polled.keeperRuntime.keeperTabId).toBe(555);
      expect(polled.keeperRuntime.keeperWindowId).toBe(666);

      // Existing tab is NOT cleared
      const kept = await reconcileMissingKeeperTab(polled, async () => ({ id: 555 }));
      expect(kept.keeperRuntime.keeperTabId).toBe(555);
      expect(kept.keeperRuntime.keeperWindowId).toBe(666);
    } finally {
      (globalThis as { chrome?: unknown }).chrome = originalChrome;
    }
  });

  it('KEEPER_CLEAR_AUTH_BLOCKED resets auth_blocked to idle and reloads active keeper tab', async () => {
    const mock = createMockActions();
    let state = createDefaultAppState('2026-11-28T16:00:00.000Z');
    state = {
      ...state,
      keeperConfig: { ...state.keeperConfig, enabled: true },
      keeperRuntime: {
        ...state.keeperRuntime,
        keeperTabId: 88,
        playbackState: 'auth_blocked',
        consecutiveReloads: 2,
      },
    };
    const res = await applyRuntimeMessage(
      state,
      { type: 'KEEPER_CLEAR_AUTH_BLOCKED' },
      Date.parse('2026-11-29T16:00:00.000Z'),
      mock.actions,
      null,
    );
    expect(res.response?.ok).toBe(true);
    expect(res.state.keeperRuntime.playbackState).toBe('idle');
    expect(res.state.keeperRuntime.consecutiveReloads).toBe(0);
    expect(mock.reloadedTabIds).toContain(88);
  });
});
