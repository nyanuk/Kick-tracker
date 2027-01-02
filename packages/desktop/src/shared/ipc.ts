import type { ChannelInfo } from './channelInfo.js';
import type { ChannelPicture } from './channelPictures.js';
import type { ChatReplyTarget, ChatUpdate } from './chat.js';
import type { ChatModRequest, ChatModResult } from './chatMod.js';
import type {
  AccountSyncSummary,
  AppState,
  AutoChatConfig,
  ChannelLiveInfo,
  DropCampaignProgress,
  KeeperConfig,
  KickChallengeStatus,
  ObtainableBadgeRecord,
  RewardUnpackRecord,
  TwitchConfig,
  UiPrefs,
} from '@kick-tracker/core';
import type { DesktopConfig } from './desktopConfig.js';
import type { KickAccountId } from './kickAccounts.js';

export interface SavedCookieSummary {
  hasSavedSessionCookie: boolean;
  savedCookieCount: number;
  savedCookieNames: string[];
}

export interface DefaultBrowserInfo {
  id:
    | 'chrome'
    | 'edge'
    | 'opera'
    | 'opera-gx'
    | 'brave'
    | 'vivaldi'
    | 'chromium'
    | 'firefox'
    | 'unknown';
  /** Human-readable name, e.g. "Google Chrome" or "your browser". */
  name: string;
  /** Address of the browser's extensions page, e.g. `edge://extensions`. */
  extensionsUrl: string | null;
  /** Whether this browser can run the (Chromium) companion extension. */
  supportsExtension: boolean;
}

/**
 * Which browser a sign-in attempt is opened in: the user's default, or a
 * specific Chromium browser they picked (Edge ships with Windows; Brave is
 * detected on disk).
 */
export type BrowserLoginTarget = 'default' | 'edge' | 'brave';

/** The browsers Kicker can launch by name, as opposed to the default one. */
export type NamedBrowserTarget = Exclude<BrowserLoginTarget, 'default'>;

export interface BrowserAuthBridgeStatus {
  phase: 'idle' | 'waiting' | 'connected' | 'error' | 'expired';
  message?: string;
  expiresAt?: string;
  /** The user's default browser (detected at startup). */
  browser?: DefaultBrowserInfo;
  /** Which browser the current/last sign-in was opened in. */
  launchedVia?: BrowserLoginTarget;
  /** The companion extension checked in for the current sign-in attempt. */
  extensionDetected?: boolean;
  /** No extension checked in shortly after opening the browser: show setup help. */
  needsExtensionSetup?: boolean;
}

/**
 * Live telemetry for the current background-player session: baselines captured
 * when the keeper starts plus what has been gained since then.
 */
export interface ActiveSessionTelemetry {
  startedAtIso: string;
  baselineWatchMinutes: number;
  baselineLevel: number | null;
  baselinePercentToNext: number | null;
  baselineClaimedDropsCount: number;
  baselineRewardsCount: number;
  watchMinutesGained: number;
  dropsClaimedGained: number;
  rewardsGained: number;
  recentGains: string[];
  /** Seconds since `startedAtIso` (filled by the Twitch keeper). */
  uptimeSeconds?: number;
  /** Twitch Channel Points earned this session (Twitch keeper only). */
  channelPointsGained?: number;
}

/** Runtime (non-persisted) status of the Twitch background worker. */
export interface TwitchRuntimeStatus {
  isWindowVisible: boolean;
  hasSavedSessionCookie: boolean;
  inAppLoginPending: boolean;
  activeSession: ActiveSessionTelemetry | null;
  liveChannels: Record<string, ChannelLiveInfo>;
  dropsCampaigns: DropCampaignProgress[];
  activeDropCampaignId: string | null;
  dropsLastScannedAt: string | null;
  /** Daily badge watch, or null when no badge quest is running. */
  badgeWatch?: {
    enabled: boolean;
    secondsToday: number;
    targetSeconds: number;
    questNames: string[];
  } | null;
}

/** Runtime status of the multi-source Badge Radar scanner. */
export interface BadgeRadarStatus {
  scanning: boolean;
  lastScannedAt: string | null;
  lastError: string | null;
  badges: ObtainableBadgeRecord[];
  sourceCounts: Record<string, number>;
}

/** StreamAlly Hardcore Challenge badge alerts (app-wide). */
export interface StreamAllyStatus {
  enabled: boolean;
  streamerSlug: string;
  streamerLive: boolean | null;
  lastCheckAt: string | null;
  lastError: string | null;
  openClaims: { id: string; badgeName: string; closesAt: string }[];
  /** Badges that opened, newest last. */
  log: { at: string; badgeName: string; closesAt: string }[];
}

