import type { ProfileProgress, RewardUnpackRecord, XpSample } from '../storage/schema.js';
import { BASELINE_XP_PER_HOUR, type XpCalibrationResult } from './xpCalibrator.js';

const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 86_400_000;
const MIN_DOM_PERCENT_GAP_MS = 15 * 60_000;
const MAX_DOM_SESSION_GAP_MS = 180 * 60_000;
const DEFAULT_DAILY_WATCH_HOURS = 4;

export interface NextLevelEta {
  mode: 'exact' | 'percent_estimate' | 'unavailable';
  isEstimate: boolean;
  currentLevel: number;
  targetLevel: number;
  percentComplete: number | null;
  xpRemaining: number | null;
  hoursRemaining: number | null;
  continuousCompletionIso: string | null;
  pacedCompletionIso: string | null;
}

export interface MultiLevelProjection {
  targetLevel: number;
  totalXpNeeded: number;
  pureWatchHours: number;
  pureCalendarDays: number;
  pureCompletionIso: string;
  effectiveCalendarDays: number;
  effectiveCompletionIso: string;
  avgDailyBonusMinutes: number;
  isEstimate: boolean;
}

/**
 * Fallback empirical XP requirement curve for Kick level `L`.
 */
export function xpForLevel(level: number): number {
  return 120 * (0.04 * level * level + 0.35 * level + 2);
}

function clampDailyWatchHours(dailyWatchHours: number): number {
  if (!Number.isFinite(dailyWatchHours)) {
    return DEFAULT_DAILY_WATCH_HOURS;
  }
  return Math.min(24, Math.max(1, dailyWatchHours));
}

function resolveEffectiveXpPerHour(calibration: XpCalibrationResult): number {
  if (Number.isFinite(calibration.effectiveXpPerHour) && calibration.effectiveXpPerHour > 0) {
    return calibration.effectiveXpPerHour;
  }
  return BASELINE_XP_PER_HOUR;
}

function clampPercent(value: number): number {
  return Math.min(100, Math.max(0, value));
}

function resolvePercentComplete(profile: ProfileProgress): number | null {
  if (profile.percentToNextLevel !== null && Number.isFinite(profile.percentToNextLevel)) {
    return clampPercent(profile.percentToNextLevel);
  }
  if (
    profile.progressXp !== null &&
    profile.xpToNextLevel !== null &&
    Number.isFinite(profile.progressXp) &&
    Number.isFinite(profile.xpToNextLevel)
  ) {
    const total = profile.progressXp + profile.xpToNextLevel;
    if (total > 0) {
      return clampPercent((profile.progressXp / total) * 100);
    }
  }
  return null;
}

function estimateHoursFromDomPercentDelta(
  level: number,
  percentRemaining: number,
  samples: readonly XpSample[],
): number | null {
  if (percentRemaining <= 0) {
    return 0;
  }

  const timed = samples
    .map((sample) => ({
      timeMs: Date.parse(sample.timestamp),
      sample,
    }))
    .filter(
      ({ timeMs, sample }) =>
        Number.isFinite(timeMs) &&
        sample.level === level &&
        sample.percentToNextLevel !== null &&
        Number.isFinite(sample.percentToNextLevel),
    )
    .sort((a, b) => a.timeMs - b.timeMs);

  if (timed.length < 2) {
    return null;
  }

  let bestHoursEstimate: number | null = null;
  let runStart = timed[0];
  let prev = timed[0];

  for (let i = 1; i < timed.length; i++) {
    const curr = timed[i];
    const prevPct = prev.sample.percentToNextLevel!;
    const currPct = curr.sample.percentToNextLevel!;
    const consecutiveGapMs = curr.timeMs - prev.timeMs;

    if (
      curr.sample.isDuplicateBoost ||
      consecutiveGapMs > MAX_DOM_SESSION_GAP_MS ||
      currPct < prevPct
    ) {
      runStart = curr;
      prev = curr;
      continue;
    }

    const gapMs = curr.timeMs - runStart.timeMs;
    const startPct = runStart.sample.percentToNextLevel!;
    const pctDelta = currPct - startPct;

    if (gapMs >= MIN_DOM_PERCENT_GAP_MS && pctDelta > 0) {
      const percentPerHour = pctDelta / (gapMs / MS_PER_HOUR);
      bestHoursEstimate = percentRemaining / percentPerHour;
    }

    prev = curr;
  }

  return bestHoursEstimate;
}

