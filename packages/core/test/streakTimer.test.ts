import { describe, it, expect } from 'vitest';
import { computeStreakTimers, isAutoClaimCutoffReached, type StreakState } from '../src/index.js';

function makeStreak(overrides: Partial<StreakState> = {}): StreakState {
  return {
    currentStreakDays: 5,
    freezeCount: 1,
    dailyClaimedForCycleKey: null,
    dailyResetAtIso: '2026-11-28T01:00:00.000Z',
    resetHourLocal: 1,
    watchCaseName: '3h Watch Case',
    watchCaseProgressMinutes: 0,
    watchCaseTargetMinutes: 180,
    watchCaseClaimedForCycleKey: null,
    updatedAt: '2026-11-27T20:00:00.000Z',
    ...overrides,
  };
}

describe('computeStreakTimers', () => {
  it('computes active cycle countdown and preserves current-cycle watch case minutes before reset', () => {
    // 3 hours before reset (2026-11-28T01:00:00.000Z) -> still in 2026-11-27 cycle
    const nowMs = Date.parse('2026-11-27T22:00:00.000Z');
    const streak = makeStreak({
      dailyResetAtIso: '2026-11-28T01:00:00.000Z',
      dailyClaimedForCycleKey: '2026-11-27',
      watchCaseProgressMinutes: 120,
      updatedAt: '2026-11-27T21:30:00.000Z',
    });

    const snap = computeStreakTimers(streak, 2, nowMs);
    expect(snap.cycleKey).toBe('2026-11-27');
    expect(snap.nextResetAtIso).toBe('2026-11-28T01:00:00.000Z');
    expect(snap.msUntilReset).toBe(3 * 3_600_000);
    expect(snap.dailyClaimedInCurrentCycle).toBe(true);
    expect(snap.streakWarningActive).toBe(false);
    expect(snap.watchCaseMinutesInCycle).toBe(120);
    expect(snap.watchCaseTargetMinutes).toBe(180);
    expect(snap.watchCaseReady).toBe(false);
  });

  it('rolls dailyResetAtIso forward in 24h increments past 01:00 AM, advances cycleKey, and resets stale watch case progress', () => {
    // 5 hours past 2026-11-28T01:00:00.000Z -> 2026-11-28T06:00:00.000Z
    const nowMs = Date.parse('2026-11-28T06:00:00.000Z');
    const streak = makeStreak({
      dailyResetAtIso: '2026-11-28T01:00:00.000Z',
      dailyClaimedForCycleKey: '2026-11-27',
      watchCaseProgressMinutes: 155,
      watchCaseClaimedForCycleKey: null,
      updatedAt: '2026-11-27T22:00:00.000Z',
    });

    const snap = computeStreakTimers(streak, 2, nowMs);
    expect(snap.cycleKey).toBe('2026-11-28');
    expect(snap.nextResetAtIso).toBe('2026-11-29T01:00:00.000Z');
    expect(snap.msUntilReset).toBe(19 * 3_600_000);
    expect(snap.dailyClaimedInCurrentCycle).toBe(false);
    expect(snap.streakWarningActive).toBe(false);
    expect(snap.watchCaseMinutesInCycle).toBe(0);
    expect(snap.watchCaseReady).toBe(false);

    // Multi-day gap: 53 hours past 2026-11-28T01:00:00.000Z -> 2026-11-30T06:00:00.000Z
    const multiDayNowMs = Date.parse('2026-11-30T06:00:00.000Z');
    const multiSnap = computeStreakTimers(streak, 2, multiDayNowMs);
    expect(multiSnap.cycleKey).toBe('2026-11-30');
    expect(multiSnap.nextResetAtIso).toBe('2026-12-01T01:00:00.000Z');
    expect(multiSnap.msUntilReset).toBe(19 * 3_600_000);
    expect(multiSnap.watchCaseMinutesInCycle).toBe(0);
  });

  it('triggers streakWarningActive within warningHoursBeforeReset only when unclaimed in current cycle', () => {
    const streak = makeStreak({
      dailyResetAtIso: '2026-11-28T01:00:00.000Z',
      dailyClaimedForCycleKey: '2026-11-26',
      updatedAt: '2026-11-27T18:00:00.000Z',
    });

    // 1.5 hours before reset with 2h warning window -> active
    const withinWindow = computeStreakTimers(streak, 2, Date.parse('2026-11-27T23:30:00.000Z'));
    expect(withinWindow.cycleKey).toBe('2026-11-27');
    expect(withinWindow.dailyClaimedInCurrentCycle).toBe(false);
    expect(withinWindow.streakWarningActive).toBe(true);

    // Claimed for current cycle -> warning false
    const claimed = computeStreakTimers(
      { ...streak, dailyClaimedForCycleKey: '2026-11-27' },
      2,
      Date.parse('2026-11-27T23:30:00.000Z'),
    );
    expect(claimed.dailyClaimedInCurrentCycle).toBe(true);
    expect(claimed.streakWarningActive).toBe(false);

    // Rolled past reset into new cycle with 20h warning window? No, with 2h window 19h left -> false,
    // and at 2026-11-28T23:30:00.000Z (1.5h before next reset) -> true!
    const nextCycleWarning = computeStreakTimers(
      { ...streak, dailyClaimedForCycleKey: '2026-11-27' },
      2,
      Date.parse('2026-11-28T23:30:00.000Z'),
    );
    expect(nextCycleWarning.cycleKey).toBe('2026-11-28');
    expect(nextCycleWarning.dailyClaimedInCurrentCycle).toBe(false);
    expect(nextCycleWarning.streakWarningActive).toBe(true);
  });

  it('marks watchCaseReady only when target minutes are met in current cycle and unclaimed', () => {
    const nowMs = Date.parse('2026-11-28T12:00:00.000Z');
    const readyStreak = makeStreak({
      dailyResetAtIso: '2026-11-29T01:00:00.000Z',
      watchCaseProgressMinutes: 180,
      watchCaseTargetMinutes: 180,
      watchCaseClaimedForCycleKey: null,
      updatedAt: '2026-11-28T11:55:00.000Z',
    });

    const readySnap = computeStreakTimers(readyStreak, 2, nowMs);
    expect(readySnap.cycleKey).toBe('2026-11-28');
    expect(readySnap.watchCaseMinutesInCycle).toBe(180);
    expect(readySnap.watchCaseReady).toBe(true);

    const alreadyClaimedSnap = computeStreakTimers(
      { ...readyStreak, watchCaseClaimedForCycleKey: '2026-11-28' },
      2,
      nowMs,
    );
    expect(alreadyClaimedSnap.watchCaseReady).toBe(false);
  });

  it('falls back to resetHourLocal when dailyResetAtIso is null', () => {
    const nowMs = Date.parse('2026-11-28T06:00:00.000Z');
    const streak = makeStreak({
      dailyResetAtIso: null,
      resetHourLocal: 1,
      watchCaseProgressMinutes: 45,
      updatedAt: '2026-11-28T05:00:00.000Z',
    });

    const snap = computeStreakTimers(streak, 2, nowMs);
    expect(snap.msUntilReset).toBeGreaterThan(0);
    expect(snap.msUntilReset).toBeLessThanOrEqual(24 * 3_600_000);
    expect(Date.parse(snap.nextResetAtIso) - nowMs).toBe(snap.msUntilReset);
    expect(snap.cycleKey).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(snap.watchCaseMinutesInCycle).toBe(45);
  });

  it('resets watchCaseMinutesInCycle when watchCaseCycleKey is from an earlier cycle even if updatedAt was bumped', () => {
    const nowMs = Date.parse('2026-11-28T10:00:00.000Z');
    const streak = makeStreak({
      dailyResetAtIso: '2026-11-29T01:00:00.000Z',
      watchCaseProgressMinutes: 180,
      watchCaseTargetMinutes: 180,
      watchCaseCycleKey: '2026-11-27',
      updatedAt: '2026-11-28T10:00:00.000Z',
    });

    const snap = computeStreakTimers(streak, 2, nowMs);
    expect(snap.cycleKey).toBe('2026-11-28');
    expect(snap.watchCaseMinutesInCycle).toBe(0);
    expect(snap.watchCaseReady).toBe(false);
  });
});

