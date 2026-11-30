import {
  CURRENT_SCHEMA_VERSION,
  DEFAULT_CATEGORY_247_KEYWORDS,
  MAX_DEBUG_CAPTURES,
  MAX_HEALTH_LOG_ENTRIES,
  MAX_WATCH_SESSIONS,
  MAX_XP_SAMPLES,
  type AppState,
  type ChannelStats,
  type CollectibleCatalogItem,
  type DebugCaptureEntry,
  type HealthLogEntry,
  type KeeperConfig,
  type KeeperRuntime,
  type NotificationPrefs,
  type ProfileProgress,
  type RewardUnpackRecord,
  type StreakState,
  type UiPrefs,
  type WatchSession,
  type XpSample,
} from './schema.js';
import { mergeCollectiblesCatalog } from '../parsers/accountSyncParser.js';

export type ImportResult =
  | { ok: true; state: AppState }
  | { ok: false; error: string };

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const PROFILE_SOURCES = ['api', 'dom', 'manual'] as const;
const XP_SOURCES = ['api', 'dom'] as const;
const CASE_TYPES = ['daily', 'watch_event', 'other'] as const;
const ITEM_CATEGORIES = ['emote', 'badge', 'collectible', 'prize', 'xp', 'other'] as const;
const RARITY_TIERS = ['common', 'uncommon', 'rare', 'epic', 'legendary', 'mythic'] as const;
const CAPTURE_SOURCES = ['auto_api', 'auto_dom', 'manual'] as const;
const KEEPER_MODES = ['pinned_tab', 'compact_window'] as const;
const FALLBACK_MODES = ['followed', 'category', 'backup_list', 'none'] as const;
const ACTIVE_SOURCES = ['priority', 'fallback', 'manual', 'none'] as const;
const PLAYBACK_STATES = ['idle', 'playing', 'stalled', 'paused', 'offline', 'auth_blocked'] as const;
const HEALTH_EVENTS = [
  'started',
  'stopped',
  'switched_priority',
  'switched_fallback',
  'switched_drop_campaign',
  'category_mismatch_hop',
  'stream_refreshed',
  'soft_play_recovery',
  'tab_reload_recovery',
  'auth_blocked',
  'auto_claim_attempted',
  'auto_claim_aborted',
  'drop_claimed',
  'drop_detected',
  'account_synced',
  'offline_waiting',
] as const;
const DEBUG_CHANNELS = ['api', 'dom'] as const;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isNullableNumber(value: unknown): value is number | null {
  return value === null || isFiniteNumber(value);
}

function isBoolean(value: unknown): value is boolean {
  return typeof value === 'boolean';
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(isString);
}

function isOneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value);
}

function isProfileProgress(value: unknown): value is ProfileProgress {
  if (!isPlainObject(value)) return false;
  return (
    isNullableString(value.username) &&
    isFiniteNumber(value.level) &&
    isNullableNumber(value.progressXp) &&
    isNullableNumber(value.xpToNextLevel) &&
    isNullableNumber(value.totalXp) &&
    isNullableNumber(value.percentToNextLevel) &&
    isOneOf(value.source, PROFILE_SOURCES) &&
    isString(value.updatedAt)
  );
}

function isXpSample(value: unknown): value is XpSample {
  if (!isPlainObject(value)) return false;
  return (
    isString(value.timestamp) &&
    isFiniteNumber(value.level) &&
    isNullableNumber(value.totalXp) &&
    isNullableNumber(value.progressXp) &&
    isNullableNumber(value.xpToNextLevel) &&
    isNullableNumber(value.percentToNextLevel) &&
    isOneOf(value.source, XP_SOURCES) &&
    isBoolean(value.isDuplicateBoost)
  );
}

