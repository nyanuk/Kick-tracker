import { describe, expect, it } from 'vitest';
import {
  createDefaultAppState,
  createDefaultTwitchState,
  exportStateToJson,
  importStateFromJson,
  parseTwitchGqlPayload,
  planDropSchedule,
  type ChannelLiveInfo,
} from '../src/index.js';

const NOW_ISO = '2026-12-02T12:00:00.000Z';
const NOW_MS = Date.parse(NOW_ISO);

const dashboardResponse = {
  data: {
    currentUser: {
      id: '1001',
      login: 'FarmerJoe',
      dropCampaigns: [
        {
          id: 'tw-rust',
          name: 'Rust Twitch Drops #40',
          status: 'ACTIVE',
          startAt: '2026-11-30T18:00:00Z',
          endAt: '2026-12-07T18:00:00Z',
          owner: { id: 'o1', name: 'Facepunch' },
          game: { id: 'g1', displayName: 'Rust', slug: 'rust' },
          self: { isAccountConnected: true },
        },
        {
          id: 'tw-old',
          name: 'Expired Campaign',
          status: 'EXPIRED',
          startAt: '2026-11-01T00:00:00Z',
          endAt: '2026-11-10T00:00:00Z',
          game: { id: 'g2', displayName: 'Old Game', slug: 'old-game' },
        },
        {
          id: 'tw-future',
          name: 'Future Drops',
          status: 'UPCOMING',
          startAt: '2026-12-10T00:00:00Z',
          endAt: '2026-12-12T00:00:00Z',
          game: { id: 'g3', displayName: 'Counter-Strike', slug: 'counter-strike' },
        },
      ],
    },
  },
  extensions: { operationName: 'ViewerDropsDashboard' },
};

const inventoryResponse = {
  data: {
    currentUser: {
      id: '1001',
      login: 'farmerjoe',
      inventory: {
        dropCampaignsInProgress: [
          {
            id: 'tw-rust',
            name: 'Rust Twitch Drops #40',
            status: 'ACTIVE',
            startAt: '2026-11-30T18:00:00Z',
            endAt: '2026-12-07T18:00:00Z',
            game: { id: 'g1', displayName: 'Rust', slug: 'rust' },
            allow: {
              isEnabled: true,
              channels: [{ id: 'c1', name: 'Shroud' }, { id: 'c2', name: 'hJune' }],
            },
            timeBasedDrops: [
              {
                id: 'drop-hoodie',
                name: 'Hoodie',
                requiredMinutesWatched: 120,
                benefitEdges: [{ benefit: { id: 'b1', name: 'Shroud Hoodie', imageAssetURL: 'https://img/hoodie.png' } }],
                self: { currentMinutesWatched: 120, isClaimed: false, dropInstanceID: 'inst-hoodie' },
              },
              {
                id: 'drop-ak',
                name: 'AK Skin',
                requiredMinutesWatched: 240,
                benefitEdges: [{ benefit: { id: 'b2', name: 'AK Skin' } }],
                self: { currentMinutesWatched: 120, isClaimed: false, dropInstanceID: null },
              },
              {
                id: 'drop-badge',
                name: 'Badge',
                requiredMinutesWatched: 30,
                benefitEdges: [{ benefit: { id: 'b3', name: 'Rust Badge' } }],
                self: { currentMinutesWatched: 30, isClaimed: true, dropInstanceID: null },
              },
            ],
          },
        ],
      },
    },
  },
  extensions: { operationName: 'Inventory' },
};

const directoryResponse = {
  data: {
    game: {
      id: 'g1',
      name: 'Rust',
      displayName: 'Rust',
      slug: 'rust',
      streams: {
        edges: [
          {
            node: {
              id: 's1',
              title: 'Rust wipe day !drops',
              viewersCount: 25000,
              broadcaster: { id: 'c1', login: 'shroud', displayName: 'shroud' },
              freeformTags: [{ name: 'DropsEnabled' }],
            },
          },
          {
            node: {
              id: 's2',
              title: 'chill rust',
              viewersCount: 900,
              broadcaster: { id: 'c2', login: 'hjune', displayName: 'hJune' },
              game: { id: 'g1', displayName: 'Rust', slug: 'rust' },
            },
          },
        ],
      },
    },
  },
  extensions: { operationName: 'DirectoryPage_Game' },
};

const userStreamResponse = {
  data: {
    user: {
      id: 'c9',
      login: 'offlineguy',
      displayName: 'OfflineGuy',
      stream: null,
      broadcastSettings: { title: 'Sleeping', game: { displayName: 'Just Chatting', slug: 'just-chatting' } },
    },
  },
};

