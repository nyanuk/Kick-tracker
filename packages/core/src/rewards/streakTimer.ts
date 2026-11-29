import type { StreakState } from '../storage/schema.js';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const DEFAULT_RESET_HOUR = 1;
const DEFAULT_WATCH_CASE_TARGET_MINUTES = 180;

export interface StreakTimerSnapshot {
  cycleKey: string;
  nextResetAtIso: string;
  msUntilReset: number;
  dailyClaimedInCurrentCycle: boolean;
  streakWarningActive: boolean;
  watchCaseMinutesInCycle: number;
  watchCaseTargetMinutes: number;
  watchCaseReady: boolean;
}

function resolveCycleBounds(streak: StreakState, nowMs: number): {
  cycleStartMs: number;
  nextResetMs: number;
} {
  const parsedResetMs = streak.dailyResetAtIso ? Date.parse(streak.dailyResetAtIso) : NaN;

  if (Number.isFinite(parsedResetMs)) {
    let nextResetMs = parsedResetMs;
    if (nowMs >= parsedResetMs) {
      const steps = Math.floor((nowMs - parsedResetMs) / DAY_MS) + 1;
      nextResetMs = parsedResetMs + steps * DAY_MS;
    }
    return {
      cycleStartMs: nextResetMs - DAY_MS,
      nextResetMs,
    };
  }

  const resetHour = Number.isFinite(streak.resetHourLocal)
    ? Math.max(0, Math.min(23, Math.floor(streak.resetHourLocal)))
    : DEFAULT_RESET_HOUR;

  const candidate = new Date(nowMs);
  candidate.setUTCHours(resetHour, 0, 0, 0);
  let nextResetMs = candidate.getTime();
  if (nextResetMs <= nowMs) {
    nextResetMs += DAY_MS;
  }

  return {
    cycleStartMs: nextResetMs - DAY_MS,
    nextResetMs,
  };
}

/**
 * Compute daily reset rollover, cycle key, streak warning state, and 3h watch-case
 * cycle readiness from a persisted `StreakState` and explicit `nowMs`.
 */
export function computeStreakTimers(
  streak: StreakState,
  warningHoursBeforeReset: number,
  nowMs: number,
): StreakTimerSnapshot {
  const { cycleStartMs, nextResetMs } = resolveCycleBounds(streak, nowMs);
  const cycleKey = new Date(cycleStartMs).toISOString().slice(0, 10);
  const nextResetAtIso = new Date(nextResetMs).toISOString();
  const msUntilReset = Math.max(0, nextResetMs - nowMs);

  const dailyClaimedInCurrentCycle = streak.dailyClaimedForCycleKey === cycleKey;
  const warningMs =
    Number.isFinite(warningHoursBeforeReset) && warningHoursBeforeReset > 0
      ? warningHoursBeforeReset * HOUR_MS
      : 0;
  const streakWarningActive =
    !dailyClaimedInCurrentCycle && warningMs > 0 && msUntilReset > 0 && msUntilReset <= warningMs;

  const updatedMs = streak.updatedAt ? Date.parse(streak.updatedAt) : NaN;
  const hasWatchCaseCycleKey =
    typeof streak.watchCaseCycleKey === 'string' && streak.watchCaseCycleKey.length > 0;
  const isProgressFromEarlierCycle = hasWatchCaseCycleKey
    ? streak.watchCaseCycleKey !== cycleKey
    : Number.isFinite(updatedMs) && updatedMs < cycleStartMs;

  const rawProgressMinutes =
    Number.isFinite(streak.watchCaseProgressMinutes) && streak.watchCaseProgressMinutes > 0
      ? streak.watchCaseProgressMinutes
      : 0;
  const watchCaseMinutesInCycle = isProgressFromEarlierCycle ? 0 : rawProgressMinutes;

  const watchCaseTargetMinutes =
    Number.isFinite(streak.watchCaseTargetMinutes) && streak.watchCaseTargetMinutes > 0
      ? streak.watchCaseTargetMinutes
      : DEFAULT_WATCH_CASE_TARGET_MINUTES;

  const watchCaseClaimedInCurrentCycle = streak.watchCaseClaimedForCycleKey === cycleKey;
  const watchCaseReady =
    !watchCaseClaimedInCurrentCycle && watchCaseMinutesInCycle >= watchCaseTargetMinutes;

  return {
    cycleKey,
    nextResetAtIso,
    msUntilReset,
    dailyClaimedInCurrentCycle,
    streakWarningActive,
    watchCaseMinutesInCycle,
    watchCaseTargetMinutes,
    watchCaseReady,
  };
}

/**
 * Determine whether the auto-claim cutoff hour has been reached for the active cycle.
 * - If cutoffHourLocal is null or undefined: always returns true (no cutoff restriction).
 * - If cutoffHourLocal equals resetHourLocal: returns true.
 * - If cutoffHourLocal < resetHourLocal (same-day window, e.g. 20:00 to 23:00):
 *     returns true when localHour >= cutoffHourLocal and localHour < resetHourLocal.
 * - If cutoffHourLocal > resetHourLocal (overnight window, e.g. 23:00 to 01:00):
 *     returns true when localHour >= cutoffHourLocal or localHour < resetHourLocal.
 */
export function isAutoClaimCutoffReached(
  cutoffHourLocal: number | null | undefined,
  resetHourLocal: number,
  nowMs: number,
): boolean {
  if (cutoffHourLocal === null || cutoffHourLocal === undefined) {
    return true;
  }
  const localHour = new Date(nowMs).getHours();
  if (cutoffHourLocal === resetHourLocal) {
    return true;
  }
  if (cutoffHourLocal < resetHourLocal) {
    return localHour >= cutoffHourLocal && localHour < resetHourLocal;
  }
  // Overnight window wrapping midnight: [cutoffHourLocal, 24) U [0, resetHourLocal)
  return localHour >= cutoffHourLocal || localHour < resetHourLocal;
}