/** Connection to the phone app through the relay. */
export interface PhoneLinkStatus {
  state: 'off' | 'connecting' | 'online' | 'error';
  detail: string;
  /** Last time the phone sent anything, or null when it never has. */
  lastPhoneSeenAt: string | null;
}

/**
 * The channel the in-app player is on. The player pulls the IVS HLS playlist
 * straight from the CDN, so it never loads kick.com's own page player.
 */
export interface WatchStatus {
  /** Channel being watched, or null when the player is idle. */
  slug: string | null;
  /** IVS master playlist, or null when the channel is offline or unresolved. */
  playbackUrl: string | null;
  isLive: boolean;
  displayName?: string | null;
  streamTitle?: string | null;
  category?: string | null;
  viewerCount?: number | null;
  /** Chatroom id for the chat panel, when the API gave one. */
  chatroomId?: number | null;
  /** Numeric channel id; the chat history endpoint is keyed by it. */
  channelId?: number | null;
  resolvedAt: string | null;
  /** Why the last resolve failed, for the player to show. */
  error?: string | null;
}

export interface DesktopRuntimeStatus {
  isKickWindowVisible: boolean;
  isPreviewUnmuted: boolean;
  xpStagnationWarning: boolean;
  workerMemoryMb: number | null;
  liveChannels: Record<string, ChannelLiveInfo>;
  hasSavedSessionCookie: boolean;
  savedCookieCount: number;
  savedCookieNames: string[];
  browserAuth: BrowserAuthBridgeStatus;
  inAppLoginPending: boolean;
  lastChannelLookup: ChannelLiveInfo | null;
  /** What the in-app player is tuned to. */
  watch: WatchStatus;
  dropsCampaigns: DropCampaignProgress[];
  activeDropCampaignId: string | null;
  dropsLastScannedAt: string | null;
  kickChallenges: KickChallengeStatus[];
  boxedRewardIds: string[];
  accountSync: AccountSyncSummary | null;
  collectiblesAssetMap: Record<string, string>;
  collectiblesCacheStats: {
    totalWithImages: number;
    cachedCount: number;
    syncing: boolean;
  };
  activeSession: ActiveSessionTelemetry | null;
  /** What Auto-Chat is waiting for or why it could not send; null while off. */
  autoChatStatus: string | null;
  /** Twitch worker status; attached by the main process when Twitch support is loaded. */
  twitch?: TwitchRuntimeStatus;
  /** A newer app version; attached by the main process. */
  appUpdate?: AppUpdateStatus;
  /** Badge Radar scan results; attached by the main process when loaded. */
  badgeRadar?: BadgeRadarStatus;
  /** Phone app link; attached by the main process. */
  phoneLink?: PhoneLinkStatus;
  /** StreamAlly badge watcher; attached by the main process. */
  streamAlly?: StreamAllyStatus;
  /** Twitch sign-in through the browser extension; attached by the main process. */
  twitchBrowserAuth?: BrowserAuthBridgeStatus;
}

/** One line per Kick account for the dashboard switcher and the tray menu. */
export interface KickAccountSummary {
  id: KickAccountId;
  label: string;
  enabled: boolean;
  /** Kick username once the account has synced, else null. */
  username: string | null;
  signedIn: boolean;
  /** Background player running for this account right now. */
  farming: boolean;
  playbackState: string | null;
  activeChannelSlug: string | null;
  level: number | null;
}

export interface DesktopStateSnapshot {
  appState: AppState;
  desktopConfig: DesktopConfig;
  status: DesktopRuntimeStatus;
  /** Which Kick account this snapshot describes; absent means the primary one. */
  accountId?: KickAccountId;
  /** Every account slot; attached by the main process alongside Twitch status. */
  accounts?: KickAccountSummary[];
}

