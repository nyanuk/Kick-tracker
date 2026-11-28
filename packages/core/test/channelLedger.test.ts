import { describe, it, expect } from 'vitest';
import {
  MAX_HEARTBEAT_CREDIT_SECONDS,
  MAX_WATCH_SESSIONS,
  recordWatchHeartbeat,
  createDefaultAppState,
  type ChannelStats,
  type StreakState,
  type WatchSession,
} from '../src/index.js';

function makeStreak(overrides: Partial<StreakState> = {}): StreakState {
  return {
    ...createDefaultAppState().streakState,
    dailyResetAtIso: '2026-11-29T01:00:00.000Z',
    resetHourLocal: 1,
    watchCaseTargetMinutes: 180,
    updatedAt: '2026-11-28T10:00:00.000Z',
    ...overrides,
  };
}

describe('recordWatchHeartbeat', () => {
  it('credits active playback seconds, updates channelStats, watchSessions, and streak progress', () => {
    const streak = makeStreak({ watchCaseProgressMinutes: 10 });
    const result = recordWatchHeartbeat({}, [], streak, ['Alpha'], {
      channelSlug: ' Alpha ',
      displayName: 'Alpha',
      videoExists: true,
      paused: false,
      currentTime: 115,
      prevCurrentTime: 100,
      elapsedSinceLastHeartbeatSec: 15,
      keeperManaged: true,
      nowIso: '2026-11-28T10:00:15.000Z',
      cycleKey: '2026-11-28',
    });

    expect(result.creditedSeconds).toBe(15);
    expect(result.channelStats['alpha']).toEqual({
      slug: 'alpha',
      displayName: 'Alpha',
      totalWatchSeconds: 15,
      sessionsCount: 1,
      lastWatchedAt: '2026-11-28T10:00:15.000Z',
      lastSeenLiveAt: '2026-11-28T10:00:15.000Z',
      isPriority: true,
    });
    expect(result.watchSessions).toHaveLength(1);
    expect(result.watchSessions[0]).toMatchObject({
      channelSlug: 'alpha',
      endedAt: '2026-11-28T10:00:15.000Z',
      activeSeconds: 15,
      keeperManaged: true,
    });
    expect(result.streakState.watchCaseProgressMinutes).toBeCloseTo(10.25, 6);
    expect(result.streakState.updatedAt).toBe('2026-11-28T10:00:15.000Z');
  });

  it('caps credited seconds to <= 30 on 6-hour sleep/wake heartbeat gap', () => {
    expect(MAX_HEARTBEAT_CREDIT_SECONDS).toBe(30);

    const existingStats: Record<string, ChannelStats> = {
      alpha: {
        slug: 'alpha',
        displayName: 'Alpha',
        totalWatchSeconds: 600,
        sessionsCount: 1,
        lastWatchedAt: '2026-11-28T04:00:00.000Z',
        lastSeenLiveAt: '2026-11-28T04:00:00.000Z',
        isPriority: true,
      },
    };
    const existingSessions: WatchSession[] = [
      {
        id: 'ws-1',
        channelSlug: 'alpha',
        startedAt: '2026-11-28T03:50:00.000Z',
        endedAt: '2026-11-28T04:00:00.000Z',
        activeSeconds: 600,
        keeperManaged: true,
      },
    ];
    const streak = makeStreak({
      watchCaseProgressMinutes: 20,
      updatedAt: '2026-11-28T04:00:00.000Z',
    });

    const result = recordWatchHeartbeat(existingStats, existingSessions, streak, ['alpha'], {
      channelSlug: 'alpha',
      videoExists: true,
      paused: false,
      currentTime: 21700,
      prevCurrentTime: 100,
      elapsedSinceLastHeartbeatSec: 21600,
      keeperManaged: true,
      nowIso: '2026-11-28T10:00:00.000Z',
      cycleKey: '2026-11-28',
    });

    expect(result.creditedSeconds).toBe(30);
    expect(result.creditedSeconds).toBeLessThanOrEqual(30);
    expect(result.channelStats['alpha'].totalWatchSeconds).toBe(630);
    expect(result.streakState.watchCaseProgressMinutes).toBeCloseTo(20.5, 6);
    // Sleep/wake gap > 120s also splits into a new WatchSession
    expect(result.watchSessions).toHaveLength(2);
    expect(result.watchSessions[1].activeSeconds).toBe(30);
    expect(result.channelStats['alpha'].sessionsCount).toBe(2);
  });

  it('credits 0 when paused, video missing, playback stalled, or prevCurrentTime is null', () => {
    const streak = makeStreak({ watchCaseProgressMinutes: 15 });
    const baseInput = {
      channelSlug: 'alpha',
      videoExists: true,
      paused: false,
      currentTime: 115,
      prevCurrentTime: 100,
      elapsedSinceLastHeartbeatSec: 15,
      keeperManaged: true,
      nowIso: '2026-11-28T10:00:15.000Z',
      cycleKey: '2026-11-28',
    };

    const pausedRes = recordWatchHeartbeat({}, [], streak, ['alpha'], {
      ...baseInput,
      paused: true,
    });
    expect(pausedRes.creditedSeconds).toBe(0);
    expect(pausedRes.watchSessions).toHaveLength(0);
    expect(pausedRes.streakState.watchCaseProgressMinutes).toBe(15);

    const noVideoRes = recordWatchHeartbeat({}, [], streak, ['alpha'], {
      ...baseInput,
      videoExists: false,
    });
    expect(noVideoRes.creditedSeconds).toBe(0);
    expect(noVideoRes.watchSessions).toHaveLength(0);

    const stalledRes = recordWatchHeartbeat({}, [], streak, ['alpha'], {
      ...baseInput,
      currentTime: 100,
      prevCurrentTime: 100,
    });
    expect(stalledRes.creditedSeconds).toBe(0);
    expect(stalledRes.watchSessions).toHaveLength(0);

    const firstTickRes = recordWatchHeartbeat({}, [], streak, ['alpha'], {
      ...baseInput,
      prevCurrentTime: null,
    });
    expect(firstTickRes.creditedSeconds).toBe(0);
    expect(firstTickRes.watchSessions).toHaveLength(0);
  });

  it('resets watchCaseProgressMinutes when streak belongs to a prior cycle and preserves within active cycle', () => {
    // Prior cycle before 2026-11-28T01:00:00.000Z -> heartbeat at 2026-11-28T01:05:00.000Z resets progress
    const priorCycleStreak = makeStreak({
      dailyResetAtIso: '2026-11-28T01:00:00.000Z',
      watchCaseProgressMinutes: 140,
      updatedAt: '2026-11-28T00:50:00.000Z',
    });

    const rolledRes = recordWatchHeartbeat({}, [], priorCycleStreak, ['alpha'], {
      channelSlug: 'alpha',
      videoExists: true,
      paused: false,
      currentTime: 130,
      prevCurrentTime: 100,
      elapsedSinceLastHeartbeatSec: 30,
      keeperManaged: true,
      nowIso: '2026-11-28T01:05:00.000Z',
      cycleKey: '2026-11-28',
    });
    expect(rolledRes.creditedSeconds).toBe(30);
    expect(rolledRes.streakState.watchCaseProgressMinutes).toBeCloseTo(0.5, 6);

    // Same cycle across midnight UTC before 01:00:00Z reset -> preserves 140 and adds 0.5
    const sameCycleStreak = makeStreak({
      dailyResetAtIso: '2026-11-28T01:00:00.000Z',
      watchCaseProgressMinutes: 140,
      updatedAt: '2026-11-27T23:55:00.000Z',
    });
    const sameCycleRes = recordWatchHeartbeat({}, [], sameCycleStreak, ['alpha'], {
      channelSlug: 'alpha',
      videoExists: true,
      paused: false,
      currentTime: 130,
      prevCurrentTime: 100,
      elapsedSinceLastHeartbeatSec: 30,
      keeperManaged: true,
      nowIso: '2026-11-28T00:10:00.000Z',
      cycleKey: '2026-11-27',
    });
    expect(sameCycleRes.streakState.watchCaseProgressMinutes).toBeCloseTo(140.5, 6);
  });

  it('extends active WatchSession within 120s and splits on channel change or > 120s gap while capping at 1,000', () => {
    const streak = makeStreak();
    const t0 = recordWatchHeartbeat({}, [], streak, ['alpha'], {
      channelSlug: 'alpha',
      videoExists: true,
      paused: false,
      currentTime: 20,
      prevCurrentTime: 5,
      elapsedSinceLastHeartbeatSec: 15,
      keeperManaged: true,
      nowIso: '2026-11-28T10:00:15.000Z',
      cycleKey: '2026-11-28',
    });

    // 60s later on same channel -> extends same session
    const t1 = recordWatchHeartbeat(t0.channelStats, t0.watchSessions, t0.streakState, ['alpha'], {
      channelSlug: 'ALPHA',
      videoExists: true,
      paused: false,
      currentTime: 80,
      prevCurrentTime: 20,
      elapsedSinceLastHeartbeatSec: 20,
      keeperManaged: true,
      nowIso: '2026-11-28T10:01:15.000Z',
      cycleKey: '2026-11-28',
    });
    expect(t1.watchSessions).toHaveLength(1);
    expect(t1.watchSessions[0].activeSeconds).toBe(35);
    expect(t1.watchSessions[0].endedAt).toBe('2026-11-28T10:01:15.000Z');
    expect(t1.channelStats['alpha'].sessionsCount).toBe(1);

    // 150s later (> 120s gap) on same channel -> splits session
    const t2 = recordWatchHeartbeat(t1.channelStats, t1.watchSessions, t1.streakState, ['alpha'], {
      channelSlug: 'alpha',
      videoExists: true,
      paused: false,
      currentTime: 230,
      prevCurrentTime: 80,
      elapsedSinceLastHeartbeatSec: 15,
      keeperManaged: true,
      nowIso: '2026-11-28T10:03:45.000Z',
      cycleKey: '2026-11-28',
    });
    expect(t2.watchSessions).toHaveLength(2);
    expect(t2.watchSessions[1].activeSeconds).toBe(15);
    expect(t2.channelStats['alpha'].sessionsCount).toBe(2);

    // Channel change within 15s -> splits session
    const t3 = recordWatchHeartbeat(t2.channelStats, t2.watchSessions, t2.streakState, ['alpha'], {
      channelSlug: 'beta',
      videoExists: true,
      paused: false,
      currentTime: 30,
      prevCurrentTime: 15,
      elapsedSinceLastHeartbeatSec: 15,
      keeperManaged: true,
      nowIso: '2026-11-28T10:04:00.000Z',
      cycleKey: '2026-11-28',
    });
    expect(t3.watchSessions).toHaveLength(3);
    expect(t3.watchSessions[2].channelSlug).toBe('beta');
    expect(t3.channelStats['beta'].sessionsCount).toBe(1);
    expect(t3.channelStats['beta'].isPriority).toBe(false);

    // Ring buffer cap at MAX_WATCH_SESSIONS (1,000)
    const fullSessions: WatchSession[] = Array.from({ length: MAX_WATCH_SESSIONS }, (_, idx) => ({
      id: `ws-${idx}`,
      channelSlug: 'other',
      startedAt: '2026-11-28T08:00:00.000Z',
      endedAt: '2026-11-28T08:01:00.000Z',
      activeSeconds: 60,
      keeperManaged: true,
    }));
    const capped = recordWatchHeartbeat({}, fullSessions, streak, ['alpha'], {
      channelSlug: 'alpha',
      videoExists: true,
      paused: false,
      currentTime: 30,
      prevCurrentTime: 15,
      elapsedSinceLastHeartbeatSec: 15,
      keeperManaged: true,
      nowIso: '2026-11-28T10:05:00.000Z',
      cycleKey: '2026-11-28',
    });
    expect(capped.watchSessions).toHaveLength(MAX_WATCH_SESSIONS);
    expect(capped.watchSessions[0].id).toBe('ws-1');
    expect(capped.watchSessions[MAX_WATCH_SESSIONS - 1].channelSlug).toBe('alpha');
  });
});
