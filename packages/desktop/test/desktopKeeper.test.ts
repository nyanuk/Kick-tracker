import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  computeStreakTimers,
  createDefaultAppState,
  exportStateToJson,
  type AppState,
  type ChannelLiveInfo,
  type RewardUnpackRecord,
} from '@kick-tracker/core';
import { createFileStore } from '../src/main/fileStore.js';
import { createDefaultKickAccounts } from '../src/shared/desktopConfig.js';
import { createDesktopNotifier } from '../src/main/notifier.js';
import {
  createDesktopKeeperEngine,
  type DesktopKeeperActions,
  type DesktopKeeperEngine,
} from '../src/main/desktopKeeper.js';

interface MockWorkerCommand {
  type: 'SOFT_PLAY_RECOVER' | 'APPLY_ECO_QUALITY' | 'TRIGGER_AUTO_CLAIM';
  cycleKey?: string;
}

interface MockActionsHarness {
  actions: DesktopKeeperActions;
  navigatedUrls: string[];
  reloadCount: number;
  clearSessionCount: number;
  importedCookies: string[];
  muteHistory: boolean[];
  sentCommands: MockWorkerCommand[];
  notifications: Array<{ key: string; title: string; message: string }>;
  visibilityHistory: boolean[];
  syncedKeeperConfigs: Array<Pick<AppState['keeperConfig'], 'enabled' | 'ecoMode160p'>>;
  setMemoryMb: (mb: number | null) => void;
}

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'kick-desktop-keeper-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0, tempDirs.length).map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

function createMockActions(initialMemoryMb: number | null = 96): MockActionsHarness {
  const navigatedUrls: string[] = [];
  const muteHistory: boolean[] = [];
  const sentCommands: MockWorkerCommand[] = [];
  const notifications: Array<{ key: string; title: string; message: string }> = [];
  const visibilityHistory: boolean[] = [];
  const syncedKeeperConfigs: Array<Pick<AppState['keeperConfig'], 'enabled' | 'ecoMode160p'>> = [];
  let reloadCount = 0;
  let clearSessionCount = 0;
  const importedCookies: string[] = [];
  let memoryMb = initialMemoryMb;

  const actions: DesktopKeeperActions = {
    navigateWorker: vi.fn(async (url: string) => {
      navigatedUrls.push(url);
    }),
    reloadWorker: vi.fn(async () => {
      reloadCount += 1;
    }),
    clearSessionStorage: vi.fn(async () => {
      clearSessionCount += 1;
    }),
    importKickCookie: vi.fn(async (raw: string) => {
      importedCookies.push(raw);
    }),
    setWorkerMuted: vi.fn(async (muted: boolean) => {
      muteHistory.push(muted);
    }),
    sendWorkerCommand: vi.fn(async (command: MockWorkerCommand) => {
      sentCommands.push(command);
    }),
    notify: vi.fn(async (key: string, title: string, message: string) => {
      notifications.push({ key, title, message });
    }),
    setKickWindowVisible: vi.fn(async (visible: boolean) => {
      visibilityHistory.push(visible);
    }),
    getWorkerMemoryMb: vi.fn(async () => memoryMb),
    syncKeeperConfig: vi.fn((keeperConfig: Pick<AppState['keeperConfig'], 'enabled' | 'ecoMode160p'>) => {
      syncedKeeperConfigs.push({
        enabled: keeperConfig.enabled,
        ecoMode160p: keeperConfig.ecoMode160p,
      });
    }),
  };

  return {
    actions,
    navigatedUrls,
    get reloadCount() {
      return reloadCount;
    },
    get clearSessionCount() {
      return clearSessionCount;
    },
    importedCookies,
    muteHistory,
    sentCommands,
    notifications,
    visibilityHistory,
    syncedKeeperConfigs,
    setMemoryMb(mb: number | null) {
      memoryMb = mb;
    },
  };
}

function makeHeartbeat(
  overrides: Partial<Parameters<DesktopKeeperEngine['handleHeartbeat']>[0]>,
  nowMs: number,
): Parameters<DesktopKeeperEngine['handleHeartbeat']>[0] {
  return {
    channelSlug: 'xqc',
    videoExists: true,
    paused: false,
    currentTime: 100,
    readyState: 4,
    isLive: true,
    isAuthOrChallengePage: false,
    at: new Date(nowMs).toISOString(),
    ...overrides,
  };
}

describe('desktopNotifier', () => {
  it('deduplicates notifications across restarts via atomic notifications.json and enforces 200-entry cap & 14-day TTL', async () => {
    const dir = await makeTempDir();
    const sentA: Array<{ title: string; body: string }> = [];
    const notifierA = createDesktopNotifier(dir, (title, body) => {
      sentA.push({ title, body });
    });

    const t0 = Date.parse('2026-11-28T10:00:00.000Z');
    const first = await notifierA.notifyOnce('key-1', 'Title 1', 'Body 1', t0);
    const dupSameInstance = await notifierA.notifyOnce('key-1', 'Title 1', 'Body 1', t0 + 1000);
    expect(first).toBe(true);
    expect(dupSameInstance).toBe(false);
    expect(sentA).toHaveLength(1);

    // Fresh instance simulates app restart reading notifications.json
    const sentB: Array<{ title: string; body: string }> = [];
    const notifierB = createDesktopNotifier(dir, (title, body) => {
      sentB.push({ title, body });
    });
    const dupAcrossRestart = await notifierB.notifyOnce('key-1', 'Title 1', 'Body 1', t0 + 5000);
    expect(dupAcrossRestart).toBe(false);
    expect(sentB).toHaveLength(0);

    // Populate > 200 entries and verify cap at 200 & zero leftover .tmp files
    for (let i = 0; i < 210; i++) {
      await notifierB.notifyOnce(`cap-key-${i}`, `T${i}`, `B${i}`, t0 + 10_000 + i * 10);
    }
    const rawLedger = JSON.parse(
      await fs.readFile(path.join(dir, 'notifications.json'), 'utf8'),
    ) as Record<string, number>;
    expect(Object.keys(rawLedger).length).toBeLessThanOrEqual(200);
    expect('key-1' in rawLedger).toBe(false); // Oldest entry evicted by 200 cap
    expect('cap-key-209' in rawLedger).toBe(true);

    const files = await fs.readdir(dir);
    expect(files.some((f) => f.endsWith('.tmp'))).toBe(false);

    // 14-day TTL eviction allows key-1 again after > 14 days
    const afterTtlMs = t0 + 15 * 24 * 60 * 60 * 1000;
    const resentAfterTtl = await notifierB.notifyOnce('cap-key-209', 'T209', 'B209', afterTtlMs);
    expect(resentAfterTtl).toBe(true);
    const ledgerAfterTtl = JSON.parse(
      await fs.readFile(path.join(dir, 'notifications.json'), 'utf8'),
    ) as Record<string, number>;
    expect(Object.keys(ledgerAfterTtl)).toEqual(['cap-key-209']);
  });

  it('dispatches Streak Saver and 3-Hour Case Ready once per cycle', async () => {
    const dir = await makeTempDir();
    const sent: Array<{ title: string; body: string }> = [];
    const notifier = createDesktopNotifier(dir, (title, body) => {
      sent.push({ title, body });
    });

    const state = createDefaultAppState('2026-11-28T20:00:00.000Z');
    state.streakState.currentStreakDays = 90;
    state.streakState.dailyResetAtIso = '2026-11-29T01:00:00.000Z';
    state.streakState.watchCaseName = 'Sunset Reward Case';
    state.streakState.watchCaseProgressMinutes = 180;
    state.streakState.watchCaseTargetMinutes = 180;
    state.streakState.updatedAt = '2026-11-28T23:30:00.000Z';
    state.uiPrefs.notifications.streakWarningHoursBeforeReset = 2;

    const nowMs = Date.parse('2026-11-28T23:30:00.000Z');
    await notifier.dispatchCycleNotifications(state, nowMs);
    await notifier.dispatchCycleNotifications(state, nowMs + 60_000);

    expect(sent).toHaveLength(2);
    expect(sent.map((s) => s.title).sort()).toEqual(['3-Hour Case Ready', 'Streak Saver']);
  });

  it('suppresses Streak Saver and 3-Hour Case Ready when cases were opened in current cycle or autoClaimEnabled is handling them', async () => {
    const dirOpened = await makeTempDir();
    const sentOpened: Array<{ title: string; body: string }> = [];
    const notifierOpened = createDesktopNotifier(dirOpened, (title, body) => {
      sentOpened.push({ title, body });
    });

    const nowMs = Date.parse('2026-11-28T23:30:00.000Z');
    const stateOpened = createDefaultAppState('2026-11-28T20:00:00.000Z');
    stateOpened.streakState.currentStreakDays = 90;
    stateOpened.streakState.dailyResetAtIso = '2026-11-29T01:00:00.000Z';
    stateOpened.streakState.watchCaseProgressMinutes = 180;
    stateOpened.streakState.watchCaseTargetMinutes = 180;
    stateOpened.streakState.updatedAt = '2026-11-28T23:30:00.000Z';
    stateOpened.uiPrefs.notifications.streakWarningHoursBeforeReset = 2;
    stateOpened.rewardUnpacks = [
      {
        id: 'daily-opened-1',
        dedupeKey: 'daily:x:1',
        openedAt: '2026-11-28T22:00:00.000Z',
        caseType: 'daily',
        caseName: 'Daily Reward',
        itemName: 'Daily Emote',
        itemCategory: 'emote',
        rarity: 'common',
        isDuplicate: false,
        bonusWatchMinutes: 0,
        source: 'auto_api',
      },
      {
        id: 'watch-opened-1',
        dedupeKey: 'watch:x:1',
        openedAt: '2026-11-28T22:15:00.000Z',
        caseType: 'watch_event',
        caseName: 'Sunset Reward Case',
        itemName: '+6h Watch Time XP',
        itemCategory: 'xp',
        rarity: 'common',
        isDuplicate: false,
        bonusWatchMinutes: 360,
        source: 'auto_api',
      },
    ];

    await notifierOpened.dispatchCycleNotifications(stateOpened, nowMs);
    expect(sentOpened).toHaveLength(0);

    // Also suppressed when autoClaimEnabled is ON and cutoff reached (not auth_blocked)
    const dirAuto = await makeTempDir();
    const sentAuto: Array<{ title: string; body: string }> = [];
    const notifierAuto = createDesktopNotifier(dirAuto, (title, body) => {
      sentAuto.push({ title, body });
    });

    const stateAuto = createDefaultAppState('2026-11-28T20:00:00.000Z');
    stateAuto.streakState.currentStreakDays = 90;
    stateAuto.streakState.dailyResetAtIso = '2026-11-29T01:00:00.000Z';
    stateAuto.streakState.watchCaseProgressMinutes = 180;
    stateAuto.streakState.watchCaseTargetMinutes = 180;
    stateAuto.streakState.updatedAt = '2026-11-28T23:30:00.000Z';
    stateAuto.uiPrefs.notifications.streakWarningHoursBeforeReset = 2;
    stateAuto.keeperConfig.autoClaimEnabled = true;
    stateAuto.keeperConfig.autoClaimCutoffHourLocal = null;

    await notifierAuto.dispatchCycleNotifications(stateAuto, nowMs);
    expect(sentAuto).toHaveLength(0);
  });
});