function isStreakState(value: unknown): value is StreakState {
  if (!isPlainObject(value)) return false;
  return (
    isFiniteNumber(value.currentStreakDays) &&
    isFiniteNumber(value.freezeCount) &&
    isNullableString(value.dailyClaimedForCycleKey) &&
    isNullableString(value.dailyResetAtIso) &&
    isFiniteNumber(value.resetHourLocal) &&
    isNullableString(value.watchCaseName) &&
    isFiniteNumber(value.watchCaseProgressMinutes) &&
    isFiniteNumber(value.watchCaseTargetMinutes) &&
    isNullableString(value.watchCaseClaimedForCycleKey) &&
    (value.watchCaseCycleKey === undefined || isNullableString(value.watchCaseCycleKey)) &&
    isNullableString(value.updatedAt)
  );
}

function isRewardUnpackRecord(value: unknown): value is RewardUnpackRecord {
  if (!isPlainObject(value)) return false;
  return (
    isString(value.id) &&
    isString(value.dedupeKey) &&
    isString(value.openedAt) &&
    isOneOf(value.caseType, CASE_TYPES) &&
    isString(value.caseName) &&
    isString(value.itemName) &&
    isOneOf(value.itemCategory, ITEM_CATEGORIES) &&
    isOneOf(value.rarity, RARITY_TIERS) &&
    isBoolean(value.isDuplicate) &&
    isFiniteNumber(value.bonusWatchMinutes) &&
    isOneOf(value.source, CAPTURE_SOURCES) &&
    (value.imageUrl === undefined || isString(value.imageUrl)) &&
    (value.collectibleId === undefined || isString(value.collectibleId)) &&
    (value.notes === undefined || isString(value.notes))
  );
}

function isCollectibleCatalogItem(value: unknown): value is CollectibleCatalogItem {
  if (!isPlainObject(value)) return false;
  return (
    isString(value.id) &&
    isString(value.name) &&
    isOneOf(value.itemCategory, ITEM_CATEGORIES) &&
    isOneOf(value.rarity, RARITY_TIERS) &&
    isBoolean(value.unlocked) &&
    isNullableString(value.unlockedAt) &&
    isNullableString(value.imageUrl) &&
    (value.description === undefined || isNullableString(value.description))
  );
}

function isChannelStats(value: unknown): value is ChannelStats {
  if (!isPlainObject(value)) return false;
  return (
    isString(value.slug) &&
    isString(value.displayName) &&
    isFiniteNumber(value.totalWatchSeconds) &&
    isFiniteNumber(value.sessionsCount) &&
    isNullableString(value.lastWatchedAt) &&
    isNullableString(value.lastSeenLiveAt) &&
    isBoolean(value.isPriority)
  );
}

function isWatchSession(value: unknown): value is WatchSession {
  if (!isPlainObject(value)) return false;
  return (
    isString(value.id) &&
    isString(value.channelSlug) &&
    isString(value.startedAt) &&
    isString(value.endedAt) &&
    isFiniteNumber(value.activeSeconds) &&
    isBoolean(value.keeperManaged)
  );
}

function isKeeperConfig(value: unknown): value is KeeperConfig {
  if (!isPlainObject(value)) return false;
  return (
    isBoolean(value.enabled) &&
    isOneOf(value.mode, KEEPER_MODES) &&
    isStringArray(value.priorityChannels) &&
    isOneOf(value.fallbackMode, FALLBACK_MODES) &&
    isNullableString(value.fallbackCategory) &&
    (value.prefer247InCategory === undefined || isBoolean(value.prefer247InCategory)) &&
    (value.categoryMatchKeywords === undefined || isStringArray(value.categoryMatchKeywords)) &&
    isStringArray(value.fallbackChannels) &&
    (value.autoDropsEnabled === undefined || isBoolean(value.autoDropsEnabled)) &&
    (value.dropsPinnedCampaignId === undefined || isNullableString(value.dropsPinnedCampaignId)) &&
    (value.dropsExcludedCampaignIds === undefined || isStringArray(value.dropsExcludedCampaignIds)) &&
    (value.dropsPriorityCampaignIds === undefined || isStringArray(value.dropsPriorityCampaignIds)) &&
    (value.dropsExcludedCategories === undefined || isStringArray(value.dropsExcludedCategories)) &&
    (value.hopOnCategoryMismatch === undefined || isBoolean(value.hopOnCategoryMismatch)) &&
    (value.hopOnStreamRefresh === undefined || isBoolean(value.hopOnStreamRefresh)) &&
    isBoolean(value.ecoMode160p) &&
    isBoolean(value.tabMute) &&
    isBoolean(value.autoClaimEnabled) &&
    (value.autoClaimDropsEnabled === undefined || isBoolean(value.autoClaimDropsEnabled)) &&
    (value.autoClaimCutoffHourLocal === undefined || isNullableNumber(value.autoClaimCutoffHourLocal)) &&
    isFiniteNumber(value.pollIntervalSeconds) &&
    isFiniteNumber(value.stallThresholdSeconds)
  );
}

