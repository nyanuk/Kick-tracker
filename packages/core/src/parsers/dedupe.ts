import { RARITY_META, RARITY_ORDER } from '../rewards/rarity.js';
import type {
  CaseType,
  CaptureSource,
  ItemCategory,
  RarityTier,
  RewardUnpackRecord,
} from '../storage/schema.js';

const DEDUPE_BUCKET_MS = 120_000;

function normalizeText(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Normalize a raw case title or type string into a canonical `CaseType`.
 */
export function normalizeCaseType(raw: string | null | undefined): CaseType {
  if (!raw) return 'other';
  const normalized = normalizeText(raw);
  if (!normalized) return 'other';
  if (normalized === 'daily' || normalized.includes('daily')) return 'daily';
  if (
    normalized === 'watch_event' ||
    normalized === 'watch-event' ||
    normalized.includes('watch') ||
    normalized.includes('sunset') ||
    normalized.includes('hour')
  ) {
    return 'watch_event';
  }
  return 'other';
}

/**
 * Normalize a raw item type/category label into a canonical `ItemCategory`.
 */
export function normalizeItemCategory(raw: string | null | undefined): ItemCategory {
  if (!raw) return 'other';
  const normalized = normalizeText(raw);
  if (!normalized) return 'other';
  if (normalized.includes('emote')) return 'emote';
  if (normalized.includes('badge')) return 'badge';
  if (
    normalized.includes('collectible') ||
    normalized.includes('avatar') ||
    normalized.includes('sticker')
  ) {
    return 'collectible';
  }
  if (normalized.includes('prize') || normalized.includes('merch') || normalized.includes('gift')) {
    return 'prize';
  }
  if (/\bxp\b/.test(normalized) || normalized.includes('watch time') || normalized.includes('minute')) {
    return 'xp';
  }
  return 'other';
}

/**
 * Resolve a canonical `RarityTier` from a dot index (0..5) and/or color/label hint.
 */
export function normalizeRarityTier(
  rawTierOrHint?: string | number | null,
  dotIndex?: number | null,
): RarityTier {
  if (typeof dotIndex === 'number' && Number.isInteger(dotIndex) && dotIndex >= 0 && dotIndex < RARITY_ORDER.length) {
    return RARITY_ORDER[dotIndex];
  }

  if (typeof rawTierOrHint === 'number' && Number.isInteger(rawTierOrHint)) {
    if (rawTierOrHint >= 0 && rawTierOrHint < RARITY_ORDER.length) {
      return RARITY_ORDER[rawTierOrHint];
    }
  }

  if (typeof rawTierOrHint === 'string') {
    const normalized = normalizeText(rawTierOrHint);
    if (normalized) {
      for (const tier of RARITY_ORDER) {
        if (normalized === tier || normalized.includes(tier)) {
          // Check 'uncommon' before 'common' since 'uncommon' contains 'common'
          if (tier === 'common' && normalized.includes('uncommon')) continue;
          return tier;
        }
      }

      if (
        normalized.includes('gradient') ||
        normalized.includes('rainbow') ||
        normalized.includes('prismatic') ||
        normalized.includes('#ec4899') ||
        normalized.includes('#8b5cf6')
      ) {
        return 'mythic';
      }
      if (
        normalized.includes('#f59e0b') ||
        normalized.includes('245, 158, 11') ||
        normalized.includes('gold') ||
        normalized.includes('amber') ||
        normalized.includes('orange') ||
        normalized.includes('yellow')
      ) {
        return 'legendary';
      }
      if (
        normalized.includes('#ef4444') ||
        normalized.includes('239, 68, 68') ||
        normalized.includes('red') ||
        normalized.includes('crimson') ||
        normalized.includes('rose')
      ) {
        return 'epic';
      }
      if (
        normalized.includes('#3b82f6') ||
        normalized.includes('59, 130, 246') ||
        normalized.includes('blue') ||
        normalized.includes('cyan') ||
        normalized.includes('sky')
      ) {
        return 'rare';
      }
      if (
        normalized.includes('#22c55e') ||
        normalized.includes('34, 197, 94') ||
        normalized.includes('green') ||
        normalized.includes('emerald') ||
        normalized.includes('lime')
      ) {
        return 'uncommon';
      }
      if (
        normalized.includes('#9ca3af') ||
        normalized.includes('156, 163, 175') ||
        normalized.includes('gray') ||
        normalized.includes('grey') ||
        normalized.includes('slate') ||
        normalized.includes('zinc')
      ) {
        return 'common';
      }
    }
  }

  return 'common';
}

/**
 * Build a deterministic deduplication key for a reward unpack using a 2-minute time bucket.
 */
export function buildRewardDedupeKey(
  caseType: CaseType,
  itemName: string,
  openedAtIso: string,
): string {
  const ms = Date.parse(openedAtIso);
  const bucket = Number.isFinite(ms) ? Math.floor(ms / DEDUPE_BUCKET_MS) : 0;
  const normalizedItem = normalizeText(itemName);
  return `${caseType}:${normalizedItem}:${bucket}`;
}

function pickRicherString(primary: string, secondary: string): string {
  const trimmedPrimary = primary.trim();
  const trimmedSecondary = secondary.trim();
  if (!trimmedPrimary) return trimmedSecondary;
  if (!trimmedSecondary) return trimmedPrimary;
  return trimmedSecondary.length > trimmedPrimary.length ? trimmedSecondary : trimmedPrimary;
}

function pickHigherSource(a: CaptureSource, b: CaptureSource): CaptureSource {
  const priority: Record<CaptureSource, number> = {
    auto_api: 3,
    auto_dom: 2,
    manual: 1,
  };
  return priority[a] >= priority[b] ? a : b;
}

function mergeRewardNotes(existingRaw?: string, incomingRaw?: string): string | undefined {
  const seen = new Set<string>();
  const parts: string[] = [];
  for (const raw of [existingRaw, incomingRaw]) {
    if (!raw) continue;
    for (const part of raw.split(';')) {
      const trimmed = part.trim();
      if (trimmed && !seen.has(trimmed)) {
        seen.add(trimmed);
        parts.push(trimmed);
      }
    }
  }
  return parts.length > 0 ? parts.join('; ') : undefined;
}

function mergeRewardRecords(
  existing: RewardUnpackRecord,
  incoming: RewardUnpackRecord,
): RewardUnpackRecord {
  const existingBonus =
    Number.isFinite(existing.bonusWatchMinutes) && existing.bonusWatchMinutes > 0
      ? existing.bonusWatchMinutes
      : 0;
  const incomingBonus =
    Number.isFinite(incoming.bonusWatchMinutes) && incoming.bonusWatchMinutes > 0
      ? incoming.bonusWatchMinutes
      : 0;

  const rarity =
    RARITY_META[incoming.rarity].rank > RARITY_META[existing.rarity].rank
      ? incoming.rarity
      : existing.rarity;

  const itemCategory =
    existing.itemCategory !== 'other' ? existing.itemCategory : incoming.itemCategory;

  const caseType = existing.caseType !== 'other' ? existing.caseType : incoming.caseType;

  const notes = mergeRewardNotes(existing.notes, incoming.notes);

  const imageUrl = existing.imageUrl || incoming.imageUrl;
  const collectibleId = existing.collectibleId || incoming.collectibleId;

  return {
    id: existing.id || incoming.id,
    dedupeKey: existing.dedupeKey || incoming.dedupeKey,
    openedAt: existing.openedAt || incoming.openedAt,
    caseType,
    caseName: pickRicherString(existing.caseName, incoming.caseName),
    itemName: pickRicherString(existing.itemName, incoming.itemName),
    itemCategory,
    rarity,
    isDuplicate: existing.isDuplicate || incoming.isDuplicate,
    bonusWatchMinutes: Math.max(existingBonus, incomingBonus),
    source: pickHigherSource(existing.source, incoming.source),
    ...(imageUrl ? { imageUrl } : {}),
    ...(collectibleId ? { collectibleId } : {}),
    ...(notes !== undefined ? { notes } : {}),
  };
}

/**
 * Insert or merge a reward unpack record by `dedupeKey`, preserving richer fields
 * when simultaneous API and DOM captures observe the same case opening.
 */
export function upsertRewardUnpack(
  records: RewardUnpackRecord[],
  incoming: RewardUnpackRecord,
): { records: RewardUnpackRecord[]; inserted: boolean } {
  const incomingKey =
    incoming.dedupeKey ||
    buildRewardDedupeKey(incoming.caseType, incoming.itemName, incoming.openedAt);

  const normalizedIncoming: RewardUnpackRecord =
    incoming.dedupeKey === incomingKey ? incoming : { ...incoming, dedupeKey: incomingKey };

  const matchIndex = records.findIndex((record) => {
    const existingKey =
      record.dedupeKey || buildRewardDedupeKey(record.caseType, record.itemName, record.openedAt);
    return existingKey === incomingKey;
  });

  if (matchIndex === -1) {
    return {
      records: [...records, normalizedIncoming],
      inserted: true,
    };
  }

  const nextRecords = records.slice();
  nextRecords[matchIndex] = mergeRewardRecords(records[matchIndex], normalizedIncoming);
  return {
    records: nextRecords,
    inserted: false,
  };
}
