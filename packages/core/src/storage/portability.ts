import { normalizeBadgeWatchProgress } from '../drops/badgeWatch.js';
import {
  CURRENT_SCHEMA_VERSION,
  DEFAULT_CATEGORY_247_KEYWORDS,
  MAX_DEBUG_CAPTURES,
  MAX_HEALTH_LOG_ENTRIES,
  MAX_WATCH_SESSIONS,
  MAX_XP_SAMPLES,
  createDefaultLifetimeStats,
  createDefaultTwitchState,
  type AppState,
  type ChannelStats,
  type CollectibleCatalogItem,
  type DebugCaptureEntry,
  type DropCampaignProgress,
  type DropRewardProgress,
  type HealthLogEntry,
  type KeeperConfig,
  type KeeperRuntime,
  type LifetimeStats,
  type NotificationPrefs,
  type ProfileProgress,
  type RewardUnpackRecord,
  type StreakState,
  type TwitchState,
  type UiPrefs,
  type WatchSession,
  type XpSample,
} from './schema.js';
import { mergeCollectiblesCatalog } from '../parsers/accountSyncParser.js';
import { normalizeAutoChatState } from '../chat/autoChat.js';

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
const DROP_CAMPAIGN_STATUSES = ['active', 'upcoming', 'expired', 'completed'] as const;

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

function isDropRewardProgress(value: unknown): value is DropRewardProgress {
  if (!isPlainObject(value)) return false;
  return (
    isString(value.id) &&
    isString(value.name) &&
    isFiniteNumber(value.requiredMinutes) &&
    isFiniteNumber(value.progressMinutes) &&
    isBoolean(value.claimed) &&
    isBoolean(value.readyToClaim) &&
    (value.itemCategory === undefined || isOneOf(value.itemCategory, ITEM_CATEGORIES)) &&
    (value.imageUrl === undefined || isNullableString(value.imageUrl))
  );
}

function isDropCampaignProgress(value: unknown): value is DropCampaignProgress {
  if (!isPlainObject(value)) return false;
  return (
    isString(value.id) &&
    isString(value.name) &&
    isNullableString(value.organizationName) &&
    isString(value.categoryName) &&
    isString(value.categorySlug) &&
    isStringArray(value.eligibleChannelSlugs) &&
    isNullableString(value.startsAt) &&
    isNullableString(value.endsAt) &&
    isOneOf(value.status, DROP_CAMPAIGN_STATUSES) &&
    isFiniteNumber(value.progressMinutes) &&
    isFiniteNumber(value.maxRequiredMinutes) &&
    isFiniteNumber(value.remainingMinutes) &&
    isBoolean(value.allClaimed) &&
    isBoolean(value.hasReadyReward) &&
    Array.isArray(value.rewards) &&
    value.rewards.every(isDropRewardProgress) &&
    isString(value.updatedAt)
  );
}

function pickBoolean(value: unknown, fallback: boolean): boolean {
  return isBoolean(value) ? value : fallback;
}

function pickNullableString(value: unknown, fallback: string | null): string | null {
  return isNullableString(value) ? value : fallback;
}

function pickNonNegativeNumber(value: unknown, fallback: number): number {
  return isFiniteNumber(value) && value >= 0 ? value : fallback;
}

function pickStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter(isString) : [];
}

function sanitizeChannelStatsRecord(value: unknown): Record<string, ChannelStats> {
  const out: Record<string, ChannelStats> = {};
  if (!isPlainObject(value)) return out;
  for (const [slug, stats] of Object.entries(value)) {
    if (!FORBIDDEN_KEYS.has(slug) && isChannelStats(stats)) {
      out[slug] = { ...stats };
    }
  }
  return out;
}

/**
 * Normalize a (possibly partial or legacy) Twitch state block, filling any
 * missing or malformed field from `createDefaultTwitchState()`.
 */
