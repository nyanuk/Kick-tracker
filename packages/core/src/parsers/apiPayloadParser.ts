import type { ChannelLiveInfo } from '../channels/priorityResolver.js';
import type { ProfileProgress, RewardUnpackRecord, StreakState } from '../storage/schema.js';
import {
  buildRewardDedupeKey,
  normalizeCaseType,
  normalizeItemCategory,
  normalizeRarityTier,
} from './dedupe.js';
import { extractImageUrl } from './accountSyncParser.js';

export interface ParsedApiPayload {
  progress?: ProfileProgress;
  streak?: Partial<StreakState>;
  reward?: RewardUnpackRecord;
  channels?: ChannelLiveInfo[];
}

const SENSITIVE_KEY_PATTERN =
  /(authorization|cookie|csrf|xsrf|token|email|password|passwd|secret|billing|iban|ssn|cvv|cvc|payment|(?:^|[_-])card(?:[_-]|number|holder|exp|last4|brand|$))/i;

const MAX_SANITIZE_DEPTH = 20;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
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
    if (isSensitiveKey(key)) {
      out[key] = '[REDACTED]';
    } else {
      out[key] = sanitizeNode(entryValue, seen, depth + 1);
    }
  }
  return out;
}

/**
 * Recursively redact sensitive headers, tokens, credentials, email addresses,
 * and payment fields from debug capture payloads.
 */
export function sanitizeDebugPayload(raw: unknown): unknown {
  return sanitizeNode(raw, new WeakSet<object>(), 0);
}

function readFiniteNumber(obj: Record<string, unknown>, keys: readonly string[]): number | null {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'number' && Number.isFinite(val)) {
      return val;
    }
    if (typeof val === 'string' && val.trim() !== '') {
      const parsed = Number(val);
      if (Number.isFinite(parsed)) {
        return parsed;
      }
    }
  }
  return null;
}

function readNonEmptyString(obj: Record<string, unknown>, keys: readonly string[]): string | null {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (trimmed.length > 0) return trimmed;
    }
  }
  return null;
}

function readBoolean(obj: Record<string, unknown>, keys: readonly string[]): boolean | null {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'boolean') return val;
  }
  return null;
}

const CANDIDATE_NESTED_KEYS = [
  'data',
  'user',
  'profile',
  'progress',
  'xp',
  'streak',
  'reward',
  'unpack',
  'gamification',
] as const;

function collectCandidateObjects(root: Record<string, unknown>): Record<string, unknown>[] {
  const seen = new Set<Record<string, unknown>>([root]);
  const queue: Array<{ obj: Record<string, unknown>; depth: number }> = [{ obj: root, depth: 0 }];
  const candidates: Record<string, unknown>[] = [root];

  for (let i = 0; i < queue.length; i++) {
    const { obj, depth } = queue[i];
    if (depth >= 3) continue;

    for (const key of CANDIDATE_NESTED_KEYS) {
      const val = obj[key];
      if (isRecord(val) && !seen.has(val)) {
        seen.add(val);
        candidates.push(val);
        queue.push({ obj: val, depth: depth + 1 });
      }
    }
  }

  return candidates;
}

