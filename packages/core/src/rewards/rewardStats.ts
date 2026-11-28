import type { CaseType, RarityTier, RewardUnpackRecord } from '../storage/schema.js';
import { RARITY_META, RARITY_ORDER } from './rarity.js';

const Z_95 = 1.96;

export interface RewardStatsFilter {
  scope: 'all' | 'daily' | 'watch_event' | 'case_name';
  caseName?: string;
}

export interface RarityTierStat {
  tier: RarityTier;
  count: number;
  empiricalPercent: number;
  ci95LowPercent: number;
  ci95HighPercent: number;
}

export interface RewardAnalytics {
  totalCount: number;
  newCount: number;
  duplicateCount: number;
  duplicateRatePercent: number;
  totalBonusWatchMinutes: number;
  avgBonusMinutesPerCase: number;
  avgBonusMinutesPerDuplicate: number;
  byRarity: RarityTierStat[];
  dryStreakRarePlus: number;
  dryStreakEpicPlus: number;
  dryStreakLegendaryPlus: number;
}

/**
 * Compute the 95% Wilson score confidence interval (`z = 1.96`) for a binomial proportion,
 * clamped cleanly to `[0, 1]`.
 */
export function computeWilsonInterval95(
  successes: number,
  total: number,
): { low: number; high: number } {
  if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(successes)) {
    return { low: 0, high: 0 };
  }

  const n = total;
  const k = Math.max(0, Math.min(n, successes));
  const p = k / n;
  const z2 = Z_95 * Z_95;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const halfWidth = (Z_95 * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;

  const low = k <= 0 ? 0 : Math.max(0, center - halfWidth);
  const high = k >= n ? 1 : Math.min(1, center + halfWidth);

  return { low, high };
}

function matchesCaseType(recordCaseType: CaseType, target: 'daily' | 'watch_event'): boolean {
  return recordCaseType === target;
}

function filterRewardRecords(
  records: readonly RewardUnpackRecord[],
  filter?: RewardStatsFilter,
): RewardUnpackRecord[] {
  if (!filter || filter.scope === 'all') {
    return [...records];
  }
  if (filter.scope === 'daily' || filter.scope === 'watch_event') {
    const target = filter.scope;
    return records.filter((r) => matchesCaseType(r.caseType, target));
  }
  if (filter.scope === 'case_name') {
    if (filter.caseName === undefined) {
      return [];
    }
    return records.filter((r) => r.caseName === filter.caseName);
  }
  return [...records];
}

function countDryStreak(
  newestFirst: readonly RewardUnpackRecord[],
  minRank: number,
): number {
  let streak = 0;
  for (const record of newestFirst) {
    if (RARITY_META[record.rarity].rank >= minRank) {
      break;
    }
    streak += 1;
  }
  return streak;
}

/**
 * Compute empirical drop odds (with 95% Wilson CI), duplicate bonus averages,
 * and newest-first dry-streak counters for filtered reward unpacks.
 */
export function computeRewardAnalytics(
  records: RewardUnpackRecord[],
  filter?: RewardStatsFilter,
): RewardAnalytics {
  const filtered = filterRewardRecords(records, filter);
  const totalCount = filtered.length;

  let duplicateCount = 0;
  let totalBonusWatchMinutes = 0;
  const countsByTier: Record<RarityTier, number> = {
    common: 0,
    uncommon: 0,
    rare: 0,
    epic: 0,
    legendary: 0,
    mythic: 0,
  };

  for (const record of filtered) {
    countsByTier[record.rarity] += 1;
    if (record.isDuplicate) {
      duplicateCount += 1;
    }
    if (Number.isFinite(record.bonusWatchMinutes) && record.bonusWatchMinutes > 0) {
      totalBonusWatchMinutes += record.bonusWatchMinutes;
    }
  }

  const newCount = totalCount - duplicateCount;
  const duplicateRatePercent = totalCount > 0 ? (duplicateCount / totalCount) * 100 : 0;
  const avgBonusMinutesPerCase = totalCount > 0 ? totalBonusWatchMinutes / totalCount : 0;
  const avgBonusMinutesPerDuplicate =
    duplicateCount > 0 ? totalBonusWatchMinutes / duplicateCount : 0;

  const byRarity: RarityTierStat[] = RARITY_ORDER.map((tier) => {
    const count = countsByTier[tier];
    const empiricalPercent = totalCount > 0 ? (count / totalCount) * 100 : 0;
    const { low, high } = computeWilsonInterval95(count, totalCount);
    return {
      tier,
      count,
      empiricalPercent,
      ci95LowPercent: low * 100,
      ci95HighPercent: high * 100,
    };
  });

  const newestFirst = [...filtered].sort((a, b) => {
    const bMs = Date.parse(b.openedAt);
    const aMs = Date.parse(a.openedAt);
    const validB = Number.isFinite(bMs) ? bMs : 0;
    const validA = Number.isFinite(aMs) ? aMs : 0;
    return validB - validA;
  });

  return {
    totalCount,
    newCount,
    duplicateCount,
    duplicateRatePercent,
    totalBonusWatchMinutes,
    avgBonusMinutesPerCase,
    avgBonusMinutesPerDuplicate,
    byRarity,
    dryStreakRarePlus: countDryStreak(newestFirst, RARITY_META.rare.rank),
    dryStreakEpicPlus: countDryStreak(newestFirst, RARITY_META.epic.rank),
    dryStreakLegendaryPlus: countDryStreak(newestFirst, RARITY_META.legendary.rank),
  };
}