export type DesktopRendererAction =
  | { type: 'GET_SNAPSHOT' }
  | { type: 'SET_ACTIVE_KICK_ACCOUNT'; accountId: KickAccountId }
  | { type: 'SET_KICK_ACCOUNT_ENABLED'; accountId: KickAccountId; enabled: boolean }
  | { type: 'RENAME_KICK_ACCOUNT'; accountId: KickAccountId; label: string }
  // Run any other action against a named account instead of the active one.
  | { type: 'FOR_ACCOUNT'; accountId: KickAccountId; action: DesktopRendererAction }
  | { type: 'KEEPER_START' }
  | { type: 'KEEPER_STOP' }
  | { type: 'KEEPER_UPDATE_CONFIG'; patch: Partial<KeeperConfig> }
  | {
      type: 'LOG_MANUAL_REWARD';
      record: Omit<RewardUnpackRecord, 'id' | 'dedupeKey' | 'source'>;
    }
  | { type: 'UPDATE_REWARD'; id: string; patch: Partial<RewardUnpackRecord> }
  | { type: 'DELETE_REWARD'; id: string }
  | { type: 'UPDATE_UI_PREFS'; patch: Partial<UiPrefs> }
  | { type: 'UPDATE_STREAK_PREFS'; resetHourLocal: number }
  | { type: 'IMPORT_STATE'; rawJson: string; mode: 'replace' | 'merge' }
  | { type: 'UPDATE_DESKTOP_CONFIG'; patch: Partial<DesktopConfig> }
  | { type: 'TOGGLE_KICK_WINDOW'; visible?: boolean }
  | { type: 'SET_PREVIEW_UNMUTED'; unmuted: boolean }
  | { type: 'CLEAR_KICK_SESSION' }
  | { type: 'IMPORT_KICK_COOKIE'; cookieValue: string }
  | { type: 'OPEN_IN_APP_LOGIN' }
  | { type: 'START_BROWSER_LOGIN'; browser?: BrowserLoginTarget }
  | {
      type: 'COPY_SIGN_IN_HELP';
      what: 'extensions_url' | 'extension_folder';
      browser?: BrowserLoginTarget;
    }
  | { type: 'CANCEL_BROWSER_LOGIN' }
  | { type: 'OPEN_EXTENSION_FOLDER' }
  | { type: 'LOOKUP_KICK_CHANNEL'; slug: string }
  /** Point the in-app player at a channel, or pass null to stop it. */
  | { type: 'WATCH_CHANNEL'; slug: string | null }
  /** Re-resolve the current channel, for when a stream restarts. */
  | { type: 'WATCH_REFRESH' }
  | { type: 'SCAN_FALLBACK_CATEGORY'; category?: string }
  | { type: 'SCAN_DROPS_NOW' }
  | { type: 'SYNC_ACCOUNT_NOW' }
  | { type: 'DOWNLOAD_COLLECTIBLES_LIBRARY' }
  | { type: 'OPEN_COLLECTIBLES_PAGE' }
  | { type: 'CLAIM_READY_NOW' }
  | { type: 'CLEAR_AUTH_BLOCKED' }
  | { type: 'AUTO_CHAT_UPDATE_CONFIG'; patch: Partial<AutoChatConfig> }
  | { type: 'AUTO_CHAT_SEND_NOW' }
  | { type: 'AUTO_CHAT_CLEAR_LOG' }
  | {
      type: 'AUTO_CHAT_REPLY';
      channelSlug: string;
      text: string;
      mentionId?: string | null;
      /** The message this answers, when it is a reply. */
      replyTo?: ChatReplyTarget;
    }
  | { type: 'AUTO_CHAT_CLEAR_MENTIONS' }
  | { type: 'PHONE_LINK_PAIR' }
  | { type: 'PHONE_LINK_UNPAIR' }
  | { type: 'PHONE_LINK_TEST' }
  | { type: 'SCAN_BADGE_RADAR' }
  | { type: 'STREAMALLY_OPEN_PAGE'; browser?: BrowserLoginTarget }
  | { type: 'STREAMALLY_CHECK_NOW' }
  | { type: 'STREAMALLY_TEST_ALERT' }
  | { type: 'TWITCH_BROWSER_LOGIN'; browser?: BrowserLoginTarget }
  | { type: 'TWITCH_BROWSER_LOGIN_CANCEL' }
  | TwitchRendererAction;

export type TwitchRendererAction =
  | { type: 'TWITCH_START' }
  | { type: 'TWITCH_STOP' }
  | { type: 'TWITCH_UPDATE_CONFIG'; patch: Partial<TwitchConfig> }
  | { type: 'TWITCH_OPEN_LOGIN' }
  | { type: 'TWITCH_CLEAR_SESSION' }
  | { type: 'TWITCH_IMPORT_COOKIE'; cookieValue: string }
  | { type: 'TWITCH_TOGGLE_WINDOW'; visible?: boolean }
  | { type: 'TWITCH_SCAN_DROPS_NOW' }
  | { type: 'TWITCH_CLAIM_READY_NOW' };

const TWITCH_ACTION_TYPES: ReadonlySet<string> = new Set<TwitchRendererAction['type']>([
  'TWITCH_START',
  'TWITCH_STOP',
  'TWITCH_UPDATE_CONFIG',
  'TWITCH_OPEN_LOGIN',
  'TWITCH_CLEAR_SESSION',
  'TWITCH_IMPORT_COOKIE',
  'TWITCH_TOGGLE_WINDOW',
  'TWITCH_SCAN_DROPS_NOW',
  'TWITCH_CLAIM_READY_NOW',
]);

/** True for actions owned by the Twitch keeper rather than the Kick engine. */
export function isTwitchRendererAction(
  action: DesktopRendererAction,
): action is TwitchRendererAction {
  return TWITCH_ACTION_TYPES.has(action.type);
}

