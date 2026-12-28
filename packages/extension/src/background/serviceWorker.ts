import {
  appendHealthLog,
  parseKickApiPayload,
  type AppState,
  type ChannelLiveInfo,
} from '@kick-tracker/core';
import type {
  DesktopAuthPlatform,
  ExtensionRuntimeMessage,
  ExtensionRuntimeResponse,
} from '../shared/messages.js';
import { storageClient, type StorageAreaLike, type StorageClient } from '../shared/storageClient.js';
import {
  applyRuntimeMessage,
  clearEphemeralRuntimeState,
  clearPersistedWatchdogStore,
  dispatchCycleNotifications,
  pruneClosedTabWatchdog,
  runKeeperPollCycle,
  runWatchdogCheck,
  type KeeperActions,
} from './keeperEngine.js';
import { defaultNotifier, type NotificationDispatcher } from './notifier.js';

export const ALARM_KEEPER_POLL = 'keeper-poll';
export const ALARM_WATCHDOG_CHECK = 'watchdog-check';
export const LIVE_CACHE_STORAGE_KEY = 'kickTrackerLiveCacheV1';

const LIVE_CACHE_TTL_MS = 5 * 60_000;
const CHANNEL_FETCH_TIMEOUT_MS = 8_000;

interface CachedLiveEntry {
  info: ChannelLiveInfo;
  observedAtMs: number;
}

function normalizeSlug(slug: string | null | undefined): string | null {
  if (typeof slug !== 'string') return null;
  const trimmed = slug.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : null;
}

function resolveLocalStorage(): StorageAreaLike | null {
  const area = globalThis.chrome?.storage?.local as StorageAreaLike | undefined;
  return area ?? null;
}

let liveCacheQueue: Promise<unknown> = Promise.resolve();

