import type { DomProfileSnapshot, DomRewardsModalSnapshot } from '@kick-tracker/core';

export const WORKER_IPC_CHANNELS = {
  HEARTBEAT: 'kick-worker:heartbeat',
  API_TAP: 'kick-worker:api-tap',
  DOM_PROFILE: 'kick-worker:dom-profile',
  DOM_REWARDS: 'kick-worker:dom-rewards',
  AUTO_CLAIM_RESULT: 'kick-worker:auto-claim-result',
  COMMAND: 'kick-worker:command',
  SET_CHAT_CSS_ENABLED: 'kick-worker:set-chat-css-enabled',
} as const;

export interface WorkerApiTapPayload {
  endpointPath: string;
  payload: unknown;
  capturedAt: string;
}

export interface WorkerDomProfilePayload {
  snapshot: DomProfileSnapshot;
  capturedAt: string;
}

export interface WorkerDomRewardsPayload {
  snapshot: DomRewardsModalSnapshot;
  capturedAt: string;
}

export const TWITCH_WORKER_IPC_CHANNELS = {
  GQL_TAP: 'twitch-worker:gql-tap',
  HEARTBEAT: 'twitch-worker:heartbeat',
  POINTS_CLAIMED: 'twitch-worker:points-claimed',
  DROP_CLAIMED: 'twitch-worker:drop-claimed',
  /** Main -> preload: push the current {@link TwitchWorkerPrefs}. */
  SET_PREFS: 'twitch-worker:set-prefs',
  /** Main -> preload: one-shot {@link TwitchWorkerCommand}. */
  COMMAND: 'twitch-worker:command',
} as const;

export interface TwitchGqlTapPayload {
  payload: unknown;
  capturedAt: string;
}

export interface TwitchHeartbeatPayload {
  url: string;
  isPlaying: boolean;
  isPaused: boolean;
  isMuted: boolean;
  at: string;
}

export interface TwitchPointsClaimedPayload {
  channelSlug: string | null;
  at: string;
}

export interface TwitchDropClaimedPayload {
  rewardName: string | null;
  at: string;
}

export interface TwitchWorkerPrefs {
  autoClaimChannelPoints: boolean;
  autoClaimDrops: boolean;
  /** Collapse chat/sidebar (worker hidden and resource saver on). */
  suppressChat: boolean;
  ecoMode160p: boolean;
  muted: boolean;
}

export type TwitchWorkerCommand = { type: 'CLAIM_DROPS_NOW' };

export const TWITCH_ORIGIN = 'https://www.twitch.tv';

/** First path segments on twitch.tv that are never a channel login. */
export const TWITCH_NON_CHANNEL_SEGMENTS: ReadonlySet<string> = new Set([
  'directory',
  'drops',
  'inventory',
  'settings',
  'login',
  'signup',
  'logout',
  'search',
  'videos',
  'downloads',
  'jobs',
  'turbo',
  'prime',
  'subscriptions',
  'wallet',
  'friends',
  'messages',
  'popout',
  'moderator',
  'broadcast',
  'p',
  'u',
  'store',
  'following',
  'clip',
  'clips',
  'bits',
  'payments',
  'passport-callback',
  'embed',
]);

/** Extract a lowercase channel login from a twitch.tv URL, or null. */
export function extractTwitchChannelSlugFromUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    if (host !== 'twitch.tv' && host !== 'www.twitch.tv' && host !== 'm.twitch.tv') return null;
    const first = parsed.pathname.split('/').filter(Boolean)[0]?.toLowerCase() ?? '';
    if (!first || TWITCH_NON_CHANNEL_SEGMENTS.has(first)) return null;
    return /^[a-z0-9_]{2,25}$/.test(first) ? first : null;
  } catch {
    return null;
  }
}
