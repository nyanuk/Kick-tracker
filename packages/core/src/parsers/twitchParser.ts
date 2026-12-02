import type {
  DropCampaignProgress,
  DropRewardProgress,
  ItemCategory,
} from '../storage/schema.js';
import { normalizeCategorySlug, type ChannelLiveInfo } from '../channels/priorityResolver.js';

const MAX_WALK_DEPTH = 24;

/**
 * Live-channel info parsed from Twitch GQL. `category` mirrors `categoryName`
 * so the shared drop planner / priority resolver can match categories.
 */
export interface TwitchLiveChannelInfo extends ChannelLiveInfo {
  categoryName: string | null;
  hasDropsEnabled: boolean;
}

/** A Twitch drop that is earned and claimable via its `dropInstanceID`. */
export interface TwitchClaimableDropInstance {
  campaignId: string;
  dropId: string;
  dropInstanceId: string;
}

export interface ParsedTwitchGqlPayload {
  username: string | null;
  dropsCampaigns: DropCampaignProgress[];
  liveChannels: TwitchLiveChannelInfo[];
  claimableDropInstances: TwitchClaimableDropInstance[];
}

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readString(obj: JsonRecord, keys: readonly string[]): string | null {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (trimmed.length > 0) return trimmed;
    }
  }
  return null;
}

