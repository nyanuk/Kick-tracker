import { DEFAULT_CATEGORY_247_KEYWORDS, type KeeperConfig } from '../storage/schema.js';

export interface ChannelLiveInfo {
  slug: string;
  displayName?: string;
  isLive: boolean;
  isFollowed?: boolean;
  category?: string | null;
  categorySlug?: string | null;
  streamTitle?: string | null;
  viewerCount?: number;
  hasError?: boolean;
}

export interface TargetResolution {
  targetSlug: string | null;
  source: 'priority' | 'fallback' | 'none';
  reason:
    | 'stay_current'
    | 'priority_selected'
    | 'priority_snapback'
    | 'fallback_selected'
    | 'all_offline';
  shouldNavigate: boolean;
}

function normalizeSlug(slug: string): string {
  return slug.trim().toLowerCase();
}

function isHealthyLive(info: ChannelLiveInfo | undefined): info is ChannelLiveInfo {
  return Boolean(info && info.isLive && info.hasError !== true);
}

function normalizeLiveMap(
  liveMap: Record<string, ChannelLiveInfo>,
): Record<string, ChannelLiveInfo> {
  const normalized: Record<string, ChannelLiveInfo> = {};
  for (const [key, info] of Object.entries(liveMap)) {
    if (!info) continue;
    const slug = normalizeSlug(info.slug || key);
    if (!slug) continue;
    normalized[slug] = { ...info, slug };
  }
  return normalized;
}

/**
 * Convert a Kick category display name into a URL-safe subcategory slug
 * (e.g. `'Just Chatting'` -> `'just-chatting'`, `'Slots & Casino'` -> `'slots-casino'`).
 */
export function normalizeCategorySlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/&/g, ' ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Determine whether a channel belongs to the target Kick category by comparing
 * both display name and normalized category slug.
 */
export function matchesCategoryNameOrSlug(
  info: ChannelLiveInfo,
  targetCategory: string,
): boolean {
  const targetRaw = targetCategory.trim().toLowerCase();
  if (!targetRaw) return false;
  const targetSlug = normalizeCategorySlug(targetRaw);

  const infoCat = info.category?.trim().toLowerCase() ?? '';
  const infoCatSlug =
    info.categorySlug?.trim().toLowerCase() ??
    (infoCat ? normalizeCategorySlug(infoCat) : '');

  if (infoCat && infoCat === targetRaw) return true;
  if (targetSlug && infoCatSlug && infoCatSlug === targetSlug) return true;
  return false;
}

const SLASH_24_7_RE = /\b24\s*[/\-x×]\s*7\b/i;
const HOURS_24_RE = /(?:^|[^0-9])24\s*h(?:r|rs|our|ours)?\b/i;
const COMPACT_247_RE = /(?:^|[^0-9])247(?:[^0-9]|$)/i;

function matchesSingleKeyword(haystack: string, keyword: string): boolean {
  const trimmed = keyword.trim().toLowerCase();
  if (!trimmed) return false;
  if (trimmed === '24/7' || trimmed === '24-7' || trimmed === '24x7') {
    return SLASH_24_7_RE.test(haystack);
  }
  if (trimmed === '24h' || trimmed === '24hr' || trimmed === '24hrs') {
    return HOURS_24_RE.test(haystack);
  }
  if (trimmed === '247') {
    return COMPACT_247_RE.test(haystack);
  }
  return haystack.includes(trimmed);
}

/**
 * Determine whether a channel's slug, display name, or stream title matches any
 * configured 24/7 or farming keywords.
 */
export function matchesFarmingKeywords(
  info: ChannelLiveInfo,
  keywords?: readonly string[],
): boolean {
  const activeKeywords =
    keywords && keywords.length > 0 ? keywords : DEFAULT_CATEGORY_247_KEYWORDS;
  const haystack = `${info.slug} ${info.displayName ?? ''} ${info.streamTitle ?? ''}`.toLowerCase();
  return activeKeywords.some((kw) => matchesSingleKeyword(haystack, kw));
}

function pickTopByViewers(candidates: ChannelLiveInfo[]): ChannelLiveInfo | null {
  if (candidates.length === 0) return null;
  const sorted = [...candidates].sort((a, b) => {
    const viewersA = typeof a.viewerCount === 'number' && Number.isFinite(a.viewerCount) ? a.viewerCount : 0;
    const viewersB = typeof b.viewerCount === 'number' && Number.isFinite(b.viewerCount) ? b.viewerCount : 0;
    if (viewersB !== viewersA) return viewersB - viewersA;
    return a.slug.localeCompare(b.slug);
  });
  return sorted[0];
}

