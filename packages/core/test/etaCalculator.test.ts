import { describe, it, expect } from 'vitest';
import {
  calculateNextLevelEta,
  projectMultiLevelEta,
  type ProfileProgress,
  type XpSample,
  type XpCalibrationResult,
  type RewardUnpackRecord,
} from '../src/index.js';

const NOW_ISO = '2026-11-28T12:00:00.000Z';
const NOW_MS = Date.parse(NOW_ISO);

function makeProfile(overrides: Partial<ProfileProgress> = {}): ProfileProgress {
  return {
    username: 'streamer_fan',
    level: 63,
    progressXp: 1200,
    xpToNextLevel: 240,
    totalXp: 100000,
    percentToNextLevel: 83.33,
    source: 'api',
    updatedAt: NOW_ISO,
    ...overrides,
  };
}

function makeCalibration(effectiveXpPerHour = 120): XpCalibrationResult {
  return {
    effectiveXpPerHour,
    confidence: 'calibrated',
    validIntervalCount: 6,
  };
}

describe('calculateNextLevelEta', () => {
  it('returns unavailable when profile is null', () => {
    const eta = calculateNextLevelEta(null, [], makeCalibration(120), 4, NOW_MS);
    expect(eta).toEqual({
      mode: 'unavailable',
      isEstimate: false,
      currentLevel: 0,
      targetLevel: 0,
      percentComplete: null,
      xpRemaining: null,
      hoursRemaining: null,
      continuousCompletionIso: null,
      pacedCompletionIso: null,
    });
  });

  it('computes exact next-level ETA with continuous and 4h/day paced completion timestamps', () => {
    const profile = makeProfile({
      level: 63,
      xpToNextLevel: 240,
      progressXp: 1760,
      percentToNextLevel: 88,
    });
    const eta = calculateNextLevelEta(profile, [], makeCalibration(120), 4, NOW_MS);

    expect(eta.mode).toBe('exact');
    expect(eta.isEstimate).toBe(false);
    expect(eta.currentLevel).toBe(63);
    expect(eta.targetLevel).toBe(64);
    expect(eta.xpRemaining).toBe(240);
    expect(eta.hoursRemaining).toBeCloseTo(2.0, 5);
    // Continuous: 2 hours after 12:00Z -> 14:00Z
    expect(eta.continuousCompletionIso).toBe('2026-11-28T14:00:00.000Z');
    // Paced at 4h/day: 2h / 4h = 0.5 days = 12 hours after 12:00Z -> 2026-11-29T00:00:00.000Z
    expect(eta.pacedCompletionIso).toBe('2026-11-29T00:00:00.000Z');
  });

  it('falls back to curve percent_estimate when xpToNextLevel is null and no DOM % delta exists', () => {
    const profile = makeProfile({
      level: 63,
      progressXp: null,
      xpToNextLevel: null,
      totalXp: null,
      percentToNextLevel: 75,
      source: 'dom',
    });

    const eta = calculateNextLevelEta(profile, [], makeCalibration(120), 4, NOW_MS);
    expect(eta.mode).toBe('percent_estimate');
    expect(eta.isEstimate).toBe(true);
    expect(eta.currentLevel).toBe(63);
    expect(eta.targetLevel).toBe(64);
    expect(eta.percentComplete).toBe(75);
    expect(eta.hoursRemaining).not.toBeNull();
    expect(eta.hoursRemaining!).toBeGreaterThan(0);
    expect(eta.xpRemaining).not.toBeNull();
    expect(eta.continuousCompletionIso).not.toBeNull();
    expect(eta.pacedCompletionIso).not.toBeNull();
  });

  it('uses clean DOM % delta (>= 15m gap on same level, no duplicate boost) when available', () => {
    const profile = makeProfile({
      level: 63,
      progressXp: null,
      xpToNextLevel: null,
      totalXp: null,
      percentToNextLevel: 75,
      source: 'dom',
    });

    // +5% in 30m -> 10%/hr -> 25% remaining = 2.5 hours
    const samples: XpSample[] = [
      {
        timestamp: new Date(NOW_MS - 30 * 60_000).toISOString(),
        level: 63,
        totalXp: null,
        progressXp: null,
        xpToNextLevel: null,
        percentToNextLevel: 70,
        source: 'dom',
        isDuplicateBoost: false,
      },
      {
        timestamp: NOW_ISO,
        level: 63,
        totalXp: null,
        progressXp: null,
        xpToNextLevel: null,
        percentToNextLevel: 75,
        source: 'dom',
        isDuplicateBoost: false,
      },
    ];

    const eta = calculateNextLevelEta(profile, samples, makeCalibration(120), 4, NOW_MS);
    expect(eta.mode).toBe('percent_estimate');
    expect(eta.isEstimate).toBe(true);
    expect(eta.hoursRemaining).toBeCloseTo(2.5, 5);
    expect(eta.continuousCompletionIso).toBe('2026-11-28T14:30:00.000Z');
  });

  it('clamps dailyWatchHours to 1..24 and ignores duplicate-boosted DOM % spans', () => {
    const profile = makeProfile({
      level: 63,
      xpToNextLevel: 240,
      percentToNextLevel: 88,
    });
    const clampedLow = calculateNextLevelEta(profile, [], makeCalibration(120), 0, NOW_MS);
    // 2h at 1h/day = 2 days = 48h after 12:00Z -> 2026-11-30T12:00:00.000Z
    expect(clampedLow.pacedCompletionIso).toBe('2026-11-30T12:00:00.000Z');

    const clampedHigh = calculateNextLevelEta(profile, [], makeCalibration(120), 48, NOW_MS);
    expect(clampedHigh.pacedCompletionIso).toBe(clampedHigh.continuousCompletionIso);

    // Duplicate-boosted % jump must be ignored, falling back to curve
    const domProfile = makeProfile({
      level: 63,
      progressXp: null,
      xpToNextLevel: null,
      totalXp: null,
      percentToNextLevel: 75,
      source: 'dom',
    });
    const boostedSamples: XpSample[] = [
      {
        timestamp: new Date(NOW_MS - 30 * 60_000).toISOString(),
        level: 63,
        totalXp: null,
        progressXp: null,
        xpToNextLevel: null,
        percentToNextLevel: 50,
        source: 'dom',
        isDuplicateBoost: false,
      },
      {
        timestamp: NOW_ISO,
        level: 63,
        totalXp: null,
        progressXp: null,
        xpToNextLevel: null,
        percentToNextLevel: 75,
        source: 'dom',
        isDuplicateBoost: true,
      },
    ];
    const boostedFallback = calculateNextLevelEta(domProfile, boostedSamples, makeCalibration(120), 4, NOW_MS);
    const curveFallback = calculateNextLevelEta(domProfile, [], makeCalibration(120), 4, NOW_MS);
    expect(boostedFallback.hoursRemaining).toBeCloseTo(curveFallback.hoursRemaining!, 5);
  });

  it('resets DOM % run across a 20h offline gap so offline hours do not inflate hoursRemaining', () => {
    const domProfile = makeProfile({
      level: 63,
      progressXp: null,
      xpToNextLevel: null,
      totalXp: null,
      percentToNextLevel: 75,
      source: 'dom',
    });

    // Day 1 session: 60% -> 65% in 30m (10%/hr)
    // 20h offline gap
    // Day 2 session: 65% -> 75% in 60m (10%/hr)
    // Remaining: 25% at 10%/hr -> 2.5h (would be ~28.3h if 20h gap were included!)
    const multiSessionSamples: XpSample[] = [
      {
        timestamp: new Date(NOW_MS - (21 * 60 + 30) * 60_000).toISOString(),
        level: 63,
        totalXp: null,
        progressXp: null,
        xpToNextLevel: null,
        percentToNextLevel: 60,
        source: 'dom',
        isDuplicateBoost: false,
      },
      {
        timestamp: new Date(NOW_MS - 21 * 60 * 60_000).toISOString(),
        level: 63,
        totalXp: null,
        progressXp: null,
        xpToNextLevel: null,
        percentToNextLevel: 65,
        source: 'dom',
        isDuplicateBoost: false,
      },
      {
        timestamp: new Date(NOW_MS - 60 * 60_000).toISOString(),
        level: 63,
        totalXp: null,
        progressXp: null,
        xpToNextLevel: null,
        percentToNextLevel: 65,
        source: 'dom',
        isDuplicateBoost: false,
      },
      {
        timestamp: NOW_ISO,
        level: 63,
        totalXp: null,
        progressXp: null,
        xpToNextLevel: null,
        percentToNextLevel: 75,
        source: 'dom',
        isDuplicateBoost: false,
      },
    ];

    const eta = calculateNextLevelEta(domProfile, multiSessionSamples, makeCalibration(120), 4, NOW_MS);
    expect(eta.mode).toBe('percent_estimate');
    expect(eta.hoursRemaining).toBeCloseTo(2.5, 5);
  });

  it('returns unavailable when profile has neither xpToNextLevel nor percentToNextLevel', () => {
    const profile = makeProfile({
      xpToNextLevel: null,
      progressXp: null,
      percentToNextLevel: null,
    });
    const eta = calculateNextLevelEta(profile, [], makeCalibration(120), 4, NOW_MS);
    expect(eta.mode).toBe('unavailable');
    expect(eta.currentLevel).toBe(63);
    expect(eta.targetLevel).toBe(64);
    expect(eta.hoursRemaining).toBeNull();
  });
});

