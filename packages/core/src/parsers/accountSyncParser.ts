import type {
  CollectibleCatalogItem,
  CollectibleCatalogSource,
  DropCampaignProgress,
  ItemCategory,
  KickChallengeStatus,
  ProfileProgress,
  RarityTier,
  RewardUnpackRecord,
  StreakState,
} from '../storage/schema.js';
import {
  normalizeCaseType,
  normalizeItemCategory,
  normalizeRarityTier,
} from './dedupe.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readString(obj: Record<string, unknown>, keys: readonly string[]): string | null {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (trimmed.length > 0) return trimmed;
    }
  }
  return null;
}

function readIdString(obj: Record<string, unknown>, keys: readonly string[]): string | null {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (trimmed.length > 0) return trimmed;
    }
    if (typeof val === 'number' && Number.isFinite(val)) {
      return String(val);
    }
  }
  return null;
}

function readNumber(obj: Record<string, unknown>, keys: readonly string[]): number | null {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'number' && Number.isFinite(val)) return val;
    if (typeof val === 'string' && val.trim() !== '') {
      const parsed = Number(val);
      if (Number.isFinite(parsed)) return parsed;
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

function toIsoOrNull(raw: string | null): string | null {
  if (!raw) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/**
 * Format watch-time minutes as minutes (< 60m), hours (60m–23h 59m), or days (24h+).
 */
export function formatWatchMinutes(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes <= 0) {
    return '0m';
  }
  const total = Math.round(minutes);
  if (total < 60) {
    return `${total}m`;
  }
  if (total < 1_440) {
    const h = Math.floor(total / 60);
    const m = total % 60;
    return m > 0 ? `${h}h ${m}m` : `${h}h`;
  }
  const d = Math.floor(total / 1_440);
  const rem = total % 1_440;
  const h = Math.floor(rem / 60);
  const m = rem % 60;
  const parts = [`${d}d`];
  if (h > 0) parts.push(`${h}h`);
  if (m > 0) parts.push(`${m}m`);
  return parts.join(' ');
}

/**
 * Upgrade existing inline `+Nm` tokens >= 60 minutes inside reward labels/notes into hours/days.
 */
export function formatWatchMinutesText(text: string): string {
  if (!text) return text;
  return text.replace(/(\+)(\d+)m\b/g, (_match, plus: string, digits: string) => {
    const mins = Number(digits);
    if (!Number.isFinite(mins) || mins < 60) {
      return `${plus}${digits}m`;
    }
    return `${plus}${formatWatchMinutes(mins)}`;
  });
}

const IMAGE_URL_STRING_KEYS = [
  'image_url',
  'imageUrl',
  'icon_url',
  'iconUrl',
  'thumbnail_url',
  'thumbnailUrl',
  'asset_url',
  'assetUrl',
  'media_url',
  'mediaUrl',
  'emote_url',
  'badge_url',
  'src_url',
  'image_src',
  'preview_url',
  'artwork_url',
  'card_image_url',
  'card_url',
  'sprite_url',
  'gif_url',
  'webp_url',
  'png_url',
  'svg_url',
  'large',
  'medium',
  'small',
  'original',
  'default',
  '2x',
  '1x',
  'image',
  'icon',
  'src',
  'url',
] as const;

const IMAGE_URL_NESTED_KEYS = [
  'emote',
  'chat_emote',
  'global_emote',
  'badge',
  'global_badge',
  'collectible',
  'reward',
  'streak_recharge',
  'recharge',
  'streak',
  'winner',
  'item',
  'media',
  'asset',
  'assets',
  'metadata',
  'details',
  'urls',
  'images',
  'thumbnails',
  'sprites',
  'icon',
  'image',
  'data',
] as const;

function normalizeSafeHttpsImageUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;
  let candidate = trimmed;
  if (candidate.startsWith('//')) {
    candidate = `https:${candidate}`;
  } else if (candidate.startsWith('/')) {
    candidate = `https://kick.com${candidate}`;
  }
  if (!/^https:\/\/[a-z0-9.-]+(?:[/?#].*)?$/i.test(candidate)) {
    return null;
  }
  return candidate;
}

/**
 * Extract a sanitized HTTPS artwork/thumbnail URL from a Kick reward or collectible object.
 */
export function extractImageUrl(obj: Record<string, unknown>, depth = 0): string | null {
  for (const key of IMAGE_URL_STRING_KEYS) {
    const val = obj[key];
    if (typeof val === 'string') {
      const safe = normalizeSafeHttpsImageUrl(val);
      if (safe) return safe;
    }
  }
  if (depth >= 3) {
    return null;
  }
  for (const nestedKey of IMAGE_URL_NESTED_KEYS) {
    const val = obj[nestedKey];
    if (isRecord(val)) {
      const nestedUrl = extractImageUrl(val, depth + 1);
      if (nestedUrl) return nestedUrl;
    }
  }
  return null;
}

const INVENTORY_META_SKIP_KEYS = new Set([
  'meta',
  'pagination',
  'links',
  'page_info',
  'pageinfo',
  'cursor',
  'summary',
  'stats',
  'counts',
  'total_counts',
  'filters',
]);

const INVENTORY_CONTAINER_KEYS = new Set([
  'data',
  'items',
  'collectibles',
  'rewards',
  'inventory',
  'results',
  'records',
  'entries',
  'list',
  'catalog',
  'boxed',
  'unboxed',
  'groups',
  'categories',
  'tiers',
  'rarities',
  'sections',
  'rows',
  'history',
  'unlocked',
  'owned',
  'claimed',
  'collected',
  'locked',
  'unowned',
  'unclaimed',
  'emotes',
  'badges',
  'streaks',
  'recharges',
  'prizes',
  'mythic',
  'legendary',
  'epic',
  'rare',
  'uncommon',
  'common',
]);

const RARITY_GROUP_KEYS: Record<string, RarityTier> = {
  mythic: 'mythic',
  legendary: 'legendary',
  epic: 'epic',
  rare: 'rare',
  uncommon: 'uncommon',
  common: 'common',
};

const CATEGORY_GROUP_KEYS: Record<string, ItemCategory> = {
  emotes: 'emote',
  emote: 'emote',
  badges: 'badge',
  badge: 'badge',
  streaks: 'collectible',
  recharges: 'collectible',
  collectibles: 'collectible',
  prizes: 'prize',
  prize: 'prize',
};

const NESTED_METADATA_WRAPPER_KEYS = [
  'collectible',
  'reward',
  'winner',
  'consolation',
  'emote',
  'chat_emote',
  'global_emote',
  'badge',
  'global_badge',
  'streak',
  'streak_recharge',
  'recharge',
  'item',
  'asset',
  'media',
  'metadata',
  'details',
  'data',
  'watch_time',
] as const;

interface CollectedInventoryEntry {
  item: Record<string, unknown>;
  inheritedRarity?: RarityTier;
  inheritedUnlocked?: boolean;
  inheritedCategory?: ItemCategory;
  inheritedId?: string;
}

interface InventoryContextHint {
  rarity?: RarityTier;
  unlocked?: boolean;
  category?: ItemCategory;
  id?: string;
}

function getKeyContextPatch(rawKey: string): InventoryContextHint {
  const lower = rawKey.trim().toLowerCase();
  const patch: InventoryContextHint = {};
  if (RARITY_GROUP_KEYS[lower]) {
    patch.rarity = RARITY_GROUP_KEYS[lower];
  }
  if (lower === 'unlocked' || lower === 'owned' || lower === 'claimed' || lower === 'collected') {
    patch.unlocked = true;
  } else if (lower === 'locked' || lower === 'unowned' || lower === 'unclaimed') {
    patch.unlocked = false;
  }
  if (CATEGORY_GROUP_KEYS[lower]) {
    patch.category = CATEGORY_GROUP_KEYS[lower];
  }
  return patch;
}

function hasDirectContainerArray(obj: Record<string, unknown>): boolean {
  for (const key of Object.keys(obj)) {
    const lower = key.toLowerCase();
    if (INVENTORY_META_SKIP_KEYS.has(lower)) continue;
    const val = obj[key];
    if (Array.isArray(val) && INVENTORY_CONTAINER_KEYS.has(lower)) {
      return true;
    }
  }
  return false;
}

function hasRarityOrGroupMapChild(obj: Record<string, unknown>): boolean {
  for (const key of Object.keys(obj)) {
    const lower = key.toLowerCase();
    if (
      RARITY_GROUP_KEYS[lower] ||
      lower === 'unlocked' ||
      lower === 'locked' ||
      lower === 'owned' ||
      lower === 'unowned' ||
      lower === 'emotes' ||
      lower === 'badges' ||
      lower === 'streaks' ||
      lower === 'collectibles' ||
      lower === 'rewards'
    ) {
      const val = obj[key];
      if (Array.isArray(val) || isRecord(val)) {
        return true;
      }
    }
  }
  return false;
}

function isInventoryLeafCandidate(obj: Record<string, unknown>): boolean {
  if (hasDirectContainerArray(obj) || hasRarityOrGroupMapChild(obj)) {
    return false;
  }
  const idSignals = [
    'id',
    'uuid',
    'collectible_id',
    'collectibleId',
    'reward_id',
    'rewardId',
    'user_reward_id',
    'emote_id',
    'emoteId',
    'badge_id',
    'badgeId',
    'item_id',
    'itemId',
    'slug',
    'code',
    'key',
  ];
  const nameSignals = [
    'display_label',
    'displayLabel',
    'name',
    'title',
    'label',
    'display_name',
    'displayName',
    'source_label',
    'sourceLabel',
    'code',
    'emote_name',
    'emote_code',
    'badge_name',
    'badge_type',
    'item_name',
    'itemName',
    'reward_name',
    'rewardName',
  ];
  const hasId = idSignals.some((k) => obj[k] !== undefined && obj[k] !== null && obj[k] !== '');
  const hasName = nameSignals.some((k) => typeof obj[k] === 'string' && obj[k].trim().length > 0);
  const hasNestedLeaf = NESTED_METADATA_WRAPPER_KEYS.some(
    (k) => k !== 'data' && isRecord(obj[k]),
  );
  const hasUnlockOrArt =
    extractImageUrl(obj) !== null ||
    'owned' in obj ||
    'is_owned' in obj ||
    'unlocked' in obj ||
    'is_unlocked' in obj ||
    'unlocked_at' in obj ||
    'collected_at' in obj;

  return hasName || (hasId && hasUnlockOrArt) || hasNestedLeaf;
}

function readRarityValue(
  candidates: readonly Record<string, unknown>[],
  inheritedRarity?: RarityTier,
): RarityTier {
  const keys = ['rarity', 'rarity_tier', 'rarityTier', 'tier'] as const;
  for (const obj of candidates) {
    for (const key of keys) {
      const val = obj[key];
      if (typeof val === 'string' && val.trim().length > 0) {
        return normalizeRarityTier(val);
      }
      if (typeof val === 'number' && Number.isFinite(val)) {
        return normalizeRarityTier(val);
      }
      if (isRecord(val)) {
        const nestedLabel =
          readString(val, ['name', 'label', 'slug', 'tier']) ??
          readNumber(val, ['id', 'tier', 'level', 'order']);
        if (nestedLabel !== null) {
          return normalizeRarityTier(nestedLabel);
        }
      }
    }
  }
  return inheritedRarity ?? 'common';
}

/**
 * Recursively collect collectible/reward leaf records from flat arrays, Laravel paginated
 * wrappers, rarity-keyed objects, unlock-split objects, group arrays, and ID-keyed maps.
 */
function collectInventoryEntries(
  raw: unknown,
  ctx: InventoryContextHint = {},
  depth = 0,
  out: CollectedInventoryEntry[] = [],
): CollectedInventoryEntry[] {
  if (depth > 6 || out.length >= 2_000 || raw === null || raw === undefined) {
    return out;
  }

  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (out.length >= 2_000) break;
      if (isRecord(entry)) {
        collectInventoryEntries(entry, ctx, depth + 1, out);
      }
    }
    return out;
  }

  if (!isRecord(raw)) {
    return out;
  }

  if (isInventoryLeafCandidate(raw)) {
    out.push({
      item: raw,
      ...(ctx.rarity !== undefined ? { inheritedRarity: ctx.rarity } : {}),
      ...(ctx.unlocked !== undefined ? { inheritedUnlocked: ctx.unlocked } : {}),
      ...(ctx.category !== undefined ? { inheritedCategory: ctx.category } : {}),
      ...(ctx.id !== undefined ? { inheritedId: ctx.id } : {}),
    });
    return out;
  }

  // Group object inside a list (e.g., { rarity: 'epic', items: [...] } or { title: 'Mythic', collectibles: [...] })
  const groupRarityRaw =
    readString(raw, ['rarity', 'rarity_tier', 'tier']) ??
    readString(raw, ['name', 'title', 'label']);
  const groupRarityHint =
    groupRarityRaw && RARITY_GROUP_KEYS[groupRarityRaw.trim().toLowerCase()]
      ? RARITY_GROUP_KEYS[groupRarityRaw.trim().toLowerCase()]
      : undefined;
  const groupUnlockedBool = readBoolean(raw, ['unlocked', 'is_unlocked', 'owned', 'is_owned']);
  const groupCategoryRaw = readString(raw, ['type', 'category', 'kind']);
  const groupCategoryHint =
    groupCategoryRaw && CATEGORY_GROUP_KEYS[groupCategoryRaw.trim().toLowerCase()]
      ? CATEGORY_GROUP_KEYS[groupCategoryRaw.trim().toLowerCase()]
      : undefined;

  const baseCtx: InventoryContextHint = {
    ...ctx,
    ...(groupRarityHint !== undefined ? { rarity: groupRarityHint } : {}),
    ...(groupUnlockedBool !== null ? { unlocked: groupUnlockedBool } : {}),
    ...(groupCategoryHint !== undefined ? { category: groupCategoryHint } : {}),
  };

  for (const [key, val] of Object.entries(raw)) {
    if (out.length >= 2_000) break;
    const lower = key.toLowerCase();
    if (INVENTORY_META_SKIP_KEYS.has(lower)) continue;
    if (val === null || val === undefined || typeof val !== 'object') continue;

    const patch = getKeyContextPatch(key);
    const isIdKeyMapEntry =
      isRecord(val) &&
      !INVENTORY_CONTAINER_KEYS.has(lower) &&
      isInventoryLeafCandidate(val);

    const nextCtx: InventoryContextHint = {
      ...baseCtx,
      ...patch,
      ...(isIdKeyMapEntry ? { id: key } : {}),
    };

    if (
      Array.isArray(val) ||
      INVENTORY_CONTAINER_KEYS.has(lower) ||
      isIdKeyMapEntry ||
      isRecord(val)
    ) {
      // Only descend into non-container records if they actually contain sub-collections/leaves
      if (isRecord(val) && !INVENTORY_CONTAINER_KEYS.has(lower) && !isIdKeyMapEntry) {
        if (!hasDirectContainerArray(val) && !hasRarityOrGroupMapChild(val)) {
          continue;
        }
      }
      collectInventoryEntries(val, nextCtx, depth + 1, out);
    }
  }

  return out;
}

