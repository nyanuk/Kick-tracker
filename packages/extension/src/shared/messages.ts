import type {
  AppState,
  AutoChatConfig,
  AutoChatSource,
  ChannelLiveInfo,
  DomProfileSnapshot,
  DomRewardsModalSnapshot,
  KeeperConfig,
  RewardUnpackRecord,
  UiPrefs,
} from '@kick-tracker/core';

export type TapPayloadKind = 'progression' | 'rewards' | 'channels' | 'unknown';

export interface MainWorldTapMessage {
  type: 'KICK_TRACKER_TAP';
  kind: TapPayloadKind;
  endpointPath: string;
  payload: unknown;
  capturedAt: string;
}

export interface PlaybackHeartbeat {
  channelSlug: string | null;
  videoExists: boolean;
  paused: boolean;
  currentTime: number;
  readyState: number;
  isLive: boolean;
  isAuthOrChallengePage: boolean;
  at: string;
}

export type ExtensionRuntimeMessage =
  | { type: 'GET_STATE' }
  | { type: 'TAP_API_PAYLOAD'; endpointPath: string; payload: unknown; capturedAt: string }
  | { type: 'DOM_PROFILE_SNAPSHOT'; snapshot: DomProfileSnapshot; capturedAt: string }
  | { type: 'DOM_REWARDS_SNAPSHOT'; snapshot: DomRewardsModalSnapshot; capturedAt: string }
  | { type: 'PLAYBACK_HEARTBEAT'; heartbeat: PlaybackHeartbeat }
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
  | { type: 'AUTO_CLAIM_RESULT'; attempted: boolean; cycleKey: string; abortedReason?: string }
  | { type: 'OPEN_DASHBOARD' }
  | { type: 'DESKTOP_AUTH_SYNC'; port: number; state: string }
  | { type: 'KEEPER_CLEAR_AUTH_BLOCKED' }
  | { type: 'AUTO_CHAT_UPDATE_CONFIG'; patch: Partial<AutoChatConfig> }
  | {
      type: 'AUTO_CHAT_SENT';
      channelSlug: string;
      sessionKey: string;
      text: string;
      source: AutoChatSource;
    }
  | { type: 'AUTO_CHAT_CLEAR_LOG' };

export type TabCommandMessage =
  | { type: 'SOFT_PLAY_RECOVER' }
  | { type: 'APPLY_ECO_QUALITY' }
  | { type: 'TRIGGER_AUTO_CLAIM'; cycleKey: string };

export type DesktopAuthSyncStatus =
  | 'connected'
  | 'waiting_login'
  | 'processing'
  | 'expired'
  | 'unreachable';

export type ExtensionRuntimeResponse =
  | {
      ok: true;
      state?: AppState;
      liveChannels?: Record<string, ChannelLiveInfo>;
      desktopAuthStatus?: DesktopAuthSyncStatus;
      username?: string;
    }
  | {
      ok: false;
      error: string;
      desktopAuthStatus?: DesktopAuthSyncStatus;
    };
