import { PRIMARY_KICK_ACCOUNT_ID } from '../shared/kickAccounts.js';
import {
  app,
  BrowserWindow,
  session,
  type BrowserWindowConstructorOptions,
} from 'electron';
import type { DesktopConfig } from '../shared/desktopConfig.js';
import {
  TWITCH_ORIGIN,
  TWITCH_WORKER_IPC_CHANNELS,
  type TwitchWorkerCommand,
  type TwitchWorkerPrefs,
} from '../shared/workerIpc.js';
import { sanitizeBrowserUserAgent } from './kickWorker.js';
import type { ResourceFilterSession } from './resourceFilter.js';

export const TWITCH_WORKER_PARTITION = 'persist:twitch';

/** Each Kick account slot gets its own Twitch session; the first keeps the original one. */
export function twitchPartitionForAccount(accountId: string): string {
  return accountId === PRIMARY_KICK_ACCOUNT_ID ? TWITCH_WORKER_PARTITION : `${TWITCH_WORKER_PARTITION}-${accountId}`;
}
export const TWITCH_HOME_URL = `${TWITCH_ORIGIN}/`;
export const TWITCH_LOGIN_URL = `${TWITCH_ORIGIN}/login`;
export const TWITCH_DROPS_INVENTORY_URL = `${TWITCH_ORIGIN}/drops/inventory`;
/** Every currently available drop campaign (inventory only lists started ones). */
export const TWITCH_DROPS_CAMPAIGNS_URL = `${TWITCH_ORIGIN}/drops/campaigns`;
export const TWITCH_AUTH_COOKIE_NAME = 'auth-token';

const LOGIN_POLL_INTERVAL_MS = 2_000;
const DEFAULT_LOAD_RETRY_DELAY_MS = 350;

/** Hosts the Twitch worker may navigate to and always lets through the filter. */
const TWITCH_CORE_DOMAINS: readonly string[] = [
  'twitch.tv',
  'gql.twitch.tv',
  'id.twitch.tv',
  'passport.twitch.tv',
  'twitchsvc.net',
];

const TWITCH_VIDEO_DOMAINS: readonly string[] = ['ttvnw.net'];

const TWITCH_AUTH_CHALLENGE_DOMAINS: readonly string[] = [
  'challenges.cloudflare.com',
  'arkoselabs.com',
  'funcaptcha.com',
  'hcaptcha.com',
  'recaptcha.net',
];

const TWITCH_BLOCKED_ANALYTICS_DOMAINS: readonly string[] = [
  'google-analytics.com',
  'googletagmanager.com',
  'googletagservices.com',
  'doubleclick.net',
  'googlesyndication.com',
  'amazon-adsystem.com',
  'scorecardresearch.com',
  'comscore.com',
  'imasdk.googleapis.com',
  'sentry.io',
  'branch.io',
  'cdn.segment.com',
  '7tv.app',
  'betterttv.net',
  'frankerfacez.com',
];

const COSMETIC_EXTENSIONS: readonly string[] = [
  '.png',
  '.gif',
  '.webp',
  '.jpg',
  '.jpeg',
  '.svg',
  '.ico',
  '.avif',
  '.woff',
  '.woff2',
  '.ttf',
  '.eot',
  '.otf',
];

const COSMETIC_RESOURCE_TYPES = new Set(['image', 'font']);

function hostMatches(hostname: string, domain: string): boolean {
  return hostname === domain || hostname.endsWith(`.${domain}`);
}

function hostMatchesAny(hostname: string, domains: readonly string[]): boolean {
  return domains.some((domain) => hostMatches(hostname, domain));
}

function isCosmetic(pathname: string, normalizedType: string): boolean {
  return (
    COSMETIC_RESOURCE_TYPES.has(normalizedType) ||
    COSMETIC_EXTENSIONS.some((ext) => pathname.endsWith(ext))
  );
}