function selectFallbackChannel(
  config: KeeperConfig,
  liveMap: Record<string, ChannelLiveInfo>,
): string | null {
  if (config.fallbackMode === 'none') {
    return null;
  }

  if (config.fallbackMode === 'followed') {
    const followed = Object.values(liveMap).filter(
      (info) => isHealthyLive(info) && info.isFollowed === true,
    );
    return pickTopByViewers(followed)?.slug ?? null;
  }

  if (config.fallbackMode === 'category') {
    const targetCategory = config.fallbackCategory?.trim() ?? '';
    if (!targetCategory) return null;
    const matched = Object.values(liveMap).filter(
      (info) => isHealthyLive(info) && matchesCategoryNameOrSlug(info, targetCategory),
    );
    if (config.prefer247InCategory) {
      const matched247 = matched.filter((info) =>
        matchesFarmingKeywords(info, config.categoryMatchKeywords),
      );
      if (matched247.length > 0) {
        return pickTopByViewers(matched247)?.slug ?? null;
      }
    }
    return pickTopByViewers(matched)?.slug ?? null;
  }

  if (config.fallbackMode === 'backup_list') {
    for (const rawSlug of config.fallbackChannels) {
      const slug = normalizeSlug(rawSlug);
      if (slug && isHealthyLive(liveMap[slug])) {
        return slug;
      }
    }
    return null;
  }

  return null;
}

/**
 * Resolve the next target Kick channel using priority ordering, immediate
 * snap-back on higher-priority preemption, and anti-flap fallback hysteresis.
 */
export function resolveTargetChannel(
  config: KeeperConfig,
  liveMap: Record<string, ChannelLiveInfo>,
  currentSlug: string | null,
  currentSource: 'priority' | 'fallback' | 'manual' | 'none',
): TargetResolution {
  const normalizedLiveMap = normalizeLiveMap(liveMap);
  const normalizedPriorities = config.priorityChannels.map(normalizeSlug).filter(Boolean);
  const normalizedCurrent = currentSlug ? normalizeSlug(currentSlug) || null : null;

  const bestPriorityIndex = normalizedPriorities.findIndex((slug) =>
    isHealthyLive(normalizedLiveMap[slug]),
  );

  if (bestPriorityIndex !== -1) {
    const bestPrioritySlug = normalizedPriorities[bestPriorityIndex];
    if (normalizedCurrent === bestPrioritySlug) {
      return {
        targetSlug: bestPrioritySlug,
        source: 'priority',
        reason: 'stay_current',
        shouldNavigate: false,
      };
    }

    const currentPriorityIndex =
      normalizedCurrent !== null ? normalizedPriorities.indexOf(normalizedCurrent) : -1;
    const isSnapback =
      currentSource === 'fallback' ||
      (currentSource === 'priority' &&
        currentPriorityIndex !== -1 &&
        bestPriorityIndex < currentPriorityIndex);

    return {
      targetSlug: bestPrioritySlug,
      source: 'priority',
      reason: isSnapback ? 'priority_snapback' : 'priority_selected',
      shouldNavigate: true,
    };
  }

  // Anti-flap hysteresis: stay on current healthy live fallback stream instead of channel-hopping,
  // unless prefer247InCategory is enabled and the current fallback is non-24/7 while a 24/7 stream is live.
  if (
    currentSource === 'fallback' &&
    config.fallbackMode !== 'none' &&
    normalizedCurrent !== null &&
    isHealthyLive(normalizedLiveMap[normalizedCurrent])
  ) {
    const currentInfo = normalizedLiveMap[normalizedCurrent];
    const shouldUpgradeTo247 =
      config.fallbackMode === 'category' &&
      config.prefer247InCategory === true &&
      !matchesFarmingKeywords(currentInfo, config.categoryMatchKeywords) &&
      Object.values(normalizedLiveMap).some(
        (info) =>
          isHealthyLive(info) &&
          config.fallbackCategory &&
          matchesCategoryNameOrSlug(info, config.fallbackCategory) &&
          matchesFarmingKeywords(info, config.categoryMatchKeywords),
      );

    if (!shouldUpgradeTo247) {
      return {
        targetSlug: normalizedCurrent,
        source: 'fallback',
        reason: 'stay_current',
        shouldNavigate: false,
      };
    }
  }

  const fallbackSlug = selectFallbackChannel(config, normalizedLiveMap);
  if (fallbackSlug !== null) {
    const alreadyOnTarget = normalizedCurrent === fallbackSlug;
    return {
      targetSlug: fallbackSlug,
      source: 'fallback',
      reason: alreadyOnTarget ? 'stay_current' : 'fallback_selected',
      shouldNavigate: !alreadyOnTarget,
    };
  }

  return {
    targetSlug: normalizedPriorities[0] ?? null,
    source: 'none',
    reason: 'all_offline',
    shouldNavigate: false,
  };
}
