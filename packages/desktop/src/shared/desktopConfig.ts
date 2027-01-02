import {
  defaultKickAccountLabel,
  isKickAccountId,
  KICK_ACCOUNT_IDS,
  PRIMARY_KICK_ACCOUNT_ID,
  type KickAccountId,
} from './kickAccounts.js';
import { normalizeTimeoutMinutes, normalizeUserRoles, type UserRole } from './chatMod.js';

export type DesktopWorkerMode = 'hidden' | 'offscreen_1fps' | 'micro_window';

/** One Kick account the app can sign in and farm independently. */
export interface KickAccountConfig {
  id: KickAccountId;
  /** User-editable name shown in the account switcher. */
  label: string;
  /** Whether this account gets its own background player. `a1` is always enabled. */
  enabled: boolean;
}

/** Shared secret for the phone app; it is also what the pairing QR code holds. */
export interface PhoneLinkConfig {
  /** ntfy server both sides talk through. */
  relayUrl: string;
  /** Random topic name; the PC listens on `<topic>-c`, the phone on `<topic>-p`. */
  topic: string;
  /** 32-byte AES-256-GCM key, base64url. */
  key: string;
  pairedAt: string;
}

export interface DesktopConfig {
  workerMode: DesktopWorkerMode;
  resourceSaverEnabled: boolean;
  startMinimizedToTray: boolean;
  xpStagnationThresholdMinutes: number;
  /** Automatically start signed-in Kick/Twitch background farming after the PC is idle. */
  autoStartOnIdleEnabled: boolean;
  /** Minutes of OS inactivity before background farming auto-starts (default 30). */
  autoStartOnIdleMinutes: number;
  /**
   * Hours a healthy background player may stay loaded before it is reloaded to
   * release accumulated HLS buffers and JS heap. 0 disables the recycle.
   */
  workerRecycleHours: number;
  /** Download new versions and install them when the app is idle or closed. */
  autoUpdateEnabled: boolean;
  /** Optional GitHub token (Contents: Read) used to check/download private-repo releases. */
  githubUpdateToken: string | null;
  /** Optional Discord Bot token used by Badge Radar to read a badge-alert channel. */
  discordBotToken: string | null;
  /** Optional Discord Channel ID to scan for obtainable badge announcements. */
  discordChannelId: string | null;
  /** Phone app pairing, or null when no phone is paired. */
  phoneLink: PhoneLinkConfig | null;
  /** Claim StreamAlly Hardcore Challenge badges for every signed-in account. */
  streamAllyBadgesEnabled: boolean;
  /**
   * Whether the first-run setup guide has been finished or dismissed. A
   * brand-new profile starts at false; a config file written before the guide
   * existed is upgraded to true when it is read (see `fileStore.ts`), so the
   * guide never interrupts someone who has already been using the app.
   */
  setupGuideCompleted: boolean;
  /** What the user does on Kick; empty until picked, which means just watching. */
  roles: UserRole[];
  /** Lengths of the quick timeout buttons in chat, in minutes. */
  modTimeoutMinutes: number[];
  /** Every Kick account slot, in switcher order. */
  kickAccounts: KickAccountConfig[];
  /** Which account the dashboard is currently showing. */
  activeKickAccountId: KickAccountId;
}

/** Default account slots: the primary account on, the second one off until set up. */
export function createDefaultKickAccounts(): KickAccountConfig[] {
  return KICK_ACCOUNT_IDS.map((id) => ({
    id,
    label: defaultKickAccountLabel(id),
    enabled: id === PRIMARY_KICK_ACCOUNT_ID,
  }));
}

/**
 * Normalize an untrusted account list: one entry per known id, in canonical
 * order, with the primary account always enabled so the app can never end up
 * with no account at all.
 */
export function normalizeKickAccounts(raw: unknown): KickAccountConfig[] {
  const byId = new Map<KickAccountId, Record<string, unknown>>();
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (!isPlainObject(entry) || !isKickAccountId(entry.id)) continue;
      byId.set(entry.id, entry);
    }
  }
  return KICK_ACCOUNT_IDS.map((id) => {
    const entry = byId.get(id);
    const label =
      typeof entry?.label === 'string' && entry.label.trim() !== ''
        ? entry.label.trim().slice(0, 40)
        : defaultKickAccountLabel(id);
    const enabled =
      id === PRIMARY_KICK_ACCOUNT_ID ? true : entry?.enabled === true;
    return { id, label, enabled };
  });
}

