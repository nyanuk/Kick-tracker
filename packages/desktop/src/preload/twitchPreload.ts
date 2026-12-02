import { ipcRenderer, webFrame, type IpcRendererEvent } from 'electron';
import { sanitizeDebugPayload } from '@kick-tracker/core';
import {
  extractTwitchChannelSlugFromUrl,
  TWITCH_ORIGIN,
  TWITCH_WORKER_IPC_CHANNELS,
  type TwitchDropClaimedPayload,
  type TwitchHeartbeatPayload,
  type TwitchPointsClaimedPayload,
  type TwitchWorkerCommand,
  type TwitchWorkerPrefs,
} from '../shared/workerIpc.js';

const HEARTBEAT_INTERVAL_MS = 15_000;
const POINTS_CHECK_INTERVAL_MS = 10_000;
/** Minimum gap between two bonus chest clicks (never double-click a chest). */
export const TWITCH_BONUS_CLICK_COOLDOWN_MS = 15_000;
/** Cheap `location.href` check that catches Twitch SPA (pushState) navigation. */
const URL_WATCH_INTERVAL_MS = 2_000;
/** Re-apply prefs after an SPA navigation once the new player has mounted. */
const NAV_REAPPLY_DELAYS_MS: readonly number[] = [1_500, 5_000];
const VIDEO_QUALITY_KEY = 'video-quality';
const VIDEO_MUTED_KEY = 'video-muted';
const ECO_QUALITY_VALUE = JSON.stringify({ default: '160p30' });
const DROPS_CHECK_INTERVAL_MS = 5_000;
const DROP_CLAIM_GAP_MIN_MS = 1_500;
const DROP_CLAIM_GAP_MAX_MS = 3_500;
const CHAT_STYLE_ELEMENT_ID = 'kick-tracker-twitch-chat-suppression';
const TAP_MESSAGE_TYPE = 'KICK_TRACKER_TWITCH_GQL';

/**
 * CSS applied while the Twitch worker is hidden: collapses chat, side nav and
 * recommendations without touching the video player. The chat column stays in
 * the DOM (display:none), so the Channel Points bonus button is still clickable.
 */
export const TWITCH_CHAT_SUPPRESSION_CSS = [
  '.chat-shell,',
  '.stream-chat,',
  '.chat-list--default,',
  '.channel-root__right-column,',
  '[data-a-target="right-column-chat-bar"],',
  '[data-a-target="side-nav-bar"],',
  '[data-a-target="side-nav-bar-collapsed"],',
  '.side-nav,',
  '.side-bar-contents,',
  '[data-test-selector="recommended-channels"],',
  '.channel-info-content .about-section {',
  '  display: none !important;',
  '}',
].join('\n');

export const TWITCH_BONUS_SELECTORS: readonly string[] = [
  '[aria-label="Claim Bonus"]',
  '.claimable-bonus__icon',
  'button[aria-label*="Claim Bonus" i]',
  '[data-test-selector="community-points-summary"] button[aria-label*="Bonus" i]',
];

interface MainWorldGqlMessage {
  type: typeof TAP_MESSAGE_TYPE;
  payload: unknown;
  capturedAt: string;
}

/**
 * Main-world script: passively mirrors `gql.twitch.tv/gql` JSON responses via
 * `postMessage` without altering the page's fetch results or timing.
 */
export function buildTwitchGqlTapScript(): string {
  return `(() => {
    const win = window;
    if (win.__kickTrackerTwitchTap || typeof win.fetch !== 'function') return;
    win.__kickTrackerTwitchTap = true;
    const ORIGIN = ${JSON.stringify(TWITCH_ORIGIN)};
    const MAX_BYTES = 2000000;
    const INTEREST_RE = /"(?:dropCampaigns?|dropCampaignsInProgress|timeBasedDrops|currentUser|streams|stream|communityPoints|broadcastSettings)"/;
    function targetUrl(input, response) {
      try {
        const raw = response && typeof response.url === 'string' && response.url
          ? response.url
          : typeof input === 'string' ? input : input instanceof URL ? input.href : (input && input.url) || '';
        return raw ? new URL(raw, win.location.href) : null;
      } catch { return null; }
    }
    async function inspect(input, response) {
      try {
        if (!response || response.ok === false) return;
        const url = targetUrl(input, response);
        if (!url || url.protocol !== 'https:' || url.hostname !== 'gql.twitch.tv' || url.pathname !== '/gql') return;
        const text = await response.clone().text();
        if (!text || text.length > MAX_BYTES || !INTEREST_RE.test(text)) return;
        const payload = JSON.parse(text);
        win.postMessage({ type: ${JSON.stringify(TAP_MESSAGE_TYPE)}, payload, capturedAt: new Date().toISOString() }, ORIGIN);
      } catch {}
    }
    const originalFetch = win.fetch;
    win.fetch = function kickTrackerTwitchFetch(input, init) {
      const p = originalFetch.call(this ?? win, input, init);
      void p.then((res) => inspect(input, res)).catch(() => {});
      return p;
    };
  })();`;
}

