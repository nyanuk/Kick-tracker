import type { MainWorldTapMessage, TapPayloadKind } from '../shared/messages.js';

const KICK_ORIGIN = 'https://kick.com';
const MAX_SANITIZE_DEPTH = 20;

const SENSITIVE_KEY_PATTERN =
  /(authorization|cookie|set[-_]?cookie|csrf|xsrf|token|e[-_]?mail|password|passwd|secret|billing|iban|ssn|cvv|cvc|payment|stripe|paypal|(?:^|[_-])card(?:[_-]|number|holder|exp|last4|brand|$))/i;

const PROGRESSION_LEVEL_KEYS = [
  'level',
  'current_level',
  'currentLevel',
  'next_level',
  'nextLevel',
] as const;

const PROGRESSION_XP_KEYS = [
  'progress_xp',
  'progressXp',
  'current_xp',
  'currentXp',
  'xp_in_level',
  'xp_to_next_level',
  'xpToNextLevel',
  'remaining_xp',
  'remainingXp',
  'needed_xp',
  'total_xp',
  'totalXp',
  'percent_to_next_level',
  'percentToNextLevel',
  'progress_percent',
  'progressPercent',
  'percentage',
] as const;

const REWARD_UNPACK_KEYS = [
  'item_name',
  'itemName',
  'reward_name',
  'rewardName',
  'unpack_id',
  'reward_id',
  'bonus_watch_minutes',
  'bonusWatchMinutes',
  'watch_bonus_minutes',
  'bonus_minutes',
] as const;

const STREAK_AND_CASE_KEYS = [
  'current_streak',
  'streak_days',
  'currentStreakDays',
  'current_streak_days',
  'freeze_count',
  'freezes',
  'streak_freezes',
  'freezeCount',
  'daily_reset_at',
  'dailyResetAtIso',
  'reset_at',
  'resets_at',
  'watch_case_name',
  'watchCaseName',
  'watch_case_progress_minutes',
  'watchCaseProgressMinutes',
  'watch_progress_minutes',
  'watch_case_target_minutes',
  'watchCaseTargetMinutes',
  'daily_reward',
  'dailyReward',
  'watch_case',
  'watchCase',
  'case_type',
  'caseType',
  'case_name',
  'caseName',
  'case_title',
  'caseTitle',
] as const;

interface TapWindow extends Window {
  __kickTrackerTapInstalled?: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasFiniteNumericField(obj: Record<string, unknown>, keys: readonly string[]): boolean {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'number' && Number.isFinite(val)) return true;
    if (typeof val === 'string' && val.trim() !== '' && Number.isFinite(Number(val))) return true;
  }
  return false;
}

function hasAnyDefinedKey(obj: Record<string, unknown>, keys: readonly string[]): boolean {
  return keys.some((key) => obj[key] !== undefined && obj[key] !== null);
}

function isSensitiveKey(key: string): boolean {
  const normalized = key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
  return SENSITIVE_KEY_PATTERN.test(normalized);
}

function sanitizeNode(value: unknown, seen: WeakSet<object>, depth: number): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    return /^Bearer\s+\S+/i.test(value.trim()) ? '[REDACTED]' : value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (typeof value !== 'object') {
    return String(value);
  }
  if (depth >= MAX_SANITIZE_DEPTH) {
    return '[TRUNCATED]';
  }
  if (seen.has(value)) {
    return '[CIRCULAR]';
  }
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => sanitizeNode(item, seen, depth + 1));
  }

  const out: Record<string, unknown> = {};
  for (const [key, entryValue] of Object.entries(value)) {
    if (
      key === '__proto__' ||
      key === 'constructor' ||
      key === 'prototype' ||
      isSensitiveKey(key)
    ) {
      continue;
    }
    out[key] = sanitizeNode(entryValue, seen, depth + 1);
  }
  return out;
}

/**
 * Recursively strip authorization headers, cookies, CSRF tokens, email addresses,
 * passwords, and payment keys from a JSON payload before crossing the window bridge.
 */
export function sanitizeTapPayload(raw: unknown): unknown {
  return sanitizeNode(raw, new WeakSet<object>(), 0);
}

function collectCandidateObjects(root: Record<string, unknown>): Record<string, unknown>[] {
  const candidates: Record<string, unknown>[] = [root];
  const nestedKeys = [
    'data',
    'user',
    'gamification',
    'progress',
    'profile',
    'xp',
    'streak',
    'reward',
    'unpack',
  ] as const;

  for (const key of nestedKeys) {
    if (isRecord(root[key])) {
      candidates.push(root[key] as Record<string, unknown>);
    }
  }
  if (isRecord(root.data)) {
    for (const key of nestedKeys) {
      if (key !== 'data' && isRecord(root.data[key])) {
        candidates.push(root.data[key] as Record<string, unknown>);
      }
    }
  }
  return candidates;
}

function hasChannelShape(item: unknown, endpointIsFollowed: boolean): boolean {
  if (!isRecord(item)) return false;
  const source = isRecord(item.channel) ? item.channel : item;
  const hasSlug =
    typeof source.slug === 'string' ||
    typeof source.channel_slug === 'string' ||
    typeof source.channelSlug === 'string' ||
    typeof item.slug === 'string';
  if (!hasSlug) return false;

  return (
    endpointIsFollowed ||
    'livestream' in source ||
    'livestream' in item ||
    'is_live' in source ||
    'isLive' in source ||
    'viewer_count' in source ||
    'viewerCount' in source
  );
}

