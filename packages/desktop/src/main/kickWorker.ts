import {
  app,
  BrowserWindow,
  session,
  type BrowserWindowConstructorOptions,
} from 'electron';
import {
  extractClaimedDropRewards,
  mergeCollectiblesCatalog,
  normalizeCategorySlug,
  parseChallengeClaimResponse,
  parseCollectiblesInventoryPayload,
  parseDropCampaignsAndProgress,
  parseGamificationChallengesPayload,
  parseGamificationLevelPayload,
  parseGamificationStreakPayload,
  parseKickApiPayload,
  parseKickUserPayload,
  parseUserRewardsInventoryPayload,
  type AccountSyncSummary,
  type AppState,
  type ChannelLiveInfo,
  type CollectibleCatalogItem,
  type DropCampaignProgress,
  type KickChallengeStatus,
  type ProfileProgress,
  type RewardUnpackRecord,
  type StreakState,
} from '@kick-tracker/core';
import type { DesktopConfig } from '../shared/desktopConfig.js';
import type { SavedCookieSummary } from '../shared/ipc.js';
import { WORKER_IPC_CHANNELS } from '../shared/workerIpc.js';
import type { KickCookieVault, PersistedKickCookie } from './cookieVault.js';
import type { DesktopKeeperActions, DesktopWorkerCommand } from './desktopKeeper.js';
import {
  fetchChatChannel,
  fetchChatHistory,
  sendKickChatMessage,
  type ChatChannelInfo,
  type ChatHistoryLine,
  type ChatSendOutcome,
} from './kickChat.js';
import type { ChatReplyTarget } from '../shared/chat.js';
import { moderateKickChat } from './kickModeration.js';
import type { ChatModRequest, ChatModResult } from '../shared/chatMod.js';
import { installResourceFilter, type ResourceFilterSession } from './resourceFilter.js';

export const KICK_WORKER_PARTITION = 'persist:kick';
const DEFAULT_KICK_URL = 'https://kick.com/';
const CHANNEL_FETCH_TIMEOUT_MS = 8_000;
const RELOAD_FINISH_TIMEOUT_MS = 10_000;
const DEFAULT_LOAD_RETRY_DELAY_MS = 350;
const COOKIE_CHANGE_DEBOUNCE_MS = 1_500;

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
    .replace(/@kick-tracker\/desktop\/\S+\s?/gi, '')
    .replace(/Kick\s*Tracker\/\S+\s?/gi, '')
    .replace(/\bKicker\/\S+\s?/gi, '')
    .replace(/\s{2,}/g, ' ')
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

