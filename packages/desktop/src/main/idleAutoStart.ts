export interface IdleAutoStartInput {
  idleSeconds: number;
  enabled: boolean;
  thresholdMinutes: number;
  wasTriggeredThisIdlePeriod: boolean;
  kick: {
    enabled: boolean;
    canAutoStart: boolean;
  };
  twitch: {
    enabled: boolean;
    canAutoStart: boolean;
  };
}

export interface IdleAutoStartDecision {
  startKick: boolean;
  startTwitch: boolean;
  nextTriggered: boolean;
}

const ACTIVE_RESET_IDLE_SECONDS = 60;

/**
 * Decide whether background farming should auto-start after prolonged PC inactivity.
 * Triggers at most once per continuous idle period and resets once the user is active again.
 */
export function evaluateSystemIdleAutoStart(input: IdleAutoStartInput): IdleAutoStartDecision {
  if (!input.enabled || !Number.isFinite(input.idleSeconds) || input.idleSeconds < 0) {
    return { startKick: false, startTwitch: false, nextTriggered: false };
  }

  if (input.idleSeconds < ACTIVE_RESET_IDLE_SECONDS) {
    return { startKick: false, startTwitch: false, nextTriggered: false };
  }

  const thresholdSeconds = Math.max(60, Math.round(input.thresholdMinutes) * 60);
  if (input.idleSeconds < thresholdSeconds) {
    return {
      startKick: false,
      startTwitch: false,
      nextTriggered: input.wasTriggeredThisIdlePeriod,
    };
  }

  if (input.wasTriggeredThisIdlePeriod) {
    return { startKick: false, startTwitch: false, nextTriggered: true };
  }

  const startKick = !input.kick.enabled && input.kick.canAutoStart;
  const startTwitch = !input.twitch.enabled && input.twitch.canAutoStart;

  return {
    startKick,
    startTwitch,
    nextTriggered: startKick || startTwitch,
  };
}
