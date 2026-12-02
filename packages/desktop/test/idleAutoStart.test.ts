import { describe, expect, it } from 'vitest';
import {
  createDefaultDesktopConfig,
  MAX_AUTO_START_IDLE_MINUTES,
  MIN_AUTO_START_IDLE_MINUTES,
  normalizeDesktopConfig,
} from '../src/shared/desktopConfig.js';
import { evaluateSystemIdleAutoStart } from '../src/main/idleAutoStart.js';

describe('evaluateSystemIdleAutoStart & DesktopConfig idle settings', () => {
  it('defaults autoStartOnIdleEnabled to true and 30 minutes, clamping invalid bounds', () => {
    const defaults = createDefaultDesktopConfig();
    expect(defaults.autoStartOnIdleEnabled).toBe(true);
    expect(defaults.autoStartOnIdleMinutes).toBe(30);

    expect(normalizeDesktopConfig({ autoStartOnIdleMinutes: 1 }).autoStartOnIdleMinutes).toBe(
      MIN_AUTO_START_IDLE_MINUTES,
    );
    expect(normalizeDesktopConfig({ autoStartOnIdleMinutes: 999 }).autoStartOnIdleMinutes).toBe(
      MAX_AUTO_START_IDLE_MINUTES,
    );
    expect(
      normalizeDesktopConfig({ autoStartOnIdleEnabled: false }).autoStartOnIdleEnabled,
    ).toBe(false);
  });

  it('does not start below 30m idle and starts eligible stopped platforms at >= 30m once per idle period', () => {
    const below = evaluateSystemIdleAutoStart({
      idleSeconds: 29 * 60 + 59,
      enabled: true,
      thresholdMinutes: 30,
      wasTriggeredThisIdlePeriod: false,
      kick: { enabled: false, canAutoStart: true },
      twitch: { enabled: false, canAutoStart: true },
    });
    expect(below).toEqual({ startKick: false, startTwitch: false, nextTriggered: false });

    const atThreshold = evaluateSystemIdleAutoStart({
      idleSeconds: 30 * 60,
      enabled: true,
      thresholdMinutes: 30,
      wasTriggeredThisIdlePeriod: false,
      kick: { enabled: false, canAutoStart: true },
      twitch: { enabled: false, canAutoStart: true },
    });
    expect(atThreshold).toEqual({ startKick: true, startTwitch: true, nextTriggered: true });

    // Does not re-trigger while still in the same idle period
    const stillIdle = evaluateSystemIdleAutoStart({
      idleSeconds: 45 * 60,
      enabled: true,
      thresholdMinutes: 30,
      wasTriggeredThisIdlePeriod: true,
      kick: { enabled: false, canAutoStart: true },
      twitch: { enabled: false, canAutoStart: true },
    });
    expect(stillIdle).toEqual({ startKick: false, startTwitch: false, nextTriggered: true });

    // Resets cleanly once the user becomes active again (< 60s idle)
    const activeAgain = evaluateSystemIdleAutoStart({
      idleSeconds: 10,
      enabled: true,
      thresholdMinutes: 30,
      wasTriggeredThisIdlePeriod: true,
      kick: { enabled: false, canAutoStart: true },
      twitch: { enabled: false, canAutoStart: true },
    });
    expect(activeAgain).toEqual({ startKick: false, startTwitch: false, nextTriggered: false });
  });

  it('skips unsigned/disabled platforms and respects feature toggle', () => {
    expect(
      evaluateSystemIdleAutoStart({
        idleSeconds: 35 * 60,
        enabled: false,
        thresholdMinutes: 30,
        wasTriggeredThisIdlePeriod: false,
        kick: { enabled: false, canAutoStart: true },
        twitch: { enabled: false, canAutoStart: true },
      }),
    ).toEqual({ startKick: false, startTwitch: false, nextTriggered: false });

    expect(
      evaluateSystemIdleAutoStart({
        idleSeconds: 35 * 60,
        enabled: true,
        thresholdMinutes: 30,
        wasTriggeredThisIdlePeriod: false,
        kick: { enabled: true, canAutoStart: true },
        twitch: { enabled: false, canAutoStart: false },
      }),
    ).toEqual({ startKick: false, startTwitch: false, nextTriggered: false });
  });
});
