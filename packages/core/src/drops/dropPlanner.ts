import type {
  DropCampaignProgress,
  DropRewardProgress,
  ItemCategory,
  KeeperConfig,
} from '../storage/schema.js';
import {
  matchesCategoryNameOrSlug,
  matchesFarmingKeywords,
  normalizeCategorySlug,
  type ChannelLiveInfo,
} from '../channels/priorityResolver.js';

const MS_PER_MINUTE = 60_000;
const SHORT_WINDOW_TOTAL_MINUTES = 24 * 60;
const SHORT_WINDOW_REMAINING_MINUTES = 12 * 60;
const TIGHT_WINDOW_MINUTES = 7 * 24 * 60;
const TIGHT_SLACK_MINUTES = 72 * 60;

export interface DropRewardCalculation {
  reward: DropRewardProgress;
  remainingMinutes: number;
  percentComplete: number;
  etaFinishIso: string | null;
  achievableBeforeEnd: boolean;
  slackMinutes: number | null;
}

export type DropScheduleEntryState =
  | 'farming'
  | 'queued'
  | 'waiting_live'
  | 'upcoming'
  | 'partial'
  | 'impossible'
  | 'completed'
  | 'excluded';

export interface DropCampaignScheduleEntry {
  campaign: DropCampaignProgress;
  state: DropScheduleEntryState;
  queueOrder: number | null;
  startsInMinutes: number | null;
  windowRemainingMinutes: number | null;
  windowTotalMinutes: number | null;
  isShortWindow: boolean;
  neededWatchMinutes: number;
  achievableWatchMinutes: number;
  achievableRewardsCount: number;
  unclaimedRewardsCount: number;
  slackMinutes: number | null;
  scheduledStartIso: string | null;
  scheduledFinishIso: string | null;
  willCompleteAllInQueue: boolean;
  hasLiveEligibleChannel: boolean | null;
  liveEligibleChannels: ChannelLiveInfo[];
  recommendedChannelSlug: string | null;
  rewardCalculations: DropRewardCalculation[];
}

export interface DropSchedulePlan {
  generatedAtIso: string;
  entries: DropCampaignScheduleEntry[];
  activeTarget: DropCampaignProgress | null;
  nextUpcoming: DropCampaignScheduleEntry | null;
  waitingForLive: DropCampaignScheduleEntry[];
  totals: {
    activeCount: number;
    upcomingCount: number;
    completedCount: number;
    totalWatchMinutesNeeded: number;
    upcomingWatchMinutesNeeded: number;
    activeBadgesRemaining: number;
    activeEmotesRemaining: number;
    activeOtherRemaining: number;
    allActiveCanFinishInTime: boolean;
    estimatedAllDoneIso: string | null;
  };
}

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

function extractArray(payload: unknown): Record<string, unknown>[] {
  if (Array.isArray(payload)) {
    return payload.filter(isRecord);
  }
  if (isRecord(payload)) {
    for (const key of ['data', 'campaigns', 'items', 'results']) {
      if (Array.isArray(payload[key])) {
        return payload[key].filter(isRecord);
      }
    }
  }
  return [];
}

function toIsoOrNull(raw: string | null): string | null {
  if (!raw) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function inferDropRewardCategory(rewardObj: Record<string, unknown>, name: string): ItemCategory {
  const typeText = (
    readString(rewardObj, ['type', 'reward_type', 'rewardType', 'category', 'kind']) ?? ''
  ).toLowerCase();
  const combined = `${typeText} ${name.toLowerCase()}`;
  if (combined.includes('badge')) return 'badge';
  if (combined.includes('emote')) return 'emote';
  if (combined.includes('collectible') || combined.includes('card')) return 'collectible';
  return 'prize';
}

function extractDropRewardImageUrl(rewardObj: Record<string, unknown>): string | null {
  const direct = readString(rewardObj, [
    'image_url',
    'imageUrl',
    'icon_url',
    'iconUrl',
    'thumbnail_url',
    'thumbnailUrl',
    'image',
  ]);
  if (direct) return direct;
  if (isRecord(rewardObj.image)) {
    const nested = readString(rewardObj.image, ['url', 'src', 'image_url']);
    if (nested) return nested;
  }
  return null;
}

function extractEligibleChannelSlugs(campaign: Record<string, unknown>): string[] {
  const rawChannels = Array.isArray(campaign.channels) ? campaign.channels : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of rawChannels) {
    if (!isRecord(entry)) continue;
    const rawSlug =
      readString(entry, ['slug', 'channel_slug', 'channelSlug']) ??
      (isRecord(entry.user) ? readString(entry.user, ['username', 'slug']) : null);
    if (!rawSlug) continue;
    const slug = rawSlug.toLowerCase();
    if (!seen.has(slug)) {
      seen.add(slug);
      out.push(slug);
    }
  }
  return out;
}