function parseHttpsUrl(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:' ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Whether the Twitch worker / login window may navigate to `rawUrl`: twitch.tv
 * (incl. id/passport subdomains) and the CAPTCHA providers Twitch login uses.
 */
export function isAllowedTwitchNavigationUrl(rawUrl: string): boolean {
  if (rawUrl === 'about:blank') return true;
  const parsed = parseHttpsUrl(rawUrl);
  if (!parsed) return false;
  const hostname = parsed.hostname.toLowerCase();
  return (
    hostMatchesAny(hostname, TWITCH_CORE_DOMAINS) ||
    hostMatchesAny(hostname, TWITCH_AUTH_CHALLENGE_DOMAINS)
  );
}

/**
 * Whether `rawUrl` is a Twitch sign-in page (www `/login` / `/signup`, or the
 * id/passport auth hosts) — i.e. Twitch bounced the worker to log in again.
 */
export function isTwitchLoginUrl(rawUrl: string | null | undefined): boolean {
  if (typeof rawUrl !== 'string' || !rawUrl) return false;
  const parsed = parseHttpsUrl(rawUrl);
  if (!parsed) return false;
  const hostname = parsed.hostname.toLowerCase();
  if (hostname === 'passport.twitch.tv' || hostname === 'id.twitch.tv') return true;
  if (hostname !== 'twitch.tv' && hostname !== 'www.twitch.tv') return false;
  return /^\/(login|signup)(\/|$)/i.test(parsed.pathname);
}

/**
 * Decide whether a request from the `persist:twitch` session should be cancelled.
 *
 * Fails open (`false`) when the window is visible, resource saver is off, or
 * the URL is malformed / non-http. Twitch core hosts, ttvnw.net HLS video and
 * login challenge providers are always allowed (Twitch core only for
 * non-cosmetic resources); analytics/ad hosts and cosmetic images/fonts are
 * blocked while hidden.
 */
export function shouldBlockTwitchRequest(
  url: string,
  resourceType: string,
  config: DesktopConfig,
  isVisible: boolean,
): boolean {
  if (isVisible || !config.resourceSaverEnabled) return false;
  if (typeof url !== 'string' || url.length === 0) return false;

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const protocol = parsed.protocol.toLowerCase();
  if (protocol === 'ws:' || protocol === 'wss:') return false;
  if (protocol !== 'http:' && protocol !== 'https:') return false;

  const hostname = parsed.hostname.toLowerCase();
  const pathname = parsed.pathname.toLowerCase();
  const normalizedType = (resourceType ?? '').toLowerCase();

  if (normalizedType === 'websocket' || normalizedType === 'mainframe') return false;
  if (hostMatchesAny(hostname, TWITCH_AUTH_CHALLENGE_DOMAINS)) return false;
  if (hostMatchesAny(hostname, TWITCH_VIDEO_DOMAINS)) return false;
  if (normalizedType === 'media') return false;
  if (hostMatchesAny(hostname, TWITCH_CORE_DOMAINS) && !isCosmetic(pathname, normalizedType)) {
    return false;
  }
  if (hostMatchesAny(hostname, TWITCH_BLOCKED_ANALYTICS_DOMAINS)) return true;
  return isCosmetic(pathname, normalizedType);
}

export type TwitchWindowPurpose = 'background' | 'preview' | 'login';

/**
 * Build BrowserWindow options for the Twitch worker. `background` respects
 * `DesktopConfig.workerMode`; `preview` is a framed 640x360 window; `login` is
 * a framed 640x720 window (no preload) for the in-app Twitch sign-in.
 */
export function buildTwitchWorkerWindowOptions(
  config: DesktopConfig,
  preloadPath: string,
  purpose: TwitchWindowPurpose = 'background',
  partition: string = TWITCH_WORKER_PARTITION,
): BrowserWindowConstructorOptions {
  const baseWebPreferences: Electron.WebPreferences = {
    backgroundThrottling: false,
    partition,
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: false,
    spellcheck: false,
  };

  if (purpose === 'login') {
    return {
      show: true,
      skipTaskbar: false,
      frame: true,
      width: 640,
      height: 720,
      title: 'Sign in to Twitch',
      autoHideMenuBar: true,
      backgroundColor: '#0E0E10',
      webPreferences: baseWebPreferences,
    };
  }

  const workerPreferences: Electron.WebPreferences = { ...baseWebPreferences, preload: preloadPath };

  if (purpose === 'preview') {
    return {
      show: true,
      skipTaskbar: false,
      frame: true,
      width: 640,
      height: 360,
      title: 'Twitch Worker',
      autoHideMenuBar: true,
      backgroundColor: '#0E0E10',
      webPreferences: { ...workerPreferences, offscreen: false },
    };
  }

  switch (config.workerMode) {
    case 'offscreen_1fps':
      return {
        show: false,
        skipTaskbar: true,
        width: 640,
        height: 360,
        backgroundColor: '#0E0E10',
        webPreferences: { ...workerPreferences, offscreen: true },
      };
    case 'micro_window':
      return {
        show: true,
        skipTaskbar: true,
        frame: false,
        width: 180,
        height: 110,
        alwaysOnTop: false,
        backgroundColor: '#0E0E10',
        webPreferences: workerPreferences,
      };
    case 'hidden':
    default:
      return {
        show: false,
        skipTaskbar: true,
        width: 640,
        height: 360,
        backgroundColor: '#0E0E10',
        webPreferences: workerPreferences,
      };
  }
}

/**
 * Parse a user-pasted Twitch `auth-token` cookie. Accepts the raw token, a
 * single `auth-token=...` / `auth_token=...` assignment, or a full Cookie
 * header (optionally prefixed with `Cookie:`). Returns null when no token found.
 */
export function parseTwitchAuthTokenInput(rawInput: string): string | null {
  if (typeof rawInput !== 'string') return null;
  const cleaned = rawInput
    .replace(/\r\n?/g, '\n')
    .trim()
    .replace(/^cookie\s*:\s*/i, '')
    .trim();
  if (!cleaned) return null;

  const unquote = (value: string): string => {
    const v = value.trim();
    return v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))
      ? v.slice(1, -1).trim()
      : v;
  };
  const isTokenLike = (value: string): boolean => /^[A-Za-z0-9]{16,128}$/.test(value);

  if (cleaned.includes('=')) {
    for (const segment of cleaned.split(/[;\n]/)) {
      const eq = segment.indexOf('=');
      if (eq <= 0) continue;
      const name = segment.slice(0, eq).trim().toLowerCase();
      if (name !== 'auth-token' && name !== 'auth_token') continue;
      const value = unquote(segment.slice(eq + 1));
      return isTokenLike(value) ? value : null;
    }
    return null;
  }

  // DevTools table row: "auth-token\t<value>\t.twitch.tv ..."
  if (cleaned.includes('\t')) {
    const cols = cleaned.split('\t').map((c) => c.trim());
    const idx = cols.findIndex((c) => c.toLowerCase() === 'auth-token');
    const value = idx >= 0 ? unquote(cols[idx + 1] ?? '') : '';
    return isTokenLike(value) ? value : null;
  }

  const raw = unquote(cleaned);
  return isTokenLike(raw) ? raw : null;
}