function isHealthLogEntry(value: unknown): value is HealthLogEntry {
  if (!isPlainObject(value)) return false;
  return (
    isString(value.timestamp) &&
    isOneOf(value.event, HEALTH_EVENTS) &&
    isNullableString(value.channelSlug) &&
    isString(value.detail)
  );
}

function isKeeperRuntime(value: unknown): value is KeeperRuntime {
  if (!isPlainObject(value)) return false;
  return (
    isNullableNumber(value.keeperTabId) &&
    isNullableNumber(value.keeperWindowId) &&
    isNullableString(value.activeChannelSlug) &&
    isOneOf(value.activeSource, ACTIVE_SOURCES) &&
    isOneOf(value.playbackState, PLAYBACK_STATES) &&
    isFiniteNumber(value.consecutiveReloads) &&
    isNullableString(value.lastHeartbeatAt) &&
    isNullableString(value.lastSwitchAt) &&
    isNullableString(value.lastAutoClaimAttemptCycleKey) &&
    Array.isArray(value.healthLog) &&
    value.healthLog.every(isHealthLogEntry)
  );
}

function isNotificationPrefs(value: unknown): value is NotificationPrefs {
  if (!isPlainObject(value)) return false;
  return (
    isFiniteNumber(value.streakWarningHoursBeforeReset) &&
    isBoolean(value.dailyReady) &&
    isBoolean(value.watchCaseReady) &&
    isBoolean(value.priorityLive) &&
    isBoolean(value.actionNeeded)
  );
}

function isUiPrefs(value: unknown): value is UiPrefs {
  if (!isPlainObject(value)) return false;
  return (
    isBoolean(value.hudVisible) &&
    isBoolean(value.hudCollapsed) &&
    isPlainObject(value.hudPosition) &&
    isFiniteNumber(value.hudPosition.x) &&
    isFiniteNumber(value.hudPosition.y) &&
    isFiniteNumber(value.dailyWatchGoalHours) &&
    isNotificationPrefs(value.notifications) &&
    isBoolean(value.debugCaptureEnabled)
  );
}

function isDebugCaptureEntry(value: unknown): value is DebugCaptureEntry {
  if (!isPlainObject(value)) return false;
  return (
    isString(value.capturedAt) &&
    isOneOf(value.channel, DEBUG_CHANNELS) &&
    isString(value.endpointOrSelector) &&
    'sanitizedPreview' in value
  );
}

function tailSlice<T>(items: readonly T[], cap: number): T[] {
  return items.length > cap ? items.slice(items.length - cap) : [...items];
}