function parseFiniteMsOrNull(iso: string | null): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function sortCampaignsForDisplay(campaigns: DropCampaignProgress[]): DropCampaignProgress[] {
  const statusRank: Record<DropCampaignProgress['status'], number> = {
    active: 0,
    upcoming: 1,
    completed: 2,
    expired: 3,
  };
  return campaigns.sort((a, b) => {
    if (a.status !== b.status) {
      return statusRank[a.status] - statusRank[b.status];
    }
    if (a.status === 'upcoming') {
      const startA = parseFiniteMsOrNull(a.startsAt) ?? Infinity;
      const startB = parseFiniteMsOrNull(b.startsAt) ?? Infinity;
      if (startA !== startB) return startA - startB;
    }
    if (a.remainingMinutes !== b.remainingMinutes) {
      return a.remainingMinutes - b.remainingMinutes;
    }
    return a.name.localeCompare(b.name);
  });
}

/**
 * Parse Kick Drops campaigns (`https://web.kick.com/api/v1/drops/campaigns`) and
 * optional authenticated progress (`https://web.kick.com/api/v1/drops/progress`)
 * into normalized campaign progress entries (keeping active, upcoming, and completed).
 */
export function parseDropCampaignsAndProgress(
  campaignsPayload: unknown,
  progressPayload?: unknown,
  nowMs = Date.now(),
): DropCampaignProgress[] {
  const rawCampaigns = extractArray(campaignsPayload);
  const rawProgressList = extractArray(progressPayload);

  const progressByCampaignId = new Map<string, Record<string, unknown>>();
  for (const prog of rawProgressList) {
    const id = readString(prog, ['id', 'campaign_id', 'campaignId']);
    if (id) {
      progressByCampaignId.set(id, prog);
    }
  }

  const nowIso = new Date(nowMs).toISOString();
  const parsed: DropCampaignProgress[] = [];
  const seenCampaignIds = new Set<string>();

  for (const camp of rawCampaigns) {
    const id = readString(camp, ['id', 'campaign_id', 'campaignId']);
    const name = readString(camp, ['name', 'title']) ?? 'Drops Campaign';
    if (!id || seenCampaignIds.has(id)) continue;
    seenCampaignIds.add(id);

    const prog = progressByCampaignId.get(id) ?? null;

    const categoryObj = isRecord(camp.category) ? camp.category : null;
    const categoryName =
      (categoryObj ? readString(categoryObj, ['name', 'title']) : null) ??
      readString(camp, ['category_name', 'categoryName']) ??
      '';
    const rawCategorySlug =
      (categoryObj ? readString(categoryObj, ['slug']) : null) ??
      readString(camp, ['category_slug', 'categorySlug']) ??
      (categoryName ? normalizeCategorySlug(categoryName) : '');
    const categorySlug = rawCategorySlug.toLowerCase();

    const orgObj = isRecord(camp.organization) ? camp.organization : null;
    const organizationName = orgObj ? readString(orgObj, ['name']) : null;

    const startsAt = toIsoOrNull(readString(camp, ['starts_at', 'startsAt', 'start_at']));
    const endsAt = toIsoOrNull(readString(camp, ['ends_at', 'endsAt', 'end_at']));
    const startsAtMs = startsAt ? Date.parse(startsAt) : -Infinity;
    const endsAtMs = endsAt ? Date.parse(endsAt) : Infinity;

    const eligibleChannelSlugs = extractEligibleChannelSlugs(camp);

    const progRewardMap = new Map<string, Record<string, unknown>>();
    if (prog && Array.isArray(prog.rewards)) {
      for (const r of prog.rewards) {
        if (!isRecord(r)) continue;
        const rId = readString(r, ['id', 'reward_id', 'rewardId']);
        if (rId) progRewardMap.set(rId, r);
      }
    }

    const campaignLevelProgress =
      (prog ? readNumber(prog, ['progress_units', 'progressUnits', 'progress_minutes', 'progress']) : null) ??
      readNumber(camp, ['progress_units', 'progressUnits', 'progress_minutes']) ??
      0;

    const rawRewards = Array.isArray(camp.rewards) ? camp.rewards.filter(isRecord) : [];
    const rewards: DropRewardProgress[] = [];

    for (const r of rawRewards) {
      const rId = readString(r, ['id', 'reward_id', 'rewardId']) ?? `reward-${rewards.length + 1}`;
      const rName = readString(r, ['name', 'title']) ?? 'Drop Reward';
      const requiredMinutes = Math.max(
        0,
        Math.round(readNumber(r, ['required_units', 'requiredUnits', 'required_minutes', 'minutes']) ?? 0),
      );
      const pr = progRewardMap.get(rId) ?? null;
      const explicitRewardProgress = pr
        ? readNumber(pr, ['progress_units', 'progressUnits', 'progress_minutes', 'progress'])
        : readNumber(r, ['progress_units', 'progressUnits', 'progress_minutes']);

      const rawClaimed =
        (pr ? readBoolean(pr, ['claimed', 'is_claimed', 'isClaimed']) : null) ??
        readBoolean(r, ['claimed', 'is_claimed', 'isClaimed']);
      const statusText = (
        (pr ? readString(pr, ['status']) : null) ??
        readString(r, ['status']) ??
        ''
      ).toLowerCase();
      const claimed = rawClaimed === true || statusText === 'claimed';

      const effectiveProgress = Math.max(
        0,
        explicitRewardProgress !== null ? explicitRewardProgress : campaignLevelProgress,
      );
      const cappedProgress =
        requiredMinutes > 0 ? Math.min(requiredMinutes, effectiveProgress) : effectiveProgress;
      const readyToClaim =
        !claimed && requiredMinutes > 0 && effectiveProgress >= requiredMinutes;
      const itemCategory = inferDropRewardCategory(r, rName);
      const imageUrl = extractDropRewardImageUrl(r);

      rewards.push({
        id: rId,
        name: rName,
        requiredMinutes,
        progressMinutes: Math.floor(cappedProgress),
        claimed,
        readyToClaim,
        itemCategory,
        ...(imageUrl ? { imageUrl } : {}),
      });
    }

    rewards.sort((a, b) => a.requiredMinutes - b.requiredMinutes || a.name.localeCompare(b.name));

    const maxRequiredMinutes = rewards.reduce(
      (max, r) => Math.max(max, r.requiredMinutes),
      0,
    );
    const maxRewardProg = rewards.reduce(
      (max, r) => Math.max(max, r.progressMinutes),
      0,
    );
    const progressMinutes = Math.max(Math.floor(campaignLevelProgress), maxRewardProg);
    const allClaimed = rewards.length > 0 && rewards.every((r) => r.claimed);
    const hasReadyReward = rewards.some((r) => r.readyToClaim);
    const remainingMinutes = Math.max(0, maxRequiredMinutes - progressMinutes);

    const apiStatus = (readString(camp, ['status']) ?? '').toLowerCase();
    let status: DropCampaignProgress['status'];
    if (endsAtMs <= nowMs || apiStatus === 'expired' || apiStatus === 'ended') {
      status = 'expired';
    } else if (startsAtMs > nowMs || apiStatus === 'upcoming' || apiStatus === 'scheduled') {
      status = 'upcoming';
    } else if (
      allClaimed ||
      (maxRequiredMinutes > 0 && progressMinutes >= maxRequiredMinutes)
    ) {
      status = 'completed';
    } else {
      status = 'active';
    }

    // Filter out expired campaigns and entries missing any target category/channels
    if (status === 'expired') {
      continue;
    }
    if (!categorySlug && !categoryName && eligibleChannelSlugs.length === 0) {
      continue;
    }

    parsed.push({
      id,
      name,
      organizationName,
      categoryName: categoryName || categorySlug,
      categorySlug,
      eligibleChannelSlugs,
      startsAt,
      endsAt,
      status,
      progressMinutes,
      maxRequiredMinutes,
      remainingMinutes,
      allClaimed,
      hasReadyReward,
      rewards,
      updatedAt: nowIso,
    });
  }

  return sortCampaignsForDisplay(parsed);
}