function extractProgress(
  candidates: readonly Record<string, unknown>[],
  capturedAtIso: string,
): ProfileProgress | undefined {
  for (const obj of candidates) {
    const levelRaw = readFiniteNumber(obj, ['level', 'current_level', 'currentLevel']);
    const nextLevelRaw = readFiniteNumber(obj, ['next_level', 'nextLevel']);
    const level =
      levelRaw !== null && levelRaw >= 0
        ? Math.floor(levelRaw)
        : nextLevelRaw !== null && nextLevelRaw >= 1
          ? Math.floor(nextLevelRaw) - 1
          : null;

    if (level === null) continue;

    const progressXp = readFiniteNumber(obj, [
      'progress_xp',
      'progressXp',
      'current_xp',
      'currentXp',
      'xp_in_level',
    ]);
    const xpToNextLevel = readFiniteNumber(obj, [
      'xp_to_next_level',
      'xpToNextLevel',
      'remaining_xp',
      'remainingXp',
      'needed_xp',
    ]);
    const totalXp = readFiniteNumber(obj, ['total_xp', 'totalXp']);
    const percentRaw = readFiniteNumber(obj, [
      'percent_to_next_level',
      'percentToNextLevel',
      'progress_percent',
      'progressPercent',
      'percentage',
    ]);
    const computedPercent =
      percentRaw === null &&
      progressXp !== null &&
      xpToNextLevel !== null &&
      progressXp + xpToNextLevel > 0
        ? (progressXp / (progressXp + xpToNextLevel)) * 100
        : null;
    const rawPercent = percentRaw ?? computedPercent;
    const percentToNextLevel =
      rawPercent !== null ? Math.min(100, Math.max(0, rawPercent)) : null;

    if (
      progressXp === null &&
      xpToNextLevel === null &&
      totalXp === null &&
      percentToNextLevel === null
    ) {
      continue;
    }

    const username = readNonEmptyString(obj, ['username', 'user_name']);

    return {
      username,
      level,
      progressXp,
      xpToNextLevel,
      totalXp,
      percentToNextLevel,
      source: 'api',
      updatedAt: capturedAtIso,
    };
  }

  return undefined;
}

function extractCategoryName(obj: Record<string, unknown>): string | null {
  const direct = readNonEmptyString(obj, ['category', 'category_name', 'categoryName']);
  if (direct) return direct;

  if (isRecord(obj.category)) {
    const nested = readNonEmptyString(obj.category, ['name', 'slug']);
    if (nested) return nested;
  }

  if (Array.isArray(obj.categories) && obj.categories.length > 0 && isRecord(obj.categories[0])) {
    const first = readNonEmptyString(obj.categories[0], ['name', 'slug']);
    if (first) return first;
  }

  return null;
}

function extractCategorySlug(obj: Record<string, unknown>): string | null {
  const direct = readNonEmptyString(obj, ['category_slug', 'categorySlug']);
  if (direct) return direct.toLowerCase();

  if (isRecord(obj.category)) {
    const nested = readNonEmptyString(obj.category, ['slug']);
    if (nested) return nested.toLowerCase();
  }

  if (Array.isArray(obj.categories) && obj.categories.length > 0 && isRecord(obj.categories[0])) {
    const first = readNonEmptyString(obj.categories[0], ['slug']);
    if (first) return first.toLowerCase();
  }

  return null;
}

function extractStreamTitle(obj: Record<string, unknown>): string | null {
  return readNonEmptyString(obj, [
    'session_title',
    'stream_title',
    'streamTitle',
    'title',
    'translated_title',
  ]);
}