/** Normalize a Twitch channel login (lowercase, `[a-z0-9_]`), or null if invalid. */
export function normalizeTwitchChannelSlug(slug: string | null | undefined): string | null {
  if (typeof slug !== 'string') return null;
  const trimmed = slug.trim().toLowerCase().replace(/^@/, '');
  return /^[a-z0-9_]{2,25}$/.test(trimmed) ? trimmed : null;
}

export interface TwitchManagedWebContents {
  id: number;
  setAudioMuted(muted: boolean): void;
  send(channel: string, ...args: unknown[]): void;
  setFrameRate(fps: number): void;
  getURL(): string;
  getOSProcessId(): number;
  isDestroyed(): boolean;
  setWindowOpenHandler(
    handler: (details: { url: string }) => { action: 'deny' | 'allow' },
  ): void;
  on(event: string, listener: (...args: any[]) => void): unknown;
}

export interface TwitchManagedWindow {
  webContents: TwitchManagedWebContents;
  isDestroyed(): boolean;
  show(): void;
  focus(): void;
  hide(): void;
  close(): void;
  destroy(): void;
  loadURL(url: string): Promise<void>;
  on(event: string, listener: (...args: any[]) => void): unknown;
}

export interface TwitchWorkerManagerOptions {
  preloadPath: string;
  initialConfig: DesktopConfig;
  isAppQuitting: () => boolean;
  /** Session partition; defaults to the original app-wide Twitch session. */
  partition?: string;
  createWindow?: (options: BrowserWindowConstructorOptions) => TwitchManagedWindow;
  getSession?: () => ResourceFilterSession;
  /** Login confirmed by an `auth-token` cookie (in-app login or import). */
  onLoginDetected?: () => void;
  /** The `auth-token` cookie appeared or disappeared. */
  onAuthCookieChanged?: (hasAuthCookie: boolean) => void;
  /** User closed the visible preview (it is hidden, not destroyed). */
  onUserClosedWindow?: () => void;
  /** User closed the login window before signing in. */
  onLoginWindowClosed?: () => void;
  logDiagnostic?: (line: string) => void;
  retryDelayMs?: number;
  loginPollIntervalMs?: number;
}

