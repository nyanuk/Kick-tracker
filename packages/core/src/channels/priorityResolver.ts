import {
  DEFAULT_CATEGORY_247_KEYWORDS,
  type DropCampaignProgress,
  type KeeperConfig,
} from '../storage/schema.js';

export interface ChannelLiveInfo {
  slug: string;
  displayName?: string;
  isLive: boolean;
  isFollowed?: boolean;
  category?: string | null;
  categorySlug?: string | null;
  streamTitle?: string | null;
  viewerCount?: number;
  livestreamId?: string | null;
  /** IVS HLS master playlist for the live stream, when the API exposed one. */
  playbackUrl?: string | null;
  /** Pusher chatroom id, used to subscribe to the channel{Q}s live chat. */
  chatroomId?: number | null;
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
    | 'drop_campaign_selected'
    | 'category_mismatch_hop'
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

function isChannelEligibleForDrop(
  info: ChannelLiveInfo,
  campaign: DropCampaignProgress,
): boolean {
  if (!isHealthyLive(info)) return false;
  if (campaign.eligibleChannelSlugs.length > 0) {
    return campaign.eligibleChannelSlugs.includes(info.slug.toLowerCase());
  }
  const targetCategory = campaign.categorySlug || campaign.categoryName;
  if (targetCategory) {
    return matchesCategoryNameOrSlug(info, targetCategory);
  }
  return false;
}

function selectDropEligibleChannel(
  config: KeeperConfig,
  liveMap: Record<string, ChannelLiveInfo>,
  campaign: DropCampaignProgress,
  normalizedPriorities: readonly string[],
  excludedSlugs?: ReadonlySet<string>,
): { slug: string; isPriority: boolean } | null {
  const isAvailable = (info: ChannelLiveInfo | undefined): info is ChannelLiveInfo =>
    Boolean(info && (!excludedSlugs || !excludedSlugs.has(info.slug)) && isChannelEligibleForDrop(info, campaign));

  for (const prioSlug of normalizedPriorities) {
    const info = liveMap[prioSlug];
    if (isAvailable(info)) {
      return { slug: prioSlug, isPriority: true };
    }
  }

  const eligible = Object.values(liveMap).filter(isAvailable);
  if (eligible.length === 0) return null;

  if (config.prefer247InCategory) {
    const matched247 = eligible.filter((info) =>
      matchesFarmingKeywords(info, config.categoryMatchKeywords),
    );
    if (matched247.length > 0) {
      const top247 = pickTopByViewers(matched247);
      if (top247) return { slug: top247.slug, isPriority: false };
    }
  }

  const top = pickTopByViewers(eligible);
  return top ? { slug: top.slug, isPriority: false } : null;
}

function selectFallbackChannel(
  config: KeeperConfig,
  liveMap: Record<string, ChannelLiveInfo>,
  excludedSlugs?: ReadonlySet<string>,
): string | null {
  const notExcluded = (slug: string): boolean => !excludedSlugs || !excludedSlugs.has(slug);

  if (config.fallbackMode === 'none') {
    return null;
  }

  if (config.fallbackMode === 'followed') {
    const followed = Object.values(liveMap).filter(
      (info) => isHealthyLive(info) && info.isFollowed === true && notExcluded(info.slug),
    );
    return pickTopByViewers(followed)?.slug ?? null;
  }

  if (config.fallbackMode === 'category') {
    const targetCategory = config.fallbackCategory?.trim() ?? '';
    if (!targetCategory) return null;
    const matched = Object.values(liveMap).filter(
      (info) =>
        isHealthyLive(info) &&
        notExcluded(info.slug) &&
        matchesCategoryNameOrSlug(info, targetCategory),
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
      if (slug && notExcluded(slug) && isHealthyLive(liveMap[slug])) {
        return slug;
      }
    }
    return null;
  }

  return null;
}

/**
 * Resolve the next target Kick channel using autonomous drop targeting (when
 * enabled), priority ordering, immediate snap-back on higher-priority
 * preemption, category-switch hopping, and anti-flap fallback hysteresis.
 */
export function resolveTargetChannel(
  config: KeeperConfig,
  liveMap: Record<string, ChannelLiveInfo>,
  currentSlug: string | null,
  currentSource: 'priority' | 'fallback' | 'manual' | 'none',
  activeDropCampaign: DropCampaignProgress | null = null,
  excludedSlugs?: ReadonlySet<string>,
): TargetResolution {
  const normalizedLiveMap = normalizeLiveMap(liveMap);
  const normalizedPriorities = config.priorityChannels.map(normalizeSlug).filter(Boolean);
  const normalizedCurrent = currentSlug ? normalizeSlug(currentSlug) || null : null;
  const notExcluded = (slug: string): boolean => !excludedSlugs || !excludedSlugs.has(slug);

  // Autonomous Drops Mode: prioritize active incomplete Drop campaign category/channels.
  if (config.autoDropsEnabled && activeDropCampaign) {
    const currentInfo = normalizedCurrent ? normalizedLiveMap[normalizedCurrent] : undefined;
    const currentHealthy = Boolean(currentInfo && isHealthyLive(currentInfo) && notExcluded(currentInfo.slug));
    const currentEligible = Boolean(
      currentHealthy && currentInfo && isChannelEligibleForDrop(currentInfo, activeDropCampaign),
    );

    const bestDrop = selectDropEligibleChannel(
      config,
      normalizedLiveMap,
      activeDropCampaign,
      normalizedPriorities,
      excludedSlugs,
    );

    if (currentEligible && normalizedCurrent && currentInfo) {
      // Upgrade if a higher-priority drop-eligible priority channel came online,
      // or if a 24/7 drop channel is preferred over a non-24/7 fallback.
      if (bestDrop && bestDrop.slug !== normalizedCurrent) {
        const curPrioIdx = normalizedPriorities.indexOf(normalizedCurrent);
        const bestPrioIdx = normalizedPriorities.indexOf(bestDrop.slug);
        const betterPriorityLive =
          bestPrioIdx !== -1 && (curPrioIdx === -1 || bestPrioIdx < curPrioIdx);
        const upgradeTo247 =
          curPrioIdx === -1 &&
          config.prefer247InCategory === true &&
          !matchesFarmingKeywords(currentInfo, config.categoryMatchKeywords) &&
          matchesFarmingKeywords(normalizedLiveMap[bestDrop.slug], config.categoryMatchKeywords);

        if (betterPriorityLive || upgradeTo247) {
          return {
            targetSlug: bestDrop.slug,
            source: bestDrop.isPriority ? 'priority' : 'fallback',
            reason: 'drop_campaign_selected',
            shouldNavigate: true,
          };
        }
      }

      return {
        targetSlug: normalizedCurrent,
        source: normalizedPriorities.includes(normalizedCurrent) ? 'priority' : 'fallback',
        reason: 'stay_current',
        shouldNavigate: false,
      };
    }

    if (bestDrop) {
      const switchedDueToMismatch =
        currentHealthy &&
        currentInfo !== undefined &&
        !isChannelEligibleForDrop(currentInfo, activeDropCampaign) &&
        config.hopOnCategoryMismatch !== false;
      return {
        targetSlug: bestDrop.slug,
        source: bestDrop.isPriority ? 'priority' : 'fallback',
        reason: switchedDueToMismatch ? 'category_mismatch_hop' : 'drop_campaign_selected',
        shouldNavigate: normalizedCurrent !== bestDrop.slug,
      };
    }
  }

  const bestPriorityIndex = normalizedPriorities.findIndex(
    (slug) => notExcluded(slug) && isHealthyLive(normalizedLiveMap[slug]),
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
  // unless category mismatch hopping applies or prefer247InCategory wants a 24/7 stream upgrade.
  let switchedDueToCategoryMismatch = false;
  if (
    currentSource === 'fallback' &&
    config.fallbackMode !== 'none' &&
    normalizedCurrent !== null &&
    notExcluded(normalizedCurrent) &&
    isHealthyLive(normalizedLiveMap[normalizedCurrent])
  ) {
    const currentInfo = normalizedLiveMap[normalizedCurrent];
    const hasCategoryMismatch =
      config.fallbackMode === 'category' &&
      Boolean(config.fallbackCategory) &&
      config.hopOnCategoryMismatch !== false &&
      !matchesCategoryNameOrSlug(currentInfo, config.fallbackCategory!);

    const replacementInCategoryExists =
      hasCategoryMismatch &&
      Object.values(normalizedLiveMap).some(
        (info) =>
          isHealthyLive(info) &&
          info.slug !== normalizedCurrent &&
          notExcluded(info.slug) &&
          matchesCategoryNameOrSlug(info, config.fallbackCategory!),
      );

    if (replacementInCategoryExists) {
      switchedDueToCategoryMismatch = true;
    } else {
      const shouldUpgradeTo247 =
        config.fallbackMode === 'category' &&
        config.prefer247InCategory === true &&
        !matchesFarmingKeywords(currentInfo, config.categoryMatchKeywords) &&
        Object.values(normalizedLiveMap).some(
          (info) =>
            isHealthyLive(info) &&
            notExcluded(info.slug) &&
            Boolean(config.fallbackCategory) &&
            matchesCategoryNameOrSlug(info, config.fallbackCategory!) &&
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
  }

  const fallbackSlug = selectFallbackChannel(config, normalizedLiveMap, excludedSlugs);
  if (fallbackSlug !== null) {
    const alreadyOnTarget = normalizedCurrent === fallbackSlug;
    return {
      targetSlug: fallbackSlug,
      source: 'fallback',
      reason: alreadyOnTarget
        ? 'stay_current'
        : switchedDueToCategoryMismatch
          ? 'category_mismatch_hop'
          : 'fallback_selected',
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