function isGqlTapMessage(data: unknown): data is MainWorldGqlMessage {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return false;
  const msg = data as Partial<MainWorldGqlMessage>;
  return (
    msg.type === TAP_MESSAGE_TYPE &&
    typeof msg.capturedAt === 'string' &&
    msg.capturedAt.length > 0 &&
    msg.payload !== undefined &&
    msg.payload !== null
  );
}

function isDisabled(el: Element): boolean {
  return (el as HTMLButtonElement).disabled === true || el.getAttribute('aria-disabled') === 'true';
}

function queryAll(root: Pick<ParentNode, 'querySelectorAll'>, selector: string): Element[] {
  try {
    return Array.from(root.querySelectorAll(selector));
  } catch {
    return [];
  }
}

/** Read the playback state of the first `<video>` on the page. */
export function readTwitchHeartbeat(doc: Document, url: string, nowIso: string): TwitchHeartbeatPayload {
  const video = doc.querySelector('video') as HTMLVideoElement | null;
  const paused = video ? Boolean(video.paused) : true;
  const ended = video ? Boolean(video.ended) : false;
  const readyState = video && typeof video.readyState === 'number' ? video.readyState : 0;
  return {
    url,
    isPlaying: Boolean(video) && !paused && !ended && readyState >= 2,
    isPaused: paused,
    isMuted: video ? Boolean(video.muted) : true,
    at: nowIso,
  };
}

/** Find the clickable Channel Points "Claim Bonus" control, if shown. */
export function findTwitchBonusClaimButton(doc: Pick<Document, 'querySelectorAll'>): HTMLElement | null {
  for (const selector of TWITCH_BONUS_SELECTORS) {
    for (const match of queryAll(doc, selector)) {
      const target = (match.closest('button') ?? match) as HTMLElement;
      if (!isDisabled(target)) return target;
    }
  }
  return null;
}

const TWITCH_MATURE_ACCEPT_SELECTORS: readonly string[] = [
  '[data-a-target="player-overlay-mature-accept"]',
  '[data-a-target="content-classification-gate-overlay"] button',
  '.content-classification-gate-overlay button',
];

/**
 * Find Twitch's "Start Watching" / mature content gate button, if currently shown.
 */
export function findTwitchMatureAcceptButton(doc: Pick<Document, 'querySelectorAll'>): HTMLElement | null {
  for (const selector of TWITCH_MATURE_ACCEPT_SELECTORS) {
    for (const match of queryAll(doc, selector)) {
      const target = (match.closest('button') ?? match) as HTMLElement;
      if (!isDisabled(target)) return target;
    }
  }
  for (const btn of queryAll(doc, 'button')) {
    if (isDisabled(btn)) continue;
    const text = btn.textContent?.trim() ?? '';
    if (/^start watching$/i.test(text)) {
      return btn as HTMLElement;
    }
  }
  return null;
}

/**
 * Click gate for the bonus chest: allows a click only when at least
 * `cooldownMs` passed since the last allowed one, so overlapping triggers
 * (interval, prefs push, SPA navigation) can never double-click a chest.
 */
export function createBonusClickThrottle(
  cooldownMs: number = TWITCH_BONUS_CLICK_COOLDOWN_MS,
  now: () => number = () => Date.now(),
): { tryAcquire(): boolean } {
  const gap = Math.max(10_000, cooldownMs);
  let lastClickAt: number | null = null;
  return {
    tryAcquire(): boolean {
      const t = now();
      if (lastClickAt !== null && t - lastClickAt < gap) return false;
      lastClickAt = t;
      return true;
    },
  };
}

/** Find enabled "Claim Now" buttons on the Drops inventory page. */
export function findTwitchDropClaimButtons(doc: Document): HTMLElement[] {
  const out: HTMLElement[] = [];
  const seen = new Set<Element>();
  const add = (el: Element): void => {
    const target = el.closest('button') ?? el;
    if (seen.has(target) || isDisabled(target)) return;
    seen.add(target);
    out.push(target as HTMLElement);
  };
  for (const el of queryAll(doc, '[data-test-selector*="claim-button" i]')) add(el);
  for (const el of queryAll(doc, 'button')) {
    if (/^\s*claim\s+now\s*$/i.test(el.textContent ?? '')) add(el);
  }
  return out;
}

function findDropRewardName(button: Element): string | null {
  let current: Element | null = button.parentElement;
  for (let depth = 0; depth < 6 && current; depth++) {
    const heading = current.querySelector('p, h3, h4, [data-test-selector*="drop-name" i]');
    const text = heading?.textContent?.trim() ?? '';
    if (text && !/claim\s+now/i.test(text) && text.length <= 120) return text;
    current = current.parentElement;
  }
  return null;
}