function computeCompletionTimestamps(
  hoursRemaining: number,
  dailyWatchHours: number,
  nowMs: number,
): { continuousCompletionIso: string; pacedCompletionIso: string } {
  const clampedHours = Math.max(0, hoursRemaining);
  const clampedDailyHours = clampDailyWatchHours(dailyWatchHours);
  const continuousCompletionIso = new Date(nowMs + clampedHours * MS_PER_HOUR).toISOString();
  const pacedDays = clampedHours / clampedDailyHours;
  const pacedCompletionIso = new Date(nowMs + pacedDays * MS_PER_DAY).toISOString();
  return { continuousCompletionIso, pacedCompletionIso };
}

/**
 * Calculate ETA to the next Kick level using exact XP remaining when available,
 * or DOM percent delta / level-curve fallback otherwise.
 */
export function calculateNextLevelEta(
  profile: ProfileProgress | null,
  samples: XpSample[],
  calibration: XpCalibrationResult,
  dailyWatchHours: number,
  nowMs: number,
): NextLevelEta {
  if (profile === null) {
    return {
      mode: 'unavailable',
      isEstimate: false,
      currentLevel: 0,
      targetLevel: 0,
      percentComplete: null,
      xpRemaining: null,
      hoursRemaining: null,
      continuousCompletionIso: null,
      pacedCompletionIso: null,
    };
  }

  const effectiveXpPerHour = resolveEffectiveXpPerHour(calibration);
  const percentComplete = resolvePercentComplete(profile);
  const currentLevel = profile.level;
  const targetLevel = profile.level + 1;

  if (
    profile.xpToNextLevel !== null &&
    Number.isFinite(profile.xpToNextLevel) &&
    profile.xpToNextLevel >= 0
  ) {
    const xpRemaining = profile.xpToNextLevel;
    const hoursRemaining = xpRemaining / effectiveXpPerHour;
    const { continuousCompletionIso, pacedCompletionIso } = computeCompletionTimestamps(
      hoursRemaining,
      dailyWatchHours,
      nowMs,
    );
    return {
      mode: 'exact',
      isEstimate: false,
      currentLevel,
      targetLevel,
      percentComplete,
      xpRemaining,
      hoursRemaining,
      continuousCompletionIso,
      pacedCompletionIso,
    };
  }

  if (percentComplete !== null) {
    const percentRemaining = Math.max(0, 100 - percentComplete);
    const deltaHours = estimateHoursFromDomPercentDelta(currentLevel, percentRemaining, samples);

    let xpRemaining: number;
    let hoursRemaining: number;
    if (deltaHours !== null) {
      hoursRemaining = deltaHours;
      xpRemaining = hoursRemaining * effectiveXpPerHour;
    } else {
      xpRemaining = xpForLevel(currentLevel) * (percentRemaining / 100);
      hoursRemaining = xpRemaining / effectiveXpPerHour;
    }

    const { continuousCompletionIso, pacedCompletionIso } = computeCompletionTimestamps(
      hoursRemaining,
      dailyWatchHours,
      nowMs,
    );

    return {
      mode: 'percent_estimate',
      isEstimate: true,
      currentLevel,
      targetLevel,
      percentComplete,
      xpRemaining,
      hoursRemaining,
      continuousCompletionIso,
      pacedCompletionIso,
    };
  }

  return {
    mode: 'unavailable',
    isEstimate: false,
    currentLevel,
    targetLevel,
    percentComplete: null,
    xpRemaining: null,
    hoursRemaining: null,
    continuousCompletionIso: null,
    pacedCompletionIso: null,
  };
}