export interface TwitchNavigationResult {
  ok: boolean;
  error?: string;
}

export interface TwitchWorkerManager {
  getWebContentsId(): number | null;
  getCurrentUrl(): string | null;
  isWindowVisible(): boolean;
  isLoginPending(): boolean;
  hasAuthCookie(): Promise<boolean>;
  openInAppLogin(): Promise<{ loadError?: string }>;
  importAuthTokenCookie(raw: string): Promise<{ ok: boolean; error?: string }>;
  clearSession(): Promise<void>;
  navigateToChannel(slug: string): Promise<TwitchNavigationResult>;
  navigateToDropsInventory(): Promise<TwitchNavigationResult>;
  navigateToDropsCampaigns(): Promise<TwitchNavigationResult>;
  navigateToUrl(url: string): Promise<TwitchNavigationResult>;
  toggleWindow(visible?: boolean): Promise<{ visible: boolean; loadError?: string }>;
  syncDesktopConfig(nextConfig: DesktopConfig): Promise<void>;
  syncWorkerPrefs(prefs: Omit<TwitchWorkerPrefs, 'suppressChat' | 'muted'> & { tabMute: boolean }): void;
  sendCommand(command: TwitchWorkerCommand): void;
  getWorkerMemoryMb(): number | null;
  /** Destroy the worker window (stops playback); keeps the session and login window. */
  stop(): void;
  destroy(): void;
}

function formatError(err: unknown): string {
  return err instanceof Error && err.message ? err.message : String(err ?? 'Unknown error');
}

function isAbortedNavigationError(err: unknown): boolean {
  const text =
    err && typeof err === 'object'
      ? `${(err as { code?: unknown }).code ?? ''} ${(err as { message?: unknown }).message ?? ''}`
      : String(err ?? '');
  return text.includes('ERR_ABORTED') || text.includes('(-3)');
}

