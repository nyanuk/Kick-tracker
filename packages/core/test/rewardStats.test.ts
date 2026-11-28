import { describe, it, expect } from 'vitest';
import {
  RARITY_META,
  RARITY_ORDER,
  computeWilsonInterval95,
  computeRewardAnalytics,
  type RarityTier,
  type RewardUnpackRecord,
} from '../src/index.js';

function makeRecord(overrides: Partial<RewardUnpackRecord> = {}): RewardUnpackRecord {
  return {
    id: 'rec-1',
    dedupeKey: 'dedupe-1',
    openedAt: '2026-11-28T10:00:00.000Z',
    caseType: 'daily',
    caseName: 'Daily Case',
    itemName: 'Kick Emote',
    itemCategory: 'emote',
    rarity: 'common',
    isDuplicate: false,
    bonusWatchMinutes: 0,
    source: 'auto_api',
    ...overrides,
  };
}

describe('RARITY_ORDER and RARITY_META', () => {
  it('defines all 6 rarity tiers in canonical order with exact colors and 0..5 ranks', () => {
    const expectedOrder: RarityTier[] = [
      'common',
      'uncommon',
      'rare',
      'epic',
      'legendary',
      'mythic',
    ];
    expect(RARITY_ORDER).toEqual(expectedOrder);

    expect(RARITY_META.common.colorHex).toBe('#9CA3AF');
    expect(RARITY_META.uncommon.colorHex).toBe('#22C55E');
    expect(RARITY_META.rare.colorHex).toBe('#3B82F6');
    expect(RARITY_META.epic.colorHex).toBe('#EF4444');
    expect(RARITY_META.legendary.colorHex).toBe('#F59E0B');
    expect(RARITY_META.mythic.colorHex.length).toBeGreaterThan(0);
    expect(RARITY_META.mythic.colorHex).toContain('linear-gradient');

    expectedOrder.forEach((tier, idx) => {
      const meta = RARITY_META[tier];
      expect(meta.tier).toBe(tier);
      expect(meta.label.length).toBeGreaterThan(0);
      expect(meta.dotIndex).toBe(idx);
      expect(meta.rank).toBe(idx);
    });
  });
});

describe('computeWilsonInterval95', () => {
  it('handles n=0 and exact boundary cases (k=0, k=n, k=n/2)', () => {
    expect(computeWilsonInterval95(0, 0)).toEqual({ low: 0, high: 0 });

    const zeroSuccess = computeWilsonInterval95(0, 10);
    expect(zeroSuccess.low).toBe(0);
    expect(zeroSuccess.high).toBeGreaterThan(0);
    expect(zeroSuccess.high).toBeLessThan(1);

    const allSuccess = computeWilsonInterval95(10, 10);
    expect(allSuccess.high).toBe(1);
    expect(allSuccess.low).toBeGreaterThan(0);
    expect(allSuccess.low).toBeLessThan(1);

    const half = computeWilsonInterval95(5, 10);
    expect(half.low).toBeLessThan(0.5);
    expect(half.high).toBeGreaterThan(0.5);
    expect(half.low + half.high).toBeCloseTo(1, 10);
    // Exact z=1.96 check for k=5, n=10: 0.5 +/- (1.96 * sqrt(0.025 + 0.009604)) / 1.38416
    expect(half.low).toBeCloseTo(0.23659, 4);
    expect(half.high).toBeCloseTo(0.76341, 4);
  });
});