function collectCandidateMetadata(item: Record<string, unknown>): Record<string, unknown>[] {
  const candidates: Record<string, unknown>[] = [item];
  for (const key of NESTED_METADATA_WRAPPER_KEYS) {
    const val = item[key];
    if (isRecord(val)) {
      candidates.push(val);
    }
  }
  return candidates;
}

function normalizeCollectibleCategory(
  rawCategory: string | null,
  candidates: readonly Record<string, unknown>[],
  inheritedCategory?: ItemCategory,
): ItemCategory {
  if (rawCategory) {
    const lower = rawCategory.trim().toLowerCase();
    if (lower.includes('streak') || lower.includes('recharge')) {
      return 'collectible';
    }
    const normalized = normalizeItemCategory(rawCategory);
    if (normalized !== 'other') {
      return normalized;
    }
  }
  if (inheritedCategory) {
    return inheritedCategory;
  }
  for (const obj of candidates) {
    if (isRecord(obj.emote) || isRecord(obj.chat_emote) || isRecord(obj.global_emote)) {
      return 'emote';
    }
    if (isRecord(obj.badge) || isRecord(obj.global_badge)) {
      return 'badge';
    }
    if (isRecord(obj.watch_time) || readNumber(obj, ['watch_time_minutes', 'bonus_watch_minutes']) !== null) {
      return 'xp';
    }
  }
  return 'collectible';
}