function parseSingleChannel(
  rawItem: unknown,
  endpointIsFollowed: boolean,
): ChannelLiveInfo | null {
  if (!isRecord(rawItem)) return null;

  const nestedChannel = isRecord(rawItem.channel) ? rawItem.channel : null;
  const source = nestedChannel ?? rawItem;

  const slug =
    readNonEmptyString(source, ['slug', 'channel_slug', 'channelSlug']) ??
    readNonEmptyString(rawItem, ['slug', 'channel_slug', 'channelSlug']);
  if (!slug) return null;

  const livestream = isRecord(source.livestream)
    ? source.livestream
    : isRecord(rawItem.livestream)
      ? rawItem.livestream
      : null;

  const hasChannelShape =
    'livestream' in source ||
    'livestream' in rawItem ||
    'is_live' in source ||
    'isLive' in source ||
    'is_live' in rawItem ||
    'isLive' in rawItem ||
    'viewer_count' in source ||
    'viewerCount' in source ||
    'viewer_count' in rawItem ||
    'viewerCount' in rawItem ||
    'viewers' in rawItem ||
    'session_title' in rawItem;

  if (!hasChannelShape && !endpointIsFollowed) {
    return null;
  }

  const explicitLive =
    (livestream ? readBoolean(livestream, ['is_live', 'isLive']) : null) ??
    readBoolean(source, ['is_live', 'isLive']) ??
    readBoolean(rawItem, ['is_live', 'isLive']);

  const isLive = explicitLive ?? livestream !== null;

  const viewerCount =
    (livestream ? readFiniteNumber(livestream, ['viewer_count', 'viewerCount', 'viewers']) : null) ??
    readFiniteNumber(source, ['viewer_count', 'viewerCount', 'viewers']) ??
    readFiniteNumber(rawItem, ['viewer_count', 'viewerCount', 'viewers']);

  const category =
    (livestream ? extractCategoryName(livestream) : null) ??
    extractCategoryName(source) ??
    extractCategoryName(rawItem);

  const categorySlug =
    (livestream ? extractCategorySlug(livestream) : null) ??
    extractCategorySlug(source) ??
    extractCategorySlug(rawItem);

  const streamTitle =
    (livestream ? extractStreamTitle(livestream) : null) ??
    extractStreamTitle(source) ??
    extractStreamTitle(rawItem);

  const userObj = isRecord(source.user)
    ? source.user
    : isRecord(rawItem.user)
      ? rawItem.user
      : null;
  const displayName =
    (userObj ? readNonEmptyString(userObj, ['username', 'display_name', 'name']) : null) ??
    readNonEmptyString(source, ['displayName', 'display_name', 'name', 'username']);

  const explicitFollowed =
    readBoolean(rawItem, ['is_followed', 'isFollowed', 'following']) ??
    readBoolean(source, ['is_followed', 'isFollowed', 'following']);
  const isFollowed = explicitFollowed ?? (endpointIsFollowed ? true : undefined);

  const rawLivestreamId = isLive
    ? (livestream
        ? readNonEmptyString(livestream, ['id']) ??
          (() => {
            const num = readFiniteNumber(livestream, ['id']);
            return num !== null ? String(num) : null;
          })()
        : null) ??
      (nestedChannel !== null
        ? readNonEmptyString(rawItem, ['id']) ??
          (() => {
            const num = readFiniteNumber(rawItem, ['id']);
            return num !== null ? String(num) : null;
          })()
        : null)
    : null;

  // Kick fronts every channel with an Amazon IVS HLS playlist; it is what the
  // in-app player pulls instead of loading the kick.com page.
  const playbackUrl =
    readNonEmptyString(source, ['playback_url', 'playbackUrl']) ??
    (livestream ? readNonEmptyString(livestream, ['playback_url', 'playbackUrl']) : null) ??
    readNonEmptyString(rawItem, ['playback_url', 'playbackUrl']);

  // The chatroom id is what the live chat socket subscribes to; it hangs off
  // the channel rather than the livestream, so it survives going offline.
  const chatroomId =
    readFiniteNumber(source, ['chatroom_id', 'chatroomId']) ??
    (isRecord(source.chatroom) ? readFiniteNumber(source.chatroom, ['id']) : null) ??
    (isRecord(rawItem.chatroom) ? readFiniteNumber(rawItem.chatroom, ['id']) : null);

  const info: ChannelLiveInfo = {
    slug: slug.toLowerCase(),
    isLive,
  };
  if (displayName) info.displayName = displayName;
  if (isFollowed !== undefined) info.isFollowed = isFollowed;
  if (category !== null) info.category = category;
  if (categorySlug !== null) info.categorySlug = categorySlug;
  if (streamTitle !== null) info.streamTitle = streamTitle;
  if (viewerCount !== null) info.viewerCount = Math.max(0, viewerCount);
  if (rawLivestreamId !== null) info.livestreamId = rawLivestreamId;
  if (playbackUrl !== null) info.playbackUrl = playbackUrl;
  if (chatroomId !== null) info.chatroomId = chatroomId;

  return info;
}

