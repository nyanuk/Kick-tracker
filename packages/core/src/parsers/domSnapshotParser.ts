import type { ProfileProgress, RewardUnpackRecord, StreakState } from '../storage/schema.js';
import {
  buildRewardDedupeKey,
  normalizeCaseType,
  normalizeItemCategory,
  normalizeRarityTier,
} from './dedupe.js';

export interface DomProfileSnapshot {
  username?: string | null;
  progressLine?: string | null;
  streakText?: string | null;
  freezeText?: string | null;
}

export interface DomRewardsModalSnapshot {
  caseTitle?: string | null;
  subtitleText?: string | null;
  outcomeHeading?: string | null;
  bonusWatchText?: string | null;
  itemTypeText?: string | null;
  itemNameText?: string | null;
  activeRarityDotIndex?: number | null;
  activeRarityColorHint?: string | null;
  resetFooterText?: string | null;
  claimButtonAvailable?: boolean;
}

const MS_PER_DAY = 86_400_000;
const YEAR_ROLLOVER_PAST_THRESHOLD_MS = 180 * MS_PER_DAY;

const MONTH_INDEX: Record<string, number> = {
  jan: 0,
  feb: 1,
  mar: 2,
  apr: 3,
  may: 4,
  jun: 5,
  jul: 6,
  aug: 7,
  sep: 8,
  oct: 9,
  nov: 10,
  dec: 11,
};