function normalizeTwitchState(raw: unknown): TwitchState {
  const defaults = createDefaultTwitchState();
  const src: Record<string, unknown> = isPlainObject(raw) ? raw : {};
  const cfg: Record<string, unknown> = isPlainObject(src.config) ? src.config : {};
  const rt: Record<string, unknown> = isPlainObject(src.runtime) ? src.runtime : {};
  const dc = defaults.config;
  const dr = defaults.runtime;

  const pollIntervalSeconds =
    isFiniteNumber(cfg.pollIntervalSeconds) && cfg.pollIntervalSeconds > 0
      ? cfg.pollIntervalSeconds
      : dc.pollIntervalSeconds;

  return {
    config: {
      enabled: pickBoolean(cfg.enabled, dc.enabled),
      priorityChannels: pickStringArray(cfg.priorityChannels),
      autoDropsEnabled: pickBoolean(cfg.autoDropsEnabled, dc.autoDropsEnabled),
      dropsPinnedCampaignId: pickNullableString(cfg.dropsPinnedCampaignId, dc.dropsPinnedCampaignId),
      dropsExcludedCampaignIds: pickStringArray(cfg.dropsExcludedCampaignIds),
      dropsPriorityCampaignIds: pickStringArray(cfg.dropsPriorityCampaignIds),
      dropsExcludedCategories: pickStringArray(cfg.dropsExcludedCategories),
      autoClaimDropsEnabled: pickBoolean(cfg.autoClaimDropsEnabled, dc.autoClaimDropsEnabled),
      autoClaimChannelPointsEnabled: pickBoolean(
        cfg.autoClaimChannelPointsEnabled,
        dc.autoClaimChannelPointsEnabled,
      ),
      ecoMode160p: pickBoolean(cfg.ecoMode160p, dc.ecoMode160p),
      tabMute: pickBoolean(cfg.tabMute, dc.tabMute),
      pollIntervalSeconds,
      badgeWatchEnabled: pickBoolean(cfg.badgeWatchEnabled, dc.badgeWatchEnabled),
    },
    runtime: {
      username: pickNullableString(rt.username, dr.username),
      activeChannelSlug: pickNullableString(rt.activeChannelSlug, dr.activeChannelSlug),
      playbackState: isOneOf(rt.playbackState, PLAYBACK_STATES) ? rt.playbackState : dr.playbackState,
      lastHeartbeatAt: pickNullableString(rt.lastHeartbeatAt, dr.lastHeartbeatAt),
      lastSwitchAt: pickNullableString(rt.lastSwitchAt, dr.lastSwitchAt),
      channelPointsClaimedCount: pickNonNegativeNumber(
        rt.channelPointsClaimedCount,
        dr.channelPointsClaimedCount,
      ),
      dropsClaimedCount: pickNonNegativeNumber(rt.dropsClaimedCount, dr.dropsClaimedCount),
      healthLog: tailSlice(
        Array.isArray(rt.healthLog) ? rt.healthLog.filter(isHealthLogEntry) : [],
        MAX_HEALTH_LOG_ENTRIES,
      ),
    },
    channelStats: sanitizeChannelStatsRecord(src.channelStats),
    dropsCampaigns: Array.isArray(src.dropsCampaigns)
      ? src.dropsCampaigns.filter(isDropCampaignProgress)
      : [],
    dropsLastScannedAt: pickNullableString(src.dropsLastScannedAt, defaults.dropsLastScannedAt),
    badgeWatch: normalizeBadgeWatchProgress(src.badgeWatch),
  };
}

function sanitizeForExport(state: AppState): AppState {
  const { twitch, ...rest } = state;
  const sanitized = sanitizeKickStateForExport(rest);
  return twitch === undefined || twitch === null
    ? sanitized
    : { ...sanitized, twitch: normalizeTwitchState(twitch) };
}

function sanitizeKickStateForExport(state: AppState): AppState {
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
    lifetimeStats: normalizeLifetimeStats(state.lifetimeStats),
    ...(state.autoChat === undefined || state.autoChat === null
      ? {}
      : { autoChat: normalizeAutoChatState(state.autoChat) }),
  };
}

function finiteCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : 0;
}

function isoOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

/** Coerce an untrusted lifetime block; every counter floors at 0. */
export function normalizeLifetimeStats(raw: unknown): LifetimeStats {
  const base = createDefaultLifetimeStats();
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return base;
  const value = raw as Record<string, unknown>;
  return {
    firstTrackedAt: isoOrNull(value.firstTrackedAt),
    lastUpdatedAt: isoOrNull(value.lastUpdatedAt),
    watchSeconds: finiteCount(value.watchSeconds),
    sessionCount: finiteCount(value.sessionCount),
    rewardsUnpacked: finiteCount(value.rewardsUnpacked),
    dropsClaimed: finiteCount(value.dropsClaimed),
    challengesClaimed: finiteCount(value.challengesClaimed),
    xpGained: finiteCount(value.xpGained),
    levelsGained: finiteCount(value.levelsGained),
  };
}

