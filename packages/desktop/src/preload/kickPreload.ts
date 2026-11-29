import { ipcRenderer, webFrame, type IpcRendererEvent } from 'electron';
import {
  sanitizeDebugPayload,
  type DomProfileSnapshot,
  type DomRewardsModalSnapshot,
} from '@kick-tracker/core';
import { CHAT_SUPPRESSION_CSS } from '../main/resourceFilter.js';
import type {
  DesktopAutoClaimResult,
  DesktopPlaybackHeartbeat,
  DesktopWorkerCommand,
} from '../main/desktopKeeper.js';
import { WORKER_IPC_CHANNELS } from '../shared/workerIpc.js';

const KICK_ORIGIN = 'https://kick.com';
const HEARTBEAT_INTERVAL_MS = 15_000;
const AUTO_CLAIM_MIN_DELAY_MS = 15_000;
const AUTO_CLAIM_MAX_DELAY_MS = 45_000;
const ECO_QUALITY_RETRY_DELAY_MS = 1_500;
const ECO_QUALITY_MAX_RETRIES = 2;
const DOM_THROTTLE_MS = 300;
const MAX_WALK_NODES = 3_000;
const CHAT_STYLE_ELEMENT_ID = 'kick-tracker-chat-suppression';

const NON_CHANNEL_ROOT_SEGMENTS = new Set([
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
const LIVE_BADGE_TESTID_RE =
  /^(?:live|stream[-_]?live(?:[-_]?(?:badge|indicator|pill|status|tag))?|live[-_]?(?:badge|indicator|pill|status|tag))$/i;

const PROGRESS_LINE_RE = /(\d+(?:\.\d+)?)\s*%\s*towards\s*(?:Lvl|Level)\s*(\d+)/i;
const RESET_FOOTER_RE =
  /(?:[A-Za-z0-9 ]+\s+)?resets\s+at\s+[A-Za-z]{3,9}\s+\d{1,2},?\s+\d{1,2}:\d{2}\s*(?:AM|PM)\b/i;
const BONUS_WATCH_RE =
  /\+\s*\d+(?:\.\d+)?\s*[mh](?:in(?:utes?)?|ours?|rs?)?\s+watch\s+time(?:\s+to\s+(?:Lvl|Level)\s+\d+)?/i;
const OUTCOME_HEADING_RE =
  /(?:you already have this reward!?|new reward unlocked!?|already owned|reward unlocked)/i;
const SUBTITLE_WATCH_RE = /(?:watch\s+any\s+stream\s+for\s+\d+|to\s+unlock\s+a\b)/i;
const ITEM_TYPE_RE = /^(?:EMOTE|BADGE|COLLECTIBLE|PRIZE|XP)$/i;
const REWARDS_MODAL_SIGNAL_RE =
  /(?:claim your rewards|daily reward|reward case|you already have this reward|new reward unlocked|watch\s+time\s+to\s+(?:lvl|level)|resets\s+at\s+[a-z]{3,9}\s+\d{1,2})/i;

const EXPLICIT_CHANNEL_LINK_LABELS = new Set([
  'channel',
  'view your channel',
  'my channel',
  'view channel',
]);

const NON_USERNAME_LABELS = new Set([
  'channel',
  'view your channel',
  'my channel',
  'view channel',
  'creator dashboard',
  'subscriptions',
  'settings',
  'log out',
  'sign out',
  'dark mode',
  'light mode',
  'rewards',
  'claim your rewards',
  'daily reward',
  'drops',
  'collectibles',
  'achievements',
  'stream',
  'support',
]);

interface MainWorldTapMessage {
  type: 'KICK_TRACKER_TAP';
  kind: 'progression' | 'rewards' | 'channels';
  endpointPath: string;
  payload: unknown;
  capturedAt: string;
}

/**
 * Self-contained passive main-world fetch tap script injected via `webFrame.executeJavaScript`.
 * Mirrors `packages/extension/src/content/mainWorldTap.ts` without touching page fetch timing.
 */
function buildMainWorldTapScript(): string {
  return `(() => {
    const win = window;
    if (win.__kickTrackerTapInstalled) return;
    if (typeof win.fetch !== 'function') return;
    win.__kickTrackerTapInstalled = true;

    const KICK_ORIGIN = 'https://kick.com';
    const MAX_SANITIZE_DEPTH = 20;
    const SENSITIVE_KEY_PATTERN = /(authorization|cookie|set[-_]?cookie|csrf|xsrf|token|e[-_]?mail|password|passwd|secret|billing|iban|ssn|cvv|cvc|payment|stripe|paypal|(?:^|[_-])card(?:[_-]|number|holder|exp|last4|brand|$))/i;
    const PROGRESSION_LEVEL_KEYS = ['level', 'current_level', 'currentLevel', 'next_level', 'nextLevel'];
    const PROGRESSION_XP_KEYS = ['progress_xp', 'progressXp', 'current_xp', 'currentXp', 'xp_in_level', 'xp_to_next_level', 'xpToNextLevel', 'remaining_xp', 'remainingXp', 'needed_xp', 'total_xp', 'totalXp', 'percent_to_next_level', 'percentToNextLevel', 'progress_percent', 'progressPercent', 'percentage'];
    const REWARD_UNPACK_KEYS = ['item_name', 'itemName', 'reward_name', 'rewardName', 'unpack_id', 'reward_id', 'bonus_watch_minutes', 'bonusWatchMinutes', 'watch_bonus_minutes', 'bonus_minutes'];
    const STREAK_AND_CASE_KEYS = ['current_streak', 'streak_days', 'currentStreakDays', 'current_streak_days', 'freeze_count', 'freezes', 'streak_freezes', 'freezeCount', 'daily_reset_at', 'dailyResetAtIso', 'reset_at', 'resets_at', 'watch_case_name', 'watchCaseName', 'watch_case_progress_minutes', 'watchCaseProgressMinutes', 'watch_progress_minutes', 'watch_case_target_minutes', 'watchCaseTargetMinutes', 'daily_reward', 'dailyReward', 'watch_case', 'watchCase', 'case_type', 'caseType', 'case_name', 'caseName', 'case_title', 'caseTitle'];

    function isRecord(v) {
      return typeof v === 'object' && v !== null && !Array.isArray(v);
    }
    function hasFiniteNumericField(obj, keys) {
      for (const k of keys) {
        const val = obj[k];
        if (typeof val === 'number' && Number.isFinite(val)) return true;
        if (typeof val === 'string' && val.trim() !== '' && Number.isFinite(Number(val))) return true;
      }
      return false;
    }
    function hasAnyDefinedKey(obj, keys) {
      return keys.some((k) => obj[k] !== undefined && obj[k] !== null);
    }
    function isSensitiveKey(key) {
      const normalized = key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
      return SENSITIVE_KEY_PATTERN.test(normalized);
    }
    function sanitizeNode(value, seen, depth) {
      if (value === null || value === undefined) return value;
      if (typeof value === 'string') return /^Bearer\\s+\\S+/i.test(value.trim()) ? '[REDACTED]' : value;
      if (typeof value === 'number' || typeof value === 'boolean') return value;
      if (typeof value !== 'object') return String(value);
      if (depth >= MAX_SANITIZE_DEPTH) return '[TRUNCATED]';
      if (seen.has(value)) return '[CIRCULAR]';
      seen.add(value);
      if (Array.isArray(value)) return value.map((item) => sanitizeNode(item, seen, depth + 1));
      const out = {};
      for (const [key, entry] of Object.entries(value)) {
        if (key === '__proto__' || key === 'constructor' || key === 'prototype' || isSensitiveKey(key)) continue;
        out[key] = sanitizeNode(entry, seen, depth + 1);
      }
      return out;
    }
    function collectCandidates(root) {
      const candidates = [root];
      const nestedKeys = ['data', 'user', 'gamification', 'progress', 'profile', 'xp', 'streak', 'reward', 'unpack'];
      for (const k of nestedKeys) {
        if (isRecord(root[k])) candidates.push(root[k]);
      }
      if (isRecord(root.data)) {
        for (const k of nestedKeys) {
          if (k !== 'data' && isRecord(root.data[k])) candidates.push(root.data[k]);
        }
      }
      return candidates;
    }
    function hasChannelShape(item, endpointIsFollowed) {
      if (!isRecord(item)) return false;
      const source = isRecord(item.channel) ? item.channel : item;
      const hasSlug = typeof source.slug === 'string' || typeof source.channel_slug === 'string' || typeof source.channelSlug === 'string' || typeof item.slug === 'string';
      if (!hasSlug) return false;
      return endpointIsFollowed || 'livestream' in source || 'livestream' in item || 'is_live' in source || 'isLive' in source || 'viewer_count' in source || 'viewerCount' in source;
    }
    function matchesChannelsSignature(raw, endpointPath) {
      const endpointIsFollowed = /follow/i.test(endpointPath);
      if (Array.isArray(raw)) return raw.some((item) => hasChannelShape(item, endpointIsFollowed));
      if (!isRecord(raw)) return false;
      if (hasChannelShape(raw, endpointIsFollowed) || hasChannelShape(raw.data, endpointIsFollowed)) return true;
      const arrayKeys = ['data', 'channels', 'followed', 'livestreams', 'results', 'items'];
      for (const k of arrayKeys) {
        if (Array.isArray(raw[k]) && raw[k].some((item) => hasChannelShape(item, endpointIsFollowed))) return true;
        if (isRecord(raw.data) && Array.isArray(raw.data[k]) && raw.data[k].some((item) => hasChannelShape(item, endpointIsFollowed))) return true;
      }
      return false;
    }
    function isAllowedApiHost(hostname) {
      if (typeof hostname !== 'string') return false;
      const lower = hostname.toLowerCase();
      return lower === 'kick.com' || lower === 'www.kick.com' || lower === 'web.kick.com';
    }
    function classifyPayload(raw, endpointPath) {
      if (raw === null || typeof raw !== 'object') return null;
      if (/\\/(?:api\\/)?v\\d+\\/(?:gamification\\/(?:user\\/level|streak|challenges|collectibles)|rewards(?:\\/boxed)?|drops\\/(?:campaigns|progress))|\\/(?:collectibles|inventory)\\b/i.test(endpointPath)) {
        return endpointPath.includes('user/level') ? 'progression' : 'rewards';
      }
      if (isRecord(raw)) {
        const candidates = collectCandidates(raw);
        const hasRewardUnpack = candidates.some((obj) => hasAnyDefinedKey(obj, REWARD_UNPACK_KEYS) || (isRecord(obj.item) && (typeof obj.item.name === 'string' || typeof obj.item.title === 'string') && (hasAnyDefinedKey(obj, ['rarity', 'rarity_tier', 'case_type', 'case_name']) || /(reward|unpack|case)/i.test(endpointPath))));
        if (hasRewardUnpack) return 'rewards';
        const hasProgression = candidates.some((obj) => hasFiniteNumericField(obj, PROGRESSION_LEVEL_KEYS) && hasFiniteNumericField(obj, PROGRESSION_XP_KEYS));
        if (hasProgression) return 'progression';
        const hasStreakOrCase = candidates.some((obj) => hasAnyDefinedKey(obj, STREAK_AND_CASE_KEYS));
        if (hasStreakOrCase) return 'rewards';
      }
      if (matchesChannelsSignature(raw, endpointPath)) return 'channels';
      return null;
    }
    function resolveUrl(input, baseHref) {
      try {
        const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : typeof input?.url === 'string' ? input.url : '';
        return raw ? new URL(raw, baseHref) : null;
      } catch {
        return null;
      }
    }
    async function inspectResponse(input, response) {
      try {
        if (win.location?.origin !== KICK_ORIGIN) return;
        if (response.ok === false) return;
        const contentType = response.headers?.get?.('content-type') ?? '';
        if (!/application\\/(?:[\\w.+-]+\\+)?json/i.test(contentType)) return;
        const baseHref = win.location?.href ?? KICK_ORIGIN + '/';
        const reqUrl = resolveUrl(input, baseHref);
        const respUrl = typeof response.url === 'string' && response.url.length > 0 ? resolveUrl(response.url, baseHref) : reqUrl;
        const targetUrl = respUrl ?? reqUrl;
        if (!targetUrl || targetUrl.protocol !== 'https:' || !isAllowedApiHost(targetUrl.hostname)) return;
        const json = await response.clone().json();
        const kind = classifyPayload(json, targetUrl.pathname);
        if (!kind) return;
        win.postMessage({
          type: 'KICK_TRACKER_TAP',
          kind,
          endpointPath: targetUrl.pathname,
          payload: sanitizeNode(json, new WeakSet(), 0),
          capturedAt: new Date().toISOString(),
        }, KICK_ORIGIN);
      } catch {}
    }

    const originalFetch = win.fetch;
    win.fetch = function kickTrackerPatchedFetch(input, init) {
      const fetchPromise = originalFetch.call(this ?? win, input, init);
      void fetchPromise.then((res) => inspectResponse(input, res)).catch(() => {});
      return fetchPromise;
    };
  })();`;
}

function isValidTapMessage(data: unknown): data is MainWorldTapMessage {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    return false;
  }
  const candidate = data as Partial<MainWorldTapMessage>;
  return (
    candidate.type === 'KICK_TRACKER_TAP' &&
    typeof candidate.endpointPath === 'string' &&
    candidate.endpointPath.length > 0 &&
    typeof candidate.capturedAt === 'string' &&
    candidate.capturedAt.length > 0 &&
    'payload' in candidate &&
    candidate.payload !== undefined
  );
}

type NodeTextReader = (el: Element | null | undefined) => string;

function createNodeTextReader(): NodeTextReader {
  const cache = new WeakMap<Element, string>();
  const read: NodeTextReader = (el) => {
    if (!el) return '';
    const cached = cache.get(el);
    if (cached !== undefined) return cached;

    const direct = (el.textContent ?? '').trim();
    const children = el.children ? Array.from(el.children) : [];
    let result: string;
    if (children.length === 0) {
      result = direct;
    } else {
      const childTexts = children.map((child) => read(child)).filter((s) => s.length > 0);
      const childJoined = childTexts.join(' ').trim();
      if (direct.length === 0) {
        result = childJoined;
      } else {
        const childConcat = childTexts.join('');
        result =
          direct === childConcat && childJoined.length > direct.length ? childJoined : direct;
      }
    }
    cache.set(el, result);
    return result;
  };
  return read;
}

function walkElements(root: Element | null | undefined): Element[] {
  if (!root) return [];
  const out: Element[] = [];
  const stack: Element[] = [root];
  while (stack.length > 0 && out.length < MAX_WALK_NODES) {
    const current = stack.pop()!;
    out.push(current);
    const children = current.children ? Array.from(current.children) : [];
    for (let i = children.length - 1; i >= 0; i--) {
      stack.push(children[i]);
    }
  }
  return out;
}

function getAttrHint(el: Element): string {
  return [
    el.getAttribute('data-testid') ?? '',
    el.getAttribute('aria-label') ?? '',
    el.getAttribute('title') ?? '',
    el.getAttribute('class') ?? '',
    el.getAttribute('role') ?? '',
  ]
    .join(' ')
    .toLowerCase();
}

function getLeafTextElements(
  root: Element,
  readNodeText: NodeTextReader,
): Array<{ el: Element; text: string }> {
  const leaves: Array<{ el: Element; text: string }> = [];
  for (const el of walkElements(root)) {
    const children = el.children ? Array.from(el.children) : [];
    if (children.length > 0) continue;
    const ownText = readNodeText(el);
    if (ownText.length > 0) {
      leaves.push({ el, text: ownText });
    }
  }
  return leaves;
}

function findProfileContainer(
  progressEl: Element,
  docBody: Element,
  readNodeText: NodeTextReader,
): Element {
  let current: Element | null = progressEl.parentElement;
  let best = progressEl.parentElement ?? progressEl;
  for (let depth = 0; depth < 6 && current && current !== docBody; depth++) {
    const hint = getAttrHint(current);
    if (
      hint.includes('menu') ||
      hint.includes('dialog') ||
      hint.includes('profile') ||
      hint.includes('popper') ||
      current.getAttribute('data-radix-popper-content-wrapper') !== null
    ) {
      return current;
    }
    const textLen = readNodeText(current).length;
    if (textLen > 0 && textLen <= 500) {
      best = current;
    }
    current = current.parentElement;
  }
  return best;
}

function findExplicitProfileContainer(
  doc: Document,
  root: Element,
  readNodeText: NodeTextReader,
): Element | null {
  try {
    const candidates = Array.from(
      doc.querySelectorAll?.(
        '[data-testid*="profile-menu"], [data-testid*="user-menu"], [data-testid*="profile-dropdown"], [role="menu"], [data-radix-popper-content-wrapper]',
      ) ?? [],
    );
    for (const candidate of candidates) {
      if (candidate === root) continue;
      const hint = getAttrHint(candidate);
      if (
        hint.includes('profile-menu') ||
        hint.includes('user-menu') ||
        hint.includes('profile-dropdown') ||
        hint.includes('profile')
      ) {
        return candidate;
      }
      const text = readNodeText(candidate);
      if (
        text.length > 0 &&
        text.length <= 600 &&
        (PROGRESS_LINE_RE.test(text) || /\bx\s*\d+\b/i.test(text))
      ) {
        return candidate;
      }
    }
  } catch {
    return null;
  }
  return null;
}

function extractUsernameFromContainer(
  container: Element,
  progressLine: string | null,
  streakText: string | null,
  freezeText: string | null,
  readNodeText: NodeTextReader,
): string | null {
  const excluded = new Set(
    [progressLine, streakText, freezeText]
      .filter((v): v is string => typeof v === 'string' && v.length > 0)
      .map((v) => v.toLowerCase()),
  );
  const all = walkElements(container);

  for (const el of all) {
    const hint = getAttrHint(el);
    if (hint.includes('username') || hint.includes('user-name')) {
      const text = readNodeText(el);
      if (text && !excluded.has(text.toLowerCase())) return text;
    }
  }

  for (const el of all) {
    if (el.tagName.toLowerCase() !== 'a') continue;
    const href = el.getAttribute('href') ?? '';
    const match = /^\/([a-z0-9_-]{2,40})\/?$/i.exec(href.trim());
    if (!match || NON_CHANNEL_ROOT_SEGMENTS.has(match[1].toLowerCase())) continue;
    const text = readNodeText(el);
    const lower = text.toLowerCase();
    if (text && !NON_USERNAME_LABELS.has(lower)) return text;
    if (EXPLICIT_CHANNEL_LINK_LABELS.has(lower)) return match[1];
  }

  for (const el of all) {
    const tag = el.tagName.toLowerCase();
    if (tag === 'h1' || tag === 'h2' || tag === 'h3' || tag === 'strong' || tag === 'b') {
      const text = readNodeText(el);
      const lower = text.toLowerCase();
      if (
        text &&
        text.length <= 40 &&
        !excluded.has(lower) &&
        !NON_USERNAME_LABELS.has(lower) &&
        !PROGRESS_LINE_RE.test(text)
      ) {
        return text;
      }
    }
  }
  return null;
}

function findProgressElement(
  searchRoot: Element,
  readNodeText: NodeTextReader,
): { el: Element; line: string } | null {
  let found: { el: Element; line: string } | null = null;
  for (const el of walkElements(searchRoot)) {
    const children = el.children ? Array.from(el.children) : [];
    const rawLen = (el.textContent ?? '').length;
    if (children.length > 0 && rawLen > 160) continue;
    const text = readNodeText(el);
    if (text.length > 160) continue;
    const match = PROGRESS_LINE_RE.exec(text);
    if (!match) continue;
    found = { el, line: match[0].trim() };
    if (children.length === 0) return found;
  }
  return found;
}

function scrapeDomProfileSnapshot(
  doc: Document,
  readNodeText: NodeTextReader,
): DomProfileSnapshot | null {
  const root = doc.body ?? doc.documentElement;
  if (!root) return null;

  const rootTextLower = (root.textContent ?? '').toLowerCase();
  const hasTowardsLvlSignal =
    rootTextLower.length === 0 || /towards\s*l(?:vl|evel)?/i.test(rootTextLower);
  const hasAnyProfileSignal =
    hasTowardsLvlSignal ||
    rootTextLower.includes('streak') ||
    rootTextLower.includes('freeze') ||
    /\bx\s*\d+\b/i.test(rootTextLower);
  if (!hasAnyProfileSignal) return null;

  const explicitContainer = findExplicitProfileContainer(doc, root, readNodeText);
  let progressMatch =
    hasTowardsLvlSignal && explicitContainer
      ? findProgressElement(explicitContainer, readNodeText)
      : null;
  if (!progressMatch && hasTowardsLvlSignal) {
    progressMatch = findProgressElement(root, readNodeText);
  }

  const progressEl = progressMatch?.el ?? null;
  const progressLine = progressMatch?.line ?? null;
  const container = progressEl
    ? findProfileContainer(progressEl, root, readNodeText)
    : explicitContainer;
  if (!container) return null;

  const elements = walkElements(container);
  let streakText: string | null = null;
  let freezeText: string | null = null;

  for (const el of elements) {
    const hint = getAttrHint(el);
    const hasStreakHint = hint.includes('streak');
    const hasFreezeHint = hint.includes('freeze') || hint.includes('snowflake');
    if (!hasStreakHint && !hasFreezeHint) continue;
    const text = readNodeText(el);
    if (!text) continue;
    if (!streakText && hasStreakHint && /\bx?\s*\d+\b/i.test(text)) {
      const xMatch = /\bx\s*\d+\b/i.exec(text);
      streakText = xMatch ? xMatch[0].replace(/\s+/g, '') : text;
    }
    if (!freezeText && hasFreezeHint && /\b\d+\b/.test(text)) {
      const numMatch = /\b\d+\b/.exec(text);
      freezeText = numMatch ? numMatch[0] : text;
    }
  }

  if (progressEl && !streakText) {
    for (const { text } of getLeafTextElements(container, readNodeText)) {
      if (/^x\s*\d+$/i.test(text)) {
        streakText = text.replace(/\s+/g, '');
        break;
      }
    }
  }

  if (!progressLine && !streakText && !freezeText) return null;
  const username = progressEl
    ? extractUsernameFromContainer(container, progressLine, streakText, freezeText, readNodeText)
    : null;

  return { username, progressLine, streakText, freezeText };
}

function findRewardsModalRoot(doc: Document, readNodeText: NodeTextReader): Element | null {
  const root = doc.body ?? doc.documentElement;
  if (!root) return null;

  const rootTextLower = (root.textContent ?? '').toLowerCase();
  if (
    rootTextLower.length > 0 &&
    !rootTextLower.includes('reward') &&
    !rootTextLower.includes('case') &&
    !rootTextLower.includes('resets at') &&
    !rootTextLower.includes('watch time')
  ) {
    return null;
  }

  let best: Element | null = null;
  let bestLen = Number.POSITIVE_INFINITY;
  const all = walkElements(root);

  for (const el of all) {
    const role = (el.getAttribute('role') ?? '').toLowerCase();
    const modal = (el.getAttribute('aria-modal') ?? '').toLowerCase();
    const testId = (el.getAttribute('data-testid') ?? '').toLowerCase();
    const isModalAttr =
      role === 'dialog' || modal === 'true' || testId.includes('reward') || testId.includes('case');
    if (!isModalAttr) continue;
    const text = readNodeText(el);
    if (REWARDS_MODAL_SIGNAL_RE.test(text) && text.length < bestLen) {
      best = el;
      bestLen = text.length;
    }
  }

  if (best) return best;
  if (rootTextLower.length > 0 && !rootTextLower.includes('claim your rewards')) return null;

  for (const el of all) {
    if ((el.textContent ?? '').length > 2000) continue;
    const text = readNodeText(el);
    if (
      text.length > 0 &&
      text.length < 2000 &&
      /claim your rewards/i.test(text) &&
      (RESET_FOOTER_RE.test(text) || /daily reward|reward case/i.test(text)) &&
      text.length < bestLen
    ) {
      best = el;
      bestLen = text.length;
    }
  }

  return best;
}

function extractRarityDots(
  modalRoot: Element,
  readNodeText: NodeTextReader,
): { activeRarityDotIndex: number | null; activeRarityColorHint: string | null } {
  for (const el of walkElements(modalRoot)) {
    const children = el.children ? Array.from(el.children) : [];
    if (children.length !== 6) continue;
    const looksLikeDotRow =
      getAttrHint(el).includes('rarity') ||
      children.every((child) => readNodeText(child).length <= 24);
    if (!looksLikeDotRow) continue;

    for (let i = 0; i < children.length; i++) {
      const dot = children[i];
      const hint = getAttrHint(dot);
      const isMarkedActive =
        dot.getAttribute('data-active') === 'true' ||
        dot.getAttribute('aria-current') === 'true' ||
        dot.getAttribute('aria-selected') === 'true' ||
        dot.getAttribute('data-selected') === 'true' ||
        /\b(?:active|selected|current|highlight)\b/i.test(hint);

      if (isMarkedActive) {
        const inlineStyle = (dot as unknown as { style?: Record<string, string> }).style;
        const colorHint =
          dot.getAttribute('data-rarity-color') ??
          dot.getAttribute('data-color') ??
          (inlineStyle?.backgroundColor || inlineStyle?.background || inlineStyle?.color || null);
        return {
          activeRarityDotIndex: i,
          activeRarityColorHint: colorHint && colorHint.length > 0 ? colorHint : null,
        };
      }
    }

    const bgColors = children.map((dot) => {
      const inlineStyle = (dot as unknown as { style?: Record<string, string> }).style;
      return (
        dot.getAttribute('data-rarity-color') ??
        inlineStyle?.backgroundColor ??
        inlineStyle?.background ??
        ''
      ).trim();
    });
    const counts = new Map<string, number>();
    for (const c of bgColors) {
      if (c) counts.set(c, (counts.get(c) ?? 0) + 1);
    }
    const uniqueIdx = bgColors.findIndex((c) => c.length > 0 && counts.get(c) === 1);
    if (uniqueIdx >= 0) {
      return {
        activeRarityDotIndex: uniqueIdx,
        activeRarityColorHint: bgColors[uniqueIdx],
      };
    }
  }
  return { activeRarityDotIndex: null, activeRarityColorHint: null };
}

function findShortestMatchingLine(
  elements: readonly Element[],
  pattern: RegExp,
  readNodeText: NodeTextReader,
): string | null {
  let best: string | null = null;
  for (const el of elements) {
    if (el.tagName.toLowerCase() === 'button') continue;
    const text = readNodeText(el);
    if (!text || text.length > 180) continue;
    if (!pattern.test(text)) continue;
    if (best === null || text.length < best.length) best = text;
  }
  return best;
}

function scrapeDomRewardsModalSnapshot(
  doc: Document,
  readNodeText: NodeTextReader,
): DomRewardsModalSnapshot | null {
  const modalRoot = findRewardsModalRoot(doc, readNodeText);
  if (!modalRoot) return null;

  const leaves = getLeafTextElements(modalRoot, readNodeText);
  const allElements = walkElements(modalRoot);
  let resetFooterText: string | null = null;
  let caseTitle: string | null = null;
  let subtitleText: string | null = null;
  let outcomeHeading: string | null = null;
  let bonusWatchText: string | null = null;
  let itemTypeText: string | null = null;
  let itemTypeLeafIdx = -1;
  let itemNameText: string | null = null;

  for (const el of allElements) {
    const testId = (el.getAttribute('data-testid') ?? '').toLowerCase();
    if (!testId) continue;
    const text = readNodeText(el);
    if (!text) continue;
    if (!caseTitle && testId.includes('case-title')) caseTitle = text;
    if (!subtitleText && testId.includes('subtitle')) subtitleText = text;
    if (!outcomeHeading && testId.includes('outcome')) outcomeHeading = text;
    if (!bonusWatchText && testId.includes('bonus')) bonusWatchText = text;
    if (!itemTypeText && testId.includes('item-type')) itemTypeText = text;
    if (!itemNameText && (testId.includes('item-name') || testId.includes('reward-name'))) {
      itemNameText = text;
    }
  }

  for (let i = 0; i < leaves.length; i++) {
    const { el, text } = leaves[i];
    const tag = el.tagName.toLowerCase();
    if (tag === 'button') continue;
    if (!resetFooterText && RESET_FOOTER_RE.test(text)) {
      resetFooterText = text;
      continue;
    }
    if (!outcomeHeading && OUTCOME_HEADING_RE.test(text)) {
      outcomeHeading = text;
      continue;
    }
    if (!bonusWatchText && BONUS_WATCH_RE.test(text)) {
      bonusWatchText = text;
      continue;
    }
    if (!subtitleText && SUBTITLE_WATCH_RE.test(text)) {
      subtitleText = text;
      continue;
    }
    if (!itemTypeText && ITEM_TYPE_RE.test(text)) {
      itemTypeText = text;
      itemTypeLeafIdx = i;
      continue;
    }
    if (
      !caseTitle &&
      !/^claim your rewards$/i.test(text) &&
      !RESET_FOOTER_RE.test(text) &&
      (/^(?:daily reward|.+?\breward case\b)$/i.test(text) || tag === 'h2')
    ) {
      caseTitle = text;
    }
  }

  const innerElements = allElements.slice(1);
  if (!resetFooterText) {
    resetFooterText = findShortestMatchingLine(innerElements, RESET_FOOTER_RE, readNodeText);
  }
  if (!outcomeHeading) {
    outcomeHeading = findShortestMatchingLine(innerElements, OUTCOME_HEADING_RE, readNodeText);
  }
  if (!bonusWatchText) {
    bonusWatchText = findShortestMatchingLine(innerElements, BONUS_WATCH_RE, readNodeText);
  }
  if (!subtitleText) {
    subtitleText = findShortestMatchingLine(innerElements, SUBTITLE_WATCH_RE, readNodeText);
  }

  if (!itemNameText && itemTypeLeafIdx >= 0) {
    for (let j = itemTypeLeafIdx + 1; j < leaves.length; j++) {
      const candidate = leaves[j];
      const tag = candidate.el.tagName.toLowerCase();
      if (tag === 'button' || candidate.el.getAttribute('role') === 'button') continue;
      if (
        RESET_FOOTER_RE.test(candidate.text) ||
        OUTCOME_HEADING_RE.test(candidate.text) ||
        BONUS_WATCH_RE.test(candidate.text) ||
        SUBTITLE_WATCH_RE.test(candidate.text) ||
        /^claim your rewards$/i.test(candidate.text) ||
        candidate.text === caseTitle
      ) {
        continue;
      }
      itemNameText = candidate.text;
      break;
    }
  }

  const { activeRarityDotIndex, activeRarityColorHint } = extractRarityDots(
    modalRoot,
    readNodeText,
  );

  const claimButtonAvailable = allElements.some((el) => {
    const tag = el.tagName.toLowerCase();
    const role = (el.getAttribute('role') ?? '').toLowerCase();
    if (tag !== 'button' && role !== 'button') return false;
    if ((el as HTMLButtonElement).disabled === true || el.getAttribute('aria-disabled') === 'true') {
      return false;
    }
    const label = `${readNodeText(el)} ${el.getAttribute('aria-label') ?? ''}`.trim();
    return (
      /\b(?:claim(?:\s+(?:reward|case|daily|now))?|open\s+(?:case|reward|daily))\b/i.test(label) &&
      !/^claim your rewards$/i.test(label)
    );
  });

  if (
    !caseTitle &&
    !itemNameText &&
    !resetFooterText &&
    !outcomeHeading &&
    !subtitleText &&
    !claimButtonAvailable
  ) {
    return null;
  }

  return {
    caseTitle,
    subtitleText,
    outcomeHeading,
    bonusWatchText,
    itemTypeText,
    itemNameText,
    activeRarityDotIndex,
    activeRarityColorHint,
    resetFooterText,
    claimButtonAvailable,
  };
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
  return doc.location?.href ?? (typeof window !== 'undefined' ? window.location.href : `${KICK_ORIGIN}/`);
}

function extractChannelSlugFromUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    if (host !== 'kick.com' && host !== 'www.kick.com') return null;
    const segments = parsed.pathname.split('/').filter(Boolean);
    if (segments.length === 0) return null;
    const first = segments[0].toLowerCase();
    if (NON_CHANNEL_ROOT_SEGMENTS.has(first)) return null;
    return /^[a-z0-9_-]{1,64}$/.test(first) ? first : null;
  } catch {
    return null;
  }
}