describe('parseTwitchGqlPayload', () => {
  it('parses currentUser.dropCampaigns and drops expired campaigns', () => {
    const result = parseTwitchGqlPayload(dashboardResponse, NOW_ISO);
    expect(result.username).toBe('farmerjoe');
    expect(result.dropsCampaigns.map((c) => c.id)).toEqual(['tw-rust', 'tw-future']);

    const rust = result.dropsCampaigns[0];
    expect(rust.status).toBe('active');
    expect(rust.organizationName).toBe('Facepunch');
    expect(rust.categoryName).toBe('Rust');
    expect(rust.categorySlug).toBe('rust');
    expect(rust.endsAt).toBe('2026-12-07T18:00:00.000Z');

    expect(result.dropsCampaigns[1].status).toBe('upcoming');
  });

  it('merges batched dashboard + Inventory.dropCampaignsInProgress with per-drop progress', () => {
    const result = parseTwitchGqlPayload([dashboardResponse, inventoryResponse], NOW_ISO);
    const rust = result.dropsCampaigns.find((c) => c.id === 'tw-rust');
    expect(rust).toBeDefined();
    if (!rust) return;

    expect(rust.organizationName).toBe('Facepunch');
    expect(rust.eligibleChannelSlugs).toEqual(['shroud', 'hjune']);
    expect(rust.rewards.map((r) => r.id)).toEqual(['drop-badge', 'drop-hoodie', 'drop-ak']);

    const [badge, hoodie, ak] = rust.rewards;
    expect(badge).toMatchObject({ claimed: true, readyToClaim: false, itemCategory: 'badge' });
    expect(hoodie).toMatchObject({
      name: 'Shroud Hoodie',
      progressMinutes: 120,
      readyToClaim: true,
      imageUrl: 'https://img/hoodie.png',
    });
    expect(ak).toMatchObject({ progressMinutes: 120, requiredMinutes: 240, readyToClaim: false });

    expect(rust.maxRequiredMinutes).toBe(240);
    expect(rust.remainingMinutes).toBe(120);
    expect(rust.hasReadyReward).toBe(true);
    expect(rust.allClaimed).toBe(false);
    expect(rust.status).toBe('active');

    expect(result.claimableDropInstances).toEqual([
      { campaignId: 'tw-rust', dropId: 'drop-hoodie', dropInstanceId: 'inst-hoodie' },
    ]);
  });

  it('parses game.streams live channels and offline user.stream', () => {
    const result = parseTwitchGqlPayload([directoryResponse, userStreamResponse], NOW_ISO);
    const bySlug = Object.fromEntries(result.liveChannels.map((c) => [c.slug, c]));

    expect(bySlug.shroud).toMatchObject({
      isLive: true,
      viewerCount: 25000,
      categoryName: 'Rust',
      category: 'Rust',
      categorySlug: 'rust',
      streamTitle: 'Rust wipe day !drops',
      hasDropsEnabled: true,
    });
    expect(bySlug.hjune).toMatchObject({ isLive: true, viewerCount: 900, hasDropsEnabled: false });
    expect(bySlug.offlineguy).toMatchObject({
      isLive: false,
      categorySlug: 'just-chatting',
      streamTitle: 'Sleeping',
      hasDropsEnabled: false,
    });
  });

  it('feeds parsed Twitch campaigns and channels straight into planDropSchedule with TwitchConfig', () => {
    const result = parseTwitchGqlPayload(
      [dashboardResponse, inventoryResponse, directoryResponse],
      NOW_ISO,
    );
    const liveMap: Record<string, ChannelLiveInfo> = Object.fromEntries(
      result.liveChannels.map((c) => [c.slug, c]),
    );
    const twitch = createDefaultTwitchState();
    twitch.dropsCampaigns = result.dropsCampaigns;
    twitch.config.priorityChannels = ['hjune'];

    const plan = planDropSchedule(twitch.dropsCampaigns, twitch.config, NOW_MS, liveMap);
    expect(plan.activeTarget?.id).toBe('tw-rust');

    const rustEntry = plan.entries.find((e) => e.campaign.id === 'tw-rust');
    expect(rustEntry?.state).toBe('farming');
    expect(rustEntry?.neededWatchMinutes).toBe(120);
    expect(rustEntry?.recommendedChannelSlug).toBe('hjune');
    expect(plan.totals.upcomingCount).toBe(1);

    const excluded = planDropSchedule(
      twitch.dropsCampaigns,
      { ...twitch.config, dropsExcludedCategories: ['Rust'] },
      NOW_MS,
      liveMap,
    );
    expect(excluded.activeTarget).toBeNull();
  });

  it('tolerates garbage payloads', () => {
    for (const bad of [null, undefined, 42, 'x', [], { errors: [{ message: 'boom' }] }]) {
      const result = parseTwitchGqlPayload(bad, NOW_ISO);
      expect(result.username).toBeNull();
      expect(result.dropsCampaigns).toEqual([]);
      expect(result.liveChannels).toEqual([]);
    }
  });
});

