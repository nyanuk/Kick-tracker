import {
  app,
  BrowserWindow,
  session,
  type BrowserWindowConstructorOptions,
} from 'electron';
import {
  parseKickApiPayload,
  type AppState,
  type ChannelLiveInfo,
} from '@kick-tracker/core';
import type { DesktopConfig } from '../shared/desktopConfig.js';
import { WORKER_IPC_CHANNELS } from '../shared/workerIpc.js';
import type { DesktopKeeperActions, DesktopWorkerCommand } from './desktopKeeper.js';
import { installResourceFilter, type ResourceFilterSession } from './resourceFilter.js';

export const KICK_WORKER_PARTITION = 'persist:kick';
const DEFAULT_KICK_URL = 'https://kick.com/';
const CHANNEL_FETCH_TIMEOUT_MS = 8_000;
const RELOAD_FINISH_TIMEOUT_MS = 10_000;

export interface WorkerWebContentsLike {
  setAudioMuted(muted: boolean): void;
  send?(channel: string, ...args: unknown[]): void;
  setFrameRate?(fps: number): void;
  on?(event: string, listener: (...args: any[]) => void): void;
  isDestroyed?(): boolean;
}

export interface WorkerWindowLike {
  webContents: WorkerWebContentsLike;
  isDestroyed?(): boolean;
}

export interface WorkerManagedWebContents {
  id: number;
  setAudioMuted(muted: boolean): void;
  send(channel: string, ...args: unknown[]): void;
  setFrameRate(fps: number): void;
  reload(): void;
  getURL(): string;
  getOSProcessId(): number;
  isDestroyed(): boolean;
  setWindowOpenHandler(
    handler: (details: { url: string }) => {
      action: 'deny' | 'allow';
      overrideBrowserWindowOptions?: BrowserWindowConstructorOptions;
    },
  ): void;
  on(event: string, listener: (...args: any[]) => void): unknown;
  once?(event: string, listener: (...args: any[]) => void): unknown;
  removeListener?(event: string, listener: (...args: any[]) => void): unknown;
}

export interface WorkerManagedWindow {
  webContents: WorkerManagedWebContents;
  isDestroyed(): boolean;
  show(): void;
  focus(): void;
  hide(): void;
  destroy(): void;
  loadURL(url: string): Promise<void>;
  on(event: string, listener: (...args: any[]) => void): unknown;
}

const ALLOWED_EXACT_OR_SUBDOMAINS: readonly string[] = [
  'kick.com',
  'challenges.cloudflare.com',
  'hcaptcha.com',
  'recaptcha.net',
  'arkoselabs.com',
  'google.com',
  'gstatic.com',
  'appleid.apple.com',
];

function hostMatches(hostname: string, domain: string): boolean {
  return hostname === domain || hostname.endsWith(`.${domain}`);
}

/**
 * Strip Electron and application tokens from the User-Agent so that Google
 * OAuth does not block the login with `403 disallowed_useragent`.
 */
export function sanitizeBrowserUserAgent(rawUserAgent: string): string {
  if (typeof rawUserAgent !== 'string') {
    return '';
  }
  return rawUserAgent
    .replace(/Electron\/\S+\s?/g, '')
    .replace(/KickTracker\/\S+\s?/g, '')
    .trim();
}

/**
 * Determine whether a popup URL (requested via window.open) is an approved OAuth
 * or Kick authentication endpoint.
 */
export function isAllowedOAuthPopupUrl(rawUrl: string): boolean {
  if (!isAllowedKickNavigationUrl(rawUrl)) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  const hostname = parsed.hostname.toLowerCase();
  return (
    hostMatches(hostname, 'kick.com') ||
    hostMatches(hostname, 'google.com') ||
    hostMatches(hostname, 'appleid.apple.com')
  );
}

export interface ParsedKickCookie {
  name: string;
  value: string;
}

/**
 * Parses user-provided cookie input from Opera GX / Chrome.
 * Accepts either:
 * - A raw token (e.g., 'eyJ...'), treated as kick_session.
 * - Single 'name=value' cookie.
 * - Semicolon-delimited Cookie header string (e.g. 'kick_session=abc; cf_clearance=xyz').
 */
