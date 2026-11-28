import { describe, it, expect } from 'vitest';
import {
  BASELINE_XP_PER_HOUR,
  calibrateXpRate,
  type XpSample,
  type RewardUnpackRecord,
} from '../src/index.js';

function makeSample(
  offsetMinutes: number,
  overrides: Partial<XpSample> = {},
): XpSample {
  const baseMs = Date.parse('2026-11-28T10:00:00.000Z');
  return {
    timestamp: new Date(baseMs + offsetMinutes * 60_000).toISOString(),
    level: 63,
    totalXp: 10000,
    progressXp: 1000,
    xpToNextLevel: 5000,
    percentToNextLevel: 20,
    source: 'api',
    isDuplicateBoost: false,
    ...overrides,
  };
}

function makeDuplicateReward(
  offsetMinutes: number,
  bonusWatchMinutes = 25,
): RewardUnpackRecord {
  const baseMs = Date.parse('2026-11-28T10:00:00.000Z');
  return {
    id: `reward-${offsetMinutes}`,
    dedupeKey: `dedupe-${offsetMinutes}`,
    openedAt: new Date(baseMs + offsetMinutes * 60_000).toISOString(),
    caseType: 'daily',
    caseName: 'Daily Case',
    itemName: 'Emote',
    itemCategory: 'emote',
    rarity: 'common',
    isDuplicate: true,
    bonusWatchMinutes,
    source: 'auto_api',
  };
}

