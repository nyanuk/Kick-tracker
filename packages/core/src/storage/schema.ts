import type { BadgeWatchProgress } from '../drops/badgeWatch.js';

export const CURRENT_SCHEMA_VERSION = 1 as const;

export const MAX_XP_SAMPLES = 500;
export const MAX_WATCH_SESSIONS = 1000;
export const MAX_HEALTH_LOG_ENTRIES = 200;
export const MAX_DEBUG_CAPTURES = 30;

export const DEFAULT_CATEGORY_247_KEYWORDS = [
  '24/7',
  '24-7',
  '247',
  '24h',
  'nonstop',
  'non-stop',
  'marathon',
  'subathon',
  'always on',
  'rerun',
  'loop',
] as const;

export type RarityTier = 'common' | 'uncommon' | 'rare' | 'epic' | 'legendary' | 'mythic';
export type CaseType = 'daily' | 'watch_event' | 'other';
export type ItemCategory = 'emote' | 'badge' | 'collectible' | 'prize' | 'xp' | 'other';
export type CaptureSource = 'auto_api' | 'auto_dom' | 'manual';

export interface ProfileProgress {
  username: string | null;
  level: number;
  progressXp: number | null;
  xpToNextLevel: number | null;
  totalXp: number | null;
  percentToNextLevel: number | null;
  source: 'api' | 'dom' | 'manual';
  updatedAt: string;
}

export interface XpSample {
  timestamp: string;
  level: number;
  totalXp: number | null;
  progressXp: number | null;
  xpToNextLevel: number | null;
  percentToNextLevel: number | null;
  source: 'api' | 'dom';
  isDuplicateBoost: boolean;
}

export interface StreakState {
  currentStreakDays: number;
  freezeCount: number;
  dailyClaimedForCycleKey: string | null;
  dailyResetAtIso: string | null;
  resetHourLocal: number; // default 1 (01:00 AM fallback)
  watchCaseName: string | null;
  watchCaseProgressMinutes: number;
  watchCaseTargetMinutes: number; // default 180
  watchCaseClaimedForCycleKey: string | null;
  watchCaseCycleKey?: string | null;
  updatedAt: string | null;
}

export interface RewardUnpackRecord {
  id: string;
  dedupeKey: string;
  openedAt: string;
  caseType: CaseType;
  caseName: string;
  itemName: string;
  itemCategory: ItemCategory;
  rarity: RarityTier;
  isDuplicate: boolean;
  bonusWatchMinutes: number;
  source: CaptureSource;
  imageUrl?: string;
  collectibleId?: string;
  notes?: string;
}

export type CollectibleCatalogSource = 'collectibles' | 'drops';

export interface CollectibleCatalogItem {
  id: string;
  name: string;
  itemCategory: ItemCategory;
  rarity: RarityTier;
  unlocked: boolean;
  unlockedAt: string | null;
  imageUrl: string | null;
  catalogSource?: CollectibleCatalogSource;
  sourceLabel?: string | null;
  description?: string | null;
}

export type BadgePlatform = 'twitch' | 'kick' | 'other';
export type BadgeCostKind = 'free' | 'paid' | 'unknown';

export interface ObtainableBadgeRecord {
  id: string;
  title: string;
  platform: BadgePlatform;
  costKind: BadgeCostKind;
  estimatedCost: string | null;
  howToGet: string;
  startsAt: string | null;
  endsAt: string | null;
  isActive: boolean;
  imageUrl: string | null;
  sourceUrl: string | null;
  sources: string[];
  firstSeenAt: string;
  isNew?: boolean;
}

export interface ChannelStats {
  slug: string;
  displayName: string;
  totalWatchSeconds: number;
  sessionsCount: number;
  lastWatchedAt: string | null;
  lastSeenLiveAt: string | null;
  isPriority: boolean;
}

export interface WatchSession {
  id: string;
  channelSlug: string;
  startedAt: string;
  endedAt: string;
  activeSeconds: number;
  keeperManaged: boolean;
}