function cleanText(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function parseLeadingCount(text: string | null | undefined): number | null {
  const cleaned = cleanText(text);
  if (!cleaned) return null;
  const match = /(?:^|\b)x?\s*(\d+)\b/i.exec(cleaned);
  if (!match) return null;
  const num = Number.parseInt(match[1], 10);
  return Number.isFinite(num) && num >= 0 ? num : null;
}

function parseBonusWatchMinutes(text: string | null | undefined): number {
  const cleaned = cleanText(text);
  if (!cleaned) return 0;

  let totalMinutes = 0;
  const hoursMatch = /(?:^|[\s+])(\d+(?:\.\d+)?)\s*h(?:ours?|rs?)?(?=\s|\d|$)/i.exec(cleaned);
  if (hoursMatch) {
    const hours = Number.parseFloat(hoursMatch[1]);
    if (Number.isFinite(hours) && hours > 0) {
      totalMinutes += Math.round(hours * 60);
    }
  }

  const minsMatch = /(\d+(?:\.\d+)?)\s*m(?:in(?:utes?)?)?\b/i.exec(cleaned);
  if (minsMatch) {
    const mins = Number.parseFloat(minsMatch[1]);
    if (Number.isFinite(mins) && mins > 0) {
      totalMinutes += Math.round(mins);
    }
  }

  return totalMinutes;
}

function parseResetFooterIso(
  footerText: string | null | undefined,
  capturedAtIso: string,
): string | undefined {
  const cleaned = cleanText(footerText);
  if (!cleaned) return undefined;

  const capturedMs = Date.parse(capturedAtIso);
  if (!Number.isFinite(capturedMs)) return undefined;

  const match =
    /resets\s+at\s+([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(\d{1,2}):(\d{2})\s*(AM|PM)\b/i.exec(cleaned);
  if (!match) return undefined;

  const monthKey = match[1].slice(0, 3).toLowerCase();
  const monthIndex = MONTH_INDEX[monthKey];
  if (monthIndex === undefined) return undefined;

  const day = Number.parseInt(match[2], 10);
  const rawHour = Number.parseInt(match[3], 10);
  const minute = Number.parseInt(match[4], 10);
  const meridiem = match[5].toUpperCase();

  if (day < 1 || day > 31 || rawHour < 1 || rawHour > 12 || minute < 0 || minute > 59) {
    return undefined;
  }

  let hour24 = rawHour % 12;
  if (meridiem === 'PM') {
    hour24 += 12;
  }

  let year = new Date(capturedMs).getUTCFullYear();
  let candidateMs = Date.UTC(year, monthIndex, day, hour24, minute, 0, 0);
  if (capturedMs - candidateMs > YEAR_ROLLOVER_PAST_THRESHOLD_MS) {
    year += 1;
    candidateMs = Date.UTC(year, monthIndex, day, hour24, minute, 0, 0);
  }

  const checkDate = new Date(candidateMs);
  if (checkDate.getUTCMonth() !== monthIndex || checkDate.getUTCDate() !== day) {
    return undefined;
  }

  return checkDate.toISOString();
}

function parseWatchTargetMinutes(subtitleText: string | null | undefined): number | undefined {
  const cleaned = cleanText(subtitleText);
  if (!cleaned) return undefined;

  const hourMatch = /\bfor\s+(\d+(?:\.\d+)?)\s*hours?\b/i.exec(cleaned);
  if (hourMatch) {
    const hours = Number.parseFloat(hourMatch[1]);
    if (Number.isFinite(hours) && hours > 0) {
      return Math.round(hours * 60);
    }
  }

  const minMatch = /\bfor\s+(\d+)\s*min(?:ute)?s?\b/i.exec(cleaned);
  if (minMatch) {
    const mins = Number.parseInt(minMatch[1], 10);
    if (Number.isFinite(mins) && mins > 0) {
      return mins;
    }
  }

  return undefined;
}

/**
 * Parse Kick profile drawer DOM text into normalized progress and streak fields.
 */
export function parseDomProfileSnapshot(
  snapshot: DomProfileSnapshot,
  capturedAtIso: string,
): { progress?: ProfileProgress; streak?: Partial<StreakState> } {
  const result: { progress?: ProfileProgress; streak?: Partial<StreakState> } = {};

  const username = cleanText(snapshot.username);
  const progressLine = cleanText(snapshot.progressLine);
  if (progressLine) {
    const match = /(\d+(?:\.\d+)?)\s*%\s*towards\s*(?:Lvl|Level)\s*(\d+)/i.exec(progressLine);
    if (match) {
      const rawPercent = Number.parseFloat(match[1]);
      const targetLevel = Number.parseInt(match[2], 10);
      if (Number.isFinite(rawPercent) && Number.isFinite(targetLevel) && targetLevel >= 1) {
        result.progress = {
          username,
          level: targetLevel - 1,
          progressXp: null,
          xpToNextLevel: null,
          totalXp: null,
          percentToNextLevel: Math.min(100, Math.max(0, rawPercent)),
          source: 'dom',
          updatedAt: capturedAtIso,
        };
      }
    }
  }

  const currentStreakDays = parseLeadingCount(snapshot.streakText);
  const freezeCount = parseLeadingCount(snapshot.freezeText);
  if (currentStreakDays !== null || freezeCount !== null) {
    const streak: Partial<StreakState> = { updatedAt: capturedAtIso };
    if (currentStreakDays !== null) streak.currentStreakDays = currentStreakDays;
    if (freezeCount !== null) streak.freezeCount = freezeCount;
    result.streak = streak;
  }

  return result;
}

/**
 * Parse a Kick Rewards / Case modal DOM snapshot into streak cycle metadata
 * and, when an unpacked item is present, a deduplicatable `RewardUnpackRecord`.
 */
export function parseDomRewardsModalSnapshot(
  snapshot: DomRewardsModalSnapshot,
  capturedAtIso: string,
): { streak?: Partial<StreakState>; reward?: RewardUnpackRecord } {
  const result: { streak?: Partial<StreakState>; reward?: RewardUnpackRecord } = {};

  const caseTitle = cleanText(snapshot.caseTitle);
  const subtitleText = cleanText(snapshot.subtitleText);
  const outcomeHeading = cleanText(snapshot.outcomeHeading);
  const itemName = cleanText(snapshot.itemNameText);
  const itemTypeText = cleanText(snapshot.itemTypeText);

  const combinedCaseContext = [caseTitle, subtitleText, cleanText(snapshot.resetFooterText)]
    .filter(Boolean)
    .join(' ');
  const caseType = normalizeCaseType(caseTitle ?? combinedCaseContext);

  const dailyResetAtIso = parseResetFooterIso(snapshot.resetFooterText, capturedAtIso);
  const watchTargetMinutes = parseWatchTargetMinutes(subtitleText);
  const isWatchCase =
    caseType === 'watch_event' ||
    (caseTitle !== null && !/daily/i.test(caseTitle) && /case|watch/i.test(combinedCaseContext));

  if (dailyResetAtIso !== undefined || isWatchCase || watchTargetMinutes !== undefined) {
    const streak: Partial<StreakState> = { updatedAt: capturedAtIso };
    if (dailyResetAtIso !== undefined) {
      streak.dailyResetAtIso = dailyResetAtIso;
    }
    if (isWatchCase && caseTitle) {
      streak.watchCaseName = caseTitle;
    }
    if (watchTargetMinutes !== undefined) {
      streak.watchCaseTargetMinutes = watchTargetMinutes;
    }
    result.streak = streak;
  }

  if (itemName) {
    const effectiveCaseType =
      caseType !== 'other' ? caseType : normalizeCaseType(combinedCaseContext);
    const isDuplicate =
      (outcomeHeading !== null && /already have|duplicate/i.test(outcomeHeading)) ||
      (subtitleText !== null && /already have|duplicate/i.test(subtitleText));

    const bonusWatchMinutes = parseBonusWatchMinutes(snapshot.bonusWatchText);
    const itemCategory = normalizeItemCategory(itemTypeText);
    const rarity = normalizeRarityTier(
      snapshot.activeRarityColorHint,
      snapshot.activeRarityDotIndex,
    );
    const dedupeKey = buildRewardDedupeKey(effectiveCaseType, itemName, capturedAtIso);

    result.reward = {
      id: `dom:${dedupeKey}`,
      dedupeKey,
      openedAt: capturedAtIso,
      caseType: effectiveCaseType,
      caseName: caseTitle ?? '',
      itemName,
      itemCategory,
      rarity,
      isDuplicate,
      bonusWatchMinutes,
      source: 'auto_dom',
    };
  }

  return result;
}
