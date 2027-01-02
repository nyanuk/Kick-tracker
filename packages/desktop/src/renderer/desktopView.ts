import {
  calibrateXpRate,
  calculateNextLevelEta,
  computeStreakTimers,
  formatWatchMinutes,
  inferCollectibleCatalogSource,
  planDropSchedule,
  type AppState,
  type CaseType,
  type DropSchedulePlan,
  type ItemCategory,
  type KickChallengeStatus,
  type NextLevelEta,
  type StreakTimerSnapshot,
  type XpCalibrationResult,
} from '@kick-tracker/core';
import type { DesktopWorkerMode } from '../shared/desktopConfig.js';
import type { DesktopRuntimeStatus, DesktopStateSnapshot, KickDesktopApi } from '../shared/ipc.js';

declare global {
  interface Window {
    kickDesktop?: KickDesktopApi;
  }
}

export type DesktopActionOutcome =
  | { ok: true; snapshot?: DesktopStateSnapshot }
  | { ok: false; error: string };

export type StatusTone = 'accent' | 'info' | 'danger' | 'warning' | 'muted';

export interface WorkerStatusPill {
  label: string;
  tone: StatusTone;
}

export interface DashboardMetrics {
  calibration: XpCalibrationResult;
  eta: NextLevelEta;
  streak: StreakTimerSnapshot;
  caseProgressLabel: string;
  casePercent: number;
  levelSummaryText: string;
}

export const WORKER_MODE_OPTIONS: Array<{
  value: DesktopWorkerMode;
  label: string;
  shortLabel: string;
  description: string;
}> = [
  {
    value: 'hidden',
    label: 'Hidden (lowest CPU)',
    shortLabel: 'Hidden (lowest CPU)',
    description:
      'Runs background Kick stream hidden with audio muted and aggressive background resource saver.',
  },
  {
    value: 'offscreen_1fps',
    label: 'Offscreen 1-FPS',
    shortLabel: 'Offscreen 1-FPS',
    description:
      'Paints at 1 FPS off-screen when hidden playback fails to register XP on some streams.',
  },
  {
    value: 'micro_window',
    label: 'Micro-window (180x110)',
    shortLabel: 'Micro-window',
    description:
      'Keeps a tiny 180x110 muted preview window active for maximum Kick heartbeat compatibility.',
  },
];

export const CASE_TYPE_OPTIONS: Array<{ value: CaseType; label: string; defaultName: string }> = [
  { value: 'daily', label: 'Daily reward', defaultName: 'Daily reward' },
  { value: 'watch_event', label: '3h watch case', defaultName: '3h watch case' },
  { value: 'other', label: 'Other', defaultName: 'Bonus case' },
];

export const ITEM_CATEGORY_OPTIONS: Array<{ value: ItemCategory; label: string }> = [
  { value: 'emote', label: 'Emote' },
  { value: 'badge', label: 'Badge' },
  { value: 'collectible', label: 'Collectible' },
  { value: 'prize', label: 'Prize' },
  { value: 'xp', label: 'XP' },
  { value: 'other', label: 'Other' },
];

/**
 * Resolve the sandboxed preload bridge if available in the Electron renderer.
 */
export function getKickDesktopApi(): KickDesktopApi | null {
  if (typeof window === 'undefined') {
    return null;
  }
  return window.kickDesktop ?? null;
}

/**
 * Normalize a user-supplied Kick channel slug or URL into a lowercase slug.
 */