export type KeeperMode = 'pinned_tab' | 'compact_window';
export type FallbackMode = 'followed' | 'category' | 'backup_list' | 'none';
export type PlaybackState = 'idle' | 'playing' | 'stalled' | 'paused' | 'offline' | 'auth_blocked';

export interface DropRewardProgress {
  id: string;
  name: string;
  requiredMinutes: number;
  progressMinutes: number;
  claimed: boolean;
  readyToClaim: boolean;
  itemCategory?: ItemCategory;
  imageUrl?: string | null;
}

export interface DropCampaignProgress {
  id: string;
  name: string;
  organizationName: string | null;
  categoryName: string;
  categorySlug: string;
  eligibleChannelSlugs: string[];
  startsAt: string | null;
  endsAt: string | null;
  status: 'active' | 'upcoming' | 'expired' | 'completed';
  progressMinutes: number;
  maxRequiredMinutes: number;
  remainingMinutes: number;
  allClaimed: boolean;
  hasReadyReward: boolean;
  rewards: DropRewardProgress[];
  updatedAt: string;
}

export interface KickChallengeStatus {
  id: string;
  name: string;
  description: string | null;
  recurrence: string | null;
  contributesToStreak: boolean;
  status: 'in_progress' | 'claimable' | 'claimed' | 'unknown';
  progressMinutes: number | null;
  targetMinutes: number | null;
  resetsAtIso: string | null;
  eventEndsAtIso: string | null;
}

export interface AccountSyncSummary {
  syncedAt: string;
  authenticated: boolean;
  username: string | null;
  levelSynced: boolean;
  streakSynced: boolean;
  challengesCount: number;
  claimableChallengesCount: number;
  boxedRewardsCount: number;
  collectiblesOwnedCount: number;
  collectiblesTotalCount?: number;
  rewardsInventoryCount: number;
  claimedDropsCount: number;
  followedChannelsCount: number;
  newlyImportedRewardsCount: number;
}

export interface KeeperConfig {
  enabled: boolean;
  mode: KeeperMode;
  priorityChannels: string[];
  fallbackMode: FallbackMode;
  fallbackCategory: string | null;
  prefer247InCategory: boolean;
  categoryMatchKeywords: string[];
  fallbackChannels: string[];
  autoDropsEnabled: boolean;
  dropsPinnedCampaignId: string | null;
  dropsExcludedCampaignIds: string[];
  dropsPriorityCampaignIds: string[];
  dropsExcludedCategories: string[];
  hopOnCategoryMismatch: boolean;
  hopOnStreamRefresh: boolean;
  ecoMode160p: boolean;
  tabMute: boolean;
  autoClaimEnabled: boolean; // MUST default to false
  autoClaimDropsEnabled: boolean; // MUST default to false
  autoClaimCutoffHourLocal: number | null; // e.g. 23 (11 PM local), null = claim anytime when ready
  pollIntervalSeconds: number; // default 60
  stallThresholdSeconds: number; // default 45
}

export interface HealthLogEntry {
  timestamp: string;
  event:
    | 'started'
    | 'stopped'
    | 'switched_priority'
    | 'switched_fallback'
    | 'switched_drop_campaign'
    | 'category_mismatch_hop'
    | 'stream_refreshed'
    | 'soft_play_recovery'
    | 'tab_reload_recovery'
    | 'auth_blocked'
    | 'auto_claim_attempted'
    | 'auto_claim_aborted'
    | 'drop_claimed'
    | 'drop_detected'
    | 'account_synced'
    | 'offline_waiting';
  channelSlug: string | null;
  detail: string;
}

export interface KeeperRuntime {
  keeperTabId: number | null;
  keeperWindowId: number | null;
  activeChannelSlug: string | null;
  activeSource: 'priority' | 'fallback' | 'manual' | 'none';
  playbackState: PlaybackState;
  consecutiveReloads: number;
  lastHeartbeatAt: string | null;
  lastSwitchAt: string | null;
  lastAutoClaimAttemptCycleKey: string | null;
  healthLog: HealthLogEntry[]; // cap 200
}