export const IPC_CHANNELS = {
  GET_SNAPSHOT: 'kick-desktop:get-snapshot',
  SNAPSHOT_UPDATED: 'kick-desktop:snapshot-updated',
  DISPATCH_ACTION: 'kick-desktop:dispatch-action',
  EXPORT_JSON_DIALOG: 'kick-desktop:export-json-dialog',
  IMPORT_JSON_DIALOG: 'kick-desktop:import-json-dialog',
  EXPORT_CSV_DIALOG: 'kick-desktop:export-csv-dialog',
  CHECK_FOR_UPDATES: 'kick-desktop:check-for-updates',
  INSTALL_UPDATE: 'kick-desktop:install-update',
  OPEN_RELEASES_PAGE: 'kick-desktop:open-releases-page',
  OPEN_CHAT: 'kick-desktop:open-chat',
  CHAT_UPDATE: 'kick-desktop:chat-update',
  MODERATE_CHAT: 'kick-desktop:moderate-chat',
  CHANNEL_PICTURES: 'kick-desktop:channel-pictures',
  CHANNEL_INFO: 'kick-desktop:channel-info',
} as const;

/** A newer version, and how far along installing it is. */
export interface AppUpdateStatus {
  phase: 'none' | 'available' | 'downloading' | 'ready';
  version: string | null;
  downloadUrl: string | null;
  /** Bytes so far while downloading; total is 0 when GitHub does not say. */
  received?: number;
  total?: number;
}

export interface DesktopUpdateCheckResult {
  ok: boolean;
  currentVersion: string;
  latestVersion: string | null;
  updateAvailable: boolean;
  releaseUrl: string;
  downloadUrl: string | null;
  /** What GitHub says the installer hashes to, when it says so. */
  sha256?: string | null;
  error?: string;
}

export type DesktopActionResult =
  | { ok: true; snapshot: DesktopStateSnapshot }
  | { ok: false; error: string };

export interface DesktopDialogResult {
  ok: boolean;
  canceled?: boolean;
  filePath?: string;
  error?: string;
}

export interface DesktopImportDialogResult extends DesktopDialogResult {
  snapshot?: DesktopStateSnapshot;
}

export interface KickDesktopApi {
  getSnapshot(): Promise<DesktopStateSnapshot>;
  subscribeSnapshot(listener: (snapshot: DesktopStateSnapshot) => void): () => void;
  dispatchAction(action: DesktopRendererAction): Promise<DesktopActionResult>;
  exportJsonDialog(): Promise<DesktopDialogResult>;
  importJsonDialog(mode: 'replace' | 'merge'): Promise<DesktopImportDialogResult>;
  exportCsvDialog(kind: 'rewards' | 'channels'): Promise<DesktopDialogResult>;
  checkForUpdates(): Promise<DesktopUpdateCheckResult>;
  installUpdate(downloadUrl: string): Promise<DesktopDialogResult>;
  openReleasesPage(): Promise<void>;
  /** Follow a channel's live chat, or stop with null. */
  openChat(slug: string | null): Promise<void>;
  subscribeChat(listener: (update: ChatUpdate) => void): () => void;
  /** Look someone up or moderate, as the account the dashboard is showing. */
  moderateChat(slug: string, request: ChatModRequest): Promise<ChatModResult>;
  /** Profile pictures and ids for the channel list, by slug. */
  channelPictures?(slugs: readonly string[]): Promise<Record<string, ChannelPicture>>;
  /** What a channel shows under its stream. */
  channelInfo?(slug: string): Promise<ChannelInfo | null>;
}

/**
 * Create the initial runtime status for the desktop main process.
 */
/** A player that is not tuned to anything. */
export function createIdleWatchStatus(): WatchStatus {
  return { slug: null, playbackUrl: null, isLive: false, resolvedAt: null };
}

export function createDefaultRuntimeStatus(): DesktopRuntimeStatus {
  return {
    isKickWindowVisible: false,
    isPreviewUnmuted: false,
    xpStagnationWarning: false,
    workerMemoryMb: null,
    liveChannels: {},
    hasSavedSessionCookie: false,
    savedCookieCount: 0,
    savedCookieNames: [],
    browserAuth: { phase: 'idle' },
    inAppLoginPending: false,
    lastChannelLookup: null,
    watch: createIdleWatchStatus(),
    dropsCampaigns: [],
    activeDropCampaignId: null,
    dropsLastScannedAt: null,
    kickChallenges: [],
    boxedRewardIds: [],
    accountSync: null,
    collectiblesAssetMap: {},
    collectiblesCacheStats: {
      totalWithImages: 0,
      cachedCount: 0,
      syncing: false,
    },
    activeSession: null,
    autoChatStatus: null,
  };
}