export function cleanChannelSlug(raw: string): string {
  return raw
    .trim()
    .replace(/^(?:https?:\/\/)?(?:www\.)?kick\.com(?:\/|$)/i, '')
    .replace(/^@+/, '')
    .split(/[/?#]/)[0]
    .trim()
    .toLowerCase();
}

/** `rel` for every external `<a target="_blank">` (the main process opens it in the default browser). */
export const EXTERNAL_LINK_REL = 'noopener noreferrer';

/** True for absolute `http://` / `https://` URLs (the only ones the main process will open). */
export function isHttpUrl(url: string | null | undefined): url is string {
  return typeof url === 'string' && /^https?:\/\/[^\s]+$/i.test(url.trim());
}

/** Public Kick channel page for a slug. */
export function kickChannelUrl(slug: string): string {
  return `https://kick.com/${encodeURIComponent(slug)}`;
}

/** Public Twitch channel page for a login. */
export function twitchChannelUrl(login: string): string {
  return `https://www.twitch.tv/${encodeURIComponent(login)}`;
}

/**
 * Format fractional hours as `Xh Ym` (or `Ym` under 1 hour).
 */
export function formatDurationHm(hours: number | null): string {
  if (hours === null || !Number.isFinite(hours) || hours < 0) {
    return '--';
  }
  if (hours > 0 && hours < 1 / 60) {
    return '<1m';
  }
  const totalMinutes = Math.round(hours * 60);
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

/**
 * Format a millisecond countdown as `Xh Ym`.
 */
export function formatMsCountdown(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) {
    return '0m';
  }
  return formatDurationHm(ms / 3_600_000);
}

/**
 * Format watch seconds as `Xh Ym` or `Ym`.
 */
export function formatWatchSeconds(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return '0m';
  }
  return formatDurationHm(seconds / 3600);
}

/**
 * Format an ISO timestamp into a compact local clock time string.
 */
export function formatClockTime(iso: string | null): string {
  if (!iso) return '--:--';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '--:--';
  try {
    return new Intl.DateTimeFormat(undefined, {
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString().slice(11, 16);
  }
}

/**
 * Format an ISO timestamp into a compact month/day + clock string.
 */
export function formatDateTimeCompact(iso: string | null | undefined): string {
  if (!iso) return '--';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '--';
  try {
    return new Intl.DateTimeFormat(undefined, {
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString().slice(0, 16).replace('T', ' ');
  }
}

/**
 * Format a DesktopWorkerMode value for display in badges and banners.
 */
export function formatWorkerModeLabel(mode: DesktopWorkerMode): string {
  return WORKER_MODE_OPTIONS.find((opt) => opt.value === mode)?.label ?? 'Hidden (lowest CPU)';
}

/**
 * Derive the top status strip pill text and tone from DesktopStateSnapshot.
 */
export function deriveWorkerStatusPill(snapshot: DesktopStateSnapshot): WorkerStatusPill {
  const { keeperConfig, keeperRuntime } = snapshot.appState;
  const { playbackState, activeSource, activeChannelSlug } = keeperRuntime;

  if (playbackState === 'auth_blocked') {
    return { label: 'Sign-in needed', tone: 'danger' };
  }
  if (!keeperConfig.enabled) {
    return { label: 'Stopped', tone: 'muted' };
  }
  if (playbackState === 'paused') {
    return {
      label: activeChannelSlug ? `Paused ${activeChannelSlug}` : 'Paused',
      tone: 'warning',
    };
  }
  if (playbackState === 'stalled') {
    return {
      label: activeChannelSlug ? `Stalled ${activeChannelSlug}` : 'Stalled',
      tone: 'warning',
    };
  }
  if (playbackState === 'offline') {
    return {
      label: activeChannelSlug ? `Offline ${activeChannelSlug}` : 'Offline',
      tone: 'warning',
    };
  }
  if (activeSource === 'fallback') {
    return {
      label: activeChannelSlug ? `Fallback ${activeChannelSlug}` : 'Fallback',
      tone: 'info',
    };
  }
  if (activeSource === 'priority') {
    const normalizedSlug = activeChannelSlug ? cleanChannelSlug(activeChannelSlug) : '';
    const matchedIndex = normalizedSlug
      ? keeperConfig.priorityChannels.findIndex((slug) => cleanChannelSlug(slug) === normalizedSlug)
      : -1;
    const rank = matchedIndex >= 0 ? matchedIndex + 1 : 1;
    return {
      label: activeChannelSlug ? `Playing #${rank} ${activeChannelSlug}` : 'Playing',
      tone: 'accent',
    };
  }
  if (playbackState === 'playing') {
    return {
      label: activeChannelSlug ? `Playing ${activeChannelSlug}` : 'Playing',
      tone: 'accent',
    };
  }
  return { label: 'Idle', tone: 'muted' };
}

/**
 * Tiny identity-keyed memo: snapshots arrive as fresh objects over IPC, so
 * reference equality is a cheap and exact cache key. The header, active tab and
 * nested derivations share one computation per render instead of 3-4.
 */
function createIdentityMemo<A extends readonly unknown[], R>(
  fn: (...args: A) => R,
  maxEntries = 4,
): (...args: A) => R {
  const entries: Array<{ args: A; result: R }> = [];
  return (...args: A): R => {
    for (const entry of entries) {
      if (
        entry.args.length === args.length &&
        entry.args.every((value, idx) => Object.is(value, args[idx]))
      ) {
        return entry.result;
      }
    }
    const result = fn(...args);
    entries.unshift({ args, result });
    if (entries.length > maxEntries) entries.pop();
    return result;
  };
}

const memoDashboardMetrics = createIdentityMemo(
  (state: AppState, nowMs: number) => computeDashboardMetrics(state, nowMs),
);

/**
 * Compute Overview & Header analytics cleanly via @kick-tracker/core (memoized
 * per state object + timestamp).
 */
export function deriveDashboardMetrics(
  state: AppState,
  nowMs = Date.now(),
): DashboardMetrics {
  return memoDashboardMetrics(state, nowMs);
}

function computeDashboardMetrics(state: AppState, nowMs: number): DashboardMetrics {
  const calibration = calibrateXpRate(state.xpSamples, state.rewardUnpacks);
  const eta = calculateNextLevelEta(
    state.profileProgress,
    state.xpSamples,
    calibration,
    state.uiPrefs.dailyWatchGoalHours,
    nowMs,
  );
  const streak = computeStreakTimers(
    state.streakState,
    state.uiPrefs.notifications.streakWarningHoursBeforeReset,
    nowMs,
  );

  const watchMinutes = Math.floor(streak.watchCaseMinutesInCycle);
  const targetMinutes = streak.watchCaseTargetMinutes;
  const casePercent =
    targetMinutes > 0
      ? Math.min(100, Math.max(0, Math.round((watchMinutes / targetMinutes) * 100)))
      : 0;

  const nextResetMs = Date.parse(streak.nextResetAtIso);
  const cycleStartMs = Number.isFinite(nextResetMs) ? nextResetMs - 24 * 3_600_000 : NaN;
  const watchCaseOpenedInUnpacks =
    Number.isFinite(nextResetMs) &&
    state.rewardUnpacks.some((r) => {
      if (r.caseType !== 'watch_event' || r.id.startsWith('kick-drop:')) return false;
      const openedMs = Date.parse(r.openedAt);
      return Number.isFinite(openedMs) && openedMs >= cycleStartMs && openedMs < nextResetMs;
    });

  let caseProgressLabel: string;
  if (state.streakState.watchCaseClaimedForCycleKey === streak.cycleKey || watchCaseOpenedInUnpacks) {
    caseProgressLabel = 'Claimed';
  } else if (streak.watchCaseReady) {
    caseProgressLabel = 'Ready';
  } else {
    caseProgressLabel = `${formatWatchMinutes(watchMinutes)} / ${formatWatchMinutes(targetMinutes)}`;
  }

  let levelSummaryText = 'Lvl --';
  if (state.profileProgress !== null) {
    const pctText =
      eta.percentComplete !== null ? ` (${Math.round(eta.percentComplete)}%)` : '';
    const etaText =
      eta.hoursRemaining !== null
        ? ` • ${eta.isEstimate ? '~' : ''}${formatDurationHm(eta.hoursRemaining)}`
        : '';
    levelSummaryText = `Lvl ${eta.currentLevel} → ${eta.targetLevel}${pctText}${etaText}`;
  }

  return {
    calibration,
    eta,
    streak,
    caseProgressLabel,
    casePercent,
    levelSummaryText,
  };
}

export interface WatchCaseCalculation {
  name: string;
  watchedMinutes: number;
  targetMinutes: number;
  remainingMinutes: number;
  percent: number;
  etaFinishIso: string | null;
  msUntilReset: number;
  achievableBeforeReset: boolean;
  slackMinutes: number;
  claimed: boolean;
  ready: boolean;
}

export interface ChallengeCalculation {
  challenge: KickChallengeStatus;
  remainingMinutes: number;
  percent: number;
  etaFinishIso: string | null;
  msUntilEnd: number | null;
  achievable: boolean;
}

export interface BadgeEmoteCounts {
  dailyBadgesOwned: number;
  dailyBadgesTotal: number;
  dailyEmotesOwned: number;
  dailyEmotesTotal: number;
  dropBadgesOwned: number;
  dropEmotesOwned: number;
  activeDropBadgesRemaining: number;
  activeDropEmotesRemaining: number;
  activeDropOtherRemaining: number;
  upcomingDropBadges: number;
  upcomingDropEmotes: number;
}

export interface WatchTimeRewardCalculations {
  dropPlan: DropSchedulePlan;
  watchCase: WatchCaseCalculation;
  activeChallenges: ChallengeCalculation[];
  badgeEmoteCounts: BadgeEmoteCounts;
}

/**
 * Format integer/fractional minutes compactly (`Xm`, `Xh Ym`, or `Xd Yh`).
 */
export function formatMinutesCompact(minutes: number | null | undefined): string {
  if (minutes === null || minutes === undefined || !Number.isFinite(minutes)) {
    return '--';
  }
  const rounded = Math.max(0, Math.round(minutes));
  return formatWatchMinutes(rounded);
}

/**
 * Format schedule slack/buffer minutes (`+Xh Ym buffer`, `Tight (0m)`, or `-Xh Ym short`).
 */
export function formatSlackLabel(slackMinutes: number | null | undefined): string {
  if (slackMinutes === null || slackMinutes === undefined || !Number.isFinite(slackMinutes)) {
    return 'No deadline';
  }
  const rounded = Math.round(slackMinutes);
  if (rounded > 0) {
    return `+${formatWatchMinutes(rounded)} buffer`;
  }
  if (rounded === 0) {
    return 'Exact fit (0m)';
  }
  return `${formatWatchMinutes(Math.abs(rounded))} short`;
}

const memoWatchTimeRewardCalculations = createIdentityMemo(
  (state: AppState, status: DesktopRuntimeStatus | undefined, nowMs: number) =>
    computeWatchTimeRewardCalculations(state, status, nowMs),
);

/**
 * Compute watch-time & badges/emotes calculations across Kick Drops, 3h Watch Case,
 * active Kick Challenges, and the user's Collectibles inventory (memoized per
 * state/status object + timestamp).
 */
export function deriveWatchTimeRewardCalculations(
  state: AppState,
  status?: DesktopRuntimeStatus,
  nowMs = Date.now(),
): WatchTimeRewardCalculations {
  return memoWatchTimeRewardCalculations(state, status, nowMs);
}

function computeWatchTimeRewardCalculations(
  state: AppState,
  status: DesktopRuntimeStatus | undefined,
  nowMs: number,
): WatchTimeRewardCalculations {
  const dropPlan = planDropSchedule(
    status?.dropsCampaigns ?? [],
    state.keeperConfig,
    nowMs,
    status?.liveChannels,
  );
  const streak = computeStreakTimers(
    state.streakState,
    state.uiPrefs.notifications.streakWarningHoursBeforeReset,
    nowMs,
  );

  const watchedMinutes = Math.max(0, Math.floor(streak.watchCaseMinutesInCycle));
  const targetMinutes = Math.max(1, streak.watchCaseTargetMinutes || 180);
  const remainingMinutes = Math.max(0, targetMinutes - watchedMinutes);
  const percent = Math.min(100, Math.max(0, Math.round((watchedMinutes / targetMinutes) * 100)));
  const claimed = state.streakState.watchCaseClaimedForCycleKey === streak.cycleKey;
  const ready = !claimed && streak.watchCaseReady;
  const etaFinishIso =
    !claimed && !ready && remainingMinutes > 0
      ? new Date(nowMs + remainingMinutes * 60_000).toISOString()
      : null;
  const msUntilReset = Math.max(0, streak.msUntilReset);
  const minutesUntilReset = Math.floor(msUntilReset / 60_000);
  const slackMinutes = minutesUntilReset - remainingMinutes;
  const achievableBeforeReset = claimed || ready || slackMinutes >= 0;

  const watchCase: WatchCaseCalculation = {
    name: state.streakState.watchCaseName || '3h watch case',
    watchedMinutes,
    targetMinutes,
    remainingMinutes,
    percent,
    etaFinishIso,
    msUntilReset,
    achievableBeforeReset,
    slackMinutes,
    claimed,
    ready,
  };

  const activeChallenges: ChallengeCalculation[] = (status?.kickChallenges ?? [])
    .filter((ch) => ch.targetMinutes !== null && ch.targetMinutes > 0)
    .map((ch) => {
      const target = Math.max(1, ch.targetMinutes ?? 1);
      const prog = Math.max(0, ch.progressMinutes ?? 0);
      const rem = ch.status === 'claimed' || ch.status === 'claimable' ? 0 : Math.max(0, target - prog);
      const pct = Math.min(100, Math.max(0, Math.round((prog / target) * 100)));
      const endIso = ch.eventEndsAtIso ?? ch.resetsAtIso;
      const endMs = endIso ? Date.parse(endIso) : NaN;
      const msUntilEnd = Number.isFinite(endMs) ? Math.max(0, endMs - nowMs) : null;
      const etaIso = rem > 0 ? new Date(nowMs + rem * 60_000).toISOString() : null;
      const achievable =
        rem === 0 || msUntilEnd === null || msUntilEnd >= rem * 60_000;
      return {
        challenge: ch,
        remainingMinutes: rem,
        percent: pct,
        etaFinishIso: etaIso,
        msUntilEnd,
        achievable,
      };
    });

  const rawCatalog = state.collectiblesCatalog ?? [];
  const hasReal = rawCatalog.some((c) => !c.id.startsWith('dom-'));
  const cleanCatalog = hasReal ? rawCatalog.filter((c) => !c.id.startsWith('dom-')) : rawCatalog;

  let dailyBadgesOwned = 0;
  let dailyBadgesTotal = 0;
  let dailyEmotesOwned = 0;
  let dailyEmotesTotal = 0;
  let dropBadgesOwned = 0;
  let dropEmotesOwned = 0;

  for (const item of cleanCatalog) {
    const source = inferCollectibleCatalogSource(item);
    if (source === 'drops') {
      if (item.unlocked && item.itemCategory === 'badge') dropBadgesOwned += 1;
      if (item.unlocked && item.itemCategory === 'emote') dropEmotesOwned += 1;
    } else {
      if (item.itemCategory === 'badge') {
        dailyBadgesTotal += 1;
        if (item.unlocked) dailyBadgesOwned += 1;
      } else if (item.itemCategory === 'emote') {
        dailyEmotesTotal += 1;
        if (item.unlocked) dailyEmotesOwned += 1;
      }
    }
  }

  let upcomingDropBadges = 0;
  let upcomingDropEmotes = 0;
  for (const entry of dropPlan.entries) {
    if (entry.state !== 'upcoming') continue;
    for (const rew of entry.campaign.rewards) {
      if (rew.itemCategory === 'badge') upcomingDropBadges += 1;
      else if (rew.itemCategory === 'emote') upcomingDropEmotes += 1;
    }
  }

  return {
    dropPlan,
    watchCase,
    activeChallenges,
    badgeEmoteCounts: {
      dailyBadgesOwned,
      dailyBadgesTotal,
      dailyEmotesOwned,
      dailyEmotesTotal,
      dropBadgesOwned,
      dropEmotesOwned,
      activeDropBadgesRemaining: dropPlan.totals.activeBadgesRemaining,
      activeDropEmotesRemaining: dropPlan.totals.activeEmotesRemaining,
      activeDropOtherRemaining: dropPlan.totals.activeOtherRemaining,
      upcomingDropBadges,
      upcomingDropEmotes,
    },
  };
}

/** "4 min ago", "2 h ago", or a short date for older lines. */
export function formatAgo(iso: string, nowMs: number): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '--';
  const diff = Math.max(0, nowMs - ms);
  if (diff < 45_000) return 'just now';
  const minutes = Math.round(diff / 60_000);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return formatDateTimeCompact(iso);
}

export const AUTO_CHAT_SOURCE_LABEL: Record<string, string> = { copycat: 'copied', reply: 'your reply' };