function readNumber(obj: JsonRecord, keys: readonly string[]): number | null {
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

function readBoolean(obj: JsonRecord, keys: readonly string[]): boolean | null {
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

function idOf(value: unknown): string | null {
  return isRecord(value) ? readString(value, ['id']) : null;
}

/**
 * Merge two raw GQL objects describing the same entity (e.g. a campaign seen in
 * both ViewerDropsDashboard and Inventory). Defined values in `a` win; arrays of
 * objects with `id` are merged by id so per-drop `self` progress is kept.
 */
function mergeRaw(a: unknown, b: unknown, depth = 0): unknown {
  if (a === undefined || a === null) return b;
  if (b === undefined || b === null || depth > 4) return a;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (!a.every((x) => idOf(x) !== null) || !b.every((x) => idOf(x) !== null)) {
      return a.length > 0 ? a : b;
    }
    const out: unknown[] = [...a];
    for (const item of b) {
      const id = idOf(item);
      const idx = out.findIndex((x) => idOf(x) === id);
      if (idx === -1) out.push(item);
      else out[idx] = mergeRaw(out[idx], item, depth + 1);
    }
    return out;
  }
  if (isRecord(a) && isRecord(b)) {
    const out: JsonRecord = { ...a };
    for (const [key, val] of Object.entries(b)) {
      out[key] = mergeRaw(a[key], val, depth + 1);
    }
    return out;
  }
  return a;
}

function inferRewardCategory(name: string, benefit: JsonRecord | null): ItemCategory {
  const typeText = benefit ? (readString(benefit, ['distributionType', 'type']) ?? '') : '';
  const combined = `${typeText} ${name}`.toLowerCase();
  if (combined.includes('badge')) return 'badge';
  if (combined.includes('emote')) return 'emote';
  return 'prize';
}

function extractAllowedChannelSlugs(camp: JsonRecord): string[] {
  const allow = isRecord(camp.allow) ? camp.allow : null;
  if (!allow || allow.isEnabled === false || !Array.isArray(allow.channels)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const ch of allow.channels) {
    if (!isRecord(ch)) continue;
    const raw = readString(ch, ['login', 'name', 'slug']);
    if (!raw) continue;
    const slug = raw.toLowerCase();
    if (!seen.has(slug)) {
      seen.add(slug);
      out.push(slug);
    }
  }
  return out;
}

function parseCampaign(
  camp: JsonRecord,
  nowMs: number,
  nowIso: string,
  claimable: TwitchClaimableDropInstance[],
): DropCampaignProgress | null {
  const id = readString(camp, ['id']);
  if (!id) return null;
  const name = readString(camp, ['name', 'displayName']) ?? 'Drops Campaign';

  const game = isRecord(camp.game) ? camp.game : null;
  const categoryName = game ? (readString(game, ['displayName', 'name']) ?? '') : '';
  const categorySlug = (
    (game ? readString(game, ['slug']) : null) ??
    (categoryName ? normalizeCategorySlug(categoryName) : '')
  ).toLowerCase();

  const owner = isRecord(camp.owner) ? camp.owner : null;
  const organizationName = owner ? readString(owner, ['name', 'displayName']) : null;

  const startsAt = toIsoOrNull(readString(camp, ['startAt', 'startsAt']));
  const endsAt = toIsoOrNull(readString(camp, ['endAt', 'endsAt']));
  const startsAtMs = startsAt ? Date.parse(startsAt) : -Infinity;
  const endsAtMs = endsAt ? Date.parse(endsAt) : Infinity;

  const eligibleChannelSlugs = extractAllowedChannelSlugs(camp);

  const rawDrops = Array.isArray(camp.timeBasedDrops) ? camp.timeBasedDrops.filter(isRecord) : [];
  const rewards: DropRewardProgress[] = [];
  const campaignClaimable: TwitchClaimableDropInstance[] = [];
  for (const drop of rawDrops) {
    const dropId = readString(drop, ['id']) ?? `drop-${rewards.length + 1}`;
    const edges = Array.isArray(drop.benefitEdges) ? drop.benefitEdges.filter(isRecord) : [];
    const firstBenefit: unknown = edges.length > 0 ? edges[0].benefit : null;
    const benefit = isRecord(firstBenefit) ? firstBenefit : null;
    const rewardName =
      (benefit ? readString(benefit, ['name']) : null) ?? readString(drop, ['name']) ?? 'Drop Reward';
    const requiredMinutes = Math.max(0, Math.round(readNumber(drop, ['requiredMinutesWatched']) ?? 0));

    const self = isRecord(drop.self) ? drop.self : null;
    const progress = Math.max(0, (self ? readNumber(self, ['currentMinutesWatched']) : null) ?? 0);
    const claimed = (self ? readBoolean(self, ['isClaimed']) : null) === true;
    const dropInstanceId = self ? readString(self, ['dropInstanceID', 'dropInstanceId']) : null;
    const readyToClaim =
      !claimed &&
      (dropInstanceId !== null || (requiredMinutes > 0 && progress >= requiredMinutes));
    if (readyToClaim && dropInstanceId) {
      campaignClaimable.push({ campaignId: id, dropId, dropInstanceId });
    }

    const imageUrl = benefit ? readString(benefit, ['imageAssetURL', 'imageURL', 'imageUrl']) : null;
    rewards.push({
      id: dropId,
      name: rewardName,
      requiredMinutes,
      progressMinutes: Math.floor(requiredMinutes > 0 ? Math.min(requiredMinutes, progress) : progress),
      claimed,
      readyToClaim,
      itemCategory: inferRewardCategory(rewardName, benefit),
      ...(imageUrl ? { imageUrl } : {}),
    });
  }
  rewards.sort((a, b) => a.requiredMinutes - b.requiredMinutes || a.name.localeCompare(b.name));

  // Twitch tracks progress per drop. Use the lowest unclaimed drop progress as the
  // campaign progress so the planner's max(campaign, reward) never hides work left.
  const maxRequiredMinutes = rewards.reduce((max, r) => Math.max(max, r.requiredMinutes), 0);
  const unclaimed = rewards.filter((r) => !r.claimed);
  const progressMinutes =
    unclaimed.length > 0
      ? unclaimed.reduce((min, r) => Math.min(min, r.progressMinutes), Infinity)
      : maxRequiredMinutes;
  const remainingMinutes = unclaimed.reduce(
    (max, r) => Math.max(max, r.requiredMinutes - r.progressMinutes),
    0,
  );
  const allClaimed = rewards.length > 0 && unclaimed.length === 0;
  const hasReadyReward = rewards.some((r) => r.readyToClaim);

  const apiStatus = (readString(camp, ['status']) ?? '').toLowerCase();
  let status: DropCampaignProgress['status'];
  if (endsAtMs <= nowMs || apiStatus === 'expired') {
    status = 'expired';
  } else if (startsAtMs > nowMs || apiStatus === 'upcoming') {
    status = 'upcoming';
  } else if (allClaimed || (rewards.length > 0 && remainingMinutes <= 0)) {
    status = 'completed';
  } else {
    status = 'active';
  }

  if (status === 'expired') return null;
  if (!categorySlug && !categoryName && eligibleChannelSlugs.length === 0) return null;

  claimable.push(...campaignClaimable);
  return {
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
  };
}

function hasDropsTag(obj: JsonRecord): boolean {
  const flag = readBoolean(obj, ['isDropsEnabled', 'dropsEnabled', 'hasDropsEnabled']);
  if (flag !== null) return flag;
  for (const key of ['tags', 'freeformTags', 'contentTags']) {
    const tags = obj[key];
    if (!Array.isArray(tags)) continue;
    for (const tag of tags) {
      const text = typeof tag === 'string'
        ? tag
        : isRecord(tag)
          ? readString(tag, ['name', 'localizedName', 'tagName']) ?? ''
          : '';
      if (/drops/i.test(text)) return true;
    }
  }
  return false;
}

function buildLiveInfo(
  login: string,
  displayName: string | null,
  stream: JsonRecord | null,
  fallbackGame: JsonRecord | null,
  fallbackTitle: string | null,
): TwitchLiveChannelInfo {
  const game = (stream && isRecord(stream.game) ? stream.game : null) ?? fallbackGame;
  const categoryName = game ? readString(game, ['displayName', 'name']) : null;
  const rawCategorySlug =
    (game ? readString(game, ['slug']) : null) ??
    (categoryName ? normalizeCategorySlug(categoryName) : null);
  const viewerCount = stream ? readNumber(stream, ['viewersCount', 'viewerCount']) : null;
  const streamTitle = (stream ? readString(stream, ['title']) : null) ?? fallbackTitle;
  const streamId = stream ? readString(stream, ['id']) : null;

  return {
    slug: login.toLowerCase(),
    ...(displayName ? { displayName } : {}),
    isLive: stream !== null,
    category: categoryName,
    categoryName,
    categorySlug: rawCategorySlug ? rawCategorySlug.toLowerCase() : null,
    streamTitle,
    ...(viewerCount !== null ? { viewerCount } : {}),
    livestreamId: streamId,
    hasDropsEnabled: stream !== null && hasDropsTag(stream),
  };
}

function mergeLiveInfo(a: TwitchLiveChannelInfo, b: TwitchLiveChannelInfo): TwitchLiveChannelInfo {
  // A live observation always wins over an offline one for the same capture.
  const [primary, secondary] = b.isLive && !a.isLive ? [b, a] : [a, b];
  return {
    ...primary,
    displayName: primary.displayName ?? secondary.displayName,
    category: primary.category ?? secondary.category,
    categoryName: primary.categoryName ?? secondary.categoryName,
    categorySlug: primary.categorySlug ?? secondary.categorySlug,
    streamTitle: primary.streamTitle ?? secondary.streamTitle,
    viewerCount: primary.viewerCount ?? secondary.viewerCount,
    livestreamId: primary.livestreamId ?? secondary.livestreamId,
    hasDropsEnabled: primary.hasDropsEnabled || (primary.isLive && secondary.hasDropsEnabled),
  };
}

function looksLikeGame(obj: JsonRecord): boolean {
  return readString(obj, ['displayName', 'name', 'slug']) !== null;
}

/**
 * Parse Twitch `gql.twitch.tv/gql` responses (a single operation response or a
 * batched array) into the viewer login, drop campaigns with progress, and live
 * channel info. Campaigns seen in several operations (ViewerDropsDashboard,
 * DropCampaignDetails, Inventory) are merged by id before normalization.
 */
export function parseTwitchGqlPayload(
  payload: unknown,
  capturedAtIso: string,
): ParsedTwitchGqlPayload {
  const parsedMs = Date.parse(capturedAtIso);
  const nowMs = Number.isFinite(parsedMs) ? parsedMs : Date.now();
  const nowIso = new Date(nowMs).toISOString();

  let username: string | null = null;
  const rawCampaigns = new Map<string, JsonRecord>();
  const live = new Map<string, TwitchLiveChannelInfo>();

  const addCampaign = (value: unknown): void => {
    if (!isRecord(value)) return;
    const id = readString(value, ['id']);
    if (!id) return;
    const prev = rawCampaigns.get(id);
    rawCampaigns.set(id, prev ? (mergeRaw(prev, value) as JsonRecord) : value);
  };

  const addLive = (info: TwitchLiveChannelInfo): void => {
    if (!info.slug) return;
    const prev = live.get(info.slug);
    live.set(info.slug, prev ? mergeLiveInfo(prev, info) : info);
  };

  const visit = (node: unknown, depth: number): void => {
    if (depth > MAX_WALK_DEPTH) return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item, depth + 1);
      return;
    }
    if (!isRecord(node)) return;

    for (const key of ['currentUser', 'viewer']) {
      const user = node[key];
      if (!username && isRecord(user)) {
        const login = readString(user, ['login']);
        if (login) username = login.toLowerCase();
      }
    }

    for (const key of ['dropCampaigns', 'dropCampaignsInProgress']) {
      const list = node[key];
      if (Array.isArray(list)) list.forEach(addCampaign);
    }
    if (isRecord(node.dropCampaign)) addCampaign(node.dropCampaign);

    // game.streams.edges[].node
    const streams = node.streams;
    if (isRecord(streams) && Array.isArray(streams.edges)) {
      const edges: unknown[] = streams.edges;
      const parentGame = looksLikeGame(node) ? node : null;
      for (const edge of edges) {
        const streamNode = isRecord(edge) && isRecord(edge.node) ? edge.node : null;
        const broadcaster = streamNode && isRecord(streamNode.broadcaster) ? streamNode.broadcaster : null;
        const login = broadcaster ? readString(broadcaster, ['login']) : null;
        if (!streamNode || !broadcaster || !login) continue;
        addLive(
          buildLiveInfo(login, readString(broadcaster, ['displayName']), streamNode, parentGame, null),
        );
      }
    }

    // user.stream / broadcaster.stream (stream === null means offline)
    const userStream = node.stream;
    if ('stream' in node && (userStream === null || isRecord(userStream))) {
      const login = readString(node, ['login']);
      if (login) {
        const settings = isRecord(node.broadcastSettings) ? node.broadcastSettings : null;
        const settingsGame = settings && isRecord(settings.game) ? settings.game : null;
        const settingsTitle = settings ? readString(settings, ['title']) : null;
        addLive(
          buildLiveInfo(
            login,
            readString(node, ['displayName']),
            isRecord(userStream) ? userStream : null,
            settingsGame,
            settingsTitle,
          ),
        );
      }
    }

    for (const value of Object.values(node)) {
      if (typeof value === 'object' && value !== null) visit(value, depth + 1);
    }
  };

  visit(payload, 0);

  const claimableDropInstances: TwitchClaimableDropInstance[] = [];
  const dropsCampaigns: DropCampaignProgress[] = [];
  for (const raw of rawCampaigns.values()) {
    const parsed = parseCampaign(raw, nowMs, nowIso, claimableDropInstances);
    if (parsed) dropsCampaigns.push(parsed);
  }

  const statusRank: Record<DropCampaignProgress['status'], number> = {
    active: 0,
    upcoming: 1,
    completed: 2,
    expired: 3,
  };
  dropsCampaigns.sort(
    (a, b) =>
      statusRank[a.status] - statusRank[b.status] ||
      a.remainingMinutes - b.remainingMinutes ||
      a.name.localeCompare(b.name),
  );

  return {
    username,
    dropsCampaigns,
    liveChannels: [...live.values()],
    claimableDropInstances,
  };
}
