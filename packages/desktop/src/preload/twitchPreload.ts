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
const POINTS_RECLAIM_COOLDOWN_MS = 15_000;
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

const BONUS_SELECTORS: readonly string[] = [
  '[aria-label="Claim Bonus"]',
  '.claimable-bonus__icon',
  'button[aria-label*="Claim Bonus" i]',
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

function queryAll(root: ParentNode, selector: string): Element[] {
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
export function findTwitchBonusClaimButton(doc: Document): HTMLElement | null {
  for (const selector of BONUS_SELECTORS) {
    for (const match of queryAll(doc, selector)) {
      const target = (match.closest('button') ?? match) as HTMLElement;
      if (!isDisabled(target)) return target;
    }
  }
  return null;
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

/** Add/remove the chat/sidebar suppression stylesheet. */
export function applyTwitchChatSuppressionCss(doc: Document, enabled: boolean): void {
  const existing = doc.getElementById(CHAT_STYLE_ELEMENT_ID);
  if (!enabled) {
    existing?.remove();
    return;
  }
  if (existing) return;
  const style = doc.createElement('style');
  style.id = CHAT_STYLE_ELEMENT_ID;
  style.textContent = TWITCH_CHAT_SUPPRESSION_CSS;
  (doc.head ?? doc.documentElement)?.appendChild(style);
}

/**
 * Persist Twitch player preferences in localStorage (read by the player on its
 * next init): muted state and 160p quality when eco mode is on.
 */
export function applyTwitchPlayerPreferences(
  storage: Pick<Storage, 'getItem' | 'setItem'>,
  prefs: Pick<TwitchWorkerPrefs, 'muted' | 'ecoMode160p'>,
): void {
  try {
    storage.setItem('video-muted', JSON.stringify({ default: prefs.muted }));
    if (prefs.ecoMode160p) {
      storage.setItem('video-quality', JSON.stringify({ default: '160p30' }));
    }
  } catch {
    // Storage may be unavailable on error/challenge pages.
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
  let lastBonusClaimAt = 0;
  let dropClaimInFlight = false;
  let claimDropsRequested = false;
  const timers: Array<ReturnType<typeof setInterval>> = [];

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
    applyTwitchPlayerPreferences(window.localStorage, prefs);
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
    if (Date.now() - lastBonusClaimAt < POINTS_RECLAIM_COOLDOWN_MS) return;
    const button = findTwitchBonusClaimButton(document);
    if (!button) return;
    lastBonusClaimAt = Date.now();
    button.click();
    const msg: TwitchPointsClaimedPayload = {
      channelSlug: extractTwitchChannelSlugFromUrl(window.location.href),
      at: new Date().toISOString(),
    };
    ipcRenderer.send(TWITCH_WORKER_IPC_CHANNELS.POINTS_CLAIMED, msg);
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

  const start = (): void => {
    injectTap();
    applyPrefs();
    emitHeartbeat();
    timers.push(setInterval(emitHeartbeat, HEARTBEAT_INTERVAL_MS));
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
    },
    { once: true },
  );
}

startTwitchPreload();
