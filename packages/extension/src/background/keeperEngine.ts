import {
  appendDebugCapture,
  appendHealthLog,
  appendXpSample,
  buildRewardDedupeKey,
  computeStreakTimers,
  createDefaultAutoChatState,
  isAutoClaimCutoffReached,
  normalizeAutoChatConfig,
  importStateFromJson,
  parseDomProfileSnapshot,
  parseDomRewardsModalSnapshot,
  parseKickApiPayload,
  recordAutoChatSend,
  recordWatchHeartbeat,
  resolveTargetChannel,
  sanitizeDebugPayload,
  upsertRewardUnpack,
  type AppState,
  type ChannelLiveInfo,
  type HealthLogEntry,
  type KeeperMode,
  type ProfileProgress,
  type RewardUnpackRecord,
  type StreakState,
  type XpSample,
} from '@kick-tracker/core';
import type {
  ExtensionRuntimeMessage,
  ExtensionRuntimeResponse,
  TabCommandMessage,
} from '../shared/messages.js';
import type { StorageAreaLike } from '../shared/storageClient.js';
import { dispatchCycleNotifications } from './notifier.js';

export { dispatchCycleNotifications };

export const WATCHDOG_STORAGE_KEY = 'kickTrackerWatchdogV1';

const HEALTHY_RESET_DURATION_MS = 30_000;
const SOFT_RECOVER_WAIT_MS = 15_000;
const RELOAD_BACKOFF_SCHEDULE_MS = [30_000, 60_000, 120_000, 300_000] as const;
const MAX_CONSECUTIVE_RELOADS = 5;
const RECOVERY_PAUSE_DURATION_MS = 300_000;
const DUPLICATE_BOOST_WINDOW_MS = 120_000;
const MIN_POLL_INTERVAL_SECONDS = 15;
const MIN_STALL_THRESHOLD_SECONDS = 15;

export interface KeeperActions {
  createKeeperSurface(
    mode: KeeperMode,
    url: string,
    muted: boolean,
  ): Promise<{ tabId: number; windowId: number | null }>;
  updateTabUrl(tabId: number, url: string): Promise<void>;
  setTabMuted(tabId: number, muted: boolean): Promise<void>;
  reloadTab(tabId: number): Promise<void>;
  removeTab(tabId: number): Promise<void>;
  sendTabCommand(tabId: number, command: TabCommandMessage): Promise<void>;
  notify(key: string, title: string, message: string): Promise<void>;
  openDashboard?: () => Promise<void>;
}

interface TabPlaybackTracker {
  channelSlug: string | null;
  prevCurrentTime: number | null;
  lastHeartbeatAtMs: number | null;
}

interface KeeperWatchdogState {
  keeperTabId: number | null;
  channelSlug: string | null;
  lastProgressAtMs: number | null;
  stalledSinceMs: number | null;
  softRecoverSentAtMs: number | null;
  lastReloadAtMs: number | null;
  preReloadCurrentTime: number | null;
  awaitingFirstPostReloadTick: boolean;
  healthySinceMs: number | null;
  recoveryPausedUntilMs: number | null;
  pauseNotified: boolean;
}

interface PersistedWatchdogStore {
  tabs: Record<string, TabPlaybackTracker>;
  keeper: KeeperWatchdogState;
}

function createEmptyKeeperWatchdog(keeperTabId: number | null = null): KeeperWatchdogState {
  return {
    keeperTabId,
    channelSlug: null,
    lastProgressAtMs: null,
    stalledSinceMs: null,
    softRecoverSentAtMs: null,
    lastReloadAtMs: null,
    preReloadCurrentTime: null,
    awaitingFirstPostReloadTick: false,
    healthySinceMs: null,
    recoveryPausedUntilMs: null,
    pauseNotified: false,
  };
}

function createEmptyWatchdogStore(): PersistedWatchdogStore {
  return {
    tabs: {},
    keeper: createEmptyKeeperWatchdog(),
  };
}

let memoryWatchdogStore: PersistedWatchdogStore = createEmptyWatchdogStore();

function resolveWatchdogStorageArea(): StorageAreaLike | null {
  const chromeLocal = globalThis.chrome?.storage?.local as StorageAreaLike | undefined;
  return chromeLocal ?? null;
}

function normalizeWatchdogStore(raw: unknown): PersistedWatchdogStore {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return createEmptyWatchdogStore();
  }
  const obj = raw as Partial<PersistedWatchdogStore>;
  const tabs: Record<string, TabPlaybackTracker> = {};
  if (obj.tabs && typeof obj.tabs === 'object' && !Array.isArray(obj.tabs)) {
    for (const [key, val] of Object.entries(obj.tabs)) {
      if (val && typeof val === 'object' && !Array.isArray(val)) {
        const t = val as Partial<TabPlaybackTracker>;
        tabs[key] = {
          channelSlug: typeof t.channelSlug === 'string' ? t.channelSlug : null,
          prevCurrentTime:
            typeof t.prevCurrentTime === 'number' && Number.isFinite(t.prevCurrentTime)
              ? t.prevCurrentTime
              : null,
          lastHeartbeatAtMs:
            typeof t.lastHeartbeatAtMs === 'number' && Number.isFinite(t.lastHeartbeatAtMs)
              ? t.lastHeartbeatAtMs
              : null,
        };
      }
    }
  }

  const k =
    obj.keeper && typeof obj.keeper === 'object' && !Array.isArray(obj.keeper)
      ? (obj.keeper as Partial<KeeperWatchdogState>)
      : {};

  return {
    tabs,
    keeper: {
      keeperTabId:
        typeof k.keeperTabId === 'number' && Number.isFinite(k.keeperTabId) ? k.keeperTabId : null,
      channelSlug: typeof k.channelSlug === 'string' ? k.channelSlug : null,
      lastProgressAtMs:
        typeof k.lastProgressAtMs === 'number' && Number.isFinite(k.lastProgressAtMs)
          ? k.lastProgressAtMs
          : null,
      stalledSinceMs:
        typeof k.stalledSinceMs === 'number' && Number.isFinite(k.stalledSinceMs)
          ? k.stalledSinceMs
          : null,
      softRecoverSentAtMs:
        typeof k.softRecoverSentAtMs === 'number' && Number.isFinite(k.softRecoverSentAtMs)
          ? k.softRecoverSentAtMs
          : null,
      lastReloadAtMs:
        typeof k.lastReloadAtMs === 'number' && Number.isFinite(k.lastReloadAtMs)
          ? k.lastReloadAtMs
          : null,
      preReloadCurrentTime:
        typeof k.preReloadCurrentTime === 'number' && Number.isFinite(k.preReloadCurrentTime)
          ? k.preReloadCurrentTime
          : null,
      awaitingFirstPostReloadTick: k.awaitingFirstPostReloadTick === true,
      healthySinceMs:
        typeof k.healthySinceMs === 'number' && Number.isFinite(k.healthySinceMs)
          ? k.healthySinceMs
          : null,
      recoveryPausedUntilMs:
        typeof k.recoveryPausedUntilMs === 'number' && Number.isFinite(k.recoveryPausedUntilMs)
          ? k.recoveryPausedUntilMs
          : null,
      pauseNotified: k.pauseNotified === true,
    },
  };
}

async function loadWatchdogStore(): Promise<PersistedWatchdogStore> {
  const area = resolveWatchdogStorageArea();
  if (!area) {
    return structuredClone(memoryWatchdogStore);
  }
  const result = await area.get(WATCHDOG_STORAGE_KEY);
  return normalizeWatchdogStore(result?.[WATCHDOG_STORAGE_KEY]);
}

async function saveWatchdogStore(store: PersistedWatchdogStore): Promise<void> {
  const area = resolveWatchdogStorageArea();
  if (!area) {
    memoryWatchdogStore = structuredClone(store);
    return;
  }
  await area.set({ [WATCHDOG_STORAGE_KEY]: store });
}

/**
 * Reset in-memory (and mocked storage) watchdog tracking state for clean test isolation.
 */