/**
 * Re-evaluate `startsAt` and `endsAt` timestamps for stored campaigns so
 * upcoming campaigns promote to active and ended campaigns expire right on time.
 */
export function refreshDropCampaignStatuses(
  campaigns: readonly DropCampaignProgress[],
  nowMs = Date.now(),
): {
  campaigns: DropCampaignProgress[];
  newlyActivated: DropCampaignProgress[];
  newlyExpired: DropCampaignProgress[];
} {
  const nextCampaigns: DropCampaignProgress[] = [];
  const newlyActivated: DropCampaignProgress[] = [];
  const newlyExpired: DropCampaignProgress[] = [];

  for (const camp of campaigns) {
    const startsAtMs = parseFiniteMsOrNull(camp.startsAt) ?? -Infinity;
    const endsAtMs = parseFiniteMsOrNull(camp.endsAt) ?? Infinity;
    const isComplete =
      camp.allClaimed ||
      (camp.maxRequiredMinutes > 0 && camp.progressMinutes >= camp.maxRequiredMinutes);

    if (endsAtMs <= nowMs || camp.status === 'expired') {
      newlyExpired.push({ ...camp, status: 'expired' });
      continue;
    }

    let nextStatus: DropCampaignProgress['status'];
    if (startsAtMs > nowMs) {
      nextStatus = 'upcoming';
    } else if (isComplete) {
      nextStatus = 'completed';
    } else {
      nextStatus = 'active';
    }

    const updated: DropCampaignProgress =
      nextStatus === camp.status ? camp : { ...camp, status: nextStatus };
    if (camp.status === 'upcoming' && nextStatus === 'active') {
      newlyActivated.push(updated);
    }
    nextCampaigns.push(updated);
  }

  return {
    campaigns: sortCampaignsForDisplay(nextCampaigns),
    newlyActivated,
    newlyExpired,
  };
}

/**
 * Find all healthy live channels eligible for a given Drop campaign, ordered by
 * priority list rank, 24/7 farming keyword match (when enabled), and viewer count.
 */
