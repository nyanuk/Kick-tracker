import {
  accumulateLifetimeStats,
  diffLifetime,
  appendDebugCapture,
  appendHealthLog,
  appendXpSample,
  buildBacklogRewardsFromCatalog,
  buildRewardDedupeKey,
  computeStreakTimers,
  createDefaultAutoChatState,
  extractClaimedDropRewards,
  formatWatchMinutes,
  formatWatchMinutesText,
  isAutoClaimCutoffReached,
  importStateFromJson,
  mergeCollectiblesCatalog,
  parseCollectiblesInventoryPayload,
  parseDomProfileSnapshot,
  parseDomRewardsModalSnapshot,
  parseGamificationChallengesPayload,
  normalizeAutoChatConfig,
  parseKickApiPayload,
  parseUserRewardsInventoryPayload,
  recordWatchHeartbeat,
  refreshDropCampaignStatuses,
  resolveTargetChannel,
  sanitizeDebugPayload,
  selectNextDropCampaign,
  upsertRewardUnpack,
  type AccountSyncSummary,
  type AutoChatMention,
  type AppState,
  type ChannelLiveInfo,
  type CollectibleCatalogItem,
  type DomProfileSnapshot,
  type DomRewardsModalSnapshot,
  type DropCampaignProgress,
  type HealthLogEntry,
  type KickChallengeStatus,
  type ProfileProgress,
  type RewardUnpackRecord,
  type StreakState,
  type XpSample,
  type LifetimeDelta,
} from '@kick-tracker/core';
import {
  normalizeDesktopConfig,
  type DesktopConfig,
} from '../shared/desktopConfig.js';
import {
  createDefaultRuntimeStatus,
  createIdleWatchStatus,
  type ActiveSessionTelemetry,
  type BrowserAuthBridgeStatus,
  type BrowserLoginTarget,
  type DesktopRendererAction,
  type DesktopRuntimeStatus,
  type DesktopStateSnapshot,
  type SavedCookieSummary,
} from '../shared/ipc.js';
import type { PersistedKickCookie } from './cookieVault.js';
import type { DesktopFileStore } from './fileStore.js';
import type {
  AccountSyncPayload,
  ChallengeClaimOutcome,
  CookieImportOutcome,
  DropClaimOutcome,
} from './kickWorker.js';
import { createAutoChatRunner, type AutoChatActions, type AutoChatRunInput } from './autoChat.js';
import type { DesktopNotifier } from './notifier.js';

const HEALTHY_RESET_DURATION_MS = 30_000;
const SOFT_RECOVER_WAIT_MS = 15_000;
const RELOAD_BACKOFF_SCHEDULE_MS = [30_000, 60_000, 120_000, 300_000] as const;
/** Chat lines kept on the watch status; every snapshot carries them. */
const WATCH_CHAT_LINES = 80;

const MAX_CONSECUTIVE_RELOADS = 5;
const RECOVERY_PAUSE_DURATION_MS = 300_000;
const STALLED_CHANNEL_COOLDOWN_MS = 10 * 60_000;
const DUPLICATE_BOOST_WINDOW_MS = 120_000;
const MIN_POLL_INTERVAL_SECONDS = 15;
const MIN_STALL_THRESHOLD_SECONDS = 15;
const MIN_WATCHDOG_SILENCE_MS = 60_000;
const PRIORITY_NOTIFY_BUCKET_MS = 15 * 60_000;

export interface DesktopWorkerCommand {
  type: 'SOFT_PLAY_RECOVER' | 'APPLY_ECO_QUALITY' | 'TRIGGER_AUTO_CLAIM';
  cycleKey?: string;
}

export interface DesktopKeeperActions extends Partial<AutoChatActions> {
  navigateWorker(url: string): Promise<void>;
  reloadWorker(): Promise<void>;
  setWorkerMuted(muted: boolean): Promise<void>;
  sendWorkerCommand(command: DesktopWorkerCommand): Promise<void>;
  notify(key: string, title: string, message: string): Promise<void>;
  setKickWindowVisible?(visible: boolean): Promise<{ loadError?: string } | void>;
  openCollectiblesPage?(): Promise<{ loadError?: string }>;
  clearSessionStorage?(): Promise<void>;
  importKickCookie?(rawCookie: string): Promise<CookieImportOutcome | void>;
  importStructuredKickCookies?(
    cookies: readonly PersistedKickCookie[],
    options?: { waitForReload?: boolean },
  ): Promise<CookieImportOutcome | void>;
  startBrowserLogin?(opts?: { browser?: BrowserLoginTarget }): Promise<BrowserAuthBridgeStatus>;
  /** Copy a sign-in setup helper (extensions page address or extension folder path) to the clipboard. */
  copySignInHelp?(
    what: 'extensions_url' | 'extension_folder',
    browser?: BrowserLoginTarget,
  ): Promise<{ ok: boolean; error?: string; copied?: string }>;
  cancelBrowserLogin?(): void;
  openExtensionFolder?(): Promise<{ ok: boolean; error?: string }>;
  restoreSavedCookies?(): Promise<SavedCookieSummary>;
  getSavedCookieSummary?(): Promise<SavedCookieSummary>;
  lookupChannel?(slug: string): Promise<ChannelLiveInfo | null>;
  scanCategoryChannels?(category: string): Promise<ChannelLiveInfo[]>;
  fetchDropsCampaigns?(): Promise<DropCampaignProgress[]>;
  fetchLiveChannelsForDrops?(
    campaigns: readonly DropCampaignProgress[],
    cachedLiveChannels?: Record<string, ChannelLiveInfo>,
  ): Promise<Record<string, ChannelLiveInfo>>;
  syncAccountAndInventory?(
    currentCycleKey: string,
    existingDropsCampaigns?: readonly DropCampaignProgress[],
  ): Promise<AccountSyncPayload>;
  claimChallenge?(
    challenge: Pick<KickChallengeStatus, 'id' | 'name' | 'contributesToStreak'>,
    cycleKey: string,
  ): Promise<ChallengeClaimOutcome>;
  unboxRewards?(
    ids: readonly string[],
  ): Promise<{ ok: boolean; status: number; authBlocked?: boolean }>;
  claimDropReward?(campaignId: string, rewardId: string): Promise<DropClaimOutcome>;
  loadCollectiblesCache?(): Promise<Record<string, string>>;
  syncCollectiblesCache?(
    catalog: readonly CollectibleCatalogItem[],
  ): Promise<{
    cachedMap: Record<string, string>;
    totalWithImages: number;
    cachedCount: number;
  }>;
  getWorkerMemoryMb?(): Promise<number | null>;
  syncKeeperConfig?(keeperConfig: Pick<AppState['keeperConfig'], 'enabled' | 'ecoMode160p'>): void;
}

export interface DesktopPlaybackHeartbeat {
  channelSlug: string | null;
  videoExists: boolean;
  paused: boolean;
  currentTime: number;
  readyState: number;
  isLive: boolean;
  isAuthOrChallengePage: boolean;
  at: string;
}

export interface DesktopAutoClaimResult {
  attempted: boolean;
  cycleKey: string;
  abortedReason?: string;
}

export interface DesktopKeeperEngine {
  getSnapshot(): Promise<DesktopStateSnapshot>;
  dispatchAction(
    action: DesktopRendererAction,
    nowMs?: number,
  ): Promise<{ ok: boolean; error?: string; snapshot: DesktopStateSnapshot }>;
  handleHeartbeat(
    heartbeat: DesktopPlaybackHeartbeat,
    nowMs?: number,
  ): Promise<DesktopStateSnapshot>;
  handleApiTap(
    endpointPath: string,
    payload: unknown,
    capturedAt: string,
    nowMs?: number,
  ): Promise<DesktopStateSnapshot>;
  handleDomProfile(
    snapshot: DomProfileSnapshot,
    capturedAt: string,
    nowMs?: number,
  ): Promise<DesktopStateSnapshot>;
  handleDomRewards(
    snapshot: DomRewardsModalSnapshot,
    capturedAt: string,
    nowMs?: number,
  ): Promise<DesktopStateSnapshot>;
  handleAutoClaimResult(
    result: DesktopAutoClaimResult,
    nowMs?: number,
  ): Promise<DesktopStateSnapshot>;
  runPollCycle(
    liveMap: Record<string, ChannelLiveInfo>,
    nowMs?: number,
  ): Promise<DesktopStateSnapshot>;
  checkWatchdog(nowMs?: number): Promise<DesktopStateSnapshot>;
  /** Auto-Chat step; resolves to null when nothing changed. */
  runAutoChat(nowMs?: number): Promise<DesktopStateSnapshot | null>;
  /** Pings found since the last call (for the phone app); empties the queue. */
  takeAutoChatMentions(): AutoChatMention[];
  reconcileStartup(nowMs?: number): Promise<DesktopStateSnapshot>;
  setKickWindowVisible(visible: boolean, nowMs?: number): Promise<DesktopStateSnapshot>;
  updateSavedCookieSummary(summary: SavedCookieSummary): Promise<DesktopStateSnapshot>;
  updateBrowserAuthStatus(status: BrowserAuthBridgeStatus): Promise<DesktopStateSnapshot>;
  updateDropsCampaigns(
    campaigns: readonly DropCampaignProgress[],
    nowMs?: number,
  ): Promise<DesktopStateSnapshot>;
  syncAccountAndInventory(nowMs?: number): Promise<DesktopStateSnapshot>;
  updateCollectiblesCacheResult(result: {
    cachedMap: Record<string, string>;
    totalWithImages: number;
    cachedCount: number;
  }): Promise<DesktopStateSnapshot>;
  handleBrowserAuthCookies(
    cookies: readonly PersistedKickCookie[],
  ): Promise<{ ok: boolean; error?: string; username?: string; snapshot: DesktopStateSnapshot }>;
  getRuntimeStatus(): DesktopRuntimeStatus;
}

export interface DesktopKeeperEngineOptions {
  store: DesktopFileStore;
  actions: DesktopKeeperActions;
  notifier?: DesktopNotifier;
}

interface WorkerPlaybackTracker {
  channelSlug: string | null;
  prevCurrentTime: number | null;
  lastHeartbeatAtMs: number | null;
}

