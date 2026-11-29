import { describe, it, expect } from 'vitest';
import {
  resolveTargetChannel,
  normalizeCategorySlug,
  matchesFarmingKeywords,
  DEFAULT_CATEGORY_247_KEYWORDS,
  createDefaultAppState,
  type ChannelLiveInfo,
  type KeeperConfig,
} from '../src/index.js';

function makeConfig(overrides: Partial<KeeperConfig> = {}): KeeperConfig {
  return {
    ...createDefaultAppState().keeperConfig,
    enabled: true,
    priorityChannels: ['Alpha', 'Beta'],
    fallbackMode: 'followed',
    fallbackCategory: 'Just Chatting',
    fallbackChannels: ['BackupOne', 'BackupTwo'],
    ...overrides,
  };
}

describe('resolveTargetChannel', () => {
  it('selects #2 priority when #1 is offline and #2 is live with normalized slug', () => {
    const config = makeConfig({ priorityChannels: ['  StreamerOne ', ' StreamerTwo '] });
    const liveMap: Record<string, ChannelLiveInfo> = {
      streamerone: { slug: 'StreamerOne', isLive: false },
      streamertwo: { slug: 'StreamerTwo', isLive: true, viewerCount: 400 },
    };

    const res = resolveTargetChannel(config, liveMap, null, 'none');
    expect(res).toEqual({
      targetSlug: 'streamertwo',
      source: 'priority',
      reason: 'priority_selected',
      shouldNavigate: true,
    });
  });

  it('stays on current priority channel when it remains the highest live priority', () => {
    const config = makeConfig({ priorityChannels: ['alpha', 'beta'] });
    const liveMap: Record<string, ChannelLiveInfo> = {
      alpha: { slug: 'alpha', isLive: true },
      beta: { slug: 'beta', isLive: true },
    };

    const res = resolveTargetChannel(config, liveMap, 'ALPHA', 'priority');
    expect(res).toEqual({
      targetSlug: 'alpha',
      source: 'priority',
      reason: 'stay_current',
      shouldNavigate: false,
    });
  });

  it('skips priority channels with hasError === true even when isLive is true', () => {
    const config = makeConfig({ priorityChannels: ['alpha', 'beta'] });
    const liveMap: Record<string, ChannelLiveInfo> = {
      alpha: { slug: 'alpha', isLive: true, hasError: true },
      beta: { slug: 'beta', isLive: true, hasError: false },
    };

    const res = resolveTargetChannel(config, liveMap, null, 'none');
    expect(res).toEqual({
      targetSlug: 'beta',
      source: 'priority',
      reason: 'priority_selected',
      shouldNavigate: true,
    });
  });

  it('snaps back immediately to #1 when watching #2 or a fallback channel', () => {
    const config = makeConfig({ priorityChannels: [' Alpha ', 'Beta'] });
    const liveMap: Record<string, ChannelLiveInfo> = {
      alpha: { slug: 'Alpha', isLive: true },
      beta: { slug: 'Beta', isLive: true },
      gamma: { slug: 'Gamma', isLive: true, isFollowed: true, viewerCount: 9999 },
    };

    const fromSecondPriority = resolveTargetChannel(config, liveMap, 'beta', 'priority');
    expect(fromSecondPriority).toEqual({
      targetSlug: 'alpha',
      source: 'priority',
      reason: 'priority_snapback',
      shouldNavigate: true,
    });

    const fromFallback = resolveTargetChannel(config, liveMap, 'gamma', 'fallback');
    expect(fromFallback).toEqual({
      targetSlug: 'alpha',
      source: 'priority',
      reason: 'priority_snapback',
      shouldNavigate: true,
    });
  });

  it('selects highest-viewer healthy live followed channel when fallbackMode is followed', () => {
    const config = makeConfig({
      priorityChannels: ['alpha'],
      fallbackMode: 'followed',
    });
    const liveMap: Record<string, ChannelLiveInfo> = {
      alpha: { slug: 'alpha', isLive: false },
      notfollowed: { slug: 'notfollowed', isLive: true, isFollowed: false, viewerCount: 10_000 },
      errored: { slug: 'errored', isLive: true, isFollowed: true, viewerCount: 8_000, hasError: true },
      smallfollowed: { slug: 'smallfollowed', isLive: true, isFollowed: true, viewerCount: 150 },
      topfollowed: { slug: 'TopFollowed', isLive: true, isFollowed: true, viewerCount: 2_500 },
    };

    const res = resolveTargetChannel(config, liveMap, 'alpha', 'priority');
    expect(res).toEqual({
      targetSlug: 'topfollowed',
      source: 'fallback',
      reason: 'fallback_selected',
      shouldNavigate: true,
    });
  });

  it('matches fallbackCategory case-insensitively and skips errored streams', () => {
    const config = makeConfig({
      priorityChannels: ['alpha'],
      fallbackMode: 'category',
      fallbackCategory: '  just chatting ',
    });
    const liveMap: Record<string, ChannelLiveInfo> = {
      alpha: { slug: 'alpha', isLive: false },
      wrongcat: { slug: 'wrongcat', isLive: true, category: 'Slots', viewerCount: 9000 },
      errored: {
        slug: 'errored',
        isLive: true,
        category: 'JUST CHATTING',
        viewerCount: 5000,
        hasError: true,
      },
      matched: {
        slug: 'MatchedChan',
        isLive: true,
        category: 'Just Chatting',
        viewerCount: 1200,
      },
    };

    const res = resolveTargetChannel(config, liveMap, null, 'none');
    expect(res).toEqual({
      targetSlug: 'matchedchan',
      source: 'fallback',
      reason: 'fallback_selected',
      shouldNavigate: true,
    });
  });

  it('selects first healthy live channel in fallbackChannels when fallbackMode is backup_list', () => {
    const config = makeConfig({
      priorityChannels: ['alpha'],
      fallbackMode: 'backup_list',
      fallbackChannels: ['OfflineOne', 'ErroredTwo', '  BackupThree ', 'BackupFour'],
    });
    const liveMap: Record<string, ChannelLiveInfo> = {
      alpha: { slug: 'alpha', isLive: false },
      offlineone: { slug: 'OfflineOne', isLive: false },
      erroredtwo: { slug: 'ErroredTwo', isLive: true, hasError: true },
      backupthree: { slug: 'BackupThree', isLive: true, viewerCount: 50 },
      backupfour: { slug: 'BackupFour', isLive: true, viewerCount: 5000 },
    };

    const res = resolveTargetChannel(config, liveMap, null, 'none');
    expect(res).toEqual({
      targetSlug: 'backupthree',
      source: 'fallback',
      reason: 'fallback_selected',
      shouldNavigate: true,
    });
  });

  it('returns all_offline with first priority channel (or null) when fallbackMode is none or no stream is live', () => {
    const configWithPriority = makeConfig({
      priorityChannels: ['  PrimaryOne ', 'SecondaryTwo'],
      fallbackMode: 'none',
    });
    const offlineMap: Record<string, ChannelLiveInfo> = {
      primaryone: { slug: 'PrimaryOne', isLive: false },
      secondarytwo: { slug: 'SecondaryTwo', isLive: false },
      followedlive: { slug: 'followedlive', isLive: true, isFollowed: true, viewerCount: 3000 },
    };

    expect(resolveTargetChannel(configWithPriority, offlineMap, null, 'none')).toEqual({
      targetSlug: 'primaryone',
      source: 'none',
      reason: 'all_offline',
      shouldNavigate: false,
    });

    const emptyPriorityConfig = makeConfig({
      priorityChannels: [],
      fallbackMode: 'followed',
    });
    expect(resolveTargetChannel(emptyPriorityConfig, {}, null, 'none')).toEqual({
      targetSlug: null,
      source: 'none',
      reason: 'all_offline',
      shouldNavigate: false,
    });
  });

  it('enforces anti-flap hysteresis on healthy live fallback channel even when another fallback has more viewers', () => {
    const config = makeConfig({
      priorityChannels: ['alpha'],
      fallbackMode: 'followed',
    });
    const liveMap: Record<string, ChannelLiveInfo> = {
      alpha: { slug: 'alpha', isLive: false },
      fallbacka: { slug: 'FallbackA', isLive: true, isFollowed: true, viewerCount: 200 },
      fallbackb: { slug: 'FallbackB', isLive: true, isFollowed: true, viewerCount: 50_000 },
    };

    const stayRes = resolveTargetChannel(config, liveMap, 'FallbackA', 'fallback');
    expect(stayRes).toEqual({
      targetSlug: 'fallbacka',
      source: 'fallback',
      reason: 'stay_current',
      shouldNavigate: false,
    });

    // Once FallbackA errors or goes offline, switches to FallbackB
    const brokenMap: Record<string, ChannelLiveInfo> = {
      ...liveMap,
      fallbacka: { slug: 'FallbackA', isLive: true, isFollowed: true, viewerCount: 200, hasError: true },
    };
    const switchRes = resolveTargetChannel(config, brokenMap, 'fallbacka', 'fallback');
    expect(switchRes).toEqual({
      targetSlug: 'fallbackb',
      source: 'fallback',
      reason: 'fallback_selected',
      shouldNavigate: true,
    });
  });

  it('normalizes Kick category slugs accurately', () => {
    expect(normalizeCategorySlug('Just Chatting')).toBe('just-chatting');
    expect(normalizeCategorySlug('Slots & Casino')).toBe('slots-casino');
    expect(normalizeCategorySlug('Counter-Strike 2')).toBe('counter-strike-2');
    expect(normalizeCategorySlug('   ')).toBe('');
  });

  it('matches 24/7 and farming keywords across slug, displayName, and streamTitle without false positives', () => {
    expect(
      matchesFarmingKeywords({
        slug: 'chillradio',
        isLive: true,
        streamTitle: 'Lofi Beats 24/7 Chill Radio',
      }),
    ).toBe(true);
    expect(
      matchesFarmingKeywords({
        slug: 'sleepstream',
        isLive: true,
        streamTitle: 'Music 24 / 7 | 24-7 | 24x7',
      }),
    ).toBe(true);
    expect(
      matchesFarmingKeywords({
        slug: 'lofi247',
        isLive: true,
        streamTitle: 'Relaxing beats',
      }),
    ).toBe(true);
    expect(
      matchesFarmingKeywords({
        slug: 'subguy',
        isLive: true,
        streamTitle: 'Day 14 Subathon Non-Stop',
      }),
    ).toBe(true);
    expect(
      matchesFarmingKeywords({
        slug: 'gamer24h',
        isLive: true,
        streamTitle: '24hr Ranked Grind',
      }),
    ).toBe(true);
    expect(
      matchesFarmingKeywords({
        slug: 'regularguy',
        isLive: true,
        streamTitle: 'Road to 12479 MMR',
      }),
    ).toBe(false);
    expect(
      matchesFarmingKeywords(
        {
          slug: 'afktavern',
          isLive: true,
          streamTitle: 'AFK Farming Room',
        },
        ['afk'],
      ),
    ).toBe(true);
    expect(DEFAULT_CATEGORY_247_KEYWORDS).toContain('24/7');
  });

  it('prioritizes 24/7 streams in fallbackCategory when prefer247InCategory is true, falls back to top viewer if none match, upgrades non-24/7 to 24/7, and keeps hysteresis between 24/7 streams', () => {
    const config = makeConfig({
      priorityChannels: ['alpha'],
      fallbackMode: 'category',
      fallbackCategory: 'Just Chatting',
      prefer247InCategory: true,
    });

    const liveMap: Record<string, ChannelLiveInfo> = {
      alpha: { slug: 'alpha', isLive: false },
      bigstream: {
        slug: 'bigstream',
        isLive: true,
        category: 'Just Chatting',
        categorySlug: 'just-chatting',
        streamTitle: 'Just Hanging Out',
        viewerCount: 40_000,
      },
      radio247: {
        slug: 'radio247',
        isLive: true,
        categorySlug: 'just-chatting',
        streamTitle: '24/7 Nonstop Vibes',
        viewerCount: 250,
      },
      marathon247: {
        slug: 'marathon247',
        isLive: true,
        category: 'Just Chatting',
        streamTitle: 'Day 12 Subathon!',
        viewerCount: 1_200,
      },
    };

    // 1. Selects highest-viewer 24/7 match over 40k non-24/7 channel
    const picked = resolveTargetChannel(config, liveMap, null, 'none');
    expect(picked).toEqual({
      targetSlug: 'marathon247',
      source: 'fallback',
      reason: 'fallback_selected',
      shouldNavigate: true,
    });

    // 2. Hysteresis holds if already watching another live 24/7 stream in the category
    const stayOn247 = resolveTargetChannel(config, liveMap, 'radio247', 'fallback');
    expect(stayOn247).toEqual({
      targetSlug: 'radio247',
      source: 'fallback',
      reason: 'stay_current',
      shouldNavigate: false,
    });

    // 3. Upgrades from non-24/7 fallback channel to newly discovered 24/7 channel
    const upgradeFromNon247 = resolveTargetChannel(config, liveMap, 'bigstream', 'fallback');
    expect(upgradeFromNon247).toEqual({
      targetSlug: 'marathon247',
      source: 'fallback',
      reason: 'fallback_selected',
      shouldNavigate: true,
    });

    // 4. Falls back to top viewer stream in category when no 24/7 channel is live
    const no247Map: Record<string, ChannelLiveInfo> = {
      alpha: { slug: 'alpha', isLive: false },
      bigstream: liveMap.bigstream,
    };
    const fallbackNoMatch = resolveTargetChannel(config, no247Map, null, 'none');
    expect(fallbackNoMatch).toEqual({
      targetSlug: 'bigstream',
      source: 'fallback',
      reason: 'fallback_selected',
      shouldNavigate: true,
    });

    // 5. Snaps back to #1 priority if priority goes live
    const priorityBackMap: Record<string, ChannelLiveInfo> = {
      ...liveMap,
      alpha: { slug: 'alpha', isLive: true, viewerCount: 10 },
    };
    expect(resolveTargetChannel(config, priorityBackMap, 'marathon247', 'fallback')).toEqual({
      targetSlug: 'alpha',
      source: 'priority',
      reason: 'priority_snapback',
      shouldNavigate: true,
    });
  });

  it('hops automatically when category switches away from fallbackCategory or active Drop campaign, and respects stalled cooldown exclusions', () => {
    const catConfig = makeConfig({
      priorityChannels: [],
      fallbackMode: 'category',
      fallbackCategory: 'Counter-Strike 2',
      prefer247InCategory: true,
      hopOnCategoryMismatch: true,
    });

    const switchedMap: Record<string, ChannelLiveInfo> = {
      streamer1: {
        slug: 'streamer1',
        isLive: true,
        category: 'Just Chatting',
        categorySlug: 'just-chatting',
        viewerCount: 9_000,
      },
      cs247: {
        slug: 'cs247',
        isLive: true,
        category: 'Counter-Strike 2',
        categorySlug: 'counter-strike-2',
        streamTitle: '24/7 CS2 Rerun',
        viewerCount: 600,
      },
    };

    expect(resolveTargetChannel(catConfig, switchedMap, 'streamer1', 'fallback')).toEqual({
      targetSlug: 'cs247',
      source: 'fallback',
      reason: 'category_mismatch_hop',
      shouldNavigate: true,
    });

    const autoDropConfig = makeConfig({
      priorityChannels: [],
      autoDropsEnabled: true,
      prefer247InCategory: true,
      hopOnCategoryMismatch: true,
    });
    const activeDrop = {
      id: 'drop-1',
      name: 'Arkheron Launch',
      organizationName: null,
      categoryName: 'Arkheron',
      categorySlug: 'arkheron',
      eligibleChannelSlugs: [],
      startsAt: null,
      endsAt: null,
      status: 'active' as const,
      progressMinutes: 15,
      maxRequiredMinutes: 120,
      remainingMinutes: 105,
      allClaimed: false,
      hasReadyReward: false,
      rewards: [],
      updatedAt: '2026-11-29T15:00:00.000Z',
    };

    const dropLiveMap: Record<string, ChannelLiveInfo> = {
      cs247: switchedMap.cs247,
      ark1: {
        slug: 'ark1',
        isLive: true,
        category: 'Arkheron',
        categorySlug: 'arkheron',
        streamTitle: 'Normal gameplay',
        viewerCount: 2_500,
      },
      ark247: {
        slug: 'ark247',
        isLive: true,
        category: 'Arkheron',
        categorySlug: 'arkheron',
        streamTitle: '24/7 Drops Marathon',
        viewerCount: 400,
      },
    };

    expect(resolveTargetChannel(autoDropConfig, dropLiveMap, 'cs247', 'fallback', activeDrop)).toEqual({
      targetSlug: 'ark247',
      source: 'fallback',
      reason: 'category_mismatch_hop',
      shouldNavigate: true,
    });

    // Respects stalled cooldown exclusions
    expect(
      resolveTargetChannel(
        autoDropConfig,
        dropLiveMap,
        null,
        'none',
        activeDrop,
        new Set(['ark247']),
      ),
    ).toEqual({
      targetSlug: 'ark1',
      source: 'fallback',
      reason: 'drop_campaign_selected',
      shouldNavigate: true,
    });
  });
});