export function parseKickCookieInput(rawInput: string): ParsedKickCookie[] {
  const trimmed = rawInput.trim();
  const cleanedOfPunctuation = trimmed.replace(/[\s;]/g, '');
  if (!cleanedOfPunctuation) {
    return [];
  }

  // Check if it's formatted as one or more 'name=value' cookie assignments
  const hasCookieAssignment =
    trimmed.includes(';') || /^[a-zA-Z0-9_.-]+\s*=\s*.+$/.test(trimmed);

  if (hasCookieAssignment) {
    const pairs: ParsedKickCookie[] = [];
    const segments = trimmed.split(';');
    for (const segment of segments) {
      const clean = segment.trim();
      if (!clean) continue;
      const eqIndex = clean.indexOf('=');
      if (eqIndex <= 0) continue;
      const name = clean.slice(0, eqIndex).trim();
      const value = clean.slice(eqIndex + 1).trim();
      if (name && value) {
        pairs.push({ name, value });
      }
    }
    if (pairs.length > 0) {
      return pairs;
    }
  }

  // Otherwise, user pasted a raw session token (e.g. base64 'eyJ...' or hash)
  return [{ name: 'kick_session', value: trimmed }];
}

/**
 * Determine whether a navigation URL inside the Kick worker window is allowed.
 * Permits only `about:blank`, `https://*.kick.com`, and known auth/CAPTCHA challenge domains.
 */
export function isAllowedKickNavigationUrl(rawUrl: string): boolean {
  if (rawUrl === 'about:blank') {
    return true;
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol.toLowerCase() !== 'https:') {
    return false;
  }
  const hostname = parsed.hostname.toLowerCase();
  const pathname = parsed.pathname.toLowerCase();

  if (ALLOWED_EXACT_OR_SUBDOMAINS.some((domain) => hostMatches(hostname, domain))) {
    return true;
  }
  if (
    (hostMatches(hostname, 'google.com') || hostMatches(hostname, 'gstatic.com')) &&
    pathname.startsWith('/recaptcha')
  ) {
    return true;
  }
  return false;
}

/**
 * Build Electron `BrowserWindowConstructorOptions` for the configured Kick Worker mode.
 * When `isPreview` is true, returns an interactive framed 640x360 non-offscreen window
 * so login/CAPTCHA and stream preview render properly regardless of background mode.
 */
export function buildKickWorkerWindowOptions(
  config: DesktopConfig,
  preloadPath: string,
  isPreview = false,
): BrowserWindowConstructorOptions {
  const baseWebPreferences: Electron.WebPreferences = {
    backgroundThrottling: false,
    partition: KICK_WORKER_PARTITION,
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: false,
    preload: preloadPath,
  };

  if (isPreview) {
    return {
      show: true,
      skipTaskbar: false,
      frame: true,
      width: 640,
      height: 360,
      webPreferences: {
        ...baseWebPreferences,
        offscreen: false,
      },
    };
  }

  switch (config.workerMode) {
    case 'offscreen_1fps':
      return {
        show: false,
        skipTaskbar: true,
        width: 640,
        height: 360,
        webPreferences: {
          ...baseWebPreferences,
          offscreen: true,
        },
      };

    case 'micro_window':
      return {
        show: true,
        skipTaskbar: true,
        frame: false,
        width: 180,
        height: 110,
        alwaysOnTop: false,
        webPreferences: baseWebPreferences,
      };

    case 'hidden':
    default:
      return {
        show: false,
        skipTaskbar: true,
        width: 640,
        height: 360,
        webPreferences: baseWebPreferences,
      };
  }
}

/**
 * Enforce background zero-audio muting and chat suppression CSS state on the Kick worker.
 * When `isVisible === false`, audio is ALWAYS muted regardless of `allowPreviewUnmute`.
 */
export function enforceWorkerAudioAndFilterState(
  win: WorkerWindowLike,
  isVisible: boolean,
  allowPreviewUnmute: boolean,
  resourceSaverEnabled = true,
): void {
  if (win.isDestroyed?.() || win.webContents.isDestroyed?.()) {
    return;
  }
  const shouldMute = isVisible ? !allowPreviewUnmute : true;
  win.webContents.setAudioMuted(shouldMute);
  const shouldSuppressChat = !isVisible && resourceSaverEnabled;
  win.webContents.send?.(WORKER_IPC_CHANNELS.SET_CHAT_CSS_ENABLED, shouldSuppressChat);
}

function normalizeSlug(slug: string | null | undefined): string | null {
  if (typeof slug !== 'string') return null;
  const trimmed = slug.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : null;
}

