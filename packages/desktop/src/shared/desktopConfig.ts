export type DesktopWorkerMode = 'hidden' | 'offscreen_1fps' | 'micro_window';

export interface DesktopConfig {
  workerMode: DesktopWorkerMode;
  resourceSaverEnabled: boolean;
  startMinimizedToTray: boolean;
  xpStagnationThresholdMinutes: number;
  /** Automatically start signed-in Kick/Twitch background farming after the PC is idle. */
  autoStartOnIdleEnabled: boolean;
  /** Minutes of OS inactivity before background farming auto-starts (default 30). */
  autoStartOnIdleMinutes: number;
  /** Optional GitHub token (Contents: Read) used to check/download private-repo releases. */
  githubUpdateToken: string | null;
  /** Optional Discord Bot token used by Badge Radar to read a badge-alert channel. */
  discordBotToken: string | null;
  /** Optional Discord Channel ID to scan for obtainable badge announcements. */
  discordChannelId: string | null;
}

export const MIN_XP_STAGNATION_THRESHOLD_MINUTES = 1;
export const MAX_XP_STAGNATION_THRESHOLD_MINUTES = 240;
export const MIN_AUTO_START_IDLE_MINUTES = 5;
export const MAX_AUTO_START_IDLE_MINUTES = 240;

const VALID_WORKER_MODES: readonly DesktopWorkerMode[] = [
  'hidden',
  'offscreen_1fps',
  'micro_window',
];

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Create the canonical default DesktopConfig.
 */
export function createDefaultDesktopConfig(): DesktopConfig {
  return {
    workerMode: 'hidden',
    resourceSaverEnabled: true,
    startMinimizedToTray: false,
    xpStagnationThresholdMinutes: 25,
    autoStartOnIdleEnabled: true,
    autoStartOnIdleMinutes: 30,
    githubUpdateToken: null,
    discordBotToken: null,
    discordChannelId: null,
  };
}

/**
 * Normalize an untrusted DesktopConfig object, clamping numeric bounds and
 * falling back to defaults for any invalid or missing fields.
 */
export function normalizeDesktopConfig(raw: unknown): DesktopConfig {
  const defaults = createDefaultDesktopConfig();
  if (!isPlainObject(raw)) {
    return defaults;
  }

  const workerMode =
    typeof raw.workerMode === 'string' &&
    (VALID_WORKER_MODES as readonly string[]).includes(raw.workerMode)
      ? (raw.workerMode as DesktopWorkerMode)
      : defaults.workerMode;

  const resourceSaverEnabled =
    typeof raw.resourceSaverEnabled === 'boolean'
      ? raw.resourceSaverEnabled
      : defaults.resourceSaverEnabled;

  const startMinimizedToTray =
    typeof raw.startMinimizedToTray === 'boolean'
      ? raw.startMinimizedToTray
      : defaults.startMinimizedToTray;

  let xpStagnationThresholdMinutes = defaults.xpStagnationThresholdMinutes;
  if (
    typeof raw.xpStagnationThresholdMinutes === 'number' &&
    Number.isFinite(raw.xpStagnationThresholdMinutes)
  ) {
    xpStagnationThresholdMinutes = Math.min(
      MAX_XP_STAGNATION_THRESHOLD_MINUTES,
      Math.max(
        MIN_XP_STAGNATION_THRESHOLD_MINUTES,
        Math.round(raw.xpStagnationThresholdMinutes),
      ),
    );
  }

  const autoStartOnIdleEnabled =
    typeof raw.autoStartOnIdleEnabled === 'boolean'
      ? raw.autoStartOnIdleEnabled
      : defaults.autoStartOnIdleEnabled;

  let autoStartOnIdleMinutes = defaults.autoStartOnIdleMinutes;
  if (
    typeof raw.autoStartOnIdleMinutes === 'number' &&
    Number.isFinite(raw.autoStartOnIdleMinutes)
  ) {
    autoStartOnIdleMinutes = Math.min(
      MAX_AUTO_START_IDLE_MINUTES,
      Math.max(MIN_AUTO_START_IDLE_MINUTES, Math.round(raw.autoStartOnIdleMinutes)),
    );
  }

  const githubUpdateToken =
    typeof raw.githubUpdateToken === 'string' && raw.githubUpdateToken.trim() !== ''
      ? raw.githubUpdateToken.trim()
      : null;

  const discordBotToken =
    typeof raw.discordBotToken === 'string' && raw.discordBotToken.trim() !== ''
      ? raw.discordBotToken.trim()
      : null;

  const discordChannelId =
    typeof raw.discordChannelId === 'string' && raw.discordChannelId.trim() !== ''
      ? raw.discordChannelId.trim()
      : null;

  return {
    workerMode,
    resourceSaverEnabled,
    startMinimizedToTray,
    xpStagnationThresholdMinutes,
    autoStartOnIdleEnabled,
    autoStartOnIdleMinutes,
    githubUpdateToken,
    discordBotToken,
    discordChannelId,
  };
}
