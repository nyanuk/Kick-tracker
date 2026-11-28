import type { KeeperConfig } from '../storage/schema.js';

export interface ChannelLiveInfo {
  slug: string;
  displayName?: string;
  isLive: boolean;
  isFollowed?: boolean;
  category?: string | null;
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
    const targetCategory = config.fallbackCategory?.trim().toLowerCase() ?? '';
    if (!targetCategory) return null;
    const matched = Object.values(liveMap).filter(
      (info) =>
        isHealthyLive(info) && (info.category?.trim().toLowerCase() ?? '') === targetCategory,
    );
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

  // Anti-flap hysteresis: stay on current healthy live fallback stream instead of channel-hopping.
  if (
    currentSource === 'fallback' &&
    config.fallbackMode !== 'none' &&
    normalizedCurrent !== null &&
    isHealthyLive(normalizedLiveMap[normalizedCurrent])
  ) {
    return {
      targetSlug: normalizedCurrent,
      source: 'fallback',
      reason: 'stay_current',
      shouldNavigate: false,
    };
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