export function resetKeeperWatchdogState(): void {
  memoryWatchdogStore = createEmptyWatchdogStore();
}

/**
 * Clear persisted and in-memory watchdog state across browser startup or reset.
 */
export async function clearPersistedWatchdogStore(): Promise<void> {
  memoryWatchdogStore = createEmptyWatchdogStore();
  const area = resolveWatchdogStorageArea();
  if (!area) {
    return;
  }
  await area.set({ [WATCHDOG_STORAGE_KEY]: createEmptyWatchdogStore() });
}

/**
 * Clear ephemeral browser tab/window references and active playback state across browser restarts.
 */
export function clearEphemeralRuntimeState(state: AppState): AppState {
  const rt = state.keeperRuntime;
  const nextPlaybackState = rt.playbackState === 'auth_blocked' ? 'auth_blocked' : 'idle';
  if (
    rt.keeperTabId === null &&
    rt.keeperWindowId === null &&
    rt.activeChannelSlug === null &&
    rt.activeSource === 'none' &&
    rt.consecutiveReloads === 0 &&
    rt.playbackState === nextPlaybackState
  ) {
    return state;
  }
  return {
    ...state,
    keeperRuntime: {
      ...rt,
      keeperTabId: null,
      keeperWindowId: null,
      activeChannelSlug: null,
      activeSource: 'none',
      playbackState: nextPlaybackState,
      consecutiveReloads: 0,
    },
  };
}

/**
 * Remove closed tab metadata from persisted watchdog state when a browser tab closes.
 */
export async function pruneClosedTabWatchdog(tabId: number): Promise<void> {
  const store = await loadWatchdogStore();
  delete store.tabs[String(tabId)];
  if (store.keeper.keeperTabId === tabId) {
    store.keeper = createEmptyKeeperWatchdog(null);
  }
  await saveWatchdogStore(store);
}

function normalizeSlug(slug: string | null | undefined): string | null {
  if (typeof slug !== 'string') return null;
  const trimmed = slug.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeSlugList(list: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of list) {
    const slug = normalizeSlug(raw);
    if (slug && !seen.has(slug)) {
      seen.add(slug);
      out.push(slug);
    }
  }
  return out;
}

function resolveTimestampIso(candidateIso: string | null | undefined, nowMs: number): string {
  if (typeof candidateIso === 'string' && candidateIso.trim().length > 0) {
    const parsed = Date.parse(candidateIso);
    if (Number.isFinite(parsed)) {
      return new Date(parsed).toISOString();
    }
  }
  return new Date(nowMs).toISOString();
}

function addHealthEntry(
  state: AppState,
  event: HealthLogEntry['event'],
  channelSlug: string | null,
  detail: string,
  nowMs: number,
): AppState {
  return appendHealthLog(state, {
    timestamp: new Date(nowMs).toISOString(),
    event,
    channelSlug,
    detail,
  });
}

function getBackoffDelayMs(consecutiveReloads: number): number {
  if (consecutiveReloads <= 0) return 0;
  const idx = Math.min(consecutiveReloads - 1, RELOAD_BACKOFF_SCHEDULE_MS.length - 1);
  return RELOAD_BACKOFF_SCHEDULE_MS[idx];
}

function isRecentDuplicateReward(
  rewards: readonly RewardUnpackRecord[],
  sampleIso: string,
): boolean {
  const sampleMs = Date.parse(sampleIso);
  if (!Number.isFinite(sampleMs)) return false;
  return rewards.some((r) => {
    if (!r.isDuplicate) return false;
    const openedMs = Date.parse(r.openedAt);
    if (!Number.isFinite(openedMs)) return false;
    const delta = sampleMs - openedMs;
    return delta >= 0 && delta <= DUPLICATE_BOOST_WINDOW_MS;
  });
}

function appendUniqueXpSample(state: AppState, sample: XpSample): AppState {
  const last = state.xpSamples[state.xpSamples.length - 1];
  if (
    last &&
    last.timestamp === sample.timestamp &&
    last.level === sample.level &&
    last.totalXp === sample.totalXp &&
    last.progressXp === sample.progressXp &&
    last.xpToNextLevel === sample.xpToNextLevel &&
    last.percentToNextLevel === sample.percentToNextLevel &&
    last.source === sample.source
  ) {
    return state;
  }
  return appendXpSample(state, sample);
}

function mergeRewardClaimState(
  state: AppState,
  reward: RewardUnpackRecord,
  nowMs: number,
): StreakState {
  const openedMs = Date.parse(reward.openedAt);
  const effectiveMs = Number.isFinite(openedMs) ? openedMs : nowMs;
  const rewardCycleKey = computeStreakTimers(
    state.streakState,
    state.uiPrefs.notifications.streakWarningHoursBeforeReset,
    effectiveMs,
  ).cycleKey;

  if (reward.caseType === 'daily') {
    const existing = state.streakState.dailyClaimedForCycleKey;
    if (!existing || rewardCycleKey >= existing) {
      return {
        ...state.streakState,
        dailyClaimedForCycleKey: rewardCycleKey,
      };
    }
  } else if (reward.caseType === 'watch_event') {
    const existing = state.streakState.watchCaseClaimedForCycleKey;
    if (!existing || rewardCycleKey >= existing) {
      return {
        ...state.streakState,
        watchCaseClaimedForCycleKey: rewardCycleKey,
      };
    }
  }
  return state.streakState;
}

function mergeStreakUpdate(
  prev: StreakState,
  incoming: Partial<StreakState>,
  warningHoursBeforeReset: number,
  nowMs: number,
): StreakState {
  const incomingMs = incoming.updatedAt ? Date.parse(incoming.updatedAt) : NaN;
  const prevMs = prev.updatedAt ? Date.parse(prev.updatedAt) : NaN;
  if (Number.isFinite(prevMs) && Number.isFinite(incomingMs) && incomingMs < prevMs) {
    return prev;
  }

  const effectiveMs = Number.isFinite(incomingMs) ? incomingMs : nowMs;
  const timersForCycle = computeStreakTimers(
    {
      ...prev,
      ...incoming,
      watchCaseProgressMinutes: prev.watchCaseProgressMinutes,
      watchCaseCycleKey: prev.watchCaseCycleKey,
      updatedAt: prev.updatedAt,
    },
    warningHoursBeforeReset,
    effectiveMs,
  );

  const nextWatchCaseProgressMinutes =
    incoming.watchCaseProgressMinutes !== undefined
      ? incoming.watchCaseProgressMinutes
      : timersForCycle.watchCaseMinutesInCycle;

  return {
    ...prev,
    ...incoming,
    watchCaseProgressMinutes: nextWatchCaseProgressMinutes,
    watchCaseCycleKey: timersForCycle.cycleKey,
  };
}

function mergeProfileUpdate(
  existing: ProfileProgress | null,
  incoming: ProfileProgress,
): { nextProfile: ProfileProgress; shouldAppendSample: boolean } {
  if (
    incoming.source === 'dom' &&
    existing &&
    existing.source === 'api' &&
    existing.level === incoming.level &&
    existing.xpToNextLevel !== null
  ) {
    const percentChanged =
      incoming.percentToNextLevel !== null &&
      (existing.percentToNextLevel === null ||
        Math.abs(existing.percentToNextLevel - incoming.percentToNextLevel) >= 0.5);

    return {
      nextProfile: {
        ...existing,
        username: existing.username ?? incoming.username ?? null,
        percentToNextLevel: percentChanged
          ? incoming.percentToNextLevel
          : existing.percentToNextLevel,
        updatedAt: incoming.updatedAt,
      },
      shouldAppendSample: percentChanged,
    };
  }

  const mergedUsername = incoming.username ?? existing?.username ?? null;
  return {
    nextProfile: {
      ...incoming,
      username: mergedUsername,
    },
    shouldAppendSample: true,
  };
}