interface WorkerWatchdogState {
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

interface XpStagnationTracker {
  playingSinceMs: number | null;
  lastXpMarker: string | null;
  notified: boolean;
}

function createSerialQueue(): <T>(task: () => Promise<T>) => Promise<T> {
  let queue: Promise<unknown> = Promise.resolve();
  return <T>(task: () => Promise<T>): Promise<T> => {
    const result = queue.then(task, task);
    queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };
}

function createEmptyWatchdog(): WorkerWatchdogState {
  return {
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
    (existing.xpToNextLevel !== null ||
      existing.totalXp !== null ||
      existing.progressXp !== null)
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

function clearEphemeralRuntimeState(state: AppState): AppState {
  const rt = state.keeperRuntime;
  const nextPlaybackState = rt.playbackState === 'auth_blocked' ? 'auth_blocked' : 'idle';
  if (
    rt.keeperTabId === null &&
    rt.keeperWindowId === null &&
    rt.activeChannelSlug === null &&
    rt.activeSource === 'none' &&
    rt.consecutiveReloads === 0 &&
    rt.lastHeartbeatAt === null &&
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
      lastHeartbeatAt: null,
    },
  };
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

function buildXpMarker(progress: ProfileProgress | null): string | null {
  if (!progress) return null;
  return `${progress.level}:${progress.totalXp ?? ''}:${progress.progressXp ?? ''}:${progress.percentToNextLevel ?? ''}`;
}

function applyDebugAndParsedUpdates(
  state: AppState,
  options: {
    capturedAtIso: string;
    channel: 'api' | 'dom';
    endpointOrSelector: string;
    rawPayload: unknown;
    streak?: Partial<StreakState>;
    reward?: RewardUnpackRecord;
  },
  nowMs: number,
): { nextState: AppState; rewardJustMarkedDuplicate: boolean } {
  let nextState = state;

  if (nextState.uiPrefs.debugCaptureEnabled) {
    nextState = appendDebugCapture(nextState, {
      capturedAt: options.capturedAtIso,
      channel: options.channel,
      endpointOrSelector: options.endpointOrSelector,
      sanitizedPreview: sanitizeDebugPayload(options.rawPayload),
    });
  }

  if (options.streak) {
    nextState = {
      ...nextState,
      streakState: mergeStreakUpdate(
        nextState.streakState,
        options.streak,
        nextState.uiPrefs.notifications.streakWarningHoursBeforeReset,
        nowMs,
      ),
    };
  }

  let rewardJustMarkedDuplicate = false;
  if (options.reward) {
    const upserted = upsertRewardUnpack(nextState.rewardUnpacks, options.reward);
    rewardJustMarkedDuplicate = options.reward.isDuplicate;
    nextState = {
      ...nextState,
      rewardUnpacks: upserted.records,
      streakState: mergeRewardClaimState(nextState, options.reward, nowMs),
    };
  }

  return { nextState, rewardJustMarkedDuplicate };
}

/**
 * Create the Desktop Keeper engine managing Kick worker navigation, stall backoff,
 * auth-wall halts, API/DOM merge parity, background zero-audio enforcement, and
 * 25-minute XP stagnation detection.
 */
export function createDesktopKeeperEngine(
  options: DesktopKeeperEngineOptions,
): DesktopKeeperEngine {
  const { store, actions: rawActions, notifier } = options;
  const enqueue = createSerialQueue();

  /**
   * When the background player last (re)loaded, or null once it has reloaded
   * and the clock has not been restarted yet. Every reload and navigate goes
   * through the wrapper below, so the periodic recycle only ever fires for a
   * player that has genuinely been sitting loaded that whole time.
   *
   * The wrapper clears it rather than stamping it: the engine takes its time
   * from the injected `nowMs`, never the wall clock, and the next healthy
   * watchdog tick restarts the clock from that.
   */
  let workerLoadedAtMs: number | null = null;

  const actions: DesktopKeeperActions = {
    ...rawActions,
    async reloadWorker(): Promise<void> {
      await rawActions.reloadWorker();
      workerLoadedAtMs = null;
    },
    async navigateWorker(url: string): Promise<void> {
      await rawActions.navigateWorker(url);
      workerLoadedAtMs = null;
    },
  };

  const { fetchChatChannel, fetchChatHistory, sendChatMessage } = rawActions;
  const autoChatRunner =
    fetchChatChannel && fetchChatHistory && sendChatMessage
      ? createAutoChatRunner({ fetchChatChannel, fetchChatHistory, sendChatMessage })
      : null;

  function autoChatInput(state: AppState, nowMs: number): AutoChatRunInput {
    return {
      autoChat: state.autoChat ?? createDefaultAutoChatState(),
      watchedSlug: state.keeperConfig.enabled ? state.keeperRuntime.activeChannelSlug : null,
      myUsername: state.profileProgress?.username ?? null,
      nowMs,
    };
  }

  let pendingMentions: AutoChatMention[] = [];
  let runtimeStatus: DesktopRuntimeStatus = createDefaultRuntimeStatus();
  let lastHeartbeatTracker: WorkerPlaybackTracker = {
    channelSlug: null,
    prevCurrentTime: null,
    lastHeartbeatAtMs: null,
  };
  let watchdog: WorkerWatchdogState = createEmptyWatchdog();
  let activeLivestreamId: string | null = null;
  const stalledCooldownUntilMs = new Map<string, number>();
  const attemptedChallengeIdsByCycle = new Map<string, Set<string>>();
  const attemptedDropRewardKeys = new Set<string>();
  const knownDropCampaignIds = new Set<string>();
  let hasBaselineDropScan = false;
  const stagnation: XpStagnationTracker = {
    playingSinceMs: null,
    lastXpMarker: null,
    notified: false,
  };

  function computeWorkerMuted(): boolean {
    return !runtimeStatus.isKickWindowVisible || !runtimeStatus.isPreviewUnmuted;
  }

  function cloneRuntimeStatus(): DesktopRuntimeStatus {
    return {
      ...runtimeStatus,
      liveChannels: { ...runtimeStatus.liveChannels },
      savedCookieNames: [...runtimeStatus.savedCookieNames],
      browserAuth: { ...runtimeStatus.browserAuth },
      lastChannelLookup: runtimeStatus.lastChannelLookup
        ? { ...runtimeStatus.lastChannelLookup }
        : null,
      watch: { ...runtimeStatus.watch },
      dropsCampaigns: runtimeStatus.dropsCampaigns.map((c) => ({
        ...c,
        eligibleChannelSlugs: [...c.eligibleChannelSlugs],
        rewards: c.rewards.map((r) => ({ ...r })),
      })),
      kickChallenges: runtimeStatus.kickChallenges.map((c) => ({ ...c })),
      boxedRewardIds: [...runtimeStatus.boxedRewardIds],
      accountSync: runtimeStatus.accountSync ? { ...runtimeStatus.accountSync } : null,
      collectiblesAssetMap: { ...runtimeStatus.collectiblesAssetMap },
      collectiblesCacheStats: { ...runtimeStatus.collectiblesCacheStats },
      activeSession: runtimeStatus.activeSession
        ? {
            ...runtimeStatus.activeSession,
            recentGains: [...runtimeStatus.activeSession.recentGains],
          }
        : null,
    };
  }

  // Reward ids already counted for the active session (baseline + gains), so each
  // newly claimed drop/reward is reported exactly once.
  let sessionSeenRewardIds: Set<string> | null = null;
  // Whether an account sync existed when the session baseline was captured.
  let sessionHasSyncBaseline = false;

  function sumWatchMinutes(state: AppState): number {
    let seconds = 0;
    for (const stats of Object.values(state.channelStats ?? {})) {
      const s = stats?.totalWatchSeconds;
      if (typeof s === 'number' && Number.isFinite(s) && s > 0) seconds += s;
    }
    return Math.floor(seconds / 60);
  }

  function isDropRewardId(id: string): boolean {
    return id.startsWith('kick-drop:');
  }

  function countRewardKinds(state: AppState): { drops: number; rewards: number } {
    let drops = 0;
    let rewards = 0;
    for (const rec of state.rewardUnpacks ?? []) {
      if (isDropRewardId(rec.id)) drops += 1;
      else rewards += 1;
    }
    return { drops, rewards };
  }

  function startActiveSession(state: AppState, nowMs: number): void {
    const counts = countRewardKinds(state);
    const sync = runtimeStatus.accountSync;
    sessionSeenRewardIds = new Set((state.rewardUnpacks ?? []).map((r) => r.id));
    sessionHasSyncBaseline = sync !== null;
    const session: ActiveSessionTelemetry = {
      startedAtIso: new Date(nowMs).toISOString(),
      baselineWatchMinutes: sumWatchMinutes(state),
      baselineLevel: state.profileProgress?.level ?? null,
      baselinePercentToNext: state.profileProgress?.percentToNextLevel ?? null,
      baselineClaimedDropsCount: sync ? sync.claimedDropsCount : counts.drops,
      baselineRewardsCount: counts.rewards,
      watchMinutesGained: 0,
      dropsClaimedGained: 0,
      rewardsGained: 0,
      recentGains: [],
    };
    runtimeStatus.activeSession = session;
  }

  function refreshActiveSession(state: AppState): void {
    const session = runtimeStatus.activeSession;
    if (!session) return;
    const seen = sessionSeenRewardIds ?? new Set<string>();
    sessionSeenRewardIds = seen;
    const sync = runtimeStatus.accountSync;

    // The first account sync of a session imports the existing inventory/backlog:
    // absorb it into the baseline instead of reporting it as gains.
    if (!sessionHasSyncBaseline && sync) {
      sessionHasSyncBaseline = true;
      for (const rec of state.rewardUnpacks ?? []) seen.add(rec.id);
      const counts = countRewardKinds(state);
      session.baselineClaimedDropsCount = Math.max(0, sync.claimedDropsCount - session.dropsClaimedGained);
      session.baselineRewardsCount = Math.max(0, counts.rewards - session.rewardsGained);
    }

    const newNames: string[] = [];
    let newDrops = 0;
    let newRewards = 0;
    for (const rec of state.rewardUnpacks ?? []) {
      if (seen.has(rec.id)) continue;
      seen.add(rec.id);
      if (isDropRewardId(rec.id)) newDrops += 1;
      else newRewards += 1;
      const name = rec.itemName?.trim();
      if (name) newNames.push(isDropRewardId(rec.id) ? `Drop: ${name}` : name);
    }

    const syncDropDelta = sync ? sync.claimedDropsCount - session.baselineClaimedDropsCount : 0;
    session.watchMinutesGained = Math.max(0, sumWatchMinutes(state) - session.baselineWatchMinutes);
    session.dropsClaimedGained = Math.max(session.dropsClaimedGained + newDrops, syncDropDelta, 0);
    session.rewardsGained += newRewards;
    if (newNames.length > 0) {
      session.recentGains = [...newNames.reverse(), ...session.recentGains].slice(0, 12);
    }
  }

  /** Keep `runtimeStatus.activeSession` in step with the keeper's enabled flag. */
  function syncActiveSession(state: AppState, nowMs: number): void {
    if (!state.keeperConfig.enabled) {
      runtimeStatus.activeSession = null;
      sessionSeenRewardIds = null;
      sessionHasSyncBaseline = false;
      return;
    }
    if (runtimeStatus.activeSession === null) {
      startActiveSession(state, nowMs);
    } else {
      refreshActiveSession(state);
    }
  }

  function enrichRewardWithCatalog(
    reward: RewardUnpackRecord,
    catalog: readonly CollectibleCatalogItem[],
  ): RewardUnpackRecord {
    if (catalog.length === 0) return reward;
    const normName = reward.itemName.trim().toLowerCase();
    const matched =
      (reward.collectibleId
        ? catalog.find((c) => c.id === reward.collectibleId)
        : undefined) ??
      catalog.find((c) => c.name.trim().toLowerCase() === normName);
    if (!matched) return reward;
    const nextImageUrl = reward.imageUrl || matched.imageUrl || undefined;
    const nextCollectibleId = reward.collectibleId || matched.id;
    const shouldUpgradeName =
      /\s#[a-z0-9]{4}$/i.test(reward.itemName.trim()) &&
      matched.name &&
      !/\s#[a-z0-9]{4}$/i.test(matched.name.trim());
    const nextItemName = shouldUpgradeName ? matched.name : reward.itemName;
    if (
      nextImageUrl === reward.imageUrl &&
      nextCollectibleId === reward.collectibleId &&
      nextItemName === reward.itemName
    ) {
      return reward;
    }
    return {
      ...reward,
      itemName: nextItemName,
      ...(nextImageUrl ? { imageUrl: nextImageUrl } : {}),
      ...(nextCollectibleId ? { collectibleId: nextCollectibleId } : {}),
    };
  }

  function computeCatalogStats(
    catalog: readonly CollectibleCatalogItem[] | undefined,
    assetMap: Record<string, string>,
  ): { totalWithImages: number; cachedCount: number } {
    const items = Array.isArray(catalog) ? catalog : [];
    const seen = new Set<string>();
    let totalWithImages = 0;
    let cachedCount = 0;
    for (const c of items) {
      if (!c?.id || seen.has(c.id)) continue;
      seen.add(c.id);
      if (c.imageUrl) {
        totalWithImages += 1;
        if (assetMap[c.id]) {
          cachedCount += 1;
        }
      }
    }
    return { totalWithImages, cachedCount };
  }

  function applyAccountSyncResult(
    state: AppState,
    syncPayload: AccountSyncPayload,
    nowMs: number,
  ): { nextState: AppState; newlyImportedRewardsCount: number } {
    const nowIso = new Date(nowMs).toISOString();
    let nextState = state;

    const incomingCatalog = Array.isArray(syncPayload.collectiblesCatalog)
      ? syncPayload.collectiblesCatalog
      : [];
    const mergedCatalog =
      incomingCatalog.length > 0
        ? mergeCollectiblesCatalog(nextState.collectiblesCatalog ?? [], incomingCatalog)
        : nextState.collectiblesCatalog ?? [];
    if (incomingCatalog.length > 0) {
      nextState = {
        ...nextState,
        collectiblesCatalog: mergedCatalog,
      };
      const stats = computeCatalogStats(mergedCatalog, runtimeStatus.collectiblesAssetMap);
      runtimeStatus.collectiblesCacheStats = {
        ...runtimeStatus.collectiblesCacheStats,
        totalWithImages: stats.totalWithImages,
        cachedCount: stats.cachedCount,
      };
    }

    if (syncPayload.profileProgress) {
      const { nextProfile, shouldAppendSample } = mergeProfileUpdate(
        nextState.profileProgress,
        syncPayload.profileProgress,
      );
      nextState = {
        ...nextState,
        profileProgress: nextProfile,
      };
      if (shouldAppendSample) {
        nextState = appendUniqueXpSample(nextState, {
          timestamp: nextProfile.updatedAt,
          level: nextProfile.level,
          totalXp: nextProfile.totalXp,
          progressXp: nextProfile.progressXp,
          xpToNextLevel: nextProfile.xpToNextLevel,
          percentToNextLevel: nextProfile.percentToNextLevel,
          source: 'api',
          isDuplicateBoost: false,
        });
      }
    } else if (
      syncPayload.username &&
      nextState.profileProgress &&
      !nextState.profileProgress.username
    ) {
      nextState = {
        ...nextState,
        profileProgress: {
          ...nextState.profileProgress,
          username: syncPayload.username,
        },
      };
    }

    if (syncPayload.streakPatch) {
      nextState = {
        ...nextState,
        streakState: mergeStreakUpdate(
          nextState.streakState,
          syncPayload.streakPatch,
          nextState.uiPrefs.notifications.streakWarningHoursBeforeReset,
          nowMs,
        ),
      };
    }

    const allIncomingRewards = [
      ...syncPayload.inventoryRewards,
      ...extractClaimedDropRewards(syncPayload.dropsCampaigns, nowIso),
    ];
    let rewardUnpacks = nextState.rewardUnpacks;
    let streakState = nextState.streakState;
    let newlyImportedRewardsCount = 0;

    for (const reward of allIncomingRewards) {
      const enriched = enrichRewardWithCatalog(reward, nextState.collectiblesCatalog ?? []);
      const res = upsertRewardUnpack(rewardUnpacks, enriched);
      rewardUnpacks = res.records;
      if (res.inserted) {
        newlyImportedRewardsCount += 1;
      }
      if (enriched.id.startsWith('kick-challenge:')) {
        streakState = mergeRewardClaimState({ ...nextState, streakState }, enriched, nowMs);
      }
    }

    if ((nextState.collectiblesCatalog ?? []).length > 0) {
      const hasRealCatalogItems = (nextState.collectiblesCatalog ?? []).some(
        (c) => !c.id.startsWith('dom-'),
      );
      if (hasRealCatalogItems) {
        rewardUnpacks = rewardUnpacks.filter((rec) => !rec.id.startsWith('kick-collectible:dom-'));
      }
      const backlogRewards = buildBacklogRewardsFromCatalog(
        nextState.collectiblesCatalog ?? [],
        rewardUnpacks,
        nowIso,
      );
      for (const extra of backlogRewards) {
        const res = upsertRewardUnpack(rewardUnpacks, extra);
        rewardUnpacks = res.records;
        if (res.inserted) {
          newlyImportedRewardsCount += 1;
        }
      }
      rewardUnpacks = rewardUnpacks.map((rec) =>
        enrichRewardWithCatalog(rec, nextState.collectiblesCatalog ?? []),
      );
    }

    nextState = {
      ...nextState,
      rewardUnpacks,
      streakState,
    };

    if (syncPayload.followedChannels.length > 0) {
      const normalizedPriorities = normalizeSlugList(nextState.keeperConfig.priorityChannels);
      const nextChannelStats = { ...nextState.channelStats };
      const livePatch: Record<string, ChannelLiveInfo> = {};

      for (const ch of syncPayload.followedChannels) {
        const enriched: ChannelLiveInfo = { ...ch, isFollowed: true };
        livePatch[ch.slug] = enriched;
        if (!ch.isLive) continue;
        const existing = nextChannelStats[ch.slug];
        if (existing) {
          nextChannelStats[ch.slug] = {
            ...existing,
            displayName: ch.displayName || existing.displayName,
            lastSeenLiveAt: nowIso,
          };
        } else if (normalizedPriorities.includes(ch.slug)) {
          nextChannelStats[ch.slug] = {
            slug: ch.slug,
            displayName: ch.displayName || ch.slug,
            totalWatchSeconds: 0,
            sessionsCount: 0,
            lastWatchedAt: null,
            lastSeenLiveAt: nowIso,
            isPriority: true,
          };
        }
      }

      runtimeStatus.liveChannels = {
        ...runtimeStatus.liveChannels,
        ...livePatch,
      };
      nextState = {
        ...nextState,
        channelStats: nextChannelStats,
      };
    }

    const dropIngest = ingestDropsCampaignsSync(nextState, syncPayload.dropsCampaigns, nowMs);
    nextState = dropIngest.nextState;
    for (const n of dropIngest.notifications) {
      void actions.notify(n.key, n.title, n.message).catch(() => {});
    }
    resolveActiveDropCampaign(nextState, nowMs, runtimeStatus.liveChannels);
    runtimeStatus.kickChallenges = syncPayload.challenges.map((c) => ({ ...c }));
    runtimeStatus.boxedRewardIds = [...syncPayload.boxedRewardIds];
    const summary: AccountSyncSummary = {
      ...syncPayload.summary,
      newlyImportedRewardsCount,
    };
    runtimeStatus.accountSync = summary;

    return { nextState, newlyImportedRewardsCount };
  }

  async function runAutoClaimPass(
    state: AppState,
    nowMs: number,
    opts?: { forceManual?: boolean },
  ): Promise<{ nextState: AppState; claimedCount: number; abortedError?: string }> {
    const forceManual = opts?.forceManual === true;
    if (state.keeperRuntime.playbackState === 'auth_blocked') {
      return {
        nextState: state,
        claimedCount: 0,
        abortedError: 'Blocked by Kick login or Cloudflare/security verification challenge.',
      };
    }

    let nextState = state;
    let claimedCount = 0;
    const nowIso = new Date(nowMs).toISOString();
    const timers = computeStreakTimers(
      nextState.streakState,
      nextState.uiPrefs.notifications.streakWarningHoursBeforeReset,
      nowMs,
    );
    const currentCycleKey = timers.cycleKey;

    const cutoffReached = isAutoClaimCutoffReached(
      nextState.keeperConfig.autoClaimCutoffHourLocal,
      nextState.streakState.resetHourLocal,
      nowMs,
    );
    const shouldClaimCases = forceManual || (nextState.keeperConfig.autoClaimEnabled === true && cutoffReached);
    const shouldClaimDrops = forceManual || nextState.keeperConfig.autoClaimDropsEnabled === true;

    if (shouldClaimCases && actions.claimChallenge && runtimeStatus.kickChallenges.length > 0) {
      for (const oldKey of attemptedChallengeIdsByCycle.keys()) {
        if (oldKey !== currentCycleKey) {
          attemptedChallengeIdsByCycle.delete(oldKey);
        }
      }
      let attemptedSet = attemptedChallengeIdsByCycle.get(currentCycleKey);
      if (!attemptedSet) {
        attemptedSet = new Set<string>();
        attemptedChallengeIdsByCycle.set(currentCycleKey, attemptedSet);
      }

      for (let i = 0; i < runtimeStatus.kickChallenges.length; i++) {
        const ch = runtimeStatus.kickChallenges[i];
        if (ch.status !== 'claimable') continue;
        if (!forceManual && attemptedSet.has(ch.id)) continue;

        attemptedSet.add(ch.id);
        const outcome = await actions.claimChallenge(ch, currentCycleKey);

        if (outcome.authBlocked) {
          nextState = {
            ...nextState,
            keeperConfig: { ...nextState.keeperConfig, autoClaimEnabled: false },
          };
          nextState = addHealthEntry(
            nextState,
            'auto_claim_aborted',
            nextState.keeperRuntime.activeChannelSlug,
            `Auto-claim paused and disabled (${outcome.error ?? 'auth challenge'}).`,
            nowMs,
          );
          if (nextState.uiPrefs.notifications.actionNeeded) {
            await actions.notify(
              `action-needed:autoclaim-api:${currentCycleKey}`,
              'Action Needed',
              'Kick rejected automatic case claim due to authentication/security verification.',
            );
          }
          return { nextState, claimedCount, abortedError: outcome.error };
        }

        if (outcome.ok) {
          claimedCount += 1;
          runtimeStatus.kickChallenges[i] = { ...ch, status: 'claimed' };
          if (ch.contributesToStreak || /\bdaily\b/i.test(ch.name)) {
            nextState = {
              ...nextState,
              streakState: {
                ...nextState.streakState,
                dailyClaimedForCycleKey: currentCycleKey,
                updatedAt: nowIso,
              },
            };
          } else {
            nextState = {
              ...nextState,
              streakState: {
                ...nextState.streakState,
                watchCaseClaimedForCycleKey: currentCycleKey,
                updatedAt: nowIso,
              },
            };
          }

          const effectiveReward: RewardUnpackRecord = enrichRewardWithCatalog(
            outcome.reward ?? {
              id: `kick-challenge:${ch.id}:${currentCycleKey}`,
              dedupeKey: `kick:challenge:${ch.id}:${currentCycleKey}`,
              openedAt: nowIso,
              caseType:
                ch.contributesToStreak || /\bdaily\b/i.test(ch.name) ? 'daily' : 'watch_event',
              caseName: ch.name || 'Kick Reward Case',
              itemName: `${ch.name || 'Kick Case'} Reward`,
              itemCategory: 'other',
              rarity: 'common',
              isDuplicate: false,
              bonusWatchMinutes: 0,
              source: 'auto_api',
              notes: 'Auto-opened Kick case (syncing item details)',
            },
            nextState.collectiblesCatalog ?? [],
          );
          const upserted = upsertRewardUnpack(nextState.rewardUnpacks, effectiveReward);
          nextState = {
            ...nextState,
            rewardUnpacks: upserted.records,
            streakState: mergeRewardClaimState(nextState, effectiveReward, nowMs),
          };
          nextState = bumpLifetime(nextState, { challengesClaimed: 1 }, nowIso);

          const isDailyChallenge =
            ch.contributesToStreak || /\bdaily\b/i.test(ch.name);
          const displayItemName = outcome.reward
            ? formatWatchMinutesText(outcome.reward.itemName)
            : null;
          nextState = addHealthEntry(
            nextState,
            'auto_claim_attempted',
            nextState.keeperRuntime.activeChannelSlug,
            outcome.reward && displayItemName
              ? `Opened "${ch.name}" -> ${displayItemName} (${outcome.reward.rarity}).`
              : `Opened ready Kick case "${ch.name}".`,
            nowMs,
          );
          const notifyEnabled = isDailyChallenge
            ? nextState.uiPrefs.notifications.dailyReady
            : nextState.uiPrefs.notifications.watchCaseReady;
          if (notifyEnabled) {
            await actions.notify(
              `case-claimed:${ch.id}:${currentCycleKey}`,
              'Kick Case Opened',
              outcome.reward && displayItemName
                ? `${ch.name}: ${displayItemName} (${outcome.reward.rarity})`
                : `${ch.name} claimed automatically.`,
            );
          }
        }
      }
    }

    if (shouldClaimCases && actions.unboxRewards && runtimeStatus.boxedRewardIds.length > 0) {
      const boxedCount = runtimeStatus.boxedRewardIds.length;
      const unboxRes = await actions.unboxRewards(runtimeStatus.boxedRewardIds);
      if (unboxRes.authBlocked) {
        nextState = {
          ...nextState,
          keeperConfig: { ...nextState.keeperConfig, autoClaimEnabled: false },
        };
        nextState = addHealthEntry(
          nextState,
          'auto_claim_aborted',
          nextState.keeperRuntime.activeChannelSlug,
          'Boxed reward unbox rejected due to authentication check.',
          nowMs,
        );
        return { nextState, claimedCount };
      }
      if (unboxRes.ok) {
        claimedCount += boxedCount;
        runtimeStatus.boxedRewardIds = [];
        nextState = addHealthEntry(
          nextState,
          'auto_claim_attempted',
          nextState.keeperRuntime.activeChannelSlug,
          `Unboxed ${boxedCount} boxed Kick reward case(s).`,
          nowMs,
        );
      }
    }

    if (shouldClaimDrops && actions.claimDropReward && runtimeStatus.dropsCampaigns.length > 0) {
      for (const camp of runtimeStatus.dropsCampaigns) {
        let campChanged = false;
        for (const rw of camp.rewards) {
          if (!rw.readyToClaim || rw.claimed) continue;
          const dropKey = `${camp.id}:${rw.id}`;
          if (!forceManual && attemptedDropRewardKeys.has(dropKey)) continue;
          attemptedDropRewardKeys.add(dropKey);

          const dropRes = await actions.claimDropReward(camp.id, rw.id);
          if (dropRes.authBlocked) {
            nextState = {
              ...nextState,
              keeperConfig: { ...nextState.keeperConfig, autoClaimDropsEnabled: false },
            };
            nextState = addHealthEntry(
              nextState,
              'auto_claim_aborted',
              nextState.keeperRuntime.activeChannelSlug,
              `Drop claim rejected (${dropRes.error ?? 'auth check'}); auto-claim drops disabled.`,
              nowMs,
            );
            return { nextState, claimedCount, abortedError: dropRes.error };
          }

          if (dropRes.ok) {
            claimedCount += 1;
            nextState = bumpLifetime(nextState, { dropsClaimed: 1 }, nowIso);
            rw.claimed = true;
            rw.readyToClaim = false;
            campChanged = true;
            nextState = addHealthEntry(
              nextState,
              'drop_claimed',
              nextState.keeperRuntime.activeChannelSlug,
              `Claimed Drop "${rw.name}" from ${camp.name}.`,
              nowMs,
            );
            await actions.notify(
              `drop-claimed:${camp.id}:${rw.id}`,
              'Kick Drop Claimed',
              `Claimed "${rw.name}" (${camp.name}).`,
            );
          }
        }
        if (campChanged) {
          camp.hasReadyReward = camp.rewards.some((r) => r.readyToClaim);
          camp.allClaimed = camp.rewards.length > 0 && camp.rewards.every((r) => r.claimed);
          if (camp.allClaimed) {
            camp.status = 'completed';
          }
          const claimedDropRecords = extractClaimedDropRewards([camp], nowIso);
          let rewardUnpacks = nextState.rewardUnpacks;
          for (const rec of claimedDropRecords) {
            rewardUnpacks = upsertRewardUnpack(rewardUnpacks, rec).records;
          }
          nextState = { ...nextState, rewardUnpacks };
        }
      }
    }

    if (runtimeStatus.accountSync) {
      runtimeStatus.accountSync = {
        ...runtimeStatus.accountSync,
        claimableChallengesCount: runtimeStatus.kickChallenges.filter(
          (c) => c.status === 'claimable',
        ).length,
        boxedRewardsCount: runtimeStatus.boxedRewardIds.length,
        claimedDropsCount: runtimeStatus.dropsCampaigns.reduce(
          (sum, camp) => sum + camp.rewards.filter((r) => r.claimed).length,
          0,
        ),
      };
    }

    return { nextState, claimedCount };
  }

  function getActiveCooldownSlugs(nowMs: number): Set<string> {
    const active = new Set<string>();
    for (const [slug, untilMs] of stalledCooldownUntilMs.entries()) {
      if (nowMs < untilMs) {
        active.add(slug);
      } else {
        stalledCooldownUntilMs.delete(slug);
      }
    }
    return active;
  }

  function ingestDropsCampaignsSync(
    state: AppState,
    campaigns: readonly DropCampaignProgress[],
    nowMs: number,
    options?: { updateScannedAt?: boolean },
  ): {
    nextState: AppState;
    notifications: Array<{ key: string; title: string; message: string }>;
  } {
    const prevStatusById = new Map<string, DropCampaignProgress['status']>();
    for (const prev of runtimeStatus.dropsCampaigns) {
      prevStatusById.set(prev.id, prev.status);
    }

    const refreshed = refreshDropCampaignStatuses(campaigns, nowMs);
    const newlyActivatedIds = new Set(refreshed.newlyActivated.map((c) => c.id));
    const notifications: Array<{ key: string; title: string; message: string }> = [];
    let nextState = state;

    for (const camp of refreshed.campaigns) {
      const isNew = hasBaselineDropScan && !knownDropCampaignIds.has(camp.id);
      const prevStatus = prevStatusById.get(camp.id);
      const justActivated =
        camp.status === 'active' &&
        (prevStatus === 'upcoming' || newlyActivatedIds.has(camp.id));

      if (isNew && (camp.status === 'active' || camp.status === 'upcoming')) {
        const stateText = camp.status === 'upcoming' ? 'upcoming' : 'now live';
        nextState = addHealthEntry(
          nextState,
          'drop_detected',
          nextState.keeperRuntime.activeChannelSlug,
          `New Kick Drop detected: "${camp.name}" (${camp.categoryName}, ${stateText}).`,
          nowMs,
        );
        notifications.push({
          key: `drop-new:${camp.id}`,
          title: 'New Kick Drop Detected',
          message: `"${camp.name}" (${camp.categoryName}) is ${stateText}.`,
        });
      } else if (justActivated) {
        nextState = addHealthEntry(
          nextState,
          'drop_detected',
          nextState.keeperRuntime.activeChannelSlug,
          `Upcoming Drop "${camp.name}" is now active (${camp.categoryName}).`,
          nowMs,
        );
        notifications.push({
          key: `drop-started:${camp.id}`,
          title: 'Kick Drop Started',
          message: `"${camp.name}" (${camp.categoryName}) is now active!`,
        });
      }
      knownDropCampaignIds.add(camp.id);
    }

    hasBaselineDropScan = true;
    runtimeStatus.dropsCampaigns = [...refreshed.campaigns];
    if (options?.updateScannedAt !== false) {
      runtimeStatus.dropsLastScannedAt = new Date(nowMs).toISOString();
    }

    return { nextState, notifications };
  }

  async function refreshLiveChannelsForDropsIfNeeded(
    campaigns: readonly DropCampaignProgress[],
  ): Promise<void> {
    if (!actions.fetchLiveChannelsForDrops || campaigns.length === 0) return;
    const hasRelevant = campaigns.some(
      (c) => (c.status === 'active' && c.remainingMinutes > 0) || c.status === 'upcoming',
    );
    if (!hasRelevant) return;
    try {
      const livePatch = await actions.fetchLiveChannelsForDrops(
        campaigns,
        runtimeStatus.liveChannels,
      );
      runtimeStatus.liveChannels = {
        ...runtimeStatus.liveChannels,
        ...livePatch,
      };
    } catch {
      // Non-fatal: continue with existing live channel map.
    }
  }

  function resolveActiveDropCampaign(
    state: AppState,
    nowMs: number,
    liveMap: Record<string, ChannelLiveInfo> = runtimeStatus.liveChannels,
  ): DropCampaignProgress | null {
    if (!state.keeperConfig.autoDropsEnabled) {
      runtimeStatus.activeDropCampaignId = null;
      return null;
    }
    const chosen = selectNextDropCampaign(
      runtimeStatus.dropsCampaigns,
      state.keeperConfig,
      nowMs,
      liveMap,
      getActiveCooldownSlugs(nowMs),
    );
    runtimeStatus.activeDropCampaignId = chosen?.id ?? null;
    return chosen;
  }

  function applyCookieSummary(summary: SavedCookieSummary | null | undefined): void {
    if (!summary) return;
    runtimeStatus.hasSavedSessionCookie = Boolean(summary.hasSavedSessionCookie);
    runtimeStatus.savedCookieCount = Number.isFinite(summary.savedCookieCount)
      ? summary.savedCookieCount
      : 0;
    runtimeStatus.savedCookieNames = Array.isArray(summary.savedCookieNames)
      ? [...summary.savedCookieNames]
      : [];
  }

  // Detected default browser survives every browserAuth overwrite (in-app login,
  // cancel, errors) so the UI can always name the right browser.
  let knownDefaultBrowser: BrowserAuthBridgeStatus['browser'];

  function buildSnapshot(
    appState: AppState,
    desktopConfig: DesktopConfig,
    nowMs: number = Date.now(),
  ): DesktopStateSnapshot {
    // Every snapshot passes through here, so this also covers startup with the
    // keeper already enabled and all background state updates.
    syncActiveSession(appState, nowMs);
    if (runtimeStatus.browserAuth?.browser) {
      knownDefaultBrowser = runtimeStatus.browserAuth.browser;
    } else if (knownDefaultBrowser && runtimeStatus.browserAuth) {
      runtimeStatus.browserAuth = { ...runtimeStatus.browserAuth, browser: knownDefaultBrowser };
    }
    return {
      appState,
      desktopConfig,
      status: cloneRuntimeStatus(),
    };
  }

  function clearStagnationState(marker: string | null = null): void {
    stagnation.playingSinceMs = null;
    stagnation.lastXpMarker = marker;
    stagnation.notified = false;
    runtimeStatus.xpStagnationWarning = false;
  }

  function resetWatchdogTrackers(): void {
    lastHeartbeatTracker = {
      channelSlug: null,
      prevCurrentTime: null,
      lastHeartbeatAtMs: null,
    };
    watchdog = createEmptyWatchdog();
  }

  /**
   * Reload a healthy background player once it has stayed loaded for
   * `workerRecycleHours`. A Kick page left running for days keeps growing its
   * HLS buffers and JS heap, and nothing else in the app ever releases that
   * memory: reloads otherwise only happen during stall recovery. Called only
   * from the healthy watchdog path, so it can never race recovery, and skipped
   * while the window is visible so it cannot yank a preview away.
   */
  async function maybeRecycleWorker(
    desktopConfig: DesktopConfig,
    nowMs: number,
  ): Promise<void> {
    if (desktopConfig.workerRecycleHours <= 0) return;
    if (runtimeStatus.isKickWindowVisible) return;

    // First healthy tick after startup, or a clock that moved backwards.
    if (workerLoadedAtMs === null || nowMs < workerLoadedAtMs) {
      workerLoadedAtMs = nowMs;
      return;
    }

    const recycleAfterMs = desktopConfig.workerRecycleHours * 3_600_000;
    if (nowMs - workerLoadedAtMs < recycleAfterMs) return;

    // The wrapper clears workerLoadedAtMs, so the next healthy tick restarts
    // the clock. That holds even when the underlying reload is a no-op because
    // the window is already gone.
    await actions.reloadWorker();
    await refreshWorkerMemoryMb();
  }

  async function refreshWorkerMemoryMb(): Promise<void> {
    if (!actions.getWorkerMemoryMb) return;
    try {
      const mb = await actions.getWorkerMemoryMb();
      runtimeStatus.workerMemoryMb =
        typeof mb === 'number' && Number.isFinite(mb) ? mb : null;
    } catch {
      // Ignore transient process metrics read errors.
    }
  }

  /** Add to the all-time counters without touching anything else. */
  function bumpLifetime(state: AppState, delta: LifetimeDelta, nowIso: string): AppState {
    return {
      ...state,
      lifetimeStats: accumulateLifetimeStats(state.lifetimeStats, delta, nowIso),
    };
  }

  async function persistIfChanged(prev: AppState, next: AppState): Promise<AppState> {
    if (next === prev) {
      return prev;
    }
    // Watch sessions and XP samples are capped, so the only lasting record of
    // what this state transition earned is the lifetime counters.
    const delta = diffLifetime(prev, next);
    const withLifetime =
      Object.keys(delta).length > 0
        ? bumpLifetime(next, delta, new Date().toISOString())
        : next;
    return store.updateAppState(() => withLifetime);
  }

  async function evaluateXpStagnation(
    state: AppState,
    desktopConfig: DesktopConfig,
    nowMs: number,
  ): Promise<void> {
    const marker = buildXpMarker(state.profileProgress);
    const isPlaying =
      state.keeperConfig.enabled && state.keeperRuntime.playbackState === 'playing';

    if (!isPlaying) {
      clearStagnationState(marker);
      return;
    }

    if (stagnation.lastXpMarker === null && marker !== null) {
      stagnation.lastXpMarker = marker;
    } else if (
      stagnation.lastXpMarker !== null &&
      marker !== null &&
      marker !== stagnation.lastXpMarker
    ) {
      stagnation.lastXpMarker = marker;
      stagnation.playingSinceMs = nowMs;
      stagnation.notified = false;
      runtimeStatus.xpStagnationWarning = false;
      return;
    }

    if (stagnation.playingSinceMs === null || nowMs < stagnation.playingSinceMs) {
      stagnation.playingSinceMs = nowMs;
    }

    const thresholdMs = desktopConfig.xpStagnationThresholdMinutes * 60_000;
    const elapsedMs = nowMs - stagnation.playingSinceMs;

    if (elapsedMs >= thresholdMs) {
      runtimeStatus.xpStagnationWarning = true;
      if (!stagnation.notified) {
        stagnation.notified = true;
        const channel = state.keeperRuntime.activeChannelSlug ?? 'Kick worker';
        await actions.notify(
          `xp-stagnation:${stagnation.playingSinceMs}`,
          'XP Stagnation Warning',
          `${channel} has been playing for ${desktopConfig.xpStagnationThresholdMinutes}m with no XP progress. Consider switching streams.`,
        );
      }
    } else {
      runtimeStatus.xpStagnationWarning = false;
      stagnation.notified = false;
    }
  }

  async function applyStallRecoveryStep(
    state: AppState,
    channelSlug: string | null,
    isPaused: boolean,
    stallDurationMs: number,
    currentTime: number,
    nowMs: number,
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
      await actions.sendWorkerCommand({ type: 'SOFT_PLAY_RECOVER' });
      return nextState;
    }

    // Wait >= 15s after soft recovery before considering worker reload
    if (nowMs - watchdog.softRecoverSentAtMs < SOFT_RECOVER_WAIT_MS) {
      return nextState;
    }

    // Step 3: Cap at 5 consecutive reloads; pause 5m & notify Action Needed once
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

    // Autonomous stall-after-reload channel hopping: if soft recover + 1 reload failed
    // on a channel and hopOnStreamRefresh is enabled, put this channel on 10m cooldown
    // and switch to another live eligible channel immediately.
    if (
      nextState.keeperConfig.hopOnStreamRefresh !== false &&
      channelSlug &&
      nextState.keeperRuntime.consecutiveReloads >= 1
    ) {
      const normalizedStalled = normalizeSlug(channelSlug);
      if (normalizedStalled) {
        stalledCooldownUntilMs.set(normalizedStalled, nowMs + STALLED_CHANNEL_COOLDOWN_MS);
        const cooldownSet = getActiveCooldownSlugs(nowMs);
        const activeDrop = resolveActiveDropCampaign(nextState, nowMs);
        const alt = resolveTargetChannel(
          nextState.keeperConfig,
          runtimeStatus.liveChannels,
          null,
          'none',
          activeDrop,
          cooldownSet,
        );
        if (alt.targetSlug && alt.targetSlug !== normalizedStalled && alt.source !== 'none') {
          await actions.navigateWorker(`https://kick.com/${alt.targetSlug}`);
          await actions.setWorkerMuted(computeWorkerMuted());
          if (nextState.keeperConfig.ecoMode160p) {
            await actions.sendWorkerCommand({ type: 'APPLY_ECO_QUALITY' });
          }
          resetWatchdogTrackers();
          watchdog.channelSlug = alt.targetSlug;
          activeLivestreamId = runtimeStatus.liveChannels[alt.targetSlug]?.livestreamId ?? null;
          nextState = {
            ...nextState,
            keeperRuntime: {
              ...nextState.keeperRuntime,
              activeChannelSlug: alt.targetSlug,
              activeSource: alt.source,
              playbackState: 'idle',
              consecutiveReloads: 0,
              lastHeartbeatAt: null,
              lastSwitchAt: nowIso,
            },
          };
          nextState = addHealthEntry(
            nextState,
            'stream_refreshed',
            alt.targetSlug,
            `${normalizedStalled} stayed stalled after reload; hopped to ${alt.targetSlug} to maximize watchtime.`,
            nowMs,
          );
          return nextState;
        }
      }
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
        `Reloading stalled Keeper worker (attempt ${nextCount}/${MAX_CONSECUTIVE_RELOADS}).`,
        nowMs,
      );
      actions.syncKeeperConfig?.(nextState.keeperConfig);
      await actions.reloadWorker();
      await actions.setWorkerMuted(computeWorkerMuted());
    }

    return nextState;
  }

  async function processHeartbeat(
    state: AppState,
    desktopConfig: DesktopConfig,
    hb: DesktopPlaybackHeartbeat,
    nowMs: number,
  ): Promise<AppState> {
    const slug = normalizeSlug(hb.channelSlug);
    const nowIso = new Date(nowMs).toISOString();

    const isClockReversed =
      lastHeartbeatTracker.lastHeartbeatAtMs !== null &&
      nowMs < lastHeartbeatTracker.lastHeartbeatAtMs;

    if (state.keeperConfig.enabled) {
      const shouldResetTracker =
        (state.keeperRuntime.lastHeartbeatAt === null &&
          state.keeperRuntime.consecutiveReloads === 0 &&
          watchdog.softRecoverSentAtMs === null &&
          watchdog.lastReloadAtMs === null) ||
        (watchdog.lastProgressAtMs !== null && nowMs < watchdog.lastProgressAtMs);

      if (shouldResetTracker) {
        watchdog = createEmptyWatchdog();
      }
      if (watchdog.channelSlug === null) {
        watchdog.channelSlug = state.keeperRuntime.activeChannelSlug;
      }
    }

    let nextState = state;
    const prevCurrentTime =
      !isClockReversed && lastHeartbeatTracker.channelSlug === slug
        ? lastHeartbeatTracker.prevCurrentTime
        : null;

    // 1. Credit active watch time cleanly (capped at 30s/tick by recordWatchHeartbeat).
    if (slug !== null && !hb.isAuthOrChallengePage) {
      const prevCtForCredit =
        state.keeperConfig.enabled && watchdog.awaitingFirstPostReloadTick
          ? null
          : prevCurrentTime;
      const elapsedSec =
        !isClockReversed &&
        lastHeartbeatTracker.channelSlug === slug &&
        lastHeartbeatTracker.lastHeartbeatAtMs !== null
          ? Math.max(0, (nowMs - lastHeartbeatTracker.lastHeartbeatAtMs) / 1000)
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
          keeperManaged: nextState.keeperConfig.enabled,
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

      lastHeartbeatTracker = {
        channelSlug: slug,
        prevCurrentTime: hb.currentTime,
        lastHeartbeatAtMs: nowMs,
      };
    } else {
      lastHeartbeatTracker = {
        channelSlug: slug,
        prevCurrentTime: null,
        lastHeartbeatAtMs: nowMs,
      };
    }

    if (!nextState.keeperConfig.enabled) {
      await evaluateXpStagnation(nextState, desktopConfig, nowMs);
      return nextState;
    }

    // 2. Keeper-enabled auth guard, stall recovery, healthy reset & stagnation checks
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
      watchdog.lastProgressAtMs = null;
      watchdog.stalledSinceMs = null;
      watchdog.softRecoverSentAtMs = null;
      watchdog.healthySinceMs = null;
      watchdog.recoveryPausedUntilMs = null;
      watchdog.pauseNotified = false;
      watchdog.awaitingFirstPostReloadTick = false;
      clearStagnationState(null);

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
          'Auth wall or Cloudflare/verification challenge detected on Keeper worker; reloads/switching halted and auto-claim disabled.',
          nowMs,
        );
        if (nextState.uiPrefs.notifications.actionNeeded) {
          await actions.notify(
            `action-needed:auth-blocked:${nowMs}`,
            'Action Needed',
            'Kick login or security verification detected on Keeper worker. Open Kick Window to complete it manually.',
          );
        }
      }