describe('computeRewardAnalytics', () => {
  it('returns zeroed analytics for empty records', () => {
    const analytics = computeRewardAnalytics([]);
    expect(analytics.totalCount).toBe(0);
    expect(analytics.newCount).toBe(0);
    expect(analytics.duplicateCount).toBe(0);
    expect(analytics.duplicateRatePercent).toBe(0);
    expect(analytics.totalBonusWatchMinutes).toBe(0);
    expect(analytics.avgBonusMinutesPerCase).toBe(0);
    expect(analytics.avgBonusMinutesPerDuplicate).toBe(0);
    expect(analytics.dryStreakRarePlus).toBe(0);
    expect(analytics.dryStreakEpicPlus).toBe(0);
    expect(analytics.dryStreakLegendaryPlus).toBe(0);
    expect(analytics.byRarity).toHaveLength(6);
    expect(analytics.byRarity.map((r) => r.tier)).toEqual(RARITY_ORDER);
    for (const row of analytics.byRarity) {
      expect(row.count).toBe(0);
      expect(row.empiricalPercent).toBe(0);
      expect(row.ci95LowPercent).toBe(0);
      expect(row.ci95HighPercent).toBe(0);
    }
  });

  it('computes duplicate stats, bonus minutes, Wilson CIs, and newest-first dry streaks', () => {
    // Deliberately pass out of chronological order
    const records: RewardUnpackRecord[] = [
      makeRecord({
        id: '2',
        dedupeKey: '2',
        openedAt: '2026-11-28T11:00:00.000Z',
        caseType: 'daily',
        caseName: 'Daily Bronze',
        rarity: 'rare',
        isDuplicate: true,
        bonusWatchMinutes: 25,
      }),
      makeRecord({
        id: '4',
        dedupeKey: '4',
        openedAt: '2026-11-28T13:00:00.000Z',
        caseType: 'watch_event',
        caseName: '3h Watch Case',
        rarity: 'common',
        isDuplicate: true,
        bonusWatchMinutes: 60,
      }),
      makeRecord({
        id: '1',
        dedupeKey: '1',
        openedAt: '2026-11-28T10:00:00.000Z',
        caseType: 'daily',
        caseName: 'Daily Bronze',
        rarity: 'legendary',
        isDuplicate: false,
        bonusWatchMinutes: 0,
      }),
      makeRecord({
        id: '3',
        dedupeKey: '3',
        openedAt: '2026-11-28T12:00:00.000Z',
        caseType: 'daily',
        caseName: 'Daily Silver',
        rarity: 'uncommon',
        isDuplicate: false,
        bonusWatchMinutes: 0,
      }),
    ];

    const all = computeRewardAnalytics(records);
    expect(all.totalCount).toBe(4);
    expect(all.newCount).toBe(2);
    expect(all.duplicateCount).toBe(2);
    expect(all.duplicateRatePercent).toBeCloseTo(50, 5);
    expect(all.totalBonusWatchMinutes).toBe(85);
    expect(all.avgBonusMinutesPerCase).toBeCloseTo(21.25, 5);
    expect(all.avgBonusMinutesPerDuplicate).toBeCloseTo(42.5, 5);

    // Newest-first: [common(13:00), uncommon(12:00), rare(11:00), legendary(10:00)]
    expect(all.dryStreakRarePlus).toBe(2);
    expect(all.dryStreakEpicPlus).toBe(3);
    expect(all.dryStreakLegendaryPlus).toBe(3);

    const commonStat = all.byRarity.find((r) => r.tier === 'common')!;
    expect(commonStat.count).toBe(1);
    expect(commonStat.empiricalPercent).toBeCloseTo(25, 5);
    expect(commonStat.ci95LowPercent).toBeGreaterThan(0);
    expect(commonStat.ci95LowPercent).toBeLessThan(25);
    expect(commonStat.ci95HighPercent).toBeGreaterThan(25);
    expect(commonStat.ci95HighPercent).toBeLessThanOrEqual(100);

    const mythicStat = all.byRarity.find((r) => r.tier === 'mythic')!;
    expect(mythicStat.count).toBe(0);
    expect(mythicStat.empiricalPercent).toBe(0);
    expect(mythicStat.ci95LowPercent).toBe(0);
    expect(mythicStat.ci95HighPercent).toBeGreaterThan(0);

    // Filter: daily
    const dailyOnly = computeRewardAnalytics(records, { scope: 'daily' });
    expect(dailyOnly.totalCount).toBe(3);
    expect(dailyOnly.totalBonusWatchMinutes).toBe(25);
    expect(dailyOnly.dryStreakRarePlus).toBe(1); // [uncommon, rare, legendary]

    // Filter: watch_event
    const watchOnly = computeRewardAnalytics(records, { scope: 'watch_event' });
    expect(watchOnly.totalCount).toBe(1);
    expect(watchOnly.totalBonusWatchMinutes).toBe(60);
    expect(watchOnly.duplicateRatePercent).toBe(100);

    // Filter: case_name
    const byName = computeRewardAnalytics(records, {
      scope: 'case_name',
      caseName: 'Daily Bronze',
    });
    expect(byName.totalCount).toBe(2);
    expect(byName.dryStreakRarePlus).toBe(0);
    expect(byName.dryStreakLegendaryPlus).toBe(1);
  });
});
