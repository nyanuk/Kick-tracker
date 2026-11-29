import type { PlaybackHeartbeat, TabCommandMessage } from '../shared/messages.js';
import { sendRuntimeMessage } from './isolatedBridge.js';

const HEARTBEAT_INTERVAL_MS = 15_000;
const AUTO_CLAIM_MIN_DELAY_MS = 15_000;
const AUTO_CLAIM_MAX_DELAY_MS = 45_000;
const ECO_QUALITY_RETRY_DELAY_MS = 1500;
const ECO_QUALITY_MAX_RETRIES = 2;

export const NON_CHANNEL_ROOT_SEGMENTS = new Set([
  'browse',
  'categories',
  'category',
  'dashboard',
  'creator-dashboard',
  'login',
  'register',
  'signup',
  'sign-up',
  'signin',
  'sign-in',
  'auth',
  'oauth',
  'sso',
  'challenge',
  'verify',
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
  'rewards',
  'drops',
  'collectibles',
  'achievements',
  'badges',
  'store',
  'shop',
  'leaderboard',
  'events',
  'api',
  'assets',
  'cdn-cgi',
  '404',
  '500',
  'video',
  'videos',
  'watch',
  'stream',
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

const LIVE_BADGE_TESTID_RE = /^(?:live|stream[-_]?live(?:[-_]?(?:badge|indicator|pill|status|tag))?|live[-_]?(?:badge|indicator|pill|status|tag))$/i;

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      resolve();
    };
    const onAbort = () => {
      clearTimeout(timer);
      finish();
    };
    const timer = setTimeout(finish, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function getCurrentUrl(doc: Document): string {
  return doc.location?.href ?? (typeof window !== 'undefined' ? window.location.href : 'https://kick.com/');
}

function queryAll(root: Pick<Document, 'querySelectorAll'> | Element, selector: string): Element[] {
  try {
    return Array.from(root.querySelectorAll?.(selector) ?? []);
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

function isHiddenDomElement(el: Element, doc: Document, videoExists: boolean): boolean {
  if (el.hasAttribute?.('hidden') || el.getAttribute?.('aria-hidden') === 'true') {
    return true;
  }
  const style = (el as HTMLElement).style;
  if (style && (style.display === 'none' || style.visibility === 'hidden')) {
    return true;
  }
  if (
    videoExists &&
    typeof (doc.documentElement as HTMLElement | null)?.getBoundingClientRect === 'function'
  ) {
    const docRect = (doc.documentElement as HTMLElement).getBoundingClientRect();
    const rect = (el as HTMLElement).getBoundingClientRect?.();
    if (docRect.width > 0 && rect && (rect.width === 0 || rect.height === 0)) {
      return true;
    }
  }
  return false;
}

function hasTurnstileOrChallengeDom(doc: Document, videoExists = false): boolean {
  const selectors =
    'iframe[src*="challenges.cloudflare.com"], iframe[src*="turnstile"], iframe[src*="hcaptcha"], iframe[src*="recaptcha"], .cf-turnstile, .h-captcha, .g-recaptcha, [id*="cf-turnstile"], [data-testid*="turnstile"], [data-testid*="captcha"]';
  for (const match of queryAll(doc, selectors)) {
    if (!isHiddenDomElement(match, doc, videoExists)) {
      return true;
    }
  }

  for (const frame of queryAll(doc, 'iframe')) {
    const src = frame.getAttribute('src') ?? '';
    if (/challenges\.cloudflare\.com|turnstile|hcaptcha|recaptcha|arkoselabs/i.test(src)) {
      if (!isHiddenDomElement(frame, doc, videoExists)) {
        return true;
      }
    }
  }
  return false;
}

function isInsideChatContainer(el: Element): boolean {
  let current: Element | null = el;
  for (let depth = 0; depth < 8 && current; depth++) {
    const testId = (current.getAttribute('data-testid') ?? '').toLowerCase();
    const id = (current.getAttribute('id') ?? '').toLowerCase();
    const cls = (current.getAttribute('class') ?? '').toLowerCase();
    if (
      testId.includes('chat') ||
      id.includes('chatroom') ||
      cls.includes('chatroom')
    ) {
      return true;
    }
    current = current.parentElement;
  }
  return false;
}

function isInsideHeaderOrNav(el: Element): boolean {
  let current: Element | null = el;
  for (let depth = 0; depth < 8 && current; depth++) {
    const tag = current.tagName.toLowerCase();
    const role = (current.getAttribute('role') ?? '').toLowerCase();
    const testId = (current.getAttribute('data-testid') ?? '').toLowerCase();
    if (
      tag === 'header' ||
      tag === 'nav' ||
      role === 'navigation' ||
      testId.includes('header') ||
      testId.includes('navbar') ||
      testId.includes('sidebar')
    ) {
      return true;
    }
    current = current.parentElement;
  }
  return false;
}

const NON_VISIBLE_TEXT_TAGS = new Set(['script', 'style', 'noscript', 'template']);

/**
 * Extract rendered/visible text from an element while excluding `<script>`,
 * `<style>`, `<noscript>`, and `<template>` payloads.
 */
export function extractVisibleElementText(el: Element | null | undefined): string {
  if (!el) return '';
  const innerText = (el as HTMLElement).innerText;
  if (typeof innerText === 'string') {
    return innerText;
  }

  const childNodes = (el as unknown as { childNodes?: ArrayLike<{ nodeType?: number; nodeValue?: string | null }> }).childNodes;
  if (childNodes && childNodes.length > 0) {
    const parts: string[] = [];
    const stack: Array<{
      nodeType?: number;
      nodeValue?: string | null;
      tagName?: string;
      childNodes?: ArrayLike<any>;
    }> = [el as any];
    let visited = 0;
    while (stack.length > 0 && visited < 8_000) {
      const node = stack.pop()!;
      visited += 1;
      if (node.nodeType === 3) {
        const val = typeof node.nodeValue === 'string' ? node.nodeValue.trim() : '';
        if (val) parts.push(val);
        continue;
      }
      const tag = typeof node.tagName === 'string' ? node.tagName.toLowerCase() : '';
      if (tag && NON_VISIBLE_TEXT_TAGS.has(tag)) {
        continue;
      }
      const kids = node.childNodes;
      if (kids && kids.length > 0) {
        for (let i = kids.length - 1; i >= 0; i--) {
          stack.push(kids[i]);
        }
      }
    }
    return parts.join(' ');
  }

  const parts: string[] = [];
  const stack: Element[] = [el];
  let visited = 0;
  while (stack.length > 0 && visited < 4_000) {
    const current = stack.pop()!;
    visited += 1;
    const tag = typeof current.tagName === 'string' ? current.tagName.toLowerCase() : '';
    if (tag && NON_VISIBLE_TEXT_TAGS.has(tag)) {
      continue;
    }
    const children = current.children ? Array.from(current.children) : [];
    if (children.length === 0) {
      const ownText = (current.textContent ?? '').trim();
      if (ownText) {
        parts.push(ownText);
      }
      continue;
    }
    for (let i = children.length - 1; i >= 0; i--) {
      stack.push(children[i]);
    }
  }
  return parts.join(' ');
}

function extractVisibleNonChatText(el: Element | null | undefined): string {
  if (!el) return '';
  if (isInsideChatContainer(el)) return '';
  const children = el.children ? Array.from(el.children) : [];
  if (children.length === 0) {
    return extractVisibleElementText(el);
  }
  const parts: string[] = [];
  for (const child of children) {
    const tag = typeof child.tagName === 'string' ? child.tagName.toLowerCase() : '';
    if (tag && NON_VISIBLE_TEXT_TAGS.has(tag)) continue;
    if (isInsideChatContainer(child)) continue;
    if (child.hasAttribute?.('hidden') || child.getAttribute?.('aria-hidden') === 'true') continue;
    const text = extractVisibleNonChatText(child);
    if (text) parts.push(text);
  }
  return parts.join(' ');
}

function getChallengeCheckBodyText(doc: Document, videoExists: boolean): string {
  // When a video element is mounted, ignore optional login modals/sidebars and
  // inspect only visible dialogs for Cloudflare/CAPTCHA/2FA challenge phrases.
  if (videoExists) {
    const dialogText = queryAll(doc, '[role="dialog"], [aria-modal="true"]')
      .map((dialog) => extractVisibleElementText(dialog))
      .join(' ');
    return CHALLENGE_TEXT_RE.test(dialogText) ||
      /\b(?:enter your verification code|two-factor authentication)\b/i.test(dialogText)
      ? dialogText
      : '';
  }
  return extractVisibleNonChatText(doc.body);
}

function isDocAuthOrChallenge(doc: Document, url: string, videoExists: boolean): boolean {
  return detectAuthOrChallengePage(
    url,
    doc.title ?? '',
    getChallengeCheckBodyText(doc, videoExists),
    hasTurnstileOrChallengeDom(doc, videoExists),
  );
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

function findPlayerLiveIndicator(doc: Document): Element | null {
  const direct = doc.querySelector?.(
    '[data-is-live="true"], [data-testid="live-indicator"], [data-testid="live-badge"], [data-testid="stream-live-badge"], .live-indicator, .live-badge, [class*="live-indicator"], [class*="live-badge"], [aria-label="LIVE"], [aria-label="Live"]',
  );
  if (direct && !isInsideChatContainer(direct)) {
    return direct;
  }

  for (const el of queryAll(doc, '[data-testid*="live"]')) {
    if (isInsideChatContainer(el)) continue;
    const testId = (el.getAttribute('data-testid') ?? '').trim();
    if (!testId || /chat/i.test(testId)) continue;
    if (LIVE_BADGE_TESTID_RE.test(testId)) {
      return el;
    }
  }

  return null;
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

  const isAuthOrChallengePage = isDocAuthOrChallenge(doc, url, videoExists);
  const isVodOrClipUrl = /\/(?:videos?|clips?)\b/i.test(url);

  let isLive = false;
  if (channelSlug !== null && !isAuthOrChallengePage && !isVodOrClipUrl) {
    const offlineEl = doc.querySelector?.(
      '[data-testid*="offline"], [data-is-live="false"]',
    );
    const liveEl = findPlayerLiveIndicator(doc);
    if (offlineEl) {
      isLive = false;
    } else if (liveEl && !/\boffline\b/i.test(liveEl.textContent ?? '')) {
      isLive = true;
    } else if (
      videoExists &&
      !paused &&
      readyState >= 2 &&
      !/\b(?:is currently offline|stream is offline)\b/i.test(extractVisibleElementText(doc.body))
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

function findPlayerContainer(doc: Document): Element | null {
  const video = doc.querySelector?.('video');
  if (!video) return null;

  const docBody = doc.body ?? doc.documentElement;
  let current: Element | null = video.parentElement;
  let fallbackContainer: Element | null = null;

  for (let depth = 0; depth < 6 && current && current !== docBody; depth++) {
    if (isInsideHeaderOrNav(current)) break;
    const hint = [
      current.getAttribute('data-testid') ?? '',
      current.getAttribute('id') ?? '',
      current.getAttribute('class') ?? '',
    ]
      .join(' ')
      .toLowerCase();

    if (
      hint.includes('player') ||
      hint.includes('video-wrapper') ||
      hint.includes('vjs') ||
      hint.includes('plyr') ||
      hint.includes('shaka')
    ) {
      return current;
    }
    fallbackContainer = current;
    current = current.parentElement;
  }

  return fallbackContainer;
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

function scoreQualityButton(el: Element, insidePlayerContainer: boolean): number {
  if (isElementDisabled(el) || isInsideHeaderOrNav(el)) {
    return 0;
  }
  const ariaLabel = el.getAttribute('aria-label') ?? '';
  const testId = el.getAttribute('data-testid') ?? '';
  const text = el.textContent ?? '';
  const combined = `${ariaLabel} ${testId} ${text}`.trim();

  if (/\b(?:video\s+quality|quality)\b/i.test(combined)) {
    return insidePlayerContainer ? 4 : 3;
  }

  if (/\bsettings\b/i.test(combined)) {
    if (insidePlayerContainer) return 2;
    if (/\b(?:player|video)\b/i.test(`${ariaLabel} ${testId}`)) return 1;
  }

  return 0;
}

function findQualityTriggerButton(doc: Document): Element | null {
  const playerContainer = findPlayerContainer(doc);
  let bestEl: Element | null = null;
  let bestScore = 0;

  if (playerContainer) {
    for (const el of queryAll(playerContainer, 'button, [role="button"]')) {
      const score = scoreQualityButton(el, true);
      if (score > bestScore) {
        bestScore = score;
        bestEl = el;
      }
    }
    if (bestEl) return bestEl;
  }

  for (const el of queryAll(doc, 'button, [role="button"]')) {
    const score = scoreQualityButton(el, false);
    if (score > bestScore) {
      bestScore = score;
      bestEl = el;
    }
  }
  return bestEl;
}

function findQualitySubmenuRow(doc: Document): Element | null {
  for (const el of queryAll(doc, 'button, [role="menuitem"], [role="button"], li')) {
    if (isElementDisabled(el) || isInsideHeaderOrNav(el)) continue;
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
    const url = getCurrentUrl(doc);
    for (let attempt = 0; attempt <= ECO_QUALITY_MAX_RETRIES; attempt++) {
      const videoExists = Boolean(doc.querySelector?.('video'));
      if (isDocAuthOrChallenge(doc, url, videoExists)) {
        return false;
      }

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
  const videoExists = Boolean(doc.querySelector?.('video'));
  if (isDocAuthOrChallenge(doc, url, videoExists)) {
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

function findCarouselNextButtons(doc: Document): Element[] {
  const buttons: Element[] = [];
  for (const el of queryAll(doc, 'button, [role="button"]')) {
    if (isElementDisabled(el)) continue;
    const text = (el.textContent ?? '').trim();
    const aria = (el.getAttribute('aria-label') ?? '').trim();
    const testId = (el.getAttribute('data-testid') ?? '').trim();
    if (
      /\b(?:next|right|forward|next slide)\b/i.test(`${aria} ${testId}`) ||
      text === '>' ||
      text === '›' ||
      text === '→'
    ) {
      buttons.push(el);
    }
  }
  return buttons;
}

/**
 * Wait `delayMs`, verify no auth wall / CAPTCHA / unexpected dialog is present,
 * and click a clean ready reward claim control at most once.
 */
export async function runAutoClaimAttempt(
  doc: Document,
  delayMs: number,
  signal?: AbortSignal,
): Promise<{ attempted: boolean; abortedReason?: string }> {
  try {
    if (signal?.aborted) {
      return { attempted: false, abortedReason: 'monitor_stopped' };
    }

    const preReason = detectAutoClaimAbortReason(doc);
    if (preReason) {
      return { attempted: false, abortedReason: preReason };
    }

    if (delayMs > 0) {
      await sleep(delayMs, signal);
    }
    if (signal?.aborted) {
      return { attempted: false, abortedReason: 'monitor_stopped' };
    }

    const postReason = detectAutoClaimAbortReason(doc);
    if (postReason) {
      return { attempted: false, abortedReason: postReason };
    }

    let totalClaimed = 0;

    let claimBtn = findEnabledClaimButton(doc);
    if (!claimBtn) {
      const trigger = findRewardsPanelTrigger(doc);
      if (trigger) {
        clickElement(trigger);
        await sleep(300, signal);
        if (signal?.aborted) {
          return { attempted: false, abortedReason: 'monitor_stopped' };
        }
        const postOpenReason = detectAutoClaimAbortReason(doc);
        if (postOpenReason) {
          return { attempted: false, abortedReason: postOpenReason };
        }
        claimBtn = findEnabledClaimButton(doc);
      }
    }

    if (claimBtn) {
      const finalReason = detectAutoClaimAbortReason(doc);
      if (finalReason) {
        return { attempted: false, abortedReason: finalReason };
      }
      clickElement(claimBtn);
      totalClaimed += 1;
      await sleep(350, signal);
    }

    // Check remaining carousel slides for additional ready cases (e.g. Sunset Reward Case & Daily Reward)
    const nextButtons = findCarouselNextButtons(doc);
    for (const nextBtn of nextButtons.slice(0, 3)) {
      if (signal?.aborted) break;
      const abortCheck = detectAutoClaimAbortReason(doc);
      if (abortCheck) break;

      clickElement(nextBtn);
      await sleep(300, signal);
      if (signal?.aborted) break;

      const nextClaimBtn = findEnabledClaimButton(doc);
      if (nextClaimBtn) {
        const slideAbortReason = detectAutoClaimAbortReason(doc);
        if (slideAbortReason) break;
        clickElement(nextClaimBtn);
        totalClaimed += 1;
        await sleep(350, signal);
      }
    }

    if (totalClaimed > 0) {
      return { attempted: true };
    }

    return { attempted: false, abortedReason: 'claim_button_not_found' };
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
  const abortController = typeof AbortController === 'function' ? new AbortController() : null;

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

          void runAutoClaimAttempt(doc, delayMs, abortController?.signal)
            .then((result) => {
              if (stopped || abortController?.signal.aborted) return;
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
    abortController?.abort();
    clearInterval(heartbeatTimer);
    if (onMessageApi && typeof onMessageApi.removeListener === 'function') {
      onMessageApi.removeListener(handleRuntimeMessage);
    }
  };
}