function extractChannels(
  endpointPath: string,
  root: unknown,
): ChannelLiveInfo[] | undefined {
  const endpointIsFollowed = /follow/i.test(endpointPath);
  const rawList: unknown[] = [];

  if (Array.isArray(root)) {
    rawList.push(...root);
  } else if (isRecord(root)) {
    const arrayKeys = ['data', 'channels', 'followed', 'livestreams', 'results', 'items'] as const;
    for (const key of arrayKeys) {
      if (Array.isArray(root[key])) {
        rawList.push(...(root[key] as unknown[]));
      }
    }
    if (isRecord(root.data)) {
      for (const key of arrayKeys) {
        if (Array.isArray(root.data[key])) {
          rawList.push(...(root.data[key] as unknown[]));
        }
      }
    }

    if (rawList.length === 0) {
      rawList.push(root);
      if (isRecord(root.data)) rawList.push(root.data);
    }
  }

  const bySlug = new Map<string, ChannelLiveInfo>();
  for (const item of rawList) {
    const parsed = parseSingleChannel(item, endpointIsFollowed);
    if (parsed && !bySlug.has(parsed.slug)) {
      bySlug.set(parsed.slug, parsed);
    }
  }

  return bySlug.size > 0 ? Array.from(bySlug.values()) : undefined;
}

function extractStreak(
  candidates: readonly Record<string, unknown>[],
  capturedAtIso: string,
): Partial<StreakState> | undefined {
  for (const obj of candidates) {
    const currentStreakDays = readFiniteNumber(obj, [
      'current_streak',
      'streak_days',
      'currentStreakDays',
      'current_streak_days',
    ]);
    const freezeCount = readFiniteNumber(obj, [
      'freeze_count',
      'freezes',
      'streak_freezes',
      'freezeCount',
    ]);
    const rawReset = readNonEmptyString(obj, [
      'daily_reset_at',
      'dailyResetAtIso',
      'reset_at',
      'resets_at',
    ]);
    const parsedResetMs = rawReset ? Date.parse(rawReset) : NaN;
    const dailyResetAtIso = Number.isFinite(parsedResetMs)
      ? new Date(parsedResetMs).toISOString()
      : undefined;

    const watchCaseName = readNonEmptyString(obj, ['watch_case_name', 'watchCaseName']);
    const watchCaseProgressMinutes = readFiniteNumber(obj, [
      'watch_case_progress_minutes',
      'watchCaseProgressMinutes',
      'watch_progress_minutes',
    ]);
    const watchCaseTargetMinutes = readFiniteNumber(obj, [
      'watch_case_target_minutes',
      'watchCaseTargetMinutes',
    ]);

    if (
      currentStreakDays === null &&
      freezeCount === null &&
      dailyResetAtIso === undefined &&
      watchCaseName === null &&
      watchCaseProgressMinutes === null &&
      watchCaseTargetMinutes === null
    ) {
      continue;
    }

    const streak: Partial<StreakState> = { updatedAt: capturedAtIso };
    if (currentStreakDays !== null && currentStreakDays >= 0) {
      streak.currentStreakDays = Math.floor(currentStreakDays);
    }
    if (freezeCount !== null && freezeCount >= 0) {
      streak.freezeCount = Math.floor(freezeCount);
    }
    if (dailyResetAtIso !== undefined) {
      streak.dailyResetAtIso = dailyResetAtIso;
    }
    if (watchCaseName !== null) {
      streak.watchCaseName = watchCaseName;
    }
    if (watchCaseProgressMinutes !== null && watchCaseProgressMinutes >= 0) {
      streak.watchCaseProgressMinutes = Math.floor(watchCaseProgressMinutes);
    }
    if (watchCaseTargetMinutes !== null && watchCaseTargetMinutes > 0) {
      streak.watchCaseTargetMinutes = Math.floor(watchCaseTargetMinutes);
    }
    return streak;
  }

  return undefined;
}