async function applyStallRecoveryStep(
  state: AppState,
  watchdog: KeeperWatchdogState,
  keeperTabId: number,
  channelSlug: string | null,
  isPaused: boolean,
  stallDurationMs: number,
  currentTime: number,
  nowMs: number,
  actions: KeeperActions,
): Promise<AppState> {
  let nextState = state;
  const nowIso = new Date(nowMs).toISOString();

  nextState = {
    ...nextState,
    keeperRuntime: {
      ...nextState.keeperRuntime,
      playbackState: isPaused ? 'paused' : 'stalled',
    },
  };

  if (watchdog.recoveryPausedUntilMs !== null && nowMs < watchdog.recoveryPausedUntilMs) {
    return nextState;
  }

  // Step 1: Soft play recovery first
  if (watchdog.softRecoverSentAtMs === null) {
    watchdog.softRecoverSentAtMs = nowMs;
    const detail = isPaused
      ? 'Live Keeper player is paused; sent SOFT_PLAY_RECOVER.'
      : `Live Keeper playback stalled for ${Math.round(stallDurationMs / 1000)}s; sent SOFT_PLAY_RECOVER.`;
    nextState = addHealthEntry(nextState, 'soft_play_recovery', channelSlug, detail, nowMs);
    await actions.sendTabCommand(keeperTabId, { type: 'SOFT_PLAY_RECOVER' });
    return nextState;
  }

  // Wait >= 15s after soft recovery before considering tab reload
  if (nowMs - watchdog.softRecoverSentAtMs < SOFT_RECOVER_WAIT_MS) {
    return nextState;
  }

  // Step 3: Cap at 5 consecutive reloads; at 5 failed reloads pause 5 minutes & notify Action Needed
  if (nextState.keeperRuntime.consecutiveReloads >= MAX_CONSECUTIVE_RELOADS) {
    if (watchdog.lastReloadAtMs === null || nowMs > watchdog.lastReloadAtMs) {
      watchdog.recoveryPausedUntilMs = nowMs + RECOVERY_PAUSE_DURATION_MS;
      if (!watchdog.pauseNotified) {
        watchdog.pauseNotified = true;
        if (nextState.uiPrefs.notifications.actionNeeded) {
          await actions.notify(
            `action-needed:reload-cap:${nowMs}`,
            'Action Needed',
            'Keeper paused recovery for 5 minutes after 5 consecutive failed stream reloads.',
          );
        }
      }
    }
    return nextState;
  }

  // Step 2: Exponential backoff reload (30s -> 60s -> 120s -> 300s)
  const requiredBackoffMs = getBackoffDelayMs(nextState.keeperRuntime.consecutiveReloads);
  const elapsedSinceReload =
    watchdog.lastReloadAtMs !== null ? nowMs - watchdog.lastReloadAtMs : Infinity;

  if (watchdog.lastReloadAtMs === null || elapsedSinceReload >= requiredBackoffMs) {
    const nextCount = nextState.keeperRuntime.consecutiveReloads + 1;
    watchdog.lastReloadAtMs = nowMs;
    watchdog.preReloadCurrentTime = currentTime;
    watchdog.awaitingFirstPostReloadTick = true;

    nextState = {
      ...nextState,
      keeperRuntime: {
        ...nextState.keeperRuntime,
        consecutiveReloads: nextCount,
        lastHeartbeatAt: nextState.keeperRuntime.lastHeartbeatAt ?? nowIso,
      },
    };
    nextState = addHealthEntry(
      nextState,
      'tab_reload_recovery',
      channelSlug,
      `Reloading stalled Keeper tab (attempt ${nextCount}/${MAX_CONSECUTIVE_RELOADS}).`,
      nowMs,
    );
    await actions.reloadTab(keeperTabId);
  }

  return nextState;
}

/**
 * Process a 15-second playback heartbeat from any Kick tab, crediting active watch
 * time cleanly and driving Keeper auth-block / stall-recovery / healthy-reset logic.
 */
