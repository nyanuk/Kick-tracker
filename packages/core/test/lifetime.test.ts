import { describe, expect, it } from 'vitest';
import {
  accumulateLifetimeStats,
  createDefaultAppState,
  createDefaultLifetimeStats,
  diffLifetime,
  summarizeLifetime,
  type AppState,
  type ChannelStats,
  type WatchSession,
} from '../src/index.js';

function channel(slug: string, totalWatchSeconds: number): ChannelStats {
  return {
    slug,
    totalWatchSeconds,
    sessionsCount: 1,
    lastWatchedAt: '2026-12-01T10:00:00.000Z',
    lastSeenLiveAt: null,
    isPriority: false,
  } as ChannelStats;
}

function session(id: string): WatchSession {
  return {
    id,
    channelSlug: 'xqc',
    startedAt: '2026-12-01T10:00:00.000Z',
    endedAt: '2026-12-01T10:30:00.000Z',
    activeSeconds: 1800,
    keeperManaged: true,
  };
}

describe('lifetime stats', () => {
  it('accumulates only positive deltas and stamps the first tracked time once', () => {
    const first = accumulateLifetimeStats(
      undefined,
      { watchSeconds: 120, sessionCount: 1 },
      '2026-12-01T10:00:00.000Z',
    );
    expect(first.firstTrackedAt).toBe('2026-12-01T10:00:00.000Z');
    expect(first.watchSeconds).toBe(120);
    expect(first.sessionCount).toBe(1);

    const second = accumulateLifetimeStats(
      first,
      { watchSeconds: 60, rewardsUnpacked: 2 },
      '2026-12-02T10:00:00.000Z',
    );
    expect(second.firstTrackedAt).toBe('2026-12-01T10:00:00.000Z');
    expect(second.lastUpdatedAt).toBe('2026-12-02T10:00:00.000Z');
    expect(second.watchSeconds).toBe(180);
    expect(second.rewardsUnpacked).toBe(2);

    // Negative or zero deltas never shrink the record and never touch the dates.
    const third = accumulateLifetimeStats(
      second,
      { watchSeconds: -500, sessionCount: 0 },
      '2026-12-03T10:00:00.000Z',
    );
    expect(third).toEqual(second);
  });

  it('diffs two states into what was gained', () => {
    const prev: AppState = {
      ...createDefaultAppState(),
      channelStats: { xqc: channel('xqc', 600) },
      watchSessions: [session('ws_1')],
      profileProgress: {
        username: 'nanuk007',
        level: 64,
        progressXp: 10,
        xpToNextLevel: 100,
        totalXp: 5000,
        percentToNextLevel: 10,
        source: 'api',
        updatedAt: '2026-12-01T10:00:00.000Z',
      },
    };
    const next: AppState = {
      ...prev,
      channelStats: { xqc: channel('xqc', 900) },
      watchSessions: [session('ws_1'), session('ws_2')],
      rewardUnpacks: [
        {
          id: 'r1',
          dedupeKey: 'k1',
          openedAt: '2026-12-01T10:05:00.000Z',
          caseType: 'daily',
          caseName: 'Daily',
          itemName: 'Emote',
          itemCategory: 'emote',
          rarity: 'common',
          isDuplicate: false,
          bonusWatchMinutes: 0,
          source: 'auto_api',
        },
      ],
      profileProgress: {
        ...prev.profileProgress!,
        level: 65,
        totalXp: 5400,
      },
    };

    expect(diffLifetime(prev, next)).toEqual({
      watchSeconds: 300,
      sessionCount: 1,
      rewardsUnpacked: 1,
      xpGained: 400,
      levelsGained: 1,
    });

    // Identical states gain nothing.
    expect(diffLifetime(next, next)).toEqual({});
  });

  it('summarizes from the uncapped ledgers and prefers the larger source', () => {
    const state: AppState = {
      ...createDefaultAppState(),
      channelStats: {
        xqc: channel('xqc', 7200),
        rog_journey: channel('rog_journey', 3600),
      },
      lifetimeStats: {
        ...createDefaultLifetimeStats(),
        // Lower than the ledger: the ledger wins.
        watchSeconds: 10,
        // Higher than the kept sessions: the counter wins.
        sessionCount: 1200,
        dropsClaimed: 7,
      },
    };

    const summary = summarizeLifetime(state);
    expect(summary.watchSeconds).toBe(10800);
    expect(summary.sessionCount).toBe(1200);
    expect(summary.dropsClaimed).toBe(7);
    expect(summary.channelsTracked).toBe(2);
    expect(summary.topChannels).toEqual([
      { slug: 'xqc', watchSeconds: 7200 },
      { slug: 'rog_journey', watchSeconds: 3600 },
    ]);
    expect(summary.totalWatchSeconds).toBe(10800);
  });
});
