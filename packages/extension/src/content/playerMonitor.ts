import type { PlaybackHeartbeat, TabCommandMessage } from '../shared/messages.js';
import { sendRuntimeMessage } from './isolatedBridge.js';

const HEARTBEAT_INTERVAL_MS = 15_000;
const AUTO_CLAIM_MIN_DELAY_MS = 15_000;
const AUTO_CLAIM_MAX_DELAY_MS = 45_000;
const ECO_QUALITY_RETRY_DELAY_MS = 1500;
const ECO_QUALITY_MAX_RETRIES = 2;

const NON_CHANNEL_ROOT_SEGMENTS = new Set([
  'browse',
  'categories',
  'category',
  'dashboard',
  'login',
  'register',
  'signup',
  'sign-up',
  'auth',
  'oauth',
  'sso',
  'settings',
  'account',
  'profile',
  'subscriptions',
  'wallet',
  'transactions',
  'following',
  'followed',
  'clips',
  'search',
  'terms',
  'privacy',
  'dmca',
  'community-guidelines',
  'help',
  'support',
  'about',
  'download',
  'mobile',
  'apps',
  'creators',
  'partner',
  'verification',
  'api',
  'assets',
  'cdn-cgi',
  '404',
  '500',
  'video',
  'videos',
  'watch',
  'notifications',
  'messages',
  'logout',
]);

const AUTH_ROUTE_RE =
  /^\/(?:login|auth|signin|sign-in|signup|sign-up|register|oauth|sso|challenge|verify|cdn-cgi\/challenge)(?:\/|$)/i;

const CHALLENGE_TEXT_RE =
  /\b(?:just a moment|verify you are human|cloudflare|attention required|checking your browser|checking if the site connection is secure|enable javascript and cookies to continue|cf-turnstile|h-?captcha|g-?recaptcha)\b/i;

const LOGIN_WALL_TEXT_RE =
  /\b(?:log\s*in\s+to\s+(?:your\s+)?(?:kick\s+)?account|sign\s*in\s+to\s+continue|enter your verification code|two-factor authentication)\b/i;

const UNEXPECTED_VERIFICATION_DIALOG_RE =
  /\b(?:captcha|verify you are human|security (?:check|verification)|verification required|confirm you(?:'| a)re human|bot check|something went wrong|error occurred|failed to claim|account suspended)\b/i;

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getCurrentUrl(doc: Document): string {
  return doc.location?.href ?? (typeof window !== 'undefined' ? window.location.href : 'https://kick.com/');
}

function queryAll(doc: Document, selector: string): Element[] {
  try {
    return Array.from(doc.querySelectorAll?.(selector) ?? []);
  } catch {
    return [];
  }
}

function isElementDisabled(el: Element): boolean {
  return (
    (el as HTMLButtonElement).disabled === true ||
    el.getAttribute('aria-disabled') === 'true'
  );
}

function clickElement(el: Element): void {
  const clickable = el as HTMLElement;
  if (typeof clickable.click === 'function') {
    clickable.click();
  }
}

function hasTurnstileOrChallengeDom(doc: Document): boolean {
  const directMatch = doc.querySelector?.(
    'iframe[src*="challenges.cloudflare.com"], iframe[src*="turnstile"], iframe[src*="hcaptcha"], iframe[src*="recaptcha"], .cf-turnstile, .h-captcha, .g-recaptcha, [id*="cf-turnstile"], [data-testid*="turnstile"], [data-testid*="captcha"]',
  );
  if (directMatch) return true;

  for (const frame of queryAll(doc, 'iframe')) {
    const src = frame.getAttribute('src') ?? '';
    if (/challenges\.cloudflare\.com|turnstile|hcaptcha|recaptcha|arkoselabs/i.test(src)) {
      return true;
    }
  }
  return false;
}

/**
 * Extract a normalized Kick channel slug from a Kick.com URL, or `null` for
 * root, browse, categories, dashboard, auth, and non-Kick URLs.
 */
export function extractChannelSlugFromUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    if (host !== 'kick.com' && host !== 'www.kick.com') {
      return null;
    }
    const segments = parsed.pathname.split('/').filter(Boolean);
    if (segments.length === 0) {
      return null;
    }
    const first = segments[0].toLowerCase();
    if (NON_CHANNEL_ROOT_SEGMENTS.has(first)) {
      return null;
    }
    return /^[a-z0-9_-]{1,64}$/.test(first) ? first : null;
  } catch {
    return null;
  }
}

/**
 * Detect login walls, Cloudflare/Turnstile challenges, and human-verification prompts.
 */