export async function handlePlaybackHeartbeat(
  state: AppState,
  msg: Extract<ExtensionRuntimeMessage, { type: 'PLAYBACK_HEARTBEAT' }>,
  nowMs: number,
  actions: KeeperActions,
  senderTabId?: number | null,
): Promise<AppState> {
  const store = await loadWatchdogStore();
  const hb = msg.heartbeat;
  const slug = normalizeSlug(hb.channelSlug);
  const nowIso = new Date(nowMs).toISOString();

  const tabKey =
    senderTabId !== undefined && senderTabId !== null ? String(senderTabId) : 'unknown';
  const prevTab = store.tabs[tabKey];
  const isClockReversed =
    prevTab?.lastHeartbeatAtMs !== null &&
    prevTab?.lastHeartbeatAtMs !== undefined &&
    nowMs < prevTab.lastHeartbeatAtMs;

  const isKeeperTab =
    state.keeperRuntime.keeperTabId !== null &&
    senderTabId !== undefined &&
    senderTabId !== null &&
    senderTabId === state.keeperRuntime.keeperTabId;

  if (isKeeperTab) {
    const shouldResetKeeperTracker =
      store.keeper.keeperTabId !== senderTabId ||
      (state.keeperRuntime.lastHeartbeatAt === null &&
        state.keeperRuntime.consecutiveReloads === 0 &&
        store.keeper.softRecoverSentAtMs === null &&
        store.keeper.lastReloadAtMs === null) ||
      (store.keeper.lastProgressAtMs !== null && nowMs < store.keeper.lastProgressAtMs);

    if (shouldResetKeeperTracker) {
      store.keeper = createEmptyKeeperWatchdog(senderTabId);
    }
    store.keeper.keeperTabId = senderTabId;
  }

  let nextState = state;
  const prevTabCurrentTime =
    !isClockReversed && prevTab && prevTab.channelSlug === slug ? prevTab.prevCurrentTime : null;

  // 1. Credit active watch time on ANY Kick tab (capped at 30s per tick by recordWatchHeartbeat).
  if (slug !== null && !hb.isAuthOrChallengePage) {
    const prevCtForCredit =
      isKeeperTab && store.keeper.awaitingFirstPostReloadTick ? null : prevTabCurrentTime;
    const elapsedSec =
      !isClockReversed &&
      prevTab &&
      prevTab.channelSlug === slug &&
      prevTab.lastHeartbeatAtMs !== null
        ? Math.max(0, (nowMs - prevTab.lastHeartbeatAtMs) / 1000)
        : 0;

    const cycleKey = computeStreakTimers(
      nextState.streakState,
      nextState.uiPrefs.notifications.streakWarningHoursBeforeReset,
      nowMs,
    ).cycleKey;

    const credit = recordWatchHeartbeat(
      nextState.channelStats,
      nextState.watchSessions,
      nextState.streakState,
      nextState.keeperConfig.priorityChannels,
      {
        channelSlug: slug,
        videoExists: hb.videoExists,
        paused: hb.paused,
        currentTime: hb.currentTime,
        prevCurrentTime: prevCtForCredit,
        elapsedSinceLastHeartbeatSec: elapsedSec,
        keeperManaged: isKeeperTab,
        nowIso,
        cycleKey,
      },
    );

    let nextChannelStats = credit.channelStats;
    if (hb.isLive && nextChannelStats[slug]) {
      nextChannelStats = {
        ...nextChannelStats,
        [slug]: {
          ...nextChannelStats[slug],
          lastSeenLiveAt: nowIso,
        },
      };
    }

    nextState = {
      ...nextState,
      channelStats: nextChannelStats,
      watchSessions: credit.watchSessions,
      streakState: credit.streakState,
    };

    store.tabs[tabKey] = {
      channelSlug: slug,
      prevCurrentTime: hb.currentTime,
      lastHeartbeatAtMs: nowMs,
    };
  } else {
    store.tabs[tabKey] = {
      channelSlug: slug,
      prevCurrentTime: null,
      lastHeartbeatAtMs: nowMs,
    };
  }

  if (!isKeeperTab || senderTabId === null || senderTabId === undefined) {
    await saveWatchdogStore(store);
    return nextState;
  }

  // 2. Keeper-tab specific auth-block guard and stall recovery
  const prevPlaybackState = nextState.keeperRuntime.playbackState;
  nextState = {
    ...nextState,
    keeperRuntime: {
      ...nextState.keeperRuntime,
      lastHeartbeatAt: nowIso,
      activeChannelSlug: nextState.keeperRuntime.activeChannelSlug ?? slug,
    },
  };

  if (hb.isAuthOrChallengePage) {
    store.keeper.lastProgressAtMs = null;
    store.keeper.stalledSinceMs = null;
    store.keeper.softRecoverSentAtMs = null;
    store.keeper.healthySinceMs = null;
    store.keeper.recoveryPausedUntilMs = null;
    store.keeper.pauseNotified = false;
    store.keeper.awaitingFirstPostReloadTick = false;

    nextState = {
      ...nextState,
      keeperConfig: {
        ...nextState.keeperConfig,
        autoClaimEnabled: false,
      },
      keeperRuntime: {
        ...nextState.keeperRuntime,
        playbackState: 'auth_blocked',
      },
    };

    if (prevPlaybackState !== 'auth_blocked') {
      nextState = addHealthEntry(
        nextState,
        'auth_blocked',
        slug ?? nextState.keeperRuntime.activeChannelSlug,
        'Auth wall or Cloudflare/verification challenge detected on Keeper tab; reloads/switching halted and auto-claim disabled.',
        nowMs,
      );
      if (nextState.uiPrefs.notifications.actionNeeded) {
        await actions.notify(
          `action-needed:auth-blocked:${nowMs}`,
          'Action Needed',
          'Kick login or security verification detected on Keeper tab. Complete it manually to resume.',
        );
      }
    }

    await saveWatchdogStore(store);
    return nextState;
  }

  // Do not exit auth_blocked until Kick's actual player mounts
  if (prevPlaybackState === 'auth_blocked' && !hb.videoExists) {
    await saveWatchdogStore(store);
    return nextState;
  }

  // Reset channel stall timers if keeper tab navigated to a new channel slug
  if (slug !== null && store.keeper.channelSlug !== null && store.keeper.channelSlug !== slug) {
    store.keeper = createEmptyKeeperWatchdog(senderTabId);
  }
  store.keeper.channelSlug = slug ?? store.keeper.channelSlug;

  // Lift 5-minute pause once elapsed
  if (store.keeper.recoveryPausedUntilMs !== null && nowMs >= store.keeper.recoveryPausedUntilMs) {
    store.keeper.recoveryPausedUntilMs = null;
    store.keeper.softRecoverSentAtMs = null;
    store.keeper.lastReloadAtMs = null;
    store.keeper.stalledSinceMs = null;
    store.keeper.pauseNotified = false;
    nextState = {
      ...nextState,
      keeperRuntime: {
        ...nextState.keeperRuntime,
        consecutiveReloads: 0,
      },
    };
  }

  if (!hb.isLive) {
    store.keeper.lastProgressAtMs = null;
    store.keeper.stalledSinceMs = null;
    store.keeper.softRecoverSentAtMs = null;
    store.keeper.healthySinceMs = null;
    store.keeper.awaitingFirstPostReloadTick = false;
    nextState = {
      ...nextState,
      keeperRuntime: {
        ...nextState.keeperRuntime,
        playbackState: 'offline',
      },
    };
    if (prevPlaybackState !== 'offline') {
      nextState = addHealthEntry(
        nextState,
        'offline_waiting',
        slug ?? nextState.keeperRuntime.activeChannelSlug,
        'Active Keeper stream is offline.',
        nowMs,
      );
    }
    await saveWatchdogStore(store);
    return nextState;
  }

  // Handle first tick immediately after reload
  if (store.keeper.awaitingFirstPostReloadTick) {
    store.keeper.awaitingFirstPostReloadTick = false;
    if (
      !hb.paused &&
      hb.videoExists &&
      hb.currentTime > 0 &&
      hb.currentTime !== store.keeper.preReloadCurrentTime
    ) {
      store.keeper.lastProgressAtMs = nowMs;
      store.keeper.preReloadCurrentTime = null;
      nextState = {
        ...nextState,
        keeperRuntime: {
          ...nextState.keeperRuntime,
          playbackState: 'playing',
        },
      };
      await saveWatchdogStore(store);
      return nextState;
    }
  }

  // Initial live baseline before any prior currentTime existed (or returning from auth_blocked / offline)
  const returningFromInactive =
    prevPlaybackState === 'auth_blocked' || prevPlaybackState === 'offline';
  if (
    (prevTabCurrentTime === null || returningFromInactive) &&
    store.keeper.lastProgressAtMs === null &&
    hb.videoExists &&
    !hb.paused &&
    (store.keeper.lastReloadAtMs === null || returningFromInactive)
  ) {
    store.keeper.lastProgressAtMs = nowMs;
    nextState = {
      ...nextState,
      keeperRuntime: {
        ...nextState.keeperRuntime,
        playbackState: 'playing',
      },
    };
    await saveWatchdogStore(store);
    return nextState;
  }

  const isAdvancing =
    hb.videoExists &&
    !hb.paused &&
    prevTabCurrentTime !== null &&
    hb.currentTime > prevTabCurrentTime;

  if (isAdvancing) {
    store.keeper.lastProgressAtMs = nowMs;
    store.keeper.stalledSinceMs = null;
    store.keeper.softRecoverSentAtMs = null;
    store.keeper.preReloadCurrentTime = null;
    store.keeper.recoveryPausedUntilMs = null;
    store.keeper.pauseNotified = false;

    if (store.keeper.healthySinceMs === null) {
      store.keeper.healthySinceMs = nowMs;
    }

    const healthyElapsedMs = nowMs - store.keeper.healthySinceMs;
    const shouldResetReloads = healthyElapsedMs >= HEALTHY_RESET_DURATION_MS;
    if (shouldResetReloads) {
      store.keeper.lastReloadAtMs = null;
    }

    nextState = {
      ...nextState,
      keeperRuntime: {
        ...nextState.keeperRuntime,
        playbackState: 'playing',
        consecutiveReloads: shouldResetReloads ? 0 : nextState.keeperRuntime.consecutiveReloads,
      },
    };

    await saveWatchdogStore(store);
    return nextState;
  }

  // Stalled or paused on live stream
  store.keeper.healthySinceMs = null;
  if (store.keeper.stalledSinceMs === null) {
    store.keeper.stalledSinceMs = store.keeper.lastProgressAtMs ?? nowMs;
  }
  const stallAnchorMs = store.keeper.lastProgressAtMs ?? store.keeper.stalledSinceMs;
  const stallDurationMs = Math.max(0, nowMs - stallAnchorMs);
  const stallThresholdMs =
    Math.max(MIN_STALL_THRESHOLD_SECONDS, nextState.keeperConfig.stallThresholdSeconds) * 1000;

  if (hb.paused || !hb.videoExists || stallDurationMs >= stallThresholdMs) {
    nextState = await applyStallRecoveryStep(
      nextState,
      store.keeper,
      senderTabId,
      slug ?? nextState.keeperRuntime.activeChannelSlug,
      hb.paused,
      stallDurationMs,
      hb.currentTime,
      nowMs,
      actions,
    );
  }

  await saveWatchdogStore(store);
  return nextState;
}

/**
 * Evaluate channel priority/fallback targets and perform switching, Eco setup,
 * and Priority #1 snap-back notifications when Keeper is active and unblocked.
 */
