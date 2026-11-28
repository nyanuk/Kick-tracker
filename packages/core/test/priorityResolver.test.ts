import { describe, it, expect } from 'vitest';
import {
  resolveTargetChannel,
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
});