function enqueueLiveCacheOp<T>(task: () => Promise<T>): Promise<T> {
  const result = liveCacheQueue.then(task, task);
  liveCacheQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

async function readCachedLiveMap(nowMs = Date.now()): Promise<Record<string, ChannelLiveInfo>> {
  return enqueueLiveCacheOp(async () => {
    const area = resolveLocalStorage();
    if (!area) return {};
    try {
      const raw = await area.get(LIVE_CACHE_STORAGE_KEY);
      const entries = raw?.[LIVE_CACHE_STORAGE_KEY];
      if (typeof entries !== 'object' || entries === null || Array.isArray(entries)) {
        return {};
      }
      const cutoff = nowMs - LIVE_CACHE_TTL_MS;
      const out: Record<string, ChannelLiveInfo> = {};
      for (const [slug, val] of Object.entries(entries)) {
        if (val && typeof val === 'object' && !Array.isArray(val)) {
          const entry = val as Partial<CachedLiveEntry>;
          if (
            entry.info &&
            typeof entry.observedAtMs === 'number' &&
            Number.isFinite(entry.observedAtMs) &&
            entry.observedAtMs >= cutoff
          ) {
            out[slug] = entry.info;
          }
        }
      }
      return out;
    } catch {
      return {};
    }
  });
}

async function mergeIntoCachedLiveMap(
  incoming: Record<string, ChannelLiveInfo>,
  nowMs = Date.now(),
): Promise<void> {
  return enqueueLiveCacheOp(async () => {
    const area = resolveLocalStorage();
    if (!area) return;
    try {
      const raw = await area.get(LIVE_CACHE_STORAGE_KEY);
      const existing =
        raw?.[LIVE_CACHE_STORAGE_KEY] &&
        typeof raw[LIVE_CACHE_STORAGE_KEY] === 'object' &&
        !Array.isArray(raw[LIVE_CACHE_STORAGE_KEY])
          ? (raw[LIVE_CACHE_STORAGE_KEY] as Record<string, CachedLiveEntry>)
          : {};

      const cutoff = nowMs - LIVE_CACHE_TTL_MS;
      const next: Record<string, CachedLiveEntry> = {};
      for (const [slug, entry] of Object.entries(existing)) {
        if (entry && typeof entry.observedAtMs === 'number' && entry.observedAtMs >= cutoff) {
          next[slug] = entry;
        }
      }
      for (const [slug, info] of Object.entries(incoming)) {
        const normalized = normalizeSlug(info.slug || slug);
        if (normalized) {
          next[normalized] = { info: { ...info, slug: normalized }, observedAtMs: nowMs };
        }
      }
      await area.set({ [LIVE_CACHE_STORAGE_KEY]: next });
    } catch {
      // Ignore storage cache errors cleanly.
    }
  });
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
 * Fetch public Kick channel live statuses for configured priority and fallback
 * channels while preserving cached followed/category metadata and never throwing.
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

/**
 * Build the MV3 `chrome.*` implementation of `KeeperActions`.
 */
export function createChromeKeeperActions(
  notifier: NotificationDispatcher = defaultNotifier,
): KeeperActions {
  return {
    async createKeeperSurface(mode, url, muted) {
      if (mode === 'compact_window' && globalThis.chrome?.windows) {
        const win = await chrome.windows.create({
          url,
          type: 'normal',
          width: 440,
          height: 320,
          state: 'normal',
          focused: false,
        });
        const firstTab = win?.tabs?.[0];
        if (firstTab?.id !== undefined) {
          if (muted) {
            try {
              await chrome.tabs.update(firstTab.id, { muted: true });
            } catch {
              // Ignore tab mute errors during early creation.
            }
          }
          return { tabId: firstTab.id, windowId: win?.id ?? null };
        }
      }

      const tab = await chrome.tabs.create({
        url,
        pinned: mode === 'pinned_tab',
        active: false,
      });
      if (tab.id === undefined) {
        throw new Error('Failed to create Keeper tab');
      }
      if (muted) {
        try {
          await chrome.tabs.update(tab.id, { muted: true });
        } catch {
          // Ignore tab mute errors during early creation.
        }
      }
      return { tabId: tab.id, windowId: tab.windowId ?? null };
    },

    async updateTabUrl(tabId, url) {
      try {
        await chrome.tabs.update(tabId, { url });
      } catch {
        // Ignore if tab was closed concurrently.
      }
    },

    async setTabMuted(tabId, muted) {
      try {
        await chrome.tabs.update(tabId, { muted });
      } catch {
        // Ignore if tab was closed concurrently.
      }
    },

    async reloadTab(tabId) {
      try {
        await chrome.tabs.reload(tabId);
      } catch {
        // Ignore if tab was closed concurrently.
      }
    },

    async removeTab(tabId) {
      try {
        await chrome.tabs.remove(tabId);
      } catch {
        // Ignore if tab is already closed.
      }
    },

    async sendTabCommand(tabId, command) {
      try {
        await chrome.tabs.sendMessage(tabId, command);
      } catch {
        // Content script may still be initializing; ignore transient errors.
      }
    },

    async notify(key, title, message) {
      await notifier.notifyOnce(key, title, message, Date.now());
    },

    async openDashboard() {
      const dashboardUrl = chrome.runtime.getURL('dashboard.html');
      try {
        const existingTabs = await chrome.tabs.query({ url: dashboardUrl });
        const existing = existingTabs[0];
        if (existing?.id !== undefined) {
          await chrome.tabs.update(existing.id, { active: true });
          if (existing.windowId !== undefined) {
            await chrome.windows.update(existing.windowId, { focused: true });
          }
          return;
        }
      } catch {
        // Fall through to opening a fresh dashboard tab.
      }
      await chrome.tabs.create({ url: dashboardUrl });
    },
  };
}

const DESKTOP_AUTH_STATE_RE = /^[a-f0-9]{16,128}$/i;
const DESKTOP_SESSION_COOKIE_RE =
  /^(?:session_token|remember_web(?:_[a-z0-9]+)?|__Host-session_token)$/i;
const TWITCH_SESSION_COOKIE_RE = /^auth-token$/;

/** Where each site's sign-in cookies live and which one proves a login. */
const DESKTOP_AUTH_SITES = {
  kick: { domain: 'kick.com', url: 'https://kick.com/', session: DESKTOP_SESSION_COOKIE_RE, name: 'Kick' },
  twitch: {
    domain: 'twitch.tv',
    url: 'https://www.twitch.tv/',
    session: TWITCH_SESSION_COOKIE_RE,
    name: 'Twitch',
  },
} as const;
const DESKTOP_AUTH_CALLBACK_TIMEOUT_MS = 20_000;

export interface DesktopAuthCookieRecord {
  name: string;
  value: string;
  domain?: string;
  path?: string;
  secure?: boolean;
  httpOnly?: boolean;
  sameSite?: string;
  expirationDate?: number;
}

const DESKTOP_PRESENCE_TIMEOUT_MS = 3_000;
const announcedDesktopStates = new Set<string>();

/**
 * Tell Kick Tracker Desktop "the companion extension is installed and the Kick
 * tab is open" as soon as a sign-in handoff starts, before the user has finished
 * logging in. The desktop app uses this to show "Connected to <browser> — sign in
 * in the tab" instead of waiting silently, and to offer setup help quickly when
 * no extension ever checks in. Fire-and-forget, once per state token; never
 * sends cookies.
 */
export async function announceDesktopPresence(
  port: number,
  state: string,
  deps: { fetchImpl?: typeof fetch; announced?: Set<string> } = {},
): Promise<boolean> {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return false;
  const cleanState = typeof state === 'string' ? state.trim() : '';
  if (!DESKTOP_AUTH_STATE_RE.test(cleanState)) return false;

  const announced = deps.announced ?? announcedDesktopStates;
  if (announced.has(cleanState)) return false;
  announced.add(cleanState);

  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') return false;

  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer =
    controller !== null ? setTimeout(() => controller.abort(), DESKTOP_PRESENCE_TIMEOUT_MS) : null;
  try {
    const res = await fetchImpl(
      `http://127.0.0.1:${port}/health?state=${encodeURIComponent(cleanState)}`,
      { method: 'GET', ...(controller ? { signal: controller.signal } : {}) },
    );
    return res.ok;
  } catch {
    // Allow a retry on the next poll if the desktop app was briefly unreachable.
    announced.delete(cleanState);
    return false;
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

export interface DesktopAuthSyncDeps {
  getAllCookies?: (filter: { domain: string }) => Promise<DesktopAuthCookieRecord[]>;
  fetchImpl?: typeof fetch;
}

/**
 * Validate Kick session cookies from the active browser profile and forward
 * them to Kick Tracker Desktop's single-use localhost callback bridge.
 */
export async function handleDesktopAuthSync(
  port: number,
  state: string,
  deps: DesktopAuthSyncDeps = {},
  platform: DesktopAuthPlatform = 'kick',
): Promise<ExtensionRuntimeResponse> {
  const site = DESKTOP_AUTH_SITES[platform];
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    return { ok: false, error: 'Invalid Kick Tracker Desktop callback port.' };
  }
  const cleanState = typeof state === 'string' ? state.trim() : '';
  if (!DESKTOP_AUTH_STATE_RE.test(cleanState)) {
    return { ok: false, error: 'Invalid Kick Tracker Desktop state token.' };
  }

  const getAllCookies =
    deps.getAllCookies ??
    (async (filter: { domain: string }) => {
      if (!globalThis.chrome?.cookies?.getAll) {
        throw new Error('Browser cookies permission is unavailable. Reload the Kick Tracker extension.');
      }
      return (await chrome.cookies.getAll(filter)) as DesktopAuthCookieRecord[];
    });

  let rawCookies: DesktopAuthCookieRecord[];
  try {
    const byDomain = await getAllCookies({ domain: site.domain });
    const extraUrl =
      !deps.getAllCookies && typeof globalThis.chrome?.cookies?.getAll === 'function'
        ? ((await chrome.cookies.getAll({ url: site.url })) as DesktopAuthCookieRecord[])
        : [];
    const seen = new Set<string>();
    rawCookies = [];
    for (const c of [...byDomain, ...extraUrl]) {
      if (!c || typeof c.name !== 'string') continue;
      const key = `${c.name}|${c.domain ?? ''}|${c.path ?? '/'}`;
      if (!seen.has(key)) {
        seen.add(key);
        rawCookies.push(c);
      }
    }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : `Failed reading ${site.name} browser cookies.`,
    };
  }

  const sanitized = rawCookies
    .filter((c) => typeof c?.name === 'string' && c.name.trim() && typeof c?.value === 'string' && c.value.trim())
    .map((c) => ({
      name: c.name.trim(),
      value: c.value.trim(),
      ...(c.domain ? { domain: c.domain } : {}),
      ...(c.path ? { path: c.path } : {}),
      ...(typeof c.secure === 'boolean' ? { secure: c.secure } : {}),
      ...(typeof c.httpOnly === 'boolean' ? { httpOnly: c.httpOnly } : {}),
      ...(c.sameSite ? { sameSite: c.sameSite } : {}),
      ...(typeof c.expirationDate === 'number' && Number.isFinite(c.expirationDate)
        ? { expirationDate: c.expirationDate }
        : {}),
    }))
    .sort((a, b) => {
      const aSess = site.session.test(a.name) ? 0 : 1;
      const bSess = site.session.test(b.name) ? 0 : 1;
      return aSess - bSess;
    });

  if (!sanitized.some((c) => site.session.test(c.name))) {
    return { ok: true, desktopAuthStatus: 'waiting_login' };
  }

  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    return { ok: false, error: 'Fetch API unavailable in extension service worker.' };
  }

  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer =
    controller !== null
      ? setTimeout(() => controller.abort(), DESKTOP_AUTH_CALLBACK_TIMEOUT_MS)
      : null;

  try {
    const res = await fetchImpl(`http://127.0.0.1:${port}/auth/callback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ state: cleanState, cookies: sanitized, platform }),
      ...(controller ? { signal: controller.signal } : {}),
    });

    if (res.status === 202) {
      return { ok: true, desktopAuthStatus: 'processing' };
    }
    if (res.ok) {
      const okBody = (await res.json().catch(() => null)) as { username?: unknown } | null;
      const username =
        typeof okBody?.username === 'string' && okBody.username.trim()
          ? okBody.username.trim()
          : undefined;
      return {
        ok: true,
        desktopAuthStatus: 'connected',
        ...(username ? { username } : {}),
      };
    }
    if (res.status === 403 || res.status === 404) {
      return {
        ok: false,
        desktopAuthStatus: 'expired',
        error: 'Desktop login request expired or was cancelled.',
      };
    }
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    return {
      ok: false,
      error: body?.error || `Desktop callback rejected (${res.status}).`,
    };
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      return {
        ok: false,
        desktopAuthStatus: 'processing',
        error: 'Still finishing sign-in with Kick Tracker Desktop...',
      };
    }
    return {
      ok: false,
      desktopAuthStatus: 'unreachable',
      error: 'Kick Tracker Desktop is not waiting for sign-in right now.',
    };
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }
}

function isExtensionRuntimeMessage(value: unknown): value is ExtensionRuntimeMessage {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const type = (value as { type?: unknown }).type;
  return typeof type === 'string' && type.length > 0;
}

/**
 * Reconcile persisted AppState and watchdog tracking on browser startup by
 * clearing stale tab/window references and resetting non-auth playback state.
 */
export async function reconcileKeeperStartup(storage: StorageClient = storageClient): Promise<AppState> {
  await clearPersistedWatchdogStore();
  return storage.updateState((prev) => clearEphemeralRuntimeState(prev));
}

/**
 * Verify that an existing `keeperTabId` still exists in Chrome; if missing or
 * unreadable, clear ephemeral tab/window references so Keeper opens a fresh surface.
 */
export async function reconcileMissingKeeperTab(
  state: AppState,
  getTab: ((tabId: number) => Promise<unknown>) | undefined =
    typeof globalThis.chrome?.tabs?.get === 'function'
      ? (tabId) => chrome.tabs.get(tabId)
      : undefined,
): Promise<AppState> {
  const tabId = state.keeperRuntime.keeperTabId;
  if (tabId === null || !getTab) {
    return state;
  }

  try {
    const tab = await getTab(tabId);
    if (tab !== undefined && tab !== null) {
      return state;
    }
  } catch {
    // Tab is missing or closed; fall through to clear stale runtime references.
  }

  await pruneClosedTabWatchdog(tabId);
  return clearEphemeralRuntimeState(state);
}

/**
 * Execute one background Keeper poll cycle with live status fetch, missing-tab
 * reconciliation, channel resolution, and cycle notifications.
 */
export async function executePollAlarmCycle(deps: {
  storage: StorageClient;
  actions: KeeperActions;
  enqueue: <T>(task: () => Promise<T>) => Promise<T>;
  getTab?: (tabId: number) => Promise<unknown>;
  fetchImpl?: typeof fetch;
  nowMs?: number;
}): Promise<AppState> {
  const nowMs = deps.nowMs ?? Date.now();
  const initialState = await deps.storage.loadState();
  let liveMap: Record<string, ChannelLiveInfo> = {};

  if (
    initialState.keeperConfig.enabled &&
    initialState.keeperRuntime.playbackState !== 'auth_blocked'
  ) {
    const cached = await readCachedLiveMap(nowMs);
    liveMap = await fetchChannelLiveMap(
      initialState,
      cached,
      deps.fetchImpl ?? globalThis.fetch,
      nowMs,
    );
    await mergeIntoCachedLiveMap(liveMap, nowMs);
  }

  const finalState = await deps.enqueue(async () => {
    const loaded = await deps.storage.loadState();
    const reconciled = await reconcileMissingKeeperTab(loaded, deps.getTab);
    if (!reconciled.keeperConfig.enabled) {
      if (reconciled !== loaded) {
        await deps.storage.updateState(() => reconciled);
      }
      return reconciled;
    }
    const next = await runKeeperPollCycle(
      reconciled,
      liveMap,
      deps.nowMs ?? Date.now(),
      deps.actions,
    );
    if (next !== loaded) {
      await deps.storage.updateState(() => next);
    }
    return next;
  });

  await dispatchCycleNotifications(finalState, deps.nowMs ?? Date.now());
  return finalState;
}

let serviceWorkerInitialized = false;

/**
 * Register MV3 background service worker alarms, runtime message routing, and
 * tab lifecycle listeners. Idempotent when invoked repeatedly.
 */
export function initServiceWorker(): void {
  if (serviceWorkerInitialized) return;
  if (typeof globalThis.chrome === 'undefined' || !globalThis.chrome.runtime?.onMessage) {
    return;
  }
  serviceWorkerInitialized = true;

  const actions = createChromeKeeperActions(defaultNotifier);
  let workQueue: Promise<unknown> = Promise.resolve();

  function enqueueBackgroundTask<T>(task: () => Promise<T>): Promise<T> {
    const result = workQueue.then(task, task);
    workQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async function ensureAlarms(): Promise<void> {
    if (!chrome.alarms?.create) return;
    try {
      const pollAlarm =
        typeof chrome.alarms.get === 'function'
          ? await chrome.alarms.get(ALARM_KEEPER_POLL)
          : undefined;
      if (!pollAlarm) {
        await chrome.alarms.create(ALARM_KEEPER_POLL, { periodInMinutes: 1 });
      }
      const watchdogAlarm =
        typeof chrome.alarms.get === 'function'
          ? await chrome.alarms.get(ALARM_WATCHDOG_CHECK)
          : undefined;
      if (!watchdogAlarm) {
        await chrome.alarms.create(ALARM_WATCHDOG_CHECK, { periodInMinutes: 1 });
      }
    } catch {
      // Ignore alarm registration failures in constrained test mocks.
    }
  }

  async function runPollAlarmCycle(): Promise<void> {
    await executePollAlarmCycle({
      storage: storageClient,
      actions,
      enqueue: enqueueBackgroundTask,
    });
  }

  chrome.runtime.onInstalled?.addListener(() => {
    void ensureAlarms().catch(() => {});
  });

  chrome.runtime.onStartup?.addListener(() => {
    void ensureAlarms().catch(() => {});
    void enqueueBackgroundTask(() => reconcileKeeperStartup(storageClient)).catch(() => {});
  });

  chrome.alarms?.onAlarm?.addListener((alarm) => {
    if (alarm.name === ALARM_KEEPER_POLL) {
      void runPollAlarmCycle().catch(() => {});
    } else if (alarm.name === ALARM_WATCHDOG_CHECK) {
      void enqueueBackgroundTask(async () => {
        const loaded = await storageClient.loadState();
        const reconciled = await reconcileMissingKeeperTab(loaded);
        const next = await runWatchdogCheck(reconciled, Date.now(), actions);
        if (next !== loaded) {
          await storageClient.updateState(() => next);
        }
      }).catch(() => {});
    }
  });

  chrome.tabs?.onUpdated?.addListener((tabId, changeInfo) => {
    if (changeInfo.status !== 'complete') return;
    void enqueueBackgroundTask(async () => {
      const state = await storageClient.loadState();
      if (state.keeperRuntime.keeperTabId !== tabId) return;
      await actions.setTabMuted(tabId, state.keeperConfig.tabMute);
      if (
        state.keeperConfig.ecoMode160p &&
        state.keeperRuntime.playbackState !== 'auth_blocked'
      ) {
        await actions.sendTabCommand(tabId, { type: 'APPLY_ECO_QUALITY' });
      }
    }).catch(() => {});
  });

  chrome.tabs?.onRemoved?.addListener((tabId) => {
    void enqueueBackgroundTask(async () => {
      await pruneClosedTabWatchdog(tabId);
      const latest = await storageClient.loadState();
      if (latest.keeperRuntime.keeperTabId !== tabId) return;
      const stopped = appendHealthLog(
        {
          ...latest,
          keeperConfig: {
            ...latest.keeperConfig,
            enabled: false,
          },
          keeperRuntime: {
            ...latest.keeperRuntime,
            keeperTabId: null,
            keeperWindowId: null,
            activeChannelSlug: null,
            activeSource: 'none',
            playbackState: 'idle',
            consecutiveReloads: 0,
          },
        },
        {
          timestamp: new Date().toISOString(),
          event: 'stopped',
          channelSlug: latest.keeperRuntime.activeChannelSlug,
          detail: 'Keeper tab was closed; Keeper stopped.',
        },
      );
      await storageClient.updateState(() => stopped);
    }).catch(() => {});
  });

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!isExtensionRuntimeMessage(message)) {
      return false;
    }

    if (message.type === 'DESKTOP_AUTH_SYNC') {
      const syncMsg = message as {
        type: 'DESKTOP_AUTH_SYNC';
        port: number;
        state: string;
        platform?: DesktopAuthPlatform;
      };
      const platform: DesktopAuthPlatform = syncMsg.platform === 'twitch' ? 'twitch' : 'kick';
      const allowedPage = DESKTOP_AUTH_SITES[platform].url;
      const senderUrl = sender.url ?? '';
      if (!senderUrl.startsWith(allowedPage)) {
        sendResponse({
          ok: false,
          error: `Desktop auth sync is only allowed from ${allowedPage}.`,
        } satisfies ExtensionRuntimeResponse);
        return false;
      }
      void announceDesktopPresence(syncMsg.port, syncMsg.state);
      void handleDesktopAuthSync(syncMsg.port, syncMsg.state, {}, platform)
        .then((res) => sendResponse(res))
        .catch((err) => {
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : 'Desktop auth sync failed.',
          } satisfies ExtensionRuntimeResponse);
        });
      return true;
    }

    void enqueueBackgroundTask(async (): Promise<ExtensionRuntimeResponse> => {
      const nowMs = Date.now();
      const latest = await storageClient.loadState();
      const result = await applyRuntimeMessage(
        latest,
        message,
        nowMs,
        actions,
        sender.tab?.id ?? null,
      );

      if (result.state !== latest) {
        await storageClient.updateState(() => result.state);
      }

      if (
        message.type === 'TAP_API_PAYLOAD' &&
        result.response?.ok &&
        result.response.liveChannels
      ) {
        await mergeIntoCachedLiveMap(result.response.liveChannels, nowMs);
      }

      if (
        message.type === 'PLAYBACK_HEARTBEAT' ||
        message.type === 'TAP_API_PAYLOAD' ||
        message.type === 'DOM_PROFILE_SNAPSHOT' ||
        message.type === 'DOM_REWARDS_SNAPSHOT' ||
        message.type === 'LOG_MANUAL_REWARD'
      ) {
        await dispatchCycleNotifications(result.state, nowMs);
      }

      if (message.type === 'GET_STATE') {
        const liveChannels = await readCachedLiveMap(nowMs);
        return { ok: true, state: result.state, liveChannels };
      }

      if (message.type === 'KEEPER_START') {
        void runPollAlarmCycle().catch(() => {});
      }

      return result.response ?? { ok: true, state: result.state };
    })
      .then((res) => sendResponse(res))
      .catch((err) => {
        const errorMsg = err instanceof Error ? err.message : 'Background worker error';
        sendResponse({ ok: false, error: errorMsg } satisfies ExtensionRuntimeResponse);
      });

    return true;
  });

  void ensureAlarms().catch(() => {});
}

initServiceWorker();