describe('desktopKeeperEngine', () => {
  it('enforces Priority #1 snap-back, offline fallback, and strict background setWorkerMuted(true) even after preview unmute', async () => {
    const dir = await makeTempDir();
    const store = createFileStore(dir);
    const mock = createMockActions();
    const engine = createDesktopKeeperEngine({ store, actions: mock.actions });

    const t0 = Date.parse('2026-11-28T16:00:00.000Z');
    await engine.dispatchAction(
      {
        type: 'KEEPER_UPDATE_CONFIG',
        patch: {
          priorityChannels: ['xqc', 'summit1g'],
          fallbackMode: 'backup_list',
          fallbackChannels: ['trainwreckstv'],
          ecoMode160p: true,
        },
      },
      t0,
    );

    const startRes = await engine.dispatchAction({ type: 'KEEPER_START' }, t0 + 1000);
    expect(startRes.ok).toBe(true);
    expect(startRes.snapshot.appState.keeperConfig.autoClaimEnabled).toBe(false);
    expect(mock.navigatedUrls[0]).toBe('https://kick.com/xqc');
    expect(mock.muteHistory[mock.muteHistory.length - 1]).toBe(true);
    expect(mock.sentCommands).toContainEqual({ type: 'APPLY_ECO_QUALITY' });

    // Priority channels offline -> switches to fallback backup_list
    const fallbackLiveMap: Record<string, ChannelLiveInfo> = {
      xqc: { slug: 'xqc', isLive: false },
      summit1g: { slug: 'summit1g', isLive: false },
      trainwreckstv: { slug: 'trainwreckstv', isLive: true, viewerCount: 12000 },
    };
    const fallbackSnap = await engine.runPollCycle(fallbackLiveMap, t0 + 60_000);
    expect(fallbackSnap.appState.keeperRuntime.activeChannelSlug).toBe('trainwreckstv');
    expect(fallbackSnap.appState.keeperRuntime.activeSource).toBe('fallback');
    expect(mock.navigatedUrls).toContain('https://kick.com/trainwreckstv');

    // User opens preview window and unmutes while visible -> setWorkerMuted(false)
    await engine.setKickWindowVisible(true, t0 + 70_000);
    const unmutedRes = await engine.dispatchAction(
      { type: 'SET_PREVIEW_UNMUTED', unmuted: true },
      t0 + 71_000,
    );
    expect(unmutedRes.snapshot.status.isKickWindowVisible).toBe(true);
    expect(unmutedRes.snapshot.status.isPreviewUnmuted).toBe(true);
    expect(mock.muteHistory[mock.muteHistory.length - 1]).toBe(false);

    // Hiding Kick window MUST re-enforce setWorkerMuted(true) even though isPreviewUnmuted was true
    const hiddenSnap = await engine.setKickWindowVisible(false, t0 + 75_000);
    expect(hiddenSnap.status.isKickWindowVisible).toBe(false);
    expect(mock.muteHistory[mock.muteHistory.length - 1]).toBe(true);

    // Attempting SET_PREVIEW_UNMUTED(true) while hidden still keeps worker muted
    await engine.dispatchAction({ type: 'SET_PREVIEW_UNMUTED', unmuted: true }, t0 + 76_000);
    expect(mock.muteHistory[mock.muteHistory.length - 1]).toBe(true);

    // Priority #1 comes online -> snaps back to xqc, emits Priority #1 Live notification, keeps worker muted
    const snapbackSnap = await engine.runPollCycle(
      {
        xqc: { slug: 'xqc', isLive: true, viewerCount: 52000 },
        trainwreckstv: { slug: 'trainwreckstv', isLive: true, viewerCount: 12000 },
      },
      t0 + 120_000,
    );
    expect(snapbackSnap.appState.keeperRuntime.activeChannelSlug).toBe('xqc');
    expect(snapbackSnap.appState.keeperRuntime.activeSource).toBe('priority');
    expect(snapbackSnap.appState.keeperRuntime.healthLog.some((e) => e.event === 'switched_priority')).toBe(
      true,
    );
    expect(mock.notifications.some((n) => n.title === 'Priority #1 Live')).toBe(true);
    expect(mock.muteHistory[mock.muteHistory.length - 1]).toBe(true);

    // All offline sets playbackState='offline'
    const offlineSnap = await engine.runPollCycle(
      {
        xqc: { slug: 'xqc', isLive: false },
        summit1g: { slug: 'summit1g', isLive: false },
        trainwreckstv: { slug: 'trainwreckstv', isLive: false },
      },
      t0 + 180_000,
    );
    expect(offlineSnap.appState.keeperRuntime.playbackState).toBe('offline');
    expect(offlineSnap.appState.keeperRuntime.activeSource).toBe('none');
  });

  it('handles 45s stall -> SOFT_PLAY_RECOVER -> 15s later reloadWorker with backoff (30s->60s->120s->300s, max 5) and resets consecutiveReloads after 30s healthy playback', async () => {
    const dir = await makeTempDir();
    const store = createFileStore(dir);
    await store.updateAppState((prev) => ({
      ...prev,
      keeperConfig: {
        ...prev.keeperConfig,
        enabled: true,
        priorityChannels: ['xqc'],
      },
      keeperRuntime: {
        ...prev.keeperRuntime,
        activeChannelSlug: 'xqc',
        activeSource: 'priority',
      },
    }));

    const mock = createMockActions();
    const engine = createDesktopKeeperEngine({ store, actions: mock.actions });
    const t0 = Date.parse('2026-11-28T16:00:00.000Z');

    // t=0s: initial live heartbeat establishes baseline
    await engine.handleHeartbeat(makeHeartbeat({ currentTime: 100 }, t0), t0);
    expect(mock.sentCommands).toHaveLength(0);
    expect(mock.reloadCount).toBe(0);

    // t=30s: < 45s threshold -> no recovery
    await engine.handleHeartbeat(makeHeartbeat({ currentTime: 100 }, t0 + 30_000), t0 + 30_000);
    expect(mock.sentCommands).toHaveLength(0);

    // t=45s: stall >= 45s -> SOFT_PLAY_RECOVER first
    const stalledSnap = await engine.handleHeartbeat(
      makeHeartbeat({ currentTime: 100 }, t0 + 45_000),
      t0 + 45_000,
    );
    expect(stalledSnap.appState.keeperRuntime.playbackState).toBe('stalled');
    expect(mock.sentCommands).toEqual([{ type: 'SOFT_PLAY_RECOVER' }]);
    expect(mock.reloadCount).toBe(0);

    // t=60s (15s after soft recover): reload #1
    let snap = await engine.handleHeartbeat(
      makeHeartbeat({ currentTime: 100 }, t0 + 60_000),
      t0 + 60_000,
    );
    expect(mock.reloadCount).toBe(1);
    expect(snap.appState.keeperRuntime.consecutiveReloads).toBe(1);

    // t=75s (15s < 30s backoff): no reload
    await engine.handleHeartbeat(makeHeartbeat({ currentTime: 100 }, t0 + 75_000), t0 + 75_000);
    expect(mock.reloadCount).toBe(1);

    // t=90s (30s backoff): reload #2
    snap = await engine.handleHeartbeat(
      makeHeartbeat({ currentTime: 100 }, t0 + 90_000),
      t0 + 90_000,
    );
    expect(mock.reloadCount).toBe(2);
    expect(snap.appState.keeperRuntime.consecutiveReloads).toBe(2);

    // t=135s (45s < 60s backoff): no reload
    await engine.handleHeartbeat(makeHeartbeat({ currentTime: 100 }, t0 + 135_000), t0 + 135_000);
    expect(mock.reloadCount).toBe(2);

    // t=150s (60s backoff): reload #3
    snap = await engine.handleHeartbeat(
      makeHeartbeat({ currentTime: 100 }, t0 + 150_000),
      t0 + 150_000,
    );
    expect(mock.reloadCount).toBe(3);
    expect(snap.appState.keeperRuntime.consecutiveReloads).toBe(3);

    // t=269s (119s < 120s backoff): no reload
    await engine.handleHeartbeat(makeHeartbeat({ currentTime: 100 }, t0 + 269_000), t0 + 269_000);
    expect(mock.reloadCount).toBe(3);

    // t=270s (120s backoff): reload #4
    snap = await engine.handleHeartbeat(
      makeHeartbeat({ currentTime: 100 }, t0 + 270_000),
      t0 + 270_000,
    );
    expect(mock.reloadCount).toBe(4);
    expect(snap.appState.keeperRuntime.consecutiveReloads).toBe(4);

    // t=569s (299s < 300s backoff): no reload
    await engine.handleHeartbeat(makeHeartbeat({ currentTime: 100 }, t0 + 569_000), t0 + 569_000);
    expect(mock.reloadCount).toBe(4);

    // t=570s (300s backoff): reload #5 (cap)
    snap = await engine.handleHeartbeat(
      makeHeartbeat({ currentTime: 100 }, t0 + 570_000),
      t0 + 570_000,
    );
    expect(mock.reloadCount).toBe(5);
    expect(snap.appState.keeperRuntime.consecutiveReloads).toBe(5);

    // Subsequent stalled heartbeats pause 5m and emit 1 deduplicated Action Needed notification
    await engine.handleHeartbeat(makeHeartbeat({ currentTime: 100 }, t0 + 585_000), t0 + 585_000);
    await engine.handleHeartbeat(makeHeartbeat({ currentTime: 100 }, t0 + 700_000), t0 + 700_000);
    expect(mock.reloadCount).toBe(5);
    expect(mock.notifications.filter((n) => n.title === 'Action Needed')).toHaveLength(1);

    // Separate recovery check: 30s of advancing playback resets consecutiveReloads = 0
    const dir2 = await makeTempDir();
    const store2 = createFileStore(dir2);
    await store2.updateAppState((prev) => ({
      ...prev,
      keeperConfig: { ...prev.keeperConfig, enabled: true },
      keeperRuntime: {
        ...prev.keeperRuntime,
        activeChannelSlug: 'xqc',
        playbackState: 'stalled',
        consecutiveReloads: 3,
      },
    }));
    const mock2 = createMockActions();
    const engine2 = createDesktopKeeperEngine({ store: store2, actions: mock2.actions });
    const r0 = Date.parse('2026-11-28T17:00:00.000Z');

    await engine2.handleHeartbeat(makeHeartbeat({ currentTime: 10 }, r0), r0);
    let rec = await engine2.handleHeartbeat(
      makeHeartbeat({ currentTime: 25 }, r0 + 15_000),
      r0 + 15_000,
    );
    expect(rec.appState.keeperRuntime.consecutiveReloads).toBe(3);

    rec = await engine2.handleHeartbeat(
      makeHeartbeat({ currentTime: 40 }, r0 + 30_000),
      r0 + 30_000,
    );
    expect(rec.appState.keeperRuntime.consecutiveReloads).toBe(3);

    rec = await engine2.handleHeartbeat(
      makeHeartbeat({ currentTime: 55 }, r0 + 45_000),
      r0 + 45_000,
    );
    expect(rec.appState.keeperRuntime.consecutiveReloads).toBe(0);
    expect(rec.appState.keeperRuntime.playbackState).toBe('playing');
  });

  it('triggers watchdog SOFT_PLAY_RECOVER on silent worker and preserves recovery state into first heartbeat', async () => {
    const dir = await makeTempDir();
    const store = createFileStore(dir);
    await store.updateAppState((prev) => ({
      ...prev,
      keeperConfig: { ...prev.keeperConfig, enabled: true },
      keeperRuntime: {
        ...prev.keeperRuntime,
        activeChannelSlug: 'xqc',
        lastSwitchAt: '2026-11-28T16:00:00.000Z',
      },
    }));

    const mock = createMockActions();
    const engine = createDesktopKeeperEngine({ store, actions: mock.actions });
    const t1 = Date.parse('2026-11-28T16:01:05.000Z'); // 65s silent since switch

    await engine.checkWatchdog(t1);
    expect(mock.sentCommands).toEqual([{ type: 'SOFT_PLAY_RECOVER' }]);
    expect(mock.reloadCount).toBe(0);

    const afterFirstHb = await engine.handleHeartbeat(
      makeHeartbeat({ paused: true, currentTime: 0, isLive: true }, t1 + 15_000),
      t1 + 15_000,
    );
    expect(mock.sentCommands).toHaveLength(1);
    expect(mock.reloadCount).toBe(1);
    expect(afterFirstHb.appState.keeperRuntime.consecutiveReloads).toBe(1);
  });

  it('halts immediately on auth_blocked, disables autoClaimEnabled, emits one deduplicated Action Needed notification, and resumes without false stall', async () => {
    const dir = await makeTempDir();
    const store = createFileStore(dir);
    await store.updateAppState((prev) => ({
      ...prev,
      keeperConfig: {
        ...prev.keeperConfig,
        enabled: true,
        autoClaimEnabled: true,
        priorityChannels: ['xqc', 'summit1g'],
      },
      keeperRuntime: {
        ...prev.keeperRuntime,
        activeChannelSlug: 'summit1g',
        activeSource: 'priority',
        playbackState: 'playing',
      },
    }));

    const mock = createMockActions();
    const engine = createDesktopKeeperEngine({ store, actions: mock.actions });
    const t0 = Date.parse('2026-11-28T16:00:00.000Z');

    // Healthy live tick first to populate lastProgressAtMs
    await engine.handleHeartbeat(
      makeHeartbeat({ channelSlug: 'summit1g', currentTime: 100 }, t0),
      t0,
    );

    // Auth / Cloudflare challenge detected
    const authSnap = await engine.handleHeartbeat(
      makeHeartbeat(
        {
          channelSlug: 'summit1g',
          videoExists: false,
          paused: true,
          currentTime: 0,
          isLive: false,
          isAuthOrChallengePage: true,
        },
        t0 + 15_000,
      ),
      t0 + 15_000,
    );

    expect(authSnap.appState.keeperRuntime.playbackState).toBe('auth_blocked');
    expect(authSnap.appState.keeperConfig.autoClaimEnabled).toBe(false);
    expect(authSnap.appState.keeperRuntime.healthLog.some((e) => e.event === 'auth_blocked')).toBe(
      true,
    );
    expect(mock.reloadCount).toBe(0);
    expect(mock.navigatedUrls).toHaveLength(0);
    expect(mock.sentCommands).toHaveLength(0);
    expect(mock.notifications.filter((n) => n.title === 'Action Needed')).toHaveLength(1);

    // Repeated auth heartbeats + poll cycle + watchdog must do NOTHING and not spam notifications
    await engine.handleHeartbeat(
      makeHeartbeat(
        {
          channelSlug: 'summit1g',
          videoExists: false,
          paused: true,
          currentTime: 0,
          isLive: false,
          isAuthOrChallengePage: true,
        },
        t0 + 30_000,
      ),
      t0 + 30_000,
    );
    await engine.runPollCycle({ xqc: { slug: 'xqc', isLive: true } }, t0 + 60_000);
    await engine.checkWatchdog(t0 + 120_000);
    // Also still stays auth_blocked while videoExists === false
    const noPlayerYet = await engine.handleHeartbeat(
      makeHeartbeat(
        {
          channelSlug: 'summit1g',
          videoExists: false,
          paused: true,
          currentTime: 0,
          isLive: true,
          isAuthOrChallengePage: false,
        },
        t0 + 135_000,
      ),
      t0 + 135_000,
    );
    expect(noPlayerYet.appState.keeperRuntime.playbackState).toBe('auth_blocked');
    expect(mock.reloadCount).toBe(0);
    expect(mock.navigatedUrls).toHaveLength(0);
    expect(mock.sentCommands).toHaveLength(0);
    expect(mock.notifications.filter((n) => n.title === 'Action Needed')).toHaveLength(1);

    // Resumes cleanly once player mounts 2 minutes later (new currentTime=12) without false stall
    const resumedSnap = await engine.handleHeartbeat(
      makeHeartbeat(
        {
          channelSlug: 'summit1g',
          videoExists: true,
          paused: false,
          currentTime: 12,
          isLive: true,
          isAuthOrChallengePage: false,
        },
        t0 + 255_000,
      ),
      t0 + 255_000,
    );
    expect(resumedSnap.appState.keeperRuntime.playbackState).toBe('playing');
    expect(mock.sentCommands).toHaveLength(0);
    expect(mock.reloadCount).toBe(0);
  });

  it('merges simultaneous API + DOM reward unpacks into 1 record, resets prior-cycle watchCaseProgressMinutes on rollover, preserves exact API XP, and merges extension JSON backups cleanly', async () => {
    const dir = await makeTempDir();
    const store = createFileStore(dir);
    const savedDesktopConfig = await store.saveDesktopConfig({
      workerMode: 'offscreen_1fps',
      resourceSaverEnabled: false,
      startMinimizedToTray: true,
      xpStagnationThresholdMinutes: 30,
      autoStartOnIdleEnabled: true,
      autoStartOnIdleMinutes: 30,
      workerRecycleHours: 6,
      githubUpdateToken: null,
      phoneLink: null,
      streamAllyBadgesEnabled: true,
      autoUpdateEnabled: true,
      setupGuideCompleted: false,
      roles: [],
      modTimeoutMinutes: [1, 10, 60, 1440],
      discordBotToken: null,
      discordChannelId: null,
      kickAccounts: createDefaultKickAccounts(),
      activeKickAccountId: 'a1',
    });
    const mock = createMockActions();
    const engine = createDesktopKeeperEngine({ store, actions: mock.actions });

    const t0 = Date.parse('2026-11-28T16:00:10.000Z');
    const t1 = t0 + 30_000;

    // 1. Simultaneous API + DOM reward unpacks -> 1 record
    await engine.handleApiTap(
      '/api/v2/rewards/open',
      {
        case_type: 'daily',
        case_name: 'Daily Reward',
        item_name: 'FEELSCOMFYMAN',
        item_category: 'emote',
        rarity: 'rare',
        is_duplicate: true,
        bonus_watch_minutes: 25,
      },
      new Date(t0).toISOString(),
      t0,
    );
    const afterDomReward = await engine.handleDomRewards(
      {
        caseTitle: 'Daily Reward',
        outcomeHeading: 'You Already Have This Reward!',
        bonusWatchText: '+25m watch time to Level 64',
        itemTypeText: 'EMOTE',
        itemNameText: 'FEELSCOMFYMAN',
        activeRarityDotIndex: 2,
        resetFooterText: 'Daily Reward resets at Nov 29, 01:00 AM',
      },
      new Date(t1).toISOString(),
      t1,
    );

    expect(afterDomReward.appState.rewardUnpacks).toHaveLength(1);
    expect(afterDomReward.appState.rewardUnpacks[0]).toMatchObject({
      caseType: 'daily',
      itemName: 'FEELSCOMFYMAN',
      rarity: 'rare',
      isDuplicate: true,
      bonusWatchMinutes: 25,
      source: 'auto_api',
    });

    // 2. Exact API XP preservation when partial DOM % arrives on same level
    await engine.handleApiTap(
      '/api/v2/user/progress',
      {
        username: 'nanuk007',
        level: 63,
        progress_xp: 3600,
        xp_to_next_level: 1200,
        total_xp: 50000,
      },
      new Date(t1 + 5000).toISOString(),
      t1 + 5000,
    );
    const afterDomProfile = await engine.handleDomProfile(
      {
        username: 'nanuk007',
        progressLine: '78% towards Lvl 64',
        streakText: 'x90',
        freezeText: '1',
      },
      new Date(t1 + 60_000).toISOString(),
      t1 + 60_000,
    );

    expect(afterDomProfile.appState.profileProgress).toMatchObject({
      source: 'api',
      username: 'nanuk007',
      level: 63,
      progressXp: 3600,
      xpToNextLevel: 1200,
      totalXp: 50000,
      percentToNextLevel: 78,
    });
    const domSamples = afterDomProfile.appState.xpSamples.filter((s) => s.source === 'dom');
    expect(domSamples.length).toBeGreaterThanOrEqual(1);
    for (const sample of domSamples) {
      expect(sample.totalXp).toBeNull();
      expect(sample.progressXp).toBeNull();
    }

    // 3. Post-reset watchCaseCycleKey rollover resets yesterday's 180m on Day 2 DOM/API update
    const dirRollover = await makeTempDir();
    const storeRollover = createFileStore(dirRollover);
    await storeRollover.updateAppState((prev) => ({
      ...prev,
      streakState: {
        ...prev.streakState,
        dailyResetAtIso: '2026-11-28T01:00:00.000Z',
        watchCaseProgressMinutes: 180,
        watchCaseTargetMinutes: 180,
        watchCaseCycleKey: '2026-11-27',
        updatedAt: '2026-11-27T23:00:00.000Z',
      },
    }));
    const engineRollover = createDesktopKeeperEngine({
      store: storeRollover,
      actions: createMockActions().actions,
    });
    const tDay2 = Date.parse('2026-11-28T10:00:00.000Z');
    const afterRollover = await engineRollover.handleDomProfile(
      {
        username: 'nanuk007',
        progressLine: '75% towards Lvl 64',
        streakText: 'x91',
        freezeText: '1',
      },
      new Date(tDay2).toISOString(),
      tDay2,
    );
    expect(afterRollover.appState.streakState.watchCaseProgressMinutes).toBe(0);
    expect(afterRollover.appState.streakState.watchCaseCycleKey).toBe('2026-11-28');
    expect(computeStreakTimers(afterRollover.appState.streakState, 2, tDay2).watchCaseMinutesInCycle).toBe(
      0,
    );

    // 4. IMPORT_STATE (merge) preserves deduplication, non-doubled channel totals, watchCaseCycleKey, and desktopConfig.json
    const existingReward: RewardUnpackRecord = {
      id: 'desktop-rew-1',
      dedupeKey: 'daily:feelscomfyman:4910688',
      openedAt: '2026-11-28T16:00:10.000Z',
      caseType: 'daily',
      caseName: 'Daily Reward',
      itemName: 'FEELSCOMFYMAN',
      itemCategory: 'emote',
      rarity: 'rare',
      isDuplicate: true,
      bonusWatchMinutes: 25,
      source: 'auto_api',
    };
    await store.updateAppState((prev) => ({
      ...prev,
      rewardUnpacks: [existingReward],
      channelStats: {
        xqc: {
          slug: 'xqc',
          displayName: 'xQc',
          totalWatchSeconds: 3600,
          sessionsCount: 2,
          lastWatchedAt: '2026-11-28T15:00:00.000Z',
          lastSeenLiveAt: '2026-11-28T15:00:00.000Z',
          isPriority: true,
        },
      },
    }));

    const extExport: AppState = createDefaultAppState('2026-11-28T17:00:00.000Z');
    extExport.streakState.watchCaseCycleKey = '2026-11-28';
    extExport.streakState.watchCaseProgressMinutes = 45;
    extExport.streakState.updatedAt = '2026-11-28T17:00:00.000Z';
    extExport.rewardUnpacks = [
      { ...existingReward, id: 'ext-rew-copy' },
      {
        id: 'ext-rew-2',
        dedupeKey: 'watch_event:rarebadge:4910700',
        openedAt: '2026-11-28T16:40:00.000Z',
        caseType: 'watch_event',
        caseName: 'Sunset Case',
        itemName: 'RAREBADGE',
        itemCategory: 'badge',
        rarity: 'epic',
        isDuplicate: false,
        bonusWatchMinutes: 0,
        source: 'auto_dom',
      },
    ];
    extExport.channelStats = {
      xqc: {
        slug: 'xqc',
        displayName: 'xQc',
        totalWatchSeconds: 3600,
        sessionsCount: 2,
        lastWatchedAt: '2026-11-28T16:30:00.000Z',
        lastSeenLiveAt: '2026-11-28T16:30:00.000Z',
        isPriority: true,
      },
    };
    const rawBackup = exportStateToJson(extExport);

    const merge1 = await engine.dispatchAction({
      type: 'IMPORT_STATE',
      rawJson: rawBackup,
      mode: 'merge',
    });
    const merge2 = await engine.dispatchAction({
      type: 'IMPORT_STATE',
      rawJson: rawBackup,
      mode: 'merge',
    });

    expect(merge1.ok).toBe(true);
    expect(merge2.ok).toBe(true);
    expect(merge2.snapshot.appState.rewardUnpacks).toHaveLength(2);
    expect(merge2.snapshot.appState.channelStats.xqc.totalWatchSeconds).toBe(3600);
    expect(merge2.snapshot.appState.channelStats.xqc.sessionsCount).toBe(2);
    expect(merge2.snapshot.appState.streakState.watchCaseCycleKey).toBe('2026-11-28');
    expect(merge2.snapshot.appState.streakState.watchCaseProgressMinutes).toBe(45);
    expect(merge2.snapshot.desktopConfig).toEqual(savedDesktopConfig);
    expect(await store.loadDesktopConfig()).toEqual(savedDesktopConfig);

    // 5. Cross-day backup import (Day 1 backup imported on Day 2 via IMPORT_STATE merge)
    const day1Backup: AppState = createDefaultAppState('2026-11-27T20:00:00.000Z');
    day1Backup.streakState.dailyResetAtIso = '2026-11-28T01:00:00.000Z';
    day1Backup.streakState.watchCaseCycleKey = '2026-11-27';
    day1Backup.streakState.watchCaseProgressMinutes = 180;
    day1Backup.streakState.watchCaseTargetMinutes = 180;
    day1Backup.streakState.updatedAt = '2026-11-27T20:00:00.000Z';
    const rawDay1Backup = exportStateToJson(day1Backup);

    const tDay2Import = Date.parse('2026-11-28T17:30:00.000Z');
    // 5a. Importing Day 1 backup into an already-rolled-over Day 2 state preserves Day 2 cycle & progress
    const mergeDay1IntoDay2 = await engine.dispatchAction(
      {
        type: 'IMPORT_STATE',
        rawJson: rawDay1Backup,
        mode: 'merge',
      },
      tDay2Import,
    );
    expect(mergeDay1IntoDay2.ok).toBe(true);
    expect(mergeDay1IntoDay2.snapshot.appState.streakState.watchCaseCycleKey).toBe('2026-11-28');
    expect(mergeDay1IntoDay2.snapshot.appState.streakState.watchCaseProgressMinutes).toBe(45);

    // 5b. Importing Day 1 backup on Day 2 into an older pre-reset state rolls over watchCaseCycleKey cleanly on Day 2
    const dirCrossDay = await makeTempDir();
    const storeCrossDay = createFileStore(dirCrossDay);
    await storeCrossDay.updateAppState((prev) => ({
      ...prev,
      streakState: {
        ...prev.streakState,
        watchCaseCycleKey: '2026-11-27',
        watchCaseProgressMinutes: 0,
        updatedAt: '2026-11-27T08:00:00.000Z',
      },
    }));
    const engineCrossDay = createDesktopKeeperEngine({
      store: storeCrossDay,
      actions: createMockActions().actions,
    });
    const crossDayMerge = await engineCrossDay.dispatchAction(
      {
        type: 'IMPORT_STATE',
        rawJson: rawDay1Backup,
        mode: 'merge',
      },
      tDay2Import,
    );
    expect(crossDayMerge.ok).toBe(true);
    expect(
      computeStreakTimers(crossDayMerge.snapshot.appState.streakState, 2, tDay2Import),
    ).toMatchObject({
      cycleKey: '2026-11-28',
      watchCaseMinutesInCycle: 0,
    });
    const postImportDay2 = await engineCrossDay.handleDomProfile(
      {
        username: 'nanuk007',
        progressLine: '80% towards Lvl 64',
        streakText: 'x91',
        freezeText: '1',
      },
      new Date(tDay2Import + 1_000).toISOString(),
      tDay2Import + 1_000,
    );
    expect(postImportDay2.appState.streakState.watchCaseCycleKey).toBe('2026-11-28');
    expect(postImportDay2.appState.streakState.watchCaseProgressMinutes).toBe(0);
  });

  it('Review Focus: triggers xpStagnationWarning: true and 1 deduplicated XP Stagnation Warning notification after >= 25m playing with unchanged XP, and clears immediately on XP advance', async () => {
    const dir = await makeTempDir();
    const store = createFileStore(dir);
    const nativeSent: Array<{ title: string; body: string }> = [];
    const notifier = createDesktopNotifier(dir, (title, body) => {
      nativeSent.push({ title, body });
    });

    const mock = createMockActions();
    // Wire actions.notify through notifier so persistence + deduplication is verified end-to-end
    mock.actions.notify = vi.fn(async (key, title, message) => {
      await notifier.notifyOnce(key, title, message, Date.now());
    });

    const engine = createDesktopKeeperEngine({ store, actions: mock.actions, notifier });
    const t0 = Date.parse('2026-11-28T16:00:00.000Z');

    await engine.dispatchAction(
      {
        type: 'KEEPER_UPDATE_CONFIG',
        patch: { priorityChannels: ['xqc'] },
      },
      t0,
    );
    await engine.dispatchAction({ type: 'KEEPER_START' }, t0);

    // Initial XP snapshot observed
    await engine.handleApiTap(
      '/api/v2/user/progress',
      {
        username: 'nanuk007',
        level: 63,
        progress_xp: 3600,
        xp_to_next_level: 1200,
        total_xp: 50000,
      },
      new Date(t0).toISOString(),
      t0,
    );

    // Continuous advancing video playback for 24 minutes 45 seconds (< 25m) -> no warning yet
    let ct = 10;
    for (let elapsed = 0; elapsed <= 24 * 60_000 + 45_000; elapsed += 60_000) {
      const snap = await engine.handleHeartbeat(
        makeHeartbeat({ currentTime: ct }, t0 + elapsed),
        t0 + elapsed,
      );
      expect(snap.appState.keeperRuntime.playbackState).toBe('playing');
      expect(snap.status.xpStagnationWarning).toBe(false);
      ct += 60;
    }
    expect(nativeSent.filter((n) => n.title === 'XP Stagnation Warning')).toHaveLength(0);

    // Identical DOM snapshot at 20m does NOT reset the stagnation timer
    await engine.handleDomProfile(
      { username: 'nanuk007', progressLine: '75% towards Lvl 64' },
      new Date(t0 + 20 * 60_000).toISOString(),
      t0 + 20 * 60_000,
    );

    // At exactly 25m -> triggers xpStagnationWarning: true + 1 deduplicated notification
    const at25m = await engine.handleHeartbeat(
      makeHeartbeat({ currentTime: ct }, t0 + 25 * 60_000),
      t0 + 25 * 60_000,
    );
    expect(at25m.status.xpStagnationWarning).toBe(true);
    expect(nativeSent.filter((n) => n.title === 'XP Stagnation Warning')).toHaveLength(1);

    // Continued playing at 26m and 30m keeps warning true without spamming additional notifications
    ct += 60;
    const at26m = await engine.handleHeartbeat(
      makeHeartbeat({ currentTime: ct }, t0 + 26 * 60_000),
      t0 + 26 * 60_000,
    );
    expect(at26m.status.xpStagnationWarning).toBe(true);
    ct += 240;
    const at30m = await engine.handleHeartbeat(
      makeHeartbeat({ currentTime: ct }, t0 + 30 * 60_000),
      t0 + 30 * 60_000,
    );
    expect(at30m.status.xpStagnationWarning).toBe(true);
    expect(nativeSent.filter((n) => n.title === 'XP Stagnation Warning')).toHaveLength(1);

    // Advancing XP immediately clears xpStagnationWarning = false
    const afterAdvance = await engine.handleApiTap(
      '/api/v2/user/progress',
      {
        username: 'nanuk007',
        level: 63,
        progress_xp: 3750,
        xp_to_next_level: 1050,
        total_xp: 50150,
      },
      new Date(t0 + 31 * 60_000).toISOString(),
      t0 + 31 * 60_000,
    );
    expect(afterAdvance.status.xpStagnationWarning).toBe(false);
    expect(engine.getRuntimeStatus().xpStagnationWarning).toBe(false);
  });

  it('triggers xpStagnationWarning after full threshold even if no XP marker arrived while playing, and clears when stopping or leaving playing', async () => {
    const dir = await makeTempDir();
    const store = createFileStore(dir);
    const mock = createMockActions();
    const engine = createDesktopKeeperEngine({ store, actions: mock.actions });

    const t0 = Date.parse('2026-11-28T18:00:00.000Z');
    await engine.dispatchAction(
      { type: 'UPDATE_DESKTOP_CONFIG', patch: { xpStagnationThresholdMinutes: 10 } },
      t0,
    );
    await engine.dispatchAction(
      { type: 'KEEPER_UPDATE_CONFIG', patch: { priorityChannels: ['xqc'] } },
      t0,
    );
    await engine.dispatchAction({ type: 'KEEPER_START' }, t0);

    await engine.handleHeartbeat(makeHeartbeat({ currentTime: 10 }, t0), t0);
    const at10m = await engine.handleHeartbeat(
      makeHeartbeat({ currentTime: 610 }, t0 + 10 * 60_000),
      t0 + 10 * 60_000,
    );
    expect(at10m.status.xpStagnationWarning).toBe(true);
    expect(mock.notifications.filter((n) => n.title === 'XP Stagnation Warning')).toHaveLength(1);

    // Leaving 'playing' (stream goes offline or user stops Keeper) clears warning immediately
    const offline = await engine.handleHeartbeat(
      makeHeartbeat({ isLive: false, paused: true, videoExists: false, currentTime: 0 }, t0 + 11 * 60_000),
      t0 + 11 * 60_000,
    );
    expect(offline.status.xpStagnationWarning).toBe(false);
  });

  it('reconciles startup by clearing ephemeral fields while preserving auth_blocked and muting hidden worker', async () => {
    const dir = await makeTempDir();
    const store = createFileStore(dir);
    await store.updateAppState((prev) => ({
      ...prev,
      keeperConfig: { ...prev.keeperConfig, enabled: true },
      keeperRuntime: {
        ...prev.keeperRuntime,
        keeperTabId: 42,
        keeperWindowId: 99,
        activeChannelSlug: 'xqc',
        activeSource: 'priority',
        playbackState: 'playing',
        consecutiveReloads: 4,
      },
    }));

    const mock = createMockActions(128);
    const engine = createDesktopKeeperEngine({ store, actions: mock.actions });
    const startupSnap = await engine.reconcileStartup();

    expect(startupSnap.appState.keeperRuntime.keeperTabId).toBeNull();
    expect(startupSnap.appState.keeperRuntime.keeperWindowId).toBeNull();
    expect(startupSnap.appState.keeperRuntime.activeChannelSlug).toBeNull();
    expect(startupSnap.appState.keeperRuntime.activeSource).toBe('none');
    expect(startupSnap.appState.keeperRuntime.playbackState).toBe('idle');
    expect(startupSnap.appState.keeperRuntime.consecutiveReloads).toBe(0);
    expect(startupSnap.status.isKickWindowVisible).toBe(false);
    expect(startupSnap.status.xpStagnationWarning).toBe(false);
    expect(startupSnap.status.workerMemoryMb).toBe(128);
    expect(mock.muteHistory).toContain(true);

    // Preserves auth_blocked on startup
    const dirAuth = await makeTempDir();
    const storeAuth = createFileStore(dirAuth);
    await storeAuth.updateAppState((prev) => ({
      ...prev,
      keeperRuntime: {
        ...prev.keeperRuntime,
        keeperTabId: 7,
        playbackState: 'auth_blocked',
      },
    }));
    const authEngine = createDesktopKeeperEngine({
      store: storeAuth,
      actions: createMockActions().actions,
    });
    const authStartup = await authEngine.reconcileStartup();
    expect(authStartup.appState.keeperRuntime.playbackState).toBe('auth_blocked');
    expect(authStartup.appState.keeperRuntime.keeperTabId).toBeNull();
  });

  it('enforces opt-in auto-claim gating, handles unsafe abort, sanitizes debug captures, and supports reward CRUD, UI/streak prefs, and TOGGLE_KICK_WINDOW', async () => {
    const dir = await makeTempDir();
    const store = createFileStore(dir);
    const mock = createMockActions();
    const engine = createDesktopKeeperEngine({ store, actions: mock.actions });
    const t0 = Date.parse('2026-11-28T16:00:00.000Z');

    // Default autoClaimEnabled is false -> claimButtonAvailable does NOT trigger auto-claim
    await engine.dispatchAction({ type: 'KEEPER_START' }, t0);
    await engine.dispatchAction(
      { type: 'UPDATE_UI_PREFS', patch: { debugCaptureEnabled: true, dailyWatchGoalHours: 40 } },
      t0,
    );
    await engine.handleDomRewards(
      { caseTitle: 'Daily Reward', claimButtonAvailable: true },
      new Date(t0 + 1000).toISOString(),
      t0 + 1000,
    );
    expect(mock.sentCommands.some((c) => c.type === 'TRIGGER_AUTO_CLAIM')).toBe(false);

    // Debug capture sanitizes secrets
    const tapSnap = await engine.handleApiTap(
      '/api/v2/user/progress',
      {
        authorization: 'Bearer secret-token-value',
        user: { username: 'nanuk007', email: 'secret@example.com', level: 63, progress_xp: 100, xp_to_next_level: 900 },
      },
      new Date(t0 + 2000).toISOString(),
      t0 + 2000,
    );
    expect(tapSnap.appState.uiPrefs.dailyWatchGoalHours).toBe(24);
    const debugJson = JSON.stringify(tapSnap.appState.debugCaptures);
    expect(debugJson).not.toContain('secret-token-value');
    expect(debugJson).not.toContain('secret@example.com');

    // Enable autoClaimEnabled explicitly -> dispatches TRIGGER_AUTO_CLAIM once per cycle
    await engine.dispatchAction(
      { type: 'KEEPER_UPDATE_CONFIG', patch: { autoClaimEnabled: true } },
      t0 + 3000,
    );
    const afterClaim = await engine.handleDomRewards(
      { caseTitle: 'Daily Reward', claimButtonAvailable: true },
      new Date(t0 + 4000).toISOString(),
      t0 + 4000,
    );
    expect(mock.sentCommands.filter((c) => c.type === 'TRIGGER_AUTO_CLAIM')).toHaveLength(1);
    const cycleKey = afterClaim.appState.keeperRuntime.lastAutoClaimAttemptCycleKey!;
    expect(cycleKey).toBeTruthy();

    // Unsafe abort disables autoClaimEnabled and emits Action Needed
    const aborted = await engine.handleAutoClaimResult(
      { attempted: false, cycleKey, abortedReason: 'unexpected_verification_or_captcha' },
      t0 + 5000,
    );
    expect(aborted.appState.keeperConfig.autoClaimEnabled).toBe(false);
    expect(mock.notifications.some((n) => n.title === 'Action Needed')).toBe(true);

    // Manual reward CRUD + validation + notes clearing
    const badManual = await engine.dispatchAction({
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
    });
    expect(badManual.ok).toBe(false);

    const addedManual = await engine.dispatchAction({
      type: 'LOG_MANUAL_REWARD',
      record: {
        openedAt: new Date(t0).toISOString(),
        caseType: 'daily',
        caseName: 'Daily Reward',
        itemName: 'KICK_EMOTE',
        itemCategory: 'emote',
        rarity: 'epic',
        isDuplicate: false,
        bonusWatchMinutes: 0,
        notes: 'Initial note',
      },
    });
    expect(addedManual.ok).toBe(true);
    const rewardId = addedManual.snapshot.appState.rewardUnpacks[0].id;

    const clearedNote = await engine.dispatchAction({
      type: 'UPDATE_REWARD',
      id: rewardId,
      patch: { notes: '   ', rarity: 'legendary' },
    });
    expect(clearedNote.ok).toBe(true);
    expect(clearedNote.snapshot.appState.rewardUnpacks[0].rarity).toBe('legendary');
    expect('notes' in clearedNote.snapshot.appState.rewardUnpacks[0]).toBe(false);

    const deleted = await engine.dispatchAction({ type: 'DELETE_REWARD', id: rewardId });
    expect(deleted.ok).toBe(true);
    expect(deleted.snapshot.appState.rewardUnpacks).toHaveLength(0);

    // TOGGLE_KICK_WINDOW & UPDATE_STREAK_PREFS & KEEPER_STOP
    const toggledOn = await engine.dispatchAction({ type: 'TOGGLE_KICK_WINDOW' });
    expect(toggledOn.snapshot.status.isKickWindowVisible).toBe(true);
    expect(mock.visibilityHistory).toContain(true);

    const streakBad = await engine.dispatchAction({
      type: 'UPDATE_STREAK_PREFS',
      resetHourLocal: Number.NaN,
    });
    expect(streakBad.ok).toBe(false);

    const streakOk = await engine.dispatchAction({
      type: 'UPDATE_STREAK_PREFS',
      resetHourLocal: 29,
    });
    expect(streakOk.ok).toBe(true);
    expect(streakOk.snapshot.appState.streakState.resetHourLocal).toBe(23);

    const stopped = await engine.dispatchAction({ type: 'KEEPER_STOP' });
    expect(stopped.snapshot.appState.keeperConfig.enabled).toBe(false);
    expect(mock.muteHistory[mock.muteHistory.length - 1]).toBe(true);
  });

  it('respects autoClaimCutoffHourLocal by holding auto-claim before cutoff time and firing at or after cutoff', async () => {
    const dir = await makeTempDir();
    const store = createFileStore(dir);
    const mock = createMockActions();
    const engine = createDesktopKeeperEngine({ store, actions: mock.actions });

    // Enable keeper and set auto-claim with 11 PM (23:00) cutoff
    await engine.dispatchAction({
      type: 'KEEPER_UPDATE_CONFIG',
      patch: { enabled: true, autoClaimEnabled: true, autoClaimCutoffHourLocal: 23 },
    });

    // 1. Current local time is 14:00 (2 PM) -> before cutoff -> does NOT trigger auto-claim
    const tAfternoon = new Date(2026, 10, 28, 14, 0, 0).getTime();
    await engine.handleDomRewards(
      { caseTitle: 'Sunset Reward Case', claimButtonAvailable: true },
      new Date(tAfternoon).toISOString(),
      tAfternoon,
    );
    expect(mock.sentCommands.filter((c) => c.type === 'TRIGGER_AUTO_CLAIM')).toHaveLength(0);

    // 2. Current local time is 23:05 (11:05 PM) -> at/after cutoff -> DOES trigger auto-claim
    const tNight = new Date(2026, 10, 28, 23, 5, 0).getTime();
    const afterNight = await engine.handleDomRewards(
      { caseTitle: 'Sunset Reward Case', claimButtonAvailable: true },
      new Date(tNight).toISOString(),
      tNight,
    );
    expect(mock.sentCommands.filter((c) => c.type === 'TRIGGER_AUTO_CLAIM')).toHaveLength(1);
    expect(afterNight.appState.keeperRuntime.lastAutoClaimAttemptCycleKey).toBeTruthy();
  });

  it('recovers gracefully from corrupt notifications.json and clears xpStagnationWarning when DOM % advances', async () => {
    const dir = await makeTempDir();
    await fs.writeFile(path.join(dir, 'notifications.json'), '{broken json!', 'utf8');
    const sent: Array<{ title: string; body: string }> = [];
    const notifier = createDesktopNotifier(dir, (title, body) => {
      sent.push({ title, body });
    });

    const ok = await notifier.notifyOnce('recover-key', 'Recovered', 'Works cleanly', 10_000);
    expect(ok).toBe(true);
    expect(sent).toHaveLength(1);
    const files = await fs.readdir(dir);
    expect(files.some((f) => /^notifications\.json\.corrupt\.\d+$/.test(f))).toBe(true);

    // DOM % advance clears xpStagnationWarning while preserving API XP fields
    const dir2 = await makeTempDir();
    const store = createFileStore(dir2);
    const mock = createMockActions();
    const engine = createDesktopKeeperEngine({ store, actions: mock.actions });
    const t0 = Date.parse('2026-11-28T19:00:00.000Z');

    await engine.dispatchAction({ type: 'KEEPER_UPDATE_CONFIG', patch: { priorityChannels: ['xqc'] } }, t0);
    await engine.dispatchAction({ type: 'KEEPER_START' }, t0);
    await engine.handleApiTap(
      '/api/v2/user/progress',
      { username: 'nanuk007', level: 63, progress_xp: 3600, xp_to_next_level: 1200, total_xp: 50000 },
      new Date(t0).toISOString(),
      t0,
    );
    await engine.handleHeartbeat(makeHeartbeat({ currentTime: 10 }, t0), t0);
    const stagnant = await engine.handleHeartbeat(
      makeHeartbeat({ currentTime: 1510 }, t0 + 25 * 60_000),
      t0 + 25 * 60_000,
    );
    expect(stagnant.status.xpStagnationWarning).toBe(true);

    const clearedByDom = await engine.handleDomProfile(
      { username: 'nanuk007', progressLine: '77% towards Lvl 64' },
      new Date(t0 + 26 * 60_000).toISOString(),
      t0 + 26 * 60_000,
    );
    expect(clearedByDom.status.xpStagnationWarning).toBe(false);
    expect(clearedByDom.appState.profileProgress).toMatchObject({
      source: 'api',
      progressXp: 3600,
      xpToNextLevel: 1200,
      totalXp: 50000,
      percentToNextLevel: 77,
    });
  });

  it('prevents premature checkWatchdog stall recovery from stale lastHeartbeatAt after reconcileStartup, KEEPER_STOP/START, or channel switch', async () => {
    // 1. reconcileStartup clears lastHeartbeatAt and immediate checkWatchdog / KEEPER_START + checkWatchdog does not stall
    const dirStartup = await makeTempDir();
    const storeStartup = createFileStore(dirStartup);
    const tRestart = Date.parse('2026-11-28T18:00:00.000Z');
    await storeStartup.updateAppState((prev) => ({
      ...prev,
      keeperConfig: {
        ...prev.keeperConfig,
        enabled: true,
        priorityChannels: ['xqc'],
        stallThresholdSeconds: 45,
      },
      keeperRuntime: {
        ...prev.keeperRuntime,
        activeChannelSlug: 'xqc',
        activeSource: 'priority',
        playbackState: 'playing',
        lastHeartbeatAt: new Date(tRestart - 600_000).toISOString(),
        lastSwitchAt: new Date(tRestart - 1_200_000).toISOString(),
      },
    }));

    const mockStartup = createMockActions();
    const startupEngine = createDesktopKeeperEngine({
      store: storeStartup,
      actions: mockStartup.actions,
    });
    const reconciled = await startupEngine.reconcileStartup(tRestart);
    expect(reconciled.appState.keeperRuntime.lastHeartbeatAt).toBeNull();

    const watchdogAfterStartup = await startupEngine.checkWatchdog(tRestart + 1_000);
    expect(watchdogAfterStartup.appState.keeperRuntime.playbackState).toBe('idle');
    expect(
      mockStartup.sentCommands.filter((c) => c.type === 'SOFT_PLAY_RECOVER'),
    ).toHaveLength(0);
    expect(mockStartup.reloadCount).toBe(0);

    const startedAfterReconcile = await startupEngine.dispatchAction(
      { type: 'KEEPER_START' },
      tRestart + 2_000,
    );
    expect(startedAfterReconcile.snapshot.appState.keeperRuntime.lastHeartbeatAt).toBeNull();
    const watchdogAfterStart = await startupEngine.checkWatchdog(tRestart + 7_000);
    expect(watchdogAfterStart.appState.keeperRuntime.playbackState).toBe('idle');
    expect(
      mockStartup.sentCommands.filter((c) => c.type === 'SOFT_PLAY_RECOVER'),
    ).toHaveLength(0);
    expect(mockStartup.reloadCount).toBe(0);

    // 2. KEEPER_STOP clears lastHeartbeatAt so restarting > 60s later + checkWatchdog does not stall
    const dirStopStart = await makeTempDir();
    const storeStopStart = createFileStore(dirStopStart);
    const mockStopStart = createMockActions();
    const stopStartEngine = createDesktopKeeperEngine({
      store: storeStopStart,
      actions: mockStopStart.actions,
    });
    const t0 = Date.parse('2026-11-28T18:10:00.000Z');
    await stopStartEngine.dispatchAction(
      { type: 'KEEPER_UPDATE_CONFIG', patch: { priorityChannels: ['xqc'] } },
      t0,
    );
    await stopStartEngine.dispatchAction({ type: 'KEEPER_START' }, t0);
    await stopStartEngine.handleHeartbeat(makeHeartbeat({ currentTime: 10 }, t0 + 5_000), t0 + 5_000);

    const stopped = await stopStartEngine.dispatchAction(
      { type: 'KEEPER_STOP' },
      t0 + 10_000,
    );
    expect(stopped.snapshot.appState.keeperRuntime.lastHeartbeatAt).toBeNull();

    const tRestarted = t0 + 130_000;
    const restarted = await stopStartEngine.dispatchAction(
      { type: 'KEEPER_START' },
      tRestarted,
    );
    expect(restarted.snapshot.appState.keeperRuntime.lastHeartbeatAt).toBeNull();
    const watchdogAfterRestart = await stopStartEngine.checkWatchdog(tRestarted + 5_000);
    expect(watchdogAfterRestart.appState.keeperRuntime.playbackState).toBe('idle');
    expect(
      mockStopStart.sentCommands.filter((c) => c.type === 'SOFT_PLAY_RECOVER'),
    ).toHaveLength(0);
    expect(mockStopStart.reloadCount).toBe(0);

    // 3. Channel switch in runPollCycle clears lastHeartbeatAt so immediate checkWatchdog does not stall
    await stopStartEngine.handleHeartbeat(
      makeHeartbeat({ channelSlug: 'summit1g', currentTime: 20 }, tRestarted + 10_000),
      tRestarted + 10_000,
    );
    await storeStopStart.updateAppState((prev) => ({
      ...prev,
      keeperConfig: {
        ...prev.keeperConfig,
        priorityChannels: ['xqc'],
        fallbackChannels: ['summit1g'],
        fallbackMode: 'backup_list',
      },
      keeperRuntime: {
        ...prev.keeperRuntime,
        activeChannelSlug: 'summit1g',
        activeSource: 'fallback',
        playbackState: 'playing',
        lastHeartbeatAt: new Date(tRestarted + 10_000).toISOString(),
      },
    }));
    const tSwitch = tRestarted + 100_000; // 90s after summit1g heartbeat
    const switched = await stopStartEngine.runPollCycle(
      { xqc: { slug: 'xqc', isLive: true }, summit1g: { slug: 'summit1g', isLive: true } },
      tSwitch,
    );
    expect(switched.appState.keeperRuntime.activeChannelSlug).toBe('xqc');
    expect(switched.appState.keeperRuntime.lastHeartbeatAt).toBeNull();
    const watchdogAfterSwitch = await stopStartEngine.checkWatchdog(tSwitch + 5_000);
    expect(watchdogAfterSwitch.appState.keeperRuntime.playbackState).toBe('idle');
    expect(
      mockStopStart.sentCommands.filter((c) => c.type === 'SOFT_PLAY_RECOVER'),
    ).toHaveLength(0);
    expect(mockStopStart.reloadCount).toBe(0);

    // 4. checkWatchdog uses Math.max(lastHbMs, lastSwitchMs) when both are finite
    await storeStopStart.updateAppState((prev) => ({
      ...prev,
      keeperRuntime: {
        ...prev.keeperRuntime,
        activeChannelSlug: 'xqc',
        playbackState: 'idle',
        lastHeartbeatAt: new Date(tSwitch - 120_000).toISOString(),
        lastSwitchAt: new Date(tSwitch).toISOString(),
      },
    }));
    const guardedWatchdog = await stopStartEngine.checkWatchdog(tSwitch + 10_000);
    expect(guardedWatchdog.appState.keeperRuntime.playbackState).toBe('idle');
    expect(
      mockStopStart.sentCommands.filter((c) => c.type === 'SOFT_PLAY_RECOVER'),
    ).toHaveLength(0);
    expect(mockStopStart.reloadCount).toBe(0);
  });

  it('protects existing source: api ProfileProgress from DOM replacement when totalXp or progressXp is present without xpToNextLevel', async () => {
    const dir = await makeTempDir();
    const store = createFileStore(dir);
    const engine = createDesktopKeeperEngine({
      store,
      actions: createMockActions().actions,
    });
    const t0 = Date.parse('2026-11-28T18:30:00.000Z');

    await engine.handleApiTap(
      '/api/v2/user/progress',
      {
        username: 'nanuk007',
        level: 63,
        progress_xp: 3600,
        total_xp: 50000,
      },
      new Date(t0).toISOString(),
      t0,
    );

    const afterDom = await engine.handleDomProfile(
      {
        username: 'nanuk007',
        progressLine: '76% towards Lvl 64',
        streakText: 'x90',
      },
      new Date(t0 + 10_000).toISOString(),
      t0 + 10_000,
    );

    expect(afterDom.appState.profileProgress).toMatchObject({
      source: 'api',
      level: 63,
      progressXp: 3600,
      xpToNextLevel: null,
      totalXp: 50000,
      percentToNextLevel: 76,
    });
  });

  it('syncs keeper enabled and ecoMode160p to worker actions across startup, start, update, and stop', async () => {
    const dir = await makeTempDir();
    const store = createFileStore(dir);
    const mock = createMockActions();
    const engine = createDesktopKeeperEngine({ store, actions: mock.actions });

    await engine.reconcileStartup();
    await engine.dispatchAction({
      type: 'KEEPER_UPDATE_CONFIG',
      patch: { priorityChannels: ['xqc'], ecoMode160p: true },
    });
    await engine.dispatchAction({ type: 'KEEPER_START' });
    await engine.dispatchAction({
      type: 'KEEPER_UPDATE_CONFIG',
      patch: { ecoMode160p: false },
    });
    await engine.dispatchAction({ type: 'KEEPER_STOP' });

    expect(mock.syncedKeeperConfigs).toEqual([
      { enabled: false, ecoMode160p: true },
      { enabled: false, ecoMode160p: true },
      { enabled: true, ecoMode160p: true },
      { enabled: true, ecoMode160p: false },
      { enabled: false, ecoMode160p: false },
    ]);
  });

  it('tracks activeSession telemetry from KEEPER_START through state updates until KEEPER_STOP', async () => {
    const dir = await makeTempDir();
    const store = createFileStore(dir);
    const mock = createMockActions();
    const engine = createDesktopKeeperEngine({ store, actions: mock.actions });
    const t0 = Date.parse('2026-12-01T10:00:00.000Z');

    const makeReward = (id: string, itemName: string): RewardUnpackRecord => ({
      id,
      dedupeKey: id,
      openedAt: new Date(t0 + 60_000).toISOString(),
      caseType: 'other',
      caseName: 'Test',
      itemName,
      itemCategory: 'prize',
      rarity: 'rare',
      isDuplicate: false,
      bonusWatchMinutes: 0,
      source: 'auto_api',
    });

    await store.updateAppState((prev) => ({
      ...prev,
      profileProgress: {
        username: 'tester',
        level: 7,
        progressXp: 100,
        xpToNextLevel: 400,
        totalXp: 5000,
        percentToNextLevel: 20,
        source: 'api',
        updatedAt: new Date(t0).toISOString(),
      },
      channelStats: {
        xqc: {
          slug: 'xqc',
          displayName: 'xQc',
          totalWatchSeconds: 600,
          sessionsCount: 1,
          lastWatchedAt: null,
          lastSeenLiveAt: null,
          isPriority: true,
        },
      },
      rewardUnpacks: [makeReward('kick-collectible:old', 'Old Badge')],
    }));

    expect((await engine.getSnapshot()).status.activeSession).toBeNull();

    const started = await engine.dispatchAction({ type: 'KEEPER_START' }, t0);
    const session = started.snapshot.status.activeSession;
    expect(session).not.toBeNull();
    expect(session?.startedAtIso).toBe(new Date(t0).toISOString());
    expect(session?.baselineWatchMinutes).toBe(10);
    expect(session?.baselineLevel).toBe(7);
    expect(session?.baselinePercentToNext).toBe(20);
    expect(session?.baselineRewardsCount).toBe(1);
    expect(session?.watchMinutesGained).toBe(0);
    expect(session?.recentGains).toEqual([]);

    await store.updateAppState((prev) => ({
      ...prev,
      channelStats: {
        xqc: { ...prev.channelStats.xqc!, totalWatchSeconds: 600 + 95 * 60 },
      },
      rewardUnpacks: [
        ...prev.rewardUnpacks,
        makeReward('kick-drop:camp1:r1', 'Golden Skin'),
        makeReward('kick-collectible:new', 'Neon Emote'),
      ],
    }));

    const updated = (await engine.getSnapshot()).status.activeSession;
    expect(updated?.startedAtIso).toBe(new Date(t0).toISOString());
    expect(updated?.watchMinutesGained).toBe(95);
    expect(updated?.dropsClaimedGained).toBe(1);
    expect(updated?.rewardsGained).toBe(1);
    expect(updated?.recentGains).toEqual(['Neon Emote', 'Drop: Golden Skin']);

    // Re-reading the same state does not double count.
    const again = (await engine.getSnapshot()).status.activeSession;
    expect(again?.dropsClaimedGained).toBe(1);
    expect(again?.rewardsGained).toBe(1);
    expect(again?.recentGains).toHaveLength(2);

    const stopped = await engine.dispatchAction({ type: 'KEEPER_STOP' });
    expect(stopped.snapshot.status.activeSession).toBeNull();
  });

  it('initializes activeSession on startup when the keeper is already enabled', async () => {
    const dir = await makeTempDir();
    const store = createFileStore(dir);
    const mock = createMockActions();
    const engine = createDesktopKeeperEngine({ store, actions: mock.actions });
    await store.updateAppState((prev) => ({
      ...prev,
      keeperConfig: { ...prev.keeperConfig, enabled: true },
    }));

    const snap = await engine.reconcileStartup();
    expect(snap.status.activeSession).not.toBeNull();
    expect(snap.status.activeSession?.watchMinutesGained).toBe(0);
  });

  it('handles CLEAR_KICK_SESSION by invoking clearSessionStorage, resetting profile progress and keeper runtime', async () => {
    const dir = await makeTempDir();
    const store = createFileStore(dir);
    const mock = createMockActions();
    const engine = createDesktopKeeperEngine({ store, actions: mock.actions });

    // Seed state with an authenticated profile and running keeper
    await store.updateAppState((prev) => ({
      ...prev,
      profileProgress: {
        username: 'streamerFan',
        level: 42,
        progressXp: 120,
        xpToNextLevel: 500,
        totalXp: 9000,
        percentToNextLevel: 24,
        source: 'api',
        updatedAt: '2026-11-28T20:00:00.000Z',
      },
      keeperRuntime: {
        ...prev.keeperRuntime,
        playbackState: 'playing',
        consecutiveReloads: 3,
        lastHeartbeatAt: '2026-11-28T20:05:00.000Z',
      },
    }));

    const result = await engine.dispatchAction({ type: 'CLEAR_KICK_SESSION' });

    expect(result.ok).toBe(true);
    expect(mock.clearSessionCount).toBe(1);
    expect(result.snapshot.appState.profileProgress).toBeNull();
    expect(result.snapshot.appState.keeperRuntime.playbackState).toBe('idle');
    expect(result.snapshot.appState.keeperRuntime.consecutiveReloads).toBe(0);
    expect(result.snapshot.appState.keeperRuntime.lastHeartbeatAt).toBeNull();

    // Verify persisted
    const loaded = await store.loadAppState();
    expect(loaded.profileProgress).toBeNull();
    expect(loaded.keeperRuntime.playbackState).toBe('idle');
  });

  it('handles IMPORT_KICK_COOKIE by invoking importKickCookie on worker and rejecting empty input', async () => {
    const dir = await makeTempDir();
    const store = createFileStore(dir);
    const mock = createMockActions();
    const engine = createDesktopKeeperEngine({ store, actions: mock.actions });

    // Empty cookie fails validation
    const emptyResult = await engine.dispatchAction({
      type: 'IMPORT_KICK_COOKIE',
      cookieValue: '   ',
    });
    expect(emptyResult.ok).toBe(false);
    expect(emptyResult.error).toContain('Cookie value cannot be empty');

    // Valid cookie invokes importKickCookie
    const validResult = await engine.dispatchAction({
      type: 'IMPORT_KICK_COOKIE',
      cookieValue: 'session_token=123456%7Copera_session',
    });
    expect(validResult.ok).toBe(true);
    expect(mock.importedCookies).toEqual(['session_token=123456%7Copera_session']);

    // Clears auth_blocked back to idle on successful cookie import
    await store.updateAppState((s) => ({
      ...s,
      keeperRuntime: {
        ...s.keeperRuntime,
        playbackState: 'auth_blocked',
        consecutiveReloads: 3,
      },
    }));
    const clearedAuthRes = await engine.dispatchAction({
      type: 'IMPORT_KICK_COOKIE',
      cookieValue: 'session_token=123456%7Crenewed',
    });
    expect(clearedAuthRes.ok).toBe(true);
    expect(clearedAuthRes.snapshot.appState.keeperRuntime.playbackState).toBe('idle');
    expect(clearedAuthRes.snapshot.appState.keeperRuntime.consecutiveReloads).toBe(0);
  });

  it('restores saved cookie summary on reconcileStartup and clears it on CLEAR_KICK_SESSION', async () => {
    const dir = await makeTempDir();
    const store = createFileStore(dir);
    const mock = createMockActions();
    mock.actions.restoreSavedCookies = vi.fn(async () => ({
      hasSavedSessionCookie: true,
      savedCookieCount: 2,
      savedCookieNames: ['kick_session', 'XSRF-TOKEN'],
    }));

    const engine = createDesktopKeeperEngine({
      store,
      actions: mock.actions,
    });

    const startupSnap = await engine.reconcileStartup();
    expect(mock.actions.restoreSavedCookies).toHaveBeenCalledTimes(1);
    expect(startupSnap.status.hasSavedSessionCookie).toBe(true);
    expect(startupSnap.status.savedCookieCount).toBe(2);
    expect(startupSnap.status.savedCookieNames).toEqual(['kick_session', 'XSRF-TOKEN']);

    const cleared = await engine.dispatchAction({ type: 'CLEAR_KICK_SESSION' });
    expect(cleared.ok).toBe(true);
    expect(cleared.snapshot.status.hasSavedSessionCookie).toBe(false);
    expect(cleared.snapshot.status.savedCookieCount).toBe(0);
    expect(cleared.snapshot.status.savedCookieNames).toEqual([]);
  });

  it('handles ERR_FAILED loadError cleanly on IMPORT_KICK_COOKIE and TOGGLE_KICK_WINDOW while preserving cookie and visibility state', async () => {
    const dir = await makeTempDir();
    const store = createFileStore(dir);
    const mock = createMockActions();
    mock.actions.importKickCookie = vi.fn(async () => ({
      loadError: "ERR_FAILED (-2) loading 'https://kick.com/'",
    }));
    mock.actions.getSavedCookieSummary = vi.fn(async () => ({
      hasSavedSessionCookie: true,
      savedCookieCount: 1,
      savedCookieNames: ['kick_session'],
    }));
    mock.actions.setKickWindowVisible = vi.fn(async () => ({
      loadError: "ERR_FAILED (-2) loading 'https://kick.com/'",
    }));

    const engine = createDesktopKeeperEngine({
      store,
      actions: mock.actions,
    });

    const importRes = await engine.dispatchAction({
      type: 'IMPORT_KICK_COOKIE',
      cookieValue: 'kick_session=abc',
    });
    expect(importRes.ok).toBe(false);
    expect(importRes.error).toContain('Session cookie saved and remembered');
    expect(importRes.snapshot.status.hasSavedSessionCookie).toBe(true);
    expect(importRes.snapshot.status.savedCookieNames).toEqual(['kick_session']);

    const toggleRes = await engine.dispatchAction({
      type: 'TOGGLE_KICK_WINDOW',
      visible: true,
    });
    expect(toggleRes.ok).toBe(false);
    expect(toggleRes.error).toContain('Kick window opened, but loading Kick failed');
    expect(toggleRes.snapshot.status.isKickWindowVisible).toBe(true);

    const updatedSnap = await engine.updateSavedCookieSummary({
      hasSavedSessionCookie: true,
      savedCookieCount: 2,
      savedCookieNames: ['kick_session', 'cf_clearance'],
    });
    expect(updatedSnap.status.savedCookieCount).toBe(2);
    expect(updatedSnap.status.savedCookieNames).toEqual(['kick_session', 'cf_clearance']);
  });

  it('persists prefer247InCategory & categoryMatchKeywords, supports SCAN_FALLBACK_CATEGORY, and picks 24/7 stream during runPollCycle', async () => {
    const dir = await makeTempDir();
    const store = createFileStore(dir);
    const mock = createMockActions();
    mock.actions.scanCategoryChannels = vi.fn(async () => [
      {
        slug: 'bigstreamer',
        isLive: true,
        category: 'Just Chatting',
        categorySlug: 'just-chatting',
        streamTitle: 'Normal Stream',
        viewerCount: 25_000,
      },
      {
        slug: 'lofi247',
        displayName: 'Lofi247',
        isLive: true,
        category: 'Just Chatting',
        categorySlug: 'just-chatting',
        streamTitle: '24/7 Radio Chill',
        viewerCount: 400,
      },
    ]);

    const engine = createDesktopKeeperEngine({
      store,
      actions: mock.actions,
    });

    const configRes = await engine.dispatchAction({
      type: 'KEEPER_UPDATE_CONFIG',
      patch: {
        fallbackMode: 'category',
        fallbackCategory: 'Just Chatting',
        prefer247InCategory: true,
        categoryMatchKeywords: [' 24/7 ', 'subathon', '24/7', ''],
      },
    });
    expect(configRes.ok).toBe(true);
    expect(configRes.snapshot.appState.keeperConfig.prefer247InCategory).toBe(true);
    expect(configRes.snapshot.appState.keeperConfig.categoryMatchKeywords).toEqual([
      '24/7',
      'subathon',
    ]);

    const scanRes = await engine.dispatchAction({
      type: 'SCAN_FALLBACK_CATEGORY',
    });
    expect(scanRes.ok).toBe(true);
    expect(mock.actions.scanCategoryChannels).toHaveBeenCalledWith('Just Chatting');
    expect(scanRes.snapshot.status.liveChannels.lofi247).toMatchObject({
      slug: 'lofi247',
      streamTitle: '24/7 Radio Chill',
    });

    await engine.dispatchAction({ type: 'KEEPER_START' });
    const pollSnap = await engine.runPollCycle({
      bigstreamer: {
        slug: 'bigstreamer',
        isLive: true,
        category: 'Just Chatting',
        categorySlug: 'just-chatting',
        streamTitle: 'Normal Stream',
        viewerCount: 25_000,
      },
      lofi247: {
        slug: 'lofi247',
        isLive: true,
        category: 'Just Chatting',
        categorySlug: 'just-chatting',
        streamTitle: '24/7 Radio Chill',
        viewerCount: 400,
      },
    });
    expect(pollSnap.appState.keeperRuntime.activeChannelSlug).toBe('lofi247');
    expect(mock.navigatedUrls).toContain('https://kick.com/lofi247');
  });

  it('scans drops, detects livestreamId refresh, and hops away from channels that stay stalled after reload', async () => {
    const dir = await makeTempDir();
    const store = createFileStore(dir);
    const mock = createMockActions();
    mock.actions.fetchDropsCampaigns = vi.fn(async () => [
      {
        id: 'drop-cs2',
        name: 'CS2 Drop',
        organizationName: 'ESL',
        categoryName: 'Counter-Strike 2',
        categorySlug: 'counter-strike-2',
        eligibleChannelSlugs: [],
        startsAt: null,
        endsAt: new Date(Date.now() + 10 * 86_400_000).toISOString(),
        status: 'active' as const,
        progressMinutes: 30,
        maxRequiredMinutes: 120,
        remainingMinutes: 90,
        allClaimed: false,
        hasReadyReward: false,
        rewards: [],
        updatedAt: '2026-11-29T15:00:00.000Z',
      },
    ]);

    const engine = createDesktopKeeperEngine({ store, actions: mock.actions });
    await engine.dispatchAction({
      type: 'KEEPER_UPDATE_CONFIG',
      patch: { autoDropsEnabled: true, hopOnStreamRefresh: true, hopOnCategoryMismatch: true },
    });
    const scanRes = await engine.dispatchAction({ type: 'SCAN_DROPS_NOW' });
    expect(scanRes.ok).toBe(true);
    expect(scanRes.snapshot.status.activeDropCampaignId).toBe('drop-cs2');

    await engine.dispatchAction({ type: 'KEEPER_START' });

    const liveMap1 = {
      csone: {
        slug: 'csone',
        isLive: true,
        category: 'Counter-Strike 2',
        categorySlug: 'counter-strike-2',
        livestreamId: 'stream-100',
        viewerCount: 2_000,
      },
      cstwo: {
        slug: 'cstwo',
        isLive: true,
        category: 'Counter-Strike 2',
        categorySlug: 'counter-strike-2',
        livestreamId: 'stream-200',
        viewerCount: 900,
      },
    };

    const t0 = Date.parse('2026-11-29T15:00:00.000Z');
    const firstPoll = await engine.runPollCycle(liveMap1, t0);
    expect(firstPoll.appState.keeperRuntime.activeChannelSlug).toBe('csone');

    // Broadcast restart (new livestreamId on csone) triggers reloadWorker immediately
    const reloadsBefore = mock.reloadCount;
    await engine.runPollCycle(
      {
        ...liveMap1,
        csone: { ...liveMap1.csone, livestreamId: 'stream-101' },
      },
      t0 + 60_000,
    );
    expect(mock.reloadCount).toBe(reloadsBefore + 1);

    // If csone stalls through soft recovery AND 1 reload, hop automatically to cstwo
    await engine.handleHeartbeat(
      {
        channelSlug: 'csone',
        videoExists: true,
        paused: false,
        currentTime: 50,
        readyState: 4,
        isLive: true,
        isAuthOrChallengePage: false,
        at: new Date(t0 + 70_000).toISOString(),
      },
      t0 + 70_000,
    );
    // Still at 50s after threshold (45s): sends soft recover
    await engine.handleHeartbeat(
      {
        channelSlug: 'csone',
        videoExists: true,
        paused: false,
        currentTime: 50,
        readyState: 4,
        isLive: true,
        isAuthOrChallengePage: false,
        at: new Date(t0 + 120_000).toISOString(),
      },
      t0 + 120_000,
    );
    // Still at 50s >=15s after soft recover: reloads (consecutiveReloads -> 1)
    await engine.handleHeartbeat(
      {
        channelSlug: 'csone',
        videoExists: true,
        paused: false,
        currentTime: 50,
        readyState: 4,
        isLive: true,
        isAuthOrChallengePage: false,
        at: new Date(t0 + 140_000).toISOString(),
      },
      t0 + 140_000,
    );
    // Still stalled with consecutiveReloads >= 1 -> hops to cstwo!
    const hoppedSnap = await engine.handleHeartbeat(
      {
        channelSlug: 'csone',
        videoExists: true,
        paused: false,
        currentTime: 50,
        readyState: 4,
        isLive: true,
        isAuthOrChallengePage: false,
        at: new Date(t0 + 175_000).toISOString(),
      },
      t0 + 175_000,
    );

    expect(hoppedSnap.appState.keeperRuntime.activeChannelSlug).toBe('cstwo');
    expect(mock.navigatedUrls[mock.navigatedUrls.length - 1]).toBe('https://kick.com/cstwo');
  });

  it('syncs account & inventory without duplicates, respects immediate vs cutoff case auto-claiming, claims multiple cases per cycle, and claims drops', async () => {
    const dir = await makeTempDir();
    const store = createFileStore(dir);
    const mock = createMockActions();
    const nowNoon = new Date(2026, 10, 29, 12, 0, 0).getTime();
    const claimedCalls: string[] = [];
    const unboxedCalls: string[][] = [];
    const claimedDrops: Array<{ campaignId: string; rewardId: string }> = [];

    mock.actions.syncAccountAndInventory = vi.fn(async (cycleKey: string) => ({
      authenticated: true,
      username: 'nanuk_tv',
      profileProgress: {
        username: 'nanuk_tv',
        level: 40,
        progressXp: 200,
        xpToNextLevel: 800,
        totalXp: 30200,
        percentToNextLevel: 20,
        source: 'api' as const,
        updatedAt: new Date(nowNoon).toISOString(),
      },
      streakPatch: {
        currentStreakDays: 7,
        freezeCount: 2,
        watchCaseName: 'Sunset Reward Case',
        watchCaseProgressMinutes: 180,
        watchCaseTargetMinutes: 180,
        watchCaseCycleKey: cycleKey,
        updatedAt: new Date(nowNoon).toISOString(),
      },
      challenges: [
        {
          id: 'ch-daily',
          name: 'Daily Reward',
          description: null,
          recurrence: 'daily',
          contributesToStreak: true,
          status: 'claimable' as const,
          progressMinutes: null,
          targetMinutes: null,
          resetsAtIso: null,
          eventEndsAtIso: null,
        },
        {
          id: 'ch-sunset',
          name: 'Sunset Reward Case',
          description: null,
          recurrence: 'event',
          contributesToStreak: false,
          status: 'claimable' as const,
          progressMinutes: 180,
          targetMinutes: 180,
          resetsAtIso: null,
          eventEndsAtIso: null,
        },
      ],
      boxedRewardIds: ['bx-1'],
      inventoryRewards: [
        {
          id: 'kick-collectible:old-1',
          dedupeKey: 'kick:collectible:old-1',
          openedAt: '2026-11-10T10:00:00.000Z',
          caseType: 'other' as const,
          caseName: 'Kick Inventory (Collectible)',
          itemName: 'Vintage Sticker',
          itemCategory: 'collectible' as const,
          rarity: 'epic' as const,
          isDuplicate: false,
          bonusWatchMinutes: 0,
          source: 'auto_api' as const,
          notes: 'Synced from Kick Inventory',
        },
      ],
      dropsCampaigns: [
        {
          id: 'camp-rust',
          name: 'Rust Drops',
          organizationName: 'Facepunch',
          categoryName: 'Rust',
          categorySlug: 'rust',
          eligibleChannelSlugs: ['rustguy'],
          startsAt: '2026-11-01T00:00:00.000Z',
          endsAt: '2026-12-30T00:00:00.000Z',
          status: 'active' as const,
          progressMinutes: 60,
          maxRequiredMinutes: 60,
          remainingMinutes: 0,
          allClaimed: false,
          hasReadyReward: true,
          rewards: [
            {
              id: 'drop-r1',
              name: 'Rust Door',
              requiredMinutes: 60,
              progressMinutes: 60,
              claimed: false,
              readyToClaim: true,
            },
          ],
          updatedAt: new Date(nowNoon).toISOString(),
        },
      ],
      followedChannels: [
        { slug: 'rustguy', isLive: true, isFollowed: true, viewerCount: 500 },
      ],
      summary: {
        syncedAt: new Date(nowNoon).toISOString(),
        authenticated: true,
        username: 'nanuk_tv',
        levelSynced: true,
        streakSynced: true,
        challengesCount: 2,
        claimableChallengesCount: 2,
        boxedRewardsCount: 1,
        collectiblesOwnedCount: 1,
        rewardsInventoryCount: 0,
        claimedDropsCount: 0,
        followedChannelsCount: 1,
      },
    }));

    mock.actions.claimChallenge = vi.fn(async (ch, cycleKey) => {
      claimedCalls.push(ch.id);
      return {
        ok: true,
        status: 200,
        reward: {
          id: `kick-challenge:${ch.id}:${cycleKey}`,
          dedupeKey: `kick:challenge:${ch.id}:${cycleKey}`,
          openedAt: new Date(nowNoon).toISOString(),
          caseType: (ch.contributesToStreak ? 'daily' : 'watch_event') as 'daily' | 'watch_event',
          caseName: ch.name,
          itemName: ch.id === 'ch-daily' ? 'Daily Emote' : 'Sunset Badge',
          itemCategory: (ch.id === 'ch-daily' ? 'emote' : 'badge') as 'emote' | 'badge',
          rarity: (ch.id === 'ch-daily' ? 'rare' : 'legendary') as 'rare' | 'legendary',
          isDuplicate: false,
          bonusWatchMinutes: 0,
          source: 'auto_api' as const,
        },
      };
    });

    mock.actions.unboxRewards = vi.fn(async (ids) => {
      unboxedCalls.push([...ids]);
      return { ok: true, status: 200 };
    });

    mock.actions.claimDropReward = vi.fn(async (campaignId, rewardId) => {
      claimedDrops.push({ campaignId, rewardId });
      return { ok: true, status: 200 };
    });

    const engine = createDesktopKeeperEngine({ store, actions: mock.actions });

    // With cutoff set to 23:00 and autoClaimEnabled true, noon sync imports inventory WITHOUT claiming cases yet
    await engine.dispatchAction({
      type: 'KEEPER_UPDATE_CONFIG',
      patch: { autoClaimEnabled: true, autoClaimCutoffHourLocal: 23, autoClaimDropsEnabled: true },
    });

    const sync1 = await engine.dispatchAction({ type: 'SYNC_ACCOUNT_NOW' }, nowNoon);
    expect(sync1.ok).toBe(true);
    expect(sync1.snapshot.appState.profileProgress?.username).toBe('nanuk_tv');
    expect(sync1.snapshot.appState.streakState.currentStreakDays).toBe(7);
    expect(sync1.snapshot.appState.rewardUnpacks.some((r) => r.itemName === 'Vintage Sticker')).toBe(true);
    expect(sync1.snapshot.status.accountSync?.newlyImportedRewardsCount).toBe(1);
    expect(claimedCalls).toEqual([]);
    // Drop was ready and autoClaimDropsEnabled is true -> claimed immediately!
    expect(claimedDrops).toEqual([{ campaignId: 'camp-rust', rewardId: 'drop-r1' }]);

    // Repeat sync does NOT duplicate Vintage Sticker or Rust Door
    const sync2 = await engine.dispatchAction({ type: 'SYNC_ACCOUNT_NOW' }, nowNoon + 60_000);
    expect(sync2.snapshot.status.accountSync?.newlyImportedRewardsCount).toBe(0);
    expect(
      sync2.snapshot.appState.rewardUnpacks.filter((r) => r.itemName === 'Vintage Sticker'),
    ).toHaveLength(1);

    // Clear cutoff hour -> open immediately when available -> claims BOTH daily & sunset cases and unboxes bx-1
    await engine.dispatchAction({
      type: 'KEEPER_UPDATE_CONFIG',
      patch: { autoClaimCutoffHourLocal: null },
    });
    const immediateSnap = await engine.syncAccountAndInventory(nowNoon + 120_000);
    expect(claimedCalls).toEqual(['ch-daily', 'ch-sunset']);
    expect(unboxedCalls).toEqual([['bx-1']]);
    expect(immediateSnap.appState.rewardUnpacks.some((r) => r.itemName === 'Daily Emote')).toBe(true);
    expect(immediateSnap.appState.rewardUnpacks.some((r) => r.itemName === 'Sunset Badge')).toBe(true);
    expect(immediateSnap.status.kickChallenges.every((c) => c.status === 'claimed')).toBe(true);
  });

  it('CLEAR_AUTH_BLOCKED clears auth_blocked state, resets reloads, and reloads worker', async () => {
    const dir = await makeTempDir();
    const store = createFileStore(dir);
    const mock = createMockActions();
    const engine = createDesktopKeeperEngine({ store, actions: mock.actions });

    await engine.dispatchAction({ type: 'KEEPER_START' });
    await store.updateAppState((prev) => ({
      ...prev,
      keeperRuntime: {
        ...prev.keeperRuntime,
        playbackState: 'auth_blocked',
        consecutiveReloads: 3,
      },
    }));

    const clearRes = await engine.dispatchAction({ type: 'CLEAR_AUTH_BLOCKED' });
    expect(clearRes.ok).toBe(true);
    expect(clearRes.snapshot.appState.keeperRuntime.playbackState).toBe('idle');
    expect(clearRes.snapshot.appState.keeperRuntime.consecutiveReloads).toBe(0);
    expect(mock.reloadCount).toBeGreaterThanOrEqual(1);
  });

  it('OPEN_IN_APP_LOGIN opens login window, auto-closes and clears auth_blocked once session cookie lands', async () => {
    const dir = await makeTempDir();
    const store = createFileStore(dir);
    const mock = createMockActions();
    const engine = createDesktopKeeperEngine({ store, actions: mock.actions });

    await store.updateAppState((prev) => ({
      ...prev,
      keeperRuntime: {
        ...prev.keeperRuntime,
        playbackState: 'auth_blocked',
        consecutiveReloads: 2,
      },
    }));

    const opened = await engine.dispatchAction({ type: 'OPEN_IN_APP_LOGIN' });
    expect(opened.ok).toBe(true);
    expect(opened.snapshot.status.inAppLoginPending).toBe(true);
    expect(opened.snapshot.status.isKickWindowVisible).toBe(true);
    expect(mock.visibilityHistory).toContain(true);

    const updated = await engine.updateSavedCookieSummary({
      hasSavedSessionCookie: true,
      savedCookieCount: 2,
      savedCookieNames: ['session_token', 'XSRF-TOKEN'],
    });
    expect(updated.status.inAppLoginPending).toBe(false);
    expect(updated.status.isKickWindowVisible).toBe(false);
    expect(updated.status.browserAuth.phase).toBe('connected');
    expect(updated.appState.keeperRuntime.playbackState).toBe('idle');
    expect(mock.visibilityHistory[mock.visibilityHistory.length - 1]).toBe(false);
  });

  it('WATCH_CHANNEL resolves the stream for the in-app player, refreshes it and clears it', async () => {
    const dir = await makeTempDir();
    const store = createFileStore(dir);
    const mock = createMockActions();
    let viewers = 1200;
    mock.actions.lookupChannel = vi.fn(async (slug: string): Promise<ChannelLiveInfo | null> => {
      if (slug !== 'razzgo') return null;
      viewers += 10;
      return {
        slug: 'razzgo',
        displayName: 'RazzGo',
        isLive: true,
        category: 'Slots & Casino',
        streamTitle: 'Late night',
        viewerCount: viewers,
        playbackUrl: 'https://video.live-video.net/v1/playlist/razzgo.m3u8',
      };
    });
    const engine = createDesktopKeeperEngine({ store, actions: mock.actions });

    const idle = await engine.dispatchAction({ type: 'WATCH_CHANNEL', slug: null });
    expect(idle.ok).toBe(true);
    expect(idle.snapshot.status.watch.slug).toBeNull();

    const bad = await engine.dispatchAction({
      type: 'WATCH_CHANNEL',
      slug: 'not a channel!',
    });
    expect(bad.ok).toBe(false);

    const missing = await engine.dispatchAction({
      type: 'WATCH_CHANNEL',
      slug: 'nobody',
    });
    expect(missing.ok).toBe(false);
    expect(missing.snapshot.status.watch.slug).toBe('nobody');
    expect(missing.snapshot.status.watch.playbackUrl).toBeNull();

    const watching = await engine.dispatchAction({
      type: 'WATCH_CHANNEL',
      slug: '@RazzGo',
    });
    expect(watching.ok).toBe(true);
    expect(watching.snapshot.status.watch).toMatchObject({
      slug: 'razzgo',
      displayName: 'RazzGo',
      isLive: true,
      playbackUrl: 'https://video.live-video.net/v1/playlist/razzgo.m3u8',
    });
    expect(watching.snapshot.status.watch.viewerCount).toBe(1210);
    expect(watching.snapshot.status.liveChannels.razzgo?.playbackUrl).toContain('.m3u8');

    // Refresh re-resolves the same channel, which is how a restarted stream
    // gets a fresh playlist without the user retyping anything.
    const refreshed = await engine.dispatchAction({ type: 'WATCH_REFRESH' });
    expect(refreshed.ok).toBe(true);
    expect(refreshed.snapshot.status.watch.viewerCount).toBe(1220);

    const stopped = await engine.dispatchAction({ type: 'WATCH_CHANNEL', slug: null });
    expect(stopped.ok).toBe(true);
    expect(stopped.snapshot.status.watch).toMatchObject({
      slug: null,
      playbackUrl: null,
      isLive: false,
    });
  });

  it('LOOKUP_KICK_CHANNEL fetches live channel info into status and rejects missing/invalid channels', async () => {
    const dir = await makeTempDir();
    const store = createFileStore(dir);
    const mock = createMockActions();
    mock.actions.lookupChannel = vi.fn(async (slug: string): Promise<ChannelLiveInfo | null> => {
      if (slug === 'xqc') {
        return {
          slug: 'xqc',
          displayName: 'xQc',
          isLive: true,
          category: 'Just Chatting',
          streamTitle: 'Checking Kick Lookup',
          viewerCount: 24500,
        };
      }
      return null;
    });
    const engine = createDesktopKeeperEngine({ store, actions: mock.actions });

    const badSlug = await engine.dispatchAction({
      type: 'LOOKUP_KICK_CHANNEL',
      slug: 'invalid slug!',
    });
    expect(badSlug.ok).toBe(false);

    const missing = await engine.dispatchAction({
      type: 'LOOKUP_KICK_CHANNEL',
      slug: 'nonexistent',
    });
    expect(missing.ok).toBe(false);

    const found = await engine.dispatchAction({
      type: 'LOOKUP_KICK_CHANNEL',
      slug: '@xQc',
    });
    expect(found.ok).toBe(true);
    expect(found.snapshot.status.lastChannelLookup).toMatchObject({
      slug: 'xqc',
      displayName: 'xQc',
      isLive: true,
      category: 'Just Chatting',
    });
    expect(found.snapshot.status.liveChannels.xqc?.viewerCount).toBe(24500);
  });

  it('persists full collectiblesCatalog, saves minimal auto-opened cases, enriches imageUrl, and downloads library cache', async () => {
    const dir = await makeTempDir();
    const store = createFileStore(dir);
    const mock = createMockActions();
    const nowNoon = Date.parse('2026-11-29T12:00:00.000Z');

    mock.actions.syncAccountAndInventory = vi.fn(async () => ({
      authenticated: true,
      username: 'nanuk_tv',
      collectiblesCatalog: [
        {
          id: 'c-epic',
          name: 'Golden Clap',
          itemCategory: 'emote' as const,
          rarity: 'epic' as const,
          unlocked: true,
          unlockedAt: '2026-11-29T11:00:00.000Z',
          imageUrl: 'https://files.kick.com/collectibles/c-epic.png',
        },
        {
          id: 'c-mythic',
          name: 'KICK Crown',
          itemCategory: 'badge' as const,
          rarity: 'mythic' as const,
          unlocked: false,
          unlockedAt: null,
          imageUrl: 'https://files.kick.com/collectibles/c-mythic.png',
        },
      ],
      challenges: [
        {
          id: 'ch-daily',
          name: 'Daily Reward',
          description: null,
          recurrence: 'daily',
          contributesToStreak: true,
          status: 'claimable' as const,
          progressMinutes: null,
          targetMinutes: null,
          resetsAtIso: null,
          eventEndsAtIso: null,
        },
      ],
      boxedRewardIds: [],
      inventoryRewards: [
        {
          id: 'kick-collectible:c-epic',
          dedupeKey: 'kick:collectible:c-epic',
          openedAt: '2026-11-29T11:00:00.000Z',
          caseType: 'other' as const,
          caseName: 'Kick Inventory (Collectible)',
          itemName: 'Golden Clap',
          itemCategory: 'emote' as const,
          rarity: 'epic' as const,
          isDuplicate: false,
          bonusWatchMinutes: 0,
          source: 'auto_api' as const,
          collectibleId: 'c-epic',
          imageUrl: 'https://files.kick.com/collectibles/c-epic.png',
        },
      ],
      dropsCampaigns: [],
      followedChannels: [],
      summary: {
        syncedAt: new Date(nowNoon).toISOString(),
        authenticated: true,
        username: 'nanuk_tv',
        levelSynced: false,
        streakSynced: false,
        challengesCount: 1,
        claimableChallengesCount: 1,
        boxedRewardsCount: 0,
        collectiblesOwnedCount: 1,
        collectiblesTotalCount: 2,
        rewardsInventoryCount: 0,
        claimedDropsCount: 0,
        followedChannelsCount: 0,
      },
    }));

    // Auto-claim succeeds with minimal payload (no reward object returned) -> still saved cleanly!
    mock.actions.claimChallenge = vi.fn(async () => ({
      ok: true,
      status: 200,
    }));

    mock.actions.syncCollectiblesCache = vi.fn(async (catalog) => ({
      cachedMap: {
        [catalog[0].id]: 'kick-asset://collectibles/c-epic-1234.png',
        [catalog[1].id]: 'kick-asset://collectibles/c-mythic-5678.png',
      },
      totalWithImages: 2,
      cachedCount: 2,
    }));

    const engine = createDesktopKeeperEngine({ store, actions: mock.actions });
    await engine.dispatchAction({
      type: 'KEEPER_UPDATE_CONFIG',
      patch: { autoClaimEnabled: true, autoClaimCutoffHourLocal: null },
    });

    const synced = await engine.dispatchAction({ type: 'SYNC_ACCOUNT_NOW' }, nowNoon);
    expect(synced.ok).toBe(true);
    expect(synced.snapshot.appState.collectiblesCatalog).toHaveLength(2);
    expect(synced.snapshot.appState.rewardUnpacks.some((r) => r.caseName === 'Daily Reward')).toBe(true);

    const downloaded = await engine.dispatchAction(
      { type: 'DOWNLOAD_COLLECTIBLES_LIBRARY' },
      nowNoon + 1_000,
    );
    expect(downloaded.ok).toBe(true);
    expect(downloaded.snapshot.status.collectiblesAssetMap['c-mythic']).toBe(
      'kick-asset://collectibles/c-mythic-5678.png',
    );
    expect(downloaded.snapshot.status.collectiblesCacheStats).toEqual({
      totalWithImages: 2,
      cachedCount: 2,
      syncing: false,
    });
  });

  it('ingests collectibles via handleApiTap (/dom/collectibles fallback, /api/v1/gamification/collectibles replacement, and backlog deduplication)', async () => {
    const dir = await makeTempDir();
    const store = createFileStore(dir);
    const mock = createMockActions();
    mock.actions.openCollectiblesPage = vi.fn(async () => ({}));
    const engine = createDesktopKeeperEngine({ store, actions: mock.actions });

    const domTapSnap = await engine.handleApiTap(
      '/dom/collectibles',
      {
        data: [
          {
            id: 'dom-emote-alien',
            name: 'ALIEN',
            rarity: 'epic',
            type: 'emote',
            unlocked: true,
            image_url: 'https://ext.cdn.kick.com/emotes/alien.png',
          },
        ],
      },
      '2026-11-29T18:00:00.000Z',
    );
    expect(domTapSnap.appState.collectiblesCatalog).toHaveLength(1);
    expect(
      domTapSnap.appState.rewardUnpacks.some((r) => r.collectibleId === 'dom-emote-alien'),
    ).toBe(true);

    const tapSnap = await engine.handleApiTap(
      '/api/v1/gamification/collectibles',
      {
        data: {
          legendary: [
            {
              id: 'col-goldenk',
              code: 'GOLDENK',
              type: 'badge',
              owned: true,
              unlocked_at: '2026-09-10T10:00:00Z',
              image_url: 'https://ext.cdn.kick.com/badges/goldenk.png',
            },
          ],
          mythic: [
            {
              id: 'col-crown',
              code: 'KICKCROWN',
              type: 'badge',
              owned: false,
              image_url: 'https://ext.cdn.kick.com/badges/crown.png',
            },
          ],
        },
      },
      '2026-11-29T18:05:00.000Z',
    );

    // Real API catalog strips prior dom-* fallback items cleanly
    expect(tapSnap.appState.collectiblesCatalog).toHaveLength(2);
    expect(
      tapSnap.appState.collectiblesCatalog?.some((c) => c.id.startsWith('dom-')),
    ).toBe(false);
    expect(
      tapSnap.appState.rewardUnpacks.some(
        (r) =>
          r.dedupeKey === 'kick:collectible:col-goldenk' &&
          r.itemName === 'GOLDENK' &&
          r.rarity === 'legendary',
      ),
    ).toBe(true);
    expect(
      tapSnap.appState.rewardUnpacks.some((r) => r.collectibleId === 'col-crown'),
    ).toBe(false);

    const openPageRes = await engine.dispatchAction({ type: 'OPEN_COLLECTIBLES_PAGE' });
    expect(openPageRes.ok).toBe(true);
    expect(mock.actions.openCollectiblesPage).toHaveBeenCalledTimes(1);
    expect(openPageRes.snapshot.status.isKickWindowVisible).toBe(true);
  });

  it('promotes upcoming drops to active on poll, falls back when #1 drop has no live channel, switches when #1 goes live, and detects newly published drops', async () => {
    const dir = await makeTempDir();
    const store = createFileStore(dir);
    const mock = createMockActions();

    const t0 = Date.parse('2026-11-29T15:00:00.000Z');
    const tActivated = Date.parse('2026-11-29T15:35:00.000Z');

    const engine = createDesktopKeeperEngine({ store, actions: mock.actions });
    await engine.dispatchAction({
      type: 'KEEPER_UPDATE_CONFIG',
      patch: { autoDropsEnabled: true, hopOnCategoryMismatch: true },
    });
    await engine.dispatchAction({ type: 'KEEPER_START' });

    // Baseline scan: 1 active long drop (Valorant) + 1 upcoming flash drop (Arkheron starting at 15:30)
    const baselineSnap = await engine.updateDropsCampaigns(
      [
        {
          id: 'drop-long',
          name: 'Long Valo Drop',
          organizationName: 'Riot',
          categoryName: 'Valorant',
          categorySlug: 'valorant',
          eligibleChannelSlugs: [],
          startsAt: '2026-11-28T00:00:00.000Z',
          endsAt: '2026-12-10T00:00:00.000Z',
          status: 'active',
          progressMinutes: 0,
          maxRequiredMinutes: 240,
          remainingMinutes: 240,
          allClaimed: false,
          hasReadyReward: false,
          rewards: [
            {
              id: 'v1',
              name: 'Valo Badge',
              requiredMinutes: 240,
              progressMinutes: 0,
              claimed: false,
              readyToClaim: false,
              itemCategory: 'badge',
            },
          ],
          updatedAt: new Date(t0).toISOString(),
        },
        {
          id: 'drop-flash',
          name: 'Flash Arkheron',
          organizationName: 'Ark',
          categoryName: 'Arkheron',
          categorySlug: 'arkheron',
          eligibleChannelSlugs: [],
          startsAt: '2026-11-29T15:30:00.000Z',
          endsAt: '2026-11-29T18:30:00.000Z',
          status: 'upcoming',
          progressMinutes: 0,
          maxRequiredMinutes: 90,
          remainingMinutes: 90,
          allClaimed: false,
          hasReadyReward: false,
          rewards: [
            {
              id: 'a1',
              name: 'Ark Emote',
              requiredMinutes: 90,
              progressMinutes: 0,
              claimed: false,
              readyToClaim: false,
              itemCategory: 'emote',
            },
          ],
          updatedAt: new Date(t0).toISOString(),
        },
      ],
      t0,
    );
    expect(baselineSnap.status.activeDropCampaignId).toBe('drop-long');

    // At tActivated (15:35), drop-flash becomes active! First poll has ONLY valo live -> farms drop-long
    const poll1 = await engine.runPollCycle(
      {
        valopro: {
          slug: 'valopro',
          isLive: true,
          category: 'Valorant',
          categorySlug: 'valorant',
          viewerCount: 800,
        },
      },
      tActivated,
    );
    expect(poll1.status.activeDropCampaignId).toBe('drop-long');
    expect(poll1.appState.keeperRuntime.activeChannelSlug).toBe('valopro');
    expect(
      poll1.appState.keeperRuntime.healthLog.some(
        (e) => e.event === 'drop_detected' && e.detail.includes('Flash Arkheron'),
      ),
    ).toBe(true);

    // Next poll: Arkheron streamer goes live -> immediately switches to drop-flash!
    const poll2 = await engine.runPollCycle(
      {
        valopro: {
          slug: 'valopro',
          isLive: true,
          category: 'Valorant',
          categorySlug: 'valorant',
          viewerCount: 800,
        },
        arkpro: {
          slug: 'arkpro',
          isLive: true,
          category: 'Arkheron',
          categorySlug: 'arkheron',
          viewerCount: 150,
        },
      },
      tActivated + 60_000,
    );
    expect(poll2.status.activeDropCampaignId).toBe('drop-flash');
    expect(poll2.appState.keeperRuntime.activeChannelSlug).toBe('arkpro');

    // Newly published drop after baseline logs drop_detected and notifies once
    const newDropSnap = await engine.updateDropsCampaigns(
      [
        ...poll2.status.dropsCampaigns,
        {
          id: 'drop-brand-new',
          name: 'Surprise CS2 Drop',
          organizationName: 'ESL',
          categoryName: 'Counter-Strike 2',
          categorySlug: 'counter-strike-2',
          eligibleChannelSlugs: ['esl_cs2'],
          startsAt: new Date(tActivated).toISOString(),
          endsAt: new Date(tActivated + 3 * 3_600_000).toISOString(),
          status: 'active',
          progressMinutes: 0,
          maxRequiredMinutes: 60,
          remainingMinutes: 60,
          allClaimed: false,
          hasReadyReward: false,
          rewards: [],
          updatedAt: new Date(tActivated + 120_000).toISOString(),
        },
      ],
      tActivated + 120_000,
    );
    expect(
      newDropSnap.appState.keeperRuntime.healthLog.some(
        (e) => e.event === 'drop_detected' && e.detail.includes('Surprise CS2 Drop'),
      ),
    ).toBe(true);
    expect(mock.notifications.some((n) => n.key === 'drop-new:drop-brand-new')).toBe(true);
  });
});