async function fetchSingleChannelLiveInfo(
  slug: string,
  fetchFn: typeof fetch,
  nowIso: string,
  cached?: ChannelLiveInfo,
): Promise<ChannelLiveInfo> {
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer =
    controller !== null ? setTimeout(() => controller.abort(), CHANNEL_FETCH_TIMEOUT_MS) : null;

  try {
    const response = await fetchFn(
      `https://kick.com/api/v2/channels/${encodeURIComponent(slug)}`,
      {
        method: 'GET',
        credentials: 'omit',
        headers: { Accept: 'application/json' },
        ...(controller ? { signal: controller.signal } : {}),
      },
    );

    if (!response.ok) {
      return {
        slug,
        isLive: false,
        hasError: true,
        ...(cached?.isFollowed !== undefined ? { isFollowed: cached.isFollowed } : {}),
      };
    }

    const contentType = response.headers?.get?.('content-type') ?? '';
    if (contentType && !contentType.toLowerCase().includes('json')) {
      return {
        slug,
        isLive: false,
        hasError: true,
        ...(cached?.isFollowed !== undefined ? { isFollowed: cached.isFollowed } : {}),
      };
    }

    const payload = (await response.json()) as unknown;
    const parsed = parseKickApiPayload(`/api/v2/channels/${slug}`, payload, nowIso);
    const channelInfo = parsed.channels?.find((ch) => ch.slug === slug) ?? parsed.channels?.[0];
    if (!channelInfo) {
      return {
        slug,
        isLive: false,
        ...(cached?.isFollowed !== undefined ? { isFollowed: cached.isFollowed } : {}),
      };
    }

    return {
      ...channelInfo,
      slug,
      ...(channelInfo.isFollowed === undefined && cached?.isFollowed !== undefined
        ? { isFollowed: cached.isFollowed }
        : {}),
    };
  } catch {
    return {
      slug,
      isLive: false,
      hasError: true,
      ...(cached?.isFollowed !== undefined ? { isFollowed: cached.isFollowed } : {}),
    };
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }
}

/**
 * Poll Kick public channel endpoints in batches of 3 for configured priority,
 * fallback, and active channels while preserving cached followed metadata.
 */
export async function fetchChannelLiveMap(
  state: AppState,
  cachedLiveChannels: Record<string, ChannelLiveInfo> = {},
  fetchImpl: typeof fetch | undefined = globalThis.fetch,
  nowMs = Date.now(),
): Promise<Record<string, ChannelLiveInfo>> {
  const liveMap: Record<string, ChannelLiveInfo> = {};
  for (const [key, info] of Object.entries(cachedLiveChannels)) {
    const slug = normalizeSlug(info?.slug || key);
    if (slug && info) {
      liveMap[slug] = { ...info, slug };
    }
  }

  const slugsToFetch = new Set<string>();
  for (const raw of state.keeperConfig.priorityChannels) {
    const slug = normalizeSlug(raw);
    if (slug) slugsToFetch.add(slug);
  }
  for (const raw of state.keeperConfig.fallbackChannels) {
    const slug = normalizeSlug(raw);
    if (slug) slugsToFetch.add(slug);
  }
  const activeSlug = normalizeSlug(state.keeperRuntime.activeChannelSlug);
  if (activeSlug) slugsToFetch.add(activeSlug);

  if (typeof fetchImpl !== 'function' || slugsToFetch.size === 0) {
    return liveMap;
  }

  const nowIso = new Date(nowMs).toISOString();
  const slugList = Array.from(slugsToFetch);
  const batchSize = 3;

  for (let i = 0; i < slugList.length; i += batchSize) {
    const batch = slugList.slice(i, i + batchSize);
    const results = await Promise.all(
      batch.map((slug) => fetchSingleChannelLiveInfo(slug, fetchImpl, nowIso, liveMap[slug])),
    );
    for (const info of results) {
      liveMap[info.slug] = info;
    }
  }

  return liveMap;
}

function isBlankOrEmptyUrl(url: string | null | undefined): boolean {
  if (typeof url !== 'string') return true;
  const trimmed = url.trim();
  return trimmed.length === 0 || trimmed === 'about:blank';
}

export interface KickWorkerManagerOptions {
  preloadPath: string;
  initialConfig: DesktopConfig;
  notify: (key: string, title: string, message: string) => Promise<void>;
  onUserClosedPreview?: () => void;
  isAppQuitting: () => boolean;
  createWindow?: (options: BrowserWindowConstructorOptions) => WorkerManagedWindow;
  getSession?: () => ResourceFilterSession;
}

export interface KickWorkerManager {
  actions: DesktopKeeperActions;
  getWebContentsId(): number | null;
  syncDesktopConfig(nextConfig: DesktopConfig): Promise<void>;
  syncPreviewUnmuted(unmuted: boolean): void;
  destroy(): void;
}