function delay(ms: number): Promise<void> {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

/**
 * Create the Twitch worker controller: a dedicated `persist:twitch` window
 * (respecting `workerMode`), resource-saver filtering, in-app login window
 * with `auth-token` detection, cookie import, and navigation helpers.
 */
export function createTwitchWorkerManager(options: TwitchWorkerManagerOptions): TwitchWorkerManager {
  let config: DesktopConfig = options.initialConfig;
  let isVisible = false;
  let isPreviewWindow = false;
  let workerWindow: TwitchManagedWindow | null = null;
  let loginWindow: TwitchManagedWindow | null = null;
  let loginPollTimer: ReturnType<typeof setInterval> | null = null;
  let cookieRemovalTimer: ReturnType<typeof setTimeout> | null = null;
  let loginPending = false;
  let loginInitialAuthToken: string | null = null;
  let sessionPrepared = false;
  let currentUrl: string | null = null;
  let lastKnownAuthCookie: boolean | null = null;
  let suppressCookieEvents = false;
  let prefs: TwitchWorkerPrefs = {
    autoClaimChannelPoints: true,
    autoClaimDrops: false,
    suppressChat: true,
    ecoMode160p: true,
    muted: true,
  };
  let tabMute = true;

  const retryDelay = options.retryDelayMs ?? DEFAULT_LOAD_RETRY_DELAY_MS;
  const partition = options.partition ?? TWITCH_WORKER_PARTITION;
  const createWindowImpl =
    options.createWindow ??
    ((opts: BrowserWindowConstructorOptions): TwitchManagedWindow => new BrowserWindow(opts));
  const getSessionImpl =
    options.getSession ??
    ((): ResourceFilterSession => session.fromPartition(partition));

  function computePrefs(): TwitchWorkerPrefs {
    return {
      ...prefs,
      suppressChat: !isVisible && config.resourceSaverEnabled,
      muted: isVisible ? tabMute : true,
    };
  }

  function applyEnforcement(): void {
    const win = workerWindow;
    if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
    const effective = computePrefs();
    win.webContents.setAudioMuted(effective.muted);
    win.webContents.send(TWITCH_WORKER_IPC_CHANNELS.SET_PREFS, effective);
  }

  async function readAuthCookieValue(): Promise<string | null> {
    const ses = getSessionImpl();
    if (!ses.cookies?.get) return null;
    try {
      const cookies = await ses.cookies.get({ url: TWITCH_ORIGIN, name: TWITCH_AUTH_COOKIE_NAME });
      const found = cookies.find((c) => typeof c.value === 'string' && c.value.trim().length > 0);
      return found ? found.value.trim() : null;
    } catch {
      return null;
    }
  }

  async function readAuthCookie(): Promise<boolean> {
    return (await readAuthCookieValue()) !== null;
  }

  function cancelPendingCookieRemoval(): void {
    if (cookieRemovalTimer !== null) {
      clearTimeout(cookieRemovalTimer);
      cookieRemovalTimer = null;
    }
  }

  function publishAuthCookie(has: boolean): void {
    if (has) cancelPendingCookieRemoval();
    if (lastKnownAuthCookie === has) return;
    lastKnownAuthCookie = has;
    options.onAuthCookieChanged?.(has);
  }

  function stopLoginPolling(): void {
    if (loginPollTimer !== null) {
      clearInterval(loginPollTimer);
      loginPollTimer = null;
    }
  }

  function completeLogin(): void {
    if (!loginPending) return;
    loginPending = false;
    loginInitialAuthToken = null;
    stopLoginPolling();
    const win = loginWindow;
    loginWindow = null;
    if (win && !win.isDestroyed()) win.destroy();
    options.onLoginDetected?.();
  }

  async function checkLoginNow(): Promise<boolean> {
    const token = await readAuthCookieValue();
    const has = token !== null;
    publishAuthCookie(has);
    if (has && loginPending) {
      const currentLoginUrl =
        loginWindow && !loginWindow.isDestroyed() ? loginWindow.webContents.getURL() : '';
      const tokenChanged = loginInitialAuthToken === null || token !== loginInitialAuthToken;
      const leftLoginFlow = Boolean(
        currentLoginUrl &&
          currentLoginUrl !== 'about:blank' &&
          !isTwitchLoginUrl(currentLoginUrl),
      );
      if (tokenChanged || leftLoginFlow) {
        completeLogin();
      }
    }
    return has;
  }

  function prepareSession(): void {
    if (sessionPrepared) return;
    sessionPrepared = true;
    const ses = getSessionImpl();
    if (typeof ses.getUserAgent === 'function' && typeof ses.setUserAgent === 'function') {
      const ua = ses.getUserAgent();
      if (ua) ses.setUserAgent(sanitizeBrowserUserAgent(ua));
    }
    ses.webRequest.onBeforeRequest((details, callback) => {
      try {
        callback({ cancel: shouldBlockTwitchRequest(details.url, details.resourceType, config, isVisible || loginPending) });
      } catch {
        callback({ cancel: false });
      }
    });
    ses.cookies?.on?.(
      'changed',
      (_event: unknown, cookie: { name?: string; domain?: string }, cause: unknown, removed: boolean) => {
        if (suppressCookieEvents || cookie?.name !== TWITCH_AUTH_COOKIE_NAME) return;
        const domain = (cookie.domain ?? '').toLowerCase();
        if (!hostMatches(domain.replace(/^\./, ''), 'twitch.tv')) return;
        if (removed) {
          // Chromium fires removed=true with cause='overwrite' / 'expired_overwrite'
          // milliseconds before writing the replacement cookie; ignore transient swaps.
          if (cause === 'overwrite' || cause === 'expired_overwrite') return;
          cancelPendingCookieRemoval();
          cookieRemovalTimer = setTimeout(() => {
            cookieRemovalTimer = null;
            void readAuthCookie().then((stillPresent) => {
              if (!stillPresent) publishAuthCookie(false);
            });
          }, 150);
          (cookieRemovalTimer as { unref?: () => void }).unref?.();
          return;
        }
        cancelPendingCookieRemoval();
        void checkLoginNow();
      },
    );
  }

  function lockNavigation(win: TwitchManagedWindow): void {
    win.webContents.on('will-navigate', (event: { preventDefault(): void }, url: string) => {
      if (!isAllowedTwitchNavigationUrl(url)) event.preventDefault();
    });
    win.webContents.setWindowOpenHandler((details: { url: string }) => {
      // Keep popups (e.g. "Log in" links) inside the current window instead.
      if (isAllowedTwitchNavigationUrl(details.url) && !win.isDestroyed()) {
        void win.loadURL(details.url).catch(() => {});
      }
      return { action: 'deny' };
    });
  }

  async function safeLoad(win: TwitchManagedWindow, url: string): Promise<TwitchNavigationResult> {
    if (win.isDestroyed()) return { ok: false, error: 'Twitch window was destroyed.' };
    try {
      await win.loadURL(url);
      return { ok: true };
    } catch (firstErr) {
      if (isAbortedNavigationError(firstErr)) return { ok: true };
      await delay(retryDelay);
      if (win.isDestroyed()) return { ok: false, error: formatError(firstErr) };
      try {
        await win.loadURL(url);
        return { ok: true };
      } catch (retryErr) {
        if (isAbortedNavigationError(retryErr)) return { ok: true };
        const message = formatError(retryErr);
        options.logDiagnostic?.(`twitch-load-failed url=${url} err=${message}`);
        return { ok: false, error: message };
      }
    }
  }

  function ensureWorkerWindow(): TwitchManagedWindow {
    if (workerWindow && !workerWindow.isDestroyed()) return workerWindow;
    prepareSession();
    const usePreview = isVisible && config.workerMode !== 'hidden';
    isPreviewWindow = usePreview;
    const win = createWindowImpl(
      buildTwitchWorkerWindowOptions(
        config,
        options.preloadPath,
        usePreview ? 'preview' : 'background',
        partition,
      ),
    );
    workerWindow = win;

    if (config.workerMode === 'offscreen_1fps' && !usePreview) {
      win.webContents.setFrameRate(1);
      win.webContents.on('paint', () => {
        // Keeps offscreen frame production alive at 1fps.
      });
    }

    lockNavigation(win);
    win.webContents.on('dom-ready', applyEnforcement);
    win.webContents.on('did-finish-load', () => {
      applyEnforcement();
      void checkLoginNow();
    });
    win.webContents.on('render-process-gone', (_e: unknown, details: { reason?: string }) => {
      options.logDiagnostic?.(`twitch-render-process-gone: ${details?.reason ?? 'unknown'}`);
    });

    win.on('close', (event: { preventDefault(): void }) => {
      if (options.isAppQuitting()) return;
      event.preventDefault();
      isVisible = false;
      if (config.workerMode !== 'micro_window' || isPreviewWindow) win.hide();
      applyEnforcement();
      if (isPreviewWindow) void recreateForCurrentMode();
      options.onUserClosedWindow?.();
    });
    win.on('closed', () => {
      if (workerWindow === win) {
        workerWindow = null;
        isPreviewWindow = false;
      }
    });

    applyEnforcement();
    return win;
  }

  function captureUrl(win: TwitchManagedWindow): void {
    if (win.isDestroyed()) return;
    const url = win.webContents.getURL();
    if (url && url !== 'about:blank' && isAllowedTwitchNavigationUrl(url)) currentUrl = url;
  }

  /** Destroy the current worker window and rebuild it for the current mode/visibility. */
  async function recreateForCurrentMode(): Promise<TwitchNavigationResult> {
    const prev = workerWindow;
    if (prev && !prev.isDestroyed()) {
      captureUrl(prev);
      workerWindow = null;
      isPreviewWindow = false;
      prev.destroy();
    } else {
      workerWindow = null;
      isPreviewWindow = false;
    }
    if (!currentUrl && !isVisible) return { ok: true };
    const win = ensureWorkerWindow();
    if (isVisible) {
      win.show();
      win.focus();
    }
    const res = await safeLoad(win, currentUrl ?? TWITCH_HOME_URL);
    applyEnforcement();
    return res;
  }

  async function navigate(url: string): Promise<TwitchNavigationResult> {
    if (!isAllowedTwitchNavigationUrl(url)) {
      return { ok: false, error: `Navigation to ${url} is not allowed.` };
    }
    currentUrl = url;
    const win = ensureWorkerWindow();
    applyEnforcement();
    const res = await safeLoad(win, url);
    applyEnforcement();
    return res;
  }

  return {
    getWebContentsId(): number | null {
      return workerWindow && !workerWindow.isDestroyed() ? workerWindow.webContents.id : null;
    },

    getCurrentUrl(): string | null {
      if (workerWindow && !workerWindow.isDestroyed()) {
        const url = workerWindow.webContents.getURL();
        if (url && url !== 'about:blank') return url;
      }
      return currentUrl;
    },

    isWindowVisible(): boolean {
      return isVisible;
    },

    isLoginPending(): boolean {
      return loginPending;
    },

    async hasAuthCookie(): Promise<boolean> {
      prepareSession();
      const has = await readAuthCookie();
      publishAuthCookie(has);
      return has;
    },

    async openInAppLogin(): Promise<{ loadError?: string }> {
      prepareSession();
      if (loginWindow && !loginWindow.isDestroyed()) {
        loginWindow.show();
        loginWindow.focus();
        return {};
      }
      loginInitialAuthToken = await readAuthCookieValue();
      loginPending = true;
      const win = createWindowImpl(buildTwitchWorkerWindowOptions(config, options.preloadPath, 'login', partition));
      loginWindow = win;
      lockNavigation(win);
      win.webContents.on('did-navigate', () => {
        void checkLoginNow();
      });
      win.webContents.on('did-finish-load', () => {
        void checkLoginNow();
      });
      win.on('closed', () => {
        if (loginWindow === win) loginWindow = null;
        if (loginPending) {
          loginPending = false;
          loginInitialAuthToken = null;
          stopLoginPolling();
          options.onLoginWindowClosed?.();
        }
      });

      stopLoginPolling();
      loginPollTimer = setInterval(() => {
        void checkLoginNow();
      }, options.loginPollIntervalMs ?? LOGIN_POLL_INTERVAL_MS);
      (loginPollTimer as { unref?: () => void }).unref?.();

      win.show();
      win.focus();
      const res = await safeLoad(win, TWITCH_LOGIN_URL);
      // If login succeeded and closed the login window while loadURL was resolving/redirecting, treat as success.
      if (!res.ok && !loginPending) {
        return {};
      }
      return res.ok ? {} : { loadError: res.error };
    },

    async importAuthTokenCookie(raw: string): Promise<{ ok: boolean; error?: string }> {
      const token = parseTwitchAuthTokenInput(raw);
      if (!token) {
        return { ok: false, error: 'No Twitch auth-token cookie found in the pasted text.' };
      }
      prepareSession();
      const ses = getSessionImpl();
      if (!ses.cookies?.set) return { ok: false, error: 'Twitch session is not available.' };
      try {
        await ses.cookies.set({
          url: TWITCH_ORIGIN,
          name: TWITCH_AUTH_COOKIE_NAME,
          value: token,
          domain: '.twitch.tv',
          path: '/',
          secure: true,
          httpOnly: false,
          sameSite: 'no_restriction',
          expirationDate: Math.floor(Date.now() / 1000) + 365 * 24 * 3600,
        });
        await ses.cookies.flushStore?.().catch(() => {});
      } catch (err) {
        return { ok: false, error: `Failed to save Twitch cookie: ${formatError(err)}` };
      }
      const has = await readAuthCookie();
      publishAuthCookie(has);
      if (!has) return { ok: false, error: 'Twitch cookie was not accepted by the session.' };
      if (workerWindow && !workerWindow.isDestroyed()) {
        await safeLoad(workerWindow, currentUrl ?? TWITCH_HOME_URL);
        applyEnforcement();
      }
      options.onLoginDetected?.();
      return { ok: true };
    },

    async clearSession(): Promise<void> {
      prepareSession();
      suppressCookieEvents = true;
      try {
        const ses = getSessionImpl();
        await ses.clearStorageData?.().catch(() => {});
        await ses.cookies?.flushStore?.().catch(() => {});
      } finally {
        suppressCookieEvents = false;
      }
      publishAuthCookie(false);
      if (workerWindow && !workerWindow.isDestroyed()) {
        currentUrl = TWITCH_HOME_URL;
        await safeLoad(workerWindow, TWITCH_HOME_URL);
        applyEnforcement();
      }
    },

    navigateToChannel(slug: string): Promise<TwitchNavigationResult> {
      const clean = normalizeTwitchChannelSlug(slug);
      if (!clean) return Promise.resolve({ ok: false, error: `Invalid Twitch channel: ${slug}` });
      return navigate(`${TWITCH_ORIGIN}/${clean}`);
    },

    navigateToDropsInventory(): Promise<TwitchNavigationResult> {
      return navigate(TWITCH_DROPS_INVENTORY_URL);
    },

    navigateToDropsCampaigns(): Promise<TwitchNavigationResult> {
      return navigate(TWITCH_DROPS_CAMPAIGNS_URL);
    },

    navigateToUrl(url: string): Promise<TwitchNavigationResult> {
      return navigate(url);
    },

    async toggleWindow(visible?: boolean): Promise<{ visible: boolean; loadError?: string }> {
      const next = typeof visible === 'boolean' ? visible : !isVisible;
      if (next === isVisible && workerWindow && !workerWindow.isDestroyed()) {
        if (next) {
          workerWindow.show();
          workerWindow.focus();
        }
        return { visible: isVisible };
      }
      isVisible = next;

      if (next) {
        // Non-hidden modes (offscreen/micro) need a real framed window to preview.
        if (config.workerMode !== 'hidden' && workerWindow && !workerWindow.isDestroyed() && !isPreviewWindow) {
          const res = await recreateForCurrentMode();
          return res.ok ? { visible: true } : { visible: true, loadError: res.error };
        }
        const win = ensureWorkerWindow();
        win.show();
        win.focus();
        applyEnforcement();
        const loaded = win.webContents.getURL();
        if (!loaded || loaded === 'about:blank') {
          const res = await safeLoad(win, currentUrl ?? TWITCH_HOME_URL);
          applyEnforcement();
          return res.ok ? { visible: true } : { visible: true, loadError: res.error };
        }
        return { visible: true };
      }

      if (isPreviewWindow) {
        await recreateForCurrentMode();
        return { visible: false };
      }
      if (workerWindow && !workerWindow.isDestroyed() && config.workerMode !== 'micro_window') {
        workerWindow.hide();
      }
      applyEnforcement();
      return { visible: false };
    },

    async syncDesktopConfig(nextConfig: DesktopConfig): Promise<void> {
      const modeChanged = nextConfig.workerMode !== config.workerMode;
      config = nextConfig;
      if (modeChanged && workerWindow && !workerWindow.isDestroyed()) {
        await recreateForCurrentMode();
        return;
      }
      applyEnforcement();
    },

    syncWorkerPrefs(next): void {
      tabMute = next.tabMute;
      prefs = {
        ...prefs,
        autoClaimChannelPoints: next.autoClaimChannelPoints,
        autoClaimDrops: next.autoClaimDrops,
        ecoMode160p: next.ecoMode160p,
      };
      applyEnforcement();
    },

    sendCommand(command: TwitchWorkerCommand): void {
      const win = workerWindow;
      if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
      win.webContents.send(TWITCH_WORKER_IPC_CHANNELS.COMMAND, command);
    },

    getWorkerMemoryMb(): number | null {
      const win = workerWindow;
      if (!win || win.isDestroyed()) return null;
      const pid = win.webContents.getOSProcessId();
      if (!Number.isFinite(pid) || pid <= 0) return null;
      const match = app.getAppMetrics().find((entry) => entry.pid === pid);
      return match ? Math.round((match.memory.workingSetSize / 1024) * 10) / 10 : null;
    },

    stop(): void {
      currentUrl = null;
      isVisible = false;
      const win = workerWindow;
      workerWindow = null;
      isPreviewWindow = false;
      if (win && !win.isDestroyed()) win.destroy();
    },

    destroy(): void {
      stopLoginPolling();
      cancelPendingCookieRemoval();
      loginPending = false;
      loginInitialAuthToken = null;
      void getSessionImpl().cookies?.flushStore?.().catch(() => {});
      for (const win of [workerWindow, loginWindow]) {
        if (win && !win.isDestroyed()) win.destroy();
      }
      workerWindow = null;
      loginWindow = null;
      isPreviewWindow = false;
    },
  };
}