export async function runKeeperPollCycle(
  state: AppState,
  liveMap: Record<string, ChannelLiveInfo>,
  nowMs: number,
  actions: KeeperActions,
): Promise<AppState> {
  if (!state.keeperConfig.enabled || state.keeperRuntime.playbackState === 'auth_blocked') {
    return state;
  }

  const nowIso = new Date(nowMs).toISOString();
  let nextState = state;

  const resolution = resolveTargetChannel(
    nextState.keeperConfig,
    liveMap,
    nextState.keeperRuntime.activeChannelSlug,
    nextState.keeperRuntime.activeSource,
  );

  const normalizedPriority0 = normalizeSlug(nextState.keeperConfig.priorityChannels[0]);
  const prevPlaybackState = nextState.keeperRuntime.playbackState;
  const needsSurfaceCreation =
    resolution.targetSlug !== null && nextState.keeperRuntime.keeperTabId === null;

  if ((resolution.shouldNavigate || needsSurfaceCreation) && resolution.targetSlug) {
    const targetUrl = `https://kick.com/${resolution.targetSlug}`;
    let tabId = nextState.keeperRuntime.keeperTabId;
    let windowId = nextState.keeperRuntime.keeperWindowId;

    if (tabId === null) {
      const surface = await actions.createKeeperSurface(
        nextState.keeperConfig.mode,
        targetUrl,
        nextState.keeperConfig.tabMute,
      );
      tabId = surface.tabId;
      windowId = surface.windowId;
    } else {
      await actions.updateTabUrl(tabId, targetUrl);
    }

    await actions.setTabMuted(tabId, nextState.keeperConfig.tabMute);
    if (nextState.keeperConfig.ecoMode160p) {
      await actions.sendTabCommand(tabId, { type: 'APPLY_ECO_QUALITY' });
    }

    const store = await loadWatchdogStore();
    store.keeper = createEmptyKeeperWatchdog(tabId);
    store.keeper.channelSlug = resolution.targetSlug;
    delete store.tabs[String(tabId)];
    await saveWatchdogStore(store);

    nextState = {
      ...nextState,
      keeperRuntime: {
        ...nextState.keeperRuntime,
        keeperTabId: tabId,
        keeperWindowId: windowId,
        activeChannelSlug: resolution.targetSlug,
        activeSource: resolution.source,
        playbackState: 'idle',
        consecutiveReloads: 0,
        lastSwitchAt: nowIso,
      },
    };

    const event: HealthLogEntry['event'] =
      resolution.source === 'priority' ? 'switched_priority' : 'switched_fallback';
    const detail =
      resolution.reason === 'priority_snapback'
        ? `Snapped back to priority channel ${resolution.targetSlug}.`
        : resolution.source === 'priority'
          ? `Switched to priority channel ${resolution.targetSlug}.`
          : `Switched to fallback channel ${resolution.targetSlug} (${nextState.keeperConfig.fallbackMode}).`;

    nextState = addHealthEntry(nextState, event, resolution.targetSlug, detail, nowMs);

    const cameFromOfflineOrLower =
      resolution.reason === 'priority_snapback' || prevPlaybackState === 'offline';
    if (
      cameFromOfflineOrLower &&
      normalizedPriority0 !== null &&
      resolution.targetSlug === normalizedPriority0 &&
      nextState.uiPrefs.notifications.priorityLive
    ) {
      const episodeBucket = Math.floor(nowMs / (15 * 60_000));
      await actions.notify(
        `priority-live:${resolution.targetSlug}:${episodeBucket}`,
        'Priority #1 Live',
        `${resolution.targetSlug} is live — Keeper switched automatically.`,
      );
    }

    return nextState;
  }

  if (resolution.reason === 'all_offline') {
    nextState = {
      ...nextState,
      keeperRuntime: {
        ...nextState.keeperRuntime,
        activeSource: 'none',
        playbackState: 'offline',
      },
    };
    if (prevPlaybackState !== 'offline') {
      nextState = addHealthEntry(
        nextState,
        'offline_waiting',
        resolution.targetSlug,
        'All configured priority and fallback channels are offline.',
        nowMs,
      );
    }
    return nextState;
  }

  // Target is current channel; if recovering from offline waiting state, reload to pick up live player
  if (
    resolution.reason === 'stay_current' &&
    resolution.targetSlug &&
    prevPlaybackState === 'offline' &&
    nextState.keeperRuntime.keeperTabId !== null
  ) {
    await actions.reloadTab(nextState.keeperRuntime.keeperTabId);
    nextState = {
      ...nextState,
      keeperRuntime: {
        ...nextState.keeperRuntime,
        activeChannelSlug: resolution.targetSlug,
        activeSource: resolution.source,
        playbackState: 'idle',
        consecutiveReloads: 0,
        lastSwitchAt: nowIso,
      },
    };
    nextState = addHealthEntry(
      nextState,
      resolution.source === 'priority' ? 'switched_priority' : 'switched_fallback',
      resolution.targetSlug,
      `${resolution.targetSlug} came live; reloaded Keeper tab.`,
      nowMs,
    );
    if (
      normalizedPriority0 !== null &&
      resolution.targetSlug === normalizedPriority0 &&
      nextState.uiPrefs.notifications.priorityLive
    ) {
      const episodeBucket = Math.floor(nowMs / (15 * 60_000));
      await actions.notify(
        `priority-live:${resolution.targetSlug}:${episodeBucket}`,
        'Priority #1 Live',
        `${resolution.targetSlug} is live — Keeper resumed stream.`,
      );
    }
    return nextState;
  }

  if (resolution.targetSlug && nextState.keeperRuntime.activeSource !== resolution.source) {
    nextState = {
      ...nextState,
      keeperRuntime: {
        ...nextState.keeperRuntime,
        activeChannelSlug: resolution.targetSlug,
        activeSource: resolution.source,
      },
    };
  }

  return nextState;
}

/**
 * Alarm-driven watchdog check ensuring a silent Keeper tab (no heartbeats for >= 60s)
 * still progresses through soft recovery, backoff reloads, and 5-reload pause.
 */
export async function runWatchdogCheck(
  state: AppState,
  nowMs: number,
  actions: KeeperActions,
): Promise<AppState> {
  if (!state.keeperConfig.enabled || state.keeperRuntime.keeperTabId === null) {
    return state;
  }
  if (
    state.keeperRuntime.playbackState === 'auth_blocked' ||
    state.keeperRuntime.playbackState === 'offline'
  ) {
    return state;
  }

  const thresholdMs = Math.max(
    state.keeperConfig.stallThresholdSeconds * 1000,
    60_000,
  );
  const lastHbMs = state.keeperRuntime.lastHeartbeatAt
    ? Date.parse(state.keeperRuntime.lastHeartbeatAt)
    : NaN;

  let silenceMs = 0;
  if (Number.isFinite(lastHbMs)) {
    silenceMs = nowMs - lastHbMs;
  } else {
    const lastSwitchMs = state.keeperRuntime.lastSwitchAt
      ? Date.parse(state.keeperRuntime.lastSwitchAt)
      : NaN;
    if (!Number.isFinite(lastSwitchMs)) {
      return state;
    }
    silenceMs = nowMs - lastSwitchMs;
  }

  if (silenceMs < thresholdMs) {
    return state;
  }

  const store = await loadWatchdogStore();
  const tabId = state.keeperRuntime.keeperTabId;
  if (store.keeper.keeperTabId !== tabId) {
    store.keeper = createEmptyKeeperWatchdog(tabId);
  }
  if (store.keeper.recoveryPausedUntilMs !== null && nowMs >= store.keeper.recoveryPausedUntilMs) {
    store.keeper.recoveryPausedUntilMs = null;
    store.keeper.softRecoverSentAtMs = null;
    store.keeper.lastReloadAtMs = null;
    store.keeper.pauseNotified = false;
    state = {
      ...state,
      keeperRuntime: {
        ...state.keeperRuntime,
        consecutiveReloads: 0,
      },
    };
  }

  const lastKnownCt = store.tabs[String(tabId)]?.prevCurrentTime ?? 0;
  const nextState = await applyStallRecoveryStep(
    state,
    store.keeper,
    tabId,
    state.keeperRuntime.activeChannelSlug,
    false,
    silenceMs,
    lastKnownCt,
    nowMs,
    actions,
  );

  await saveWatchdogStore(store);
  return nextState;
}

function normalizeOptionalNotes(record: RewardUnpackRecord): void {
  if (typeof record.notes === 'string') {
    const trimmed = record.notes.trim();
    if (trimmed.length > 0) {
      record.notes = trimmed;
    } else {
      delete record.notes;
    }
  }
}