/**
 * Add/remove the chat/sidebar suppression stylesheet. Idempotent: after an SPA
 * navigation it re-attaches a detached tag and restores tampered CSS text.
 */
export function applyTwitchChatSuppressionCss(doc: Document, enabled: boolean): void {
  const existing = doc.getElementById(CHAT_STYLE_ELEMENT_ID);
  if (!enabled) {
    existing?.remove();
    return;
  }
  const parent = doc.head ?? doc.documentElement;
  if (existing) {
    if (existing.textContent !== TWITCH_CHAT_SUPPRESSION_CSS) existing.textContent = TWITCH_CHAT_SUPPRESSION_CSS;
    if (parent && existing.parentNode !== parent) parent.appendChild(existing);
    return;
  }
  const style = doc.createElement('style');
  style.id = CHAT_STYLE_ELEMENT_ID;
  style.textContent = TWITCH_CHAT_SUPPRESSION_CSS;
  parent?.appendChild(style);
}

export type PlayerPrefsStorage = Pick<Storage, 'getItem' | 'setItem'> & Partial<Pick<Storage, 'removeItem'>>;

/** `window.localStorage`, or null when the page denies storage access. */
export function getTwitchStorageSafe(win: { readonly localStorage: Storage }): Storage | null {
  try {
    return win.localStorage ?? null;
  } catch {
    return null;
  }
}

/**
 * Persist Twitch player preferences in localStorage (read by the player on its
 * next init): muted state, and `video-quality = {"default":"160p30"}` while eco
 * mode is on so the player starts at its lowest quality. Turning eco mode off
 * removes only the value this app wrote. Each write is guarded separately.
 */
export function applyTwitchPlayerPreferences(
  storage: PlayerPrefsStorage | null,
  prefs: Pick<TwitchWorkerPrefs, 'muted' | 'ecoMode160p'>,
): void {
  if (!storage) return;
  try {
    storage.setItem(VIDEO_MUTED_KEY, JSON.stringify({ default: prefs.muted }));
  } catch {
    // Storage may be unavailable on error/challenge pages.
  }
  try {
    if (prefs.ecoMode160p) {
      if (storage.getItem(VIDEO_QUALITY_KEY) !== ECO_QUALITY_VALUE) {
        storage.setItem(VIDEO_QUALITY_KEY, ECO_QUALITY_VALUE);
      }
    } else if (storage.getItem(VIDEO_QUALITY_KEY) === ECO_QUALITY_VALUE) {
      storage.removeItem?.(VIDEO_QUALITY_KEY);
    }
  } catch {
    // Quota / access errors: leave the player on its own quality choice.
  }
}