export function detectAuthOrChallengePage(
  url: string,
  title: string,
  bodyText: string,
  hasTurnstileFrame: boolean,
): boolean {
  if (hasTurnstileFrame) return true;

  try {
    const pathname = new URL(url, 'https://kick.com').pathname;
    if (AUTH_ROUTE_RE.test(pathname)) {
      return true;
    }
  } catch {
    // Ignore invalid URL parse and continue checking title/body.
  }

  if (CHALLENGE_TEXT_RE.test(title) || /^(?:log\s*in|sign\s*in)\b/i.test(title.trim())) {
    return true;
  }

  if (CHALLENGE_TEXT_RE.test(bodyText) || LOGIN_WALL_TEXT_RE.test(bodyText)) {
    return true;
  }

  return false;
}

/**
 * Read current video playback metrics, channel slug, live flag, and auth/challenge
 * status from the page DOM.
 */
export function readVideoHeartbeat(
  doc: Document,
  url: string,
): Omit<PlaybackHeartbeat, 'at'> {
  const channelSlug = extractChannelSlugFromUrl(url);
  const title = doc.title ?? '';
  const bodyText = doc.body?.textContent ?? '';
  const isAuthOrChallengePage = detectAuthOrChallengePage(
    url,
    title,
    bodyText,
    hasTurnstileOrChallengeDom(doc),
  );

  const video = doc.querySelector?.('video') as HTMLVideoElement | null;
  const videoExists = Boolean(video);
  const paused = video ? Boolean(video.paused) : true;
  const currentTime =
    video && typeof video.currentTime === 'number' && Number.isFinite(video.currentTime)
      ? video.currentTime
      : 0;
  const readyState =
    video && typeof video.readyState === 'number' && Number.isFinite(video.readyState)
      ? video.readyState
      : 0;

  let isLive = false;
  if (channelSlug !== null && !isAuthOrChallengePage) {
    const offlineEl = doc.querySelector?.(
      '[data-testid*="offline"], [data-is-live="false"]',
    );
    const liveEl = doc.querySelector?.(
      '[data-testid*="live"], [data-is-live="true"], .live-indicator, .live-badge, [class*="live-indicator"], [class*="live-badge"], [aria-label="LIVE"], [aria-label="Live"]',
    );
    if (offlineEl) {
      isLive = false;
    } else if (liveEl && !/\boffline\b/i.test(liveEl.textContent ?? '')) {
      isLive = true;
    } else if (
      videoExists &&
      !paused &&
      readyState >= 2 &&
      !/\/(?:videos?|clips?)\b/i.test(url) &&
      !/\b(?:is currently offline|stream is offline)\b/i.test(bodyText)
    ) {
      isLive = true;
    }
  }

  return {
    channelSlug,
    videoExists,
    paused,
    currentTime,
    readyState,
    isLive,
    isAuthOrChallengePage,
  };
}

function findLowestQualityOption(doc: Document): Element | null {
  const candidates: Array<{ el: Element; height: number }> = [];
  for (const el of queryAll(doc, 'button, [role="menuitem"], [role="menuitemradio"], [role="option"], li')) {
    if (isElementDisabled(el)) continue;
    const label = (el.textContent ?? '').trim();
    const match = /^(\d{3,4})p(?:\d{2})?(?:\s*\(.*\))?$/i.exec(label);
    if (!match) continue;
    const height = Number.parseInt(match[1], 10);
    if (Number.isFinite(height) && height > 0) {
      candidates.push({ el, height });
    }
  }
  candidates.sort((a, b) => a.height - b.height);
  return candidates[0]?.el ?? null;
}

function findQualityTriggerButton(doc: Document): Element | null {
  for (const el of queryAll(doc, 'button, [role="button"]')) {
    if (isElementDisabled(el)) continue;
    const combined = [
      el.getAttribute('aria-label') ?? '',
      el.getAttribute('data-testid') ?? '',
      el.textContent ?? '',
    ]
      .join(' ')
      .trim();
    if (/\b(?:video\s+quality|quality|settings)\b/i.test(combined)) {
      return el;
    }
  }
  return null;
}

function findQualitySubmenuRow(doc: Document): Element | null {
  for (const el of queryAll(doc, 'button, [role="menuitem"], [role="button"], li')) {
    if (isElementDisabled(el)) continue;
    const label = (el.textContent ?? '').trim();
    if (/^quality\b/i.test(label)) {
      return el;
    }
  }
  return null;
}