function sanitizeForExport(state: AppState): AppState {
  const kc = state.keeperConfig;
  const keywords = Array.isArray(kc.categoryMatchKeywords)
    ? [...kc.categoryMatchKeywords]
    : [...DEFAULT_CATEGORY_247_KEYWORDS];
  const collectiblesCatalog = Array.isArray(state.collectiblesCatalog)
    ? state.collectiblesCatalog.map((item) => ({
        id: item.id,
        name: item.name,
        itemCategory: item.itemCategory,
        rarity: item.rarity,
        unlocked: Boolean(item.unlocked),
        unlockedAt: item.unlockedAt ?? null,
        imageUrl: item.imageUrl ?? null,
        ...(item.description !== undefined ? { description: item.description } : {}),
      }))
    : [];
  return {
    ...state,
    collectiblesCatalog,
    keeperConfig: {
      ...kc,
      prefer247InCategory: Boolean(kc.prefer247InCategory ?? false),
      categoryMatchKeywords: keywords,
      autoDropsEnabled: Boolean(kc.autoDropsEnabled ?? false),
      dropsPinnedCampaignId: kc.dropsPinnedCampaignId ?? null,
      dropsExcludedCampaignIds: Array.isArray(kc.dropsExcludedCampaignIds)
        ? [...kc.dropsExcludedCampaignIds]
        : [],
      dropsPriorityCampaignIds: Array.isArray(kc.dropsPriorityCampaignIds)
        ? [...kc.dropsPriorityCampaignIds]
        : [],
      dropsExcludedCategories: Array.isArray(kc.dropsExcludedCategories)
        ? [...kc.dropsExcludedCategories]
        : [],
      hopOnCategoryMismatch: kc.hopOnCategoryMismatch ?? true,
      hopOnStreamRefresh: kc.hopOnStreamRefresh ?? true,
      autoClaimDropsEnabled: Boolean(kc.autoClaimDropsEnabled ?? false),
      autoClaimCutoffHourLocal: kc.autoClaimCutoffHourLocal ?? null,
    },
    xpSamples: tailSlice(state.xpSamples, MAX_XP_SAMPLES),
    watchSessions: tailSlice(state.watchSessions, MAX_WATCH_SESSIONS),
    debugCaptures: tailSlice(state.debugCaptures, MAX_DEBUG_CAPTURES),
    keeperRuntime: {
      ...state.keeperRuntime,
      keeperTabId: null,
      keeperWindowId: null,
      healthLog: tailSlice(state.keeperRuntime.healthLog, MAX_HEALTH_LOG_ENTRIES),
    },
  };
}

function validateAppStateShape(raw: Record<string, unknown>): raw is Record<string, unknown> & AppState {
  if (raw.profileProgress !== null && !isProfileProgress(raw.profileProgress)) {
    return false;
  }
  if (
    !Array.isArray(raw.xpSamples) ||
    !raw.xpSamples.every(isXpSample) ||
    !Array.isArray(raw.rewardUnpacks) ||
    !raw.rewardUnpacks.every(isRewardUnpackRecord) ||
    !Array.isArray(raw.watchSessions) ||
    !raw.watchSessions.every(isWatchSession) ||
    !Array.isArray(raw.debugCaptures) ||
    !raw.debugCaptures.every(isDebugCaptureEntry)
  ) {
    return false;
  }
  if (
    raw.collectiblesCatalog !== undefined &&
    (!Array.isArray(raw.collectiblesCatalog) ||
      !raw.collectiblesCatalog.every(isCollectibleCatalogItem))
  ) {
    return false;
  }
  if (
    !isStreakState(raw.streakState) ||
    !isKeeperConfig(raw.keeperConfig) ||
    !isKeeperRuntime(raw.keeperRuntime) ||
    !isUiPrefs(raw.uiPrefs)
  ) {
    return false;
  }
  if (!isPlainObject(raw.channelStats)) {
    return false;
  }
  for (const [slug, stats] of Object.entries(raw.channelStats)) {
    if (FORBIDDEN_KEYS.has(slug) || !isChannelStats(stats)) {
      return false;
    }
  }
  return true;
}

function parseIsoMs(iso: string | null | undefined): number {
  if (!iso) {
    return -Infinity;
  }
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed) ? -Infinity : parsed;
}

function maxIsoTimestamp(a: string | null, b: string | null): string | null {
  if (!a) return b;
  if (!b) return a;
  return parseIsoMs(b) > parseIsoMs(a) ? b : a;
}

function mergeProfileProgress(
  existing: ProfileProgress | null,
  incoming: ProfileProgress | null,
): ProfileProgress | null {
  if (!existing) return incoming;
  if (!incoming) return existing;
  return parseIsoMs(incoming.updatedAt) > parseIsoMs(existing.updatedAt) ? incoming : existing;
}