describe('projectMultiLevelEta', () => {
  it('returns null if profile is null or targetLevel <= profile.level', () => {
    expect(projectMultiLevelEta(null, 66, makeCalibration(120), [], 4, NOW_MS)).toBeNull();
    const profile = makeProfile({ level: 63 });
    expect(projectMultiLevelEta(profile, 63, makeCalibration(120), [], 4, NOW_MS)).toBeNull();
    expect(projectMultiLevelEta(profile, 60, makeCalibration(120), [], 4, NOW_MS)).toBeNull();
  });

  it('projects Lvl 63 to Lvl 66 and shows faster effectiveCalendarDays when duplicate watch-time bonuses exist', () => {
    const profile = makeProfile({
      level: 63,
      progressXp: 10000,
      xpToNextLevel: 12000,
      percentToNextLevel: 45.45,
    });

    const noBonus = projectMultiLevelEta(profile, 66, makeCalibration(120), [], 4, NOW_MS);
    expect(noBonus).not.toBeNull();
    expect(noBonus!.targetLevel).toBe(66);
    expect(noBonus!.avgDailyBonusMinutes).toBe(0);
    expect(noBonus!.effectiveCalendarDays).toBeCloseTo(noBonus!.pureCalendarDays, 6);
    expect(noBonus!.effectiveCompletionIso).toBe(noBonus!.pureCompletionIso);
    expect(noBonus!.isEstimate).toBe(true);

    // Rewards spanning 2 days (48h) with total 360 bonus minutes -> 180 avgDailyBonusMinutes (3h/day extra)
    const rewards: RewardUnpackRecord[] = [
      {
        id: 'r1',
        dedupeKey: 'd1',
        openedAt: new Date(NOW_MS - 48 * 3600_000).toISOString(),
        caseType: 'daily',
        caseName: 'Daily',
        itemName: 'Duplicate Emote',
        itemCategory: 'emote',
        rarity: 'rare',
        isDuplicate: true,
        bonusWatchMinutes: 180,
        source: 'auto_api',
      },
      {
        id: 'r2',
        dedupeKey: 'd2',
        openedAt: new Date(NOW_MS - 12 * 3600_000).toISOString(),
        caseType: 'watch_event',
        caseName: 'Event',
        itemName: 'Duplicate Badge',
        itemCategory: 'badge',
        rarity: 'epic',
        isDuplicate: true,
        bonusWatchMinutes: 180,
        source: 'auto_api',
      },
    ];

    const withBonus = projectMultiLevelEta(profile, 66, makeCalibration(120), rewards, 4, NOW_MS);
    expect(withBonus).not.toBeNull();
    expect(withBonus!.totalXpNeeded).toBeCloseTo(noBonus!.totalXpNeeded, 5);
    expect(withBonus!.pureWatchHours).toBeCloseTo(noBonus!.pureWatchHours, 5);
    expect(withBonus!.pureCalendarDays).toBeCloseTo(noBonus!.pureCalendarDays, 5);
    expect(withBonus!.avgDailyBonusMinutes).toBeGreaterThan(0);
    expect(withBonus!.effectiveCalendarDays).toBeLessThan(withBonus!.pureCalendarDays);
    expect(Date.parse(withBonus!.effectiveCompletionIso)).toBeLessThan(
      Date.parse(withBonus!.pureCompletionIso),
    );
  });
});
