import { computeStreakTimers } from '../rewards/streakTimer.js';
import {
  appendWatchSession,
  createDefaultAppState,
  type ChannelStats,
  type StreakState,
  type WatchSession,
} from '../storage/schema.js';

export const MAX_HEARTBEAT_CREDIT_SECONDS = 30;
const SESSION_SPLIT_GAP_SECONDS = 120;

export interface HeartbeatCreditInput {
  channelSlug: string;
  displayName?: string;
  videoExists: boolean;
  paused: boolean;
  currentTime: number;
  prevCurrentTime: number | null;
  elapsedSinceLastHeartbeatSec: number;
  keeperManaged: boolean;
  nowIso: string;
  cycleKey: string;
}

export interface WatchHeartbeatResult {
  channelStats: Record<string, ChannelStats>;
  watchSessions: WatchSession[];
  streakState: StreakState;
  creditedSeconds: number;
}

function normalizeSlug(slug: string): string {
  return slug.trim().toLowerCase();
}

function isSessionGapExceeded(
  prevEndedAtIso: string,
  nowIso: string,
  elapsedSinceLastHeartbeatSec: number,
): boolean {
  if (elapsedSinceLastHeartbeatSec > SESSION_SPLIT_GAP_SECONDS) {
    return true;
  }
  const prevEndedMs = Date.parse(prevEndedAtIso);
  const nowMs = Date.parse(nowIso);
  if (Number.isFinite(prevEndedMs) && Number.isFinite(nowMs)) {
    return (nowMs - prevEndedMs) / 1000 > SESSION_SPLIT_GAP_SECONDS;
  }
  return false;
}

function resolveSessionStartIso(nowIso: string, creditedSeconds: number): string {
  const nowMs = Date.parse(nowIso);
  if (!Number.isFinite(nowMs)) {
    return nowIso;
  }
  return new Date(nowMs - creditedSeconds * 1000).toISOString();
}

function resolveBaseWatchCaseMinutes(
  streak: StreakState,
  nowIso: string,
  cycleKey: string,
): number {
  const rawProgress =
    Number.isFinite(streak.watchCaseProgressMinutes) && streak.watchCaseProgressMinutes > 0
      ? streak.watchCaseProgressMinutes
      : 0;

  if (typeof streak.watchCaseCycleKey === 'string' && streak.watchCaseCycleKey.length > 0) {
    return streak.watchCaseCycleKey === cycleKey ? rawProgress : 0;
  }

  if (!streak.updatedAt) {
    return rawProgress;
  }

  const nowMs = Date.parse(nowIso);
  if (Number.isFinite(nowMs)) {
    const timerAtNow = computeStreakTimers(streak, 0, nowMs);
    if (timerAtNow.cycleKey === cycleKey) {
      return timerAtNow.watchCaseMinutesInCycle;
    }
  }

  const updatedMs = Date.parse(streak.updatedAt);
  if (Number.isFinite(updatedMs)) {
    const updatedCycleKey = computeStreakTimers(streak, 0, updatedMs).cycleKey;
    if (updatedCycleKey !== cycleKey) {
      return 0;
    }
  }

  return rawProgress;
}

/**
 * Credit active playback watch time from a heartbeat tick, capping credited
 * seconds at `MAX_HEARTBEAT_CREDIT_SECONDS` (30s) to guard against sleep/wake jumps,
 * splitting `WatchSession` records on channel switch or >120s gap, and resetting
 * daily watch-case progress cleanly on cycle rollover.
 */
export function recordWatchHeartbeat(
  channelStats: Record<string, ChannelStats>,
  watchSessions: WatchSession[],
  streak: StreakState,
  priorityChannels: string[],
  input: HeartbeatCreditInput,
): WatchHeartbeatResult {
  const slug = normalizeSlug(input.channelSlug);
  const isActivelyPlaying =
    Boolean(slug) &&
    input.videoExists &&
    !input.paused &&
    input.prevCurrentTime !== null &&
    Number.isFinite(input.prevCurrentTime) &&
    Number.isFinite(input.currentTime) &&
    input.currentTime > input.prevCurrentTime;

  const rawElapsed = Number.isFinite(input.elapsedSinceLastHeartbeatSec)
    ? Math.max(0, Math.floor(input.elapsedSinceLastHeartbeatSec))
    : 0;

  const creditedSeconds = isActivelyPlaying
    ? Math.min(MAX_HEARTBEAT_CREDIT_SECONDS, rawElapsed)
    : 0;

  if (creditedSeconds === 0) {
    return {
      channelStats,
      watchSessions,
      streakState: streak,
      creditedSeconds: 0,
    };
  }

  const normalizedPriorities = priorityChannels.map(normalizeSlug).filter(Boolean);
  const lastSession = watchSessions[watchSessions.length - 1];
  const canExtendSession =
    Boolean(lastSession) &&
    normalizeSlug(lastSession.channelSlug) === slug &&
    !isSessionGapExceeded(lastSession.endedAt, input.nowIso, input.elapsedSinceLastHeartbeatSec);

  let nextWatchSessions: WatchSession[];
  const startedNewSession = !canExtendSession;

  if (canExtendSession && lastSession) {
    nextWatchSessions = [
      ...watchSessions.slice(0, -1),
      {
        ...lastSession,
        endedAt: input.nowIso,
        activeSeconds: lastSession.activeSeconds + creditedSeconds,
        keeperManaged: input.keeperManaged,
      },
    ];
  } else {
    const startedAt = resolveSessionStartIso(input.nowIso, creditedSeconds);
    const newSession: WatchSession = {
      id: `ws_${slug}_${startedAt}_${watchSessions.length}`,
      channelSlug: slug,
      startedAt,
      endedAt: input.nowIso,
      activeSeconds: creditedSeconds,
      keeperManaged: input.keeperManaged,
    };
    nextWatchSessions = appendWatchSession(
      { ...createDefaultAppState(), watchSessions },
      newSession,
    ).watchSessions;
  }

  const existingStats = channelStats[slug];
  const nextChannelStats: Record<string, ChannelStats> = {
    ...channelStats,
    [slug]: {
      slug,
      displayName: input.displayName?.trim() || existingStats?.displayName || slug,
      totalWatchSeconds: (existingStats?.totalWatchSeconds ?? 0) + creditedSeconds,
      sessionsCount: (existingStats?.sessionsCount ?? 0) + (startedNewSession ? 1 : 0),
      lastWatchedAt: input.nowIso,
      lastSeenLiveAt: input.nowIso,
      isPriority: normalizedPriorities.includes(slug),
    },
  };

  const baseWatchCaseMinutes = resolveBaseWatchCaseMinutes(streak, input.nowIso, input.cycleKey);
  const nextStreakState: StreakState = {
    ...streak,
    watchCaseProgressMinutes: baseWatchCaseMinutes + creditedSeconds / 60,
    watchCaseCycleKey: input.cycleKey,
    updatedAt: input.nowIso,
  };

  return {
    channelStats: nextChannelStats,
    watchSessions: nextWatchSessions,
    streakState: nextStreakState,
    creditedSeconds,
  };
}