/**
 * Attempt to open Kick's player quality menu and select the lowest numeric
 * resolution preset (e.g. `160p`), retrying lazily up to 2 times without throwing.
 */
export async function applyEcoLowestQuality(
  doc: Document,
  retryDelayMs = ECO_QUALITY_RETRY_DELAY_MS,
): Promise<boolean> {
  try {
    for (let attempt = 0; attempt <= ECO_QUALITY_MAX_RETRIES; attempt++) {
      let lowest = findLowestQualityOption(doc);

      if (!lowest) {
        const trigger = findQualityTriggerButton(doc);
        if (trigger) {
          clickElement(trigger);
          lowest = findLowestQualityOption(doc);
        }
      }

      if (!lowest) {
        const submenu = findQualitySubmenuRow(doc);
        if (submenu) {
          clickElement(submenu);
          lowest = findLowestQualityOption(doc);
        }
      }

      if (lowest) {
        const alreadySelected =
          lowest.getAttribute('aria-checked') === 'true' ||
          lowest.getAttribute('aria-selected') === 'true' ||
          lowest.getAttribute('data-selected') === 'true';
        if (!alreadySelected) {
          clickElement(lowest);
        }
        return true;
      }

      if (attempt < ECO_QUALITY_MAX_RETRIES) {
        await sleep(retryDelayMs);
      }
    }
    return false;
  } catch {
    return false;
  }
}

function detectAutoClaimAbortReason(doc: Document): string | null {
  const url = getCurrentUrl(doc);
  const title = doc.title ?? '';
  const bodyText = doc.body?.textContent ?? '';
  if (detectAuthOrChallengePage(url, title, bodyText, hasTurnstileOrChallengeDom(doc))) {
    return 'auth_or_challenge_detected';
  }

  for (const dialog of queryAll(doc, '[role="dialog"], [aria-modal="true"]')) {
    const dialogText = dialog.textContent ?? '';
    if (UNEXPECTED_VERIFICATION_DIALOG_RE.test(dialogText)) {
      return 'unexpected_verification_or_captcha';
    }
  }

  return null;
}

function findEnabledClaimButton(doc: Document): Element | null {
  for (const el of queryAll(doc, 'button, [role="button"]')) {
    if (isElementDisabled(el)) continue;
    const text = (el.textContent ?? '').trim();
    const aria = (el.getAttribute('aria-label') ?? '').trim();
    const testId = (el.getAttribute('data-testid') ?? '').trim();
    if (/^claim your rewards$/i.test(text)) continue;

    if (
      /claim.*reward|claim.*case|open.*case/i.test(testId) ||
      /\b(?:claim(?:\s+(?:reward|case|daily|now))?|open\s+(?:case|reward|daily))\b/i.test(
        `${text} ${aria}`,
      )
    ) {
      return el;
    }
  }
  return null;
}

function findRewardsPanelTrigger(doc: Document): Element | null {
  for (const el of queryAll(doc, 'button, [role="button"]')) {
    if (isElementDisabled(el)) continue;
    const combined = [
      el.textContent ?? '',
      el.getAttribute('aria-label') ?? '',
      el.getAttribute('data-testid') ?? '',
    ].join(' ');
    if (/\b(?:rewards|claim your rewards)\b/i.test(combined)) {
      return el;
    }
  }
  return null;
}

/**
 * Wait `delayMs`, verify no auth wall / CAPTCHA / unexpected dialog is present,
 * and click a clean ready reward claim control at most once.
 */
export async function runAutoClaimAttempt(
  doc: Document,
  delayMs: number,
): Promise<{ attempted: boolean; abortedReason?: string }> {
  try {
    const preReason = detectAutoClaimAbortReason(doc);
    if (preReason) {
      return { attempted: false, abortedReason: preReason };
    }

    if (delayMs > 0) {
      await sleep(delayMs);
    }

    const postReason = detectAutoClaimAbortReason(doc);
    if (postReason) {
      return { attempted: false, abortedReason: postReason };
    }

    let claimBtn = findEnabledClaimButton(doc);
    if (!claimBtn) {
      const trigger = findRewardsPanelTrigger(doc);
      if (trigger) {
        clickElement(trigger);
        if (delayMs > 0) {
          await sleep(300);
        }
        const postOpenReason = detectAutoClaimAbortReason(doc);
        if (postOpenReason) {
          return { attempted: false, abortedReason: postOpenReason };
        }
        claimBtn = findEnabledClaimButton(doc);
      }
    }

    if (!claimBtn) {
      return { attempted: false, abortedReason: 'claim_button_not_found' };
    }

    const finalReason = detectAutoClaimAbortReason(doc);
    if (finalReason) {
      return { attempted: false, abortedReason: finalReason };
    }

    clickElement(claimBtn);
    return { attempted: true };
  } catch {
    return { attempted: false, abortedReason: 'auto_claim_dom_error' };
  }
}