      return nextState;
    }

    // Do not exit auth_blocked until Kick's actual player mounts
    if (prevPlaybackState === 'auth_blocked' && !hb.videoExists) {
      await evaluateXpStagnation(nextState, desktopConfig, nowMs);
      return nextState;
    }

    if (slug !== null && watchdog.channelSlug !== null && watchdog.channelSlug !== slug) {
      watchdog = createEmptyWatchdog();
      clearStagnationState(buildXpMarker(nextState.profileProgress));
    }
    watchdog.channelSlug = slug ?? watchdog.channelSlug;

    // Lift 5-minute pause once elapsed
    if (watchdog.recoveryPausedUntilMs !== null && nowMs >= watchdog.recoveryPausedUntilMs) {
      watchdog.recoveryPausedUntilMs = null;
      watchdog.softRecoverSentAtMs = null;
      watchdog.lastReloadAtMs = null;
      watchdog.stalledSinceMs = null;
      watchdog.pauseNotified = false;
      nextState = {
        ...nextState,
        keeperRuntime: {
          ...nextState.keeperRuntime,
          consecutiveReloads: 0,
        },
      };
    }

    if (!hb.isLive) {
      watchdog.lastProgressAtMs = null;
      watchdog.stalledSinceMs = null;
      watchdog.softRecoverSentAtMs = null;
      watchdog.healthySinceMs = null;
      watchdog.awaitingFirstPostReloadTick = false;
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
      await evaluateXpStagnation(nextState, desktopConfig, nowMs);
      return nextState;
    }

    // Handle first tick immediately after reload
    if (watchdog.awaitingFirstPostReloadTick) {
      watchdog.awaitingFirstPostReloadTick = false;
      if (
        !hb.paused &&
        hb.videoExists &&
        hb.currentTime > 0 &&
        hb.currentTime !== watchdog.preReloadCurrentTime
      ) {
        watchdog.lastProgressAtMs = nowMs;
        watchdog.preReloadCurrentTime = null;
        nextState = {
          ...nextState,
          keeperRuntime: {
            ...nextState.keeperRuntime,
            playbackState: 'playing',
          },
        };
        await evaluateXpStagnation(nextState, desktopConfig, nowMs);
        return nextState;
      }
    }

    // Initial live baseline or returning from auth_blocked / offline
    const returningFromInactive =
      prevPlaybackState === 'auth_blocked' || prevPlaybackState === 'offline';
    if (
      (prevCurrentTime === null || returningFromInactive) &&
      watchdog.lastProgressAtMs === null &&
      hb.videoExists &&
      !hb.paused &&
      (watchdog.lastReloadAtMs === null || returningFromInactive)
    ) {
      watchdog.lastProgressAtMs = nowMs;
      nextState = {
        ...nextState,
        keeperRuntime: {
          ...nextState.keeperRuntime,
          playbackState: 'playing',
        },
      };
      await evaluateXpStagnation(nextState, desktopConfig, nowMs);
      return nextState;
    }

    const isAdvancing =
      hb.videoExists &&
      !hb.paused &&
      prevCurrentTime !== null &&
      hb.currentTime > prevCurrentTime;

    if (isAdvancing) {
      watchdog.lastProgressAtMs = nowMs;
      watchdog.stalledSinceMs = null;
      watchdog.softRecoverSentAtMs = null;
      watchdog.preReloadCurrentTime = null;
      watchdog.recoveryPausedUntilMs = null;
      watchdog.pauseNotified = false;

      if (watchdog.healthySinceMs === null) {
        watchdog.healthySinceMs = nowMs;
      }

      const shouldResetReloads = nowMs - watchdog.healthySinceMs >= HEALTHY_RESET_DURATION_MS;
      if (shouldResetReloads) {
        watchdog.lastReloadAtMs = null;
      }

      nextState = {
        ...nextState,
        keeperRuntime: {
          ...nextState.keeperRuntime,
          playbackState: 'playing',
          consecutiveReloads: shouldResetReloads
            ? 0
            : nextState.keeperRuntime.consecutiveReloads,
        },
      };

      await evaluateXpStagnation(nextState, desktopConfig, nowMs);
      return nextState;
    }

    // Stalled or paused on live stream
    watchdog.healthySinceMs = null;
    if (watchdog.stalledSinceMs === null) {
      watchdog.stalledSinceMs = watchdog.lastProgressAtMs ?? nowMs;
    }
    const stallAnchorMs = watchdog.lastProgressAtMs ?? watchdog.stalledSinceMs;
    const stallDurationMs = Math.max(0, nowMs - stallAnchorMs);
    const stallThresholdMs =
      Math.max(MIN_STALL_THRESHOLD_SECONDS, nextState.keeperConfig.stallThresholdSeconds) * 1000;

    if (hb.paused || !hb.videoExists || stallDurationMs >= stallThresholdMs) {
      nextState = await applyStallRecoveryStep(
        nextState,
        slug ?? nextState.keeperRuntime.activeChannelSlug,
        hb.paused,
        stallDurationMs,
        hb.currentTime,
        nowMs,
      );
    }

    await evaluateXpStagnation(nextState, desktopConfig, nowMs);
    return nextState;
  }

  async function runPoll(
    state: AppState,
    desktopConfig: DesktopConfig,
    liveMap: Record<string, ChannelLiveInfo>,
    nowMs: number,
  ): Promise<AppState> {
    const normalizedLiveChannels: Record<string, ChannelLiveInfo> = {};
    for (const [key, info] of Object.entries(liveMap)) {
      if (!info) continue;
      const slug = normalizeSlug(info.slug || key);
      if (slug) {
        normalizedLiveChannels[slug] = { ...info, slug };
      }
    }
    runtimeStatus.liveChannels = {
      ...runtimeStatus.liveChannels,
      ...normalizedLiveChannels,
    };

    if (!state.keeperConfig.enabled || state.keeperRuntime.playbackState === 'auth_blocked') {
      return state;
    }

    actions.syncKeeperConfig?.(state.keeperConfig);
    const nowIso = new Date(nowMs).toISOString();
    let nextState = state;

    if (runtimeStatus.dropsCampaigns.length > 0) {
      const dropRefresh = ingestDropsCampaignsSync(nextState, runtimeStatus.dropsCampaigns, nowMs, {
        updateScannedAt: false,
      });
      nextState = dropRefresh.nextState;
      for (const n of dropRefresh.notifications) {
        await actions.notify(n.key, n.title, n.message);
      }
    }

    const effectiveDropLiveMap =
      Object.keys(normalizedLiveChannels).length > 0
        ? normalizedLiveChannels
        : runtimeStatus.liveChannels;
    const activeDrop = resolveActiveDropCampaign(nextState, nowMs, effectiveDropLiveMap);
    const cooldownSet = getActiveCooldownSlugs(nowMs);
    const resolution = resolveTargetChannel(
      nextState.keeperConfig,
      normalizedLiveChannels,
      nextState.keeperRuntime.activeChannelSlug,
      nextState.keeperRuntime.activeSource,
      activeDrop,
      cooldownSet,
    );

    const normalizedPriority0 = normalizeSlug(nextState.keeperConfig.priorityChannels[0]);
    const prevPlaybackState = nextState.keeperRuntime.playbackState;

    if (resolution.shouldNavigate && resolution.targetSlug) {
      const targetUrl = `https://kick.com/${resolution.targetSlug}`;
      await actions.navigateWorker(targetUrl);
      await actions.setWorkerMuted(computeWorkerMuted());
      if (nextState.keeperConfig.ecoMode160p) {
        await actions.sendWorkerCommand({ type: 'APPLY_ECO_QUALITY' });
      }

      resetWatchdogTrackers();
      watchdog.channelSlug = resolution.targetSlug;
      activeLivestreamId = normalizedLiveChannels[resolution.targetSlug]?.livestreamId ?? null;

      nextState = {
        ...nextState,
        keeperRuntime: {
          ...nextState.keeperRuntime,
          activeChannelSlug: resolution.targetSlug,
          activeSource: resolution.source,
          playbackState: 'idle',
          consecutiveReloads: 0,
          lastHeartbeatAt: null,
          lastSwitchAt: nowIso,
        },
      };

      const event: HealthLogEntry['event'] =
        resolution.reason === 'category_mismatch_hop'
          ? 'category_mismatch_hop'
          : resolution.reason === 'drop_campaign_selected'
            ? 'switched_drop_campaign'
            : resolution.source === 'priority'
              ? 'switched_priority'
              : 'switched_fallback';
      const dropEndsMs = activeDrop?.endsAt ? Date.parse(activeDrop.endsAt) : NaN;
      const dropEndsLeftMins = Number.isFinite(dropEndsMs)
        ? Math.max(0, Math.round((dropEndsMs - nowMs) / 60_000))
        : null;
      const dropTimingSuffix = activeDrop
        ? `${activeDrop.categoryName || 'Drop'} • ${formatWatchMinutes(activeDrop.remainingMinutes)} left${
            dropEndsLeftMins !== null ? `, ends in ${formatWatchMinutes(dropEndsLeftMins)}` : ''
          }`
        : 'Drop';
      const detail =
        resolution.reason === 'category_mismatch_hop'
          ? `Category switched away from target; hopped to ${resolution.targetSlug}.`
          : resolution.reason === 'drop_campaign_selected'
            ? `Farming Drop "${activeDrop?.name ?? 'Drops'}" on ${resolution.targetSlug} (${dropTimingSuffix}).`
            : resolution.reason === 'priority_snapback'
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
        const episodeBucket = Math.floor(nowMs / PRIORITY_NOTIFY_BUCKET_MS);
        await actions.notify(
          `priority-live:${resolution.targetSlug}:${episodeBucket}`,
          'Priority #1 Live',
          `${resolution.targetSlug} is live — Keeper switched automatically.`,
        );
      }

      await evaluateXpStagnation(nextState, desktopConfig, nowMs);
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
      await actions.setWorkerMuted(computeWorkerMuted());
      await evaluateXpStagnation(nextState, desktopConfig, nowMs);
      return nextState;
    }

    if (
      resolution.reason === 'stay_current' &&
      resolution.targetSlug &&
      prevPlaybackState === 'offline'
    ) {
      await actions.reloadWorker();
      await actions.setWorkerMuted(computeWorkerMuted());
      if (nextState.keeperConfig.ecoMode160p) {
        await actions.sendWorkerCommand({ type: 'APPLY_ECO_QUALITY' });
      }
      resetWatchdogTrackers();
      watchdog.channelSlug = resolution.targetSlug;
      activeLivestreamId = normalizedLiveChannels[resolution.targetSlug]?.livestreamId ?? null;

      nextState = {
        ...nextState,
        keeperRuntime: {
          ...nextState.keeperRuntime,
          activeChannelSlug: resolution.targetSlug,
          activeSource: resolution.source,
          playbackState: 'idle',
          consecutiveReloads: 0,
          lastHeartbeatAt: null,
          lastSwitchAt: nowIso,
        },
      };
      nextState = addHealthEntry(
        nextState,
        resolution.source === 'priority' ? 'switched_priority' : 'switched_fallback',
        resolution.targetSlug,
        `${resolution.targetSlug} came live; reloaded Keeper worker.`,
        nowMs,
      );
      if (
        normalizedPriority0 !== null &&
        resolution.targetSlug === normalizedPriority0 &&
        nextState.uiPrefs.notifications.priorityLive
      ) {
        const episodeBucket = Math.floor(nowMs / PRIORITY_NOTIFY_BUCKET_MS);
        await actions.notify(
          `priority-live:${resolution.targetSlug}:${episodeBucket}`,
          'Priority #1 Live',
          `${resolution.targetSlug} is live — Keeper resumed stream.`,
        );
      }
      await evaluateXpStagnation(nextState, desktopConfig, nowMs);
      return nextState;
    }

    // Detect broadcast restart / stream refresh (livestreamId changed while staying on same channel)
    if (resolution.targetSlug) {
      const latestStreamId = normalizedLiveChannels[resolution.targetSlug]?.livestreamId ?? null;
      if (
        nextState.keeperConfig.hopOnStreamRefresh !== false &&
        activeLivestreamId !== null &&
        latestStreamId !== null &&
        latestStreamId !== activeLivestreamId
      ) {
        activeLivestreamId = latestStreamId;
        await actions.reloadWorker();
        await actions.setWorkerMuted(computeWorkerMuted());
        if (nextState.keeperConfig.ecoMode160p) {
          await actions.sendWorkerCommand({ type: 'APPLY_ECO_QUALITY' });
        }
        resetWatchdogTrackers();
        watchdog.channelSlug = resolution.targetSlug;
        nextState = {
          ...nextState,
          keeperRuntime: {
            ...nextState.keeperRuntime,
            activeChannelSlug: resolution.targetSlug,
            activeSource: resolution.source,
            playbackState: 'idle',
            consecutiveReloads: 0,
            lastHeartbeatAt: null,
            lastSwitchAt: nowIso,
          },
        };
        nextState = addHealthEntry(
          nextState,
          'stream_refreshed',
          resolution.targetSlug,
          `Stream broadcast restarted on ${resolution.targetSlug}; refreshed Keeper player.`,
          nowMs,
        );
        return nextState;
      }
      if (latestStreamId !== null) {
        activeLivestreamId = latestStreamId;
      }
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

    if (!runtimeStatus.isKickWindowVisible) {
      await actions.setWorkerMuted(true);
    }
    return nextState;
  }

  return {
    getSnapshot(): Promise<DesktopStateSnapshot> {
      return enqueue(async () => {
        const [appState, desktopConfig] = await Promise.all([
          store.loadAppState(),
          store.loadDesktopConfig(),
        ]);
        await refreshWorkerMemoryMb();
        return buildSnapshot(appState, desktopConfig);
      });
    },

    dispatchAction(
      action: DesktopRendererAction,
      nowMs = Date.now(),
    ): Promise<{ ok: boolean; error?: string; snapshot: DesktopStateSnapshot }> {
      return enqueue(async () => {
        const [state, desktopConfig] = await Promise.all([
          store.loadAppState(),
          store.loadDesktopConfig(),
        ]);
        const nowIso = new Date(nowMs).toISOString();

        switch (action.type) {
          case 'GET_SNAPSHOT':
          case 'SET_ACTIVE_KICK_ACCOUNT':
          case 'SET_KICK_ACCOUNT_ENABLED':
          case 'RENAME_KICK_ACCOUNT':
          case 'FOR_ACCOUNT':
          case 'PHONE_LINK_PAIR':
          case 'PHONE_LINK_UNPAIR':
          case 'PHONE_LINK_TEST':
          case 'STREAMALLY_OPEN_PAGE':
          case 'STREAMALLY_CHECK_NOW':
          case 'STREAMALLY_TEST_ALERT':
          case 'TWITCH_BROWSER_LOGIN':
          case 'TWITCH_BROWSER_LOGIN_CANCEL':
            // App-wide; the main process handles these before they reach an account.
            return { ok: true, snapshot: buildSnapshot(state, desktopConfig) };

          case 'SCAN_BADGE_RADAR': {
            await refreshWorkerMemoryMb();
            return { ok: true, snapshot: buildSnapshot(state, desktopConfig) };
          }

          case 'KEEPER_START': {
            const wasEnabled = state.keeperConfig.enabled;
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

            actions.syncKeeperConfig?.(nextState.keeperConfig);

            if (
              nextState.keeperRuntime.playbackState !== 'auth_blocked' &&
              (!wasEnabled || nextState.keeperRuntime.activeChannelSlug === null)
            ) {
              const initialUrl = initialSlug
                ? `https://kick.com/${initialSlug}`
                : 'https://kick.com/';
              await actions.navigateWorker(initialUrl);
              await actions.setWorkerMuted(computeWorkerMuted());
              if (nextState.keeperConfig.ecoMode160p && initialSlug) {
                await actions.sendWorkerCommand({ type: 'APPLY_ECO_QUALITY' });
              }
              resetWatchdogTrackers();
              watchdog.channelSlug = initialSlug;

              nextState = {
                ...nextState,
                keeperRuntime: {
                  ...nextState.keeperRuntime,
                  keeperTabId: null,
                  keeperWindowId: null,
                  activeChannelSlug: initialSlug,
                  activeSource: initialSource,
                  playbackState: 'idle',
                  consecutiveReloads: 0,
                  lastHeartbeatAt: null,
                  lastSwitchAt: nowIso,
                },
              };
            } else {
              await actions.setWorkerMuted(computeWorkerMuted());
            }

            if (!wasEnabled) {
              nextState = addHealthEntry(
                nextState,
                'started',
                nextState.keeperRuntime.activeChannelSlug,
                `Keeper started in ${desktopConfig.workerMode} mode.`,
                nowMs,
              );
            }

            const saved = await persistIfChanged(state, nextState);
            await evaluateXpStagnation(saved, desktopConfig, nowMs);
            if (!wasEnabled || runtimeStatus.activeSession === null) {
              startActiveSession(saved, nowMs);
            }
            return { ok: true, snapshot: buildSnapshot(saved, desktopConfig, nowMs) };
          }

          case 'KEEPER_STOP': {
            resetWatchdogTrackers();
            clearStagnationState(buildXpMarker(state.profileProgress));
            await actions.setWorkerMuted(true);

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
                lastHeartbeatAt: null,
              },
            };
            actions.syncKeeperConfig?.(nextState.keeperConfig);
            nextState = addHealthEntry(
              nextState,
              'stopped',
              null,
              'Keeper stopped by user.',
              nowMs,
            );
            runtimeStatus.activeSession = null;
            sessionSeenRewardIds = null;
            sessionHasSyncBaseline = false;
            const saved = await persistIfChanged(state, nextState);
            return { ok: true, snapshot: buildSnapshot(saved, desktopConfig) };
          }

          case 'KEEPER_UPDATE_CONFIG': {
            const patch = action.patch;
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
              patch.stallThresholdSeconds !== undefined &&
              Number.isFinite(patch.stallThresholdSeconds)
                ? Math.max(MIN_STALL_THRESHOLD_SECONDS, Math.floor(patch.stallThresholdSeconds))
                : state.keeperConfig.stallThresholdSeconds;
            const autoClaimDropsEnabled =
              typeof patch.autoClaimDropsEnabled === 'boolean'
                ? patch.autoClaimDropsEnabled
                : Boolean(state.keeperConfig.autoClaimDropsEnabled ?? false);
            const autoClaimCutoffHourLocal =
              patch.autoClaimCutoffHourLocal === undefined
                ? state.keeperConfig.autoClaimCutoffHourLocal
                : patch.autoClaimCutoffHourLocal === null
                  ? null
                  : Number.isFinite(patch.autoClaimCutoffHourLocal)
                    ? Math.max(0, Math.min(23, Math.floor(patch.autoClaimCutoffHourLocal)))
                    : state.keeperConfig.autoClaimCutoffHourLocal;
            const prefer247InCategory =
              typeof patch.prefer247InCategory === 'boolean'
                ? patch.prefer247InCategory
                : state.keeperConfig.prefer247InCategory;
            const categoryMatchKeywords = Array.isArray(patch.categoryMatchKeywords)
              ? (() => {
                  const seen = new Set<string>();
                  const out: string[] = [];
                  for (const raw of patch.categoryMatchKeywords) {
                    if (typeof raw !== 'string') continue;
                    const trimmed = raw.trim();
                    const lower = trimmed.toLowerCase();
                    if (trimmed && !seen.has(lower)) {
                      seen.add(lower);
                      out.push(trimmed);
                      if (out.length >= 30) break;
                    }
                  }
                  return out;
                })()
              : state.keeperConfig.categoryMatchKeywords;

            const nextConfig = {
              ...state.keeperConfig,
              ...patch,
              priorityChannels: nextPriorities,
              fallbackChannels: nextFallbacks,
              prefer247InCategory,
              categoryMatchKeywords,
              hopOnCategoryMismatch:
                typeof patch.hopOnCategoryMismatch === 'boolean'
                  ? patch.hopOnCategoryMismatch
                  : state.keeperConfig.hopOnCategoryMismatch,
              hopOnStreamRefresh:
                typeof patch.hopOnStreamRefresh === 'boolean'
                  ? patch.hopOnStreamRefresh
                  : state.keeperConfig.hopOnStreamRefresh,
              ecoMode160p:
                typeof patch.ecoMode160p === 'boolean'
                  ? patch.ecoMode160p
                  : state.keeperConfig.ecoMode160p,
              tabMute:
                typeof patch.tabMute === 'boolean'
                  ? patch.tabMute
                  : state.keeperConfig.tabMute,
              autoClaimDropsEnabled,
              pollIntervalSeconds,
              stallThresholdSeconds,
              autoClaimCutoffHourLocal,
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

            actions.syncKeeperConfig?.(nextState.keeperConfig);
            await actions.setWorkerMuted(computeWorkerMuted());
            if (
              patch.ecoMode160p === true &&
              nextConfig.enabled &&
              nextState.keeperRuntime.playbackState !== 'auth_blocked'
            ) {
              await actions.sendWorkerCommand({ type: 'APPLY_ECO_QUALITY' });
            }

            const saved = await persistIfChanged(state, nextState);
            await evaluateXpStagnation(saved, desktopConfig, nowMs);
            return { ok: true, snapshot: buildSnapshot(saved, desktopConfig) };
          }

          case 'LOG_MANUAL_REWARD': {
            const trimmedItem = action.record.itemName.trim();
            if (!trimmedItem) {
              return {
                ok: false,
                error: 'Item name is required.',
                snapshot: buildSnapshot(state, desktopConfig),
              };
            }
            const openedAt = resolveTimestampIso(action.record.openedAt, nowMs);
            const dedupeKey = buildRewardDedupeKey(action.record.caseType, trimmedItem, openedAt);
            const fullRecord: RewardUnpackRecord = {
              ...action.record,
              caseName: action.record.caseName.trim() || 'Reward Case',
              itemName: trimmedItem,
              bonusWatchMinutes:
                Number.isFinite(action.record.bonusWatchMinutes) &&
                action.record.bonusWatchMinutes > 0
                  ? Math.round(action.record.bonusWatchMinutes)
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
            const saved = await persistIfChanged(state, nextState);
            await notifier?.dispatchCycleNotifications(saved, nowMs);
            return { ok: true, snapshot: buildSnapshot(saved, desktopConfig) };
          }

          case 'UPDATE_REWARD': {
            const idx = state.rewardUnpacks.findIndex((r) => r.id === action.id);
            if (idx === -1) {
              return {
                ok: false,
                error: `Reward record "${action.id}" not found`,
                snapshot: buildSnapshot(state, desktopConfig),
              };
            }
            if (action.patch.itemName !== undefined && action.patch.itemName.trim().length === 0) {
              return {
                ok: false,
                error: 'Item name is required.',
                snapshot: buildSnapshot(state, desktopConfig),
              };
            }
            const existing = state.rewardUnpacks[idx];
            const merged: RewardUnpackRecord = {
              ...existing,
              ...action.patch,
              id: existing.id,
            };
            merged.itemName = merged.itemName.trim();
            merged.caseName = merged.caseName.trim() || existing.caseName;
            merged.bonusWatchMinutes =
              Number.isFinite(merged.bonusWatchMinutes) && merged.bonusWatchMinutes > 0
                ? Math.round(merged.bonusWatchMinutes)
                : 0;
            normalizeOptionalNotes(merged);
            merged.dedupeKey = buildRewardDedupeKey(
              merged.caseType,
              merged.itemName,
              merged.openedAt,
            );

            const nextRewards = state.rewardUnpacks.slice();
            nextRewards[idx] = merged;
            const nextState: AppState = {
              ...state,
              rewardUnpacks: nextRewards,
            };
            const saved = await persistIfChanged(state, nextState);
            return { ok: true, snapshot: buildSnapshot(saved, desktopConfig) };
          }

          case 'DELETE_REWARD': {
            const nextRewards = state.rewardUnpacks.filter((r) => r.id !== action.id);
            if (nextRewards.length === state.rewardUnpacks.length) {
              return {
                ok: false,
                error: `Reward record "${action.id}" not found`,
                snapshot: buildSnapshot(state, desktopConfig),
              };
            }
            const nextState: AppState = {
              ...state,
              rewardUnpacks: nextRewards,
            };
            const saved = await persistIfChanged(state, nextState);
            return { ok: true, snapshot: buildSnapshot(saved, desktopConfig) };
          }

          case 'AUTO_CHAT_UPDATE_CONFIG': {
            const { autoChat } = autoChatInput(state, nowMs);
            const config = normalizeAutoChatConfig({ ...autoChat.config, ...action.patch });
            if (config.enabled !== autoChat.config.enabled) {
              runtimeStatus.autoChatStatus = config.enabled ? 'Starting…' : null;
            }
            const saved = await persistIfChanged(state, {
              ...state,
              autoChat: { ...autoChat, config },
            });
            return { ok: true, snapshot: buildSnapshot(saved, desktopConfig) };
          }

          case 'AUTO_CHAT_SEND_NOW': {
            if (!autoChatRunner) {
              return {
                ok: false,
                error: 'Chat is not available.',
                snapshot: buildSnapshot(state, desktopConfig),
              };
            }
            const result = await autoChatRunner.sendNow(autoChatInput(state, nowMs));
            runtimeStatus.autoChatStatus = result.status;
            if (result.error) {
              return {
                ok: false,
                error: result.error,
                snapshot: buildSnapshot(state, desktopConfig),
              };
            }
            const saved = await persistIfChanged(state, { ...state, autoChat: result.autoChat });
            return { ok: true, snapshot: buildSnapshot(saved, desktopConfig) };
          }

          case 'AUTO_CHAT_REPLY': {
            if (!autoChatRunner) {
              return {
                ok: false,
                error: 'Chat is not available.',
                snapshot: buildSnapshot(state, desktopConfig),
              };
            }
            const result = await autoChatRunner.reply(autoChatInput(state, nowMs), {
              channelSlug: action.channelSlug,
              text: action.text,
              mentionId: action.mentionId ?? null,
            });
            if (result.error) {
              return {
                ok: false,
                error: result.error,
                snapshot: buildSnapshot(state, desktopConfig),
              };
            }
            runtimeStatus.autoChatStatus = result.status;
            const saved = await persistIfChanged(state, { ...state, autoChat: result.autoChat });
            return { ok: true, snapshot: buildSnapshot(saved, desktopConfig) };
          }

          case 'AUTO_CHAT_CLEAR_MENTIONS': {
            const { autoChat } = autoChatInput(state, nowMs);
            const saved = await persistIfChanged(state, {
              ...state,
              autoChat: { ...autoChat, runtime: { ...autoChat.runtime, mentions: [] } },
            });
            return { ok: true, snapshot: buildSnapshot(saved, desktopConfig) };
          }

          case 'AUTO_CHAT_CLEAR_LOG': {
            const { autoChat } = autoChatInput(state, nowMs);
            const saved = await persistIfChanged(state, {
              ...state,
              autoChat: { ...autoChat, runtime: { ...autoChat.runtime, log: [] } },
            });
            return { ok: true, snapshot: buildSnapshot(saved, desktopConfig) };
          }

          case 'UPDATE_UI_PREFS': {
            const patch = action.patch;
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
                      ? Math.min(
                          24,
                          Math.max(0, patch.notifications.streakWarningHoursBeforeReset),
                        )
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
            const saved = await persistIfChanged(state, nextState);
            return { ok: true, snapshot: buildSnapshot(saved, desktopConfig) };
          }

          case 'UPDATE_STREAK_PREFS': {
            if (!Number.isFinite(action.resetHourLocal)) {
              return {
                ok: false,
                error: 'resetHourLocal must be a finite number between 0 and 23.',
                snapshot: buildSnapshot(state, desktopConfig),
              };
            }
            const clampedHour = Math.max(0, Math.min(23, Math.floor(action.resetHourLocal)));
            const nextState: AppState = {
              ...state,
              streakState: {
                ...state.streakState,
                resetHourLocal: clampedHour,
              },
            };
            const saved = await persistIfChanged(state, nextState);
            return { ok: true, snapshot: buildSnapshot(saved, desktopConfig) };
          }

          case 'IMPORT_STATE': {
            const imported = importStateFromJson(action.rawJson, state, action.mode);
            if (!imported.ok) {
              return {
                ok: false,
                error: imported.error,
                snapshot: buildSnapshot(state, desktopConfig),
              };
            }
            const saved = await store.updateAppState(() => imported.state);
            if (action.mode === 'replace') {
              resetWatchdogTrackers();
              clearStagnationState(buildXpMarker(saved.profileProgress));
            } else {
              await evaluateXpStagnation(saved, desktopConfig, nowMs);
            }
            actions.syncKeeperConfig?.(saved.keeperConfig);
            await actions.setWorkerMuted(computeWorkerMuted());
            await notifier?.dispatchCycleNotifications(saved, nowMs);
            return { ok: true, snapshot: buildSnapshot(saved, desktopConfig) };
          }

          case 'UPDATE_DESKTOP_CONFIG': {
            const nextDesktopConfig = await store.saveDesktopConfig(
              normalizeDesktopConfig({
                ...desktopConfig,
                ...action.patch,
              }),
            );
            await evaluateXpStagnation(state, nextDesktopConfig, nowMs);
            return { ok: true, snapshot: buildSnapshot(state, nextDesktopConfig) };
          }

          case 'OPEN_IN_APP_LOGIN': {
            runtimeStatus.inAppLoginPending = true;
            runtimeStatus.isKickWindowVisible = true;
            let loadError: string | undefined;
            try {
              const res = await actions.setKickWindowVisible?.(true);
              if (res && typeof res === 'object' && 'loadError' in res && res.loadError) {
                loadError = res.loadError;
              }
            } catch (err) {
              loadError = err instanceof Error ? err.message : String(err);
            }
            await actions.setWorkerMuted(computeWorkerMuted());
            if (loadError) {
              return {
                ok: false,
                error: `Kick login window opened, but loading Kick failed (${loadError}). Try reloading or check your connection.`,
                snapshot: buildSnapshot(state, desktopConfig),
              };
            }
            return { ok: true, snapshot: buildSnapshot(state, desktopConfig) };
          }

          case 'TOGGLE_KICK_WINDOW': {
            const nextVisible = action.visible ?? !runtimeStatus.isKickWindowVisible;
            runtimeStatus.isKickWindowVisible = nextVisible;
            if (!nextVisible) {
              runtimeStatus.inAppLoginPending = false;
            }
            let loadError: string | undefined;
            try {
              const res = await actions.setKickWindowVisible?.(nextVisible);
              if (res && typeof res === 'object' && 'loadError' in res && res.loadError) {
                loadError = res.loadError;
              }
            } catch (err) {
              loadError = err instanceof Error ? err.message : String(err);
            }
            await actions.setWorkerMuted(computeWorkerMuted());
            if (loadError) {
              return {
                ok: false,
                error: `Kick window opened, but loading Kick failed (${loadError}). Try reloading or check your connection.`,
                snapshot: buildSnapshot(state, desktopConfig),
              };
            }
            return { ok: true, snapshot: buildSnapshot(state, desktopConfig) };
          }

          case 'SET_PREVIEW_UNMUTED': {
            runtimeStatus.isPreviewUnmuted = action.unmuted;
            await actions.setWorkerMuted(computeWorkerMuted());
            return { ok: true, snapshot: buildSnapshot(state, desktopConfig) };
          }

          case 'CLEAR_KICK_SESSION': {
            resetWatchdogTrackers();
            clearStagnationState(null);
            runtimeStatus.inAppLoginPending = false;
            await actions.clearSessionStorage?.();
            applyCookieSummary({
              hasSavedSessionCookie: false,
              savedCookieCount: 0,
              savedCookieNames: [],
            });
            const nextState: AppState = {
              ...state,
              profileProgress: null,
              keeperRuntime: {
                ...state.keeperRuntime,
                playbackState: 'idle',
                consecutiveReloads: 0,
                lastHeartbeatAt: null,
              },
            };
            const saved = await persistIfChanged(state, nextState);
            return { ok: true, snapshot: buildSnapshot(saved, desktopConfig) };
          }

          case 'IMPORT_KICK_COOKIE': {
            const trimmed = action.cookieValue.trim();
            if (!trimmed) {
              return {
                ok: false,
                error: 'Cookie value cannot be empty.',
                snapshot: buildSnapshot(state, desktopConfig),
              };
            }
            let loadError: string | undefined;
            let authWarning: string | undefined;
            try {
              const res = await actions.importKickCookie?.(trimmed);
              if (res && typeof res === 'object') {
                if ('loadError' in res && res.loadError) {
                  loadError = res.loadError;
                }
                if ('authWarning' in res && res.authWarning) {
                  authWarning = res.authWarning;
                }
              }
            } catch (err) {
              loadError = err instanceof Error ? err.message : String(err);
            }
            const refreshedSummary = await actions.getSavedCookieSummary?.();
            applyCookieSummary(refreshedSummary);

            if (loadError) {
              const savedFlag = runtimeStatus.hasSavedSessionCookie || runtimeStatus.savedCookieCount > 0;
              return {
                ok: false,
                error: savedFlag
                  ? `Session cookie saved and remembered, but Kick page load failed (${loadError}). Click "Show Kick Window" to retry.`
                  : `Failed to import cookie (${loadError}).`,
                snapshot: buildSnapshot(state, desktopConfig),
              };
            }

            let savedState = state;
            if (state.keeperRuntime.playbackState === 'auth_blocked') {
              resetWatchdogTrackers();
              savedState = await persistIfChanged(state, {
                ...state,
                keeperRuntime: {
                  ...state.keeperRuntime,
                  playbackState: 'idle',
                  consecutiveReloads: 0,
                },
              });
            }
            if (authWarning) {
              return {
                ok: false,
                error: authWarning,
                snapshot: buildSnapshot(savedState, desktopConfig),
              };
            }
            return { ok: true, snapshot: buildSnapshot(savedState, desktopConfig) };
          }

          case 'START_BROWSER_LOGIN': {
            if (!actions.startBrowserLogin) {
              return {
                ok: false,
                error: 'Browser sign-in bridge is not configured.',
                snapshot: buildSnapshot(state, desktopConfig),
              };
            }
            const nextStatus = await actions.startBrowserLogin(
              action.browser ? { browser: action.browser } : undefined,
            );
            runtimeStatus.browserAuth = { ...nextStatus };
            if (nextStatus.phase === 'error') {
              return {
                ok: false,
                error: nextStatus.message ?? 'Could not open external browser for login.',
                snapshot: buildSnapshot(state, desktopConfig),
              };
            }
            return { ok: true, snapshot: buildSnapshot(state, desktopConfig) };
          }

          case 'CANCEL_BROWSER_LOGIN': {
            actions.cancelBrowserLogin?.();
            runtimeStatus.browserAuth = { phase: 'idle' };
            return { ok: true, snapshot: buildSnapshot(state, desktopConfig) };
          }

          case 'COPY_SIGN_IN_HELP': {
            if (!actions.copySignInHelp) {
              return {
                ok: false,
                error: 'Clipboard is unavailable.',
                snapshot: buildSnapshot(state, desktopConfig),
              };
            }
            const copyRes = await actions.copySignInHelp(action.what, action.browser);
            if (!copyRes.ok) {
              return {
                ok: false,
                error: copyRes.error ?? 'Could not copy to the clipboard.',
                snapshot: buildSnapshot(state, desktopConfig),
              };
            }
            return { ok: true, snapshot: buildSnapshot(state, desktopConfig) };
          }

          case 'OPEN_EXTENSION_FOLDER': {
            if (!actions.openExtensionFolder) {
              return {
                ok: false,
                error: 'Extension folder path is unavailable.',
                snapshot: buildSnapshot(state, desktopConfig),
              };
            }
            const openRes = await actions.openExtensionFolder();
            if (!openRes.ok) {
              return {
                ok: false,
                error: openRes.error ?? 'Failed to open extension folder.',
                snapshot: buildSnapshot(state, desktopConfig),
              };
            }
            return { ok: true, snapshot: buildSnapshot(state, desktopConfig) };
          }

          case 'WATCH_CHANNEL':
          case 'WATCH_REFRESH': {
            const requested =
              action.type === 'WATCH_CHANNEL' ? action.slug : runtimeStatus.watch.slug;
            const cleaned =
              typeof requested === 'string'
                ? requested.trim().toLowerCase().replace(/^@/, '')
                : '';
            if (!cleaned) {
              runtimeStatus.watch = createIdleWatchStatus();
              return { ok: true, snapshot: buildSnapshot(state, desktopConfig) };
            }
            if (!/^[a-z0-9_-]{1,64}$/.test(cleaned)) {
              return {
                ok: false,
                error: 'Enter a valid Kick channel username (letters, numbers, _, -).',
                snapshot: buildSnapshot(state, desktopConfig),
              };
            }
            const watched = (await actions.lookupChannel?.(cleaned)) ?? null;
            const resolvedAt = new Date().toISOString();
            if (!watched) {
              runtimeStatus.watch = {
                slug: cleaned,
                playbackUrl: null,
                isLive: false,
                resolvedAt,
                error: `Could not load Kick channel "${cleaned}".`,
              };
              return {
                ok: false,
                error: `Could not load Kick channel "${cleaned}".`,
                snapshot: buildSnapshot(state, desktopConfig),
              };
            }
            runtimeStatus.liveChannels = {
              ...runtimeStatus.liveChannels,
              [watched.slug]: watched,
            };
            runtimeStatus.watch = {
              slug: watched.slug,
              playbackUrl: watched.playbackUrl ?? null,
              isLive: watched.isLive,
              displayName: watched.displayName ?? null,
              streamTitle: watched.streamTitle ?? null,
              category: watched.category ?? null,
              viewerCount: watched.viewerCount ?? null,
              chatroomId: watched.chatroomId ?? null,
              channelId: null,
              chat: [],
              resolvedAt,
              ...(watched.isLive && !watched.playbackUrl
                ? { error: 'Kick did not return a stream address for this channel.' }
                : {}),
            };
            return { ok: true, snapshot: buildSnapshot(state, desktopConfig) };
          }

          /**
           * Pull the watched channel's newest chat lines.
           *
           * Kick's live chat socket moved to an undocumented endpoint, so the
           * player polls the same chat history API that auto-chat reads. A few
           * seconds of delay is in line with the stream itself.
           */
          case 'WATCH_CHAT_REFRESH': {
            const slug = runtimeStatus.watch.slug;
            if (!slug || !actions.fetchChatChannel || !actions.fetchChatHistory) {
              return { ok: true, snapshot: buildSnapshot(state, desktopConfig) };
            }
            let channelId = runtimeStatus.watch.channelId ?? null;
            if (channelId === null) {
              const info = await actions.fetchChatChannel(slug);
              if (!info) {
                return {
                  ok: false,
                  error: `Could not load chat for "${slug}".`,
                  snapshot: buildSnapshot(state, desktopConfig),
                };
              }
              channelId = info.channelId;
              runtimeStatus.watch = {
                ...runtimeStatus.watch,
                channelId,
                chatroomId: runtimeStatus.watch.chatroomId ?? info.chatroomId,
              };
            }
            const lines = await actions.fetchChatHistory(channelId);
            // The endpoint answers newest first; chat reads top to bottom.
            const ordered = lines.slice().sort((a, b) => a.at - b.at);
            runtimeStatus.watch = {
              ...runtimeStatus.watch,
              chat: ordered
                .slice(-WATCH_CHAT_LINES)
                .map((line) => ({
                  id: line.id,
                  at: line.at,
                  sender: line.sender,
                  text: line.text,
                })),
            };
            return { ok: true, snapshot: buildSnapshot(state, desktopConfig) };
          }

          case 'LOOKUP_KICK_CHANNEL': {
            const cleaned = action.slug.trim().toLowerCase().replace(/^@/, '');
            if (!cleaned || !/^[a-z0-9_-]{1,64}$/.test(cleaned)) {
              return {
                ok: false,
                error: 'Enter a valid Kick channel username (letters, numbers, _, -).',
                snapshot: buildSnapshot(state, desktopConfig),
              };
            }
            const info = (await actions.lookupChannel?.(cleaned)) ?? null;
            if (!info) {
              return {
                ok: false,
                error: `Could not find Kick channel "${cleaned}".`,
                snapshot: buildSnapshot(state, desktopConfig),
              };
            }
            runtimeStatus.liveChannels = {
              ...runtimeStatus.liveChannels,
              [info.slug]: info,
            };
            runtimeStatus.lastChannelLookup = info;
            return { ok: true, snapshot: buildSnapshot(state, desktopConfig) };
          }

          case 'SCAN_FALLBACK_CATEGORY': {
            const targetCategory = (
              action.category ??
              state.keeperConfig.fallbackCategory ??
              ''
            ).trim();
            if (!targetCategory) {
              return {
                ok: false,
                error: 'Enter a Kick category name first.',
                snapshot: buildSnapshot(state, desktopConfig),
              };
            }
            const scanned = (await actions.scanCategoryChannels?.(targetCategory)) ?? [];
            const nextLive = { ...runtimeStatus.liveChannels };
            for (const info of scanned) {
              const slug = normalizeSlug(info?.slug);
              if (!slug) continue;
              const existing = nextLive[slug];
              nextLive[slug] = {
                ...info,
                slug,
                ...(info.isFollowed === undefined && existing?.isFollowed !== undefined
                  ? { isFollowed: existing.isFollowed }
                  : {}),
              };
            }
            runtimeStatus.liveChannels = nextLive;
            return { ok: true, snapshot: buildSnapshot(state, desktopConfig) };
          }

          case 'SCAN_DROPS_NOW': {
            if (!actions.fetchDropsCampaigns) {
              return {
                ok: false,
                error: 'Drops scanner is unavailable.',
                snapshot: buildSnapshot(state, desktopConfig),
              };
            }
            const campaigns = await actions.fetchDropsCampaigns();
            const dropIngest = ingestDropsCampaignsSync(state, campaigns, nowMs);
            for (const n of dropIngest.notifications) {
              await actions.notify(n.key, n.title, n.message);
            }
            await refreshLiveChannelsForDropsIfNeeded(runtimeStatus.dropsCampaigns);
            resolveActiveDropCampaign(dropIngest.nextState, nowMs, runtimeStatus.liveChannels);
            const saved = await persistIfChanged(state, dropIngest.nextState);
            return { ok: true, snapshot: buildSnapshot(saved, desktopConfig) };
          }

          case 'SYNC_ACCOUNT_NOW': {
            if (!actions.syncAccountAndInventory) {
              return {
                ok: false,
                error: 'Account & inventory sync is unavailable.',
                snapshot: buildSnapshot(state, desktopConfig),
              };
            }
            const currentCycleKey = computeStreakTimers(
              state.streakState,
              state.uiPrefs.notifications.streakWarningHoursBeforeReset,
              nowMs,
            ).cycleKey;
            const syncPayload = await actions.syncAccountAndInventory(currentCycleKey);
            if (
              !syncPayload.authenticated &&
              !syncPayload.profileProgress &&
              syncPayload.challenges.length === 0 &&
              syncPayload.inventoryRewards.length === 0
            ) {
              runtimeStatus.accountSync = {
                ...syncPayload.summary,
                newlyImportedRewardsCount: 0,
              };
              return {
                ok: false,
                error:
                  'Kick session is not authenticated yet. Click "Sign in via Browser" or import your session_token in Settings first.',
                snapshot: buildSnapshot(state, desktopConfig),
              };
            }

            const applied = applyAccountSyncResult(state, syncPayload, nowMs);
            await refreshLiveChannelsForDropsIfNeeded(runtimeStatus.dropsCampaigns);
            resolveActiveDropCampaign(applied.nextState, nowMs, runtimeStatus.liveChannels);
            let nextState = addHealthEntry(
              applied.nextState,
              'account_synced',
              applied.nextState.keeperRuntime.activeChannelSlug,
              `Synced ${syncPayload.username || 'account'}: ${syncPayload.summary.collectiblesOwnedCount}/${syncPayload.summary.collectiblesTotalCount ?? 0} collectibles, ${syncPayload.summary.rewardsInventoryCount} rewards, ${syncPayload.summary.claimedDropsCount} claimed drops (+${applied.newlyImportedRewardsCount} new).`,
              nowMs,
            );
            const claimRes = await runAutoClaimPass(nextState, nowMs);
            nextState = claimRes.nextState;
            const saved = await persistIfChanged(state, nextState);
            await notifier?.dispatchCycleNotifications(saved, nowMs);
            return { ok: true, snapshot: buildSnapshot(saved, desktopConfig) };
          }

          case 'DOWNLOAD_COLLECTIBLES_LIBRARY': {
            let workingState = state;
            if (actions.syncAccountAndInventory) {
              const currentCycleKey = computeStreakTimers(
                workingState.streakState,
                workingState.uiPrefs.notifications.streakWarningHoursBeforeReset,
                nowMs,
              ).cycleKey;
              const syncPayload = await actions.syncAccountAndInventory(currentCycleKey);
              if (
                syncPayload.authenticated ||
                (syncPayload.collectiblesCatalog?.length ?? 0) > 0 ||
                syncPayload.inventoryRewards.length > 0
              ) {
                workingState = applyAccountSyncResult(workingState, syncPayload, nowMs).nextState;
              }
            }

            const catalog = workingState.collectiblesCatalog ?? [];
            if (actions.syncCollectiblesCache && catalog.length > 0) {
              runtimeStatus.collectiblesCacheStats = {
                ...runtimeStatus.collectiblesCacheStats,
                syncing: true,
              };
              try {
                const cacheRes = await actions.syncCollectiblesCache(catalog);
                runtimeStatus.collectiblesAssetMap = { ...cacheRes.cachedMap };
                runtimeStatus.collectiblesCacheStats = {
                  totalWithImages: cacheRes.totalWithImages,
                  cachedCount: cacheRes.cachedCount,
                  syncing: false,
                };
              } catch (err) {
                runtimeStatus.collectiblesCacheStats = {
                  ...runtimeStatus.collectiblesCacheStats,
                  syncing: false,
                };
                const savedOnErr = await persistIfChanged(state, workingState);
                return {
                  ok: false,
                  error:
                    err instanceof Error
                      ? err.message
                      : 'Failed downloading collectibles artwork library.',
                  snapshot: buildSnapshot(savedOnErr, desktopConfig),
                };
              }
            }

            const saved = await persistIfChanged(state, workingState);
            if (catalog.length === 0) {
              return {
                ok: false,
                error:
                  'No Kick Collectibles found yet. Sign in to Kick first so Kick Tracker can download your library.',
                snapshot: buildSnapshot(saved, desktopConfig),
              };
            }
            return { ok: true, snapshot: buildSnapshot(saved, desktopConfig) };
          }

          case 'OPEN_COLLECTIBLES_PAGE': {
            if (!actions.openCollectiblesPage && !actions.setKickWindowVisible) {
              return {
                ok: false,
                error: 'Collectibles page viewer is unavailable.',
                snapshot: buildSnapshot(state, desktopConfig),
              };
            }
            runtimeStatus.isKickWindowVisible = true;
            await actions.setWorkerMuted(computeWorkerMuted());
            let loadError: string | undefined;
            if (actions.openCollectiblesPage) {
              const res = await actions.openCollectiblesPage();
              loadError = res?.loadError;
            } else {
              await actions.navigateWorker('https://kick.com/collectibles');
              await actions.setKickWindowVisible?.(true);
            }
            const nextState = addHealthEntry(
              state,
              'account_synced',
              state.keeperRuntime.activeChannelSlug,
              'Opened Kick Collectibles page for automatic library scan.',
              nowMs,
            );
            const saved = await persistIfChanged(state, nextState);
            if (loadError) {
              return {
                ok: false,
                error: `Opened Kick Collectibles window, but loading failed (${loadError}).`,
                snapshot: buildSnapshot(saved, desktopConfig),
              };
            }
            return { ok: true, snapshot: buildSnapshot(saved, desktopConfig) };
          }

          case 'CLAIM_READY_NOW': {
            if (state.keeperRuntime.playbackState === 'auth_blocked') {
              return {
                ok: false,
                error:
                  'Auth Blocked: Complete Kick login or Cloudflare verification before claiming.',
                snapshot: buildSnapshot(state, desktopConfig),
              };
            }
            let nextState = state;
            const currentCycleKey = computeStreakTimers(
              state.streakState,
              state.uiPrefs.notifications.streakWarningHoursBeforeReset,
              nowMs,
            ).cycleKey;

            if (actions.syncAccountAndInventory) {
              const syncPayload = await actions.syncAccountAndInventory(currentCycleKey);
              if (
                syncPayload.authenticated ||
                syncPayload.challenges.length > 0 ||
                syncPayload.dropsCampaigns.length > 0
              ) {
                nextState = applyAccountSyncResult(nextState, syncPayload, nowMs).nextState;
              }
            }

            const claimRes = await runAutoClaimPass(nextState, nowMs, { forceManual: true });
            nextState = claimRes.nextState;
            const saved = await persistIfChanged(state, nextState);
            await notifier?.dispatchCycleNotifications(saved, nowMs);

            if (claimRes.abortedError) {
              return {
                ok: false,
                error: claimRes.abortedError,
                snapshot: buildSnapshot(saved, desktopConfig),
              };
            }
            if (claimRes.claimedCount === 0) {
              return {
                ok: false,
                error: 'No ready cases, boxed rewards, or completed drops are available to claim right now.',
                snapshot: buildSnapshot(saved, desktopConfig),
              };
            }
            return { ok: true, snapshot: buildSnapshot(saved, desktopConfig) };
          }

          case 'CLEAR_AUTH_BLOCKED': {
            resetWatchdogTrackers();
            clearStagnationState(buildXpMarker(state.profileProgress));
            let nextState = state;
            if (state.keeperRuntime.playbackState === 'auth_blocked') {
              nextState = {
                ...state,
                keeperRuntime: {
                  ...state.keeperRuntime,
                  playbackState: 'idle',
                  consecutiveReloads: 0,
                  lastHeartbeatAt: null,
                },
              };
            }
            if (nextState.keeperConfig.enabled) {
              await actions.reloadWorker();
              await actions.setWorkerMuted(computeWorkerMuted());
            }
            const saved = await persistIfChanged(state, nextState);
            return { ok: true, snapshot: buildSnapshot(saved, desktopConfig) };
          }

          // Twitch actions are routed to the Twitch keeper in the main process.
          case 'TWITCH_START':
          case 'TWITCH_STOP':
          case 'TWITCH_UPDATE_CONFIG':
          case 'TWITCH_OPEN_LOGIN':
          case 'TWITCH_CLEAR_SESSION':
          case 'TWITCH_IMPORT_COOKIE':
          case 'TWITCH_TOGGLE_WINDOW':
          case 'TWITCH_SCAN_DROPS_NOW':
          case 'TWITCH_CLAIM_READY_NOW':
            return {
              ok: false,
              error: 'Twitch actions are handled by the Twitch keeper.',
              snapshot: buildSnapshot(state, desktopConfig),
            };
        }
      });
    },

    handleHeartbeat(
      heartbeat: DesktopPlaybackHeartbeat,
      nowMs = Date.now(),
    ): Promise<DesktopStateSnapshot> {
      return enqueue(async () => {
        const [state, desktopConfig] = await Promise.all([
          store.loadAppState(),
          store.loadDesktopConfig(),
        ]);
        const nextState = await processHeartbeat(state, desktopConfig, heartbeat, nowMs);
        const saved = await persistIfChanged(state, nextState);
        await notifier?.dispatchCycleNotifications(saved, nowMs);
        return buildSnapshot(saved, desktopConfig);
      });
    },

    handleApiTap(
      endpointPath: string,
      payload: unknown,
      capturedAt: string,
      nowMs = Date.now(),
    ): Promise<DesktopStateSnapshot> {
      return enqueue(async () => {
        const [state, desktopConfig] = await Promise.all([
          store.loadAppState(),
          store.loadDesktopConfig(),
        ]);
        const capturedAtIso = resolveTimestampIso(capturedAt, nowMs);
        const parsed = parseKickApiPayload(endpointPath, payload, capturedAtIso);
        const merged = applyDebugAndParsedUpdates(
          state,
          {
            capturedAtIso,
            channel: 'api',
            endpointOrSelector: endpointPath,
            rawPayload: payload,
            streak: parsed.streak,
            reward: parsed.reward,
          },
          nowMs,
        );
        let nextState = merged.nextState;
        const rewardJustMarkedDuplicate = merged.rewardJustMarkedDuplicate;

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

        const realApiCatalogCount = (nextState.collectiblesCatalog ?? []).filter(
          (c) => !c.id.startsWith('dom-'),
        ).length;
        if (
          /collectibles/i.test(endpointPath) &&
          !(endpointPath === '/dom/collectibles' && realApiCatalogCount >= 20)
        ) {
          const collectiblesParsed = parseCollectiblesInventoryPayload(payload, capturedAtIso);
          if (collectiblesParsed.catalog.length > 0) {
            const mergedCatalog = mergeCollectiblesCatalog(
              nextState.collectiblesCatalog ?? [],
              collectiblesParsed.catalog,
            );
            let rewardUnpacks = nextState.rewardUnpacks;
            for (const rw of collectiblesParsed.rewards) {
              rewardUnpacks = upsertRewardUnpack(rewardUnpacks, rw).records;
            }
            const backlogRewards = buildBacklogRewardsFromCatalog(
              mergedCatalog,
              rewardUnpacks,
              capturedAtIso,
            );
            for (const rw of backlogRewards) {
              rewardUnpacks = upsertRewardUnpack(rewardUnpacks, rw).records;
            }
            rewardUnpacks = rewardUnpacks.map((rec) =>
              enrichRewardWithCatalog(rec, mergedCatalog),
            );
            nextState = {
              ...nextState,
              collectiblesCatalog: mergedCatalog,
              rewardUnpacks,
            };
            const stats = computeCatalogStats(mergedCatalog, runtimeStatus.collectiblesAssetMap);
            runtimeStatus.collectiblesCacheStats = {
              ...runtimeStatus.collectiblesCacheStats,
              totalWithImages: stats.totalWithImages,
              cachedCount: stats.cachedCount,
            };
            const ownedInCatalog = mergedCatalog.filter((c) => c.unlocked).length;
            runtimeStatus.accountSync = runtimeStatus.accountSync
              ? {
                  ...runtimeStatus.accountSync,
                  syncedAt: capturedAtIso,
                  collectiblesOwnedCount: Math.max(
                    runtimeStatus.accountSync.collectiblesOwnedCount,
                    ownedInCatalog,
                  ),
                  collectiblesTotalCount: Math.max(
                    runtimeStatus.accountSync.collectiblesTotalCount ?? 0,
                    mergedCatalog.length,
                  ),
                }
              : null;
            if (actions.syncCollectiblesCache && stats.cachedCount < stats.totalWithImages) {
              void actions
                .syncCollectiblesCache(mergedCatalog)
                .then((cacheRes) => {
                  runtimeStatus.collectiblesAssetMap = { ...cacheRes.cachedMap };
                  runtimeStatus.collectiblesCacheStats = {
                    totalWithImages: cacheRes.totalWithImages,
                    cachedCount: cacheRes.cachedCount,
                    syncing: false,
                  };
                })
                .catch(() => {});
            }
          }
        }

        if (!parsed.reward && /\/v[12]\/rewards(?:\/boxed)?\/?$/i.test(endpointPath)) {
          const isBoxedEndpoint = /\/boxed\b/i.test(endpointPath);
          const rewardsParsed = parseUserRewardsInventoryPayload(payload, capturedAtIso, {
            boxed: isBoxedEndpoint,
          });
          if (rewardsParsed.rewards.length > 0 || rewardsParsed.catalog.length > 0) {
            const mergedCatalog =
              rewardsParsed.catalog.length > 0
                ? mergeCollectiblesCatalog(
                    nextState.collectiblesCatalog ?? [],
                    rewardsParsed.catalog,
                  )
                : nextState.collectiblesCatalog ?? [];
            let rewardUnpacks = nextState.rewardUnpacks;
            for (const rw of rewardsParsed.rewards) {
              const enriched = enrichRewardWithCatalog(rw, mergedCatalog);
              rewardUnpacks = upsertRewardUnpack(rewardUnpacks, enriched).records;
            }
            nextState = {
              ...nextState,
              ...(rewardsParsed.catalog.length > 0 ? { collectiblesCatalog: mergedCatalog } : {}),
              rewardUnpacks,
            };
            if (isBoxedEndpoint && rewardsParsed.boxedIds.length > 0) {
              runtimeStatus.boxedRewardIds = [...rewardsParsed.boxedIds];
            }
          }
        }

        if (/\/gamification\/challenges/i.test(endpointPath)) {
          const cycleKey = computeStreakTimers(
            nextState.streakState,
            nextState.uiPrefs.notifications.streakWarningHoursBeforeReset,
            nowMs,
          ).cycleKey;
          const challengesParsed = parseGamificationChallengesPayload(
            payload,
            capturedAtIso,
            cycleKey,
          );
          if (challengesParsed.challenges.length > 0) {
            runtimeStatus.kickChallenges = challengesParsed.challenges;
          }
          if (challengesParsed.streakPatch) {
            nextState = {
              ...nextState,
              streakState: mergeStreakUpdate(
                nextState.streakState,
                challengesParsed.streakPatch,
                nextState.uiPrefs.notifications.streakWarningHoursBeforeReset,
                nowMs,
              ),
            };
          }
          if (challengesParsed.claimedRewards.length > 0) {
            let rewardUnpacks = nextState.rewardUnpacks;
            let streakState = nextState.streakState;
            for (const rw of challengesParsed.claimedRewards) {
              const enriched = enrichRewardWithCatalog(rw, nextState.collectiblesCatalog ?? []);
              rewardUnpacks = upsertRewardUnpack(rewardUnpacks, enriched).records;
              streakState = mergeRewardClaimState({ ...nextState, streakState }, enriched, nowMs);
            }
            nextState = {
              ...nextState,
              rewardUnpacks,
              streakState,
            };
          }
        }

        if (parsed.channels && parsed.channels.length > 0) {
          const normalizedPriorities = normalizeSlugList(nextState.keeperConfig.priorityChannels);
          const nextChannelStats = { ...nextState.channelStats };
          const isSingleChannelPayload = parsed.channels.length === 1;
          const livePatch: Record<string, ChannelLiveInfo> = {};

          for (const ch of parsed.channels) {
            livePatch[ch.slug] = ch;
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

          runtimeStatus.liveChannels = {
            ...runtimeStatus.liveChannels,
            ...livePatch,
          };

          nextState = {
            ...nextState,
            channelStats: nextChannelStats,
          };
        }

        const saved = await persistIfChanged(state, nextState);
        await evaluateXpStagnation(saved, desktopConfig, nowMs);
        await notifier?.dispatchCycleNotifications(saved, nowMs);
        return buildSnapshot(saved, desktopConfig);
      });
    },

    handleDomProfile(
      snapshot: DomProfileSnapshot,
      capturedAt: string,
      nowMs = Date.now(),
    ): Promise<DesktopStateSnapshot> {
      return enqueue(async () => {
        const [state, desktopConfig] = await Promise.all([
          store.loadAppState(),
          store.loadDesktopConfig(),
        ]);
        const capturedAtIso = resolveTimestampIso(capturedAt, nowMs);
        const parsed = parseDomProfileSnapshot(snapshot, capturedAtIso);
        let nextState = applyDebugAndParsedUpdates(
          state,
          {
            capturedAtIso,
            channel: 'dom',
            endpointOrSelector: 'profile_menu',
            rawPayload: snapshot,
            streak: parsed.streak,
          },
          nowMs,
        ).nextState;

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

        const saved = await persistIfChanged(state, nextState);
        await evaluateXpStagnation(saved, desktopConfig, nowMs);
        await notifier?.dispatchCycleNotifications(saved, nowMs);
        return buildSnapshot(saved, desktopConfig);
      });
    },

    handleDomRewards(
      snapshot: DomRewardsModalSnapshot,
      capturedAt: string,
      nowMs = Date.now(),
    ): Promise<DesktopStateSnapshot> {
      return enqueue(async () => {
        const [state, desktopConfig] = await Promise.all([
          store.loadAppState(),
          store.loadDesktopConfig(),
        ]);
        const capturedAtIso = resolveTimestampIso(capturedAt, nowMs);
        const parsed = parseDomRewardsModalSnapshot(snapshot, capturedAtIso);
        let nextState = applyDebugAndParsedUpdates(
          state,
          {
            capturedAtIso,
            channel: 'dom',
            endpointOrSelector: 'rewards_modal',
            rawPayload: snapshot,
            streak: parsed.streak,
            reward: parsed.reward,
          },
          nowMs,
        ).nextState;

        const cutoffReached = isAutoClaimCutoffReached(
          nextState.keeperConfig.autoClaimCutoffHourLocal,
          nextState.streakState.resetHourLocal,
          nowMs,
        );

        if (
          snapshot.claimButtonAvailable === true &&
          nextState.keeperConfig.autoClaimEnabled === true &&
          cutoffReached &&
          nextState.keeperConfig.enabled === true &&
          nextState.keeperRuntime.playbackState !== 'auth_blocked'
        ) {
          const timers = computeStreakTimers(
            nextState.streakState,
            nextState.uiPrefs.notifications.streakWarningHoursBeforeReset,
            nowMs,
          );
          const currentCycleKey = timers.cycleKey;
          const attemptKey =
            timers.watchCaseReady && nextState.streakState.dailyClaimedForCycleKey === currentCycleKey
              ? `${currentCycleKey}:watch`
              : currentCycleKey;

          if (nextState.keeperRuntime.lastAutoClaimAttemptCycleKey !== attemptKey) {
            nextState = {
              ...nextState,
              keeperRuntime: {
                ...nextState.keeperRuntime,
                lastAutoClaimAttemptCycleKey: attemptKey,
              },
            };
            nextState = addHealthEntry(
              nextState,
              'auto_claim_attempted',
              nextState.keeperRuntime.activeChannelSlug,
              `Dispatched opt-in auto-claim for cycle ${attemptKey}.`,
              nowMs,
            );
            await actions.sendWorkerCommand({
              type: 'TRIGGER_AUTO_CLAIM',
              cycleKey: attemptKey,
            });
          }
        }

        const saved = await persistIfChanged(state, nextState);
        await notifier?.dispatchCycleNotifications(saved, nowMs);
        return buildSnapshot(saved, desktopConfig);
      });
    },

    handleAutoClaimResult(
      result: DesktopAutoClaimResult,
      nowMs = Date.now(),
    ): Promise<DesktopStateSnapshot> {
      return enqueue(async () => {
        const [state, desktopConfig] = await Promise.all([
          store.loadAppState(),
          store.loadDesktopConfig(),
        ]);
        let nextState = state;

        if (result.attempted) {
          nextState = {
            ...nextState,
            keeperRuntime: {
              ...nextState.keeperRuntime,
              lastAutoClaimAttemptCycleKey: result.cycleKey,
            },
          };
          nextState = addHealthEntry(
            nextState,
            'auto_claim_attempted',
            nextState.keeperRuntime.activeChannelSlug,
            `Auto-claim interaction completed for cycle ${result.cycleKey}.`,
            nowMs,
          );
        } else {
          const reason = result.abortedReason ?? 'unknown';
          const isUnsafeAbort =
            reason === 'auth_or_challenge_detected' ||
            reason === 'unexpected_verification_or_captcha';

          if (reason === 'auth_or_challenge_detected') {
            watchdog.lastProgressAtMs = null;
            watchdog.stalledSinceMs = null;
            watchdog.softRecoverSentAtMs = null;
            watchdog.healthySinceMs = null;
            watchdog.recoveryPausedUntilMs = null;
            watchdog.pauseNotified = false;
            watchdog.awaitingFirstPostReloadTick = false;
            clearStagnationState(null);
          }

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
            `Auto-claim aborted (${reason}) for cycle ${result.cycleKey}.`,
            nowMs,
          );

          if (isUnsafeAbort && nextState.uiPrefs.notifications.actionNeeded) {
            await actions.notify(
              `action-needed:autoclaim-abort:${result.cycleKey}`,
              'Action Needed',
              `Auto-claim paused and disabled due to ${reason}.`,
            );
          }
        }

        const saved = await persistIfChanged(state, nextState);
        return buildSnapshot(saved, desktopConfig);
      });
    },

    runPollCycle(
      liveMap: Record<string, ChannelLiveInfo>,
      nowMs = Date.now(),
    ): Promise<DesktopStateSnapshot> {
      return enqueue(async () => {
        const [state, desktopConfig] = await Promise.all([
          store.loadAppState(),
          store.loadDesktopConfig(),
        ]);
        const afterPoll = await runPoll(state, desktopConfig, liveMap, nowMs);
        const nextState = (await runAutoClaimPass(afterPoll, nowMs)).nextState;
        const saved = await persistIfChanged(state, nextState);
        await notifier?.dispatchCycleNotifications(saved, nowMs);
        return buildSnapshot(saved, desktopConfig);
      });
    },

    checkWatchdog(nowMs = Date.now()): Promise<DesktopStateSnapshot> {
      return enqueue(async () => {
        const [state, desktopConfig] = await Promise.all([
          store.loadAppState(),
          store.loadDesktopConfig(),
        ]);
        await refreshWorkerMemoryMb();

        if (!state.keeperConfig.enabled) {
          return buildSnapshot(state, desktopConfig);
        }
        if (
          state.keeperRuntime.playbackState === 'auth_blocked' ||
          state.keeperRuntime.playbackState === 'offline' ||
          state.keeperRuntime.activeChannelSlug === null
        ) {
          return buildSnapshot(state, desktopConfig);
        }

        const thresholdMs = Math.max(
          state.keeperConfig.stallThresholdSeconds * 1000,
          MIN_WATCHDOG_SILENCE_MS,
        );
        const lastHbMs = state.keeperRuntime.lastHeartbeatAt
          ? Date.parse(state.keeperRuntime.lastHeartbeatAt)
          : NaN;
        const lastSwitchMs = state.keeperRuntime.lastSwitchAt
          ? Date.parse(state.keeperRuntime.lastSwitchAt)
          : NaN;

        const baselineMs =
          Number.isFinite(lastHbMs) && Number.isFinite(lastSwitchMs)
            ? Math.max(lastHbMs, lastSwitchMs)
            : Number.isFinite(lastHbMs)
              ? lastHbMs
              : lastSwitchMs;

        if (!Number.isFinite(baselineMs)) {
          return buildSnapshot(state, desktopConfig);
        }

        const silenceMs = nowMs - baselineMs;

        if (silenceMs < thresholdMs) {
          await maybeRecycleWorker(desktopConfig, nowMs);
          await evaluateXpStagnation(state, desktopConfig, nowMs);
          return buildSnapshot(state, desktopConfig);
        }

        let nextState = state;
        if (watchdog.recoveryPausedUntilMs !== null && nowMs >= watchdog.recoveryPausedUntilMs) {
          watchdog.recoveryPausedUntilMs = null;
          watchdog.softRecoverSentAtMs = null;
          watchdog.lastReloadAtMs = null;
          watchdog.pauseNotified = false;
          nextState = {
            ...nextState,
            keeperRuntime: {
              ...nextState.keeperRuntime,
              consecutiveReloads: 0,
            },
          };
        }

        const lastKnownCt = lastHeartbeatTracker.prevCurrentTime ?? 0;
        nextState = await applyStallRecoveryStep(
          nextState,
          nextState.keeperRuntime.activeChannelSlug,
          false,
          silenceMs,
          lastKnownCt,
          nowMs,
        );

        const saved = await persistIfChanged(state, nextState);
        await evaluateXpStagnation(saved, desktopConfig, nowMs);
        return buildSnapshot(saved, desktopConfig);
      });
    },

    runAutoChat(nowMs = Date.now()): Promise<DesktopStateSnapshot | null> {
      return enqueue(async () => {
        const state = await store.loadAppState();
        if (!autoChatRunner || !state.autoChat) return null;
        const result = await autoChatRunner.tick(autoChatInput(state, nowMs));
        if (result.newMentions) pendingMentions.push(...result.newMentions);
        const sent = result.autoChat !== state.autoChat;
        // While off, leave the answer to a "send one now" click on screen.
        const status = result.status ?? runtimeStatus.autoChatStatus;
        if (!sent && status === runtimeStatus.autoChatStatus) return null;
        runtimeStatus.autoChatStatus = status;
        const saved = sent
          ? await persistIfChanged(state, { ...state, autoChat: result.autoChat })
          : state;
        return buildSnapshot(saved, await store.loadDesktopConfig());
      });
    },

    takeAutoChatMentions(): AutoChatMention[] {
      const taken = pendingMentions;
      pendingMentions = [];
      return taken;
    },

    reconcileStartup(nowMs = Date.now()): Promise<DesktopStateSnapshot> {
      return enqueue(async () => {
        const [state, desktopConfig] = await Promise.all([
          store.loadAppState(),
          store.loadDesktopConfig(),
        ]);
        resetWatchdogTrackers();
        runtimeStatus = createDefaultRuntimeStatus();
        clearStagnationState(buildXpMarker(state.profileProgress));

        await actions.setWorkerMuted(true);
        const cookieSummary = await actions.restoreSavedCookies?.();
        applyCookieSummary(cookieSummary);
        await refreshWorkerMemoryMb();

        const loadedAssetMap = (await actions.loadCollectiblesCache?.()) ?? {};
        runtimeStatus.collectiblesAssetMap = { ...loadedAssetMap };
        const initialCacheStats = computeCatalogStats(state.collectiblesCatalog, loadedAssetMap);
        runtimeStatus.collectiblesCacheStats = {
          totalWithImages: initialCacheStats.totalWithImages,
          cachedCount: initialCacheStats.cachedCount,
          syncing: false,
        };

        const nextState = clearEphemeralRuntimeState(state);
        const saved = await persistIfChanged(state, nextState);
        actions.syncKeeperConfig?.(saved.keeperConfig);
        await notifier?.dispatchCycleNotifications(saved, nowMs);
        return buildSnapshot(saved, desktopConfig);
      });
    },

    setKickWindowVisible(
      visible: boolean,
      nowMs = Date.now(),
    ): Promise<DesktopStateSnapshot> {
      return enqueue(async () => {
        const [state, desktopConfig] = await Promise.all([
          store.loadAppState(),
          store.loadDesktopConfig(),
        ]);
        runtimeStatus.isKickWindowVisible = visible;
        if (!visible) {
          runtimeStatus.inAppLoginPending = false;
        }
        try {
          await actions.setKickWindowVisible?.(visible);
        } catch {
          // Non-fatal navigation error already handled cleanly
        }
        await actions.setWorkerMuted(computeWorkerMuted());
        await evaluateXpStagnation(state, desktopConfig, nowMs);
        return buildSnapshot(state, desktopConfig);
      });
    },

    updateSavedCookieSummary(summary: SavedCookieSummary): Promise<DesktopStateSnapshot> {
      return enqueue(async () => {
        const [state, desktopConfig] = await Promise.all([
          store.loadAppState(),
          store.loadDesktopConfig(),
        ]);
        const wasLoggedIn = runtimeStatus.hasSavedSessionCookie;
        const wasInAppLogin = runtimeStatus.inAppLoginPending;
        applyCookieSummary(summary);
        let savedState = state;

        if (summary.hasSavedSessionCookie && (!wasLoggedIn || wasInAppLogin)) {
          if (state.keeperRuntime.playbackState === 'auth_blocked') {
            resetWatchdogTrackers();
            savedState = await persistIfChanged(state, {
              ...state,
              keeperRuntime: {
                ...state.keeperRuntime,
                playbackState: 'idle',
                consecutiveReloads: 0,
              },
            });
          }
          if (wasInAppLogin) {
            runtimeStatus.inAppLoginPending = false;
            runtimeStatus.isKickWindowVisible = false;
            try {
              await actions.setKickWindowVisible?.(false);
            } catch {
              // Ignore hide errors cleanly.
            }
            await actions.setWorkerMuted(computeWorkerMuted());
            runtimeStatus.browserAuth = {
              phase: 'connected',
              message:
                'Signed in inside Kick Tracker — syncing profile, drops, and reward history...',
            };
          }
        }

        return buildSnapshot(savedState, desktopConfig);
      });
    },

    updateBrowserAuthStatus(status: BrowserAuthBridgeStatus): Promise<DesktopStateSnapshot> {
      return enqueue(async () => {
        const [state, desktopConfig] = await Promise.all([
          store.loadAppState(),
          store.loadDesktopConfig(),
        ]);
        runtimeStatus.browserAuth = { ...status };
        return buildSnapshot(state, desktopConfig);
      });
    },

    updateDropsCampaigns(
      campaigns: readonly DropCampaignProgress[],
      nowMs = Date.now(),
    ): Promise<DesktopStateSnapshot> {
      return enqueue(async () => {
        const [state, desktopConfig] = await Promise.all([
          store.loadAppState(),
          store.loadDesktopConfig(),
        ]);
        const dropIngest = ingestDropsCampaignsSync(state, campaigns, nowMs);
        for (const n of dropIngest.notifications) {
          await actions.notify(n.key, n.title, n.message);
        }
        await refreshLiveChannelsForDropsIfNeeded(runtimeStatus.dropsCampaigns);
        resolveActiveDropCampaign(dropIngest.nextState, nowMs, runtimeStatus.liveChannels);
        const saved = await persistIfChanged(state, dropIngest.nextState);
        return buildSnapshot(saved, desktopConfig);
      });
    },

    syncAccountAndInventory(nowMs = Date.now()): Promise<DesktopStateSnapshot> {
      return enqueue(async () => {
        const [state, desktopConfig] = await Promise.all([
          store.loadAppState(),
          store.loadDesktopConfig(),
        ]);
        if (!actions.syncAccountAndInventory) {
          return buildSnapshot(state, desktopConfig);
        }
        const currentCycleKey = computeStreakTimers(
          state.streakState,
          state.uiPrefs.notifications.streakWarningHoursBeforeReset,
          nowMs,
        ).cycleKey;
        const syncPayload = await actions.syncAccountAndInventory(currentCycleKey);
        if (
          !syncPayload.authenticated &&
          !syncPayload.profileProgress &&
          syncPayload.challenges.length === 0 &&
          syncPayload.inventoryRewards.length === 0
        ) {
          runtimeStatus.accountSync = {
            ...syncPayload.summary,
            newlyImportedRewardsCount: 0,
          };
          return buildSnapshot(state, desktopConfig);
        }

        const applied = applyAccountSyncResult(state, syncPayload, nowMs);
        await refreshLiveChannelsForDropsIfNeeded(runtimeStatus.dropsCampaigns);
        resolveActiveDropCampaign(applied.nextState, nowMs, runtimeStatus.liveChannels);
        const claimRes = await runAutoClaimPass(applied.nextState, nowMs);
        const saved = await persistIfChanged(state, claimRes.nextState);
        await notifier?.dispatchCycleNotifications(saved, nowMs);
        return buildSnapshot(saved, desktopConfig);
      });
    },

    updateCollectiblesCacheResult(result: {
      cachedMap: Record<string, string>;
      totalWithImages: number;
      cachedCount: number;
    }): Promise<DesktopStateSnapshot> {
      return enqueue(async () => {
        const [state, desktopConfig] = await Promise.all([
          store.loadAppState(),
          store.loadDesktopConfig(),
        ]);
        runtimeStatus.collectiblesAssetMap = { ...result.cachedMap };
        runtimeStatus.collectiblesCacheStats = {
          totalWithImages: result.totalWithImages,
          cachedCount: result.cachedCount,
          syncing: false,
        };
        return buildSnapshot(state, desktopConfig);
      });
    },

    handleBrowserAuthCookies(
      cookies: readonly PersistedKickCookie[],
    ): Promise<{ ok: boolean; error?: string; username?: string; snapshot: DesktopStateSnapshot }> {
      return enqueue(async () => {
        const [state, desktopConfig] = await Promise.all([
          store.loadAppState(),
          store.loadDesktopConfig(),
        ]);
        let loadError: string | undefined;
        let authWarning: string | undefined;
        let verifiedUsername: string | null = null;
        try {
          const res = await actions.importStructuredKickCookies?.(cookies, {
            waitForReload: false,
          });
          if (res && typeof res === 'object') {
            if ('loadError' in res && res.loadError) {
              loadError = res.loadError;
            }
            if ('authWarning' in res && res.authWarning) {
              authWarning = res.authWarning;
            }
            if ('username' in res && typeof res.username === 'string' && res.username.trim()) {
              verifiedUsername = res.username.trim();
            }
          }
        } catch (err) {
          loadError = err instanceof Error ? err.message : String(err);
        }

        const refreshedSummary = await actions.getSavedCookieSummary?.();
        applyCookieSummary(refreshedSummary);

        if (loadError) {
          runtimeStatus.browserAuth = { phase: 'error', message: loadError };
          return { ok: false, error: loadError, snapshot: buildSnapshot(state, desktopConfig) };
        }

        let savedState = state;
        if (state.keeperRuntime.playbackState === 'auth_blocked') {
          resetWatchdogTrackers();
          savedState = await persistIfChanged(state, {
            ...state,
            keeperRuntime: {
              ...state.keeperRuntime,
              playbackState: 'idle',
              consecutiveReloads: 0,
            },
          });
        }

        if (authWarning) {
          runtimeStatus.browserAuth = { phase: 'error', message: authWarning };
          return { ok: false, error: authWarning, snapshot: buildSnapshot(savedState, desktopConfig) };
        }

        runtimeStatus.browserAuth = {
          phase: 'connected',
          message: verifiedUsername
            ? `Signed in as @${verifiedUsername} and saved Kick session securely.`
            : 'Signed in via browser extension and saved Kick session securely.',
        };
        return {
          ok: true,
          ...(verifiedUsername ? { username: verifiedUsername } : {}),
          snapshot: buildSnapshot(savedState, desktopConfig),
        };
      });
    },

    getRuntimeStatus(): DesktopRuntimeStatus {
      return cloneRuntimeStatus();
    },
  };
}