export interface NotificationPrefs {
  streakWarningHoursBeforeReset: number; // default 2
  dailyReady: boolean;
  watchCaseReady: boolean;
  priorityLive: boolean;
  actionNeeded: boolean;
}

export interface UiPrefs {
  hudVisible: boolean;
  hudCollapsed: boolean;
  hudPosition: { x: number; y: number };
  dailyWatchGoalHours: number; // default 4
  notifications: NotificationPrefs;
  debugCaptureEnabled: boolean; // default false
}

export interface DebugCaptureEntry {
  capturedAt: string;
  channel: 'api' | 'dom';
  endpointOrSelector: string;
  sanitizedPreview: unknown; // cap 30
}

export interface TwitchConfig {
  enabled: boolean;
  priorityChannels: string[];
  autoDropsEnabled: boolean;
  dropsPinnedCampaignId: string | null;
  dropsExcludedCampaignIds: string[];
  dropsPriorityCampaignIds: string[];
  dropsExcludedCategories: string[];
  autoClaimDropsEnabled: boolean; // MUST default to false
  autoClaimChannelPointsEnabled: boolean;
  ecoMode160p: boolean;
  tabMute: boolean;
  pollIntervalSeconds: number; // default 60
  /** Watch 30 min a day in a badge quest category (Pokémon chat badges). Default true. */
  badgeWatchEnabled: boolean;
}

export interface TwitchRuntime {
  username: string | null;
  activeChannelSlug: string | null;
  playbackState: PlaybackState;
  lastHeartbeatAt: string | null;
  lastSwitchAt: string | null;
  channelPointsClaimedCount: number;
  dropsClaimedCount: number;
  healthLog: HealthLogEntry[]; // cap 200
}

export interface TwitchState {
  config: TwitchConfig;
  runtime: TwitchRuntime;
  channelStats: Record<string, ChannelStats>;
  dropsCampaigns: DropCampaignProgress[];
  dropsLastScannedAt: string | null;
  /** Today's daily badge watch (UTC day). */
  badgeWatch?: BadgeWatchProgress | null;
}

/** Why an auto-chat line was sent; `reply` is one the user wrote (in the app or on the phone). */
export type AutoChatSource = 'scheduled' | 'copycat' | 'reply';

/** Someone in chat @mentioned the account or replied to one of its messages. */
export interface AutoChatMention {
  id: string; // Kick's message id
  at: string;
  channelSlug: string;
  sender: string;
  text: string;
  kind: 'mention' | 'reply';
  answeredAt: string | null;
}

/** Opt-in "join the spam train" behaviour: repeat what chat is repeating. */
export interface AutoChatCopycatConfig {
  enabled: boolean; // MUST default to false
  minDistinctSenders: number; // how many different users must post the same line
  windowSeconds: number; // how far back repeats are counted
  delaySeconds: number; // wait this long after the train before joining it
  maxLength: number; // never copy a line longer than this
  maxPerSession: number;
  blocklist: string[]; // substrings that are never copied
}

/** A weekly time range in local time; the day is `Date#getDay()` (0 = Sunday). */
export interface AutoChatTimeWindow {
  days: number[];
  startMinute: number; // minutes after midnight
  endMinute: number; // not after start = runs past midnight
}

export interface AutoChatSchedule {
  windows: AutoChatTimeWindow[]; // only send inside these; empty = any time
  blackouts: AutoChatTimeWindow[]; // never send inside these, wins over windows
  startDate: string | null; // local YYYY-MM-DD, inclusive
  endDate: string | null; // local YYYY-MM-DD, inclusive
}

export type AutoChatOrder = 'in_order' | 'shuffle';

export interface AutoChatConfig {
  enabled: boolean; // MUST default to false
  channels: string[]; // empty = whichever channel the app is watching
  messages: string[]; // sent in order, then from the top again
  order: AutoChatOrder;
  intervalMinutes: number;
  jitterSeconds: number; // deterministic spread so sends are not clockwork
  maxPerSession: number; // hard cap of scheduled lines per channel per day
  minGapSeconds: number; // floor between any two sends, scheduled or copycat
  startDelaySeconds: number; // read chat this long before the first send
  liveOnly: boolean; // only send while the stream is live
  schedule: AutoChatSchedule;
  pausedUntilIso: string | null; // "pause for an hour" and friends
  copycat: AutoChatCopycatConfig;
}

