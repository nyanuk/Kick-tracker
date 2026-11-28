import {
  CURRENT_SCHEMA_VERSION,
  calibrateXpRate,
  calculateNextLevelEta,
  computeStreakTimers,
  createDefaultAppState,
  type AppState,
  type CaseType,
  type ChannelLiveInfo,
  type ItemCategory,
  type NextLevelEta,
  type RarityTier,
  type StreakTimerSnapshot,
  type XpCalibrationResult,
} from '@kick-tracker/core';
import type { ExtensionRuntimeMessage, ExtensionRuntimeResponse } from './messages.js';
import { STORAGE_KEY, storageClient } from './storageClient.js';

export type KeeperBadgeTone = 'accent' | 'info' | 'danger' | 'warning' | 'muted';

export interface KeeperBadgeInfo {
  label: '#1 Live' | 'Fallback' | 'Auth Blocked' | 'Paused' | 'Idle';
  tone: KeeperBadgeTone;
}

export interface TrackerMetrics {
  calibration: XpCalibrationResult;
  eta: NextLevelEta;
  streak: StreakTimerSnapshot;
  keeperBadge: KeeperBadgeInfo;
  caseProgressLabel: string;
  casePercent: number;
  levelSummaryText: string;
}

export interface ChannelWatchSummary {
  slug: string | null;
  sessionSeconds: number;
  totalSeconds: number;
}

/**
 * Normalize a user-supplied channel slug or Kick URL into a lowercase slug.
 */
