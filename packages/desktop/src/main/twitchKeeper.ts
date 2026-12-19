import {
  activeBadgeWatch,
  addBadgeWatchSeconds,
  BADGE_WATCH_DISCOVERY_CATEGORY,
  badgeWatchSecondsToday,
  isBadgeWatchCategory,
  BADGE_WATCH_QUESTS,
  type BadgeWatchQuest,
  createDefaultTwitchState,
  findLiveEligibleChannelsForDrop,
  MAX_HEALTH_LOG_ENTRIES,
  MAX_HEARTBEAT_CREDIT_SECONDS,
  parseTwitchGqlPayload,
  refreshDropCampaignStatuses,
  selectNextDropCampaign,
  type AppState,
  type ChannelLiveInfo,
  type ChannelStats,
  type DropCampaignProgress,
  type HealthLogEntry,
  type TwitchConfig,
  type TwitchState,
} from '@kick-tracker/core';
import type {
  ActiveSessionTelemetry,
  DesktopStateSnapshot,
  TwitchRendererAction,
  TwitchRuntimeStatus,
} from '../shared/ipc.js';
import {
  extractTwitchChannelSlugFromUrl,
  TWITCH_ORIGIN,
  type TwitchDropClaimedPayload,
  type TwitchGqlTapPayload,
  type TwitchHeartbeatPayload,
  type TwitchPointsClaimedPayload,
} from '../shared/workerIpc.js';
import type { DesktopFileStore } from './fileStore.js';
import {
  isTwitchLoginUrl,
  normalizeTwitchChannelSlug,
  type TwitchWorkerManager,
} from './twitchWorker.js';

/** How often the Drops inventory is re-read while auto drops is on. */
export const TWITCH_DROPS_RESCAN_MS = 15 * 60_000;
/** Minimum gap between probes of the same channel / category directory. */
export const TWITCH_PROBE_COOLDOWN_MS = 5 * 60_000;
/** Time spent on an inventory/directory page before returning to the stream. */
export const TWITCH_SCAN_DWELL_MS = 12_000;
export const TWITCH_CLAIM_DWELL_MS = 20_000;
/**
 * Time on the Drops inventory before falling back to `/drops/campaigns` when
 * the inventory showed no active campaign (it only lists started campaigns).
 */
export const TWITCH_INVENTORY_FALLBACK_MS = 8_000;
export const TWITCH_AUTH_BLOCKED_ERROR = 'Twitch session expired or signed out. Sign in to Twitch again.';
/** Base Channel Points granted by a bonus chest (before sub multipliers). */
export const TWITCH_BONUS_CHEST_POINTS = 50;
const CLAIM_COMMAND_DELAY_MS = 4_000;
const AUTO_CLAIM_NAV_COOLDOWN_MS = 10 * 60_000;
const PLAYING_GRACE_MS = 45_000;
const MAX_RECENT_GAINS = 8;
const MIN_POLL_INTERVAL_SECONDS = 30;
const MAX_POLL_INTERVAL_SECONDS = 600;

export type TwitchKeeperStore = Pick<DesktopFileStore, 'loadAppState' | 'updateAppState'>;

export type TwitchKeeperWorker = Pick<
  TwitchWorkerManager,
  | 'getCurrentUrl'
  | 'isWindowVisible'
  | 'isLoginPending'
  | 'hasAuthCookie'
  | 'openInAppLogin'
  | 'importAuthTokenCookie'
  | 'clearSession'
  | 'navigateToChannel'
  | 'navigateToDropsInventory'
  | 'navigateToDropsCampaigns'
  | 'navigateToUrl'
  | 'toggleWindow'
  | 'syncWorkerPrefs'
  | 'sendCommand'
  | 'stop'
>;