describe('desktopKeeperEngine worker recycle', () => {
  const HOUR_MS = 3_600_000;

  async function setupHealthyKeeper(workerRecycleHours: number) {
    const dir = await makeTempDir();
    const store = createFileStore(dir);
    await store.updateAppState((prev) => ({
      ...prev,
      keeperConfig: { ...prev.keeperConfig, enabled: true },
      keeperRuntime: {
        ...prev.keeperRuntime,
        activeChannelSlug: 'xqc',
        playbackState: 'playing',
      },
    }));
    const config = await store.loadDesktopConfig();
    await store.saveDesktopConfig({ ...config, workerRecycleHours });

    const mock = createMockActions();
    const engine = createDesktopKeeperEngine({ store, actions: mock.actions });
    return { engine, mock };
  }

  /** Healthy beat, then a watchdog tick 1s later: always the non-stall path. */
  async function beatThenTick(
    engine: DesktopKeeperEngine,
    atMs: number,
    currentTime: number,
    channelSlug = 'xqc',
  ): Promise<void> {
    await engine.handleHeartbeat(makeHeartbeat({ channelSlug, currentTime }, atMs), atMs);
    await engine.checkWatchdog(atMs + 1_000);
  }

  it('reloads a healthy worker once it has stayed loaded for workerRecycleHours', async () => {
    const { engine, mock } = await setupHealthyKeeper(6);
    const t0 = Date.parse('2026-12-08T10:00:00.000Z');

    await beatThenTick(engine, t0, 100);
    expect(mock.reloadCount).toBe(0);

    // Just under the window: still untouched.
    await beatThenTick(engine, t0 + 6 * HOUR_MS - 60_000, 200);
    expect(mock.reloadCount).toBe(0);

    // Past the window: recycled exactly once.
    await beatThenTick(engine, t0 + 6 * HOUR_MS, 300);
    expect(mock.reloadCount).toBe(1);
  });

  it('restarts the window after a recycle instead of reloading every tick', async () => {
    const { engine, mock } = await setupHealthyKeeper(6);
    const t0 = Date.parse('2026-12-08T10:00:00.000Z');

    await beatThenTick(engine, t0, 100);
    await beatThenTick(engine, t0 + 6 * HOUR_MS, 200);
    expect(mock.reloadCount).toBe(1);

    // The reload clears the clock; this tick is what restarts it, at t0+7h+1s.
    await beatThenTick(engine, t0 + 7 * HOUR_MS, 300);
    expect(mock.reloadCount).toBe(1);

    // Not quite a full window since that restart.
    await beatThenTick(engine, t0 + 12 * HOUR_MS, 400);
    expect(mock.reloadCount).toBe(1);

    // A full window since the restart: recycled a second time.
    await beatThenTick(engine, t0 + 13 * HOUR_MS + 1_000, 500);
    expect(mock.reloadCount).toBe(2);
  });

  it('never recycles when workerRecycleHours is 0', async () => {
    const { engine, mock } = await setupHealthyKeeper(0);
    const t0 = Date.parse('2026-12-08T10:00:00.000Z');

    await beatThenTick(engine, t0, 100);
    await beatThenTick(engine, t0 + 48 * HOUR_MS, 200);
    expect(mock.reloadCount).toBe(0);
  });

  it('skips the recycle while the Kick window is visible', async () => {
    const { engine, mock } = await setupHealthyKeeper(6);
    const t0 = Date.parse('2026-12-08T10:00:00.000Z');

    await beatThenTick(engine, t0, 100);
    await engine.setKickWindowVisible(true, t0 + 1_000);
    const reloadsAfterShow = mock.reloadCount;

    await beatThenTick(engine, t0 + 6 * HOUR_MS, 200);
    expect(mock.reloadCount).toBe(reloadsAfterShow);

    // Hidden again, the next tick past the window recycles.
    await engine.setKickWindowVisible(false, t0 + 6 * HOUR_MS + 2_000);
    await beatThenTick(engine, t0 + 6 * HOUR_MS + 3_000, 300);
    expect(mock.reloadCount).toBe(reloadsAfterShow + 1);
  });

  it('treats a poll-cycle channel switch as a fresh load so it does not recycle early', async () => {
    const dir = await makeTempDir();
    const store = createFileStore(dir);
    const config = await store.loadDesktopConfig();
    await store.saveDesktopConfig({ ...config, workerRecycleHours: 6 });

    const mock = createMockActions();
    const engine = createDesktopKeeperEngine({ store, actions: mock.actions });
    const t0 = Date.parse('2026-12-08T10:00:00.000Z');

    await engine.dispatchAction(
      {
        type: 'KEEPER_UPDATE_CONFIG',
        patch: {
          priorityChannels: ['xqc'],
          fallbackMode: 'backup_list',
          fallbackChannels: ['trainwreckstv'],
        },
      },
      t0,
    );
    await engine.dispatchAction({ type: 'KEEPER_START' }, t0 + 1_000);

    // Five hours of healthy playback on the priority channel.
    await beatThenTick(engine, t0 + 5 * HOUR_MS, 100);
    expect(mock.reloadCount).toBe(0);

    // xqc drops offline, so the poll cycle navigates to the fallback.
    const switchAt = t0 + 5 * HOUR_MS + 10_000;
    const navigationsBefore = mock.navigatedUrls.length;
    await engine.runPollCycle(
      {
        xqc: { slug: 'xqc', isLive: false },
        trainwreckstv: { slug: 'trainwreckstv', isLive: true, viewerCount: 9000 },
      },
      switchAt,
    );
    expect(mock.navigatedUrls.length).toBeGreaterThan(navigationsBefore);
    const reloadsAfterSwitch = mock.reloadCount;

    // The navigate cleared the clock; this tick restarts it on the new channel.
    await beatThenTick(engine, switchAt + 10_000, 200, 'trainwreckstv');
    expect(mock.reloadCount).toBe(reloadsAfterSwitch);

    // Four hours on is nine hours since startup, but only four since loading.
    await beatThenTick(engine, switchAt + 4 * HOUR_MS, 300, 'trainwreckstv');
    expect(mock.reloadCount).toBe(reloadsAfterSwitch);

    // A full window after the switch it does recycle.
    await beatThenTick(engine, switchAt + 6 * HOUR_MS + 10_000, 400, 'trainwreckstv');
    expect(mock.reloadCount).toBe(reloadsAfterSwitch + 1);
  });
});