function extractReward(
  endpointPath: string,
  candidates: readonly Record<string, unknown>[],
  capturedAtIso: string,
): RewardUnpackRecord | undefined {
  for (const obj of candidates) {
    const nestedItem = isRecord(obj.item) ? obj.item : null;
    const itemName =
      readNonEmptyString(obj, ['item_name', 'itemName', 'reward_name', 'rewardName']) ??
      (nestedItem ? readNonEmptyString(nestedItem, ['name', 'title']) : null);

    if (!itemName) continue;

    const nestedCase = isRecord(obj.case) ? obj.case : null;
    const caseName =
      readNonEmptyString(obj, ['case_name', 'caseName', 'case_title', 'caseTitle']) ??
      (nestedCase ? readNonEmptyString(nestedCase, ['name', 'title']) : null) ??
      '';

    const rawCaseType =
      readNonEmptyString(obj, ['case_type', 'caseType']) ??
      (caseName || (/(daily|watch)/i.test(endpointPath) ? endpointPath : ''));
    const caseType = normalizeCaseType(rawCaseType);

    const rawCategory =
      readNonEmptyString(obj, ['item_category', 'itemCategory', 'item_type', 'itemType']) ??
      (nestedItem ? readNonEmptyString(nestedItem, ['type', 'category']) : null);
    const itemCategory = normalizeItemCategory(rawCategory);

    const dotIndex = readFiniteNumber(obj, ['rarity_dot_index', 'dot_index', 'dotIndex']);
    const rawRarity =
      readNonEmptyString(obj, ['rarity', 'rarity_tier', 'rarityTier', 'tier']) ??
      (nestedItem ? readNonEmptyString(nestedItem, ['rarity', 'tier']) : null);
    const rarity = normalizeRarityTier(rawRarity, dotIndex);

    const isDuplicate =
      readBoolean(obj, ['is_duplicate', 'isDuplicate', 'duplicate', 'already_owned']) ?? false;
    const bonusWatchMinutes = Math.max(
      0,
      Math.floor(
        readFiniteNumber(obj, [
          'bonus_watch_minutes',
          'bonusWatchMinutes',
          'watch_bonus_minutes',
          'bonus_minutes',
        ]) ?? 0,
      ),
    );

    const dedupeKey = buildRewardDedupeKey(caseType, itemName, capturedAtIso);
    const rawId = readNonEmptyString(obj, ['id', 'unpack_id', 'reward_id']);
    const imageUrl = extractImageUrl(obj) ?? (nestedItem ? extractImageUrl(nestedItem) : null);
    const collectibleId =
      readNonEmptyString(obj, ['collectible_id', 'collectibleId']) ??
      (nestedItem ? readNonEmptyString(nestedItem, ['collectible_id', 'collectibleId', 'id']) : null);

    return {
      id: rawId ?? `api:${dedupeKey}`,
      dedupeKey,
      openedAt: capturedAtIso,
      caseType,
      caseName,
      itemName,
      itemCategory,
      rarity,
      isDuplicate,
      bonusWatchMinutes,
      source: 'auto_api',
      ...(imageUrl ? { imageUrl } : {}),
      ...(collectibleId ? { collectibleId } : {}),
    };
  }

  return undefined;
}

/**
 * Defensively parse a captured Kick API payload (object, array, or JSON string)
 * into normalized progress, streak, reward unpack, and channel live records.
 * Never throws on malformed or unrelated payloads.
 */
export function parseKickApiPayload(
  endpointPath: string,
  raw: unknown,
  capturedAtIso: string,
): ParsedApiPayload {
  try {
    let parsed: unknown = raw;
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (!trimmed) return {};
      parsed = JSON.parse(trimmed);
    }

    if (parsed === null || typeof parsed !== 'object') {
      return {};
    }

    const result: ParsedApiPayload = {};
    const channels = extractChannels(endpointPath, parsed);
    if (channels) {
      result.channels = channels;
    }

    if (isRecord(parsed)) {
      const candidates = collectCandidateObjects(parsed);
      const progress = extractProgress(candidates, capturedAtIso);
      if (progress) result.progress = progress;

      const streak = extractStreak(candidates, capturedAtIso);
      if (streak) result.streak = streak;

      const reward = extractReward(endpointPath, candidates, capturedAtIso);
      if (reward) result.reward = reward;
    }

    return result;
  } catch {
    return {};
  }
}