export interface TwitchKeeperOptions {
  store: TwitchKeeperStore;
  worker: TwitchKeeperWorker;
  /** Called after any Twitch state/status change (publish a fresh snapshot). */
  onChange?: () => void;
  notify?: (key: string, title: string, message: string) => Promise<void>;
  logDiagnostic?: (line: string) => void;
  now?: () => number;
  /** Badge quests for the daily badge watch (tests swap them). */
  badgeWatchQuests?: readonly BadgeWatchQuest[];
  /** Timer hooks (tests). */
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export interface TwitchKeeper {
  init(): Promise<void>;
  isEnabled(): boolean;
  getState(): TwitchState;
  getRuntimeStatus(): TwitchRuntimeStatus;
  attachStatus(snapshot: DesktopStateSnapshot): DesktopStateSnapshot;
  handleAction(action: TwitchRendererAction): Promise<{ ok: boolean; error?: string }>;
  handleGqlTap(data: TwitchGqlTapPayload): Promise<void>;
  handleHeartbeat(heartbeat: TwitchHeartbeatPayload): Promise<void>;
  handlePointsClaimed(data: TwitchPointsClaimedPayload): Promise<void>;
  handleDropClaimed(data: TwitchDropClaimedPayload): Promise<void>;
  handleLoginDetected(): Promise<void>;
  handleAuthCookieChanged(hasAuthCookie: boolean): void;
  handleWindowClosedByUser(): void;
  runPollTick(): Promise<void>;
  reloadFromStore(): Promise<void>;
  destroy(): void;
}

type TwitchLiveEntry = ChannelLiveInfo & { hasDropsEnabled?: boolean; checkedAt?: string };

interface SessionCounters {
  startedAtMs: number;
  baselineWatchSeconds: number;
  baselineDropsClaimed: number;
  watchSeconds: number;
  dropsClaimedGained: number;
  channelPointsGained: number;
  recentGains: string[];
}

type PollTarget =
  | { kind: 'channel'; slug: string; reason: HealthLogEntry['event'] }
  | { kind: 'discover'; url: string; key: string }
  | { kind: 'none' };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function uniqueStrings(values: unknown, map: (v: string) => string | null): string[] {
  if (!Array.isArray(values)) return [];
  const out: string[] = [];
  for (const raw of values) {
    if (typeof raw !== 'string') continue;
    const v = map(raw);
    if (v && !out.includes(v)) out.push(v);
  }
  return out;
}

/** Validate a renderer-supplied Twitch config patch, dropping invalid fields. */
export function sanitizeTwitchConfigPatch(patch: unknown): Partial<TwitchConfig> {
  if (!isRecord(patch)) return {};
  const out: Partial<TwitchConfig> = {};
  const boolKeys = [
    'enabled',
    'autoDropsEnabled',
    'autoClaimDropsEnabled',
    'autoClaimChannelPointsEnabled',
    'ecoMode160p',
    'tabMute',
    'badgeWatchEnabled',
  ] as const;
  for (const key of boolKeys) {
    if (typeof patch[key] === 'boolean') out[key] = patch[key] as boolean;
  }
  if (patch.priorityChannels !== undefined) {
    out.priorityChannels = uniqueStrings(patch.priorityChannels, normalizeTwitchChannelSlug);
  }
  const trimId = (v: string): string | null => v.trim() || null;
  if (patch.dropsExcludedCampaignIds !== undefined) {
    out.dropsExcludedCampaignIds = uniqueStrings(patch.dropsExcludedCampaignIds, trimId);
  }
  if (patch.dropsPriorityCampaignIds !== undefined) {
    out.dropsPriorityCampaignIds = uniqueStrings(patch.dropsPriorityCampaignIds, trimId);
  }
  if (patch.dropsExcludedCategories !== undefined) {
    out.dropsExcludedCategories = uniqueStrings(patch.dropsExcludedCategories, trimId);
  }
  if (patch.dropsPinnedCampaignId === null) {
    out.dropsPinnedCampaignId = null;
  } else if (typeof patch.dropsPinnedCampaignId === 'string') {
    out.dropsPinnedCampaignId = patch.dropsPinnedCampaignId.trim() || null;
  }
  if (typeof patch.pollIntervalSeconds === 'number' && Number.isFinite(patch.pollIntervalSeconds)) {
    out.pollIntervalSeconds = Math.min(
      MAX_POLL_INTERVAL_SECONDS,
      Math.max(MIN_POLL_INTERVAL_SECONDS, Math.round(patch.pollIntervalSeconds)),
    );
  }
  return out;
}

/** Find the first Channel Points balance (`communityPoints.balance`) in a GQL payload. */
export function extractTwitchChannelPointsBalance(payload: unknown, depth = 0): number | null {
  if (depth > 16 || payload === null || typeof payload !== 'object') return null;
  if (Array.isArray(payload)) {
    for (const item of payload) {
      const found = extractTwitchChannelPointsBalance(item, depth + 1);
      if (found !== null) return found;
    }
    return null;
  }
  const record = payload as Record<string, unknown>;
  const points = record.communityPoints;
  if (isRecord(points) && typeof points.balance === 'number' && Number.isFinite(points.balance)) {
    return points.balance;
  }
  for (const value of Object.values(record)) {
    if (typeof value === 'object' && value !== null) {
      const found = extractTwitchChannelPointsBalance(value, depth + 1);
      if (found !== null) return found;
    }
  }
  return null;
}

/**
 * Whether a GQL response says the viewer is signed out: a top-level
 * `data.currentUser` that is explicitly `null` in an error-free response.
 * (Failed / integrity-blocked responses carry `errors` and are ignored.)
 */
export function isTwitchLoggedOutPayload(payload: unknown): boolean {
  const responses = Array.isArray(payload) ? payload : [payload];
  return responses.some((res) => {
    if (!isRecord(res) || !isRecord(res.data)) return false;
    if (Array.isArray(res.errors) && res.errors.length > 0) return false;
    return 'currentUser' in res.data && res.data.currentUser === null;
  });
}

function rewardProgressSum(c: DropCampaignProgress): number {
  return c.rewards.reduce((sum, r) => sum + r.progressMinutes + (r.claimed ? 1e6 : 0), 0);
}

/**
 * Merge an incoming campaign over the stored one. Partial captures (e.g. a
 * channel page without per-drop `self` progress) must not wipe known progress.
 */
export function mergeTwitchCampaign(
  prev: DropCampaignProgress | undefined,
  next: DropCampaignProgress,
): DropCampaignProgress {
  if (!prev || rewardProgressSum(next) >= rewardProgressSum(prev)) return next;
  return {
    ...next,
    rewards: prev.rewards,
    progressMinutes: prev.progressMinutes,
    remainingMinutes: prev.remainingMinutes,
    allClaimed: prev.allClaimed,
    hasReadyReward: prev.hasReadyReward,
    status: prev.status === 'completed' && next.status === 'active' ? 'completed' : next.status,
  };
}

/**
 * Wrap the file store used by the Kick engine so its writes never clobber the
 * Twitch block owned by the Twitch keeper (the engine persists state it loaded
 * earlier). `withTwitchWrites` lets state imports replace `twitch` on purpose.
 */
export function createTwitchPreservingStore(
  base: DesktopFileStore,
): DesktopFileStore & { withTwitchWrites<T>(fn: () => Promise<T>): Promise<T> } {
  let passThrough = 0;
  return {
    getDataDir: () => base.getDataDir(),
    loadAppState: () => base.loadAppState(),
    loadDesktopConfig: () => base.loadDesktopConfig(),
    saveDesktopConfig: (config) => base.saveDesktopConfig(config),
    updateAppState(mutator: (prev: AppState) => AppState): Promise<AppState> {
      return base.updateAppState((prev) => {
        const next = mutator(prev);
        if (passThrough > 0) return next;
        if (prev.twitch === undefined) {
          if (next.twitch === undefined) return next;
          const withoutTwitch: AppState = { ...next };
          delete withoutTwitch.twitch;
          return withoutTwitch;
        }
        return next.twitch === prev.twitch ? next : { ...next, twitch: prev.twitch };
      });
    },
    async withTwitchWrites<T>(fn: () => Promise<T>): Promise<T> {
      passThrough += 1;
      try {
        return await fn();
      } finally {
        passThrough -= 1;
      }
    },
  };
}

/**
 * Create the Twitch keeper: owns `AppState.twitch`, drives the Twitch worker
 * (channel selection, drops inventory scans, claims), credits watch time from
 * heartbeats, ingests GQL taps and exposes {@link TwitchRuntimeStatus}.
 */
export function createTwitchKeeper(options: TwitchKeeperOptions): TwitchKeeper {
  const { store, worker } = options;
  const now = options.now ?? (() => Date.now());
  const badgeQuests = options.badgeWatchQuests ?? BADGE_WATCH_QUESTS;
  const setTimer =
    options.setTimer ??
    ((fn: () => void, ms: number): unknown => {
      const t = setTimeout(fn, ms);
      (t as { unref?: () => void }).unref?.();
      return t;
    });
  const clearTimer =
    options.clearTimer ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));

  let twitch: TwitchState = createDefaultTwitchState();
  let hasSavedSessionCookie = false;
  let liveChannels: Record<string, TwitchLiveEntry> = {};
  let activeDropCampaignId: string | null = null;
  let session: SessionCounters | null = null;
  let lastPlayingHeartbeatMs: number | null = null;
  let lastPlayingAtMs: number | null = null;
  let creditedSlugThisSwitch: string | null = null;
  const balanceByChannel = new Map<string, number>();
  const probedAt = new Map<string, number>();
  let awayUntilMs = 0;
  let returnTimer: unknown = null;
  let claimCommandTimer: unknown = null;
  let scanFallbackTimer: unknown = null;
  /** An active campaign was captured since the current drops scan started. */
  let scanSawActiveCampaign = false;
  /** Set while the user deliberately clears the session (not an auth loss). */
  let clearingSession = false;
  let lastAutoClaimNavMs = 0;
  let pollInFlight = false;

  const changed = (): void => {
    options.onChange?.();
  };

  async function persist(mutate?: (t: TwitchState) => TwitchState): Promise<void> {
    if (mutate) twitch = mutate(twitch);
    await store.updateAppState((prev) => ({ ...prev, twitch: structuredClone(twitch) }));
  }

  function log(
    event: HealthLogEntry['event'],
    channelSlug: string | null,
    detail: string,
  ): (t: TwitchState) => TwitchState {
    return (t) => {
      const entry: HealthLogEntry = { timestamp: new Date(now()).toISOString(), event, channelSlug, detail };
      const healthLog = [...t.runtime.healthLog, entry].slice(-MAX_HEALTH_LOG_ENTRIES);
      return { ...t, runtime: { ...t.runtime, healthLog } };
    };
  }

  function totalWatchSeconds(t: TwitchState): number {
    return Object.values(t.channelStats).reduce((sum, s) => sum + (s.totalWatchSeconds || 0), 0);
  }

  function startSession(): void {
    session = {
      startedAtMs: now(),
      baselineWatchSeconds: totalWatchSeconds(twitch),
      baselineDropsClaimed: twitch.runtime.dropsClaimedCount,
      watchSeconds: 0,
      dropsClaimedGained: 0,
      channelPointsGained: 0,
      recentGains: [],
    };
    balanceByChannel.clear();
    lastPlayingHeartbeatMs = null;
  }

  function pushGain(text: string): void {
    if (!session) return;
    session.recentGains = [text, ...session.recentGains].slice(0, MAX_RECENT_GAINS);
  }

  function buildSessionTelemetry(): ActiveSessionTelemetry | null {
    if (!session) return null;
    const nowMs = now();
    return {
      startedAtIso: new Date(session.startedAtMs).toISOString(),
      baselineWatchMinutes: Math.floor(session.baselineWatchSeconds / 60),
      baselineLevel: null,
      baselinePercentToNext: null,
      baselineClaimedDropsCount: session.baselineDropsClaimed,
      baselineRewardsCount: 0,
      watchMinutesGained: Math.floor(session.watchSeconds / 60),
      dropsClaimedGained: session.dropsClaimedGained,
      rewardsGained: 0,
      recentGains: [...session.recentGains],
      uptimeSeconds: Math.max(0, Math.floor((nowMs - session.startedAtMs) / 1000)),
      channelPointsGained: session.channelPointsGained,
    };
  }

  function syncWorkerPrefs(): void {
    worker.syncWorkerPrefs({
      autoClaimChannelPoints: twitch.config.autoClaimChannelPointsEnabled,
      autoClaimDrops: twitch.config.autoClaimDropsEnabled,
      ecoMode160p: twitch.config.ecoMode160p,
      tabMute: twitch.config.tabMute,
    });
  }

  function cancelScanFallback(): void {
    if (scanFallbackTimer !== null) clearTimer(scanFallbackTimer);
    scanFallbackTimer = null;
  }

  function clearTimers(): void {
    if (returnTimer !== null) clearTimer(returnTimer);
    if (claimCommandTimer !== null) clearTimer(claimCommandTimer);
    cancelScanFallback();
    returnTimer = null;
    claimCommandTimer = null;
    awayUntilMs = 0;
  }

  function isAuthBlocked(): boolean {
    return twitch.runtime.playbackState === 'auth_blocked';
  }

  /** Park the keeper in `auth_blocked` until the user signs in again (idempotent). */
  async function markAuthBlocked(detail: string): Promise<void> {
    if (isAuthBlocked()) return;
    lastPlayingHeartbeatMs = null;
    lastPlayingAtMs = null;
    cancelScanFallback();
    if (claimCommandTimer !== null) clearTimer(claimCommandTimer);
    claimCommandTimer = null;
    const notifyBucket = Math.floor(now() / (6 * 3_600_000));
    await persist((t) =>
      log('auth_blocked', t.runtime.activeChannelSlug, detail)({
        ...t,
        runtime: { ...t.runtime, playbackState: 'auth_blocked' },
      }),
    );
    options.logDiagnostic?.(`twitch-auth-blocked: ${detail}`);
    if (twitch.config.enabled && !worker.isLoginPending()) {
      void options
        .notify?.(`twitch-auth-blocked:${notifyBucket}`, 'Twitch sign-in needed', detail)
        .catch(() => {});
    }
    changed();
  }

  /** Leave `auth_blocked` once signed back in; `detail === null` skips the log entry. */
  async function clearAuthBlocked(detail: string | null): Promise<void> {
    if (!isAuthBlocked()) return;
    await persist((t) => {
      const next: TwitchState = { ...t, runtime: { ...t.runtime, playbackState: 'idle' } };
      return detail ? log('account_synced', null, detail)(next) : next;
    });
    changed();
  }

  /** After opening a drops page: did Twitch bounce us to login or drop the cookie? */
  async function detectLoggedOut(): Promise<boolean> {
    if (isTwitchLoginUrl(worker.getCurrentUrl())) return true;
    const has = await worker.hasAuthCookie().catch(() => hasSavedSessionCookie);
    hasSavedSessionCookie = has;
    return !has;
  }

  /** Leave the stream for `dwellMs` (inventory/directory), then re-run the poll. */
  function scheduleReturn(dwellMs: number): void {
    awayUntilMs = now() + dwellMs;
    if (returnTimer !== null) clearTimer(returnTimer);
    returnTimer = setTimer(() => {
      returnTimer = null;
      awayUntilMs = 0;
      if (twitch.config.enabled) {
        void runPollTick().catch(() => {});
      } else {
        worker.stop();
        changed();
      }
    }, dwellMs);
  }

  async function scanDrops(): Promise<{ ok: boolean; error?: string }> {
    // Stamp the scan up front so an empty inventory can't trigger a rescan every tick.
    const nowIso = new Date(now()).toISOString();
    await persist((t) => ({ ...t, dropsLastScannedAt: nowIso }));
    cancelScanFallback();
    scanSawActiveCampaign = false;
    const res = await worker.navigateToDropsInventory();
    scheduleReturn(TWITCH_SCAN_DWELL_MS);
    if (!res.ok) {
      changed();
      return { ok: false, error: res.error ?? 'Failed to open Twitch Drops inventory.' };
    }
    if (await detectLoggedOut()) {
      await markAuthBlocked('Twitch Drops scan found no signed-in session. Sign in to Twitch again.');
      changed();
      return { ok: false, error: TWITCH_AUTH_BLOCKED_ERROR };
    }
    // The inventory only lists campaigns already started; if it shows no active
    // campaign, look at the full campaigns directory before returning to the stream.
    scanFallbackTimer = setTimer(() => {
      scanFallbackTimer = null;
      void scanCampaignsDirectory().catch(() => {});
    }, TWITCH_INVENTORY_FALLBACK_MS);
    changed();
    return { ok: true };
  }

  async function scanCampaignsDirectory(): Promise<void> {
    if (scanSawActiveCampaign || isAuthBlocked() || !isOnDropsPage()) return;
    const res = await worker.navigateToDropsCampaigns();
    if (!res.ok) {
      options.logDiagnostic?.(`twitch-campaigns-scan-failed err=${res.error ?? 'unknown'}`);
      return;
    }
    scheduleReturn(TWITCH_SCAN_DWELL_MS);
    changed();
  }

  async function claimReadyNow(): Promise<{ ok: boolean; error?: string }> {
    if (isAuthBlocked()) return { ok: false, error: TWITCH_AUTH_BLOCKED_ERROR };
    lastAutoClaimNavMs = now();
    const res = await worker.navigateToDropsInventory();
    if (!res.ok) return { ok: false, error: res.error ?? 'Failed to open Twitch Drops inventory.' };
    if (claimCommandTimer !== null) clearTimer(claimCommandTimer);
    claimCommandTimer = setTimer(() => {
      claimCommandTimer = null;
      worker.sendCommand({ type: 'CLAIM_DROPS_NOW' });
    }, CLAIM_COMMAND_DELAY_MS);
    scheduleReturn(TWITCH_CLAIM_DWELL_MS);
    changed();
    return { ok: true };
  }

  function currentUrlSlug(): string | null {
    const url = worker.getCurrentUrl();
    return url ? extractTwitchChannelSlugFromUrl(url) : null;
  }

  function isOnDropsPage(): boolean {
    const url = worker.getCurrentUrl() ?? '';
    try {
      return new URL(url).pathname.toLowerCase().startsWith('/drops');
    } catch {
      return false;
    }
  }

  function resolveTarget(nowMs: number): PollTarget {
    const cfg = twitch.config;
    const priorities = uniqueStrings(cfg.priorityChannels, normalizeTwitchChannelSlug);
    const isFresh = (key: string): boolean => nowMs - (probedAt.get(key) ?? 0) < TWITCH_PROBE_COOLDOWN_MS;

    // Daily badge watch first: 30 minutes in a badge quest category moves every
    // free Pokémon badge and evolution forward. Afterwards, drops as usual.
    const badgeWatch = cfg.badgeWatchEnabled ? activeBadgeWatch(nowMs, badgeQuests) : null;
    if (badgeWatch && badgeWatchSecondsToday(twitch.badgeWatch, nowMs) < badgeWatch.targetSeconds) {
      const counts = (slug: string): boolean => {
        const info = liveChannels[slug];
        return info?.isLive === true && info.hasError !== true && isBadgeWatchCategory(badgeWatch, info);
      };
      const current = twitch.runtime.activeChannelSlug;
      const pick =
        (current && counts(current) ? current : null) ??
        priorities.find(counts) ??
        Object.values(liveChannels)
          .filter((info) => counts(info.slug))
          .sort((a, b) => (b.viewerCount ?? 0) - (a.viewerCount ?? 0))[0]?.slug;
      if (pick) return { kind: 'channel', slug: pick, reason: 'switched_fallback' };
      if (!isFresh('badge-watch:directory')) {
        return {
          kind: 'discover',
          key: 'badge-watch:directory',
          url: `${TWITCH_ORIGIN}/directory/category/${BADGE_WATCH_DISCOVERY_CATEGORY}`,
        };
      }
    }

    activeDropCampaignId = null;
    if (cfg.autoDropsEnabled) {
      const campaign = selectNextDropCampaign(
        twitch.dropsCampaigns,
        {
          dropsExcludedCampaignIds: cfg.dropsExcludedCampaignIds,
          dropsPinnedCampaignId: cfg.dropsPinnedCampaignId,
          dropsPriorityCampaignIds: cfg.dropsPriorityCampaignIds,
          dropsExcludedCategories: cfg.dropsExcludedCategories,
          priorityChannels: priorities,
        },
        nowMs,
        liveChannels,
      );
      if (campaign) {
        activeDropCampaignId = campaign.id;
        const eligible = findLiveEligibleChannelsForDrop(campaign, liveChannels, {
          priorityChannels: priorities,
        });
        if (eligible.length > 0) {
          const current = twitch.runtime.activeChannelSlug;
          const keep = eligible.find((ch) => ch.slug === current);
          const prioritized = eligible.find((ch) => priorities.includes(ch.slug));
          const tagged = eligible.find((ch) => (ch as TwitchLiveEntry).hasDropsEnabled === true);
          const pick = keep ?? prioritized ?? tagged ?? eligible[0];
          return { kind: 'channel', slug: pick.slug, reason: 'switched_drop_campaign' };
        }
        const allowed = uniqueStrings(campaign.eligibleChannelSlugs, normalizeTwitchChannelSlug);
        if (allowed.length > 0) {
          const probe = allowed.find((slug) => !isFresh(slug) && liveChannels[slug]?.isLive !== false);
          const fallbackProbe = probe ?? allowed.find((slug) => !isFresh(slug));
          if (fallbackProbe) {
            return { kind: 'channel', slug: fallbackProbe, reason: 'switched_drop_campaign' };
          }
        } else if (campaign.categorySlug) {
          const key = `category:${campaign.categorySlug}`;
          if (!isFresh(key)) {
            return {
              kind: 'discover',
              key,
              url: `${TWITCH_ORIGIN}/directory/category/${encodeURIComponent(campaign.categorySlug)}?filter=drops`,
            };
          }
        }
      }
    }

    const livePriority = priorities.find((slug) => liveChannels[slug]?.isLive === true);
    if (livePriority) return { kind: 'channel', slug: livePriority, reason: 'switched_priority' };

    const current = twitch.runtime.activeChannelSlug;
    if (
      current &&
      lastPlayingAtMs !== null &&
      nowMs - lastPlayingAtMs < PLAYING_GRACE_MS &&
      liveChannels[current]?.isLive !== false
    ) {
      return { kind: 'channel', slug: current, reason: 'switched_priority' };
    }

    const probe = priorities.find((slug) => !isFresh(slug) && slug !== current);
    if (probe) return { kind: 'channel', slug: probe, reason: 'switched_fallback' };
    if (cfg.autoDropsEnabled && !isFresh('directory:drops')) {
      return {
        kind: 'discover',
        key: 'directory:drops',
        url: `${TWITCH_ORIGIN}/directory?filter=drops`,
      };
    }
    return { kind: 'none' };
  }

  async function switchTo(slug: string, reason: HealthLogEntry['event']): Promise<void> {
    const sameRuntime = twitch.runtime.activeChannelSlug === slug;
    if (sameRuntime && currentUrlSlug() === slug) return;
    probedAt.set(slug, now());
    const res = await worker.navigateToChannel(slug);
    if (!res.ok) {
      options.logDiagnostic?.(`twitch-switch-failed slug=${slug} err=${res.error ?? 'unknown'}`);
      return;
    }
    lastPlayingHeartbeatMs = null;
    lastPlayingAtMs = null;
    creditedSlugThisSwitch = null;
    const nowIso = new Date(now()).toISOString();
    await persist((t) =>
      log(
        reason,
        slug,
        sameRuntime ? `Reloaded Twitch channel ${slug}` : `Switched Twitch worker to ${slug}`,
      )({
        ...t,
        runtime: { ...t.runtime, activeChannelSlug: slug, lastSwitchAt: nowIso, playbackState: 'idle' },
      }),
    );
  }

  async function runPollTick(): Promise<void> {
    if (!twitch.config.enabled || pollInFlight) return;
    const nowMs = now();
    if (awayUntilMs > nowMs) return;
    pollInFlight = true;
    try {
      const refreshed = refreshDropCampaignStatuses(twitch.dropsCampaigns, nowMs).campaigns.filter(
        (c) => c.status !== 'expired',
      );
      if (JSON.stringify(refreshed) !== JSON.stringify(twitch.dropsCampaigns)) {
        await persist((t) => ({ ...t, dropsCampaigns: refreshed }));
      }

      // Signed out / token expired: farming would earn nothing. Wait for sign-in.
      if (isAuthBlocked()) return;

      const lastScanMs = twitch.dropsLastScannedAt ? Date.parse(twitch.dropsLastScannedAt) : NaN;
      if (
        twitch.config.autoDropsEnabled &&
        hasSavedSessionCookie &&
        (!Number.isFinite(lastScanMs) || nowMs - lastScanMs > TWITCH_DROPS_RESCAN_MS)
      ) {
        await scanDrops();
        return;
      }

      const target = resolveTarget(nowMs);
      if (target.kind === 'channel') {
        await switchTo(target.slug, target.reason);
      } else if (target.kind === 'discover') {
        probedAt.set(target.key, nowMs);
        const res = await worker.navigateToUrl(target.url);
        if (res.ok) scheduleReturn(TWITCH_SCAN_DWELL_MS);
      } else if (twitch.runtime.playbackState !== 'offline') {
        await persist((t) =>
          log('offline_waiting', null, 'No live Twitch channel to watch; waiting.')({
            ...t,
            runtime: { ...t.runtime, playbackState: 'offline' },
          }),
        );
      }
    } finally {
      pollInFlight = false;
      changed();
    }
  }

  function applyConfigPatch(patch: Partial<TwitchConfig>): (t: TwitchState) => TwitchState {
    return (t) => ({ ...t, config: { ...t.config, ...patch } });
  }

  async function handleAction(action: TwitchRendererAction): Promise<{ ok: boolean; error?: string }> {
    switch (action.type) {
      case 'TWITCH_START': {
        const wasEnabled = twitch.config.enabled;
        await persist((t) => {
          const next = applyConfigPatch({ enabled: true })(t);
          return wasEnabled ? next : log('started', null, 'Twitch keeper started')(next);
        });
        if (!session) startSession();
        syncWorkerPrefs();
        changed();
        void runPollTick().catch(() => {});
        return { ok: true };
      }

      case 'TWITCH_STOP': {
        clearTimers();
        session = null;
        lastPlayingHeartbeatMs = null;
        lastPlayingAtMs = null;
        await persist((t) =>
          log('stopped', t.runtime.activeChannelSlug, 'Twitch keeper stopped')({
            ...t,
            config: { ...t.config, enabled: false },
            runtime: {
              ...t.runtime,
              activeChannelSlug: null,
              // Stopping does not fix a lost session; keep the sign-in prompt.
              playbackState: t.runtime.playbackState === 'auth_blocked' ? 'auth_blocked' : 'idle',
            },
          }),
        );
        worker.stop();
        changed();
        return { ok: true };
      }

      case 'TWITCH_UPDATE_CONFIG': {
        const patch = sanitizeTwitchConfigPatch(action.patch);
        const { enabled, ...rest } = patch;
        await persist(applyConfigPatch(rest));
        syncWorkerPrefs();
        if (enabled === true && !twitch.config.enabled) {
          return handleAction({ type: 'TWITCH_START' });
        }
        if (enabled === false && twitch.config.enabled) {
          return handleAction({ type: 'TWITCH_STOP' });
        }
        changed();
        if (twitch.config.enabled) void runPollTick().catch(() => {});
        return { ok: true };
      }

      case 'TWITCH_OPEN_LOGIN': {
        const res = await worker.openInAppLogin();
        changed();
        return res.loadError ? { ok: false, error: res.loadError } : { ok: true };
      }

      case 'TWITCH_CLEAR_SESSION': {
        // A deliberate sign-out is not an auth loss: don't raise the sign-in prompt.
        clearingSession = true;
        try {
          await worker.clearSession();
        } finally {
          clearingSession = false;
        }
        hasSavedSessionCookie = false;
        await persist((t) => ({
          ...t,
          runtime: {
            ...t.runtime,
            username: null,
            playbackState: t.runtime.playbackState === 'auth_blocked' ? 'idle' : t.runtime.playbackState,
          },
        }));
        changed();
        return { ok: true };
      }

      case 'TWITCH_IMPORT_COOKIE': {
        const raw = typeof action.cookieValue === 'string' ? action.cookieValue : '';
        const res = await worker.importAuthTokenCookie(raw);
        if (res.ok) hasSavedSessionCookie = true;
        changed();
        return res.ok ? { ok: true } : { ok: false, error: res.error ?? 'Twitch cookie import failed.' };
      }

      case 'TWITCH_TOGGLE_WINDOW': {
        const res = await worker.toggleWindow(action.visible);
        changed();
        return res.loadError ? { ok: false, error: res.loadError } : { ok: true };
      }

      case 'TWITCH_SCAN_DROPS_NOW':
        return scanDrops();

      case 'TWITCH_CLAIM_READY_NOW':
        return claimReadyNow();
    }
  }

  async function handleGqlTap(data: TwitchGqlTapPayload): Promise<void> {
    if (!data || data.payload === undefined) return;
    const capturedAt = typeof data.capturedAt === 'string' ? data.capturedAt : new Date(now()).toISOString();
    const parsed = parseTwitchGqlPayload(data.payload, capturedAt);
    let stateChanged = false;
    let next = twitch;

    if (parsed.username && parsed.username !== next.runtime.username) {
      next = { ...next, runtime: { ...next.runtime, username: parsed.username } };
      stateChanged = true;
    }

    if (parsed.liveChannels.length > 0) {
      const nextLive = { ...liveChannels };
      let channelStats = next.channelStats;
      for (const info of parsed.liveChannels) {
        nextLive[info.slug] = { ...nextLive[info.slug], ...info, checkedAt: capturedAt };
        probedAt.set(info.slug, Math.max(probedAt.get(info.slug) ?? 0, now()));
        const stats = channelStats[info.slug];
        if (info.isLive && stats) {
          channelStats = { ...channelStats, [info.slug]: { ...stats, lastSeenLiveAt: capturedAt } };
        }
      }
      liveChannels = nextLive;
      if (channelStats !== next.channelStats) {
        next = { ...next, channelStats };
        stateChanged = true;
      }
    }

    if (isOnDropsPage() && parsed.dropsCampaigns.some((c) => c.status === 'active')) {
      scanSawActiveCampaign = true;
      cancelScanFallback();
    }

    if (parsed.dropsCampaigns.length > 0) {
      const byId = new Map(next.dropsCampaigns.map((c) => [c.id, c] as const));
      for (const camp of parsed.dropsCampaigns) byId.set(camp.id, mergeTwitchCampaign(byId.get(camp.id), camp));
      next = {
        ...next,
        dropsCampaigns: [...byId.values()],
        ...(isOnDropsPage() ? { dropsLastScannedAt: capturedAt } : {}),
      };
      stateChanged = true;
    }

    const balance = extractTwitchChannelPointsBalance(data.payload);
    const slug = currentUrlSlug();
    if (balance !== null && slug) {
      const prev = balanceByChannel.get(slug);
      if (session && prev !== undefined && balance > prev) {
        session.channelPointsGained += balance - prev;
      }
      balanceByChannel.set(slug, balance);
    }

    if (stateChanged) await persist(() => next);

    // Auth signals: a viewer login means the session works; an explicit
    // `currentUser: null` while we still hold a cookie means the token expired.
    if (parsed.username) {
      await clearAuthBlocked(`Twitch session active again as ${parsed.username}`);
    } else if (hasSavedSessionCookie && isTwitchLoggedOutPayload(data.payload)) {
      await markAuthBlocked('Twitch reports this session as signed out (auth token expired). Sign in again.');
    }
    changed();

    if (
      !isAuthBlocked() &&
      twitch.config.enabled &&
      twitch.config.autoClaimDropsEnabled &&
      parsed.claimableDropInstances.length > 0 &&
      !isOnDropsPage() &&
      now() - lastAutoClaimNavMs > AUTO_CLAIM_NAV_COOLDOWN_MS
    ) {
      await persist(
        log('auto_claim_attempted', slug, `Opening Drops inventory to claim ${parsed.claimableDropInstances.length} drop(s)`),
      );
      await claimReadyNow();
    }
  }

  async function handleHeartbeat(hb: TwitchHeartbeatPayload): Promise<void> {
    if (!hb || typeof hb.url !== 'string') return;
    const parsedAt = Date.parse(hb.at);
    const nowMs = Number.isFinite(parsedAt) ? parsedAt : now();
    const nowIso = new Date(nowMs).toISOString();
    const slug = extractTwitchChannelSlugFromUrl(hb.url);
    // Signed-out viewing earns no Twitch progress; keep the auth_blocked state.
    if (!twitch.config.enabled || !slug || slug !== twitch.runtime.activeChannelSlug || isAuthBlocked()) {
      lastPlayingHeartbeatMs = null;
      return;
    }

    let credit = 0;
    // Never credit an offline channel page (trailers / past broadcasts can autoplay).
    if (hb.isPlaying && liveChannels[slug]?.isLive !== false) {
      if (lastPlayingHeartbeatMs !== null && nowMs > lastPlayingHeartbeatMs) {
        credit = Math.min(MAX_HEARTBEAT_CREDIT_SECONDS, (nowMs - lastPlayingHeartbeatMs) / 1000);
      }
      lastPlayingHeartbeatMs = nowMs;
      lastPlayingAtMs = nowMs;
    } else {
      lastPlayingHeartbeatMs = null;
    }
    const playbackState = hb.isPlaying ? 'playing' : hb.isPaused ? 'paused' : 'stalled';
    const badgeWatch = activeBadgeWatch(nowMs, badgeQuests);
    const badgeCredit = credit > 0 && badgeWatch && isBadgeWatchCategory(badgeWatch, liveChannels[slug]) ? credit : 0;
    const badgeBefore = badgeWatchSecondsToday(twitch.badgeWatch, nowMs);

    await persist((t) => {
      let channelStats = t.channelStats;
      if (credit > 0) {
        const prev: ChannelStats = channelStats[slug] ?? {
          slug,
          displayName: liveChannels[slug]?.displayName ?? slug,
          totalWatchSeconds: 0,
          sessionsCount: 0,
          lastWatchedAt: null,
          lastSeenLiveAt: null,
          isPriority: t.config.priorityChannels.includes(slug),
        };
        const newSession = creditedSlugThisSwitch !== slug;
        channelStats = {
          ...channelStats,
          [slug]: {
            ...prev,
            totalWatchSeconds: prev.totalWatchSeconds + credit,
            sessionsCount: prev.sessionsCount + (newSession ? 1 : 0),
            lastWatchedAt: nowIso,
            lastSeenLiveAt: nowIso,
          },
        };
      }
      return {
        ...t,
        channelStats,
        ...(badgeCredit > 0 ? { badgeWatch: addBadgeWatchSeconds(t.badgeWatch, badgeCredit, nowMs) } : {}),
        runtime: { ...t.runtime, playbackState, lastHeartbeatAt: nowIso },
      };
    });
    if (credit > 0) {
      creditedSlugThisSwitch = slug;
      if (session) session.watchSeconds += credit;
    }
    if (badgeWatch && badgeCredit > 0 && badgeBefore < badgeWatch.targetSeconds) {
      if (badgeWatchSecondsToday(twitch.badgeWatch, nowMs) >= badgeWatch.targetSeconds) {
        pushGain('Daily badge watch done');
      }
    }
    changed();
  }

  async function handlePointsClaimed(data: TwitchPointsClaimedPayload): Promise<void> {
    const slug = data?.channelSlug ? normalizeTwitchChannelSlug(data.channelSlug) : null;
    await persist((t) =>
      log('auto_claim_attempted', slug, 'Claimed Twitch Channel Points bonus')({
        ...t,
        runtime: { ...t.runtime, channelPointsClaimedCount: t.runtime.channelPointsClaimedCount + 1 },
      }),
    );
    // The balance itself updates over PubSub, so count the base bonus now and
    // raise the known balance so the next GQL balance read doesn't double count.
    if (session) session.channelPointsGained += TWITCH_BONUS_CHEST_POINTS;
    if (slug && balanceByChannel.has(slug)) {
      balanceByChannel.set(slug, (balanceByChannel.get(slug) ?? 0) + TWITCH_BONUS_CHEST_POINTS);
    }
    pushGain(slug ? `Channel Points bonus on ${slug}` : 'Channel Points bonus');
    changed();
  }

  async function handleDropClaimed(data: TwitchDropClaimedPayload): Promise<void> {
    const name = typeof data?.rewardName === 'string' && data.rewardName.trim() ? data.rewardName.trim() : null;
    await persist((t) =>
      log('drop_claimed', null, name ? `Claimed Twitch drop: ${name}` : 'Claimed a Twitch drop')({
        ...t,
        runtime: { ...t.runtime, dropsClaimedCount: t.runtime.dropsClaimedCount + 1 },
      }),
    );
    if (session) session.dropsClaimedGained += 1;
    pushGain(name ? `Twitch drop: ${name}` : 'Twitch drop claimed');
    void options
      .notify?.(`twitch-drop-claimed:${data?.at ?? now()}`, 'Twitch drop claimed', name ?? 'A Twitch drop was claimed.')
      .catch(() => {});
    changed();
  }

  async function reloadFromStore(): Promise<void> {
    const state = await store.loadAppState();
    twitch = state.twitch ? structuredClone(state.twitch) : createDefaultTwitchState();
    syncWorkerPrefs();
    if (twitch.config.enabled && !session) startSession();
    if (!twitch.config.enabled) {
      session = null;
      clearTimers();
      worker.stop();
    }
    changed();
  }

  function getRuntimeStatus(): TwitchRuntimeStatus {
    return {
      isWindowVisible: worker.isWindowVisible(),
      hasSavedSessionCookie,
      inAppLoginPending: worker.isLoginPending(),
      activeSession: buildSessionTelemetry(),
      liveChannels: { ...liveChannels },
      dropsCampaigns: [...twitch.dropsCampaigns],
      activeDropCampaignId,
      dropsLastScannedAt: twitch.dropsLastScannedAt,
      badgeWatch: buildBadgeWatchStatus(),
    };
  }

  function buildBadgeWatchStatus(): TwitchRuntimeStatus['badgeWatch'] {
    const nowMs = now();
    const watch = activeBadgeWatch(nowMs, badgeQuests);
    if (!watch) return null;
    return {
      enabled: twitch.config.badgeWatchEnabled,
      secondsToday: Math.floor(badgeWatchSecondsToday(twitch.badgeWatch, nowMs)),
      targetSeconds: watch.targetSeconds,
      questNames: watch.quests.map((q) => q.name),
    };
  }

  return {
    async init(): Promise<void> {
      const state = await store.loadAppState();
      twitch = state.twitch ? structuredClone(state.twitch) : createDefaultTwitchState();
      hasSavedSessionCookie = await worker.hasAuthCookie().catch(() => false);
      syncWorkerPrefs();
      if (twitch.config.enabled) startSession();
      if (isAuthBlocked() && hasSavedSessionCookie) {
        // Re-check with a fresh cookie; a GQL `currentUser: null` re-blocks if it's stale.
        await clearAuthBlocked(null);
      } else if (!hasSavedSessionCookie && twitch.runtime.username && twitch.config.enabled) {
        await markAuthBlocked('Twitch sign-in expired while Kick Tracker was closed. Sign in again.');
      }
    },

    isEnabled: () => twitch.config.enabled,

    getState: () => structuredClone(twitch),

    getRuntimeStatus,

    attachStatus(snapshot: DesktopStateSnapshot): DesktopStateSnapshot {
      // The engine's copy of `twitch` may be stale; the keeper's is authoritative.
      return {
        ...snapshot,
        appState: { ...snapshot.appState, twitch: structuredClone(twitch) },
        status: { ...snapshot.status, twitch: getRuntimeStatus() },
      };
    },

    handleAction,
    handleGqlTap,
    handleHeartbeat,
    handlePointsClaimed,
    handleDropClaimed,

    async handleLoginDetected(): Promise<void> {
      hasSavedSessionCookie = true;
      await persist((t) =>
        log('account_synced', null, 'Signed in to Twitch')({
          ...t,
          runtime: {
            ...t.runtime,
            playbackState: t.runtime.playbackState === 'auth_blocked' ? 'idle' : t.runtime.playbackState,
          },
        }),
      );
      changed();
      if (twitch.config.enabled && twitch.config.autoDropsEnabled) {
        await scanDrops();
      } else if (twitch.config.enabled) {
        void runPollTick().catch(() => {});
      }
    },

    handleAuthCookieChanged(hasAuthCookie: boolean): void {
      if (hasSavedSessionCookie === hasAuthCookie) return;
      hasSavedSessionCookie = hasAuthCookie;
      if (!hasAuthCookie && !clearingSession && !worker.isLoginPending()) {
        void markAuthBlocked('Twitch sign-in cookie was removed or expired. Sign in again.').catch(() => {});
      } else if (hasAuthCookie) {
        void clearAuthBlocked('Twitch sign-in cookie restored').catch(() => {});
      }
      changed();
    },

    handleWindowClosedByUser(): void {
      changed();
    },

    runPollTick,
    reloadFromStore,

    destroy(): void {
      clearTimers();
    },
  };
}