function mergeStreakState(existing: StreakState, incoming: StreakState): StreakState {
  return parseIsoMs(incoming.updatedAt) > parseIsoMs(existing.updatedAt) ? incoming : existing;
}

function deduplicateByKey<T>(
  existing: readonly T[],
  incoming: readonly T[],
  getKey: (item: T) => string,
): T[] {
  const seen = new Set<string>();
  const result: T[] = [];
  for (const item of existing) {
    const key = getKey(item);
    if (!seen.has(key)) {
      seen.add(key);
      result.push(item);
    }
  }
  for (const item of incoming) {
    const key = getKey(item);
    if (!seen.has(key)) {
      seen.add(key);
      result.push(item);
    }
  }
  return result;
}

function mergeChannelStats(
  existing: Record<string, ChannelStats>,
  incoming: Record<string, ChannelStats>,
): Record<string, ChannelStats> {
  const merged: Record<string, ChannelStats> = {};
  for (const [slug, cur] of Object.entries(existing)) {
    if (!FORBIDDEN_KEYS.has(slug) && isChannelStats(cur)) {
      merged[slug] = { ...cur };
    }
  }
  for (const [slug, inc] of Object.entries(incoming)) {
    if (FORBIDDEN_KEYS.has(slug) || !isChannelStats(inc)) {
      continue;
    }
    const cur = merged[slug];
    if (!cur) {
      merged[slug] = { ...inc };
      continue;
    }
    merged[slug] = {
      slug: cur.slug || inc.slug,
      displayName: inc.displayName || cur.displayName,
      totalWatchSeconds: Math.max(cur.totalWatchSeconds, inc.totalWatchSeconds),
      sessionsCount: Math.max(cur.sessionsCount, inc.sessionsCount),
      lastWatchedAt: maxIsoTimestamp(cur.lastWatchedAt, inc.lastWatchedAt),
      lastSeenLiveAt: maxIsoTimestamp(cur.lastSeenLiveAt, inc.lastSeenLiveAt),
      isPriority: cur.isPriority || inc.isPriority,
    };
  }
  return merged;
}

/**
 * Serialize AppState to portable JSON with ephemeral browser tab/window IDs cleared.
 */
export function exportStateToJson(state: AppState): string {
  return JSON.stringify(sanitizeForExport(state), null, 2);
}

/**
 * Parse and validate an exported JSON AppState payload, applying either 'replace' or 'merge'.
 */
