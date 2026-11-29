import type { DesktopConfig } from '../shared/desktopConfig.js';

/**
 * CSS injected into the background Kick worker window when resource-saver is
 * active and the Kick window is hidden. Collapses chat, sidebar, and
 * recommended panels to avoid layout/paint work without hiding `<video>` or
 * player controls.
 */
export const CHAT_SUPPRESSION_CSS = [
  '#chatroom,',
  '#channel-chatroom,',
  '#chatroom-messages,',
  '[id*="chatroom"],',
  '.chatroom,',
  '[data-testid="chatroom"],',
  '[data-testid="chat-panel"],',
  '[data-testid="chat-messages"],',
  '[data-testid="chat-input"],',
  '[data-testid="channel-chat"],',
  '[data-testid="chat-container"],',
  'aside,',
  '[data-testid="sidebar"],',
  '[data-testid="left-sidebar"],',
  '[data-testid="right-sidebar"],',
  '[data-testid="following-sidebar"],',
  '[data-testid="recommended-channels"],',
  '[data-testid="recommended-streams"],',
  '[aria-label*="Recommended" i] {',
  '  display: none !important;',
  '}',
].join('\n');

export interface ResourceFilterSession {
  fetch?: (input: string, init?: RequestInit) => Promise<Response>;
  webRequest: {
    onBeforeRequest: (
      listener: (
        details: { url: string; resourceType: string },
        callback: (response: { cancel?: boolean }) => void,
      ) => void,
    ) => void;
    onHeadersReceived?: (
      listener: (
        details: { url: string; resourceType: string; statusCode?: number; statusLine?: string },
        callback: (response: { cancel?: boolean }) => void,
      ) => void,
    ) => void;
    onErrorOccurred?: (
      listener: (details: { url: string; resourceType: string; error: string }) => void,
    ) => void;
  };
  getUserAgent?: () => string;
  setUserAgent?: (userAgent: string) => void;
  clearStorageData?: (options?: {
    origin?: string;
    storages?: Array<
      | 'cookies'
      | 'filesystem'
      | 'indexdb'
      | 'localstorage'
      | 'shadercache'
      | 'serviceworkers'
      | 'cachestorage'
    >;
  }) => Promise<void>;
  clearCache?: () => Promise<void>;
  cookies?: {
    set: (details: {
      url: string;
      name: string;
      value: string;
      domain?: string;
      path?: string;
      secure?: boolean;
      httpOnly?: boolean;
      sameSite?: 'unspecified' | 'no_restriction' | 'lax' | 'strict';
      expirationDate?: number;
    }) => Promise<void>;
    get?: (filter: {
      url?: string;
      domain?: string;
      name?: string;
    }) => Promise<
      Array<{
        name: string;
        value: string;
        domain?: string;
        path?: string;
        secure?: boolean;
        httpOnly?: boolean;
        sameSite?: string;
        expirationDate?: number;
      }>
    >;
    remove?: (url: string, name: string) => Promise<void>;
    flushStore?: () => Promise<void>;
    on?: (event: 'changed', listener: (...args: any[]) => void) => void;
  };
}

const AUTH_CHALLENGE_DOMAINS: readonly string[] = [
  'challenges.cloudflare.com',
  'hcaptcha.com',
  'recaptcha.net',
];

const STREAMING_CDN_DOMAINS: readonly string[] = ['live-video.net', 'ivs.rocks'];

const BLOCKED_CDN_DOMAINS: readonly string[] = [
  '7tv.app',
  'betterttv.net',
  'frankerfacez.com',
  'google-analytics.com',
  'googletagmanager.com',
  'sentry.io',
  'doubleclick.net',
  'scorecardresearch.com',
];

const HLS_MEDIA_EXTENSIONS: readonly string[] = [
  '.m3u8',
  '.ts',
  '.m4s',
  '.mp4',
  '.aac',
  '.vtt',
];

const COSMETIC_EXTENSIONS: readonly string[] = [
  '.png',
  '.gif',
  '.webp',
  '.jpg',
  '.jpeg',
  '.svg',
  '.ico',
  '.woff',
  '.woff2',
  '.ttf',
  '.eot',
  '.otf',
];