function reloadAndWaitForFinish(win: WorkerManagedWindow): Promise<void> {
  if (win.isDestroyed() || win.webContents.isDestroyed()) {
    return Promise.resolve();
  }

  return new Promise<void>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = (): void => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      win.webContents.removeListener?.('did-finish-load', onDone);
      win.webContents.removeListener?.('did-fail-load', onDone);
      win.webContents.removeListener?.('destroyed', onDone);
    };

    const onDone = (): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };

    if (typeof win.webContents.once === 'function') {
      win.webContents.once('did-finish-load', onDone);
      win.webContents.once('did-fail-load', onDone);
      win.webContents.once('destroyed', onDone);
    } else {
      win.webContents.on('did-finish-load', onDone);
      win.webContents.on('did-fail-load', onDone);
      win.webContents.on('destroyed', onDone);
    }

    timer = setTimeout(onDone, RELOAD_FINISH_TIMEOUT_MS);
    if (typeof (timer as { unref?: () => void }).unref === 'function') {
      (timer as { unref: () => void }).unref();
    }

    win.webContents.reload();
  });
}

/**
 * Create the Electron Kick Worker window controller, wiring `persist:kick`
 * resource-saver filtering, navigation locking, offscreen 1fps paint handling,
 * and continuous background zero-audio enforcement.
 */