/** Merge two lifetime blocks: counters take the larger side, dates the wider span. */
export function mergeLifetimeStats(
  existing: LifetimeStats | undefined,
  incoming: LifetimeStats | undefined,
): LifetimeStats {
  const a = normalizeLifetimeStats(existing);
  const b = normalizeLifetimeStats(incoming);
  const earliest = [a.firstTrackedAt, b.firstTrackedAt]
    .filter((v): v is string => typeof v === 'string')
    .sort()[0] ?? null;
  const latest = [a.lastUpdatedAt, b.lastUpdatedAt]
    .filter((v): v is string => typeof v === 'string')
    .sort()
    .pop() ?? null;
  return {
    firstTrackedAt: earliest,
    lastUpdatedAt: latest,
    watchSeconds: Math.max(a.watchSeconds, b.watchSeconds),
    sessionCount: Math.max(a.sessionCount, b.sessionCount),
    rewardsUnpacked: Math.max(a.rewardsUnpacked, b.rewardsUnpacked),
    dropsClaimed: Math.max(a.dropsClaimed, b.dropsClaimed),
    challengesClaimed: Math.max(a.challengesClaimed, b.challengesClaimed),
    xpGained: Math.max(a.xpGained, b.xpGained),
    levelsGained: Math.max(a.levelsGained, b.levelsGained),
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
  if (raw.autoChat !== undefined && raw.autoChat !== null && !isPlainObject(raw.autoChat)) {
    return false;
  }
  if (raw.twitch !== undefined && raw.twitch !== null) {
    // Twitch fields are normalized leniently, but a non-object block or a
    // prototype-pollution key is still treated as a malformed payload.
    if (!isPlainObject(raw.twitch)) {
      return false;
    }
    const twitchStats = raw.twitch.channelStats;
    if (twitchStats !== undefined && !isPlainObject(twitchStats)) {
      return false;
    }
    if (isPlainObject(twitchStats) && Object.keys(twitchStats).some((slug) => FORBIDDEN_KEYS.has(slug))) {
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

function mergeTwitchState(
  existingRaw: TwitchState | undefined,
  incomingRaw: TwitchState | undefined,
): TwitchState | undefined {
  const hasExisting = existingRaw !== undefined && existingRaw !== null;
  const hasIncoming = incomingRaw !== undefined && incomingRaw !== null;
  if (!hasExisting && !hasIncoming) return undefined;
  if (!hasExisting) return normalizeTwitchState(incomingRaw);
  if (!hasIncoming) return normalizeTwitchState(existingRaw);

  const existing = normalizeTwitchState(existingRaw);
  const incoming = normalizeTwitchState(incomingRaw);

  const mergedHealthLog = tailSlice(
    deduplicateByKey<HealthLogEntry>(
      existing.runtime.healthLog,
      incoming.runtime.healthLog,
      (h) => `${h.timestamp}|${h.event}|${String(h.channelSlug)}|${h.detail}`,
    ).sort((a, b) => parseIsoMs(a.timestamp) - parseIsoMs(b.timestamp)),
    MAX_HEALTH_LOG_ENTRIES,
  );

  // Drops campaigns are a snapshot of the last scan: keep the newer one (ties keep existing).
  const incomingScanIsNewer =
    parseIsoMs(incoming.dropsLastScannedAt) > parseIsoMs(existing.dropsLastScannedAt);

  return {
    // Like keeperConfig, local Twitch settings win over the imported backup.
    config: existing.config,
    runtime: {
      ...existing.runtime,
      username: existing.runtime.username ?? incoming.runtime.username,
      channelPointsClaimedCount: Math.max(
        existing.runtime.channelPointsClaimedCount,
        incoming.runtime.channelPointsClaimedCount,
      ),
      dropsClaimedCount: Math.max(existing.runtime.dropsClaimedCount, incoming.runtime.dropsClaimedCount),
      healthLog: mergedHealthLog,
    },
    channelStats: mergeChannelStats(existing.channelStats, incoming.channelStats),
    dropsCampaigns: incomingScanIsNewer ? incoming.dropsCampaigns : existing.dropsCampaigns,
    dropsLastScannedAt: maxIsoTimestamp(existing.dropsLastScannedAt, incoming.dropsLastScannedAt),
    badgeWatch: existing.badgeWatch ?? incoming.badgeWatch ?? null,
  };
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

  const mergedTwitch = mergeTwitchState(existingState.twitch, incoming.twitch);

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
      lifetimeStats: mergeLifetimeStats(
        existingState.lifetimeStats,
        incoming.lifetimeStats,
      ),
      ...(existingState.autoChat || incoming.autoChat
        ? { autoChat: normalizeAutoChatState(existingState.autoChat ?? incoming.autoChat) }
        : {}),
      ...(mergedTwitch ? { twitch: mergedTwitch } : {}),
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