export interface AutoChatLogEntry {
  at: string;
  channelSlug: string | null;
  text: string;
  source: AutoChatSource;
}

/** Counters for one channel on one local day. */
export interface AutoChatSession {
  sent: number; // scheduled lines
  copied: number; // copycat lines
  lastSentAtIso: string;
}

export interface AutoChatRuntime {
  sessions: Record<string, AutoChatSession>; // keyed `${slug}|${localDate}`, today only
  lastSentAtIso: string | null; // across all channels
  lastSentText: string | null;
  nextRotationIndex: number;
  log: AutoChatLogEntry[]; // cap 50
  mentions: AutoChatMention[]; // pings while auto-chat was on, cap 100
}

export interface AutoChatState {
  config: AutoChatConfig;
  runtime: AutoChatRuntime;
}

/**
 * Create a fresh Twitch state block with safe defaults (Twitch disabled,
 * drop auto-claim off, channel points auto-claim on).
 */
export function createDefaultTwitchState(): TwitchState {
  return {
    config: {
      enabled: false,
      priorityChannels: [],
      autoDropsEnabled: false,
      dropsPinnedCampaignId: null,
      dropsExcludedCampaignIds: [],
      dropsPriorityCampaignIds: [],
      dropsExcludedCategories: [],
      autoClaimDropsEnabled: false,
      autoClaimChannelPointsEnabled: true,
      ecoMode160p: true,
      tabMute: true,
      pollIntervalSeconds: 60,
      badgeWatchEnabled: true,
    },
    runtime: {
      username: null,
      activeChannelSlug: null,
      playbackState: 'idle',
      lastHeartbeatAt: null,
      lastSwitchAt: null,
      channelPointsClaimedCount: 0,
      dropsClaimedCount: 0,
      healthLog: [],
    },
    channelStats: {},
    dropsCampaigns: [],
    dropsLastScannedAt: null,
    badgeWatch: null,
  };
}

/**
 * All-time counters that outlive the capped history arrays. `watchSessions`
 * keeps only the last 1000 and `xpSamples` the last 500, so without these the
 * app forgets how much it has actually collected.
 */
export interface LifetimeStats {
  firstTrackedAt: string | null;
  lastUpdatedAt: string | null;
  /** Watch seconds the app credited, all time. */
  watchSeconds: number;
  sessionCount: number;
  rewardsUnpacked: number;
  dropsClaimed: number;
  challengesClaimed: number;
  xpGained: number;
  levelsGained: number;
}

export function createDefaultLifetimeStats(): LifetimeStats {
  return {
    firstTrackedAt: null,
    lastUpdatedAt: null,
    watchSeconds: 0,
    sessionCount: 0,
    rewardsUnpacked: 0,
    dropsClaimed: 0,
    challengesClaimed: 0,
    xpGained: 0,
    levelsGained: 0,
  };
}

export interface AppState {
  schemaVersion: typeof CURRENT_SCHEMA_VERSION;
  profileProgress: ProfileProgress | null;
  xpSamples: XpSample[]; // cap 500
  streakState: StreakState;
  rewardUnpacks: RewardUnpackRecord[];
  collectiblesCatalog?: CollectibleCatalogItem[];
  channelStats: Record<string, ChannelStats>;
  watchSessions: WatchSession[]; // cap 1000
  keeperConfig: KeeperConfig;
  keeperRuntime: KeeperRuntime;
  uiPrefs: UiPrefs;
  debugCaptures: DebugCaptureEntry[]; // cap 30
  twitch?: TwitchState; // absent until Twitch support is first used
  /** Scheduled/copycat chat sending; absent until auto-chat is first configured. */
  autoChat?: AutoChatState;
  /** All-time totals; absent in states written before this was added. */
  lifetimeStats?: LifetimeStats;
}