function detectAuthOrChallengePage(
  url: string,
  title: string,
  bodyText: string,
  hasTurnstileFrame: boolean,
): boolean {
  if (hasTurnstileFrame) return true;
  try {
    const pathname = new URL(url, KICK_ORIGIN).pathname;
    if (AUTH_ROUTE_RE.test(pathname)) return true;
  } catch {
    // Continue evaluating title and body text.
  }
  if (CHALLENGE_TEXT_RE.test(title) || /^(?:log\s*in|sign\s*in)\b/i.test(title.trim())) {
    return true;
  }
  return CHALLENGE_TEXT_RE.test(bodyText) || LOGIN_WALL_TEXT_RE.test(bodyText);
}

function isHiddenDomElement(el: Element, doc: Document, videoExists: boolean): boolean {
  if (el.hasAttribute?.('hidden') || el.getAttribute?.('aria-hidden') === 'true') {
    return true;
  }
  const style = (el as HTMLElement).style;
  if (style && (style.display === 'none' || style.visibility === 'hidden')) {
    return true;
  }
  if (videoExists && typeof (doc.documentElement as HTMLElement | null)?.getBoundingClientRect === 'function') {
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

const NON_VISIBLE_TEXT_TAGS = new Set(['script', 'style', 'noscript', 'template']);

/**
 * Extract rendered/visible text from an element while excluding `<script>`,
 * `<style>`, `<noscript>`, and `<template>` payloads (such as Next.js inline i18n
 * JSON blobs that contain auth/challenge keywords like "Two-factor authentication").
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

function isDocAuthOrChallenge(doc: Document, url: string, videoExists: boolean): boolean {
  const hasChallengeDom = hasTurnstileOrChallengeDom(doc, videoExists);
  if (videoExists) {
    const dialogText = queryAll(doc, '[role="dialog"], [aria-modal="true"]')
      .map((dialog) => extractVisibleElementText(dialog))
      .join(' ');
    return detectAuthOrChallengePage(
      url,
      doc.title ?? '',
      CHALLENGE_TEXT_RE.test(dialogText) ||
        /\b(?:enter your verification code|two-factor authentication)\b/i.test(dialogText)
        ? dialogText
        : '',
      hasChallengeDom,
    );
  }
  const bodyText = extractVisibleNonChatText(doc.body);
  return detectAuthOrChallengePage(url, doc.title ?? '', bodyText, hasChallengeDom);
}

function isInsideChatContainer(el: Element): boolean {
  let current: Element | null = el;
  for (let depth = 0; depth < 8 && current; depth++) {
    const testId = (current.getAttribute('data-testid') ?? '').toLowerCase();
    const id = (current.getAttribute('id') ?? '').toLowerCase();
    const cls = (current.getAttribute('class') ?? '').toLowerCase();
    if (testId.includes('chat') || id.includes('chatroom') || cls.includes('chatroom')) {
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

function findPlayerLiveIndicator(doc: Document): Element | null {
  const direct = doc.querySelector?.(
    '[data-is-live="true"], [data-testid="live-indicator"], [data-testid="live-badge"], [data-testid="stream-live-badge"], .live-indicator, .live-badge, [class*="live-indicator"], [class*="live-badge"], [aria-label="LIVE"], [aria-label="Live"]',
  );
  if (direct && !isInsideChatContainer(direct)) return direct;

  for (const el of queryAll(doc, '[data-testid*="live"]')) {
    if (isInsideChatContainer(el)) continue;
    const testId = (el.getAttribute('data-testid') ?? '').trim();
    if (!testId || /chat/i.test(testId)) continue;
    if (LIVE_BADGE_TESTID_RE.test(testId)) return el;
  }
  return null;
}

export function readVideoHeartbeat(doc: Document, url: string): Omit<DesktopPlaybackHeartbeat, 'at'> {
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
    const offlineEl = doc.querySelector?.('[data-testid*="offline"], [data-is-live="false"]');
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
  for (const el of queryAll(
    doc,
    'button, [role="menuitem"], [role="menuitemradio"], [role="option"], li',
  )) {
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
  if (isElementDisabled(el) || isInsideHeaderOrNav(el)) return 0;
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
    if (/^quality\b/i.test((el.textContent ?? '').trim())) return el;
  }
  return null;
}

async function applyEcoLowestQuality(doc: Document): Promise<boolean> {
  try {
    const url = getCurrentUrl(doc);
    for (let attempt = 0; attempt <= ECO_QUALITY_MAX_RETRIES; attempt++) {
      const videoExists = Boolean(doc.querySelector?.('video'));
      if (isDocAuthOrChallenge(doc, url, videoExists)) return false;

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
        if (!alreadySelected) clickElement(lowest);
        return true;
      }
      if (attempt < ECO_QUALITY_MAX_RETRIES) {
        await sleep(ECO_QUALITY_RETRY_DELAY_MS);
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
  if (isDocAuthOrChallenge(doc, url, videoExists)) return 'auth_or_challenge_detected';

  for (const dialog of queryAll(doc, '[role="dialog"], [aria-modal="true"]')) {
    if (UNEXPECTED_VERIFICATION_DIALOG_RE.test(dialog.textContent ?? '')) {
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
    if (/\b(?:rewards|claim your rewards)\b/i.test(combined)) return el;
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

async function runAutoClaimAttempt(
  doc: Document,
  delayMs: number,
  signal?: AbortSignal,
): Promise<{ attempted: boolean; abortedReason?: string }> {
  try {
    if (signal?.aborted) return { attempted: false, abortedReason: 'monitor_stopped' };
    const preReason = detectAutoClaimAbortReason(doc);
    if (preReason) return { attempted: false, abortedReason: preReason };

    if (delayMs > 0) await sleep(delayMs, signal);
    if (signal?.aborted) return { attempted: false, abortedReason: 'monitor_stopped' };

    const postReason = detectAutoClaimAbortReason(doc);
    if (postReason) return { attempted: false, abortedReason: postReason };

    let totalClaimed = 0;

    let claimBtn = findEnabledClaimButton(doc);
    if (!claimBtn) {
      const trigger = findRewardsPanelTrigger(doc);
      if (trigger) {
        clickElement(trigger);
        await sleep(300, signal);
        if (signal?.aborted) return { attempted: false, abortedReason: 'monitor_stopped' };
        const postOpenReason = detectAutoClaimAbortReason(doc);
        if (postOpenReason) return { attempted: false, abortedReason: postOpenReason };
        claimBtn = findEnabledClaimButton(doc);
      }
    }

    if (claimBtn) {
      const finalReason = detectAutoClaimAbortReason(doc);
      if (finalReason) return { attempted: false, abortedReason: finalReason };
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
  if (hb.isAuthOrChallengePage) return;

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
      // Ignore autoplay errors silently.
    }
  }
}

function applyChatSuppressionCss(doc: Document, enabled: boolean): void {
  const existing = doc.getElementById(CHAT_STYLE_ELEMENT_ID);
  if (!enabled) {
    existing?.remove();
    return;
  }
  const parent = doc.head ?? doc.documentElement;
  if (!parent) return;
  if (existing) {
    if (existing.textContent !== CHAT_SUPPRESSION_CSS) {
      existing.textContent = CHAT_SUPPRESSION_CSS;
    }
    return;
  }
  const style = doc.createElement('style');
  style.id = CHAT_STYLE_ELEMENT_ID;
  style.textContent = CHAT_SUPPRESSION_CSS;
  parent.appendChild(style);
}

function isWorkerCommand(value: unknown): value is DesktopWorkerCommand {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const type = (value as { type?: unknown }).type;
  return (
    type === 'SOFT_PLAY_RECOVER' ||
    type === 'APPLY_ECO_QUALITY' ||
    type === 'TRIGGER_AUTO_CLAIM'
  );
}

const COLLECTIBLES_RARITY_HEADING_RE = /^(Mythic|Legendary|Epic|Rare|Uncommon|Common)$/i;
const COLLECTIBLES_CATEGORY_LABEL_RE = /^(?:EMOTE|BADGE|STREAK|RECHARGE|COLLECTIBLE|PRIZE|XP)$/i;

export interface DomCollectibleItemPayload {
  id: string;
  name: string;
  rarity: string;
  type: string;
  unlocked: boolean;
  image_url: string;
}

/**
 * Passively scrape collectible cards rendered on `https://kick.com/collectibles`.
 * Uses document DOM headings (Mythic -> Common) and card `<img>` elements to reconstruct
 * unlocked vs. locked status, rarity, category, and artwork URLs without touching page state.
 */
export function scrapeDomCollectiblesSnapshot(doc: Document): DomCollectibleItemPayload[] {
  const pathname = (doc.location?.pathname ?? '').toLowerCase();
  if (!pathname.startsWith('/collectibles')) {
    return [];
  }

  const root = doc.body ?? doc.documentElement;
  if (!root || typeof root.querySelectorAll !== 'function') {
    return [];
  }

  const sectionMarkers: { el: Element; rarity: string }[] = [];
  const headingNodes = root.querySelectorAll('h1, h2, h3, h4, h5, h6, p, span, div');
  for (const node of Array.from(headingNodes)) {
    if (sectionMarkers.length >= 24) break;
    if (node.children && node.children.length > 0) continue;
    const text = (node.textContent ?? '').trim();
    if (COLLECTIBLES_RARITY_HEADING_RE.test(text)) {
      sectionMarkers.push({ el: node, rarity: text.toLowerCase() });
    }
  }

  const resolveRarityForCard = (card: Element): string => {
    let matchedRarity = 'common';
    if (typeof card.compareDocumentPosition === 'function') {
      for (const marker of sectionMarkers) {
        const pos = marker.el.compareDocumentPosition(card);
        if (pos & (typeof Node !== 'undefined' ? Node.DOCUMENT_POSITION_FOLLOWING : 4)) {
          matchedRarity = marker.rarity;
        }
      }
      if (matchedRarity !== 'common' || sectionMarkers.length > 0) {
        return matchedRarity;
      }
    }
    const ownText = (card.textContent ?? '').toLowerCase();
    for (const r of ['mythic', 'legendary', 'epic', 'rare', 'uncommon', 'common']) {
      if (ownText.includes(r)) return r;
    }
    return matchedRarity;
  };

  const out: DomCollectibleItemPayload[] = [];
  const seen = new Set<string>();
  const images = Array.from(root.querySelectorAll('img'));

  for (const img of images) {
    if (out.length >= 600) break;
    const src = (img.getAttribute('src') ?? img.src ?? '').trim();
    if (!src.startsWith('https://')) continue;
    if (/avatar|profile|logo|banner/i.test(src)) continue;

    // Walk up 2-5 ancestors to locate the individual card container (holding 1 collectible image).
    let card: Element | null = img.parentElement;
    let bestCard: Element | null = null;
    for (let step = 0; step < 5 && card; step += 1) {
      const imgsInside = card.querySelectorAll('img').length;
      if (imgsInside === 1) {
        bestCard = card;
      } else if (imgsInside > 1) {
        break;
      }
      card = card.parentElement;
    }
    if (!bestCard) continue;

    const rawLines = (bestCard.textContent ?? '')
      .split(/\r?\n+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    // Split inline concatenated labels if textContent has spaces instead of newlines
    const tokens =
      rawLines.length > 1
        ? rawLines
        : (bestCard.textContent ?? '')
            .trim()
            .split(/\s{2,}/)
            .map((s) => s.trim())
            .filter((s) => s.length > 0);

    let category = 'collectible';
    for (const tok of tokens) {
      if (COLLECTIBLES_CATEGORY_LABEL_RE.test(tok)) {
        const lower = tok.toLowerCase();
        category = lower === 'streak' || lower === 'recharge' ? 'collectible' : lower;
        break;
      }
    }

    const alt = (img.getAttribute('alt') ?? '').trim();
    const labelCandidates = tokens.filter(
      (t) =>
        !COLLECTIBLES_CATEGORY_LABEL_RE.test(t) &&
        !COLLECTIBLES_RARITY_HEADING_RE.test(t) &&
        t.length <= 80,
    );
    const name = labelCandidates[labelCandidates.length - 1] || alt;
    if (!name || /^(?:kick|logo|avatar)$/i.test(name)) continue;

    const classStr = `${bestCard.getAttribute('class') ?? ''} ${img.getAttribute('class') ?? ''}`.toLowerCase();
    const ariaLabel = `${bestCard.getAttribute('aria-label') ?? ''} ${bestCard.getAttribute('data-state') ?? ''}`.toLowerCase();
    const hasLockIcon = Boolean(
      bestCard.querySelector('[data-testid*="lock" i], [aria-label*="locked" i], svg[class*="lock" i], [class*="lock-icon" i]') ||
        bestCard.querySelector('svg[data-icon="lock"]'),
    );
    const hasLockedStyle =
      hasLockIcon ||
      /\blocked\b|\bunowned\b|\bopacity-(?:30|40|50)\b|\bgrayscale\b/i.test(classStr) ||
      /\blocked\b/i.test(ariaLabel);
    const unlocked = !hasLockedStyle;

    const idSlug = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
    if (!idSlug || seen.has(idSlug)) continue;
    seen.add(idSlug);

    out.push({
      id: `dom-${category}-${idSlug}`,
      name,
      rarity: resolveRarityForCard(bestCard),
      type: category,
      unlocked,
      image_url: src,
    });
  }

  return out;
}

function startKickPreload(): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return;
  }

  let chatCssEnabled = false;
  let autoClaimInFlight = false;
  let lastProfileKey: string | null = null;
  let lastRewardsKey: string | null = null;
  let lastCollectiblesKey: string | null = null;
  let lastScanAt = 0;
  let pendingScanTimer: ReturnType<typeof setTimeout> | null = null;
  const abortController = typeof AbortController === 'function' ? new AbortController() : null;

  const injectMainWorldTap = (): void => {
    void webFrame.executeJavaScript(buildMainWorldTapScript()).catch(() => {});
  };

  // Install main-world fetch tap as early as possible, plus postMessage bridge.
  injectMainWorldTap();

  window.addEventListener('message', (event: MessageEvent) => {
    if (event.source !== window || event.origin !== KICK_ORIGIN) {
      return;
    }
    if (!isValidTapMessage(event.data)) {
      return;
    }
    ipcRenderer.send(WORKER_IPC_CHANNELS.API_TAP, {
      endpointPath: event.data.endpointPath,
      payload: sanitizeDebugPayload(event.data.payload),
      capturedAt: event.data.capturedAt,
    });
  });

  ipcRenderer.on(
    WORKER_IPC_CHANNELS.SET_CHAT_CSS_ENABLED,
    (_event: IpcRendererEvent, enabled: boolean) => {
      chatCssEnabled = Boolean(enabled);
      applyChatSuppressionCss(document, chatCssEnabled);
    },
  );

  ipcRenderer.on(
    WORKER_IPC_CHANNELS.COMMAND,
    (_event: IpcRendererEvent, command: unknown) => {
      if (!isWorkerCommand(command)) return;
      switch (command.type) {
        case 'SOFT_PLAY_RECOVER': {
          performSoftPlayRecover(document);
          break;
        }
        case 'APPLY_ECO_QUALITY': {
          void applyEcoLowestQuality(document);
          break;
        }
        case 'TRIGGER_AUTO_CLAIM': {
          if (!autoClaimInFlight && typeof command.cycleKey === 'string' && command.cycleKey) {
            autoClaimInFlight = true;
            const cycleKey = command.cycleKey;
            const delayMs =
              AUTO_CLAIM_MIN_DELAY_MS +
              Math.floor(Math.random() * (AUTO_CLAIM_MAX_DELAY_MS - AUTO_CLAIM_MIN_DELAY_MS + 1));

            void runAutoClaimAttempt(document, delayMs, abortController?.signal)
              .then((result) => {
                if (abortController?.signal.aborted) return;
                const msg: DesktopAutoClaimResult = {
                  attempted: result.attempted,
                  cycleKey,
                  ...(result.abortedReason ? { abortedReason: result.abortedReason } : {}),
                };
                ipcRenderer.send(WORKER_IPC_CHANNELS.AUTO_CLAIM_RESULT, msg);
              })
              .finally(() => {
                autoClaimInFlight = false;
              });
          }
          break;
        }
      }
    },
  );

  const runDomScan = (): void => {
    lastScanAt = Date.now();
    const readNodeText = createNodeTextReader();

    const profile = scrapeDomProfileSnapshot(document, readNodeText);
    if (profile) {
      const key = JSON.stringify(profile);
      if (key !== lastProfileKey) {
        lastProfileKey = key;
        ipcRenderer.send(WORKER_IPC_CHANNELS.DOM_PROFILE, {
          snapshot: profile,
          capturedAt: new Date().toISOString(),
        });
      }
    }

    const rewards = scrapeDomRewardsModalSnapshot(document, readNodeText);
    if (rewards) {
      const key = JSON.stringify(rewards);
      if (key !== lastRewardsKey) {
        lastRewardsKey = key;
        ipcRenderer.send(WORKER_IPC_CHANNELS.DOM_REWARDS, {
          snapshot: rewards,
          capturedAt: new Date().toISOString(),
        });
      }
    }

    const domCollectibles = scrapeDomCollectiblesSnapshot(document);
    if (domCollectibles.length > 0) {
      const key = `${domCollectibles.length}:${domCollectibles.filter((c) => c.unlocked).length}:${domCollectibles[0]?.id ?? ''}`;
      if (key !== lastCollectiblesKey) {
        lastCollectiblesKey = key;
        ipcRenderer.send(WORKER_IPC_CHANNELS.API_TAP, {
          endpointPath: '/dom/collectibles',
          payload: sanitizeDebugPayload({ data: domCollectibles }),
          capturedAt: new Date().toISOString(),
        });
      }
    }
  };

  const scheduleDomScan = (): void => {
    if (pendingScanTimer !== null) return;
    const waitMs = Math.max(0, DOM_THROTTLE_MS - (Date.now() - lastScanAt));
    pendingScanTimer = setTimeout(() => {
      pendingScanTimer = null;
      runDomScan();
    }, waitMs);
  };

  const emitHeartbeat = (): void => {
    const hb = readVideoHeartbeat(document, getCurrentUrl(document));
    const payload: DesktopPlaybackHeartbeat = {
      ...hb,
      at: new Date().toISOString(),
    };
    ipcRenderer.send(WORKER_IPC_CHANNELS.HEARTBEAT, payload);
  };

  let observer: MutationObserver | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  const startDomMonitors = (): void => {
    injectMainWorldTap();
    applyChatSuppressionCss(document, chatCssEnabled);
    runDomScan();
    emitHeartbeat();

    if (heartbeatTimer === null) {
      heartbeatTimer = setInterval(emitHeartbeat, HEARTBEAT_INTERVAL_MS);
    }

    const observeTarget = document.body ?? document.documentElement;
    if (!observer && typeof MutationObserver === 'function' && observeTarget) {
      observer = new MutationObserver(() => {
        scheduleDomScan();
      });
      observer.observe(observeTarget, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
      });
    }
  };

  if (document.readyState !== 'loading' && document.body) {
    startDomMonitors();
  } else {
    document.addEventListener('DOMContentLoaded', startDomMonitors, { once: true });
  }

  window.addEventListener(
    'beforeunload',
    () => {
      abortController?.abort();
      if (pendingScanTimer !== null) {
        clearTimeout(pendingScanTimer);
        pendingScanTimer = null;
      }
      if (heartbeatTimer !== null) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      observer?.disconnect();
      observer = null;
    },
    { once: true },
  );
}

startKickPreload();