export function importStateFromJson(
  rawJson: string,
  existingState: AppState,
  mode: 'replace' | 'merge',
): ImportResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown JSON parse error';
    return { ok: false, error: `Invalid JSON: ${message}` };
  }

  if (!isPlainObject(parsed)) {
    return { ok: false, error: 'Imported JSON must be an object' };
  }

  if (parsed.schemaVersion !== CURRENT_SCHEMA_VERSION) {
    return {
      ok: false,
      error: `Unsupported schemaVersion: ${String(parsed.schemaVersion)}`,
    };
  }

  if (!validateAppStateShape(parsed)) {
    return { ok: false, error: 'Malformed AppState payload' };
  }

  const incoming = sanitizeForExport(parsed);

  if (mode === 'replace') {
    return { ok: true, state: incoming };
  }

  const mergedXpSamples = tailSlice(
    deduplicateByKey<XpSample>(
      existingState.xpSamples,
      incoming.xpSamples,
      (s) => `${s.timestamp}|${s.source}|${String(s.totalXp)}`,
    ).sort((a, b) => parseIsoMs(a.timestamp) - parseIsoMs(b.timestamp)),
    MAX_XP_SAMPLES,
  );

  const mergedSessions = tailSlice(
    deduplicateByKey<WatchSession>(
      existingState.watchSessions,
      incoming.watchSessions,
      (s) => s.id,
    ).sort((a, b) => parseIsoMs(a.startedAt) - parseIsoMs(b.startedAt)),
    MAX_WATCH_SESSIONS,
  );

  const mergedHealthLog = tailSlice(
    deduplicateByKey<HealthLogEntry>(
      existingState.keeperRuntime.healthLog,
      incoming.keeperRuntime.healthLog,
      (h) => `${h.timestamp}|${h.event}|${String(h.channelSlug)}|${h.detail}`,
    ).sort((a, b) => parseIsoMs(a.timestamp) - parseIsoMs(b.timestamp)),
    MAX_HEALTH_LOG_ENTRIES,
  );

  const mergedDebugCaptures = tailSlice(
    deduplicateByKey<DebugCaptureEntry>(
      existingState.debugCaptures,
      incoming.debugCaptures,
      (d) => `${d.capturedAt}|${d.channel}|${d.endpointOrSelector}`,
    ).sort((a, b) => parseIsoMs(a.capturedAt) - parseIsoMs(b.capturedAt)),
    MAX_DEBUG_CAPTURES,
  );

  return {
    ok: true,
    state: {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      profileProgress: mergeProfileProgress(existingState.profileProgress, incoming.profileProgress),
      xpSamples: mergedXpSamples,
      streakState: mergeStreakState(existingState.streakState, incoming.streakState),
      rewardUnpacks: deduplicateByKey<RewardUnpackRecord>(
        existingState.rewardUnpacks,
        incoming.rewardUnpacks,
        (r) => r.dedupeKey,
      ),
      collectiblesCatalog: mergeCollectiblesCatalog(
        existingState.collectiblesCatalog ?? [],
        incoming.collectiblesCatalog ?? [],
      ),
      channelStats: mergeChannelStats(existingState.channelStats, incoming.channelStats),
      watchSessions: mergedSessions,
      keeperConfig: existingState.keeperConfig,
      keeperRuntime: {
        ...existingState.keeperRuntime,
        healthLog: mergedHealthLog,
      },
      uiPrefs: existingState.uiPrefs,
      debugCaptures: mergedDebugCaptures,
    },
  };
}

function escapeCsvCell(value: string | number | boolean | null | undefined): string {
  const str = value === null || value === undefined ? '' : String(value);
  if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function formatCsv(
  headers: readonly string[],
  rows: readonly (readonly (string | number | boolean | null | undefined)[])[],
): string {
  const lines = [
    headers.map(escapeCsvCell).join(','),
    ...rows.map((row) => row.map(escapeCsvCell).join(',')),
  ];
  return lines.join('\n');
}

/**
 * Export reward unpack history to RFC-4180 CSV.
 */
export function exportRewardsToCsv(records: RewardUnpackRecord[]): string {
  const headers = [
    'openedAt',
    'caseType',
    'caseName',
    'itemName',
    'itemCategory',
    'rarity',
    'isDuplicate',
    'bonusWatchMinutes',
    'source',
    'notes',
  ] as const;

  const rows = records.map((r) => [
    r.openedAt,
    r.caseType,
    r.caseName,
    r.itemName,
    r.itemCategory,
    r.rarity,
    r.isDuplicate,
    r.bonusWatchMinutes,
    r.source,
    r.notes ?? '',
  ]);

  return formatCsv(headers, rows);
}

/**
 * Export per-channel watch statistics to RFC-4180 CSV.
 */
export function exportChannelsToCsv(stats: Record<string, ChannelStats>): string {
  const headers = [
    'slug',
    'displayName',
    'totalWatchSeconds',
    'sessionsCount',
    'isPriority',
    'lastWatchedAt',
  ] as const;

  const rows = Object.values(stats)
    .sort((a, b) => b.totalWatchSeconds - a.totalWatchSeconds || a.slug.localeCompare(b.slug))
    .map((ch) => [
      ch.slug,
      ch.displayName,
      ch.totalWatchSeconds,
      ch.sessionsCount,
      ch.isPriority,
      ch.lastWatchedAt ?? '',
    ]);

  return formatCsv(headers, rows);
}