export function findLiveEligibleChannelsForDrop(
  campaign: DropCampaignProgress,
  liveMap: Record<string, ChannelLiveInfo>,
  config?: Partial<Pick<KeeperConfig, 'priorityChannels' | 'prefer247InCategory' | 'categoryMatchKeywords'>>,
  excludedSlugs?: ReadonlySet<string>,
): ChannelLiveInfo[] {
  const normalizedPriorities = (config?.priorityChannels ?? [])
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const eligibleSlugs = new Set(campaign.eligibleChannelSlugs.map((s) => s.trim().toLowerCase()));
  const targetCategory = campaign.categorySlug || campaign.categoryName;

  const matching: ChannelLiveInfo[] = [];
  for (const [key, rawInfo] of Object.entries(liveMap)) {
    if (!rawInfo) continue;
    const slug = (rawInfo.slug || key).trim().toLowerCase();
    if (!slug) continue;
    if (!rawInfo.isLive || rawInfo.hasError === true) continue;
    if (excludedSlugs && excludedSlugs.has(slug)) continue;

    const info: ChannelLiveInfo = rawInfo.slug === slug ? rawInfo : { ...rawInfo, slug };
    const isEligible =
      eligibleSlugs.size > 0
        ? eligibleSlugs.has(slug)
        : Boolean(targetCategory && matchesCategoryNameOrSlug(info, targetCategory));

    if (isEligible) {
      matching.push(info);
    }
  }

  const prefer247 = config?.prefer247InCategory === true;
  const keywords = config?.categoryMatchKeywords;

  return matching.sort((a, b) => {
    const prioA = normalizedPriorities.indexOf(a.slug);
    const prioB = normalizedPriorities.indexOf(b.slug);
    if (prioA !== prioB) {
      if (prioA === -1) return 1;
      if (prioB === -1) return -1;
      return prioA - prioB;
    }
    if (prefer247) {
      const mA = matchesFarmingKeywords(a, keywords);
      const mB = matchesFarmingKeywords(b, keywords);
      if (mA !== mB) return mA ? -1 : 1;
    }
    const vA = typeof a.viewerCount === 'number' && Number.isFinite(a.viewerCount) ? a.viewerCount : 0;
    const vB = typeof b.viewerCount === 'number' && Number.isFinite(b.viewerCount) ? b.viewerCount : 0;
    if (vB !== vA) return vB - vA;
    return a.slug.localeCompare(b.slug);
  });
}

function buildRewardCalculations(
  campaign: DropCampaignProgress,
  anchorMs: number,
  endsAtMs: number | null,
): DropRewardCalculation[] {
  return campaign.rewards.map((reward) => {
    const effectiveProgress = Math.max(campaign.progressMinutes, reward.progressMinutes);
    const remainingMinutes = reward.claimed
      ? 0
      : Math.max(0, reward.requiredMinutes - effectiveProgress);
    const percentComplete =
      reward.requiredMinutes > 0
        ? Math.min(100, Math.round((Math.min(reward.requiredMinutes, effectiveProgress) / reward.requiredMinutes) * 100))
        : 100;

    if (reward.claimed || remainingMinutes === 0) {
      return {
        reward,
        remainingMinutes: 0,
        percentComplete: 100,
        etaFinishIso: null,
        achievableBeforeEnd: true,
        slackMinutes: endsAtMs !== null ? Math.round((endsAtMs - anchorMs) / MS_PER_MINUTE) : null,
      };
    }

    const finishMs = anchorMs + remainingMinutes * MS_PER_MINUTE;
    const achievableBeforeEnd = endsAtMs === null || finishMs <= endsAtMs;
    const slackMinutes =
      endsAtMs !== null ? Math.round((endsAtMs - finishMs) / MS_PER_MINUTE) : null;

    return {
      reward,
      remainingMinutes,
      percentComplete,
      etaFinishIso: new Date(finishMs).toISOString(),
      achievableBeforeEnd,
      slackMinutes,
    };
  });
}

function resolveRewardRemaining(campaign: DropCampaignProgress, reward: DropRewardProgress): number {
  if (reward.claimed) return 0;
  const effectiveProgress = Math.max(campaign.progressMinutes, reward.progressMinutes);
  return Math.max(0, reward.requiredMinutes - effectiveProgress);
}

/**
 * Normalized key used to match a campaign's game/category against
 * `dropsExcludedCategories` (e.g. `'Counter-Strike 2'` -> `'counter-strike-2'`).
 */
export function dropCategoryKey(raw: string | null | undefined): string {
  return raw ? normalizeCategorySlug(raw) : '';
}

/**
 * Whether a campaign's game/category is in `dropsExcludedCategories`
 * (case-insensitive, matched against both `categorySlug` and `categoryName`).
 */
export function isDropCampaignCategoryExcluded(
  campaign: Pick<DropCampaignProgress, 'categorySlug' | 'categoryName'>,
  excludedCategories: readonly string[] | null | undefined,
): boolean {
  if (!excludedCategories || excludedCategories.length === 0) return false;
  const keys = new Set(excludedCategories.map(dropCategoryKey).filter(Boolean));
  if (keys.size === 0) return false;
  const slugKey = dropCategoryKey(campaign.categorySlug);
  const nameKey = dropCategoryKey(campaign.categoryName);
  return (slugKey !== '' && keys.has(slugKey)) || (nameKey !== '' && keys.has(nameKey));
}

