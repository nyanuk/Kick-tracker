import type {
  CollectibleCatalogItem,
  DropCampaignProgress,
  KickChallengeStatus,
  ProfileProgress,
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
  'image',
  'icon',
  'src',
  'url',
] as const;

const IMAGE_URL_NESTED_KEYS = [
  'emote',
  'badge',
  'collectible',
  'reward',
  'item',
  'media',
  'asset',
  'assets',
  'icon',
  'image',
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
  if (depth >= 2) {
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
  const items = unwrapDataArray(raw, ['collectibles', 'items', 'inventory']);
  const catalog: CollectibleCatalogItem[] = [];
  const rewards: RewardUnpackRecord[] = [];
  const seenIds = new Set<string>();

  for (const item of items) {
    const nestedMeta =
      (isRecord(item.collectible) ? item.collectible : null) ??
      (isRecord(item.emote) ? item.emote : null) ??
      (isRecord(item.badge) ? item.badge : null);

    const id =
      readIdString(item, ['id', 'collectible_id', 'collectibleId', 'slug', 'name']) ??
      (nestedMeta ? readIdString(nestedMeta, ['id', 'slug', 'name']) : null);
    const name =
      readString(item, ['name', 'title', 'label']) ??
      (nestedMeta ? readString(nestedMeta, ['name', 'title', 'label']) : null);
    if (!id || !name || seenIds.has(id)) continue;
    seenIds.add(id);

    const explicitOwned =
      readBoolean(item, ['owned', 'is_owned', 'isOwned', 'unlocked', 'is_unlocked', 'isUnlocked']) ??
      (nestedMeta ? readBoolean(nestedMeta, ['owned', 'unlocked']) : null);
    const explicitUnlockedAt = toIsoOrNull(
      readString(item, ['collected_at', 'unlocked_at', 'acquired_at', 'created_at', 'updated_at']),
    );
    const unlocked = explicitOwned !== null ? explicitOwned : true;

    const rarity = normalizeRarityTier(
      readString(item, ['rarity', 'rarity_tier', 'tier']) ??
        (nestedMeta ? readString(nestedMeta, ['rarity', 'rarity_tier', 'tier']) : null),
    );
    const itemCategory = normalizeItemCategory(
      readString(item, ['type', 'category', 'kind']) ??
        (nestedMeta ? readString(nestedMeta, ['type', 'category', 'kind']) : null) ??
        'collectible',
    );
    const imageUrl =
      extractImageUrl(item) ?? (nestedMeta ? extractImageUrl(nestedMeta) : null);
    const description =
      readString(item, ['description', 'subtitle']) ??
      (nestedMeta ? readString(nestedMeta, ['description']) : null);

    catalog.push({
      id,
      name,
      itemCategory,
      rarity,
      unlocked,
      unlockedAt: unlocked ? (explicitUnlockedAt ?? null) : null,
      imageUrl,
      ...(description ? { description } : {}),
    });

    if (!unlocked) continue;

    rewards.push({
      id: `kick-collectible:${id}`,
      dedupeKey: `kick:collectible:${id}`,
      openedAt: explicitUnlockedAt ?? capturedAtIso,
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
  const byId = new Map<string, CollectibleCatalogItem>();
  for (const item of existing) {
    if (!item || !item.id) continue;
    byId.set(item.id, { ...item });
  }
  for (const inc of incoming) {
    if (!inc || !inc.id) continue;
    const prev = byId.get(inc.id);
    if (!prev) {
      byId.set(inc.id, { ...inc });
      continue;
    }
    const unlocked = Boolean(prev.unlocked || inc.unlocked);
    const unlockedAt = !unlocked
      ? null
      : prev.unlockedAt && inc.unlockedAt
        ? Date.parse(inc.unlockedAt) < Date.parse(prev.unlockedAt)
          ? inc.unlockedAt
          : prev.unlockedAt
        : prev.unlockedAt ?? inc.unlockedAt;
    byId.set(inc.id, {
      id: inc.id,
      name: inc.name || prev.name,
      itemCategory: inc.itemCategory !== 'other' ? inc.itemCategory : prev.itemCategory,
      rarity: inc.rarity || prev.rarity,
      unlocked,
      unlockedAt: unlockedAt ?? null,
      imageUrl: inc.imageUrl ?? prev.imageUrl ?? null,
      ...(inc.description ?? prev.description
        ? { description: inc.description ?? prev.description }
        : {}),
    });
  }
  return Array.from(byId.values());
}

/**
 * Parse `GET https://web.kick.com/api/v2/rewards` or `GET https://web.kick.com/api/v1/rewards/boxed`.
 */
export function parseUserRewardsInventoryPayload(
  raw: unknown,
  capturedAtIso: string,
  opts?: { boxed?: boolean },
): { totalCount: number; boxedIds: string[]; rewards: RewardUnpackRecord[] } {
  const items = unwrapDataArray(raw, ['rewards', 'items']);
  const boxedIds: string[] = [];
  const rewards: RewardUnpackRecord[] = [];
  const seenIds = new Set<string>();

  for (const item of items) {
    const id = readIdString(item, ['id', 'reward_id', 'rewardId', 'user_reward_id']);
    const nestedReward = isRecord(item.reward) ? item.reward : null;
    const itemName =
      readString(item, ['name', 'title', 'item_name', 'reward_name']) ??
      (nestedReward ? readString(nestedReward, ['name', 'title']) : null);
    if (!id || !itemName || seenIds.has(id)) continue;
    seenIds.add(id);

    if (opts?.boxed) {
      boxedIds.push(id);
    }

    const rewardType =
      readString(item, ['reward_type', 'rewardType', 'type']) ??
      (nestedReward ? readString(nestedReward, ['reward_type', 'type']) : null) ??
      '';
    const caseName =
      readString(item, ['case_name', 'caseName', 'source_name', 'campaign_name']) ??
      (opts?.boxed ? 'Boxed Kick Reward' : rewardType ? `Kick Reward (${rewardType})` : 'Kick Rewards Inventory');
    const caseType = normalizeCaseType(caseName || rewardType);
    const itemCategory = normalizeItemCategory(
      readString(item, ['item_type', 'category', 'reward_type']) ??
        (nestedReward ? readString(nestedReward, ['category', 'type']) : null) ??
        'prize',
    );
    const rarity = normalizeRarityTier(
      readString(item, ['rarity', 'tier']) ??
        (nestedReward ? readString(nestedReward, ['rarity', 'tier']) : null),
    );
    const isDuplicate = readBoolean(item, ['is_duplicate', 'duplicate']) ?? false;
    const bonusWatchMinutes = Math.max(
      0,
      Math.floor(readNumber(item, ['bonus_watch_minutes', 'watch_time_minutes']) ?? 0),
    );
    const openedAt =
      toIsoOrNull(readString(item, ['claimed_at', 'unlocked_at', 'created_at', 'updated_at'])) ??
      capturedAtIso;
    const imageUrl =
      extractImageUrl(item) ?? (nestedReward ? extractImageUrl(nestedReward) : null);
    const collectibleId =
      readIdString(item, ['collectible_id', 'collectibleId']) ??
      (nestedReward ? readIdString(nestedReward, ['collectible_id', 'collectibleId']) : null);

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
      notes: opts?.boxed ? 'Boxed Kick Reward' : 'Synced from Kick Rewards',
    });
  }

  return {
    totalCount: rewards.length,
    boxedIds,
    rewards,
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
        itemCategory: 'prize',
        rarity: 'rare',
        isDuplicate: false,
        bonusWatchMinutes: 0,
        source: 'auto_api',
        notes: camp.categoryName ? `Kick Drop (${camp.categoryName})` : 'Kick Drop',
      });
    }
  }
  return out;
}