function isPrefs(value: unknown): value is TwitchWorkerPrefs {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return ['autoClaimChannelPoints', 'autoClaimDrops', 'suppressChat', 'ecoMode160p', 'muted'].every(
    (key) => typeof v[key] === 'boolean',
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function startTwitchPreload(): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  let prefs: TwitchWorkerPrefs | null = null;
  const bonusThrottle = createBonusClickThrottle();
  let dropClaimInFlight = false;
  let claimDropsRequested = false;
  let matureClickTimer: ReturnType<typeof setTimeout> | null = null;
  let lastMatureClickAt = 0;
  let lastHref = window.location.href;
  const timers: Array<ReturnType<typeof setInterval>> = [];
  const navTimeouts: Array<ReturnType<typeof setTimeout>> = [];

  const injectTap = (): void => {
    void webFrame.executeJavaScript(buildTwitchGqlTapScript()).catch(() => {});
  };
  injectTap();

  window.addEventListener('message', (event: MessageEvent) => {
    if (event.source !== window || event.origin !== TWITCH_ORIGIN) return;
    if (!isGqlTapMessage(event.data)) return;
    ipcRenderer.send(TWITCH_WORKER_IPC_CHANNELS.GQL_TAP, {
      payload: sanitizeDebugPayload(event.data.payload),
      capturedAt: event.data.capturedAt,
    });
  });

  const enforceVideoMute = (): void => {
    if (!prefs?.muted) return;
    const video = document.querySelector('video');
    if (video && !video.muted) video.muted = true;
  };

  const applyPrefs = (): void => {
    if (!prefs) return;
    applyTwitchChatSuppressionCss(document, prefs.suppressChat);
    applyTwitchPlayerPreferences(getTwitchStorageSafe(window), prefs);
    enforceVideoMute();
  };

  const emitHeartbeat = (): void => {
    enforceVideoMute();
    ipcRenderer.send(
      TWITCH_WORKER_IPC_CHANNELS.HEARTBEAT,
      readTwitchHeartbeat(document, window.location.href, new Date().toISOString()),
    );
  };

  const tryClaimBonus = (): void => {
    if (!prefs?.autoClaimChannelPoints) return;
    const button = findTwitchBonusClaimButton(document);
    if (!button || !bonusThrottle.tryAcquire()) return;
    button.click();
    const msg: TwitchPointsClaimedPayload = {
      channelSlug: extractTwitchChannelSlugFromUrl(window.location.href),
      at: new Date().toISOString(),
    };
    ipcRenderer.send(TWITCH_WORKER_IPC_CHANNELS.POINTS_CLAIMED, msg);
  };

  const scheduleMatureAccept = (): void => {
    if (matureClickTimer !== null) return;
    if (Date.now() - lastMatureClickAt < 10_000) return;
    if (!findTwitchMatureAcceptButton(document)) return;
    matureClickTimer = setTimeout(() => {
      matureClickTimer = null;
      const btn = findTwitchMatureAcceptButton(document);
      if (btn) {
        lastMatureClickAt = Date.now();
        btn.click();
      }
    }, 1_000);
  };

  const tryClaimDrops = async (): Promise<void> => {
    if (dropClaimInFlight) return;
    if (!prefs?.autoClaimDrops && !claimDropsRequested) return;
    if (!window.location.pathname.toLowerCase().startsWith('/drops/inventory')) return;
    const buttons = findTwitchDropClaimButtons(document);
    if (buttons.length === 0) return;
    dropClaimInFlight = true;
    try {
      for (const button of buttons) {
        if (!button.isConnected || isDisabled(button)) continue;
        const rewardName = findDropRewardName(button);
        button.click();
        const msg: TwitchDropClaimedPayload = { rewardName, at: new Date().toISOString() };
        ipcRenderer.send(TWITCH_WORKER_IPC_CHANNELS.DROP_CLAIMED, msg);
        await sleep(
          DROP_CLAIM_GAP_MIN_MS + Math.floor(Math.random() * (DROP_CLAIM_GAP_MAX_MS - DROP_CLAIM_GAP_MIN_MS)),
        );
      }
    } finally {
      dropClaimInFlight = false;
      claimDropsRequested = false;
    }
  };

  ipcRenderer.on(TWITCH_WORKER_IPC_CHANNELS.SET_PREFS, (_event: IpcRendererEvent, next: unknown) => {
    if (!isPrefs(next)) return;
    prefs = next;
    applyPrefs();
    tryClaimBonus();
  });

  ipcRenderer.on(TWITCH_WORKER_IPC_CHANNELS.COMMAND, (_event: IpcRendererEvent, command: unknown) => {
    const cmd = command as Partial<TwitchWorkerCommand> | null;
    if (cmd?.type === 'CLAIM_DROPS_NOW') {
      claimDropsRequested = true;
      void tryClaimDrops();
    }
  });

  /**
   * Twitch is an SPA: channel switches use pushState, so the preload never
   * reloads. On any URL change, re-apply chat CSS / mute / quality now and again
   * once the new player mounts, and report a fresh heartbeat for the new URL.
   */
  const handleUrlChange = (): boolean => {
    const href = window.location.href;
    if (href === lastHref) return false;
    lastHref = href;
    for (const t of navTimeouts.splice(0)) clearTimeout(t);
    injectTap();
    applyPrefs();
    emitHeartbeat();
    for (const ms of NAV_REAPPLY_DELAYS_MS) {
      navTimeouts.push(
        setTimeout(() => {
          applyPrefs();
          tryClaimBonus();
          scheduleMatureAccept();
        }, ms),
      );
    }
    return true;
  };
  const onHistoryEvent = (): void => {
    handleUrlChange();
  };

  window.addEventListener('popstate', onHistoryEvent);
  window.addEventListener('hashchange', onHistoryEvent);

  const start = (): void => {
    injectTap();
    applyPrefs();
    emitHeartbeat();
    timers.push(
      setInterval(() => {
        // A URL change already emitted a heartbeat for the new page.
        if (!handleUrlChange()) emitHeartbeat();
        scheduleMatureAccept();
      }, HEARTBEAT_INTERVAL_MS),
    );
    timers.push(setInterval(onHistoryEvent, URL_WATCH_INTERVAL_MS));
    timers.push(setInterval(tryClaimBonus, POINTS_CHECK_INTERVAL_MS));
    timers.push(
      setInterval(() => {
        void tryClaimDrops();
      }, DROPS_CHECK_INTERVAL_MS),
    );
  };

  if (document.readyState !== 'loading' && document.body) {
    start();
  } else {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  }

  window.addEventListener(
    'beforeunload',
    () => {
      for (const t of timers.splice(0)) clearInterval(t);
      for (const t of navTimeouts.splice(0)) clearTimeout(t);
    },
    { once: true },
  );
}

startTwitchPreload();