function stripMatchingQuotes(value: string): string {
  if (
    value.length >= 2 &&
    ((value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'")))
  ) {
    return value.slice(1, -1);
  }
  return value;
}

function isValidCookieName(name: string): boolean {
  return name.length > 0 && !/[\s:;]/.test(name);
}

/**
 * Parses user-provided cookie input copied from the user's browser.
 * Accepts:
 * - A raw token (e.g., 'eyJ...'), treated as kick_session.
 * - Single 'name=value' cookie (with optional leading 'Cookie:' prefix).
 * - Semicolon-delimited Cookie header string (e.g. 'kick_session=abc; cf_clearance=xyz').
 * - Tab-separated DevTools Application -> Cookies table rows.
 */
export function parseKickCookieInput(rawInput: string): ParsedKickCookie[] {
  const withoutHeader = rawInput
    .replace(/\r\n?/g, '\n')
    .trim()
    .replace(/^cookie\s*:\s*/i, '')
    .trim();
  const cleanedOfPunctuation = withoutHeader.replace(/[\s;]/g, '');
  if (!cleanedOfPunctuation) {
    return [];
  }

  // Handle tab-separated DevTools cookie table pastes (Name \t Value \t Domain ...)
  if (withoutHeader.includes('\t')) {
    const tsvPairs: ParsedKickCookie[] = [];
    for (const line of withoutHeader.split('\n')) {
      const trimmedLine = line.trim();
      if (!trimmedLine) continue;
      const cols = trimmedLine.split('\t');
      if (cols.length < 2) continue;
      const name = cols[0].trim();
      const value = stripMatchingQuotes(cols[1].trim());
      if (name.toLowerCase() === 'name' && value.toLowerCase() === 'value') {
        continue;
      }
      if (isValidCookieName(name) && value) {
        tsvPairs.push({ name, value });
      }
    }
    if (tsvPairs.length > 0) {
      return tsvPairs;
    }
  }

  // Check if it's formatted as one or more 'name=value' cookie assignments
  const hasCookieAssignment =
    withoutHeader.includes(';') || /^[a-zA-Z0-9_.-]+\s*=\s*.+$/.test(withoutHeader);

  if (hasCookieAssignment) {
    const pairs: ParsedKickCookie[] = [];
    const segments = withoutHeader.split(';');
    for (const segment of segments) {
      const clean = segment.trim();
      if (!clean) continue;
      const eqIndex = clean.indexOf('=');
      if (eqIndex <= 0) continue;
      const name = clean.slice(0, eqIndex).trim();
      const value = stripMatchingQuotes(clean.slice(eqIndex + 1).trim());
      if (isValidCookieName(name) && value) {
        pairs.push({ name, value });
      }
    }
    if (pairs.length > 0) {
      return pairs;
    }
  }

  // Otherwise, user pasted a raw token value (Laravel kick_session starts with eyJpdiI6; Sanctum session_token is the default)
  const rawToken = stripMatchingQuotes(withoutHeader);
  const cookieName = rawToken.startsWith('eyJpdiI6') ? 'kick_session' : 'session_token';
  return [{ name: cookieName, value: rawToken }];
}

const SESSION_COOKIE_NAME_RE =
  /^(?:session_token|remember_web(?:_[a-z0-9]+)?|__Host-session_token)$/i;

/**
 * Determine the correct HttpOnly flag for Kick cookies.
 * Kick's frontend JS reads `session_token` and `XSRF-TOKEN` via `document.cookie`,
 * so forcing HttpOnly on those breaks login even when the cookie is present.
 */
export function resolveCookieHttpOnly(name: string, explicitHttpOnly?: boolean): boolean {
  const lower = name.trim().toLowerCase();
  if (lower === 'session_token' || lower === 'xsrf-token') {
    return false;
  }
  if (typeof explicitHttpOnly === 'boolean') {
    return explicitHttpOnly;
  }
  return (
    lower === 'kick_session' ||
    lower.startsWith('remember_web') ||
    lower.startsWith('__host-')
  );
}

/**
 * Determine whether a cookie name represents an authenticated Kick session token.
 */
export function isSessionCookieName(name: string): boolean {
  return SESSION_COOKIE_NAME_RE.test(name.trim());
}

/**
 * Build a sanitized SavedCookieSummary containing only cookie names/counts (never values).
 */
export function summarizeCookies(
  cookies: ReadonlyArray<{ name: string; value?: string }>,
): SavedCookieSummary {
  const uniqueNames: string[] = [];
  const seen = new Set<string>();
  for (const cookie of cookies) {
    const name = typeof cookie?.name === 'string' ? cookie.name.trim() : '';
    const hasValue = cookie?.value === undefined || String(cookie.value).trim().length > 0;
    if (!name || !hasValue || seen.has(name)) {
      continue;
    }
    seen.add(name);
    uniqueNames.push(name);
  }

  uniqueNames.sort((a, b) => {
    const aSession = isSessionCookieName(a) ? 0 : 1;
    const bSession = isSessionCookieName(b) ? 0 : 1;
    if (aSession !== bSession) return aSession - bSession;
    return 0;
  });

  return {
    hasSavedSessionCookie: uniqueNames.some((name) => isSessionCookieName(name)),
    savedCookieCount: uniqueNames.length,
    savedCookieNames: uniqueNames,
  };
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
  partition: string = KICK_WORKER_PARTITION,
): BrowserWindowConstructorOptions {
  const baseWebPreferences: Electron.WebPreferences = {
    backgroundThrottling: false,
    partition,
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: false,
    spellcheck: false,
    preload: preloadPath,
  };

  if (isPreview) {
    return {
      show: true,
      skipTaskbar: false,
      frame: true,
      width: 640,
      height: 360,
      backgroundColor: '#0B0E0F',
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
        backgroundColor: '#0B0E0F',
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
        backgroundColor: '#0B0E0F',
        webPreferences: baseWebPreferences,
      };

    case 'hidden':
    default:
      return {
        show: false,
        skipTaskbar: true,
        width: 640,
        height: 360,
        backgroundColor: '#0B0E0F',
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

const CATEGORY_PAGE_LIMIT = 24;
const DROPS_CAMPAIGNS_URL = 'https://web.kick.com/api/v1/drops/campaigns';
const DROPS_PROGRESS_URL = 'https://web.kick.com/api/v1/drops/progress';
const KICK_USER_URL = 'https://kick.com/api/v1/user';
const KICK_FOLLOWED_CHANNELS_URL = 'https://kick.com/api/v2/channels/followed';
const GAMIFICATION_LEVEL_URL = 'https://web.kick.com/api/v1/gamification/user/level';
const GAMIFICATION_STREAK_URL = 'https://web.kick.com/api/v1/gamification/streak?window_size=7';
const GAMIFICATION_CHALLENGES_URL = 'https://web.kick.com/api/v1/gamification/challenges';
const GAMIFICATION_COLLECTIBLES_URL = 'https://web.kick.com/api/v1/gamification/collectibles';
const KICK_COLLECTIBLES_FALLBACK_URL = 'https://kick.com/api/v1/gamification/collectibles';
const KICK_COLLECTIBLES_PAGE_URL = 'https://kick.com/collectibles';
const USER_REWARDS_V2_URL = 'https://web.kick.com/api/v2/rewards';
const USER_REWARDS_V1_URL = 'https://web.kick.com/api/v1/rewards';
const BOXED_REWARDS_URL = 'https://web.kick.com/api/v1/rewards/boxed';
const MARK_REWARDS_UNBOXED_URL = 'https://web.kick.com/api/v1/rewards/mark-unboxed';
const DROPS_CLAIM_URL = 'https://web.kick.com/api/v1/drops/claim';

export interface AccountSyncPayload {
  authenticated: boolean;
  username: string | null;
  profileProgress?: ProfileProgress;
  streakPatch?: Partial<StreakState>;
  challenges: KickChallengeStatus[];
  boxedRewardIds: string[];
  collectiblesCatalog?: CollectibleCatalogItem[];
  inventoryRewards: RewardUnpackRecord[];
  dropsCampaigns: DropCampaignProgress[];
  followedChannels: ChannelLiveInfo[];
  summary: Omit<AccountSyncSummary, 'newlyImportedRewardsCount'>;
}

export interface ChallengeClaimOutcome {
  ok: boolean;
  status: number;
  reward?: RewardUnpackRecord;
  authBlocked?: boolean;
  error?: string;
}

export interface DropClaimOutcome {
  ok: boolean;
  status: number;
  authBlocked?: boolean;
  error?: string;
}

function decodeCookieToken(raw: string | undefined | null): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return decodeURIComponent(trimmed);
  } catch {
    return trimmed;
  }
}

async function fetchJsonWithTimeout(
  fetchFn: typeof fetch,
  url: string,
  init: RequestInit,
): Promise<{ ok: boolean; status: number; data: unknown }> {
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer =
    controller !== null ? setTimeout(() => controller.abort(), CHANNEL_FETCH_TIMEOUT_MS) : null;
  try {
    const res = await fetchFn(url, {
      ...init,
      ...(controller ? { signal: controller.signal } : {}),
    });
    const status = typeof res.status === 'number' ? res.status : res.ok ? 200 : 500;
    if (!res.ok) {
      return { ok: false, status, data: null };
    }
    const contentType = res.headers?.get?.('content-type') ?? '';
    if (contentType && !contentType.toLowerCase().includes('json')) {
      return { ok: false, status, data: null };
    }
    const data = (await res.json().catch(() => null)) as unknown;
    return { ok: true, status, data };
  } catch {
    return { ok: false, status: 0, data: null };
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }
}

function isAllowedKickApiUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase();
    if (host !== 'kick.com' && host !== 'web.kick.com') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function asPlainObj(val: unknown): Record<string, unknown> | null {
  return typeof val === 'object' && val !== null && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null;
}

function extractNextPageUrl(data: unknown, currentUrl: string): string | null {
  const root = asPlainObj(data);
  if (!root) return null;
  const dataObj = asPlainObj(root.data);
  const rootLinks = asPlainObj(root.links);
  const dataLinks = dataObj ? asPlainObj(dataObj.links) : null;
  const rootMeta = asPlainObj(root.meta) ?? asPlainObj(root.pagination);
  const dataMeta = dataObj ? asPlainObj(dataObj.meta) ?? asPlainObj(dataObj.pagination) : null;

  const rawNextUrl =
    (typeof root.next_page_url === 'string' && root.next_page_url) ||
    (rootLinks && typeof rootLinks.next === 'string' && rootLinks.next) ||
    (dataObj && typeof dataObj.next_page_url === 'string' && dataObj.next_page_url) ||
    (dataLinks && typeof dataLinks.next === 'string' && dataLinks.next) ||
    null;

  if (rawNextUrl) {
    try {
      const resolved = new URL(rawNextUrl, currentUrl).toString();
      const safe = isAllowedKickApiUrl(resolved);
      if (safe && safe !== currentUrl) {
        return safe;
      }
    } catch {
      // ignore invalid URL
    }
  }

  const nextCursor =
    (typeof root.next_cursor === 'string' && root.next_cursor) ||
    (dataObj && typeof dataObj.next_cursor === 'string' && dataObj.next_cursor) ||
    (rootMeta && typeof rootMeta.next_cursor === 'string' && rootMeta.next_cursor) ||
    (dataMeta && typeof dataMeta.next_cursor === 'string' && dataMeta.next_cursor) ||
    null;
  if (nextCursor) {
    try {
      const next = new URL(currentUrl);
      next.searchParams.set('cursor', nextCursor);
      const nextStr = next.toString();
      if (nextStr !== currentUrl) return nextStr;
    } catch {
      // ignore
    }
  }

  const meta = dataMeta ?? rootMeta ?? dataObj ?? root;
  const currentPage =
    typeof meta.current_page === 'number'
      ? meta.current_page
      : typeof meta.currentPage === 'number'
        ? meta.currentPage
        : null;
  const lastPage =
    typeof meta.last_page === 'number'
      ? meta.last_page
      : typeof meta.lastPage === 'number'
        ? meta.lastPage
        : typeof meta.total_pages === 'number'
          ? meta.total_pages
          : null;

  if (
    currentPage !== null &&
    lastPage !== null &&
    Number.isFinite(currentPage) &&
    Number.isFinite(lastPage) &&
    currentPage < lastPage
  ) {
    try {
      const next = new URL(currentUrl);
      next.searchParams.set('page', String(Math.floor(currentPage) + 1));
      const nextStr = next.toString();
      if (nextStr !== currentUrl) return nextStr;
    } catch {
      // ignore
    }
  }

  return null;
}

async function fetchPaginatedJson(
  fetchFn: typeof fetch,
  startUrl: string,
  init: RequestInit,
  maxPages = 12,
): Promise<{ ok: boolean; status: number; pages: unknown[] }> {
  const visited = new Set<string>();
  const pages: unknown[] = [];
  let nextUrl: string | null = startUrl;
  let firstStatus = 0;
  let anyOk = false;

  while (nextUrl && pages.length < maxPages && !visited.has(nextUrl)) {
    visited.add(nextUrl);
    const res = await fetchJsonWithTimeout(fetchFn, nextUrl, init);
    if (pages.length === 0) {
      firstStatus = res.status;
    }
    if (!res.ok || res.data === null || res.data === undefined) {
      break;
    }
    anyOk = true;
    pages.push(res.data);
    nextUrl = extractNextPageUrl(res.data, nextUrl);
  }

  return { ok: anyOk, status: firstStatus, pages };
}

/**
 * Summarize ONLY structural keys/lengths of JSON for diagnostics; never emit field values or PII.
 */
function summarizeSanitizedJsonShape(data: unknown, depth = 0): string {
  if (data === null) return 'null';
  if (data === undefined) return 'undefined';
  if (Array.isArray(data)) {
    const firstObj = data.find((el) => asPlainObj(el) !== null);
    const sampleKeys = firstObj
      ? Object.keys(firstObj as Record<string, unknown>).slice(0, 20).join(',')
      : '';
    return `arr(${data.length})${sampleKeys ? `[${sampleKeys}]` : ''}`;
  }
  const obj = asPlainObj(data);
  if (!obj) return typeof data;
  const keys = Object.keys(obj);
  if (depth >= 2) {
    return `obj(${keys.slice(0, 20).join(',')})`;
  }
  const summaryParts: string[] = [];
  for (const k of keys.slice(0, 20)) {
    const v = obj[k];
    if (Array.isArray(v) || asPlainObj(v)) {
      summaryParts.push(`${k}:${summarizeSanitizedJsonShape(v, depth + 1)}`);
    } else {
      summaryParts.push(k);
    }
  }
  return `{${summaryParts.join(',')}}`;
}

/**
 * Fetch comprehensive Kick account state (profile, level/XP, streak/freezes,
 * daily & watch-case challenges, collectibles, v1/v2 rewards, boxed rewards,
 * claimed drops, and followed channels) using the Chromium `fetch` stack and Bearer token.
 */
export async function fetchKickAccountAndInventory(options: {
  fetchImpl?: typeof fetch;
  sessionToken?: string | null;
  existingDropsCampaigns?: readonly DropCampaignProgress[];
  currentCycleKey: string;
  nowMs?: number;
  logDiagnostic?: (line: string) => void;
}): Promise<AccountSyncPayload> {
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  const nowMs = options.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const token = decodeCookieToken(options.sessionToken);

  if (typeof fetchFn !== 'function' || !token) {
    return {
      authenticated: false,
      username: null,
      challenges: [],
      boxedRewardIds: [],
      collectiblesCatalog: [],
      inventoryRewards: [],
      dropsCampaigns: options.existingDropsCampaigns ? [...options.existingDropsCampaigns] : [],
      followedChannels: [],
      summary: {
        syncedAt: nowIso,
        authenticated: false,
        username: null,
        levelSynced: false,
        streakSynced: false,
        challengesCount: 0,
        claimableChallengesCount: 0,
        boxedRewardsCount: 0,
        collectiblesOwnedCount: 0,
        collectiblesTotalCount: 0,
        rewardsInventoryCount: 0,
        claimedDropsCount: 0,
        followedChannelsCount: 0,
      },
    };
  }

  const authHeaders: Record<string, string> = {
    Accept: 'application/json',
    Authorization: `Bearer ${token}`,
    Origin: 'https://kick.com',
    Referer: 'https://kick.com/',
  };
  const authGetInit: RequestInit = {
    method: 'GET',
    credentials: 'include',
    headers: authHeaders,
  };

  const [
    userRes,
    levelRes,
    streakRes,
    challengesRes,
    collectiblesPagesRes,
    rewardsV2PagesRes,
    rewardsV1PagesRes,
    boxedRes,
    followedRes,
    dropsCampaigns,
  ] = await Promise.all([
    fetchJsonWithTimeout(fetchFn, KICK_USER_URL, authGetInit),
    fetchJsonWithTimeout(fetchFn, GAMIFICATION_LEVEL_URL, authGetInit),
    fetchJsonWithTimeout(fetchFn, GAMIFICATION_STREAK_URL, authGetInit),
    fetchJsonWithTimeout(fetchFn, GAMIFICATION_CHALLENGES_URL, authGetInit),
    fetchPaginatedJson(fetchFn, GAMIFICATION_COLLECTIBLES_URL, authGetInit),
    fetchPaginatedJson(fetchFn, USER_REWARDS_V2_URL, authGetInit),
    fetchPaginatedJson(fetchFn, USER_REWARDS_V1_URL, authGetInit),
    fetchJsonWithTimeout(fetchFn, BOXED_REWARDS_URL, authGetInit),
    fetchJsonWithTimeout(fetchFn, KICK_FOLLOWED_CHANNELS_URL, authGetInit),
    options.existingDropsCampaigns
      ? Promise.resolve([...options.existingDropsCampaigns])
      : fetchDropsCampaignsAndProgress({ fetchImpl: fetchFn, sessionToken: token, nowMs }),
  ]);

  let collectiblesCatalog: CollectibleCatalogItem[] = [];
  const collectibleRewardsByKey = new Map<string, RewardUnpackRecord>();
  let collectiblesDiagnosticStatus = collectiblesPagesRes.status;
  let collectiblesDiagnosticShape =
    collectiblesPagesRes.pages.length > 0
      ? summarizeSanitizedJsonShape(collectiblesPagesRes.pages[0])
      : 'empty';

  const absorbCollectiblesPages = (pages: readonly unknown[]): void => {
    for (const pageData of pages) {
      const parsed = parseCollectiblesInventoryPayload(pageData, nowIso);
      if (parsed.catalog.length > 0) {
        collectiblesCatalog = mergeCollectiblesCatalog(collectiblesCatalog, parsed.catalog);
      }
      for (const reward of parsed.rewards) {
        if (!collectibleRewardsByKey.has(reward.dedupeKey)) {
          collectibleRewardsByKey.set(reward.dedupeKey, reward);
        }
      }
    }
  };

  if (collectiblesPagesRes.ok) {
    absorbCollectiblesPages(collectiblesPagesRes.pages);
  }

  // Fallback query parameters & kick.com origin if primary collectibles returned 400/422 or 0 items
  if (collectiblesCatalog.length === 0) {
    const fallbackCollectiblesUrls = [
      `${GAMIFICATION_COLLECTIBLES_URL}?sort=rarity`,
      `${GAMIFICATION_COLLECTIBLES_URL}?limit=300`,
      KICK_COLLECTIBLES_FALLBACK_URL,
    ];
    for (const altUrl of fallbackCollectiblesUrls) {
      const altRes = await fetchPaginatedJson(fetchFn, altUrl, authGetInit);
      if (altRes.ok && altRes.pages.length > 0) {
        absorbCollectiblesPages(altRes.pages);
        if (collectiblesCatalog.length > 0) {
          collectiblesDiagnosticStatus = altRes.status;
          collectiblesDiagnosticShape = summarizeSanitizedJsonShape(altRes.pages[0]);
          break;
        }
      }
    }
  }

  const coreAuthResults = [userRes, levelRes, streakRes, challengesRes];
  const anyOk = [
    userRes,
    levelRes,
    streakRes,
    challengesRes,
    collectiblesPagesRes,
    rewardsV2PagesRes,
    rewardsV1PagesRes,
    boxedRes,
    followedRes,
  ].some((r) => r.ok);
  const allCoreUnauthorized = coreAuthResults.every((r) => r.status === 401 || r.status === 403);
  const authenticated = anyOk && !allCoreUnauthorized;

  const user = userRes.ok ? parseKickUserPayload(userRes.data) : { userId: null, username: null };
  const profileProgress = levelRes.ok
    ? parseGamificationLevelPayload(levelRes.data, nowIso, user.username)
    : undefined;
  const streakFromEndpoint = streakRes.ok
    ? parseGamificationStreakPayload(streakRes.data, nowIso)
    : undefined;
  const challengesParsed = challengesRes.ok
    ? parseGamificationChallengesPayload(challengesRes.data, nowIso, options.currentCycleKey)
    : { challenges: [], claimedRewards: [] };

  const userRewardsByKey = new Map<string, RewardUnpackRecord>();
  const absorbRewardsPages = (pages: readonly unknown[]): void => {
    for (const pageData of pages) {
      const parsed = parseUserRewardsInventoryPayload(pageData, nowIso, { boxed: false });
      for (const reward of parsed.rewards) {
        if (!userRewardsByKey.has(reward.dedupeKey)) {
          userRewardsByKey.set(reward.dedupeKey, reward);
        }
      }
      if (parsed.catalog.length > 0) {
        collectiblesCatalog = mergeCollectiblesCatalog(collectiblesCatalog, parsed.catalog);
      }
    }
  };
  if (rewardsV2PagesRes.ok) {
    absorbRewardsPages(rewardsV2PagesRes.pages);
  }
  if (rewardsV1PagesRes.ok) {
    absorbRewardsPages(rewardsV1PagesRes.pages);
  }

  const boxedRewards = boxedRes.ok
    ? parseUserRewardsInventoryPayload(boxedRes.data, nowIso, { boxed: true })
    : { totalCount: 0, boxedIds: [], rewards: [], catalog: [] };
  const claimedDropRewards = extractClaimedDropRewards(dropsCampaigns, nowIso);

  const followedChannels = followedRes.ok
    ? (parseKickApiPayload('/api/v2/channels/followed', followedRes.data, nowIso).channels ?? [])
    : [];

  let streakPatch: Partial<StreakState> | undefined;
  if (streakFromEndpoint || challengesParsed.streakPatch) {
    streakPatch = {
      ...(streakFromEndpoint ?? {}),
      ...(challengesParsed.streakPatch ?? {}),
      updatedAt: nowIso,
    };
  }

  const collectiblesOwnedCount = collectiblesCatalog.filter((c) => c.unlocked).length;
  const collectiblesTotalCount = collectiblesCatalog.length;
  const userRewardsList = Array.from(userRewardsByKey.values());
  const rewardLabelByCollectibleId = new Map<string, string>();
  for (const rw of userRewardsList) {
    if (rw.collectibleId && rw.itemName && !rewardLabelByCollectibleId.has(rw.collectibleId)) {
      rewardLabelByCollectibleId.set(rw.collectibleId, rw.itemName);
    }
  }

  // Upgrade catalog labels with matching rewards display_label if any didn't merge via catalog
  if (rewardLabelByCollectibleId.size > 0 && collectiblesCatalog.length > 0) {
    collectiblesCatalog = collectiblesCatalog.map((item) => {
      const label = rewardLabelByCollectibleId.get(item.id);
      if (label && label !== item.name && /\s#[a-z0-9]{4}$/i.test(item.name)) {
        return { ...item, name: label };
      }
      return item;
    });
  }

  // Only emit collectible backlog records for owned items not already represented in userRewardsList
  const collectibleRewardsList = Array.from(collectibleRewardsByKey.values()).filter(
    (rw) => !(rw.collectibleId && rewardLabelByCollectibleId.has(rw.collectibleId)),
  );

  options.logDiagnostic?.(
    `account-sync userStatus=${userRes.status} challengesStatus=${challengesRes.status} ` +
      `collectibles=${collectiblesDiagnosticStatus}(${collectiblesOwnedCount}/${collectiblesTotalCount},${collectiblesDiagnosticShape}) ` +
      `rewardsV2=${rewardsV2PagesRes.status}(pages=${rewardsV2PagesRes.pages.length},${rewardsV2PagesRes.pages[0] ? summarizeSanitizedJsonShape(rewardsV2PagesRes.pages[0]) : 'empty'}) ` +
      `rewardsV1=${rewardsV1PagesRes.status}(pages=${rewardsV1PagesRes.pages.length},${rewardsV1PagesRes.pages[0] ? summarizeSanitizedJsonShape(rewardsV1PagesRes.pages[0]) : 'empty'}) ` +
      `boxed=${boxedRes.status}(${boxedRewards.totalCount}) parsedRewards=${userRewardsList.length}`,
  );

  const inventoryRewards: RewardUnpackRecord[] = [
    ...userRewardsList,
    ...collectibleRewardsList,
    ...boxedRewards.rewards,
    ...challengesParsed.claimedRewards,
    ...claimedDropRewards,
  ];

  const claimableChallengesCount = challengesParsed.challenges.filter(
    (c) => c.status === 'claimable',
  ).length;

  return {
    authenticated,
    username: profileProgress?.username ?? user.username,
    ...(profileProgress ? { profileProgress } : {}),
    ...(streakPatch ? { streakPatch } : {}),
    challenges: challengesParsed.challenges,
    boxedRewardIds: boxedRewards.boxedIds,
    collectiblesCatalog,
    inventoryRewards,
    dropsCampaigns,
    followedChannels,
    summary: {
      syncedAt: nowIso,
      authenticated,
      username: profileProgress?.username ?? user.username,
      levelSynced: Boolean(profileProgress),
      streakSynced: Boolean(streakPatch),
      challengesCount: challengesParsed.challenges.length,
      claimableChallengesCount,
      boxedRewardsCount: boxedRewards.boxedIds.length,
      collectiblesOwnedCount,
      collectiblesTotalCount,
      rewardsInventoryCount: userRewardsList.length,
      claimedDropsCount: claimedDropRewards.length,
      followedChannelsCount: followedChannels.length,
    },
  };
}

/**
 * Claim/open an available Kick Daily or Watch/Event Reward Case via Kick's gamification API.
 */
export async function claimKickChallengeById(options: {
  fetchImpl?: typeof fetch;
  sessionToken?: string | null;
  challenge: Pick<KickChallengeStatus, 'id' | 'name' | 'contributesToStreak'>;
  cycleKey: string;
  nowMs?: number;
}): Promise<ChallengeClaimOutcome> {
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  const token = decodeCookieToken(options.sessionToken);
  if (typeof fetchFn !== 'function' || !token) {
    return { ok: false, status: 0, error: 'Missing authenticated session token.' };
  }
  const nowIso = new Date(options.nowMs ?? Date.now()).toISOString();
  const url = `https://web.kick.com/api/v1/gamification/challenges/${encodeURIComponent(options.challenge.id)}/claim`;
  const res = await fetchJsonWithTimeout(fetchFn, url, {
    method: 'POST',
    credentials: 'include',
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${token}`,
    },
  });

  if (res.status === 401 || res.status === 403) {
    return {
      ok: false,
      status: res.status,
      authBlocked: true,
      error: `Authentication rejected claiming challenge (${res.status}).`,
    };
  }
  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      error: `Failed to claim challenge "${options.challenge.name}" (HTTP ${res.status}).`,
    };
  }

  const reward = parseChallengeClaimResponse(
    res.data,
    options.challenge,
    nowIso,
    options.cycleKey,
  );
  return {
    ok: true,
    status: res.status,
    ...(reward ? { reward } : {}),
  };
}

/**
 * Mark boxed Kick rewards as unboxed (`POST /v1/rewards/mark-unboxed`).
 */
export async function markKickRewardsUnboxed(options: {
  fetchImpl?: typeof fetch;
  sessionToken?: string | null;
  ids: readonly string[];
}): Promise<{ ok: boolean; status: number; authBlocked?: boolean }> {
  const ids = options.ids.map((id) => id.trim()).filter(Boolean);
  if (ids.length === 0) {
    return { ok: true, status: 200 };
  }
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  const token = decodeCookieToken(options.sessionToken);
  if (typeof fetchFn !== 'function' || !token) {
    return { ok: false, status: 0 };
  }
  const res = await fetchJsonWithTimeout(fetchFn, MARK_REWARDS_UNBOXED_URL, {
    method: 'POST',
    credentials: 'include',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ ids }),
  });
  return {
    ok: res.ok,
    status: res.status,
    ...(res.status === 401 || res.status === 403 ? { authBlocked: true } : {}),
  };
}

/**
 * Claim a completed Kick Drop reward (`POST /v1/drops/claim`).
 */
export async function claimKickDropReward(options: {
  fetchImpl?: typeof fetch;
  sessionToken?: string | null;
  campaignId: string;
  rewardId: string;
}): Promise<DropClaimOutcome> {
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  const token = decodeCookieToken(options.sessionToken);
  if (typeof fetchFn !== 'function' || !token) {
    return { ok: false, status: 0, error: 'Missing authenticated session token.' };
  }
  const res = await fetchJsonWithTimeout(fetchFn, DROPS_CLAIM_URL, {
    method: 'POST',
    credentials: 'include',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      reward_id: options.rewardId,
      campaign_id: options.campaignId,
    }),
  });
  if (res.status === 401 || res.status === 403) {
    return {
      ok: false,
      status: res.status,
      authBlocked: true,
      error: `Authentication rejected claiming drop (${res.status}).`,
    };
  }
  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      error: `Drop claim failed (HTTP ${res.status}).`,
    };
  }
  return { ok: true, status: res.status };
}

/**
 * Fetch active Kick Drops campaigns and optional user drop progress using the
 * provided Chromium-compatible `fetch` implementation and Bearer session token.
 */
export async function fetchDropsCampaignsAndProgress(
  options: {
    fetchImpl?: typeof fetch;
    sessionToken?: string | null;
    nowMs?: number;
  } = {},
): Promise<DropCampaignProgress[]> {
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchFn !== 'function') {
    return [];
  }

  const nowMs = options.nowMs ?? Date.now();
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer =
    controller !== null ? setTimeout(() => controller.abort(), CHANNEL_FETCH_TIMEOUT_MS) : null;

  try {
    const campRes = await fetchFn(DROPS_CAMPAIGNS_URL, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (!campRes.ok) {
      return [];
    }
    const campPayload = (await campRes.json()) as unknown;

    let progPayload: unknown = null;
    const token = decodeCookieToken(options.sessionToken);
    if (token) {
      try {
        const progRes = await fetchFn(DROPS_PROGRESS_URL, {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            Authorization: `Bearer ${token}`,
          },
          ...(controller ? { signal: controller.signal } : {}),
        });
        if (progRes.ok) {
          progPayload = (await progRes.json()) as unknown;
        }
      } catch {
        // Non-fatal: still return campaign catalog if user progress endpoint fails or expires.
      }
    }

    return parseDropCampaignsAndProgress(campPayload, progPayload, nowMs);
  } catch {
    return [];
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }
}

async function fetchCategoryDirectoryPage(
  subcategorySlug: string,
  page: number,
  fetchFn: typeof fetch,
  nowIso: string,
  fallbackCategoryLabel: string,
): Promise<{ channels: ChannelLiveInfo[]; rawCount: number }> {
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer =
    controller !== null ? setTimeout(() => controller.abort(), CHANNEL_FETCH_TIMEOUT_MS) : null;

  try {
    const url = `https://kick.com/stream/livestreams/en?page=${page}&limit=${CATEGORY_PAGE_LIMIT}&subcategory=${encodeURIComponent(subcategorySlug)}&sort=desc`;
    const response = await fetchFn(url, {
      method: 'GET',
      credentials: 'omit',
      headers: { Accept: 'application/json' },
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (!response.ok) {
      return { channels: [], rawCount: 0 };
    }
    const contentType = response.headers?.get?.('content-type') ?? '';
    if (contentType && !contentType.toLowerCase().includes('json')) {
      return { channels: [], rawCount: 0 };
    }

    const payload = (await response.json()) as unknown;
    const rawArray =
      payload && typeof payload === 'object' && !Array.isArray(payload) && Array.isArray((payload as { data?: unknown }).data)
        ? (payload as { data: unknown[] }).data
        : Array.isArray(payload)
          ? payload
          : [];
    const parsed = parseKickApiPayload('/stream/livestreams/en', payload, nowIso);
    const channels = (parsed.channels ?? []).map((ch) => ({
      ...ch,
      category: ch.category ?? fallbackCategoryLabel,
      categorySlug: ch.categorySlug ?? subcategorySlug,
    }));
    return { channels, rawCount: rawArray.length };
  } catch {
    return { channels: [], rawCount: 0 };
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }
}

/**
 * Scan live channels in a Kick category/subcategory directory (page 1, and page 2
 * when page 1 is full) so Keeper can discover 24/7 or high-viewer farming streams.
 */
export async function fetchCategoryLiveChannels(
  category: string,
  fetchImpl: typeof fetch | undefined = globalThis.fetch,
  nowMs = Date.now(),
): Promise<ChannelLiveInfo[]> {
  const label = typeof category === 'string' ? category.trim() : '';
  const slug = normalizeCategorySlug(label);
  if (!slug || typeof fetchImpl !== 'function') {
    return [];
  }

  const nowIso = new Date(nowMs).toISOString();
  const bySlug = new Map<string, ChannelLiveInfo>();

  const page1 = await fetchCategoryDirectoryPage(slug, 1, fetchImpl, nowIso, label);
  for (const ch of page1.channels) {
    bySlug.set(ch.slug, ch);
  }

  if (page1.rawCount >= CATEGORY_PAGE_LIMIT) {
    const page2 = await fetchCategoryDirectoryPage(slug, 2, fetchImpl, nowIso, label);
    for (const ch of page2.channels) {
      if (!bySlug.has(ch.slug)) {
        bySlug.set(ch.slug, ch);
      }
    }
  }

  return Array.from(bySlug.values());
}

const SOON_UPCOMING_WINDOW_MS = 120 * 60_000;
const MAX_DROP_CAMPAIGNS_TO_SCAN = 6;
const MAX_DROP_ELIGIBLE_SLUGS_TO_FETCH = 25;

function selectDropCampaignsForLiveScan(
  campaigns: readonly DropCampaignProgress[],
  excludedCampaignIds: readonly string[] = [],
  nowMs = Date.now(),
): DropCampaignProgress[] {
  const excluded = new Set(excludedCampaignIds.map((id) => id.trim()).filter(Boolean));
  const candidates = campaigns.filter((c) => {
    if (excluded.has(c.id)) return false;
    if (c.status === 'active') return c.remainingMinutes > 0;
    if (c.status === 'upcoming' && c.startsAt) {
      const startMs = Date.parse(c.startsAt);
      return Number.isFinite(startMs) && startMs - nowMs <= SOON_UPCOMING_WINDOW_MS;
    }
    return false;
  });

  return candidates
    .sort((a, b) => {
      if (a.status !== b.status) return a.status === 'active' ? -1 : 1;
      const endA = a.endsAt ? Date.parse(a.endsAt) : Infinity;
      const endB = b.endsAt ? Date.parse(b.endsAt) : Infinity;
      if (endA !== endB) return endA - endB;
      return a.remainingMinutes - b.remainingMinutes;
    })
    .slice(0, MAX_DROP_CAMPAIGNS_TO_SCAN);
}

/**
 * Fetch live channel availability for active incomplete and soon-upcoming (<120m)
 * Kick Drop campaigns so the scheduler can avoid offline campaigns and react immediately
 * when an eligible streamer goes live.
 */
export async function fetchLiveChannelsForDrops(
  campaigns: readonly DropCampaignProgress[],
  existingLiveMap: Record<string, ChannelLiveInfo> = {},
  fetchImpl: typeof fetch | undefined = globalThis.fetch,
  nowMs = Date.now(),
  excludedCampaignIds: readonly string[] = [],
): Promise<Record<string, ChannelLiveInfo>> {
  const liveMap: Record<string, ChannelLiveInfo> = {};
  for (const [key, info] of Object.entries(existingLiveMap)) {
    const slug = normalizeSlug(info?.slug || key);
    if (slug && info) {
      liveMap[slug] = { ...info, slug };
    }
  }

  if (typeof fetchImpl !== 'function' || campaigns.length === 0) {
    return liveMap;
  }

  const targetCampaigns = selectDropCampaignsForLiveScan(campaigns, excludedCampaignIds, nowMs);
  if (targetCampaigns.length === 0) {
    return liveMap;
  }

  const slugsToFetch = new Set<string>();
  for (const camp of targetCampaigns) {
    for (const raw of camp.eligibleChannelSlugs) {
      const slug = normalizeSlug(raw);
      if (slug) slugsToFetch.add(slug);
      if (slugsToFetch.size >= MAX_DROP_ELIGIBLE_SLUGS_TO_FETCH) break;
    }
    if (slugsToFetch.size >= MAX_DROP_ELIGIBLE_SLUGS_TO_FETCH) break;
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

  const scannedSlugs = new Set<string>();
  for (const camp of targetCampaigns) {
    if (scannedSlugs.size >= MAX_DROP_CAMPAIGNS_TO_SCAN) break;
    const dropCat = (camp.categorySlug || camp.categoryName).trim();
    const dropCatNorm = normalizeCategorySlug(dropCat);
    if (!dropCat || !dropCatNorm || scannedSlugs.has(dropCatNorm)) continue;
    scannedSlugs.add(dropCatNorm);
    const scanned = await fetchCategoryLiveChannels(dropCat, fetchImpl, nowMs);
    for (const info of scanned) {
      const existing = liveMap[info.slug];
      liveMap[info.slug] = {
        ...info,
        ...(info.isFollowed === undefined && existing?.isFollowed !== undefined
          ? { isFollowed: existing.isFollowed }
          : {}),
      };
    }
  }

  return liveMap;
}

/**
 * Poll Kick public channel endpoints in batches of 3 for configured priority,
 * fallback, and active channels while preserving cached followed metadata, and
 * scan the Kick category directory when `fallbackMode === 'category'`.
 */
export async function fetchChannelLiveMap(
  state: AppState,
  cachedLiveChannels: Record<string, ChannelLiveInfo> = {},
  fetchImpl: typeof fetch | undefined = globalThis.fetch,
  nowMs = Date.now(),
  activeDropOrCampaigns: DropCampaignProgress | readonly DropCampaignProgress[] | null = null,
): Promise<Record<string, ChannelLiveInfo>> {
  const liveMap: Record<string, ChannelLiveInfo> = {};
  for (const [key, info] of Object.entries(cachedLiveChannels)) {
    const slug = normalizeSlug(info?.slug || key);
    if (slug && info) {
      liveMap[slug] = { ...info, slug };
    }
  }

  if (typeof fetchImpl !== 'function') {
    return liveMap;
  }

  const dropCampaigns: DropCampaignProgress[] = Array.isArray(activeDropOrCampaigns)
    ? selectDropCampaignsForLiveScan(
        activeDropOrCampaigns,
        state.keeperConfig.dropsExcludedCampaignIds,
        nowMs,
      )
    : activeDropOrCampaigns
      ? [activeDropOrCampaigns as DropCampaignProgress]
      : [];

  const slugsToFetch = new Set<string>();
  for (const raw of state.keeperConfig.priorityChannels) {
    const slug = normalizeSlug(raw);
    if (slug) slugsToFetch.add(slug);
  }
  for (const raw of state.keeperConfig.fallbackChannels) {
    const slug = normalizeSlug(raw);
    if (slug) slugsToFetch.add(slug);
  }
  if (state.keeperConfig.autoDropsEnabled && dropCampaigns.length > 0) {
    let dropSlugCount = 0;
    for (const camp of dropCampaigns) {
      for (const raw of camp.eligibleChannelSlugs) {
        const slug = normalizeSlug(raw);
        if (slug && !slugsToFetch.has(slug)) {
          slugsToFetch.add(slug);
          dropSlugCount += 1;
          if (dropSlugCount >= MAX_DROP_ELIGIBLE_SLUGS_TO_FETCH) break;
        }
      }
      if (dropSlugCount >= MAX_DROP_ELIGIBLE_SLUGS_TO_FETCH) break;
    }
  }
  const activeSlug = normalizeSlug(state.keeperRuntime.activeChannelSlug);
  if (activeSlug) slugsToFetch.add(activeSlug);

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

  const mergeScannedCategory = async (target: string): Promise<void> => {
    const scanned = await fetchCategoryLiveChannels(target, fetchImpl, nowMs);
    for (const info of scanned) {
      const existing = liveMap[info.slug];
      liveMap[info.slug] = {
        ...info,
        ...(info.isFollowed === undefined && existing?.isFollowed !== undefined
          ? { isFollowed: existing.isFollowed }
          : {}),
      };
    }
  };

  const scannedSlugs = new Set<string>();
  const categoryTarget = state.keeperConfig.fallbackCategory?.trim() ?? '';
  if (state.keeperConfig.fallbackMode === 'category' && categoryTarget) {
    scannedSlugs.add(normalizeCategorySlug(categoryTarget));
    await mergeScannedCategory(categoryTarget);
  }

  if (state.keeperConfig.autoDropsEnabled && dropCampaigns.length > 0) {
    let scannedDropCats = 0;
    for (const camp of dropCampaigns) {
      if (scannedDropCats >= MAX_DROP_CAMPAIGNS_TO_SCAN) break;
      const dropCat = (camp.categorySlug || camp.categoryName).trim();
      const dropCatNorm = normalizeCategorySlug(dropCat);
      if (dropCat && dropCatNorm && !scannedSlugs.has(dropCatNorm)) {
        scannedSlugs.add(dropCatNorm);
        scannedDropCats += 1;
        await mergeScannedCategory(dropCat);
      }
    }
  }

  return liveMap;
}

function isBlankOrEmptyUrl(url: string | null | undefined): boolean {
  if (typeof url !== 'string') return true;
  const trimmed = url.trim();
  return trimmed.length === 0 || trimmed === 'about:blank';
}

function isCoreKickAuthCookieName(name: string): boolean {
  const lower = name.trim().toLowerCase();
  return (
    isSessionCookieName(name) ||
    lower === 'xsrf-token' ||
    lower === 'kick_session'
  );
}

function resolveCookieTargetUrl(cookie: PersistedKickCookie): {
  url: string;
  domain?: string;
  path: string;
  secure: boolean;
} {
  const lowerName = cookie.name.trim().toLowerCase();
  const isHostPrefixed = cookie.name.startsWith('__Host-');
  const isSecurePrefixed = cookie.name.startsWith('__Secure-');
  const isCoreClientCookie = lowerName === 'session_token' || lowerName === 'xsrf-token';
  const rawDomain = isCoreClientCookie ? '.kick.com' : cookie.domain || '.kick.com';
  const cleanHost = rawDomain.replace(/^\.+/, '').trim().toLowerCase() || 'kick.com';
  const path = isHostPrefixed ? '/' : cookie.path || '/';
  const secure =
    isHostPrefixed ||
    isSecurePrefixed ||
    cookie.sameSite === 'no_restriction' ||
    Boolean(cookie.secure ?? true);

  return {
    url: `https://${cleanHost}${path.startsWith('/') ? path : `/${path}`}`,
    ...(isHostPrefixed ? {} : { domain: rawDomain }),
    path,
    secure,
  };
}

export interface CookieImportOutcome {
  loadError?: string;
  authVerified?: boolean;
  username?: string | null;
  authWarning?: string;
}

export interface KickWorkerManagerOptions {
  preloadPath: string;
  initialConfig: DesktopConfig;
  notify: (key: string, title: string, message: string) => Promise<void>;
  onUserClosedPreview?: () => void;
  isAppQuitting: () => boolean;
  createWindow?: (options: BrowserWindowConstructorOptions) => WorkerManagedWindow;
  getSession?: () => ResourceFilterSession;
  /** Electron session partition for this account. Defaults to the primary `persist:kick`. */
  partition?: string;
  cookieVault?: KickCookieVault;
  onCookiesChanged?: (summary: SavedCookieSummary) => void;
  logDiagnostic?: (line: string) => void;
  retryDelayMs?: number;
}

export interface KickWorkerManager {
  actions: DesktopKeeperActions;
  /** Look someone up or moderate a chat as this account. */
  moderateChat(slug: string, request: ChatModRequest): Promise<ChatModResult>;
  getWebContentsId(): number | null;
  getSessionFetch(): typeof fetch | undefined;
  syncDesktopConfig(nextConfig: DesktopConfig): Promise<void>;
  syncPreviewUnmuted(unmuted: boolean): void;
  fetchChannelLiveMapForState(
    state: AppState,
    cachedLiveChannels?: Record<string, ChannelLiveInfo>,
    activeDropOrCampaigns?: DropCampaignProgress | readonly DropCampaignProgress[] | null,
  ): Promise<Record<string, ChannelLiveInfo>>;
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

function isAbortedNavigationError(err: unknown): boolean {
  if (!err || typeof err !== 'object') {
    const str = String(err ?? '');
    return str.includes('ERR_ABORTED') || str.includes('(-3)');
  }
  const code = (err as { code?: unknown }).code;
  const errno = (err as { errno?: unknown }).errno;
  const message = (err as { message?: unknown }).message;
  if (code === 'ERR_ABORTED' || errno === -3) {
    return true;
  }
  return (
    typeof message === 'string' &&
    (message.includes('ERR_ABORTED') || message.includes('(-3)'))
  );
}

function formatErrorMessage(err: unknown): string {
  if (err instanceof Error && err.message) {
    return err.message;
  }
  return String(err ?? 'Unknown navigation error');
}

function delayMs(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function toPersistedCookies(
  rawCookies: ReadonlyArray<{
    name: string;
    value: string;
    domain?: string;
    path?: string;
    secure?: boolean;
    httpOnly?: boolean;
    sameSite?: string;
    expirationDate?: number;
  }>,
): PersistedKickCookie[] {
  const out: PersistedKickCookie[] = [];
  for (const c of rawCookies) {
    const name = typeof c.name === 'string' ? c.name.trim() : '';
    const value = typeof c.value === 'string' ? c.value.trim() : '';
    if (!name || !value) continue;
    const sameSite =
      c.sameSite === 'unspecified' ||
      c.sameSite === 'no_restriction' ||
      c.sameSite === 'lax' ||
      c.sameSite === 'strict'
        ? c.sameSite
        : undefined;
    out.push({
      name,
      value,
      ...(c.domain ? { domain: c.domain } : {}),
      ...(c.path ? { path: c.path } : {}),
      ...(typeof c.secure === 'boolean' ? { secure: c.secure } : {}),
      ...(typeof c.httpOnly === 'boolean' ? { httpOnly: c.httpOnly } : {}),
      ...(sameSite ? { sameSite } : {}),
      ...(typeof c.expirationDate === 'number' && Number.isFinite(c.expirationDate)
        ? { expirationDate: c.expirationDate }
        : {}),
    });
  }
  return out;
}

/**
 * Create the Electron Kick Worker window controller, wiring `persist:kick`
 * resource-saver filtering, navigation locking, offscreen 1fps paint handling,
 * encrypted cookie vault mirroring, and continuous background zero-audio enforcement.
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
  let lastLoadFailed = false;
  let suppressingCookieMirror = false;
  let cookieSyncTimer: ReturnType<typeof setTimeout> | null = null;
  let lastMainFrameNetError: string | null = null;
  let lastMainFrameStatus: string | null = null;
  let lastDidFailLoad: string | null = null;
  let lastRenderGone: string | null = null;

  const retryDelay = options.retryDelayMs ?? DEFAULT_LOAD_RETRY_DELAY_MS;
  const createWindowImpl =
    options.createWindow ??
    ((opts: BrowserWindowConstructorOptions): WorkerManagedWindow => new BrowserWindow(opts));
  const workerPartition = options.partition ?? KICK_WORKER_PARTITION;
  const getSessionImpl =
    options.getSession ?? ((): ResourceFilterSession => session.fromPartition(workerPartition));

  function resolveSessionFetch(): typeof fetch | undefined {
    const ses = getSessionImpl();
    if (typeof ses.fetch === 'function') {
      const sesFetch = ses.fetch.bind(ses);
      return ((input: string | URL | Request, init?: RequestInit) =>
        sesFetch(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url, init)) as typeof fetch;
    }
    return globalThis.fetch;
  }

  async function readPartitionKickCookies(
    kickSession: ResourceFilterSession,
  ): Promise<PersistedKickCookie[]> {
    if (!kickSession.cookies || typeof kickSession.cookies.get !== 'function') {
      return [];
    }
    try {
      const raw = await kickSession.cookies.get({ domain: 'kick.com' });
      return toPersistedCookies(raw);
    } catch {
      return [];
    }
  }

  async function applyCookiesToSession(
    kickSession: ResourceFilterSession,
    cookies: ReadonlyArray<PersistedKickCookie>,
  ): Promise<void> {
    if (!kickSession.cookies || typeof kickSession.cookies.set !== 'function') {
      return;
    }
    const sorted = [...cookies].sort((a, b) => {
      const aCore = isCoreKickAuthCookieName(a.name) ? 0 : 1;
      const bCore = isCoreKickAuthCookieName(b.name) ? 0 : 1;
      return aCore - bCore;
    });
    const nowSec = Math.floor(Date.now() / 1000);
    const oneYearFromNow = nowSec + 365 * 24 * 3600;
    for (const cookie of sorted) {
      const isHttpOnly = resolveCookieHttpOnly(cookie.name, cookie.httpOnly);
      const target = resolveCookieTargetUrl(cookie);
      const expirationDate =
        typeof cookie.expirationDate === 'number' && cookie.expirationDate > nowSec + 60
          ? cookie.expirationDate
          : oneYearFromNow;

      const lower = cookie.name.trim().toLowerCase();
      if ((lower === 'session_token' || lower === 'xsrf-token') && typeof kickSession.cookies.remove === 'function') {
        await kickSession.cookies.remove('https://kick.com/', cookie.name).catch(() => {});
      }

      try {
        await kickSession.cookies.set({
          url: target.url,
          name: cookie.name,
          value: cookie.value,
          ...(target.domain ? { domain: target.domain } : {}),
          path: target.path,
          secure: target.secure,
          httpOnly: isHttpOnly,
          ...(cookie.sameSite ? { sameSite: cookie.sameSite } : {}),
          expirationDate,
        });
      } catch (err) {
        options.logDiagnostic?.(
          `cookie-set-failed name=${cookie.name} domain=${target.domain ?? '(host)'}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    await kickSession.cookies.flushStore?.().catch(() => {});
  }

  async function syncAndPublishCookies(kickSession: ResourceFilterSession): Promise<SavedCookieSummary> {
    const partitionCookies = await readPartitionKickCookies(kickSession);
    if (partitionCookies.length > 0 && options.cookieVault) {
      await options.cookieVault.upsert(partitionCookies).catch(() => false);
      await kickSession.cookies?.flushStore?.().catch(() => {});
    }
    const effective =
      partitionCookies.length > 0
        ? partitionCookies
        : options.cookieVault
          ? await options.cookieVault.load().catch(() => [])
          : [];
    const summary = summarizeCookies(effective);
    options.onCookiesChanged?.(summary);
    return summary;
  }

  function scheduleCookieMirror(kickSession: ResourceFilterSession): void {
    if (suppressingCookieMirror) return;
    if (cookieSyncTimer !== null) {
      clearTimeout(cookieSyncTimer);
    }
    cookieSyncTimer = setTimeout(() => {
      cookieSyncTimer = null;
      if (!suppressingCookieMirror) {
        void syncAndPublishCookies(kickSession);
      }
    }, COOKIE_CHANGE_DEBOUNCE_MS);
    if (typeof (cookieSyncTimer as { unref?: () => void }).unref === 'function') {
      (cookieSyncTimer as { unref: () => void }).unref();
    }
  }

  function buildMainFrameDiagnosticSuffix(): string {
    const parts: string[] = [];
    if (lastMainFrameNetError) parts.push(`net=${lastMainFrameNetError}`);
    if (lastMainFrameStatus) parts.push(`status=${lastMainFrameStatus}`);
    if (lastDidFailLoad) parts.push(`fail=${lastDidFailLoad}`);
    if (lastRenderGone) parts.push(`gone=${lastRenderGone}`);
    return parts.join('; ');
  }

  async function safeLoadUrl(
    win: WorkerManagedWindow,
    url: string,
    kickSession: ResourceFilterSession,
  ): Promise<{ ok: boolean; error?: string }> {
    if (win.isDestroyed() || win.webContents.isDestroyed()) {
      return { ok: false, error: 'Worker window was destroyed before navigation.' };
    }
    lastMainFrameNetError = null;
    lastMainFrameStatus = null;
    lastDidFailLoad = null;
    lastRenderGone = null;

    try {
      await win.loadURL(url);
      lastLoadFailed = false;
      return { ok: true };
    } catch (firstErr) {
      if (isAbortedNavigationError(firstErr)) {
        lastLoadFailed = false;
        return { ok: true };
      }
      await delayMs(retryDelay);
      if (win.isDestroyed() || win.webContents.isDestroyed()) {
        lastLoadFailed = true;
        const suffix = buildMainFrameDiagnosticSuffix();
        const baseMsg = formatErrorMessage(firstErr);
        return { ok: false, error: suffix ? `${baseMsg} [${suffix}]` : baseMsg };
      }
      await kickSession.clearCache?.().catch(() => {});
      await kickSession
        .clearStorageData?.({ storages: ['serviceworkers', 'cachestorage', 'shadercache'] })
        .catch(() => {});
      try {
        await win.loadURL(url);
        lastLoadFailed = false;
        return { ok: true };
      } catch (retryErr) {
        if (isAbortedNavigationError(retryErr)) {
          lastLoadFailed = false;
          return { ok: true };
        }
        lastLoadFailed = true;
        const baseMsg = formatErrorMessage(retryErr);
        const suffix = buildMainFrameDiagnosticSuffix();
        const ua = kickSession.getUserAgent?.() ?? '';
        options.logDiagnostic?.(
          `safeLoadUrl failed: url=${url} err=${baseMsg}${suffix ? ` [${suffix}]` : ''} ua=${ua}`,
        );
        return { ok: false, error: suffix ? `${baseMsg} [${suffix}]` : baseMsg };
      }
    }
  }

  function ensureFilterInstalled(): void {
    if (filterInstalled) return;
    filterInstalled = true;
    const kickSession = getSessionImpl();

    // Sanitize user agent on session so Google OAuth and Cloudflare do not block Electron tokens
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

    kickSession.webRequest.onHeadersReceived?.((details, callback) => {
      if (details.resourceType === 'mainFrame') {
        lastMainFrameStatus = String(details.statusCode ?? details.statusLine ?? '');
      }
      callback({ cancel: false });
    });

    kickSession.webRequest.onErrorOccurred?.((details) => {
      if (details.resourceType === 'mainFrame') {
        lastMainFrameNetError = details.error;
      }
    });

    kickSession.cookies?.on?.(
      'changed',
      (_event: unknown, cookie: { domain?: string }, _cause: unknown, removed: boolean) => {
        if (suppressingCookieMirror || removed) return;
        const domain = typeof cookie?.domain === 'string' ? cookie.domain.toLowerCase() : '';
        if (domain === 'kick.com' || domain.endsWith('.kick.com')) {
          scheduleCookieMirror(kickSession);
        }
      },
    );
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
      await safeLoadUrl(restored, targetUrl, getSessionImpl());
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
      buildKickWorkerWindowOptions(config, options.preloadPath, usePreviewOptions, workerPartition),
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
              partition: workerPartition,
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
      if (!suppressingCookieMirror) {
        const kickSession = getSessionImpl();
        void readPartitionKickCookies(kickSession).then((cookies) => {
          if (cookies.some((c) => isSessionCookieName(c.name))) {
            void syncAndPublishCookies(kickSession);
          }
        });
      }
    });

    win.webContents.on('did-fail-load', (_e: unknown, code: number, desc: string, url: string, isMainFrame: boolean) => {
      if (isMainFrame !== false) {
        lastDidFailLoad = `${desc || 'ERR'} (${code}) @ ${url}`;
      }
    });

    win.webContents.on('render-process-gone', (_e: unknown, details: { reason?: string; exitCode?: number }) => {
      lastLoadFailed = true;
      lastRenderGone = `${details?.reason ?? 'unknown'} (${details?.exitCode ?? '?'})`;
      options.logDiagnostic?.(`render-process-gone: ${lastRenderGone}`);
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

  async function verifySessionAuthStatus(
    kickSession: ResourceFilterSession,
    cookies: ReadonlyArray<PersistedKickCookie>,
  ): Promise<{ checked: boolean; verified: boolean; status: number; username: string | null }> {
    if (typeof kickSession.fetch !== 'function') {
      return { checked: false, verified: false, status: 0, username: null };
    }
    const rawToken = cookies.find((c) => c.name.toLowerCase() === 'session_token')?.value ?? null;
    const token = decodeCookieToken(rawToken);
    const sesFetch = kickSession.fetch.bind(kickSession);
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    const res = await fetchJsonWithTimeout(
      ((input: string | URL | Request, init?: RequestInit) =>
        sesFetch(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url, init)) as typeof fetch,
      KICK_USER_URL,
      {
        method: 'GET',
        credentials: 'include',
        headers,
      },
    );
    const parsedUser = res.ok ? parseKickUserPayload(res.data) : { userId: null, username: null };
    const verified = res.ok && Boolean(parsedUser.username || parsedUser.userId);
    return { checked: true, verified, status: res.status, username: parsedUser.username };
  }

  async function importStructuredKickCookiesImpl(
    cookies: readonly PersistedKickCookie[],
    opts: { waitForReload?: boolean } = {},
  ): Promise<CookieImportOutcome> {
    const oneYearFromNow = Math.floor(Date.now() / 1000) + 365 * 24 * 3600;
    const toPersist: PersistedKickCookie[] = [];
    for (const c of cookies) {
      const name = typeof c?.name === 'string' ? c.name.trim() : '';
      const value = typeof c?.value === 'string' ? c.value.trim() : '';
      if (!name || !value) continue;
      const isHostPrefixed = name.startsWith('__Host-');
      const lowerName = name.toLowerCase();
      const domain =
        isHostPrefixed
          ? undefined
          : lowerName === 'session_token' || lowerName === 'xsrf-token'
            ? '.kick.com'
            : c.domain || '.kick.com';
      toPersist.push({
        name,
        value,
        ...(domain ? { domain } : {}),
        path: isHostPrefixed ? '/' : c.path || '/',
        secure: isHostPrefixed ? true : (c.secure ?? true),
        httpOnly: resolveCookieHttpOnly(name, c.httpOnly),
        ...(c.sameSite ? { sameSite: c.sameSite } : {}),
        ...(typeof c.expirationDate === 'number' && Number.isFinite(c.expirationDate)
          ? { expirationDate: c.expirationDate }
          : { expirationDate: oneYearFromNow }),
      });
    }
    if (toPersist.length === 0) {
      return { loadError: 'No valid cookies found.' };
    }

    ensureFilterInstalled();
    const kickSession = getSessionImpl();
    await applyCookiesToSession(kickSession, toPersist);
    await options.cookieVault?.upsert(toPersist).catch(() => false);
    const partitionAfter = await readPartitionKickCookies(kickSession);
    const effective = partitionAfter.length > 0 ? partitionAfter : toPersist;
    const summary = summarizeCookies(effective);
    options.onCookiesChanged?.(summary);

    const authCheck = await verifySessionAuthStatus(kickSession, effective);
    const targetUrl =
      currentUrl && !isBlankOrEmptyUrl(currentUrl) && isAllowedKickNavigationUrl(currentUrl)
        ? currentUrl
        : DEFAULT_KICK_URL;
    currentUrl = targetUrl;
    const win = ensureWorkerWindow();
    applyEnforcement();
    const waitForReload = opts.waitForReload ?? true;
    if (waitForReload) {
      const navRes = await safeLoadUrl(win, targetUrl, kickSession);
      applyEnforcement();
      if (!navRes.ok) {
        return { loadError: navRes.error };
      }
    } else {
      // Trigger worker reload in the background so browser auth HTTP callback responds in <1s.
      void safeLoadUrl(win, targetUrl, kickSession)
        .then(() => {
          applyEnforcement();
        })
        .catch(() => {});
    }

    if (!summary.hasSavedSessionCookie) {
      return {
        authVerified: false,
        authWarning:
          'Cookies saved, but no Kick session_token cookie was found (kick_session alone is a guest cookie). Reload the Kicker extension in your browser, or use Sign in Inside App with your Kick email and password.',
      };
    }

    if (authCheck.checked && !authCheck.verified) {
      return {
        authVerified: false,
        authWarning:
          `Kick session cookies were imported, but Kick rejected the session (HTTP ${authCheck.status || 'network'}). Refresh Kick.com in your browser while signed in and click Sign in with Browser again — or use Sign in Inside App.`,
      };
    }

    return {
      authVerified: true,
      ...(authCheck.username ? { username: authCheck.username } : {}),
    };
  }

  async function readRawSessionToken(): Promise<string | null> {
    ensureFilterInstalled();
    const kickSession = getSessionImpl();
    const cookies = await readPartitionKickCookies(kickSession);
    const tokenCookie = cookies.find((c) => c.name.toLowerCase() === 'session_token');
    if (tokenCookie?.value) return tokenCookie.value;
    const vaulted = options.cookieVault ? await options.cookieVault.load().catch(() => []) : [];
    return vaulted.find((c) => c.name.toLowerCase() === 'session_token')?.value ?? null;
  }

  const actions: DesktopKeeperActions = {
    async navigateWorker(url: string): Promise<void> {
      if (!isAllowedKickNavigationUrl(url)) {
        return;
      }
      currentUrl = url;
      const win = ensureWorkerWindow();
      applyEnforcement();
      await safeLoadUrl(win, url, getSessionImpl());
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

    async lookupChannel(slug: string): Promise<ChannelLiveInfo | null> {
      const clean = normalizeSlug(slug);
      const fetchFn = resolveSessionFetch() ?? globalThis.fetch;
      if (!clean || typeof fetchFn !== 'function') return null;
      const info = await fetchSingleChannelLiveInfo(
        clean,
        fetchFn,
        new Date().toISOString(),
      );
      if (info.hasError) {
        return null;
      }
      return info;
    },

    scanCategoryChannels(category: string): Promise<ChannelLiveInfo[]> {
      return fetchCategoryLiveChannels(category, resolveSessionFetch());
    },

    async fetchDropsCampaigns(): Promise<DropCampaignProgress[]> {
      const sessionToken = await readRawSessionToken();
      return fetchDropsCampaignsAndProgress({
        fetchImpl: resolveSessionFetch(),
        sessionToken,
      });
    },

    fetchLiveChannelsForDrops(
      campaigns: readonly DropCampaignProgress[],
      cachedLiveChannels: Record<string, ChannelLiveInfo> = {},
    ): Promise<Record<string, ChannelLiveInfo>> {
      return fetchLiveChannelsForDrops(campaigns, cachedLiveChannels, resolveSessionFetch());
    },

    async syncAccountAndInventory(
      currentCycleKey: string,
      existingDropsCampaigns?: readonly DropCampaignProgress[],
    ): Promise<AccountSyncPayload> {
      const sessionToken = await readRawSessionToken();
      return fetchKickAccountAndInventory({
        fetchImpl: resolveSessionFetch(),
        sessionToken,
        currentCycleKey,
        logDiagnostic: options.logDiagnostic,
        ...(existingDropsCampaigns ? { existingDropsCampaigns } : {}),
      });
    },

    async openCollectiblesPage(): Promise<{ loadError?: string }> {
      isVisible = true;
      if (
        config.workerMode !== 'hidden' &&
        workerWindow &&
        !workerWindow.isDestroyed() &&
        !isWindowPromotedForPreview
      ) {
        const prev = workerWindow;
        workerWindow = null;
        prev.destroy();
      }
      const win = ensureWorkerWindow();
      win.show();
      win.focus();
      currentUrl = KICK_COLLECTIBLES_PAGE_URL;
      applyEnforcement();
      const navResult = await safeLoadUrl(win, KICK_COLLECTIBLES_PAGE_URL, getSessionImpl());
      applyEnforcement();
      return navResult.ok ? {} : { loadError: navResult.error };
    },

    async claimChallenge(
      challenge: Pick<KickChallengeStatus, 'id' | 'name' | 'contributesToStreak'>,
      cycleKey: string,
    ): Promise<ChallengeClaimOutcome> {
      const sessionToken = await readRawSessionToken();
      return claimKickChallengeById({
        fetchImpl: resolveSessionFetch(),
        sessionToken,
        challenge,
        cycleKey,
      });
    },

    async unboxRewards(
      ids: readonly string[],
    ): Promise<{ ok: boolean; status: number; authBlocked?: boolean }> {
      const sessionToken = await readRawSessionToken();
      return markKickRewardsUnboxed({
        fetchImpl: resolveSessionFetch(),
        sessionToken,
        ids,
      });
    },

    async claimDropReward(campaignId: string, rewardId: string): Promise<DropClaimOutcome> {
      const sessionToken = await readRawSessionToken();
      return claimKickDropReward({
        fetchImpl: resolveSessionFetch(),
        sessionToken,
        campaignId,
        rewardId,
      });
    },

    fetchChatChannel(slug: string): Promise<ChatChannelInfo | null> {
      return fetchChatChannel(slug, resolveSessionFetch() ?? globalThis.fetch);
    },

    fetchChatHistory(channelId: number): Promise<ChatHistoryLine[]> {
      return fetchChatHistory(channelId, resolveSessionFetch() ?? globalThis.fetch);
    },

    async sendChatMessage(
      chatroomId: number,
      text: string,
      replyTo?: ChatReplyTarget,
    ): Promise<ChatSendOutcome> {
      return sendKickChatMessage({
        chatroomId,
        text,
        replyTo,
        sessionToken: decodeCookieToken(await readRawSessionToken()),
        fetchFn: resolveSessionFetch() ?? globalThis.fetch,
      });
    },

    async clearSessionStorage(): Promise<void> {
      suppressingCookieMirror = true;
      if (cookieSyncTimer !== null) {
        clearTimeout(cookieSyncTimer);
        cookieSyncTimer = null;
      }
      const kickSession = getSessionImpl();
      try {
        if (typeof kickSession.clearStorageData === 'function') {
          await kickSession.clearStorageData();
        }
        await kickSession.cookies?.flushStore?.().catch(() => {});
        await options.cookieVault?.clear().catch(() => {});
        options.onCookiesChanged?.(summarizeCookies([]));
      } finally {
        suppressingCookieMirror = false;
      }
      currentUrl = DEFAULT_KICK_URL;
      if (workerWindow && !workerWindow.isDestroyed()) {
        await safeLoadUrl(workerWindow, DEFAULT_KICK_URL, kickSession);
        applyEnforcement();
      }
    },

    async restoreSavedCookies(): Promise<SavedCookieSummary> {
      ensureFilterInstalled();
      const kickSession = getSessionImpl();
      const existingPartition = await readPartitionKickCookies(kickSession);
      const vaulted = options.cookieVault ? await options.cookieVault.load().catch(() => []) : [];

      const existingByName = new Map<string, PersistedKickCookie>();
      for (const c of existingPartition) {
        if (!existingByName.has(c.name)) {
          existingByName.set(c.name, c);
        }
      }

      const toApply: PersistedKickCookie[] = [];
      for (const vc of vaulted) {
        const current = existingByName.get(vc.name);
        const lower = vc.name.trim().toLowerCase();
        const needsHttpOnlyRepair =
          current !== undefined &&
          (lower === 'session_token' || lower === 'xsrf-token') &&
          current.httpOnly !== false;
        if (!current || needsHttpOnlyRepair) {
          toApply.push(needsHttpOnlyRepair ? { ...current, httpOnly: false, domain: '.kick.com' } : vc);
        }
      }
      for (const ec of existingPartition) {
        const lower = ec.name.trim().toLowerCase();
        if (
          (lower === 'session_token' || lower === 'xsrf-token') &&
          ec.httpOnly !== false &&
          !toApply.some((x) => x.name === ec.name)
        ) {
          toApply.push({ ...ec, httpOnly: false, domain: '.kick.com' });
        }
      }

      if (toApply.length > 0) {
        await applyCookiesToSession(kickSession, toApply);
      }

      if (existingPartition.length > 0 && options.cookieVault) {
        await options.cookieVault.upsert(existingPartition).catch(() => false);
        await kickSession.cookies?.flushStore?.().catch(() => {});
      }

      const finalCookies = await readPartitionKickCookies(kickSession);
      const merged = finalCookies.length > 0 ? finalCookies : vaulted;
      const summary = summarizeCookies(merged);
      options.onCookiesChanged?.(summary);
      return summary;
    },

    async getSavedCookieSummary(): Promise<SavedCookieSummary> {
      const kickSession = getSessionImpl();
      const partitionCookies = await readPartitionKickCookies(kickSession);
      const effective =
        partitionCookies.length > 0
          ? partitionCookies
          : options.cookieVault
            ? await options.cookieVault.load().catch(() => [])
            : [];
      return summarizeCookies(effective);
    },

    importKickCookie(rawCookie: string): Promise<CookieImportOutcome> {
      const parsed = parseKickCookieInput(rawCookie);
      if (parsed.length === 0) {
        return Promise.resolve({ loadError: 'No valid cookies found.' });
      }
      const oneYearFromNow = Math.floor(Date.now() / 1000) + 365 * 24 * 3600;
      const toPersist: PersistedKickCookie[] = parsed.map((cookie) => {
        const isHostPrefixed = cookie.name.startsWith('__Host-');
        return {
          name: cookie.name,
          value: cookie.value,
          ...(isHostPrefixed ? {} : { domain: '.kick.com' }),
          path: '/',
          secure: true,
          httpOnly: resolveCookieHttpOnly(cookie.name),
          expirationDate: oneYearFromNow,
        };
      });
      return importStructuredKickCookiesImpl(toPersist);
    },

    importStructuredKickCookies(
      cookies: readonly PersistedKickCookie[],
      opts?: { waitForReload?: boolean },
    ): Promise<CookieImportOutcome> {
      return importStructuredKickCookiesImpl(cookies, opts);
    },

    async setKickWindowVisible(visible: boolean): Promise<{ loadError?: string }> {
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
        let navResult: { ok: boolean; error?: string } = { ok: true };
        if (lastLoadFailed || isBlankOrEmptyUrl(currentUrl) || isBlankOrEmptyUrl(loadedUrl)) {
          const targetUrl =
            currentUrl && !isBlankOrEmptyUrl(currentUrl) && isAllowedKickNavigationUrl(currentUrl)
              ? currentUrl
              : DEFAULT_KICK_URL;
          currentUrl = targetUrl;
          applyEnforcement();
          navResult = await safeLoadUrl(win, targetUrl, getSessionImpl());
        }
        applyEnforcement();
        return navResult.ok ? {} : { loadError: navResult.error };
      }

      if (isWindowPromotedForPreview) {
        await restoreFromPromotedPreview();
        applyEnforcement();
        return {};
      }

      if (workerWindow && !workerWindow.isDestroyed() && config.workerMode !== 'micro_window') {
        workerWindow.hide();
      }
      applyEnforcement();
      return {};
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

    async moderateChat(slug: string, request: ChatModRequest): Promise<ChatModResult> {
      return moderateKickChat({
        slug,
        request,
        sessionToken: decodeCookieToken(await readRawSessionToken()),
        fetchFn: resolveSessionFetch() ?? globalThis.fetch,
      });
    },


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
          await safeLoadUrl(recreated, targetUrl, getSessionImpl());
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

    getSessionFetch(): typeof fetch | undefined {
      return resolveSessionFetch();
    },

    fetchChannelLiveMapForState(
      state: AppState,
      cachedLiveChannels: Record<string, ChannelLiveInfo> = {},
      activeDropOrCampaigns: DropCampaignProgress | readonly DropCampaignProgress[] | null = null,
    ): Promise<Record<string, ChannelLiveInfo>> {
      ensureFilterInstalled();
      return fetchChannelLiveMap(
        state,
        cachedLiveChannels,
        resolveSessionFetch(),
        Date.now(),
        activeDropOrCampaigns,
      );
    },

    destroy(): void {
      if (cookieSyncTimer !== null) {
        clearTimeout(cookieSyncTimer);
        cookieSyncTimer = null;
      }
      const kickSession = getSessionImpl();
      void kickSession.cookies?.flushStore?.().catch(() => {});
      if (workerWindow && !workerWindow.isDestroyed()) {
        workerWindow.destroy();
      }
      workerWindow = null;
      isWindowPromotedForPreview = false;
    },
  };
}