/**
 * Build a complete optimal EDF + Moore-Hodgson schedule across active & upcoming
 * Kick Drop campaigns, including watch-time calculations, slack, live-channel
 * availability, and badge/emote breakdowns.
 */
export function planDropSchedule(
  campaigns: readonly DropCampaignProgress[],
  config: Partial<
    Pick<
      KeeperConfig,
      | 'dropsExcludedCampaignIds'
      | 'dropsPinnedCampaignId'
      | 'dropsPriorityCampaignIds'
      | 'dropsExcludedCategories'
      | 'priorityChannels'
      | 'prefer247InCategory'
      | 'categoryMatchKeywords'
    >
  >,
  nowMs = Date.now(),
  liveMap?: Record<string, ChannelLiveInfo>,
  excludedSlugs?: ReadonlySet<string>,
): DropSchedulePlan {
  const excludedIds = new Set(
    (config.dropsExcludedCampaignIds ?? []).map((id) => id.trim()).filter(Boolean),
  );
  const excludedCategories = config.dropsExcludedCategories ?? [];
  const priorityIds: string[] = [];
  for (const raw of config.dropsPriorityCampaignIds ?? []) {
    const id = typeof raw === 'string' ? raw.trim() : '';
    if (id && !priorityIds.includes(id)) priorityIds.push(id);
  }
  const pinnedId = config.dropsPinnedCampaignId?.trim() || null;
  const hasLiveMap = liveMap !== undefined;
  const hasLiveMapEntries = liveMap !== undefined && Object.keys(liveMap).length > 0;

  const refreshed = refreshDropCampaignStatuses(campaigns, nowMs).campaigns;

  const activeAchievableEntries: DropCampaignScheduleEntry[] = [];
  const impossibleEntries: DropCampaignScheduleEntry[] = [];
  const upcomingEntries: DropCampaignScheduleEntry[] = [];
  const completedEntries: DropCampaignScheduleEntry[] = [];
  const excludedEntries: DropCampaignScheduleEntry[] = [];

  for (const camp of refreshed) {
    const startsAtMs = parseFiniteMsOrNull(camp.startsAt);
    const endsAtMs = parseFiniteMsOrNull(camp.endsAt);
    const windowTotalMinutes =
      startsAtMs !== null && endsAtMs !== null && endsAtMs > startsAtMs
        ? Math.round((endsAtMs - startsAtMs) / MS_PER_MINUTE)
        : null;
    const windowRemainingMinutes =
      endsAtMs !== null ? Math.max(0, Math.round((endsAtMs - nowMs) / MS_PER_MINUTE)) : null;

    const liveChannels = hasLiveMap
      ? findLiveEligibleChannelsForDrop(camp, liveMap, config, excludedSlugs)
      : [];
    const hasLive = hasLiveMap ? liveChannels.length > 0 : null;
    const recommendedChannelSlug = liveChannels[0]?.slug ?? null;

    const unclaimedRewards = camp.rewards.filter((r) => !r.claimed);
    const unclaimedRewardsCount = unclaimedRewards.length;

    if (excludedIds.has(camp.id) || isDropCampaignCategoryExcluded(camp, excludedCategories)) {
      excludedEntries.push({
        campaign: camp,
        state: 'excluded',
        queueOrder: null,
        startsInMinutes:
          camp.status === 'upcoming' && startsAtMs !== null
            ? Math.max(0, Math.round((startsAtMs - nowMs) / MS_PER_MINUTE))
            : null,
        windowRemainingMinutes,
        windowTotalMinutes,
        isShortWindow:
          (windowTotalMinutes !== null && windowTotalMinutes <= SHORT_WINDOW_TOTAL_MINUTES) ||
          (windowRemainingMinutes !== null && windowRemainingMinutes <= SHORT_WINDOW_REMAINING_MINUTES),
        neededWatchMinutes: camp.remainingMinutes,
        achievableWatchMinutes: 0,
        achievableRewardsCount: 0,
        unclaimedRewardsCount,
        slackMinutes: null,
        scheduledStartIso: null,
        scheduledFinishIso: null,
        willCompleteAllInQueue: false,
        hasLiveEligibleChannel: hasLive,
        liveEligibleChannels: liveChannels,
        recommendedChannelSlug,
        rewardCalculations: buildRewardCalculations(camp, nowMs, endsAtMs),
      });
      continue;
    }

    if (camp.status === 'completed' || (camp.status === 'active' && camp.remainingMinutes <= 0)) {
      completedEntries.push({
        campaign: camp,
        state: 'completed',
        queueOrder: null,
        startsInMinutes: null,
        windowRemainingMinutes,
        windowTotalMinutes,
        isShortWindow: false,
        neededWatchMinutes: 0,
        achievableWatchMinutes: 0,
        achievableRewardsCount: 0,
        unclaimedRewardsCount,
        slackMinutes: windowRemainingMinutes,
        scheduledStartIso: null,
        scheduledFinishIso: null,
        willCompleteAllInQueue: true,
        hasLiveEligibleChannel: hasLive,
        liveEligibleChannels: liveChannels,
        recommendedChannelSlug,
        rewardCalculations: buildRewardCalculations(camp, nowMs, endsAtMs),
      });
      continue;
    }

    if (camp.status === 'upcoming') {
      const startsInMinutes =
        startsAtMs !== null ? Math.max(0, Math.round((startsAtMs - nowMs) / MS_PER_MINUTE)) : null;
      const anchorMs = startsAtMs !== null ? Math.max(nowMs, startsAtMs) : nowMs;
      const isShortWindow =
        windowTotalMinutes !== null && windowTotalMinutes <= SHORT_WINDOW_TOTAL_MINUTES;
      const neededWatchMinutes = camp.remainingMinutes;
      const achievableRewards = unclaimedRewards.filter((r) => {
        const rem = resolveRewardRemaining(camp, r);
        return windowTotalMinutes === null || rem <= windowTotalMinutes;
      });
      const achievableWatchMinutes =
        unclaimedRewardsCount > 0
          ? achievableRewards.reduce(
              (max, r) => Math.max(max, resolveRewardRemaining(camp, r)),
              0,
            )
          : windowTotalMinutes === null || neededWatchMinutes <= windowTotalMinutes
            ? neededWatchMinutes
            : 0;
      const slackMinutes =
        windowTotalMinutes !== null ? windowTotalMinutes - neededWatchMinutes : null;

      upcomingEntries.push({
        campaign: camp,
        state: 'upcoming',
        queueOrder: null,
        startsInMinutes,
        windowRemainingMinutes,
        windowTotalMinutes,
        isShortWindow,
        neededWatchMinutes,
        achievableWatchMinutes,
        achievableRewardsCount: achievableRewards.length,
        unclaimedRewardsCount,
        slackMinutes,
        scheduledStartIso: startsAtMs !== null ? new Date(anchorMs).toISOString() : null,
        scheduledFinishIso:
          startsAtMs !== null
            ? new Date(anchorMs + neededWatchMinutes * MS_PER_MINUTE).toISOString()
            : null,
        willCompleteAllInQueue:
          windowTotalMinutes === null || neededWatchMinutes <= windowTotalMinutes,
        hasLiveEligibleChannel: hasLive,
        liveEligibleChannels: liveChannels,
        recommendedChannelSlug,
        rewardCalculations: buildRewardCalculations(camp, anchorMs, endsAtMs),
      });
      continue;
    }

    // Active incomplete campaign
    const isShortWindow =
      (windowTotalMinutes !== null && windowTotalMinutes <= SHORT_WINDOW_TOTAL_MINUTES) ||
      (windowRemainingMinutes !== null && windowRemainingMinutes <= SHORT_WINDOW_REMAINING_MINUTES);

    const achievableRewards = unclaimedRewards.filter((r) => {
      const rem = resolveRewardRemaining(camp, r);
      return rem === 0 || windowRemainingMinutes === null || rem <= windowRemainingMinutes;
    });
    const achievableWatchMinutes =
      unclaimedRewardsCount > 0
        ? achievableRewards.reduce(
            (max, r) => Math.max(max, resolveRewardRemaining(camp, r)),
            0,
          )
        : windowRemainingMinutes === null || camp.remainingMinutes <= windowRemainingMinutes
          ? camp.remainingMinutes
          : 0;
    const slackMinutes =
      windowRemainingMinutes !== null ? windowRemainingMinutes - achievableWatchMinutes : null;

    if (
      (unclaimedRewardsCount > 0 && achievableRewards.length === 0) ||
      achievableWatchMinutes <= 0
    ) {
      impossibleEntries.push({
        campaign: camp,
        state: 'impossible',
        queueOrder: null,
        startsInMinutes: null,
        windowRemainingMinutes,
        windowTotalMinutes,
        isShortWindow,
        neededWatchMinutes: camp.remainingMinutes,
        achievableWatchMinutes: 0,
        achievableRewardsCount: 0,
        unclaimedRewardsCount,
        slackMinutes:
          windowRemainingMinutes !== null ? windowRemainingMinutes - camp.remainingMinutes : null,
        scheduledStartIso: null,
        scheduledFinishIso: null,
        willCompleteAllInQueue: false,
        hasLiveEligibleChannel: hasLive,
        liveEligibleChannels: liveChannels,
        recommendedChannelSlug,
        rewardCalculations: buildRewardCalculations(camp, nowMs, endsAtMs),
      });
      continue;
    }

    activeAchievableEntries.push({
      campaign: camp,
      state: 'queued',
      queueOrder: null,
      startsInMinutes: null,
      windowRemainingMinutes,
      windowTotalMinutes,
      isShortWindow,
      neededWatchMinutes: camp.remainingMinutes,
      achievableWatchMinutes,
      achievableRewardsCount: achievableRewards.length,
      unclaimedRewardsCount,
      slackMinutes,
      scheduledStartIso: null,
      scheduledFinishIso: null,
      willCompleteAllInQueue: false,
      hasLiveEligibleChannel: hasLive,
      liveEligibleChannels: liveChannels,
      recommendedChannelSlug,
      rewardCalculations: buildRewardCalculations(camp, nowMs, endsAtMs),
    });
  }

  // EDF + Moore-Hodgson ordering for achievable active campaigns
  const pinnedEntry = pinnedId
    ? activeAchievableEntries.find((e) => e.campaign.id === pinnedId) ?? null
    : null;
  const unpinned = activeAchievableEntries.filter((e) => e !== pinnedEntry);

  // User priority list: placed right after the pinned entry, in list order.
  const priorityEntries: DropCampaignScheduleEntry[] = [];
  for (const id of priorityIds) {
    const entry = unpinned.find((e) => e.campaign.id === id);
    if (entry) priorityEntries.push(entry);
  }
  const prioritySet = new Set(priorityEntries);

  const tightOrMedium: DropCampaignScheduleEntry[] = [];
  const farOrUnlimited: DropCampaignScheduleEntry[] = [];

  for (const entry of unpinned) {
    if (prioritySet.has(entry)) continue;
    const endsAtMs = parseFiniteMsOrNull(entry.campaign.endsAt);
    const isTight =
      endsAtMs !== null &&
      ((entry.windowRemainingMinutes !== null &&
        entry.windowRemainingMinutes <= TIGHT_WINDOW_MINUTES) ||
        (entry.slackMinutes !== null && entry.slackMinutes <= TIGHT_SLACK_MINUTES));
    if (isTight) {
      tightOrMedium.push(entry);
    } else {
      farOrUnlimited.push(entry);
    }
  }

  tightOrMedium.sort((a, b) => {
    const endA = parseFiniteMsOrNull(a.campaign.endsAt) ?? Infinity;
    const endB = parseFiniteMsOrNull(b.campaign.endsAt) ?? Infinity;
    if (endA !== endB) return endA - endB;
    const slackA = a.slackMinutes ?? Infinity;
    const slackB = b.slackMinutes ?? Infinity;
    if (slackA !== slackB) return slackA - slackB;
    if (a.achievableWatchMinutes !== b.achievableWatchMinutes) {
      return a.achievableWatchMinutes - b.achievableWatchMinutes;
    }
    return a.campaign.id.localeCompare(b.campaign.id);
  });

  // Moore-Hodgson feasibility pass on tight/medium EDF tasks
  const acceptedTight: DropCampaignScheduleEntry[] = [];
  const deferredOverflow: DropCampaignScheduleEntry[] = [];
  let mooreCursorMs =
    nowMs +
    (pinnedEntry ? pinnedEntry.achievableWatchMinutes * MS_PER_MINUTE : 0) +
    priorityEntries.reduce((sum, e) => sum + e.achievableWatchMinutes * MS_PER_MINUTE, 0);

  for (const entry of tightOrMedium) {
    acceptedTight.push(entry);
    mooreCursorMs += entry.achievableWatchMinutes * MS_PER_MINUTE;
    const deadlineMs = parseFiniteMsOrNull(entry.campaign.endsAt) ?? Infinity;
    if (mooreCursorMs > deadlineMs) {
      let dropIdx = acceptedTight.length - 1;
      for (let i = acceptedTight.length - 2; i >= 0; i--) {
        if (acceptedTight[i].achievableWatchMinutes > acceptedTight[dropIdx].achievableWatchMinutes) {
          dropIdx = i;
        }
      }
      const [removed] = acceptedTight.splice(dropIdx, 1);
      mooreCursorMs -= removed.achievableWatchMinutes * MS_PER_MINUTE;
      deferredOverflow.push(removed);
    }
  }

  farOrUnlimited.sort((a, b) => {
    if (a.achievableWatchMinutes !== b.achievableWatchMinutes) {
      return a.achievableWatchMinutes - b.achievableWatchMinutes;
    }
    const endA = parseFiniteMsOrNull(a.campaign.endsAt) ?? Infinity;
    const endB = parseFiniteMsOrNull(b.campaign.endsAt) ?? Infinity;
    if (endA !== endB) return endA - endB;
    return a.campaign.id.localeCompare(b.campaign.id);
  });

  const queue: DropCampaignScheduleEntry[] = [
    ...(pinnedEntry ? [pinnedEntry] : []),
    ...priorityEntries,
    ...acceptedTight,
    ...farOrUnlimited,
    ...deferredOverflow,
  ];

  // Assign EDF queueOrder (1-based)
  queue.forEach((entry, idx) => {
    entry.queueOrder = idx + 1;
  });

  // Live-channel-aware activeTarget selection
  let selectedEntry: DropCampaignScheduleEntry | null = null;
  const waitingForLive: DropCampaignScheduleEntry[] = [];

  if (queue.length > 0) {
    if (hasLiveMap) {
      if (pinnedEntry && pinnedEntry.liveEligibleChannels.length > 0) {
        selectedEntry = pinnedEntry;
      } else {
        const firstLive = queue.find((e) => e.liveEligibleChannels.length > 0) ?? null;
        if (firstLive) {
          selectedEntry = firstLive;
          for (const entry of queue) {
            if (entry === firstLive) break;
            if (entry.liveEligibleChannels.length === 0) {
              entry.state = 'waiting_live';
              waitingForLive.push(entry);
            }
          }
        } else {
          selectedEntry = queue[0];
          if (hasLiveMapEntries) {
            selectedEntry.state = 'waiting_live';
            waitingForLive.push(selectedEntry);
          } else {
            selectedEntry.state = 'farming';
          }
        }
      }
    } else {
      selectedEntry = queue[0];
    }

    if (selectedEntry && selectedEntry.state !== 'waiting_live') {
      selectedEntry.state = 'farming';
    }
  }

  // Simulate cumulative clock cursor starting from selectedEntry, then rest of queue
  const simulationOrder: DropCampaignScheduleEntry[] = selectedEntry
    ? [selectedEntry, ...queue.filter((e) => e !== selectedEntry)]
    : [];

  let cursorMs = nowMs;
  for (const entry of simulationOrder) {
    const startMs = cursorMs;
    const finishMs = startMs + entry.achievableWatchMinutes * MS_PER_MINUTE;
    const endsAtMs = parseFiniteMsOrNull(entry.campaign.endsAt);

    entry.scheduledStartIso = new Date(startMs).toISOString();
    entry.scheduledFinishIso = new Date(finishMs).toISOString();
    entry.willCompleteAllInQueue =
      entry.achievableRewardsCount === entry.unclaimedRewardsCount &&
      (endsAtMs === null || finishMs <= endsAtMs);
    entry.rewardCalculations = buildRewardCalculations(entry.campaign, startMs, endsAtMs);

    if (entry.state === 'queued' && entry.achievableRewardsCount < entry.unclaimedRewardsCount) {
      entry.state = 'partial';
    }

    cursorMs = finishMs;
  }

  const orderedEntries: DropCampaignScheduleEntry[] = [
    ...simulationOrder,
    ...impossibleEntries,
    ...upcomingEntries,
    ...completedEntries,
    ...excludedEntries,
  ];

  const activeEntries = [...simulationOrder, ...impossibleEntries];
  let totalWatchMinutesNeeded = 0;
  let activeBadgesRemaining = 0;
  let activeEmotesRemaining = 0;
  let activeOtherRemaining = 0;
  let allActiveCanFinishInTime = true;

  for (const entry of activeEntries) {
    totalWatchMinutesNeeded += entry.neededWatchMinutes;
    if (!entry.willCompleteAllInQueue) {
      allActiveCanFinishInTime = false;
    }
    for (const rew of entry.campaign.rewards) {
      if (rew.claimed || resolveRewardRemaining(entry.campaign, rew) <= 0) continue;
      if (rew.itemCategory === 'badge') {
        activeBadgesRemaining += 1;
      } else if (rew.itemCategory === 'emote') {
        activeEmotesRemaining += 1;
      } else {
        activeOtherRemaining += 1;
      }
    }
  }

  const upcomingWatchMinutesNeeded = upcomingEntries.reduce(
    (sum, e) => sum + e.neededWatchMinutes,
    0,
  );

  const estimatedAllDoneIso =
    simulationOrder.length > 0 ? simulationOrder[simulationOrder.length - 1].scheduledFinishIso : null;

  return {
    generatedAtIso: new Date(nowMs).toISOString(),
    entries: orderedEntries,
    activeTarget: selectedEntry ? selectedEntry.campaign : null,
    nextUpcoming: upcomingEntries[0] ?? null,
    waitingForLive,
    totals: {
      activeCount: activeEntries.length,
      upcomingCount: upcomingEntries.length,
      completedCount: completedEntries.length,
      totalWatchMinutesNeeded,
      upcomingWatchMinutesNeeded,
      activeBadgesRemaining,
      activeEmotesRemaining,
      activeOtherRemaining,
      allActiveCanFinishInTime,
      estimatedAllDoneIso,
    },
  };
}

/**
 * Pick the highest-priority incomplete active Drop campaign to farm next.
 * Uses EDF + Moore-Hodgson scheduling and live-channel availability when provided.
 */
export function selectNextDropCampaign(
  campaigns: readonly DropCampaignProgress[],
  config: Partial<
    Pick<
      KeeperConfig,
      | 'dropsExcludedCampaignIds'
      | 'dropsPinnedCampaignId'
      | 'dropsPriorityCampaignIds'
      | 'dropsExcludedCategories'
      | 'priorityChannels'
      | 'prefer247InCategory'
      | 'categoryMatchKeywords'
    >
  >,
  nowMs = Date.now(),
  liveMap?: Record<string, ChannelLiveInfo>,
  excludedSlugs?: ReadonlySet<string>,
): DropCampaignProgress | null {
  return planDropSchedule(campaigns, config, nowMs, liveMap, excludedSlugs).activeTarget;
}