describe('Twitch state portability', () => {
  it('keeps twitch absent when unused and preserves it through export/replace import', () => {
    const base = createDefaultAppState(NOW_ISO);
    expect(base.twitch).toBeUndefined();
    expect(JSON.parse(exportStateToJson(base)).twitch).toBeUndefined();

    const withTwitch = { ...base, twitch: createDefaultTwitchState() };
    withTwitch.twitch.config.enabled = true;
    withTwitch.twitch.dropsCampaigns = parseTwitchGqlPayload(
      [dashboardResponse, inventoryResponse],
      NOW_ISO,
    ).dropsCampaigns;

    const res = importStateFromJson(exportStateToJson(withTwitch), base, 'replace');
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.state.twitch?.config.enabled).toBe(true);
      expect(res.state.twitch?.dropsCampaigns).toEqual(withTwitch.twitch.dropsCampaigns);
    }
  });

  it('fills missing twitch fields with defaults and rejects malformed blocks', () => {
    const base = createDefaultAppState(NOW_ISO);
    const raw = JSON.parse(exportStateToJson(base)) as Record<string, unknown>;
    raw.twitch = { config: { enabled: true, pollIntervalSeconds: -5 }, runtime: { username: 'joe' } };

    const res = importStateFromJson(JSON.stringify(raw), base, 'replace');
    expect(res.ok).toBe(true);
    if (res.ok) {
      const defaults = createDefaultTwitchState();
      expect(res.state.twitch).toEqual({
        ...defaults,
        config: { ...defaults.config, enabled: true },
        runtime: { ...defaults.runtime, username: 'joe' },
      });
    }

    expect(importStateFromJson(JSON.stringify({ ...raw, twitch: 'nope' }), base, 'replace').ok).toBe(false);
    const proto = JSON.stringify({ ...raw, twitch: { channelStats: {} } }).replace(
      '"channelStats":{}}',
      '"channelStats":{"__proto__":{"slug":"evil"}}}',
    );
    expect(importStateFromJson(proto, base, 'replace').ok).toBe(false);
  });

  it('merges twitch state: local config wins, stats/logs merge, newer drops scan wins', () => {
    const existing = createDefaultAppState(NOW_ISO);
    existing.twitch = createDefaultTwitchState();
    existing.twitch.config.priorityChannels = ['local'];
    existing.twitch.runtime.channelPointsClaimedCount = 5;
    existing.twitch.dropsLastScannedAt = '2026-12-01T00:00:00.000Z';
    existing.twitch.channelStats.shroud = {
      slug: 'shroud', displayName: 'shroud', totalWatchSeconds: 100, sessionsCount: 1,
      lastWatchedAt: '2026-12-01T00:00:00.000Z', lastSeenLiveAt: null, isPriority: false,
    };

    const incoming = createDefaultAppState(NOW_ISO);
    incoming.twitch = createDefaultTwitchState();
    incoming.twitch.config.priorityChannels = ['imported'];
    incoming.twitch.runtime.channelPointsClaimedCount = 9;
    incoming.twitch.runtime.healthLog.push({
      timestamp: NOW_ISO, event: 'started', channelSlug: 'shroud', detail: 'twitch',
    });
    incoming.twitch.dropsLastScannedAt = NOW_ISO;
    incoming.twitch.dropsCampaigns = parseTwitchGqlPayload(dashboardResponse, NOW_ISO).dropsCampaigns;
    incoming.twitch.channelStats.shroud = {
      ...existing.twitch.channelStats.shroud, totalWatchSeconds: 500, sessionsCount: 3,
    };

    const res = importStateFromJson(JSON.stringify(incoming), existing, 'merge');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const tw = res.state.twitch;
    expect(tw?.config.priorityChannels).toEqual(['local']);
    expect(tw?.runtime.channelPointsClaimedCount).toBe(9);
    expect(tw?.runtime.healthLog).toHaveLength(1);
    expect(tw?.channelStats.shroud.totalWatchSeconds).toBe(500);
    expect(tw?.dropsCampaigns.map((c) => c.id)).toEqual(['tw-rust', 'tw-future']);
    expect(tw?.dropsLastScannedAt).toBe(NOW_ISO);

    // Merging a Twitch-less backup keeps local Twitch state.
    const kickOnly = importStateFromJson(exportStateToJson(createDefaultAppState(NOW_ISO)), existing, 'merge');
    expect(kickOnly.ok && kickOnly.state.twitch?.config.priorityChannels).toEqual(['local']);
  });
});
