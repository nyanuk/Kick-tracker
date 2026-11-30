export type DesktopWorkerMode = 'hidden' | 'offscreen_1fps' | 'micro_window';

export interface DesktopConfig {
  workerMode: DesktopWorkerMode;
  resourceSaverEnabled: boolean;
  startMinimizedToTray: boolean;
  xpStagnationThresholdMinutes: number;
  /** Optional GitHub token (Contents: Read) used to check/download private-repo releases. */
  githubUpdateToken: string | null;
}

export const MIN_XP_STAGNATION_THRESHOLD_MINUTES = 1;
export const MAX_XP_STAGNATION_THRESHOLD_MINUTES = 240;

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
    githubUpdateToken: null,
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

  const githubUpdateToken =
    typeof raw.githubUpdateToken === 'string' && raw.githubUpdateToken.trim() !== ''
      ? raw.githubUpdateToken.trim()
      : null;

  return {
    workerMode,
    resourceSaverEnabled,
    startMinimizedToTray,
    xpStagnationThresholdMinutes,
    githubUpdateToken,
  };
}
