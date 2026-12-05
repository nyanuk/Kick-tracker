import type { AppState, LifetimeStats } from './schema.js';
import { createDefaultLifetimeStats } from './schema.js';

/** What the app gained between two states. Every field is a non-negative delta. */
export interface LifetimeDelta {
  watchSeconds?: number;
  sessionCount?: number;
  rewardsUnpacked?: number;
  dropsClaimed?: number;
  challengesClaimed?: number;
  xpGained?: number;
  levelsGained?: number;
}

function positive(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function sumWatchSeconds(state: AppState): number {
  let total = 0;
  for (const stats of Object.values(state.channelStats)) {
    const seconds = stats?.totalWatchSeconds;
    if (typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0) {
      total += seconds;
    }
  }
  return total;
}

function lastSessionId(state: AppState): string | null {
  const last = state.watchSessions[state.watchSessions.length - 1];
  return last ? last.id : null;
}

/**
 * Fold a delta into the running totals. Counters only ever go up, so a state
 * rollback or a re-import can never shrink the lifetime record.
 */
export function accumulateLifetimeStats(
  prev: LifetimeStats | undefined,
  delta: LifetimeDelta,
  nowIso: string,
): LifetimeStats {
  const base = prev ?? createDefaultLifetimeStats();
  const touched =
    positive(delta.watchSeconds ?? 0) +
      positive(delta.sessionCount ?? 0) +
      positive(delta.rewardsUnpacked ?? 0) +
      positive(delta.dropsClaimed ?? 0) +
      positive(delta.challengesClaimed ?? 0) +
      positive(delta.xpGained ?? 0) +
      positive(delta.levelsGained ?? 0) >
    0;
  if (!touched) return base;

  return {
    firstTrackedAt: base.firstTrackedAt ?? nowIso,
    lastUpdatedAt: nowIso,
    watchSeconds: base.watchSeconds + positive(delta.watchSeconds ?? 0),
    sessionCount: base.sessionCount + positive(delta.sessionCount ?? 0),
    rewardsUnpacked: base.rewardsUnpacked + positive(delta.rewardsUnpacked ?? 0),
    dropsClaimed: base.dropsClaimed + positive(delta.dropsClaimed ?? 0),
    challengesClaimed: base.challengesClaimed + positive(delta.challengesClaimed ?? 0),
    xpGained: base.xpGained + positive(delta.xpGained ?? 0),
    levelsGained: base.levelsGained + positive(delta.levelsGained ?? 0),
  };
}

/**
 * Work out what was gained between two consecutive states. Only growth counts:
 * the capped history arrays (watch sessions, XP samples) lose their oldest
 * entries over time, so these deltas are the only lasting record of them.
 */
export function diffLifetime(prev: AppState, next: AppState): LifetimeDelta {
  const delta: LifetimeDelta = {};

  const watchDelta = sumWatchSeconds(next) - sumWatchSeconds(prev);
  if (watchDelta > 0) delta.watchSeconds = watchDelta;

  const prevSessionId = lastSessionId(prev);
  const nextSessionId = lastSessionId(next);
  if (nextSessionId !== null && nextSessionId !== prevSessionId) {
    delta.sessionCount = 1;
  }

  const rewardDelta = next.rewardUnpacks.length - prev.rewardUnpacks.length;
  if (rewardDelta > 0) delta.rewardsUnpacked = rewardDelta;

  const prevProfile = prev.profileProgress;
  const nextProfile = next.profileProgress;
  if (prevProfile && nextProfile) {
    if (
      typeof prevProfile.totalXp === 'number' &&
      typeof nextProfile.totalXp === 'number' &&
      nextProfile.totalXp > prevProfile.totalXp
    ) {
      delta.xpGained = nextProfile.totalXp - prevProfile.totalXp;
    }
    if (nextProfile.level > prevProfile.level) {
      delta.levelsGained = nextProfile.level - prevProfile.level;
    }
  }

  return delta;
}

export interface LifetimeChannelTotal {
  slug: string;
  watchSeconds: number;
}

/** Everything the app has collected on this account, ready to display. */
export interface LifetimeSummary {
  firstTrackedAt: string | null;
  lastUpdatedAt: string | null;
  /** Kick watch time the app credited, all time. */
  watchSeconds: number;
  /** Twitch watch time the app credited, all time (0 when Twitch is unused). */
  twitchWatchSeconds: number;
  totalWatchSeconds: number;
  sessionCount: number;
  rewardsUnpacked: number;
  dropsClaimed: number;
  challengesClaimed: number;
  xpGained: number;
  levelsGained: number;
  currentLevel: number | null;
  channelsTracked: number;
  collectiblesOwned: number;
  topChannels: LifetimeChannelTotal[];
}

/**
 * Build the all-time summary. Watch seconds and reward counts come from the
 * uncapped ledgers; the rest comes from the lifetime counters, which outlive
 * the trimmed history arrays.
 */
export function summarizeLifetime(state: AppState, topChannelCount = 5): LifetimeSummary {
  const stats = state.lifetimeStats ?? createDefaultLifetimeStats();

  // The channel ledger is never trimmed, so it is the better source where the
  // two disagree (an older install has no counters at all).
  const ledgerWatchSeconds = sumWatchSeconds(state);
  const watchSeconds = Math.max(ledgerWatchSeconds, stats.watchSeconds);

  let twitchWatchSeconds = 0;
  for (const chan of Object.values(state.twitch?.channelStats ?? {})) {
    const seconds = chan?.totalWatchSeconds;
    if (typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0) {
      twitchWatchSeconds += seconds;
    }
  }

  const topChannels = Object.entries(state.channelStats)
    .map(([slug, chan]) => ({
      slug,
      watchSeconds: Number.isFinite(chan?.totalWatchSeconds) ? chan.totalWatchSeconds : 0,
    }))
    .filter((entry) => entry.watchSeconds > 0)
    .sort((a, b) => b.watchSeconds - a.watchSeconds || a.slug.localeCompare(b.slug))
    .slice(0, Math.max(0, topChannelCount));

  return {
    firstTrackedAt: stats.firstTrackedAt,
    lastUpdatedAt: stats.lastUpdatedAt,
    watchSeconds,
    twitchWatchSeconds,
    totalWatchSeconds: watchSeconds + twitchWatchSeconds,
    sessionCount: Math.max(stats.sessionCount, state.watchSessions.length),
    rewardsUnpacked: Math.max(stats.rewardsUnpacked, state.rewardUnpacks.length),
    dropsClaimed: stats.dropsClaimed,
    challengesClaimed: stats.challengesClaimed,
    xpGained: stats.xpGained,
    levelsGained: stats.levelsGained,
    currentLevel: state.profileProgress?.level ?? null,
    channelsTracked: Object.keys(state.channelStats).length,
    collectiblesOwned: (state.collectiblesCatalog ?? []).length,
    topChannels,
  };
}