describe('isAutoClaimCutoffReached', () => {
  it('returns true when cutoffHourLocal is null or undefined', () => {
    expect(isAutoClaimCutoffReached(null, 1, Date.now())).toBe(true);
    expect(isAutoClaimCutoffReached(undefined, 1, Date.now())).toBe(true);
  });

  it('respects overnight cutoff window (e.g. cutoff 23, reset 1)', () => {
    // Construct local dates for testing
    const d14 = new Date(2026, 10, 28, 14, 0, 0); // 2:00 PM local
    const d22 = new Date(2026, 10, 28, 22, 59, 0); // 10:59 PM local
    const d23 = new Date(2026, 10, 28, 23, 0, 0); // 11:00 PM local (cutoff reached)
    const d00 = new Date(2026, 10, 29, 0, 30, 0); // 12:30 AM local (still in cutoff window before 1am reset)
    const d01 = new Date(2026, 10, 29, 1, 0, 0); // 1:00 AM local (reset hour reached)

    expect(isAutoClaimCutoffReached(23, 1, d14.getTime())).toBe(false);
    expect(isAutoClaimCutoffReached(23, 1, d22.getTime())).toBe(false);
    expect(isAutoClaimCutoffReached(23, 1, d23.getTime())).toBe(true);
    expect(isAutoClaimCutoffReached(23, 1, d00.getTime())).toBe(true);
    expect(isAutoClaimCutoffReached(23, 1, d01.getTime())).toBe(false);
  });

  it('handles same-day cutoff window (e.g. cutoff 20, reset 23)', () => {
    const d18 = new Date(2026, 10, 28, 18, 0, 0); // 6:00 PM
    const d20 = new Date(2026, 10, 28, 20, 0, 0); // 8:00 PM (cutoff)
    const d22 = new Date(2026, 10, 28, 22, 30, 0); // 10:30 PM
    const d23 = new Date(2026, 10, 28, 23, 0, 0); // 11:00 PM (reset)

    expect(isAutoClaimCutoffReached(20, 23, d18.getTime())).toBe(false);
    expect(isAutoClaimCutoffReached(20, 23, d20.getTime())).toBe(true);
    expect(isAutoClaimCutoffReached(20, 23, d22.getTime())).toBe(true);
    expect(isAutoClaimCutoffReached(20, 23, d23.getTime())).toBe(false);
  });
});