function resolveCollectibleUnlockState(
  candidates: readonly Record<string, unknown>[],
  inheritedUnlocked?: boolean,
): { unlocked: boolean; unlockedAt: string | null } {
  const unlockTimestampKeys = [
    'unlocked_at',
    'collected_at',
    'acquired_at',
    'claimed_at',
    'owned_at',
    'earned_at',
    'user_unlocked_at',
    'unlockedAt',
    'collectedAt',
    'acquiredAt',
    'claimedAt',
  ] as const;

  let unlockedAt: string | null = null;
  let sawUnlockTimestampField = false;

  for (const obj of candidates) {
    for (const key of unlockTimestampKeys) {
      if (key in obj) {
        sawUnlockTimestampField = true;
        const val = obj[key];
        if (typeof val === 'string') {
          const iso = toIsoOrNull(val);
          if (iso && !unlockedAt) {
            unlockedAt = iso;
          }
        }
      }
    }
  }

  for (const obj of candidates) {
    const explicitPositive = readBoolean(obj, [
      'owned',
      'is_owned',
      'isOwned',
      'unlocked',
      'is_unlocked',
      'isUnlocked',
      'claimed',
      'is_claimed',
      'isClaimed',
      'acquired',
      'is_acquired',
      'has_item',
      'user_owns',
    ]);
    if (explicitPositive !== null) {
      return { unlocked: explicitPositive, unlockedAt: explicitPositive ? unlockedAt : null };
    }
    const explicitLocked = readBoolean(obj, ['locked', 'is_locked', 'isLocked']);
    if (explicitLocked !== null) {
      const unlocked = !explicitLocked;
      return { unlocked, unlockedAt: unlocked ? unlockedAt : null };
    }
  }

  for (const obj of candidates) {
    const statusStr = readString(obj, ['status', 'state', 'unlock_status']);
    if (statusStr) {
      const lower = statusStr.toLowerCase();
      if (
        lower === 'unlocked' ||
        lower === 'owned' ||
        lower === 'claimed' ||
        lower === 'collected' ||
        lower === 'acquired' ||
        lower === 'unboxed'
      ) {
        return { unlocked: true, unlockedAt };
      }
      if (
        lower === 'locked' ||
        lower === 'unowned' ||
        lower === 'unclaimed' ||
        lower === 'available'
      ) {
        return { unlocked: false, unlockedAt: null };
      }
    }
  }

  if (sawUnlockTimestampField) {
    return {
      unlocked: unlockedAt !== null,
      unlockedAt,
    };
  }

  for (const obj of candidates) {
    const count = readNumber(obj, ['count', 'quantity', 'amount', 'times_unlocked', 'owned_count']);
    if (count !== null) {
      const unlocked = count > 0;
      return { unlocked, unlockedAt: unlocked ? unlockedAt : null };
    }
  }

  if (inheritedUnlocked !== undefined) {
    return {
      unlocked: inheritedUnlocked,
      unlockedAt: inheritedUnlocked ? unlockedAt : null,
    };
  }

  return { unlocked: true, unlockedAt };
}

function unwrapDataObject(raw: unknown): Record<string, unknown> | null {
  if (!isRecord(raw)) return null;
  if (isRecord(raw.data)) return raw.data;
  return raw;
}

function unwrapDataArray(raw: unknown, altKeys: readonly string[] = []): Record<string, unknown>[] {
  if (Array.isArray(raw)) {
    return raw.filter(isRecord);
  }
  if (!isRecord(raw)) return [];
  if (Array.isArray(raw.data)) {
    return raw.data.filter(isRecord);
  }
  if (isRecord(raw.data)) {
    for (const key of altKeys) {
      if (Array.isArray(raw.data[key])) {
        return (raw.data[key] as unknown[]).filter(isRecord);
      }
    }
  }
  for (const key of altKeys) {
    if (Array.isArray(raw[key])) {
      return (raw[key] as unknown[]).filter(isRecord);
    }
  }
  return [];
}

/**
 * Parse `GET https://kick.com/api/v1/user` into userId and username.
 */
export function parseKickUserPayload(raw: unknown): {
  userId: string | null;
  username: string | null;
} {
  const root = unwrapDataObject(raw);
  if (!root) {
    return { userId: null, username: null };
  }
  const nestedUser = isRecord(root.user) ? root.user : null;
  const userId =
    readIdString(root, ['id', 'user_id', 'userId']) ??
    (nestedUser ? readIdString(nestedUser, ['id', 'user_id', 'userId']) : null);
  const username =
    readString(root, ['username', 'user_name', 'name']) ??
    (nestedUser ? readString(nestedUser, ['username', 'user_name', 'name']) : null);
  return { userId, username };
}