function performSoftPlayRecover(doc: Document): void {
  const hb = readVideoHeartbeat(doc, getCurrentUrl(doc));
  if (hb.isAuthOrChallengePage) {
    return;
  }

  for (const el of queryAll(doc, 'button, [role="button"]')) {
    if (isElementDisabled(el)) continue;
    const text = (el.textContent ?? '').trim();
    if (/^(?:start watching|i am 18\+|accept|continue watching)$/i.test(text)) {
      clickElement(el);
      break;
    }
  }

  const video = doc.querySelector?.('video') as HTMLVideoElement | null;
  if (video && typeof video.play === 'function') {
    try {
      const playResult = video.play() as unknown;
      if (
        playResult !== null &&
        typeof playResult === 'object' &&
        'catch' in playResult &&
        typeof (playResult as Promise<unknown>).catch === 'function'
      ) {
        void (playResult as Promise<unknown>).catch(() => {});
      }
    } catch {
      // Ignore autoplay restriction errors silently.
    }
  }
}

function isTabCommandMessage(value: unknown): value is TabCommandMessage {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const type = (value as { type?: unknown }).type;
  return (
    type === 'SOFT_PLAY_RECOVER' ||
    type === 'APPLY_ECO_QUALITY' ||
    type === 'TRIGGER_AUTO_CLAIM'
  );
}

/**
 * Start the 15-second playback heartbeat emitter and handle background Keeper
 * tab commands (`SOFT_PLAY_RECOVER`, `APPLY_ECO_QUALITY`, `TRIGGER_AUTO_CLAIM`).
 */
export function startPlayerMonitor(doc: Document): () => void {
  let stopped = false;
  let autoClaimInFlight = false;

  const emitHeartbeat = (): void => {
    if (stopped) return;
    const hb = readVideoHeartbeat(doc, getCurrentUrl(doc));
    sendRuntimeMessage({
      type: 'PLAYBACK_HEARTBEAT',
      heartbeat: {
        ...hb,
        at: new Date().toISOString(),
      },
    });
  };

  const handleRuntimeMessage = (
    message: unknown,
    _sender: chrome.runtime.MessageSender,
    sendResponse: (response?: unknown) => void,
  ): void => {
    if (stopped || !isTabCommandMessage(message)) {
      return;
    }

    switch (message.type) {
      case 'SOFT_PLAY_RECOVER': {
        performSoftPlayRecover(doc);
        sendResponse?.({ ok: true });
        break;
      }
      case 'APPLY_ECO_QUALITY': {
        void applyEcoLowestQuality(doc);
        sendResponse?.({ ok: true });
        break;
      }
      case 'TRIGGER_AUTO_CLAIM': {
        if (!autoClaimInFlight && typeof message.cycleKey === 'string' && message.cycleKey) {
          autoClaimInFlight = true;
          const delayMs =
            AUTO_CLAIM_MIN_DELAY_MS +
            Math.floor(Math.random() * (AUTO_CLAIM_MAX_DELAY_MS - AUTO_CLAIM_MIN_DELAY_MS + 1));

          void runAutoClaimAttempt(doc, delayMs)
            .then((result) => {
              if (stopped) return;
              sendRuntimeMessage({
                type: 'AUTO_CLAIM_RESULT',
                attempted: result.attempted,
                cycleKey: message.cycleKey,
                ...(result.abortedReason ? { abortedReason: result.abortedReason } : {}),
              });
            })
            .finally(() => {
              autoClaimInFlight = false;
            });
        }
        sendResponse?.({ ok: true });
        break;
      }
    }
  };

  emitHeartbeat();
  const heartbeatTimer = setInterval(emitHeartbeat, HEARTBEAT_INTERVAL_MS);

  const onMessageApi = globalThis.chrome?.runtime?.onMessage;
  if (onMessageApi && typeof onMessageApi.addListener === 'function') {
    onMessageApi.addListener(handleRuntimeMessage);
  }

  return () => {
    if (stopped) return;
    stopped = true;
    clearInterval(heartbeatTimer);
    if (onMessageApi && typeof onMessageApi.removeListener === 'function') {
      onMessageApi.removeListener(handleRuntimeMessage);
    }
  };
}