export const MIN_XP_STAGNATION_THRESHOLD_MINUTES = 1;
export const MAX_XP_STAGNATION_THRESHOLD_MINUTES = 240;
export const MIN_AUTO_START_IDLE_MINUTES = 5;
export const MAX_AUTO_START_IDLE_MINUTES = 240;
/** 0 means "never recycle"; the normalizer clamps anything above 72h. */
export const MIN_WORKER_RECYCLE_HOURS = 0;
export const MAX_WORKER_RECYCLE_HOURS = 72;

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
    workerRecycleHours: 6,
    autoUpdateEnabled: true,
    githubUpdateToken: null,
    discordBotToken: null,
    discordChannelId: null,
    phoneLink: null,
    streamAllyBadgesEnabled: true,
    setupGuideCompleted: false,
    roles: [],
    modTimeoutMinutes: normalizeTimeoutMinutes(undefined),
    kickAccounts: createDefaultKickAccounts(),
    activeKickAccountId: PRIMARY_KICK_ACCOUNT_ID,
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

  let workerRecycleHours = defaults.workerRecycleHours;
  if (
    typeof raw.workerRecycleHours === 'number' &&
    Number.isFinite(raw.workerRecycleHours)
  ) {
    workerRecycleHours = Math.min(
      MAX_WORKER_RECYCLE_HOURS,
      Math.max(MIN_WORKER_RECYCLE_HOURS, Math.round(raw.workerRecycleHours)),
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

  const setupGuideCompleted =
    typeof raw.setupGuideCompleted === 'boolean'
      ? raw.setupGuideCompleted
      : defaults.setupGuideCompleted;

  const kickAccounts = normalizeKickAccounts(raw.kickAccounts);
  const phoneLink = normalizePhoneLink(raw.phoneLink);
  const streamAllyBadgesEnabled =
    typeof raw.streamAllyBadgesEnabled === 'boolean'
      ? raw.streamAllyBadgesEnabled
      : defaults.streamAllyBadgesEnabled;

  // Never point the dashboard at a slot that is switched off.
  const requestedActiveId = isKickAccountId(raw.activeKickAccountId)
    ? raw.activeKickAccountId
    : PRIMARY_KICK_ACCOUNT_ID;
  const activeKickAccountId = kickAccounts.some(
    (acc) => acc.id === requestedActiveId && acc.enabled,
  )
    ? requestedActiveId
    : PRIMARY_KICK_ACCOUNT_ID;

  return {
    workerMode,
    resourceSaverEnabled,
    startMinimizedToTray,
    xpStagnationThresholdMinutes,
    autoStartOnIdleEnabled,
    autoStartOnIdleMinutes,
    workerRecycleHours,
    autoUpdateEnabled:
      typeof raw.autoUpdateEnabled === 'boolean'
        ? raw.autoUpdateEnabled
        : defaults.autoUpdateEnabled,
    githubUpdateToken,
    discordBotToken,
    discordChannelId,
    phoneLink,
    streamAllyBadgesEnabled,
    setupGuideCompleted,
    roles: normalizeUserRoles(raw.roles),
    modTimeoutMinutes: normalizeTimeoutMinutes(raw.modTimeoutMinutes),
    kickAccounts,
    activeKickAccountId,
  };
}

/**
 * True when a parsed `desktopConfig.json` predates `setupGuideCompleted`, i.e.
 * it was written by a version that had no first-run setup guide. Its owner has
 * already been using the app, so the guide should not greet them after an
 * update. A brand-new profile has no file at all and keeps the `false` default.
 */
export function configPredatesSetupGuide(raw: unknown): boolean {
  return isPlainObject(raw) && !('setupGuideCompleted' in raw);
}

function normalizePhoneLink(raw: unknown): PhoneLinkConfig | null {
  if (!isPlainObject(raw)) return null;
  const { relayUrl, topic, key, pairedAt } = raw;
  if (
    typeof relayUrl !== 'string' ||
    !/^https:\/\/[^\s/]+$/.test(relayUrl) ||
    typeof topic !== 'string' ||
    !/^[A-Za-z0-9_-]{16,64}$/.test(topic) ||
    typeof key !== 'string' ||
    !/^[A-Za-z0-9_-]{43}$/.test(key) ||
    typeof pairedAt !== 'string'
  ) {
    return null;
  }
  return { relayUrl, topic, key, pairedAt };
}