function matchesChannelsSignature(raw: unknown, endpointPath: string): boolean {
  const endpointIsFollowed = /follow/i.test(endpointPath);
  if (Array.isArray(raw)) {
    return raw.some((item) => hasChannelShape(item, endpointIsFollowed));
  }
  if (!isRecord(raw)) return false;

  if (hasChannelShape(raw, endpointIsFollowed) || hasChannelShape(raw.data, endpointIsFollowed)) {
    return true;
  }

  const arrayKeys = ['data', 'channels', 'followed', 'livestreams', 'results', 'items'] as const;
  for (const key of arrayKeys) {
    const val = raw[key];
    if (Array.isArray(val) && val.some((item) => hasChannelShape(item, endpointIsFollowed))) {
      return true;
    }
    if (isRecord(raw.data)) {
      const nestedVal = raw.data[key];
      if (
        Array.isArray(nestedVal) &&
        nestedVal.some((item) => hasChannelShape(item, endpointIsFollowed))
      ) {
        return true;
      }
    }
  }

  return false;
}

function isAllowedKickApiHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === 'kick.com' || lower === 'www.kick.com' || lower === 'web.kick.com';
}

/**
 * Check whitelisted Kick JSON shape signatures to decide whether a payload
 * should cross the MAIN -> ISOLATED bridge.
 */
export function classifyTapPayload(raw: unknown, endpointPath: string): TapPayloadKind | null {
  if (raw === null || typeof raw !== 'object') {
    return null;
  }

  if (
    /\/(?:api\/)?v\d+\/(?:gamification\/(?:user\/level|streak|challenges|collectibles)|rewards(?:\/boxed)?|drops\/(?:campaigns|progress))|\/(?:collectibles|inventory)\b/i.test(
      endpointPath,
    )
  ) {
    return endpointPath.includes('user/level') ? 'progression' : 'rewards';
  }

  if (isRecord(raw)) {
    const candidates = collectCandidateObjects(raw);

    const hasRewardUnpack = candidates.some(
      (obj) =>
        hasAnyDefinedKey(obj, REWARD_UNPACK_KEYS) ||
        (isRecord(obj.item) &&
          (typeof obj.item.name === 'string' || typeof obj.item.title === 'string') &&
          (hasAnyDefinedKey(obj, ['rarity', 'rarity_tier', 'case_type', 'case_name']) ||
            /(reward|unpack|case)/i.test(endpointPath))),
    );
    if (hasRewardUnpack) return 'rewards';

    const hasProgression = candidates.some(
      (obj) =>
        hasFiniteNumericField(obj, PROGRESSION_LEVEL_KEYS) &&
        hasFiniteNumericField(obj, PROGRESSION_XP_KEYS),
    );
    if (hasProgression) return 'progression';

    const hasStreakOrCase = candidates.some((obj) => hasAnyDefinedKey(obj, STREAK_AND_CASE_KEYS));
    if (hasStreakOrCase) return 'rewards';
  }

  if (matchesChannelsSignature(raw, endpointPath)) {
    return 'channels';
  }

  return null;
}

function resolveRequestUrl(input: RequestInfo | URL, baseHref: string): URL | null {
  try {
    const raw =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : typeof input?.url === 'string'
            ? input.url
            : '';
    if (!raw) return null;
    return new URL(raw, baseHref);
  } catch {
    return null;
  }
}

async function inspectFetchResponse(
  win: Window,
  input: RequestInfo | URL,
  response: Response,
): Promise<void> {
  try {
    if (win.location?.origin !== KICK_ORIGIN) return;
    if (response.ok === false) return;

    const contentType = response.headers?.get?.('content-type') ?? '';
    if (!/application\/(?:[\w.+-]+\+)?json/i.test(contentType)) return;

    const baseHref = win.location?.href ?? `${KICK_ORIGIN}/`;
    const reqUrl = resolveRequestUrl(input, baseHref);
    const respUrl =
      typeof response.url === 'string' && response.url.length > 0
        ? resolveRequestUrl(response.url, baseHref)
        : reqUrl;
    const targetUrl = respUrl ?? reqUrl;
    if (
      !targetUrl ||
      targetUrl.protocol !== 'https:' ||
      !isAllowedKickApiHost(targetUrl.hostname)
    ) {
      return;
    }

    const json: unknown = await response.clone().json();
    const kind = classifyTapPayload(json, targetUrl.pathname);
    if (!kind) return;

    const sanitizedPayload = sanitizeTapPayload(json);
    const message: MainWorldTapMessage = {
      type: 'KICK_TRACKER_TAP',
      kind,
      endpointPath: targetUrl.pathname,
      payload: sanitizedPayload,
      capturedAt: new Date().toISOString(),
    };
    win.postMessage(message, KICK_ORIGIN);
  } catch {
    // Never disrupt page fetch execution or log errors on clone/JSON failure.
  }
}

/**
 * Idempotently install the passive non-destructive fetch tap in Kick's MAIN world.
 */
export function installMainWorldTap(win: Window): void {
  const tapWin = win as TapWindow;
  if (tapWin.__kickTrackerTapInstalled) {
    return;
  }
  if (typeof win.fetch !== 'function') {
    return;
  }

  tapWin.__kickTrackerTapInstalled = true;
  const originalFetch = win.fetch;

  win.fetch = function kickTrackerPatchedFetch(
    this: unknown,
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> {
    const fetchPromise = originalFetch.call(this ?? win, input, init);
    void fetchPromise
      .then((response) => inspectFetchResponse(win, input, response))
      .catch(() => {});
    return fetchPromise;
  };
}

if (typeof window !== 'undefined') {
  installMainWorldTap(window);
}