function computeAverageDailyBonusMinutes(
  rewards: readonly RewardUnpackRecord[],
  nowMs: number,
): number {
  let totalBonusMinutes = 0;
  let earliestMs = Infinity;
  let latestMs = -Infinity;

  for (const reward of rewards) {
    const openedMs = Date.parse(reward.openedAt);
    if (Number.isFinite(openedMs)) {
      if (openedMs < earliestMs) earliestMs = openedMs;
      if (openedMs > latestMs) latestMs = openedMs;
    }
    if (
      reward.isDuplicate &&
      Number.isFinite(reward.bonusWatchMinutes) &&
      reward.bonusWatchMinutes > 0
    ) {
      totalBonusMinutes += reward.bonusWatchMinutes;
    }
  }

  if (totalBonusMinutes <= 0) {
    return 0;
  }

  const endMs = Math.max(nowMs, Number.isFinite(latestMs) ? latestMs : nowMs);
  const startMs = Number.isFinite(earliestMs) ? earliestMs : endMs;
  const spanDays = Math.max(1, Math.ceil((endMs - startMs) / MS_PER_DAY));
  return totalBonusMinutes / spanDays;
}

/**
 * Project watch hours and calendar days required to reach `targetLevel`,
 * comparing pure watch pace against duplicate watch-time bonus acceleration.
 */
export function projectMultiLevelEta(
  profile: ProfileProgress | null,
  targetLevel: number,
  calibration: XpCalibrationResult,
  rewards: RewardUnpackRecord[],
  dailyWatchHours: number,
  nowMs: number,
): MultiLevelProjection | null {
  if (profile === null || !Number.isFinite(profile.level) || !Number.isFinite(targetLevel)) {
    return null;
  }

  const goalLevel = Math.floor(targetLevel);
  if (goalLevel <= profile.level) {
    return null;
  }

  const currentLevel = profile.level;
  const hasKnownCurrentLevelTotal =
    profile.progressXp !== null &&
    profile.xpToNextLevel !== null &&
    Number.isFinite(profile.progressXp) &&
    Number.isFinite(profile.xpToNextLevel) &&
    profile.progressXp >= 0 &&
    profile.xpToNextLevel >= 0 &&
    profile.progressXp + profile.xpToNextLevel > 0;

  const currentLevelTotalXp = hasKnownCurrentLevelTotal
    ? profile.progressXp! + profile.xpToNextLevel!
    : null;

  let currentLevelRemainingXp: number;
  if (
    profile.xpToNextLevel !== null &&
    Number.isFinite(profile.xpToNextLevel) &&
    profile.xpToNextLevel >= 0
  ) {
    currentLevelRemainingXp = profile.xpToNextLevel;
  } else {
    const pct = resolvePercentComplete(profile) ?? 0;
    currentLevelRemainingXp = xpForLevel(currentLevel) * ((100 - pct) / 100);
  }

  const baseCurveXp = xpForLevel(currentLevel);
  let intermediateXp = 0;
  for (let level = currentLevel + 1; level < goalLevel; level++) {
    if (currentLevelTotalXp !== null && baseCurveXp > 0) {
      intermediateXp += (xpForLevel(level) / baseCurveXp) * currentLevelTotalXp;
    } else {
      intermediateXp += xpForLevel(level);
    }
  }

  const totalXpNeeded = currentLevelRemainingXp + intermediateXp;
  const effectiveXpPerHour = resolveEffectiveXpPerHour(calibration);
  const clampedDailyHours = clampDailyWatchHours(dailyWatchHours);

  const pureWatchHours = totalXpNeeded / effectiveXpPerHour;
  const pureCalendarDays = pureWatchHours / clampedDailyHours;
  const pureCompletionIso = new Date(nowMs + pureCalendarDays * MS_PER_DAY).toISOString();

  const avgDailyBonusMinutes = computeAverageDailyBonusMinutes(rewards, nowMs);
  const effectiveDailyXp =
    clampedDailyHours * effectiveXpPerHour + avgDailyBonusMinutes * (effectiveXpPerHour / 60);
  const effectiveCalendarDays =
    effectiveDailyXp > 0 ? totalXpNeeded / effectiveDailyXp : pureCalendarDays;
  const effectiveCompletionIso = new Date(nowMs + effectiveCalendarDays * MS_PER_DAY).toISOString();

  const hasIntermediateLevels = goalLevel > currentLevel + 1;
  const isEstimate =
    profile.xpToNextLevel === null ||
    !Number.isFinite(profile.xpToNextLevel) ||
    hasIntermediateLevels;

  return {
    targetLevel: goalLevel,
    totalXpNeeded,
    pureWatchHours,
    pureCalendarDays,
    pureCompletionIso,
    effectiveCalendarDays,
    effectiveCompletionIso,
    avgDailyBonusMinutes,
    isEstimate,
  };
}
