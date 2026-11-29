import {
  calibrateXpRate,
  calculateNextLevelEta,
  computeStreakTimers,
  formatWatchMinutes,
  type AppState,
  type CaseType,
  type ItemCategory,
  type NextLevelEta,
  type StreakTimerSnapshot,
  type XpCalibrationResult,
} from '@kick-tracker/core';
import type { DesktopWorkerMode } from '../shared/desktopConfig.js';
import type { DesktopStateSnapshot, KickDesktopApi } from '../shared/ipc.js';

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
    label: 'Hidden (Lowest CPU)',
    shortLabel: 'Hidden (Lowest CPU)',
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
    label: 'Micro-Window (180x110)',
    shortLabel: 'Micro-Window',
    description:
      'Keeps a tiny 180x110 muted preview window active for maximum Kick heartbeat compatibility.',
  },
];

export const CASE_TYPE_OPTIONS: Array<{ value: CaseType; label: string; defaultName: string }> = [
  { value: 'daily', label: 'Daily Reward', defaultName: 'Daily Reward' },
  { value: 'watch_event', label: '3h Watch Case', defaultName: '3h Watch Case' },
  { value: 'other', label: 'Other', defaultName: 'Bonus Case' },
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
  return WORKER_MODE_OPTIONS.find((opt) => opt.value === mode)?.label ?? 'Hidden (Lowest CPU)';
}

/**
 * Derive the top status strip pill text and tone from DesktopStateSnapshot.
 */
export function deriveWorkerStatusPill(snapshot: DesktopStateSnapshot): WorkerStatusPill {
  const { keeperConfig, keeperRuntime } = snapshot.appState;
  const { playbackState, activeSource, activeChannelSlug } = keeperRuntime;

  if (playbackState === 'auth_blocked') {
    return { label: 'Auth Blocked', tone: 'danger' };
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
 * Compute Overview & Header analytics cleanly via @kick-tracker/core.
 */
export function deriveDashboardMetrics(
  state: AppState,
  nowMs = Date.now(),
): DashboardMetrics {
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
    caseProgressLabel = 'Ready!';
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
    levelSummaryText = `Lvl ${eta.currentLevel} -> ${eta.targetLevel}${pctText}${etaText}`;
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