export function createKickWorkerManager(options: KickWorkerManagerOptions): KickWorkerManager {
  let config: DesktopConfig = options.initialConfig;
  let isVisible = false;
  let allowPreviewUnmute = false;
  let ecoMode160pEnabled = false;
  let isWindowPromotedForPreview = false;
  let workerWindow: WorkerManagedWindow | null = null;
  let filterInstalled = false;
  let currentUrl: string | null = null;

  const createWindowImpl =
    options.createWindow ??
    ((opts: BrowserWindowConstructorOptions): WorkerManagedWindow => new BrowserWindow(opts));
  const getSessionImpl =
    options.getSession ?? ((): ResourceFilterSession => session.fromPartition(KICK_WORKER_PARTITION));

  function ensureFilterInstalled(): void {
    if (filterInstalled) return;
    filterInstalled = true;
    const kickSession = getSessionImpl();

    // Sanitize user agent on session so Google OAuth does not block with disallowed_useragent
    if (
      typeof kickSession.getUserAgent === 'function' &&
      typeof kickSession.setUserAgent === 'function'
    ) {
      const currentUa = kickSession.getUserAgent();
      if (currentUa) {
        kickSession.setUserAgent(sanitizeBrowserUserAgent(currentUa));
      }
    }

    installResourceFilter(kickSession, () => ({
      config,
      isKickWindowVisible: isVisible,
    }));
  }

  function applyEnforcement(): void {
    if (!workerWindow || workerWindow.isDestroyed()) return;
    enforceWorkerAudioAndFilterState(
      workerWindow,
      isVisible,
      allowPreviewUnmute,
      config.resourceSaverEnabled,
    );
  }

  function maybeSendEcoQuality(win: WorkerManagedWindow): void {
    if (win.isDestroyed() || win.webContents.isDestroyed()) return;
    if (ecoMode160pEnabled && !isBlankOrEmptyUrl(win.webContents.getURL())) {
      win.webContents.send(WORKER_IPC_CHANNELS.COMMAND, { type: 'APPLY_ECO_QUALITY' });
    }
  }

  function captureValidUrlFromWindow(win: WorkerManagedWindow): void {
    const loadedUrl = win.webContents.getURL();
    if (!isBlankOrEmptyUrl(loadedUrl) && isAllowedKickNavigationUrl(loadedUrl)) {
      currentUrl = loadedUrl;
    }
  }

  async function restoreFromPromotedPreview(): Promise<void> {
    if (!isWindowPromotedForPreview) {
      return;
    }
    const prev = workerWindow;
    if (prev && !prev.isDestroyed()) {
      captureValidUrlFromWindow(prev);
      prev.hide();
      workerWindow = null;
      isWindowPromotedForPreview = false;
      prev.destroy();
    } else {
      workerWindow = null;
      isWindowPromotedForPreview = false;
    }

    const hasValidUrl =
      currentUrl !== null &&
      !isBlankOrEmptyUrl(currentUrl) &&
      isAllowedKickNavigationUrl(currentUrl);

    if (hasValidUrl || config.workerMode === 'micro_window') {
      const targetUrl = hasValidUrl ? currentUrl! : DEFAULT_KICK_URL;
      currentUrl = targetUrl;
      const restored = ensureWorkerWindow();
      applyEnforcement();
      await restored.loadURL(targetUrl);
      applyEnforcement();
    }
  }

  function ensureWorkerWindow(): WorkerManagedWindow {
    if (workerWindow && !workerWindow.isDestroyed()) {
      return workerWindow;
    }

    ensureFilterInstalled();
    const usePreviewOptions = isVisible && config.workerMode !== 'hidden';
    isWindowPromotedForPreview = usePreviewOptions;
    const win = createWindowImpl(
      buildKickWorkerWindowOptions(config, options.preloadPath, usePreviewOptions),
    );
    workerWindow = win;

    if (config.workerMode === 'offscreen_1fps' && !usePreviewOptions) {
      win.webContents.setFrameRate(1);
      win.webContents.on('paint', () => {
        // Intentional no-op listener required to keep offscreen frame capture active at 1fps.
      });
    }

    win.webContents.on('will-navigate', (event: Electron.Event, url: string) => {
      if (!isAllowedKickNavigationUrl(url)) {
        event.preventDefault();
      }
    });

    win.webContents.setWindowOpenHandler((details: { url: string }) => {
      if (isAllowedOAuthPopupUrl(details.url)) {
        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            width: 500,
            height: 650,
            show: true,
            frame: true,
            autoHideMenuBar: true,
            webPreferences: {
              partition: KICK_WORKER_PARTITION,
              contextIsolation: true,
              nodeIntegration: false,
              sandbox: false,
            },
          },
        };
      }
      return { action: 'deny' };
    });

    win.webContents.on('did-finish-load', () => {
      applyEnforcement();
      maybeSendEcoQuality(win);
    });

    win.webContents.on('dom-ready', () => {
      applyEnforcement();
    });

    win.on('close', (event: Electron.Event) => {
      if (options.isAppQuitting()) {
        return;
      }
      // Hide instead of destroying on manual window close, immediately re-muting and enabling resource-saver.
      event.preventDefault();
      isVisible = false;
      if (isWindowPromotedForPreview) {
        win.hide();
        applyEnforcement();
        void restoreFromPromotedPreview();
        options.onUserClosedPreview?.();
        return;
      }
      if (config.workerMode !== 'micro_window') {
        win.hide();
      }
      applyEnforcement();
      options.onUserClosedPreview?.();
    });

    win.on('closed', () => {
      if (workerWindow === win) {
        workerWindow = null;
        isWindowPromotedForPreview = false;
      }
    });

    applyEnforcement();
    return win;
  }

  const actions: DesktopKeeperActions = {
    async navigateWorker(url: string): Promise<void> {
      if (!isAllowedKickNavigationUrl(url)) {
        return;
      }
      currentUrl = url;
      const win = ensureWorkerWindow();
      applyEnforcement();
      await win.loadURL(url);
      applyEnforcement();
    },

    async reloadWorker(): Promise<void> {
      if (!workerWindow || workerWindow.isDestroyed()) {
        return;
      }
      await reloadAndWaitForFinish(workerWindow);
      applyEnforcement();
    },

    async setWorkerMuted(muted: boolean): Promise<void> {
      if (!workerWindow || workerWindow.isDestroyed()) {
        return;
      }
      // Background worker must never emit audio while hidden.
      const effectiveMuted = isVisible ? muted : true;
      workerWindow.webContents.setAudioMuted(effectiveMuted);
    },

    syncKeeperConfig(keeperConfig: Pick<AppState['keeperConfig'], 'enabled' | 'ecoMode160p'>): void {
      ecoMode160pEnabled = Boolean(keeperConfig.enabled && keeperConfig.ecoMode160p);
    },

    async sendWorkerCommand(command: DesktopWorkerCommand): Promise<void> {
      if (!workerWindow || workerWindow.isDestroyed()) {
        return;
      }
      workerWindow.webContents.send(WORKER_IPC_CHANNELS.COMMAND, command);
    },

    notify: options.notify,

    async clearSessionStorage(): Promise<void> {
      const kickSession = getSessionImpl();
      if (typeof kickSession.clearStorageData === 'function') {
        await kickSession.clearStorageData();
      }
      currentUrl = DEFAULT_KICK_URL;
      if (workerWindow && !workerWindow.isDestroyed()) {
        await workerWindow.loadURL(DEFAULT_KICK_URL);
        applyEnforcement();
      }
    },

    async importKickCookie(rawCookie: string): Promise<void> {
      const parsed = parseKickCookieInput(rawCookie);
      if (parsed.length === 0) {
        return;
      }
      const kickSession = getSessionImpl();
      if (kickSession.cookies && typeof kickSession.cookies.set === 'function') {
        const oneYearFromNow = Math.floor(Date.now() / 1000) + 365 * 24 * 3600;
        for (const cookie of parsed) {
          await kickSession.cookies.set({
            url: 'https://kick.com',
            name: cookie.name,
            value: cookie.value,
            domain: '.kick.com',
            path: '/',
            secure: true,
            httpOnly:
              cookie.name.toLowerCase().includes('session') ||
              cookie.name.toLowerCase().includes('token'),
            expirationDate: oneYearFromNow,
          });
        }
      }
      currentUrl = DEFAULT_KICK_URL;
      const win = ensureWorkerWindow();
      applyEnforcement();
      await win.loadURL(DEFAULT_KICK_URL);
      applyEnforcement();
    },

    async setKickWindowVisible(visible: boolean): Promise<void> {
      isVisible = visible;

      if (visible) {
        if (
          config.workerMode !== 'hidden' &&
          workerWindow &&
          !workerWindow.isDestroyed() &&
          !isWindowPromotedForPreview
        ) {
          const prev = workerWindow;
          captureValidUrlFromWindow(prev);
          workerWindow = null;
          prev.destroy();
        }

        const win = ensureWorkerWindow();
        win.show();
        win.focus();

        const loadedUrl = win.webContents.getURL();
        if (isBlankOrEmptyUrl(currentUrl) || isBlankOrEmptyUrl(loadedUrl)) {
          const targetUrl =
            currentUrl && !isBlankOrEmptyUrl(currentUrl) && isAllowedKickNavigationUrl(currentUrl)
              ? currentUrl
              : DEFAULT_KICK_URL;
          currentUrl = targetUrl;
          applyEnforcement();
          await win.loadURL(targetUrl);
        }
        applyEnforcement();
        return;
      }

      if (isWindowPromotedForPreview) {
        await restoreFromPromotedPreview();
        applyEnforcement();
        return;
      }

      if (workerWindow && !workerWindow.isDestroyed() && config.workerMode !== 'micro_window') {
        workerWindow.hide();
      }
      applyEnforcement();
    },

    async getWorkerMemoryMb(): Promise<number | null> {
      if (!workerWindow || workerWindow.isDestroyed()) {
        return null;
      }
      const pid = workerWindow.webContents.getOSProcessId();
      if (!Number.isFinite(pid) || pid <= 0) {
        return null;
      }
      const metrics = app.getAppMetrics();
      const match = metrics.find((entry) => entry.pid === pid);
      if (!match) {
        return null;
      }
      return Math.round((match.memory.workingSetSize / 1024) * 10) / 10;
    },
  };

  return {
    actions,

    getWebContentsId(): number | null {
      if (!workerWindow || workerWindow.isDestroyed()) {
        return null;
      }
      return workerWindow.webContents.id;
    },

    async syncDesktopConfig(nextConfig: DesktopConfig): Promise<void> {
      const modeChanged = nextConfig.workerMode !== config.workerMode;
      config = nextConfig;

      if (modeChanged && workerWindow && !workerWindow.isDestroyed()) {
        const prev = workerWindow;
        captureValidUrlFromWindow(prev);
        workerWindow = null;
        isWindowPromotedForPreview = false;
        prev.destroy();

        const hasValidUrl =
          currentUrl !== null &&
          !isBlankOrEmptyUrl(currentUrl) &&
          isAllowedKickNavigationUrl(currentUrl);

        if (hasValidUrl || isVisible) {
          const targetUrl = hasValidUrl ? currentUrl! : DEFAULT_KICK_URL;
          currentUrl = targetUrl;
          const recreated = ensureWorkerWindow();
          if (isVisible) {
            recreated.show();
            recreated.focus();
          }
          applyEnforcement();
          await recreated.loadURL(targetUrl);
          applyEnforcement();
        }
        return;
      }

      applyEnforcement();
    },

    syncPreviewUnmuted(unmuted: boolean): void {
      allowPreviewUnmute = unmuted;
      applyEnforcement();
    },

    destroy(): void {
      if (workerWindow && !workerWindow.isDestroyed()) {
        workerWindow.destroy();
      }
      workerWindow = null;
      isWindowPromotedForPreview = false;
    },
  };
}
