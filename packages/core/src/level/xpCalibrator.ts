import type { RewardUnpackRecord, XpSample } from '../storage/schema.js';

export const BASELINE_XP_PER_HOUR = 120;

const MIN_INTERVAL_MINUTES = 4;
const MAX_INTERVAL_MINUTES = 180;
const MIN_VALID_RATE = 30;
const MAX_VALID_RATE = 300;
const MAX_RECENT_INTERVALS = 20;
const CALIBRATED_THRESHOLD = 5;

export interface XpCalibrationResult {
  effectiveXpPerHour: number;
  confidence: 'baseline' | 'calibrating' | 'calibrated';
  validIntervalCount: number;
}

interface TimedXpSample {
  timeMs: number;
  sample: XpSample;
}

function parseTimestampMs(iso: string): number | null {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function computeXpDelta(s1: XpSample, s2: XpSample): number | null {
  if (
    s1.totalXp !== null &&
    s2.totalXp !== null &&
    Number.isFinite(s1.totalXp) &&
    Number.isFinite(s2.totalXp)
  ) {
    return s2.totalXp - s1.totalXp;
  }

  if (
    s1.level === s2.level &&
    s1.progressXp !== null &&
    s2.progressXp !== null &&
    Number.isFinite(s1.progressXp) &&
    Number.isFinite(s2.progressXp) &&
    s2.progressXp >= s1.progressXp
  ) {
    return s2.progressXp - s1.progressXp;
  }

  return null;
}

function hasOverlappingDuplicateReward(
  t1Ms: number,
  t2Ms: number,
  duplicateRewardTimes: readonly number[],
): boolean {
  return duplicateRewardTimes.some((openedMs) => openedMs >= t1Ms && openedMs <= t2Ms);
}

function computeMedian(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid];
  }
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

function hasNumericXp(sample: XpSample): boolean {
  return (
    (sample.totalXp !== null && Number.isFinite(sample.totalXp)) ||
    (sample.progressXp !== null && Number.isFinite(sample.progressXp))
  );
}

/**
 * Self-calibrate observed XP/hr from chronological XP samples while rejecting
 * intervals contaminated by duplicate reward watch-time boosts or implausible rates.
 */
export function calibrateXpRate(
  samples: XpSample[],
  rewards: RewardUnpackRecord[],
): XpCalibrationResult {
  const timedSamples: TimedXpSample[] = [];
  for (const sample of samples) {
    if (!hasNumericXp(sample)) {
      continue;
    }
    const timeMs = parseTimestampMs(sample.timestamp);
    if (timeMs !== null) {
      timedSamples.push({ timeMs, sample });
    }
  }
  timedSamples.sort((a, b) => a.timeMs - b.timeMs);

  const duplicateRewardTimes: number[] = [];
  for (const reward of rewards) {
    if (!reward.isDuplicate) {
      continue;
    }
    const openedMs = parseTimestampMs(reward.openedAt);
    if (openedMs !== null) {
      duplicateRewardTimes.push(openedMs);
    }
  }

  const validRates: number[] = [];
  if (timedSamples.length >= 2) {
    let anchor = timedSamples[0];

    for (let i = 1; i < timedSamples.length; i++) {
      const curr = timedSamples[i];
      const durationMinutes = (curr.timeMs - anchor.timeMs) / 60_000;

      if (durationMinutes > MAX_INTERVAL_MINUTES) {
        anchor = curr;
        continue;
      }
      if (curr.sample.isDuplicateBoost) {
        anchor = curr;
        continue;
      }
      if (hasOverlappingDuplicateReward(anchor.timeMs, curr.timeMs, duplicateRewardTimes)) {
        anchor = curr;
        continue;
      }

      const xpDelta = computeXpDelta(anchor.sample, curr.sample);
      if (xpDelta === null || xpDelta < 0) {
        anchor = curr;
        continue;
      }

      if (durationMinutes < MIN_INTERVAL_MINUTES) {
        continue;
      }

      const impliedRate = xpDelta / (durationMinutes / 60);
      anchor = curr;
      if (!Number.isFinite(impliedRate) || impliedRate < MIN_VALID_RATE || impliedRate > MAX_VALID_RATE) {
        continue;
      }

      validRates.push(impliedRate);
    }
  }

  const validIntervalCount = validRates.length;
  if (validIntervalCount === 0) {
    return {
      effectiveXpPerHour: BASELINE_XP_PER_HOUR,
      confidence: 'baseline',
      validIntervalCount: 0,
    };
  }

  const recentRates = validRates.slice(-MAX_RECENT_INTERVALS);
  const observedMedian = computeMedian(recentRates);

  if (validIntervalCount < CALIBRATED_THRESHOLD) {
    const blended =
      (observedMedian * validIntervalCount +
        BASELINE_XP_PER_HOUR * (CALIBRATED_THRESHOLD - validIntervalCount)) /
      CALIBRATED_THRESHOLD;
    return {
      effectiveXpPerHour: blended,
      confidence: 'calibrating',
      validIntervalCount,
    };
  }

  return {
    effectiveXpPerHour: observedMedian,
    confidence: 'calibrated',
    validIntervalCount,
  };
}