export function cleanChannelSlug(raw: string): string {
  return raw
    .trim()
    .replace(/^(?:https?:\/\/)?(?:www\.)?kick\.com(?:\/|$)/i, '')
    .replace(/^@+/, '')
    .split(/[/?#]/)[0]
    .trim()
    .toLowerCase();
}

/**
 * Update the primary (#1) priority channel list from a raw slug or Kick URL input.
 */
export function setPrimaryPriorityChannel(
  existing: readonly string[],
  rawInput: string,
): { cleaned: string; priorityChannels: string[] } {
  const cleaned = cleanChannelSlug(rawInput);
  const seen = new Set<string>(cleaned ? [cleaned] : []);
  const rest: string[] = [];
  for (const raw of existing.slice(1)) {
    const slug = cleanChannelSlug(raw);
    if (slug && !seen.has(slug)) {
      seen.add(slug);
      rest.push(slug);
    }
  }
  return {
    cleaned,
    priorityChannels: cleaned ? [cleaned, ...rest] : rest,
  };
}

/**
 * Safely send a typed runtime message to the MV3 background service worker.
 */
export async function sendRuntimeRequest(
  message: ExtensionRuntimeMessage,
): Promise<ExtensionRuntimeResponse | null> {
  try {
    const runtime = globalThis.chrome?.runtime;
    if (!runtime || typeof runtime.sendMessage !== 'function') {
      return null;
    }
    const res = (await runtime.sendMessage(message)) as ExtensionRuntimeResponse | undefined;
    if (res && typeof res === 'object' && 'ok' in res) {
      return res;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Load initial AppState and cached live channel map via GET_STATE, falling back to storageClient.
 */
export async function loadInitialTrackerState(): Promise<{
  state: AppState;
  liveChannels: Record<string, ChannelLiveInfo>;
}> {
  const res = await sendRuntimeRequest({ type: 'GET_STATE' });
  if (res?.ok && res.state) {
    return {
      state: res.state,
      liveChannels: res.liveChannels ?? {},
    };
  }

  try {
    const state = await storageClient.loadState();
    return { state, liveChannels: {} };
  } catch {
    return { state: createDefaultAppState(), liveChannels: {} };
  }
}

function isLikelyAppState(raw: unknown): raw is AppState {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return false;
  }
  const obj = raw as Partial<AppState>;
  return (
    obj.schemaVersion === CURRENT_SCHEMA_VERSION &&
    typeof obj.streakState === 'object' &&
    obj.streakState !== null &&
    typeof obj.keeperConfig === 'object' &&
    obj.keeperConfig !== null &&
    typeof obj.keeperRuntime === 'object' &&
    obj.keeperRuntime !== null &&
    typeof obj.uiPrefs === 'object' &&
    obj.uiPrefs !== null
  );
}

/**
 * Subscribe to live chrome.storage.onChanged updates for STORAGE_KEY.
 */
export function subscribeTrackerStorage(onState: (state: AppState) => void): () => void {
  const onChanged = globalThis.chrome?.storage?.onChanged;
  if (!onChanged || typeof onChanged.addListener !== 'function') {
    return () => {};
  }

  const listener = (
    changes: Record<string, chrome.storage.StorageChange>,
    areaName?: string,
  ): void => {
    if (areaName && areaName !== 'local') {
      return;
    }
    const change = changes[STORAGE_KEY];
    if (!change) {
      return;
    }
    if (isLikelyAppState(change.newValue)) {
      onState(change.newValue);
      return;
    }
    void storageClient
      .loadState()
      .then((loaded) => onState(loaded))
      .catch(() => {});
  };

  onChanged.addListener(listener);
  return () => {
    try {
      onChanged.removeListener(listener);
    } catch {
      // Ignore cleanup failures if extension context was invalidated.
    }
  };
}

/**
 * Open or focus the full extension dashboard tab cleanly.
 */
export async function openExtensionDashboard(): Promise<void> {
  const res = await sendRuntimeRequest({ type: 'OPEN_DASHBOARD' });
  if (res?.ok) {
    return;
  }
  try {
    const tabs = globalThis.chrome?.tabs;
    const runtime = globalThis.chrome?.runtime;
    if (tabs?.create && runtime?.getURL) {
      await tabs.create({ url: runtime.getURL('dashboard.html') });
    }
  } catch {
    // Ignore if tabs API is unavailable (e.g. content script context without SW).
  }
}

/**
 * Clamp HUD coordinates so the panel remains inside the visible viewport.
 */
export function computeHudPositionClamped(
  pos: { x: number; y: number },
  viewport: { width: number; height: number },
  panelSize: { width: number; height: number },
): { x: number; y: number } {
  const margin = 8;
  const maxX = Math.max(margin, viewport.width - panelSize.width - margin);
  const maxY = Math.max(margin, viewport.height - panelSize.height - margin);
  const safeX = Number.isFinite(pos.x) ? pos.x : 24;
  const safeY = Number.isFinite(pos.y) ? pos.y : 24;
  return {
    x: Math.round(Math.min(Math.max(margin, safeX), maxX)),
    y: Math.round(Math.min(Math.max(margin, safeY), maxY)),
  };
}

/**
 * Format fractional hours as `Xh Ym` (or `Ym` under 1 hour).
 */
export function formatDurationHm(hours: number | null): string {
  if (hours === null || !Number.isFinite(hours) || hours < 0) {
    return '--';
  }
  if (hours > 0 && hours < 1 / 60) {
    return '<1m';
  }
  const totalMinutes = Math.round(hours * 60);
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

/**
 * Format a millisecond countdown as `Xh Ym`.
 */
export function formatMsCountdown(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) {
    return '0m';
  }
  return formatDurationHm(ms / 3_600_000);
}

/**
 * Format watch seconds as `Xh Ym` or `Ym`.
 */
export function formatWatchSeconds(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return '0m';
  }
  return formatDurationHm(seconds / 3600);
}

/**
 * Format an ISO timestamp into a compact local clock time string.
 */
export function formatClockTime(iso: string | null): string {
  if (!iso) return '--:--';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '--:--';
  try {
    return new Intl.DateTimeFormat(undefined, {
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString().slice(11, 16);
  }
}

export function deriveKeeperBadge(state: AppState): KeeperBadgeInfo {
  const { playbackState, activeSource } = state.keeperRuntime;
  if (playbackState === 'auth_blocked') {
    return { label: 'Auth Blocked', tone: 'danger' };
  }
  if (!state.keeperConfig.enabled) {
    return { label: 'Idle', tone: 'muted' };
  }
  if (playbackState === 'paused' || playbackState === 'stalled' || playbackState === 'offline') {
    return { label: 'Paused', tone: 'warning' };
  }
  if (activeSource === 'fallback') {
    return { label: 'Fallback', tone: 'info' };
  }
  if (activeSource === 'priority' || playbackState === 'playing') {
    return { label: '#1 Live', tone: 'accent' };
  }
  return { label: 'Idle', tone: 'muted' };
}

/**
 * Compute all HUD and Popup display metrics cleanly from AppState.
 */
export function deriveTrackerMetrics(state: AppState, nowMs = Date.now()): TrackerMetrics {
  const calibration = calibrateXpRate(state.xpSamples, state.rewardUnpacks);
  const eta = calculateNextLevelEta(
    state.profileProgress,
    state.xpSamples,
    calibration,
    state.uiPrefs.dailyWatchGoalHours,
    nowMs,
  );
  const streak = computeStreakTimers(
    state.streakState,
    state.uiPrefs.notifications.streakWarningHoursBeforeReset,
    nowMs,
  );
  const keeperBadge = deriveKeeperBadge(state);

  const watchMinutes = Math.floor(streak.watchCaseMinutesInCycle);
  const targetMinutes = streak.watchCaseTargetMinutes;
  const casePercent =
    targetMinutes > 0 ? Math.min(100, Math.max(0, Math.round((watchMinutes / targetMinutes) * 100))) : 0;

  let caseProgressLabel: string;
  if (state.streakState.watchCaseClaimedForCycleKey === streak.cycleKey) {
    caseProgressLabel = 'Claimed';
  } else if (streak.watchCaseReady) {
    caseProgressLabel = 'Ready!';
  } else {
    caseProgressLabel = `${watchMinutes}m / ${targetMinutes}m`;
  }

  let levelSummaryText = 'Lvl --';
  if (state.profileProgress !== null) {
    const pctText =
      eta.percentComplete !== null ? ` (${Math.round(eta.percentComplete)}%)` : '';
    const etaText =
      eta.hoursRemaining !== null
        ? ` • ${eta.isEstimate ? '~' : ''}${formatDurationHm(eta.hoursRemaining)}`
        : '';
    levelSummaryText = `Lvl ${eta.currentLevel} -> ${eta.targetLevel}${pctText}${etaText}`;
  }

  return {
    calibration,
    eta,
    streak,
    keeperBadge,
    caseProgressLabel,
    casePercent,
    levelSummaryText,
  };
}

/**
 * Resolve current-session and lifetime watch seconds for the active Kick channel.
 */
export function getChannelWatchSummary(
  state: AppState,
  currentUrlSlug: string | null,
  nowMs = Date.now(),
): ChannelWatchSummary {
  const slug = currentUrlSlug ?? state.keeperRuntime.activeChannelSlug;
  if (!slug) {
    return { slug: null, sessionSeconds: 0, totalSeconds: 0 };
  }

  const normalized = slug.trim().toLowerCase();
  const totalSeconds = state.channelStats[normalized]?.totalWatchSeconds ?? 0;

  let sessionSeconds = 0;
  for (let i = state.watchSessions.length - 1; i >= 0; i--) {
    const session = state.watchSessions[i];
    if (session.channelSlug.toLowerCase() === normalized) {
      const endedMs = Date.parse(session.endedAt);
      const isRecent = Number.isFinite(endedMs) && nowMs - endedMs <= 10 * 60_000;
      if (isRecent) {
        sessionSeconds = session.activeSeconds;
      }
      break;
    }
  }

  return {
    slug: normalized,
    sessionSeconds,
    totalSeconds,
  };
}

/**
 * Format an ISO timestamp into a compact month/day + 24h clock string.
 */
export function formatDateTimeCompact(iso: string | null | undefined): string {
  if (!iso) return '--';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '--';
  try {
    return new Intl.DateTimeFormat(undefined, {
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString().slice(0, 16).replace('T', ' ');
  }
}

export const CASE_TYPE_OPTIONS: Array<{ value: CaseType; label: string; defaultName: string }> = [
  { value: 'daily', label: 'Daily Reward', defaultName: 'Daily Reward' },
  { value: 'watch_event', label: '3h Watch Case', defaultName: '3h Watch Case' },
  { value: 'other', label: 'Other', defaultName: 'Bonus Case' },
];

export const ITEM_CATEGORY_OPTIONS: Array<{ value: ItemCategory; label: string }> = [
  { value: 'emote', label: 'Emote' },
  { value: 'badge', label: 'Badge' },
  { value: 'collectible', label: 'Collectible' },
  { value: 'prize', label: 'Prize' },
  { value: 'xp', label: 'XP' },
  { value: 'other', label: 'Other' },
];

export interface SubmitManualRewardInput {
  caseType: CaseType;
  caseName: string;
  itemName: string;
  itemCategory: ItemCategory;
  rarity: RarityTier;
  isDuplicate: boolean;
  bonusWatchMinutes: string | number;
  notes?: string;
}

export type SubmitManualRewardResult =
  | { ok: true; state?: AppState }
  | { ok: false; error: string };

/**
 * Extract an explicit failure message from an ExtensionRuntimeResponse.
 */
export function extractRuntimeError(
  res: ExtensionRuntimeResponse | null,
  fallbackMessage: string,
): string {
  if (res && !res.ok && typeof res.error === 'string' && res.error.trim().length > 0) {
    return res.error;
  }
  return fallbackMessage;
}

/**
 * Validate manual reward input and submit LOG_MANUAL_REWARD cleanly.
 */
export async function submitManualReward(
  input: SubmitManualRewardInput,
  sendRequest: typeof sendRuntimeRequest = sendRuntimeRequest,
): Promise<SubmitManualRewardResult> {
  const trimmedItem = input.itemName.trim();
  if (!trimmedItem) {
    return { ok: false, error: 'Item name is required.' };
  }
  const parsedMinutes = Number(input.bonusWatchMinutes);
  const safeBonusMinutes =
    Number.isFinite(parsedMinutes) && parsedMinutes > 0 ? Math.round(parsedMinutes) : 0;
  const trimmedNotes = input.notes?.trim();

  const res = await sendRequest({
    type: 'LOG_MANUAL_REWARD',
    record: {
      openedAt: new Date().toISOString(),
      caseType: input.caseType,
      caseName: input.caseName.trim() || 'Reward Case',
      itemName: trimmedItem,
      itemCategory: input.itemCategory,
      rarity: input.rarity,
      isDuplicate: input.isDuplicate,
      bonusWatchMinutes: safeBonusMinutes,
      ...(trimmedNotes ? { notes: trimmedNotes } : {}),
    },
  });

  if (!res || !res.ok) {
    return { ok: false, error: extractRuntimeError(res, 'Failed to save reward.') };
  }

  return { ok: true, state: res.state };
}

/**
 * Trigger a client-side file download for exported JSON/CSV payloads.
 */
export function downloadTextFile(filename: string, content: string, mimeType: string): void {
  if (typeof document === 'undefined' || typeof Blob === 'undefined') {
    return;
  }
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.style.display = 'none';
    document.body?.appendChild(anchor);
    anchor.click();
    anchor.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