const BLOCKED_RESOURCE_TYPES = new Set(['image', 'font']);

function hostMatches(hostname: string, domain: string): boolean {
  return hostname === domain || hostname.endsWith(`.${domain}`);
}

function hostMatchesAny(hostname: string, domains: readonly string[]): boolean {
  return domains.some((domain) => hostMatches(hostname, domain));
}

function hasExtension(pathname: string, extensions: readonly string[]): boolean {
  return extensions.some((ext) => pathname.endsWith(ext));
}

function isAuthOrChallengeRequest(hostname: string, pathname: string): boolean {
  if (hostMatchesAny(hostname, AUTH_CHALLENGE_DOMAINS)) {
    return true;
  }
  if (
    (hostMatches(hostname, 'google.com') || hostMatches(hostname, 'gstatic.com')) &&
    pathname.startsWith('/recaptcha')
  ) {
    return true;
  }
  return hostMatches(hostname, 'kick.com') && pathname.startsWith('/cdn-cgi/');
}

function isMediaOrStreamingRequest(hostname: string, pathname: string): boolean {
  return (
    hasExtension(pathname, HLS_MEDIA_EXTENSIONS) ||
    hostMatchesAny(hostname, STREAMING_CDN_DOMAINS)
  );
}

function isCosmeticAsset(pathname: string, normalizedType: string): boolean {
  return (
    BLOCKED_RESOURCE_TYPES.has(normalizedType) ||
    hasExtension(pathname, COSMETIC_EXTENSIONS)
  );
}

function isKickCoreNonCosmeticRequest(
  hostname: string,
  pathname: string,
  normalizedType: string,
): boolean {
  return hostMatches(hostname, 'kick.com') && !isCosmeticAsset(pathname, normalizedType);
}

/**
 * Determine whether an outgoing request from the Kick worker session should be
 * cancelled to save CPU/bandwidth while running invisibly in the background.
 *
 * Always fails open (`false`) when the Kick window is visible, resource-saver
 * is disabled, the URL is malformed, or the request belongs to auth/CAPTCHA,
 * HLS/media playback, WebSockets, or Kick core non-cosmetic routes.
 */
export function shouldBlockWorkerRequest(
  url: string,
  resourceType: string,
  config: DesktopConfig,
  isKickWindowVisible: boolean,
): boolean {
  if (isKickWindowVisible || !config.resourceSaverEnabled) {
    return false;
  }
  if (typeof url !== 'string' || url.length === 0) {
    return false;
  }

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }

  const protocol = parsed.protocol.toLowerCase();
  if (protocol === 'ws:' || protocol === 'wss:') {
    return false;
  }
  if (protocol !== 'http:' && protocol !== 'https:') {
    return false;
  }

  const hostname = parsed.hostname.toLowerCase();
  const pathname = parsed.pathname.toLowerCase();
  const normalizedType = (resourceType ?? '').toLowerCase();

  // Check allowlist BEFORE any cosmetic or third-party CDN block rules so
  // login challenges, HLS video streams, and core Kick traffic never break.
  if (isAuthOrChallengeRequest(hostname, pathname)) {
    return false;
  }
  if (normalizedType === 'websocket' || hostMatches(hostname, 'pusher.com')) {
    return false;
  }
  if (isMediaOrStreamingRequest(hostname, pathname)) {
    return false;
  }
  if (isKickCoreNonCosmeticRequest(hostname, pathname, normalizedType)) {
    return false;
  }

  if (hostMatchesAny(hostname, BLOCKED_CDN_DOMAINS)) {
    return true;
  }
  return isCosmeticAsset(pathname, normalizedType);
}

/**
 * Attach the dynamic resource-saver request filter to an Electron session.
 */
export function installResourceFilter(
  session: ResourceFilterSession,
  getState: () => { config: DesktopConfig; isKickWindowVisible: boolean },
): void {
  session.webRequest.onBeforeRequest((details, callback) => {
    try {
      const { config, isKickWindowVisible } = getState();
      const cancel = shouldBlockWorkerRequest(
        details.url,
        details.resourceType,
        config,
        isKickWindowVisible,
      );
      callback({ cancel });
    } catch {
      callback({ cancel: false });
    }
  });
}