/**
 * Apply any typed extension runtime message cleanly against canonical AppState.
 */
export async function applyRuntimeMessage(
  state: AppState,
  msg: ExtensionRuntimeMessage,
  nowMs: number,
  actions: KeeperActions,
  senderTabId?: number | null,
): Promise<{ state: AppState; response?: ExtensionRuntimeResponse }> {
  const nowIso = new Date(nowMs).toISOString();

  switch (msg.type) {
    case 'GET_STATE': {
      return {
        state,
        response: { ok: true, state },
      };
    }

    case 'PLAYBACK_HEARTBEAT': {
      const nextState = await handlePlaybackHeartbeat(state, msg, nowMs, actions, senderTabId);
      return {
        state: nextState,
        response: { ok: true, state: nextState },
      };
    }

    case 'TAP_API_PAYLOAD': {
      const capturedAtIso = resolveTimestampIso(msg.capturedAt, nowMs);
      const parsed = parseKickApiPayload(msg.endpointPath, msg.payload, capturedAtIso);
      let nextState = state;

      if (nextState.uiPrefs.debugCaptureEnabled) {
        nextState = appendDebugCapture(nextState, {
          capturedAt: capturedAtIso,
          channel: 'api',
          endpointOrSelector: msg.endpointPath,
          sanitizedPreview: sanitizeDebugPayload(msg.payload),
        });
      }

      if (parsed.streak) {
        nextState = {
          ...nextState,
          streakState: mergeStreakUpdate(
            nextState.streakState,
            parsed.streak,
            nextState.uiPrefs.notifications.streakWarningHoursBeforeReset,
            nowMs,
          ),
        };
      }

      let rewardJustMarkedDuplicate = false;
      if (parsed.reward) {
        const upserted = upsertRewardUnpack(nextState.rewardUnpacks, parsed.reward);
        rewardJustMarkedDuplicate = parsed.reward.isDuplicate;
        nextState = {
          ...nextState,
          rewardUnpacks: upserted.records,
          streakState: mergeRewardClaimState(nextState, parsed.reward, nowMs),
        };
      }

      if (parsed.progress) {
        const { nextProfile } = mergeProfileUpdate(nextState.profileProgress, parsed.progress);
        const isDuplicateBoost =
          rewardJustMarkedDuplicate ||
          isRecentDuplicateReward(nextState.rewardUnpacks, capturedAtIso);

        nextState = {
          ...nextState,
          profileProgress: nextProfile,
        };
        nextState = appendUniqueXpSample(nextState, {
          timestamp: capturedAtIso,
          level: nextProfile.level,
          totalXp: nextProfile.totalXp,
          progressXp: nextProfile.progressXp,
          xpToNextLevel: nextProfile.xpToNextLevel,
          percentToNextLevel: nextProfile.percentToNextLevel,
          source: 'api',
          isDuplicateBoost,
        });
      }

      if (parsed.channels && parsed.channels.length > 0) {
        const normalizedPriorities = normalizeSlugList(nextState.keeperConfig.priorityChannels);
        const nextChannelStats = { ...nextState.channelStats };
        const isSingleChannelPayload = parsed.channels.length === 1;

        for (const ch of parsed.channels) {
          if (!ch.isLive) continue;
          const existing = nextChannelStats[ch.slug];
          if (existing) {
            nextChannelStats[ch.slug] = {
              ...existing,
              displayName: ch.displayName || existing.displayName,
              lastSeenLiveAt: capturedAtIso,
            };
          } else if (isSingleChannelPayload || normalizedPriorities.includes(ch.slug)) {
            nextChannelStats[ch.slug] = {
              slug: ch.slug,
              displayName: ch.displayName || ch.slug,
              totalWatchSeconds: 0,
              sessionsCount: 0,
              lastWatchedAt: null,
              lastSeenLiveAt: capturedAtIso,
              isPriority: normalizedPriorities.includes(ch.slug),
            };
          }
        }

        nextState = {
          ...nextState,
          channelStats: nextChannelStats,
        };

        const liveChannelsRecord: Record<string, ChannelLiveInfo> = {};
        for (const ch of parsed.channels) {
          liveChannelsRecord[ch.slug] = ch;
        }
        return {
          state: nextState,
          response: { ok: true, state: nextState, liveChannels: liveChannelsRecord },
        };
      }

      return {
        state: nextState,
        response: { ok: true, state: nextState },
      };
    }

    case 'DOM_PROFILE_SNAPSHOT': {
      const capturedAtIso = resolveTimestampIso(msg.capturedAt, nowMs);
      const parsed = parseDomProfileSnapshot(msg.snapshot, capturedAtIso);
      let nextState = state;

      if (nextState.uiPrefs.debugCaptureEnabled) {
        nextState = appendDebugCapture(nextState, {
          capturedAt: capturedAtIso,
          channel: 'dom',
          endpointOrSelector: 'profile_menu',
          sanitizedPreview: sanitizeDebugPayload(msg.snapshot),
        });
      }

      if (parsed.streak) {
        nextState = {
          ...nextState,
          streakState: mergeStreakUpdate(
            nextState.streakState,
            parsed.streak,
            nextState.uiPrefs.notifications.streakWarningHoursBeforeReset,
            nowMs,
          ),
        };
      }

      if (parsed.progress) {
        const { nextProfile, shouldAppendSample } = mergeProfileUpdate(
          nextState.profileProgress,
          parsed.progress,
        );
        nextState = {
          ...nextState,
          profileProgress: nextProfile,
        };
        if (shouldAppendSample) {
          nextState = appendUniqueXpSample(nextState, {
            timestamp: capturedAtIso,
            level: parsed.progress.level,
            totalXp: parsed.progress.totalXp,
            progressXp: parsed.progress.progressXp,
            xpToNextLevel: parsed.progress.xpToNextLevel,
            percentToNextLevel: parsed.progress.percentToNextLevel,
            source: 'dom',
            isDuplicateBoost: isRecentDuplicateReward(nextState.rewardUnpacks, capturedAtIso),
          });
        }
      }

      return {
        state: nextState,
        response: { ok: true, state: nextState },
      };
    }

    case 'DOM_REWARDS_SNAPSHOT': {
      const capturedAtIso = resolveTimestampIso(msg.capturedAt, nowMs);
      const parsed = parseDomRewardsModalSnapshot(msg.snapshot, capturedAtIso);
      let nextState = state;

      if (nextState.uiPrefs.debugCaptureEnabled) {
        nextState = appendDebugCapture(nextState, {
          capturedAt: capturedAtIso,
          channel: 'dom',
          endpointOrSelector: 'rewards_modal',
          sanitizedPreview: sanitizeDebugPayload(msg.snapshot),
        });
      }

      if (parsed.streak) {
        nextState = {
          ...nextState,
          streakState: mergeStreakUpdate(
            nextState.streakState,
            parsed.streak,
            nextState.uiPrefs.notifications.streakWarningHoursBeforeReset,
            nowMs,
          ),
        };
      }

      if (parsed.reward) {
        const upserted = upsertRewardUnpack(nextState.rewardUnpacks, parsed.reward);
        nextState = {
          ...nextState,
          rewardUnpacks: upserted.records,
          streakState: mergeRewardClaimState(nextState, parsed.reward, nowMs),
        };
      }

      const isKeeperTab =
        nextState.keeperRuntime.keeperTabId !== null &&
        senderTabId !== undefined &&
        senderTabId !== null &&
        senderTabId === nextState.keeperRuntime.keeperTabId;

      const cutoffReached = isAutoClaimCutoffReached(
        nextState.keeperConfig.autoClaimCutoffHourLocal,
        nextState.streakState.resetHourLocal,
        nowMs,
      );

      if (
        msg.snapshot.claimButtonAvailable === true &&
        nextState.keeperConfig.autoClaimEnabled === true &&
        cutoffReached &&
        isKeeperTab &&
        nextState.keeperRuntime.playbackState !== 'auth_blocked'
      ) {
        const currentCycleKey = computeStreakTimers(
          nextState.streakState,
          nextState.uiPrefs.notifications.streakWarningHoursBeforeReset,
          nowMs,
        ).cycleKey;

        if (nextState.keeperRuntime.lastAutoClaimAttemptCycleKey !== currentCycleKey) {
          nextState = {
            ...nextState,
            keeperRuntime: {
              ...nextState.keeperRuntime,
              lastAutoClaimAttemptCycleKey: currentCycleKey,
            },
          };
          nextState = addHealthEntry(
            nextState,
            'auto_claim_attempted',
            nextState.keeperRuntime.activeChannelSlug,
            `Dispatched opt-in auto-claim for cycle ${currentCycleKey}.`,
            nowMs,
          );
          await actions.sendTabCommand(senderTabId, {
            type: 'TRIGGER_AUTO_CLAIM',
            cycleKey: currentCycleKey,
          });
        }
      }

      return {
        state: nextState,
        response: { ok: true, state: nextState },
      };
    }

    case 'AUTO_CLAIM_RESULT': {
      let nextState = state;
      if (msg.attempted) {
        nextState = {
          ...nextState,
          keeperRuntime: {
            ...nextState.keeperRuntime,
            lastAutoClaimAttemptCycleKey: msg.cycleKey,
          },
        };
        nextState = addHealthEntry(
          nextState,
          'auto_claim_attempted',
          nextState.keeperRuntime.activeChannelSlug,
          `Auto-claim interaction completed for cycle ${msg.cycleKey}.`,
          nowMs,
        );
      } else {
        const reason = msg.abortedReason ?? 'unknown';
        const isUnsafeAbort =
          reason === 'auth_or_challenge_detected' ||
          reason === 'unexpected_verification_or_captcha';

        nextState = {
          ...nextState,
          keeperConfig: isUnsafeAbort
            ? { ...nextState.keeperConfig, autoClaimEnabled: false }
            : nextState.keeperConfig,
          keeperRuntime:
            reason === 'auth_or_challenge_detected'
              ? { ...nextState.keeperRuntime, playbackState: 'auth_blocked' }
              : nextState.keeperRuntime,
        };
        nextState = addHealthEntry(
          nextState,
          'auto_claim_aborted',
          nextState.keeperRuntime.activeChannelSlug,
          `Auto-claim aborted (${reason}) for cycle ${msg.cycleKey}.`,
          nowMs,
        );

        if (isUnsafeAbort && nextState.uiPrefs.notifications.actionNeeded) {
          await actions.notify(
            `action-needed:autoclaim-abort:${msg.cycleKey}`,
            'Action Needed',
            `Auto-claim paused and disabled due to ${reason}.`,
          );
        }
      }

      return {
        state: nextState,
        response: { ok: true, state: nextState },
      };
    }

    case 'KEEPER_START': {
      let nextState: AppState = {
        ...state,
        keeperConfig: {
          ...state.keeperConfig,
          enabled: true,
        },
      };

      const priorities = normalizeSlugList(nextState.keeperConfig.priorityChannels);
      const fallbacks = normalizeSlugList(nextState.keeperConfig.fallbackChannels);
      const initialSlug =
        priorities[0] ??
        (nextState.keeperConfig.fallbackMode === 'backup_list' ? fallbacks[0] : undefined) ??
        null;
      const initialSource: AppState['keeperRuntime']['activeSource'] = priorities[0]
        ? 'priority'
        : initialSlug
          ? 'fallback'
          : 'none';

      if (nextState.keeperRuntime.keeperTabId === null) {
        const initialUrl = initialSlug ? `https://kick.com/${initialSlug}` : 'https://kick.com/';
        const surface = await actions.createKeeperSurface(
          nextState.keeperConfig.mode,
          initialUrl,
          nextState.keeperConfig.tabMute,
        );
        await actions.setTabMuted(surface.tabId, nextState.keeperConfig.tabMute);
        if (nextState.keeperConfig.ecoMode160p && initialSlug) {
          await actions.sendTabCommand(surface.tabId, { type: 'APPLY_ECO_QUALITY' });
        }

        const store = await loadWatchdogStore();
        store.keeper = createEmptyKeeperWatchdog(surface.tabId);
        store.keeper.channelSlug = initialSlug;
        await saveWatchdogStore(store);

        nextState = {
          ...nextState,
          keeperRuntime: {
            ...nextState.keeperRuntime,
            keeperTabId: surface.tabId,
            keeperWindowId: surface.windowId,
            activeChannelSlug: initialSlug,
            activeSource: initialSource,
            playbackState: 'idle',
            consecutiveReloads: 0,
            lastSwitchAt: nowIso,
          },
        };
      } else {
        await actions.setTabMuted(
          nextState.keeperRuntime.keeperTabId,
          nextState.keeperConfig.tabMute,
        );
      }

      nextState = addHealthEntry(
        nextState,
        'started',
        nextState.keeperRuntime.activeChannelSlug,
        `Keeper started in ${nextState.keeperConfig.mode} mode.`,
        nowMs,
      );

      return {
        state: nextState,
        response: { ok: true, state: nextState },
      };
    }

    case 'KEEPER_STOP': {
      const prevTabId = state.keeperRuntime.keeperTabId;
      if (prevTabId !== null) {
        await actions.removeTab(prevTabId);
        await pruneClosedTabWatchdog(prevTabId);
      }

      let nextState: AppState = {
        ...state,
        keeperConfig: {
          ...state.keeperConfig,
          enabled: false,
        },
        keeperRuntime: {
          ...state.keeperRuntime,
          keeperTabId: null,
          keeperWindowId: null,
          activeChannelSlug: null,
          activeSource: 'none',
          playbackState: 'idle',
          consecutiveReloads: 0,
        },
      };
      nextState = addHealthEntry(nextState, 'stopped', null, 'Keeper stopped by user.', nowMs);

      return {
        state: nextState,
        response: { ok: true, state: nextState },
      };
    }

    case 'KEEPER_UPDATE_CONFIG': {
      const patch = msg.patch;
      const nextPriorities =
        patch.priorityChannels !== undefined
          ? normalizeSlugList(patch.priorityChannels)
          : state.keeperConfig.priorityChannels;
      const nextFallbacks =
        patch.fallbackChannels !== undefined
          ? normalizeSlugList(patch.fallbackChannels)
          : state.keeperConfig.fallbackChannels;

      const pollIntervalSeconds =
        patch.pollIntervalSeconds !== undefined && Number.isFinite(patch.pollIntervalSeconds)
          ? Math.max(MIN_POLL_INTERVAL_SECONDS, Math.floor(patch.pollIntervalSeconds))
          : state.keeperConfig.pollIntervalSeconds;

      const stallThresholdSeconds =
        patch.stallThresholdSeconds !== undefined && Number.isFinite(patch.stallThresholdSeconds)
          ? Math.max(MIN_STALL_THRESHOLD_SECONDS, Math.floor(patch.stallThresholdSeconds))
          : state.keeperConfig.stallThresholdSeconds;

      const nextConfig = {
        ...state.keeperConfig,
        ...patch,
        priorityChannels: nextPriorities,
        fallbackChannels: nextFallbacks,
        pollIntervalSeconds,
        stallThresholdSeconds,
      };

      let nextChannelStats = state.channelStats;
      if (patch.priorityChannels !== undefined) {
        nextChannelStats = {};
        for (const [slug, stats] of Object.entries(state.channelStats)) {
          nextChannelStats[slug] = {
            ...stats,
            isPriority: nextPriorities.includes(slug),
          };
        }
      }

      const nextState: AppState = {
        ...state,
        channelStats: nextChannelStats,
        keeperConfig: nextConfig,
      };

      const tabId = nextState.keeperRuntime.keeperTabId;
      if (tabId !== null) {
        if (patch.tabMute !== undefined) {
          await actions.setTabMuted(tabId, nextConfig.tabMute);
        }
        if (patch.ecoMode160p === true) {
          await actions.sendTabCommand(tabId, { type: 'APPLY_ECO_QUALITY' });
        }
      }

      return {
        state: nextState,
        response: { ok: true, state: nextState },
      };
    }

    case 'LOG_MANUAL_REWARD': {
      const trimmedItem = msg.record.itemName.trim();
      if (!trimmedItem) {
        return {
          state,
          response: { ok: false, error: 'Item name is required.' },
        };
      }
      const openedAt = resolveTimestampIso(msg.record.openedAt, nowMs);
      const dedupeKey = buildRewardDedupeKey(msg.record.caseType, trimmedItem, openedAt);
      const fullRecord: RewardUnpackRecord = {
        ...msg.record,
        caseName: msg.record.caseName.trim() || 'Reward Case',
        itemName: trimmedItem,
        bonusWatchMinutes:
          Number.isFinite(msg.record.bonusWatchMinutes) && msg.record.bonusWatchMinutes > 0
            ? Math.round(msg.record.bonusWatchMinutes)
            : 0,
        openedAt,
        id: `manual:${dedupeKey}:${nowMs}`,
        dedupeKey,
        source: 'manual',
      };
      normalizeOptionalNotes(fullRecord);
      const upserted = upsertRewardUnpack(state.rewardUnpacks, fullRecord);
      const nextState: AppState = {
        ...state,
        rewardUnpacks: upserted.records,
        streakState: mergeRewardClaimState(state, fullRecord, nowMs),
      };
      return {
        state: nextState,
        response: { ok: true, state: nextState },
      };
    }

    case 'UPDATE_REWARD': {
      const idx = state.rewardUnpacks.findIndex((r) => r.id === msg.id);
      if (idx === -1) {
        return {
          state,
          response: { ok: false, error: `Reward record "${msg.id}" not found` },
        };
      }
      if (msg.patch.itemName !== undefined && msg.patch.itemName.trim().length === 0) {
        return {
          state,
          response: { ok: false, error: 'Item name is required.' },
        };
      }
      const existing = state.rewardUnpacks[idx];
      const merged: RewardUnpackRecord = {
        ...existing,
        ...msg.patch,
        id: existing.id,
      };
      merged.itemName = merged.itemName.trim();
      merged.caseName = merged.caseName.trim() || existing.caseName;
      merged.bonusWatchMinutes =
        Number.isFinite(merged.bonusWatchMinutes) && merged.bonusWatchMinutes > 0
          ? Math.round(merged.bonusWatchMinutes)
          : 0;
      normalizeOptionalNotes(merged);
      merged.dedupeKey = buildRewardDedupeKey(merged.caseType, merged.itemName, merged.openedAt);

      const nextRewards = state.rewardUnpacks.slice();
      nextRewards[idx] = merged;
      const nextState: AppState = {
        ...state,
        rewardUnpacks: nextRewards,
      };
      return {
        state: nextState,
        response: { ok: true, state: nextState },
      };
    }

    case 'DELETE_REWARD': {
      const nextRewards = state.rewardUnpacks.filter((r) => r.id !== msg.id);
      if (nextRewards.length === state.rewardUnpacks.length) {
        return {
          state,
          response: { ok: false, error: `Reward record "${msg.id}" not found` },
        };
      }
      const nextState: AppState = {
        ...state,
        rewardUnpacks: nextRewards,
      };
      return {
        state: nextState,
        response: { ok: true, state: nextState },
      };
    }

    case 'UPDATE_UI_PREFS': {
      const patch = msg.patch;
      const dailyWatchGoalHours =
        patch.dailyWatchGoalHours !== undefined && Number.isFinite(patch.dailyWatchGoalHours)
          ? Math.min(24, Math.max(1, patch.dailyWatchGoalHours))
          : state.uiPrefs.dailyWatchGoalHours;

      const mergedNotifications = patch.notifications
        ? {
            ...state.uiPrefs.notifications,
            ...patch.notifications,
            streakWarningHoursBeforeReset:
              patch.notifications.streakWarningHoursBeforeReset !== undefined &&
              Number.isFinite(patch.notifications.streakWarningHoursBeforeReset)
                ? Math.min(24, Math.max(0, patch.notifications.streakWarningHoursBeforeReset))
                : state.uiPrefs.notifications.streakWarningHoursBeforeReset,
          }
        : state.uiPrefs.notifications;

      const nextState: AppState = {
        ...state,
        uiPrefs: {
          ...state.uiPrefs,
          ...patch,
          dailyWatchGoalHours,
          hudPosition: patch.hudPosition
            ? { ...state.uiPrefs.hudPosition, ...patch.hudPosition }
            : state.uiPrefs.hudPosition,
          notifications: mergedNotifications,
        },
      };
      return {
        state: nextState,
        response: { ok: true, state: nextState },
      };
    }

    case 'UPDATE_STREAK_PREFS': {
      if (!Number.isFinite(msg.resetHourLocal)) {
        return {
          state,
          response: { ok: false, error: 'resetHourLocal must be a finite number between 0 and 23.' },
        };
      }
      const clampedHour = Math.max(0, Math.min(23, Math.floor(msg.resetHourLocal)));
      const nextState: AppState = {
        ...state,
        streakState: {
          ...state.streakState,
          resetHourLocal: clampedHour,
        },
      };
      return {
        state: nextState,
        response: { ok: true, state: nextState },
      };
    }

    case 'IMPORT_STATE': {
      const imported = importStateFromJson(msg.rawJson, state, msg.mode);
      if (!imported.ok) {
        return {
          state,
          response: { ok: false, error: imported.error },
        };
      }

      if (msg.mode === 'replace' && state.keeperRuntime.keeperTabId !== null) {
        await actions.removeTab(state.keeperRuntime.keeperTabId);
        await pruneClosedTabWatchdog(state.keeperRuntime.keeperTabId);
      }

      return {
        state: imported.state,
        response: { ok: true, state: imported.state },
      };
    }

    case 'OPEN_DASHBOARD': {
      if (actions.openDashboard) {
        await actions.openDashboard();
      }
      return {
        state,
        response: { ok: true, state },
      };
    }

    case 'DESKTOP_AUTH_SYNC': {
      return {
        state,
        response: { ok: true, state },
      };
    }

    case 'AUTO_CHAT_UPDATE_CONFIG': {
      const autoChat = state.autoChat ?? createDefaultAutoChatState();
      const nextState: AppState = {
        ...state,
        autoChat: {
          ...autoChat,
          config: normalizeAutoChatConfig({ ...autoChat.config, ...msg.patch }),
        },
      };
      return { state: nextState, response: { ok: true, state: nextState } };
    }

    case 'AUTO_CHAT_SENT': {
      const nextState: AppState = {
        ...state,
        autoChat: recordAutoChatSend(state.autoChat ?? createDefaultAutoChatState(), {
          atIso: nowIso,
          channelSlug: msg.channelSlug,
          sessionKey: msg.sessionKey,
          text: msg.text,
          source: msg.source,
        }),
      };
      return { state: nextState, response: { ok: true, state: nextState } };
    }

    case 'AUTO_CHAT_CLEAR_LOG': {
      if (!state.autoChat) return { state, response: { ok: true, state } };
      const nextState: AppState = {
        ...state,
        autoChat: {
          ...state.autoChat,
          runtime: { ...state.autoChat.runtime, log: [] },
        },
      };
      return { state: nextState, response: { ok: true, state: nextState } };
    }

    case 'KEEPER_CLEAR_AUTH_BLOCKED': {
      const store = await loadWatchdogStore();
      store.keeper = createEmptyKeeperWatchdog(state.keeperRuntime.keeperTabId);
      await saveWatchdogStore(store);

      const nextState: AppState = {
        ...state,
        keeperRuntime: {
          ...state.keeperRuntime,
          playbackState: 'idle',
          consecutiveReloads: 0,
          lastHeartbeatAt: null,
        },
      };

      if (nextState.keeperConfig.enabled && nextState.keeperRuntime.keeperTabId !== null) {
        await actions.reloadTab(nextState.keeperRuntime.keeperTabId);
      }

      return {
        state: nextState,
        response: { ok: true, state: nextState },
      };
    }
  }
}