/**
 * Parse `GET https://web.kick.com/api/v1/gamification/user/level`.
 */
export function parseGamificationLevelPayload(
  raw: unknown,
  capturedAtIso: string,
  fallbackUsername: string | null = null,
): ProfileProgress | undefined {
  const obj = unwrapDataObject(raw);
  if (!obj) return undefined;

  const levelRaw = readNumber(obj, ['level', 'current_level', 'currentLevel']);
  if (levelRaw === null || levelRaw < 0) return undefined;
  const level = Math.floor(levelRaw);

  const progressXp = readNumber(obj, ['progress_xp', 'progressXp', 'current_xp', 'currentXp']);
  const xpToNextLevel = readNumber(obj, [
    'xp_to_next_level',
    'xpToNextLevel',
    'remaining_xp',
    'remainingXp',
    'needed_xp',
  ]);
  const totalXp = readNumber(obj, ['total_xp', 'totalXp']);
  const explicitPercent = readNumber(obj, [
    'percent_to_next_level',
    'percentToNextLevel',
    'progress_percent',
    'progressPercent',
    'percentage',
  ]);

  if (
    progressXp === null &&
    xpToNextLevel === null &&
    totalXp === null &&
    explicitPercent === null
  ) {
    return undefined;
  }

  const computedPercent =
    explicitPercent !== null
      ? explicitPercent
      : progressXp !== null && xpToNextLevel !== null && progressXp + xpToNextLevel > 0
        ? (progressXp / (progressXp + xpToNextLevel)) * 100
        : null;

  const percentToNextLevel =
    computedPercent !== null ? Math.min(100, Math.max(0, computedPercent)) : null;

  const username = readString(obj, ['username', 'user_name']) ?? fallbackUsername;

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

/**
 * Parse `GET https://web.kick.com/api/v1/gamification/streak?window_size=7`.
 */
export function parseGamificationStreakPayload(
  raw: unknown,
  capturedAtIso: string,
): Partial<StreakState> | undefined {
  const obj = unwrapDataObject(raw);
  if (!obj) return undefined;

  const currentStreakDays = readNumber(obj, [
    'current_streak',
    'streak_days',
    'currentStreakDays',
    'current_streak_days',
  ]);
  const rechargeObj = isRecord(obj.recharge) ? obj.recharge : null;
  const freezeCount =
    (rechargeObj ? readNumber(rechargeObj, ['balance', 'freezes', 'freeze_count']) : null) ??
    readNumber(obj, ['freeze_count', 'freezes', 'streak_freezes', 'freezeCount']);

  const windowObj = isRecord(obj.window) ? obj.window : null;
  const rawReset =
    readString(obj, ['daily_reset_at', 'dailyResetAtIso', 'reset_at', 'resets_at']) ??
    (windowObj ? readString(windowObj, ['ends_at', 'reset_at', 'resets_at']) : null);
  const dailyResetAtIso = toIsoOrNull(rawReset);

  if (currentStreakDays === null && freezeCount === null && dailyResetAtIso === null) {
    return undefined;
  }

  const patch: Partial<StreakState> = {
    updatedAt: capturedAtIso,
  };
  if (currentStreakDays !== null && currentStreakDays >= 0) {
    patch.currentStreakDays = Math.floor(currentStreakDays);
  }
  if (freezeCount !== null && freezeCount >= 0) {
    patch.freezeCount = Math.floor(freezeCount);
  }
  if (dailyResetAtIso !== null) {
    patch.dailyResetAtIso = dailyResetAtIso;
  }
  return patch;
}

function normalizeChallengeStatusValue(raw: string | null): KickChallengeStatus['status'] {
  const lower = (raw ?? '').toLowerCase();
  if (lower === 'claimable' || lower === 'ready' || lower === 'unlocked' || lower === 'completed') {
    return 'claimable';
  }
  if (lower === 'claimed') {
    return 'claimed';
  }
  if (lower === 'in_progress' || lower === 'in-progress' || lower === 'pending' || lower === 'active') {
    return 'in_progress';
  }
  return 'unknown';
}

function isDailyChallengeItem(obj: Record<string, unknown>, name: string, contributesToStreak: boolean): boolean {
  if (contributesToStreak) return true;
  const period = isRecord(obj.active_period) ? obj.active_period : null;
  const hasActiveBounds = Boolean(
    period && (readString(period, ['starts_at']) || readString(period, ['ends_at'])),
  );
  if (!hasActiveBounds && /\bdaily\b/i.test(name)) {
    return true;
  }
  return /\bdaily reward\b/i.test(name);
}

function extractChallengeProgressMinutes(obj: Record<string, unknown>): {
  progressMinutes: number | null;
  targetMinutes: number | null;
} {
  const condObj = isRecord(obj.condition)
    ? obj.condition
    : Array.isArray(obj.conditions) && isRecord(obj.conditions[0])
      ? obj.conditions[0]
      : null;

  const progress =
    readNumber(obj, [
      'progress_minutes',
      'progressMinutes',
      'watch_time_minutes',
      'current_minutes',
      'progress',
      'current_value',
    ]) ??
    (condObj
      ? readNumber(condObj, ['progress_minutes', 'current_value', 'progress', 'current'])
      : null);

  const target =
    readNumber(obj, [
      'target_minutes',
      'targetMinutes',
      'required_minutes',
      'goal_minutes',
      'target_value',
      'target',
    ]) ??
    (condObj
      ? readNumber(condObj, ['target_minutes', 'required_minutes', 'target_value', 'target', 'threshold'])
      : null);

  return {
    progressMinutes: progress !== null && progress >= 0 ? Math.floor(progress) : null,
    targetMinutes: target !== null && target > 0 ? Math.floor(target) : null,
  };
}

function extractWinnerOrConsolationReward(
  obj: Record<string, unknown>,
  challenge: Pick<KickChallengeStatus, 'id' | 'name' | 'contributesToStreak'>,
  capturedAtIso: string,
  cycleKey: string,
  source: 'auto_api',
): RewardUnpackRecord | undefined {
  const winner = isRecord(obj.winner) ? obj.winner : isRecord(obj.reward) ? obj.reward : null;
  const consolation = isRecord(obj.consolation) ? obj.consolation : null;
  if (!winner && !consolation) {
    return undefined;
  }

  const watchTimeObj = winner && isRecord(winner.watch_time) ? winner.watch_time : null;
  const winnerBonusMin =
    (watchTimeObj ? readNumber(watchTimeObj, ['watch_time_minutes', 'minutes']) : null) ??
    (winner ? readNumber(winner, ['watch_time_minutes', 'bonus_watch_minutes']) : null);
  const consolationBonusMin = consolation
    ? readNumber(consolation, ['watch_time_minutes', 'bonus_watch_minutes', 'minutes'])
    : null;

  const isDuplicate = consolation !== null && consolationBonusMin !== null;
  const bonusWatchMinutes = Math.max(
    0,
    Math.floor(consolationBonusMin ?? winnerBonusMin ?? 0),
  );

  const rawItemName =
    (winner ? readString(winner, ['name', 'title', 'label', 'item_name']) : null) ??
    (watchTimeObj ? `+${formatWatchMinutes(bonusWatchMinutes)} Watch Time XP` : null) ??
    (bonusWatchMinutes > 0 ? `+${formatWatchMinutes(bonusWatchMinutes)} Watch Time` : null);

  if (!rawItemName) {
    return undefined;
  }

  const caseType = challenge.contributesToStreak || isDailyChallengeItem(obj, challenge.name, challenge.contributesToStreak)
    ? 'daily'
    : 'watch_event';

  const rawCategory = winner ? readString(winner, ['type', 'category', 'item_type']) : null;
  const itemCategory = watchTimeObj
    ? 'xp'
    : normalizeItemCategory(rawCategory);
  const rawRarity =
    (winner ? readString(winner, ['rarity', 'tier', 'rarity_tier']) : null) ??
    readString(obj, ['rarity', 'tier']);
  const rarity = normalizeRarityTier(rawRarity);

  const imageUrl =
    (winner ? extractImageUrl(winner) : null) ?? extractImageUrl(obj);
  const collectibleId = winner
    ? readIdString(winner, ['collectible_id', 'collectibleId', 'item_id', 'itemId', 'id'])
    : null;

  const stableKey = `kick:challenge:${challenge.id}:${cycleKey}`;
  return {
    id: `kick-challenge:${challenge.id}:${cycleKey}`,
    dedupeKey: stableKey,
    openedAt: capturedAtIso,
    caseType,
    caseName: challenge.name || (caseType === 'daily' ? 'Daily Reward' : 'Watch Case'),
    itemName: rawItemName,
    itemCategory,
    rarity,
    isDuplicate,
    bonusWatchMinutes,
    source,
    ...(imageUrl ? { imageUrl } : {}),
    ...(collectibleId ? { collectibleId } : {}),
    ...(isDuplicate
      ? { notes: `Duplicate consolation (+${formatWatchMinutes(bonusWatchMinutes)})` }
      : {}),
  };
}

/**
 * Parse `GET https://web.kick.com/api/v1/gamification/challenges`.
 */
export function parseGamificationChallengesPayload(
  raw: unknown,
  capturedAtIso: string,
  currentCycleKey: string,
): {
  challenges: KickChallengeStatus[];
  streakPatch?: Partial<StreakState>;
  claimedRewards: RewardUnpackRecord[];
} {
  const list = unwrapDataArray(raw, ['challenges', 'items']);
  const challenges: KickChallengeStatus[] = [];
  const claimedRewards: RewardUnpackRecord[] = [];
  const streakPatch: Partial<StreakState> = {};
  let hasStreakPatch = false;

  for (const item of list) {
    const id = readIdString(item, ['id', 'challenge_id', 'challengeId']);
    if (!id) continue;

    const name = readString(item, ['name', 'title']) ?? 'Kick Reward Case';
    const description = readString(item, ['description']);
    const recurrence = readString(item, ['recurrence', 'type']);
    const contributesToStreak = readBoolean(item, ['contributes_to_streak', 'contributesToStreak']) ?? false;
    const status = normalizeChallengeStatusValue(readString(item, ['status', 'reward_status']));

    const periodObj = isRecord(item.active_period) ? item.active_period : null;
    const windowObj = isRecord(item.window) ? item.window : null;
    const eventEndsAtIso = toIsoOrNull(
      periodObj ? readString(periodObj, ['ends_at', 'end_at']) : readString(item, ['ends_at']),
    );
    const resetsAtIso = toIsoOrNull(
      windowObj ? readString(windowObj, ['ends_at', 'resets_at', 'reset_at']) : readString(item, ['resets_at', 'reset_at']),
    );

    const { progressMinutes, targetMinutes } = extractChallengeProgressMinutes(item);

    const parsedChallenge: KickChallengeStatus = {
      id,
      name,
      description,
      recurrence,
      contributesToStreak,
      status,
      progressMinutes,
      targetMinutes,
      resetsAtIso,
      eventEndsAtIso,
    };
    challenges.push(parsedChallenge);

    const isDaily = isDailyChallengeItem(item, name, contributesToStreak);
    if (isDaily) {
      if (status === 'claimed') {
        streakPatch.dailyClaimedForCycleKey = currentCycleKey;
        hasStreakPatch = true;
      }
      if (resetsAtIso) {
        streakPatch.dailyResetAtIso = resetsAtIso;
        hasStreakPatch = true;
      }
    } else if (recurrence !== 'one_off') {
      streakPatch.watchCaseName = name;
      streakPatch.watchCaseCycleKey = currentCycleKey;
      hasStreakPatch = true;
      if (progressMinutes !== null) {
        streakPatch.watchCaseProgressMinutes = progressMinutes;
      }
      if (targetMinutes !== null) {
        streakPatch.watchCaseTargetMinutes = targetMinutes;
      }
      if (status === 'claimed') {
        streakPatch.watchCaseClaimedForCycleKey = currentCycleKey;
      }
    }

    if (status === 'claimed') {
      const reward = extractWinnerOrConsolationReward(
        item,
        parsedChallenge,
        capturedAtIso,
        currentCycleKey,
        'auto_api',
      );
      if (reward) {
        claimedRewards.push(reward);
      }
    }
  }

  if (hasStreakPatch) {
    streakPatch.updatedAt = capturedAtIso;
  }

  return {
    challenges,
    ...(hasStreakPatch ? { streakPatch } : {}),
    claimedRewards,
  };
}

/**
 * Parse `POST https://web.kick.com/api/v1/gamification/challenges/{challenge_id}/claim`.
 */
export function parseChallengeClaimResponse(
  raw: unknown,
  challenge: Pick<KickChallengeStatus, 'id' | 'name' | 'contributesToStreak'>,
  capturedAtIso: string,
  cycleKey: string,
): RewardUnpackRecord | undefined {
  const obj = unwrapDataObject(raw);
  if (!obj) return undefined;

  const extracted = extractWinnerOrConsolationReward(
    obj,
    challenge,
    capturedAtIso,
    cycleKey,
    'auto_api',
  );
  if (extracted) {
    return extracted;
  }

  // Fallback if API succeeded with minimal response body
  const itemName =
    readString(obj, ['item_name', 'itemName', 'reward_name', 'name', 'title']) ??
    `${challenge.name} Reward`;
  const caseType = challenge.contributesToStreak ? 'daily' : 'watch_event';
  const imageUrl = extractImageUrl(obj);
  const collectibleId = readIdString(obj, ['collectible_id', 'collectibleId', 'item_id', 'itemId']);
  return {
    id: `kick-challenge:${challenge.id}:${cycleKey}`,
    dedupeKey: `kick:challenge:${challenge.id}:${cycleKey}`,
    openedAt: capturedAtIso,
    caseType,
    caseName: challenge.name || (caseType === 'daily' ? 'Daily Reward' : 'Watch Case'),
    itemName,
    itemCategory: 'other',
    rarity: normalizeRarityTier(readString(obj, ['rarity', 'tier'])),
    isDuplicate: readBoolean(obj, ['is_duplicate', 'duplicate']) ?? false,
    bonusWatchMinutes: Math.max(0, Math.floor(readNumber(obj, ['bonus_watch_minutes', 'watch_time_minutes']) ?? 0)),
    source: 'auto_api',
    ...(imageUrl ? { imageUrl } : {}),
    ...(collectibleId ? { collectibleId } : {}),
    notes: 'Auto-claimed Kick case',
  };
}

function readFirstStringFromCandidates(
  candidates: readonly Record<string, unknown>[],
  keys: readonly string[],
): string | null {
  for (const obj of candidates) {
    const val = readString(obj, keys);
    if (val) return val;
  }
  return null;
}

function readFirstIdFromCandidates(
  candidates: readonly Record<string, unknown>[],
  keys: readonly string[],
): string | null {
  for (const obj of candidates) {
    const val = readIdString(obj, keys);
    if (val) return val;
  }
  return null;
}

function readFirstNumberFromCandidates(
  candidates: readonly Record<string, unknown>[],
  keys: readonly string[],
): number | null {
  for (const obj of candidates) {
    const val = readNumber(obj, keys);
    if (val !== null) return val;
  }
  return null;
}

function readFirstBooleanFromCandidates(
  candidates: readonly Record<string, unknown>[],
  keys: readonly string[],
): boolean | null {
  for (const obj of candidates) {
    const val = readBoolean(obj, keys);
    if (val !== null) return val;
  }
  return null;
}

function normalizeFallbackId(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

const STREAK_RECHARGE_IMAGE_FRAGMENT = 'a3bbee0f-0181-47c3-982d-1dbeb88a51fd';

export function inferCollectibleCatalogSource(
  item: Pick<CollectibleCatalogItem, 'catalogSource' | 'imageUrl'>,
): CollectibleCatalogSource {
  if (item.catalogSource === 'collectibles' || item.catalogSource === 'drops') {
    return item.catalogSource;
  }
  const url = (item.imageUrl ?? '').toLowerCase();
  if (url.includes('/cards/') || url.includes(STREAK_RECHARGE_IMAGE_FRAGMENT)) {
    return 'collectibles';
  }
  if (
    url.includes('content.kick.com/public/rewards/thumbnails/') ||
    url.includes('files.kick.com/emotes/') ||
    url.includes('/chat/badges/') ||
    url.includes('/chat/emotes/')
  ) {
    return 'drops';
  }
  return 'collectibles';
}

function isFallbackCollectibleName(name: string): boolean {
  return /\s#[a-z0-9_-]{3,8}$/i.test(name.trim());
}

function deriveFallbackCollectibleName(
  id: string,
  imageUrl: string | null,
  rarity: RarityTier,
  itemCategory: ItemCategory,
  rawCat?: string | null,
): string {
  if (
    (rawCat && /streak|recharge/i.test(rawCat)) ||
    (imageUrl && imageUrl.toLowerCase().includes(STREAK_RECHARGE_IMAGE_FRAGMENT))
  ) {
    return 'Streak Recharge';
  }
  if (imageUrl) {
    const pathname = imageUrl.replace(/^https?:\/\/[^/?#]+/i, '').split(/[?#]/)[0] ?? '';
    const lastSeg = pathname.split('/').pop() ?? '';
    const rawStem = lastSeg.replace(/\.[a-z0-9]+$/i, '').trim();
    const cleanedCardStem = rawStem
      .replace(
        /_(?:mythic|myth|legendary|leg|epic|rare|uncommon|common)?_?card(?:_[0-9a-f]+)?$/i,
        '',
      )
      .trim();
    const stem = cleanedCardStem || rawStem;
    const lower = stem.toLowerCase();
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(stem);
    const isHexHash = /^[0-9a-f]{16,}$/i.test(stem);
    const isGeneric = /^(?:card|image|icon|thumbnail|emote|badge|placeholder|placeholderxp|default|asset)$/i.test(
      lower,
    );
    if (stem.length >= 2 && stem.length <= 48 && !isUuid && !isHexHash && !isGeneric) {
      return stem.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
    }
  }
  const rarityLabel = rarity.charAt(0).toUpperCase() + rarity.slice(1);
  const catLabel = itemCategory.charAt(0).toUpperCase() + itemCategory.slice(1);
  const suffix = id.replace(/[^a-z0-9]/gi, '').slice(-4).toLowerCase() || 'item';
  return `${rarityLabel} ${catLabel} #${suffix.padStart(4, '0')}`;
}

/**
 * Parse `GET https://web.kick.com/api/v1/gamification/collectibles` into the full catalog
 * (both unlocked and locked collectibles with artwork URLs) plus owned inventory records.
 */
export function parseCollectiblesInventoryPayload(
  raw: unknown,
  capturedAtIso: string,
): {
  totalCount: number;
  ownedCount: number;
  catalog: CollectibleCatalogItem[];
  rewards: RewardUnpackRecord[];
} {
  const entries = collectInventoryEntries(raw);
  const catalog: CollectibleCatalogItem[] = [];
  const rewards: RewardUnpackRecord[] = [];
  const seenIds = new Set<string>();

  for (const entry of entries) {
    const { item, inheritedRarity, inheritedUnlocked, inheritedCategory, inheritedId } = entry;
    const candidates = collectCandidateMetadata(item);

    const explicitName = readFirstStringFromCandidates(candidates, [
      'display_label',
      'displayLabel',
      'name',
      'title',
      'label',
      'display_name',
      'displayName',
      'code',
      'emote_name',
      'emote_code',
      'badge_name',
      'badge_type',
      'item_name',
      'itemName',
      'reward_name',
      'rewardName',
      'key',
      'slug',
    ]);
    const id =
      readFirstIdFromCandidates(candidates, [
        'id',
        'uuid',
        'collectible_id',
        'collectibleId',
        'reward_id',
        'rewardId',
        'emote_id',
        'emoteId',
        'badge_id',
        'badgeId',
        'item_id',
        'itemId',
        'slug',
        'code',
        'key',
        'name',
      ]) ??
      inheritedId ??
      (explicitName ? normalizeFallbackId(explicitName) : null);

    if (!id || seenIds.has(id)) continue;

    const imageUrl = extractImageUrl(item);
    const { unlocked, unlockedAt } = resolveCollectibleUnlockState(candidates, inheritedUnlocked);
    const rarity = readRarityValue(candidates, inheritedRarity);
    const rawCat = readFirstStringFromCandidates(candidates, [
      'type',
      'category',
      'kind',
      'item_type',
      'reward_type',
    ]);
    const itemCategory = normalizeCollectibleCategory(rawCat, candidates, inheritedCategory);

    // Require either an explicit name or real collectible signals (artwork / unlock / rarity / category)
    if (
      !explicitName &&
      !imageUrl &&
      !('owned' in item) &&
      !('unlocked' in item) &&
      !('rarity' in item) &&
      !rawCat
    ) {
      continue;
    }

    seenIds.add(id);
    const name =
      explicitName ?? deriveFallbackCollectibleName(id, imageUrl, rarity, itemCategory, rawCat);
    const description = readFirstStringFromCandidates(candidates, [
      'description',
      'subtitle',
      'tooltip',
    ]);

    catalog.push({
      id,
      name,
      itemCategory,
      rarity,
      unlocked,
      unlockedAt: unlocked ? unlockedAt : null,
      imageUrl,
      catalogSource: 'collectibles',
      ...(description ? { description } : {}),
    });

    if (!unlocked) continue;

    rewards.push({
      id: `kick-collectible:${id}`,
      dedupeKey: `kick:collectible:${id}`,
      openedAt: unlockedAt ?? capturedAtIso,
      caseType: 'other',
      caseName: 'Kick Inventory (Collectible)',
      itemName: name,
      itemCategory,
      rarity,
      isDuplicate: false,
      bonusWatchMinutes: 0,
      source: 'auto_api',
      ...(imageUrl ? { imageUrl } : {}),
      collectibleId: id,
      notes: 'Synced from Kick Inventory',
    });
  }

  return {
    totalCount: catalog.length,
    ownedCount: rewards.length,
    catalog,
    rewards,
  };
}

/**
 * Merge incoming Kick Collectibles Catalog snapshots into existing catalog without losing
 * known items, unlock flags, unlock timestamps, or artwork URLs.
 */
export function mergeCollectiblesCatalog(
  existing: readonly CollectibleCatalogItem[],
  incoming: readonly CollectibleCatalogItem[],
): CollectibleCatalogItem[] {
  const hasRealItems =
    existing.some((c) => c?.id && !c.id.startsWith('dom-')) ||
    incoming.some((c) => c?.id && !c.id.startsWith('dom-'));

  const byId = new Map<string, CollectibleCatalogItem>();
  const explicitCollectibleIds = new Set<string>();
  for (const item of existing) {
    if (!item || !item.id) continue;
    if (hasRealItems && item.id.startsWith('dom-')) continue;
    if (item.catalogSource === 'collectibles') {
      explicitCollectibleIds.add(item.id);
    }
    const upgradedName = isFallbackCollectibleName(item.name)
      ? deriveFallbackCollectibleName(item.id, item.imageUrl, item.rarity, item.itemCategory)
      : item.name;
    const inferredSource = inferCollectibleCatalogSource(item);
    byId.set(item.id, {
      ...item,
      name: upgradedName,
      catalogSource: inferredSource,
    });
  }
  for (const inc of incoming) {
    if (!inc || !inc.id) continue;
    if (hasRealItems && inc.id.startsWith('dom-')) continue;
    if (inc.catalogSource === 'collectibles') {
      explicitCollectibleIds.add(inc.id);
    }
    const prev = byId.get(inc.id);
    const incSource = inferCollectibleCatalogSource(inc);
    if (!prev) {
      const incUpgradedName = isFallbackCollectibleName(inc.name)
        ? deriveFallbackCollectibleName(inc.id, inc.imageUrl, inc.rarity, inc.itemCategory)
        : inc.name;
      byId.set(inc.id, {
        ...inc,
        name: incUpgradedName,
        catalogSource: incSource,
      });
      continue;
    }
    const prevSource = inferCollectibleCatalogSource(prev);
    const unlocked = Boolean(prev.unlocked || inc.unlocked);
    const unlockedAt = !unlocked
      ? null
      : prev.unlockedAt && inc.unlockedAt
        ? Date.parse(inc.unlockedAt) < Date.parse(prev.unlockedAt)
          ? inc.unlockedAt
          : prev.unlockedAt
        : prev.unlockedAt ?? inc.unlockedAt;
    const mergedName =
      inc.name && !isFallbackCollectibleName(inc.name)
        ? inc.name
        : prev.name && !isFallbackCollectibleName(prev.name)
          ? prev.name
          : inc.name || prev.name;
    // Prefer official Daily Collectibles portrait artwork over Drops square thumbnails when both exist,
    // while allowing explicit incoming 'drops' to correct legacy items without an explicit 'collectibles' tag.
    const resolvedSource: CollectibleCatalogSource =
      inc.catalogSource === 'drops' && !explicitCollectibleIds.has(inc.id)
        ? 'drops'
        : prevSource === 'collectibles' || incSource === 'collectibles'
          ? 'collectibles'
          : 'drops';
    const resolvedImageUrl =
      prevSource === 'collectibles' && incSource === 'drops' && prev.imageUrl
        ? prev.imageUrl
        : inc.imageUrl ?? prev.imageUrl ?? null;
    const sourceLabel = inc.sourceLabel ?? prev.sourceLabel ?? null;

    byId.set(inc.id, {
      id: inc.id,
      name: mergedName,
      itemCategory: inc.itemCategory !== 'other' ? inc.itemCategory : prev.itemCategory,
      rarity: inc.rarity || prev.rarity,
      unlocked,
      unlockedAt: unlockedAt ?? null,
      imageUrl: resolvedImageUrl,
      catalogSource: resolvedSource,
      ...(sourceLabel ? { sourceLabel } : {}),
      ...(inc.description ?? prev.description
        ? { description: inc.description ?? prev.description }
        : {}),
    });
  }
  return Array.from(byId.values());
}

/**
 * Create missing RewardUnpackRecord entries for every unlocked item in the Collectibles Catalog
 * so historical collectibles always appear in Unpack History & Rarity Distribution.
 */
export function buildBacklogRewardsFromCatalog(
  catalog: readonly CollectibleCatalogItem[],
  existingRewards: readonly RewardUnpackRecord[],
  capturedAtIso: string,
): RewardUnpackRecord[] {
  const existingCollectibleIds = new Set<string>();
  const existingDedupeKeys = new Set<string>();
  for (const r of existingRewards) {
    if (r.collectibleId) existingCollectibleIds.add(r.collectibleId);
    if (r.dedupeKey) existingDedupeKeys.add(r.dedupeKey);
  }

  const out: RewardUnpackRecord[] = [];
  for (const item of catalog) {
    if (!item || !item.id || !item.name || !item.unlocked) continue;
    const dedupeKey = `kick:collectible:${item.id}`;
    if (existingCollectibleIds.has(item.id) || existingDedupeKeys.has(dedupeKey)) {
      continue;
    }
    existingCollectibleIds.add(item.id);
    existingDedupeKeys.add(dedupeKey);
    out.push({
      id: `kick-collectible:${item.id}`,
      dedupeKey,
      openedAt: item.unlockedAt ?? capturedAtIso,
      caseType: 'other',
      caseName: 'Kick Inventory (Collectible)',
      itemName: item.name,
      itemCategory: item.itemCategory,
      rarity: item.rarity,
      isDuplicate: false,
      bonusWatchMinutes: 0,
      source: 'auto_api',
      ...(item.imageUrl ? { imageUrl: item.imageUrl } : {}),
      collectibleId: item.id,
      notes: 'Synced from Kick Inventory',
    });
  }
  return out;
}

/**
 * Parse `GET https://web.kick.com/api/v2/rewards`, `GET https://web.kick.com/api/v1/rewards`,
 * or `GET https://web.kick.com/api/v1/rewards/boxed`.
 */
export function parseUserRewardsInventoryPayload(
  raw: unknown,
  capturedAtIso: string,
  opts?: { boxed?: boolean },
): {
  totalCount: number;
  boxedIds: string[];
  rewards: RewardUnpackRecord[];
  catalog: CollectibleCatalogItem[];
} {
  const entries = collectInventoryEntries(raw);
  const boxedIds: string[] = [];
  const rewards: RewardUnpackRecord[] = [];
  const catalog: CollectibleCatalogItem[] = [];
  const seenIds = new Set<string>();
  const seenCatalogIds = new Set<string>();

  for (const entry of entries) {
    const { item, inheritedRarity, inheritedCategory, inheritedId } = entry;
    const candidates = collectCandidateMetadata(item);

    const watchTimeObj = isRecord(item.watch_time)
      ? item.watch_time
      : isRecord(item.winner) && isRecord(item.winner.watch_time)
        ? item.winner.watch_time
        : null;
    const consolationBonusMin = isRecord(item.consolation)
      ? readNumber(item.consolation, ['watch_time_minutes', 'bonus_watch_minutes', 'minutes'])
      : null;
    const bonusWatchMinutes = Math.max(
      0,
      Math.floor(
        consolationBonusMin ??
          (watchTimeObj ? readNumber(watchTimeObj, ['watch_time_minutes', 'minutes']) : null) ??
          readFirstNumberFromCandidates(candidates, [
            'bonus_watch_minutes',
            'bonusWatchMinutes',
            'watch_time_minutes',
            'watchTimeMinutes',
            'minutes',
          ]) ??
          0,
      ),
    );
    const isDuplicate =
      (consolationBonusMin !== null && consolationBonusMin > 0) ||
      (readFirstBooleanFromCandidates(candidates, [
        'is_duplicate',
        'isDuplicate',
        'duplicate',
      ]) ??
        false);

    const explicitItemName = readFirstStringFromCandidates(candidates, [
      'display_label',
      'displayLabel',
      'name',
      'title',
      'label',
      'display_name',
      'displayName',
      'item_name',
      'itemName',
      'reward_name',
      'rewardName',
      'code',
      'emote_name',
      'emote_code',
      'badge_name',
      'badge_type',
    ]);
    const itemName =
      explicitItemName ??
      (watchTimeObj && bonusWatchMinutes > 0
        ? `+${formatWatchMinutes(bonusWatchMinutes)} Watch Time XP`
        : bonusWatchMinutes > 0
          ? `+${formatWatchMinutes(bonusWatchMinutes)} Watch Time`
          : null);

    const id =
      readFirstIdFromCandidates(candidates, [
        'id',
        'uuid',
        'reward_id',
        'rewardId',
        'user_reward_id',
        'userRewardId',
        'unpack_id',
        'collectible_id',
        'collectibleId',
        'challenge_id',
        'slug',
        'code',
      ]) ??
      inheritedId ??
      (itemName ? normalizeFallbackId(itemName) : null);

    if (!id || !itemName || seenIds.has(id)) continue;
    seenIds.add(id);

    if (opts?.boxed) {
      boxedIds.push(id);
    }

    const rewardType =
      readFirstStringFromCandidates(candidates, [
        'reward_type',
        'rewardType',
        'case_type',
        'caseType',
        'type',
        'source',
      ]) ?? '';
    const caseName =
      readFirstStringFromCandidates(candidates, [
        'source_label',
        'sourceLabel',
        'case_name',
        'caseName',
        'challenge_name',
        'challengeName',
        'source_name',
        'sourceName',
        'campaign_name',
        'campaignName',
      ]) ??
      (opts?.boxed
        ? 'Boxed Kick Reward'
        : rewardType
          ? `Kick Reward (${rewardType})`
          : 'Kick Rewards Inventory');
    const caseType = normalizeCaseType(caseName || rewardType);

    const winnerObj = isRecord(item.winner) ? item.winner : null;
    const rawCategory =
      readFirstStringFromCandidates(candidates, ['item_type', 'itemType', 'category', 'kind']) ??
      (winnerObj ? readString(winnerObj, ['type']) : null) ??
      readFirstStringFromCandidates(candidates, ['reward_type', 'type']);
    const itemCategory: ItemCategory = watchTimeObj
      ? 'xp'
      : rawCategory
        ? normalizeCollectibleCategory(rawCategory, candidates, inheritedCategory ?? 'prize')
        : inheritedCategory ?? 'prize';

    const rarity = readRarityValue(candidates, inheritedRarity);
    const openedAt =
      toIsoOrNull(
        readFirstStringFromCandidates(candidates, [
          'claimed_at',
          'opened_at',
          'unlocked_at',
          'collected_at',
          'acquired_at',
          'won_at',
          'earned_at',
          'received_at',
          'created_at',
          'updated_at',
        ]),
      ) ?? capturedAtIso;
    const imageUrl = extractImageUrl(item);
    const collectibleId = readFirstIdFromCandidates(candidates, [
      'collectible_id',
      'collectibleId',
      'reward_id',
      'rewardId',
      'emote_id',
      'emoteId',
      'badge_id',
      'badgeId',
    ]);

    rewards.push({
      id: `kick-reward:${id}`,
      dedupeKey: `kick:reward:${id}`,
      openedAt,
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
      notes: opts?.boxed
        ? 'Boxed Kick Reward'
        : isDuplicate && bonusWatchMinutes > 0
          ? `Duplicate consolation (+${formatWatchMinutes(bonusWatchMinutes)})`
          : 'Synced from Kick Rewards',
    });

    if (
      collectibleId &&
      (itemCategory === 'emote' || itemCategory === 'badge' || itemCategory === 'collectible') &&
      !opts?.boxed
    ) {
      if (!seenCatalogIds.has(collectibleId)) {
        seenCatalogIds.add(collectibleId);
        catalog.push({
          id: collectibleId,
          name: itemName,
          itemCategory,
          rarity,
          unlocked: true,
          unlockedAt: openedAt,
          imageUrl,
          catalogSource: 'drops',
          ...(caseName ? { sourceLabel: caseName } : {}),
        });
      }
    }
  }

  return {
    totalCount: rewards.length,
    boxedIds,
    rewards,
    catalog,
  };
}

/**
 * Extract all claimed Drop rewards across scanned Kick Drop campaigns into deduplicated RewardUnpackRecords.
 */
export function extractClaimedDropRewards(
  campaigns: readonly DropCampaignProgress[],
  capturedAtIso: string,
): RewardUnpackRecord[] {
  const out: RewardUnpackRecord[] = [];
  for (const camp of campaigns) {
    for (const reward of camp.rewards) {
      if (!reward.claimed) continue;
      out.push({
        id: `kick-drop:${camp.id}:${reward.id}`,
        dedupeKey: `kick:drop:${camp.id}:${reward.id}`,
        openedAt: camp.updatedAt || capturedAtIso,
        caseType: 'watch_event',
        caseName: `Drop: ${camp.name}`,
        itemName: reward.name,
        itemCategory: reward.itemCategory ?? 'prize',
        rarity: 'rare',
        isDuplicate: false,
        bonusWatchMinutes: 0,
        source: 'auto_api',
        ...(reward.imageUrl ? { imageUrl: reward.imageUrl } : {}),
        notes: camp.categoryName ? `Kick Drop (${camp.categoryName})` : 'Kick Drop',
      });
    }
  }
  return out;
}