/**
 * Create a fresh canonical AppState v1 with safe defaults.
 */
export function createDefaultAppState(nowIso?: string): AppState {
  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    profileProgress: null,
    xpSamples: [],
    streakState: {
      currentStreakDays: 0,
      freezeCount: 0,
      dailyClaimedForCycleKey: null,
      dailyResetAtIso: null,
      resetHourLocal: 1,
      watchCaseName: null,
      watchCaseProgressMinutes: 0,
      watchCaseTargetMinutes: 180,
      watchCaseClaimedForCycleKey: null,
      watchCaseCycleKey: null,
      updatedAt: nowIso ?? null,
    },
    rewardUnpacks: [],
    collectiblesCatalog: [],
    channelStats: {},
    watchSessions: [],
    keeperConfig: {
      enabled: false,
      mode: 'compact_window',
      priorityChannels: [],
      fallbackMode: 'followed',
      fallbackCategory: null,
      prefer247InCategory: false,
      categoryMatchKeywords: [...DEFAULT_CATEGORY_247_KEYWORDS],
      fallbackChannels: [],
      autoDropsEnabled: false,
      dropsPinnedCampaignId: null,
      dropsExcludedCampaignIds: [],
      dropsPriorityCampaignIds: [],
      dropsExcludedCategories: [],
      hopOnCategoryMismatch: true,
      hopOnStreamRefresh: true,
      ecoMode160p: true,
      tabMute: true,
      autoClaimEnabled: false,
      autoClaimDropsEnabled: false,
      autoClaimCutoffHourLocal: null,
      pollIntervalSeconds: 60,
      stallThresholdSeconds: 45,
    },
    keeperRuntime: {
      keeperTabId: null,
      keeperWindowId: null,
      activeChannelSlug: null,
      activeSource: 'none',
      playbackState: 'idle',
      consecutiveReloads: 0,
      lastHeartbeatAt: null,
      lastSwitchAt: null,
      lastAutoClaimAttemptCycleKey: null,
      healthLog: [],
    },
    uiPrefs: {
      hudVisible: true,
      hudCollapsed: false,
      hudPosition: { x: 24, y: 24 },
      dailyWatchGoalHours: 4,
      notifications: {
        streakWarningHoursBeforeReset: 2,
        dailyReady: true,
        watchCaseReady: true,
        priorityLive: true,
        actionNeeded: true,
      },
      debugCaptureEnabled: false,
    },
    debugCaptures: [],
    lifetimeStats: createDefaultLifetimeStats(),
  };
}

function appendBounded<T>(items: readonly T[], item: T, cap: number): T[] {
  const next = [...items, item];
  return next.length > cap ? next.slice(next.length - cap) : next;
}

/**
 * Append an XP sample while enforcing the 500-entry ring buffer cap.
 */
export function appendXpSample(state: AppState, sample: XpSample): AppState {
  return {
    ...state,
    xpSamples: appendBounded(state.xpSamples, sample, MAX_XP_SAMPLES),
  };
}

/**
 * Append a watch session while enforcing the 1,000-entry ring buffer cap.
 */
export function appendWatchSession(state: AppState, session: WatchSession): AppState {
  return {
    ...state,
    watchSessions: appendBounded(state.watchSessions, session, MAX_WATCH_SESSIONS),
  };
}

/**
 * Append a keeper health log entry while enforcing the 200-entry ring buffer cap.
 */
export function appendHealthLog(state: AppState, entry: HealthLogEntry): AppState {
  return {
    ...state,
    keeperRuntime: {
      ...state.keeperRuntime,
      healthLog: appendBounded(state.keeperRuntime.healthLog, entry, MAX_HEALTH_LOG_ENTRIES),
    },
  };
}

/**
 * Append a sanitized debug capture while enforcing the 30-entry ring buffer cap.
 */
export function appendDebugCapture(state: AppState, entry: DebugCaptureEntry): AppState {
  return {
    ...state,
    debugCaptures: appendBounded(state.debugCaptures, entry, MAX_DEBUG_CAPTURES),
  };
}