describe('calibrateXpRate', () => {
  it('returns baseline 120 XP/hr when fewer than 1 valid interval exists', () => {
    expect(BASELINE_XP_PER_HOUR).toBe(120);

    const emptyResult = calibrateXpRate([], []);
    expect(emptyResult).toEqual({
      effectiveXpPerHour: 120,
      confidence: 'baseline',
      validIntervalCount: 0,
    });

    // Single sample or interval shorter than 4 minutes cannot calibrate
    const shortResult = calibrateXpRate(
      [
        makeSample(0, { totalXp: 10000 }),
        makeSample(2, { totalXp: 10005 }),
      ],
      [],
    );
    expect(shortResult).toEqual({
      effectiveXpPerHour: 120,
      confidence: 'baseline',
      validIntervalCount: 0,
    });
  });

  it('blends smoothly during calibrating phase (1-4 valid intervals)', () => {
    // 2 intervals at 150 XP/hr -> (150 * 2 + 120 * 3) / 5 = 132
    const samples = [
      makeSample(0, { totalXp: 10000 }),
      makeSample(20, { totalXp: 10050 }),
      makeSample(40, { totalXp: 10100 }),
    ];
    const result = calibrateXpRate(samples, []);
    expect(result.confidence).toBe('calibrating');
    expect(result.validIntervalCount).toBe(2);
    expect(result.effectiveXpPerHour).toBeCloseTo(132, 5);
  });

  it('converges toward observed rate across 6 intervals of 10-30 min (calibrated)', () => {
    // Unsorted timestamps to verify chronological sorting, each interval at 150 XP/hr (2.5 XP/min)
    const samples = [
      makeSample(40, { totalXp: 10100 }), // +20m -> +50 XP = 150 XP/hr
      makeSample(0, { totalXp: 10000 }),
      makeSample(90, { totalXp: 10225 }), // +30m -> +75 XP = 150 XP/hr
      makeSample(20, { totalXp: 10050 }), // +20m -> +50 XP = 150 XP/hr
      makeSample(60, { totalXp: 10150 }), // +20m -> +50 XP = 150 XP/hr
      makeSample(100, { totalXp: 10250 }), // +10m -> +25 XP = 150 XP/hr
      makeSample(120, { totalXp: 10300 }), // +20m -> +50 XP = 150 XP/hr
    ];

    const result = calibrateXpRate(samples, []);
    expect(result).toEqual({
      effectiveXpPerHour: 150,
      confidence: 'calibrated',
      validIntervalCount: 6,
    });
  });

  it('falls back to monotonic progressXp within the same level when totalXp is null', () => {
    const samples = [
      makeSample(0, { totalXp: null, progressXp: 100, level: 63 }),
      makeSample(30, { totalXp: null, progressXp: 175, level: 63 }), // 150 XP/hr
      makeSample(60, { totalXp: null, progressXp: 250, level: 63 }), // 150 XP/hr
      makeSample(90, { totalXp: null, progressXp: 325, level: 63 }), // 150 XP/hr
      makeSample(120, { totalXp: null, progressXp: 400, level: 63 }), // 150 XP/hr
      makeSample(150, { totalXp: null, progressXp: 475, level: 63 }), // 150 XP/hr
    ];

    const result = calibrateXpRate(samples, []);
    expect(result.confidence).toBe('calibrated');
    expect(result.validIntervalCount).toBe(5);
    expect(result.effectiveXpPerHour).toBeCloseTo(150, 5);
  });

  it('rejects duplicate-reward XP bursts (isDuplicateBoost, overlapping duplicate unpacks, and out-of-range rates)', () => {
    const samples = [
      // Valid baseline-ish interval: +30 XP in 15m = 120 XP/hr
      makeSample(0, { totalXp: 10000 }),
      makeSample(15, { totalXp: 10030 }),
      // Flagged duplicate boost (+12h burst): must be rejected
      makeSample(30, { totalXp: 11470, isDuplicateBoost: true }),
      // Overlapping duplicate RewardUnpackRecord in [30, 50] even without flag: must be rejected
      makeSample(50, { totalXp: 11570, isDuplicateBoost: false }),
      // Implied rate > 300 XP/hr (+200 XP in 20m = 600 XP/hr): must be rejected
      makeSample(70, { totalXp: 11770 }),
      // Implied rate < 30 XP/hr (+5 XP in 30m = 10 XP/hr): must be rejected
      makeSample(100, { totalXp: 11775 }),
      // Interval > 180m (200m): must be rejected
      makeSample(300, { totalXp: 12175 }),
    ];

    const rewards = [makeDuplicateReward(40, 25)];

    const result = calibrateXpRate(samples, rewards);
    expect(result.validIntervalCount).toBe(1);
    expect(result.confidence).toBe('calibrating');
    expect(result.effectiveXpPerHour).toBeCloseTo(120, 5);
  });

  it('uses only the last 20 valid intervals for median and allows non-duplicate reward unpacks', () => {
    const samples: XpSample[] = [makeSample(0, { totalXp: 10000 })];
    let currentXp = 10000;
    let minute = 0;

    // 5 older intervals at 90 XP/hr (15 XP per 10m)
    for (let i = 0; i < 5; i++) {
      minute += 10;
      currentXp += 15;
      samples.push(makeSample(minute, { totalXp: currentXp }));
    }

    // 20 recent intervals at 180 XP/hr (30 XP per 10m)
    for (let i = 0; i < 20; i++) {
      minute += 10;
      currentXp += 30;
      samples.push(makeSample(minute, { totalXp: currentXp }));
    }

    // Non-duplicate reward overlapping one of the recent intervals must NOT reject it
    const nonDuplicateReward: RewardUnpackRecord = {
      ...makeDuplicateReward(85, 0),
      isDuplicate: false,
      bonusWatchMinutes: 0,
    };

    const result = calibrateXpRate(samples, [nonDuplicateReward]);
    expect(result.confidence).toBe('calibrated');
    expect(result.validIntervalCount).toBe(25);
    expect(result.effectiveXpPerHour).toBeCloseTo(180, 5);
  });

  it('accumulates 2-minute Kick ticks across interleaved DOM %-only samples to reach calibrated', () => {
    const samples: XpSample[] = [];
    // 14 minutes of 2-minute ticks (+5 XP per 2m = 150 XP/hr) interleaved with DOM %-only samples
    for (let m = 0; m <= 24; m += 2) {
      samples.push(
        makeSample(m, {
          totalXp: 10000 + (m / 2) * 5,
          progressXp: 1000 + (m / 2) * 5,
          source: 'api',
        }),
      );
      if (m < 24) {
        samples.push(
          makeSample(m + 1, {
            totalXp: null,
            progressXp: null,
            xpToNextLevel: null,
            percentToNextLevel: 20 + m * 0.05,
            source: 'dom',
          }),
        );
      }
    }

    const result = calibrateXpRate(samples, []);
    // 0->4, 4->8, 8->12, 12->16, 16->20, 20->24 => 6 valid 4-minute intervals at 150 XP/hr
    expect(result.confidence).toBe('calibrated');
    expect(result.validIntervalCount).toBe(6);
    expect(result.effectiveXpPerHour).toBeCloseTo(150, 5);
  });

  it('resets anchor on duplicate boost or overlapping duplicate reward during 2-minute ticks', () => {
    const samples: XpSample[] = [
      makeSample(0, { totalXp: 10000 }),
      makeSample(2, { totalXp: 10005 }),
      // Duplicate reward occurs at t=3 -> contaminates [0, 4], anchor resets at t=4
      makeSample(4, { totalXp: 10080 }),
      makeSample(6, { totalXp: 10085 }),
      makeSample(8, { totalXp: 10090 }), // [4, 8] => +10 XP in 4m = 150 XP/hr
      makeSample(10, { totalXp: 10150, isDuplicateBoost: true }), // boost resets anchor to 10
      makeSample(12, { totalXp: 10155 }),
      makeSample(14, { totalXp: 10160 }), // [10, 14] => +10 XP in 4m = 150 XP/hr
    ];

    const result = calibrateXpRate(samples, [makeDuplicateReward(3, 25)]);
    expect(result.validIntervalCount).toBe(2);
    expect(result.confidence).toBe('calibrating');
    expect(result.effectiveXpPerHour).toBeCloseTo(132, 5);
  });
});
