import type {
  DropCampaignProgress,
  DropRewardProgress,
  KeeperConfig,
} from '../storage/schema.js';
import { normalizeCategorySlug } from '../channels/priorityResolver.js';

const URGENCY_WINDOW_MS = 72 * 3_600_000;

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

/**
 * Parse Kick Drops campaigns (`https://web.kick.com/api/v1/drops/campaigns`) and
 * optional authenticated progress (`https://web.kick.com/api/v1/drops/progress`)
 * into normalized campaign progress entries sorted for UI & planning.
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

      rewards.push({
        id: rId,
        name: rName,
        requiredMinutes,
        progressMinutes: Math.floor(cappedProgress),
        claimed,
        readyToClaim,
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

    // Filter out long-expired campaigns and entries missing any target category/channels
    if (status === 'expired' || status === 'upcoming') {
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

  return parsed.sort((a, b) => {
    if (a.status !== b.status) {
      return a.status === 'active' ? -1 : 1;
    }
    if (a.remainingMinutes !== b.remainingMinutes) {
      return a.remainingMinutes - b.remainingMinutes;
    }
    return a.name.localeCompare(b.name);
  });
}

/**
 * Pick the highest-priority incomplete active Drop campaign to farm next.
 * Honors pinned/excluded campaign preferences, urgent campaigns ending within
 * 72h (when enough time remains to complete them), and shortest remaining time.
 */
export function selectNextDropCampaign(
  campaigns: readonly DropCampaignProgress[],
  config: Pick<KeeperConfig, 'dropsExcludedCampaignIds' | 'dropsPinnedCampaignId'>,
  nowMs = Date.now(),
): DropCampaignProgress | null {
  const excluded = new Set(
    (config.dropsExcludedCampaignIds ?? []).map((id) => id.trim()).filter(Boolean),
  );
  const candidates = campaigns.filter(
    (c) => c.status === 'active' && c.remainingMinutes > 0 && !excluded.has(c.id),
  );
  if (candidates.length === 0) {
    return null;
  }

  const pinnedId = config.dropsPinnedCampaignId?.trim() || null;
  if (pinnedId) {
    const pinned = candidates.find((c) => c.id === pinnedId);
    if (pinned) return pinned;
  }

  const isUrgentAchievable = (c: DropCampaignProgress): boolean => {
    if (!c.endsAt) return false;
    const endMs = Date.parse(c.endsAt);
    if (!Number.isFinite(endMs) || endMs <= nowMs) return false;
    const timeLeftMs = endMs - nowMs;
    const timeLeftMinutes = timeLeftMs / 60_000;
    return timeLeftMs <= URGENCY_WINDOW_MS && timeLeftMinutes >= c.remainingMinutes;
  };

  const sorted = [...candidates].sort((a, b) => {
    const aUrgent = isUrgentAchievable(a);
    const bUrgent = isUrgentAchievable(b);
    if (aUrgent !== bUrgent) {
      return aUrgent ? -1 : 1;
    }
    if (aUrgent && bUrgent) {
      const endA = Date.parse(a.endsAt!);
      const endB = Date.parse(b.endsAt!);
      if (endA !== endB) return endA - endB;
    }
    if (a.remainingMinutes !== b.remainingMinutes) {
      return a.remainingMinutes - b.remainingMinutes;
    }
    if (b.progressMinutes !== a.progressMinutes) {
      return b.progressMinutes - a.progressMinutes;
    }
    return a.id.localeCompare(b.id);
  });

  return sorted[0];
}
