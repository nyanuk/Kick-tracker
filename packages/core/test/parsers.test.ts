import { describe, it, expect } from 'vitest';
import {
  buildRewardDedupeKey,
  upsertRewardUnpack,
  sanitizeDebugPayload,
  parseKickApiPayload,
  parseDomProfileSnapshot,
  parseDomRewardsModalSnapshot,
  type RewardUnpackRecord,
} from '../src/index.js';

describe('dedupe: buildRewardDedupeKey & upsertRewardUnpack', () => {
  it('produces the same key for timestamps 45s apart in the same 2-minute bucket and different keys across bucket boundaries', () => {
    // 2026-11-28T12:00:10.000Z => Math.floor(ms / 120_000) bucket N
    // 2026-11-28T12:00:55.000Z => +45s, still in same 2-minute bucket [12:00:00, 12:02:00)
    const t1 = '2026-11-28T12:00:10.000Z';
    const t2 = '2026-11-28T12:00:55.000Z';
    const tNextBucket = '2026-11-28T12:02:05.000Z';

    const k1 = buildRewardDedupeKey('daily', 'FEELSCOMFYMAN', t1);
    const k2 = buildRewardDedupeKey('daily', ' feelscomfyman ', t2);
    const k3 = buildRewardDedupeKey('daily', 'FEELSCOMFYMAN', tNextBucket);
    const kOtherCase = buildRewardDedupeKey('watch_event', 'FEELSCOMFYMAN', t1);

    expect(k1).toBe(k2);
    expect(k1).not.toBe(k3);
    expect(k1).not.toBe(kOtherCase);
  });

  it('merges simultaneous auto_api and auto_dom captures of the same unpack into one record keeping richer fields', () => {
    const openedApi = '2026-11-28T12:00:10.000Z';
    const openedDom = '2026-11-28T12:00:55.000Z';
    const sharedKey = buildRewardDedupeKey('daily', 'FEELSCOMFYMAN', openedApi);

    const apiRecord: RewardUnpackRecord = {
      id: 'api-1',
      dedupeKey: sharedKey,
      openedAt: openedApi,
      caseType: 'daily',
      caseName: '',
      itemName: 'FEELSCOMFYMAN',
      itemCategory: 'other',
      rarity: 'epic',
      isDuplicate: false,
      bonusWatchMinutes: 0,
      source: 'auto_api',
    };

    const domRecord: RewardUnpackRecord = {
      id: 'dom-1',
      dedupeKey: buildRewardDedupeKey('daily', 'FEELSCOMFYMAN', openedDom),
      openedAt: openedDom,
      caseType: 'daily',
      caseName: 'Daily Reward',
      itemName: 'FEELSCOMFYMAN',
      itemCategory: 'emote',
      rarity: 'common',
      isDuplicate: true,
      bonusWatchMinutes: 25,
      source: 'auto_dom',
    };

    const first = upsertRewardUnpack([], apiRecord);
    expect(first.inserted).toBe(true);
    expect(first.records).toHaveLength(1);

    const merged = upsertRewardUnpack(first.records, domRecord);
    expect(merged.inserted).toBe(false);
    expect(merged.records).toHaveLength(1);

    const record = merged.records[0];
    expect(record.dedupeKey).toBe(sharedKey);
    expect(record.caseName).toBe('Daily Reward');
    expect(record.itemCategory).toBe('emote');
    expect(record.rarity).toBe('epic');
    expect(record.isDuplicate).toBe(true);
    expect(record.bonusWatchMinutes).toBe(25);

    // Reverse arrival order (DOM first, API second) must produce equally rich merged result
    const domFirst = upsertRewardUnpack([], domRecord);
    const reverseMerged = upsertRewardUnpack(domFirst.records, apiRecord);
    expect(reverseMerged.inserted).toBe(false);
    expect(reverseMerged.records).toHaveLength(1);
    expect(reverseMerged.records[0].caseName).toBe('Daily Reward');
    expect(reverseMerged.records[0].itemCategory).toBe('emote');
    expect(reverseMerged.records[0].rarity).toBe('epic');
    expect(reverseMerged.records[0].isDuplicate).toBe(true);
    expect(reverseMerged.records[0].bonusWatchMinutes).toBe(25);
  });

  it('inserts distinct unpacks without mutating the input array', () => {
    const existing: RewardUnpackRecord[] = [
      {
        id: 'r-1',
        dedupeKey: buildRewardDedupeKey('daily', 'EMOTE_A', '2026-11-28T12:00:00.000Z'),
        openedAt: '2026-11-28T12:00:00.000Z',
        caseType: 'daily',
        caseName: 'Daily Reward',
        itemName: 'EMOTE_A',
        itemCategory: 'emote',
        rarity: 'common',
        isDuplicate: false,
        bonusWatchMinutes: 0,
        source: 'auto_dom',
      },
    ];

    const incoming: RewardUnpackRecord = {
      id: 'r-2',
      dedupeKey: buildRewardDedupeKey('daily', 'EMOTE_B', '2026-11-28T12:05:00.000Z'),
      openedAt: '2026-11-28T12:05:00.000Z',
      caseType: 'daily',
      caseName: 'Daily Reward',
      itemName: 'EMOTE_B',
      itemCategory: 'emote',
      rarity: 'rare',
      isDuplicate: false,
      bonusWatchMinutes: 0,
      source: 'auto_api',
    };

    const result = upsertRewardUnpack(existing, incoming);
    expect(existing).toHaveLength(1);
    expect(result.inserted).toBe(true);
    expect(result.records).toHaveLength(2);
  });
});

describe('sanitizeDebugPayload', () => {
  it('strips authorization, cookies, csrf/tokens, email, password, and payment fields recursively across objects and arrays', () => {
    const raw = {
      Authorization: 'Bearer super-secret-jwt',
      headers: {
        cookie: 'session=secret-cookie',
        'Set-Cookie': 'sid=abc123; HttpOnly',
        'X-CSRF-Token': 'csrf-xyz',
      },
      user: {
        username: 'nanuk007',
        Email: 'nanuk@example.com',
        passwordHash: 'hashed-pw',
        accessToken: 'tok-999',
        paymentMethods: [
          {
            Card: '4111-1111-1111-1111',
            BILLING: { street: '123 Secret St' },
            iban: 'DE89370400440532013000',
            ssn: '123-45-6789',
            brand: 'visa',
          },
        ],
      },
      progress: {
        level: 36,
        progress_xp: 1250,
      },
    };

    const sanitized = sanitizeDebugPayload(raw) as Record<string, unknown>;
    const serialized = JSON.stringify(sanitized);

    expect(serialized).not.toContain('super-secret-jwt');
    expect(serialized).not.toContain('secret-cookie');
    expect(serialized).not.toContain('sid=abc123');
    expect(serialized).not.toContain('csrf-xyz');
    expect(serialized).not.toContain('nanuk@example.com');
    expect(serialized).not.toContain('hashed-pw');
    expect(serialized).not.toContain('tok-999');
    expect(serialized).not.toContain('4111-1111-1111-1111');
    expect(serialized).not.toContain('123 Secret St');
    expect(serialized).not.toContain('DE89370400440532013000');
    expect(serialized).not.toContain('123-45-6789');

    expect(sanitized.Authorization).toBe('[REDACTED]');
    expect((sanitized.user as Record<string, unknown>).username).toBe('nanuk007');
    expect((sanitized.progress as Record<string, unknown>).level).toBe(36);
    expect((sanitized.progress as Record<string, unknown>).progress_xp).toBe(1250);
  });
});

describe('parseKickApiPayload', () => {
  const capturedAtIso = '2026-11-28T14:00:00.000Z';

  it('parses flat and nested XP progress payloads', () => {
    const flat = parseKickApiPayload(
      '/api/v2/user/progress',
      { level: 36, progress_xp: 1250, xp_to_next_level: 3571, total_xp: 4821 },
      capturedAtIso,
    );

    expect(flat.progress).toEqual({
      username: null,
      level: 36,
      progressXp: 1250,
      xpToNextLevel: 3571,
      totalXp: 4821,
      percentToNextLevel: (1250 / (1250 + 3571)) * 100,
      source: 'api',
      updatedAt: capturedAtIso,
    });

    const nestedData = parseKickApiPayload(
      '/api/v2/me',
      {
        data: {
          user: {
            username: 'nanuk007',
            level: 36,
            progress_xp: 1250,
            xp_to_next_level: 3571,
            total_xp: 4821,
          },
        },
      },
      capturedAtIso,
    );

    expect(nestedData.progress).toEqual({
      username: 'nanuk007',
      level: 36,
      progressXp: 1250,
      xpToNextLevel: 3571,
      totalXp: 4821,
      percentToNextLevel: (1250 / (1250 + 3571)) * 100,
      source: 'api',
      updatedAt: capturedAtIso,
    });

    const zeroDenominator = parseKickApiPayload(
      '/api/v2/user/progress',
      { level: 36, progress_xp: 0, xp_to_next_level: 0, total_xp: 0 },
      capturedAtIso,
    );
    expect(zeroDenominator.progress?.percentToNextLevel).toBeNull();
  });

  it('parses gamification and data.gamification XP containers (Spec 4.1)', () => {
    const direct = parseKickApiPayload(
      '/api/v2/user/gamification',
      {
        gamification: {
          level: 63,
          progress_xp: 3000,
          xp_to_next_level: 1000,
          total_xp: 50000,
        },
      },
      capturedAtIso,
    );
    expect(direct.progress).toEqual({
      username: null,
      level: 63,
      progressXp: 3000,
      xpToNextLevel: 1000,
      totalXp: 50000,
      percentToNextLevel: 75,
      source: 'api',
      updatedAt: capturedAtIso,
    });

    const nested = parseKickApiPayload(
      '/api/v2/me',
      {
        data: {
          gamification: {
            level: 63,
            progress_xp: 3000,
            xp_to_next_level: 1000,
            total_xp: 50000,
          },
        },
      },
      capturedAtIso,
    );
    expect(nested.progress).toEqual({
      username: null,
      level: 63,
      progressXp: 3000,
      xpToNextLevel: 1000,
      totalXp: 50000,
      percentToNextLevel: 75,
      source: 'api',
      updatedAt: capturedAtIso,
    });
  });

  it('keeps the IVS playback url so the in-app player can pull the stream itself', () => {
    const fromChannel = parseKickApiPayload(
      '/api/v2/channels/razzgo',
      {
        slug: 'razzgo',
        playback_url: 'https://video.live-video.net/v1/playlist/razzgo.m3u8',
        user: { username: 'RazzGo' },
        livestream: { is_live: true, viewer_count: 1200 },
      },
      capturedAtIso,
    );
    expect(fromChannel.channels?.[0]?.playbackUrl).toBe(
      'https://video.live-video.net/v1/playlist/razzgo.m3u8',
    );

    // Some endpoints nest it under the livestream instead of the channel.
    const fromLivestream = parseKickApiPayload(
      '/api/v2/channels/razzgo',
      {
        slug: 'razzgo',
        livestream: {
          is_live: true,
          playback_url: 'https://video.live-video.net/v1/playlist/nested.m3u8',
        },
      },
      capturedAtIso,
    );
    expect(fromLivestream.channels?.[0]?.playbackUrl).toBe(
      'https://video.live-video.net/v1/playlist/nested.m3u8',
    );

    // An offline channel has no playlist, and the field stays absent.
    const offline = parseKickApiPayload(
      '/api/v2/channels/razzgo',
      { slug: 'razzgo', livestream: null },
      capturedAtIso,
    );
    expect(offline.channels?.[0]?.playbackUrl).toBeUndefined();
  });

  it('parses single channel livestream status and arrays of followed/live channels', () => {
    const single = parseKickApiPayload(
      '/api/v2/channels/xqc',
      {
        slug: 'xqc',
        user: { username: 'xQc' },
        livestream: {
          is_live: true,
          viewer_count: 5000,
          categories: [{ name: 'Just Chatting' }],
        },
      },
      capturedAtIso,
    );

    expect(single.channels).toEqual([
      {
        slug: 'xqc',
        displayName: 'xQc',
        isLive: true,
        category: 'Just Chatting',
        viewerCount: 5000,
      },
    ]);

    const followedList = parseKickApiPayload(
      '/api/v2/channels/followed',
      {
        channels: [
          {
            slug: 'trainwreckstv',
            is_followed: true,
            livestream: { is_live: true, viewer_count: 12000, category: 'Slots' },
          },
          {
            slug: 'adinross',
            livestream: null,
          },
        ],
      },
      capturedAtIso,
    );

    expect(followedList.channels).toHaveLength(2);
    expect(followedList.channels?.[0]).toMatchObject({
      slug: 'trainwreckstv',
      isLive: true,
      isFollowed: true,
      viewerCount: 12000,
      category: 'Slots',
    });
    expect(followedList.channels?.[1]).toMatchObject({
      slug: 'adinross',
      isLive: false,
      isFollowed: true,
    });

    const categoryDirectoryList = parseKickApiPayload(
      '/stream/livestreams/en',
      {
        data: [
          {
            id: 1408,
            session_title: '24/7 Lofi Vibes & Subathon',
            is_live: true,
            viewer_count: 1540,
            viewers: 1540,
            channel: {
              slug: 'lofi247',
              user: { username: 'Lofi247' },
            },
            categories: [{ name: 'Just Chatting', slug: 'just-chatting' }],
          },
        ],
      },
      capturedAtIso,
    );

    expect(categoryDirectoryList.channels).toEqual([
      {
        slug: 'lofi247',
        displayName: 'Lofi247',
        isLive: true,
        livestreamId: '1408',
        viewerCount: 1540,
        category: 'Just Chatting',
        categorySlug: 'just-chatting',
        streamTitle: '24/7 Lofi Vibes & Subathon',
      },
    ]);
  });

  it('ignores malformed or unrelated payloads without throwing', () => {
    expect(() => parseKickApiPayload('/api/v2/unknown', null, capturedAtIso)).not.toThrow();
    expect(() => parseKickApiPayload('/api/v2/unknown', '{bad json', capturedAtIso)).not.toThrow();
    expect(() =>
      parseKickApiPayload('/api/v2/unknown', { foo: 'bar', count: 'not-a-number' }, capturedAtIso),
    ).not.toThrow();

    expect(parseKickApiPayload('/api/v2/unknown', null, capturedAtIso)).toEqual({});
    expect(parseKickApiPayload('/api/v2/unknown', '{bad json', capturedAtIso)).toEqual({});
    expect(parseKickApiPayload('/api/v2/unknown', { unrelated: [1, 2, 3] }, capturedAtIso)).toEqual(
      {},
    );
  });

  it('parses reward unpack and streak fields from Kick API responses', () => {
    const parsed = parseKickApiPayload(
      '/api/v2/rewards/unpack',
      {
        data: {
          case_type: 'daily',
          case_name: 'Daily Reward',
          item_name: 'FEELSCOMFYMAN',
          item_type: 'emote',
          rarity: 'uncommon',
          is_duplicate: true,
          bonus_watch_minutes: 25,
          current_streak: 91,
          freeze_count: 1,
        },
      },
      capturedAtIso,
    );

    expect(parsed.reward).toMatchObject({
      caseType: 'daily',
      caseName: 'Daily Reward',
      itemName: 'FEELSCOMFYMAN',
      itemCategory: 'emote',
      rarity: 'uncommon',
      isDuplicate: true,
      bonusWatchMinutes: 25,
      source: 'auto_api',
    });
    expect(parsed.streak).toMatchObject({
      currentStreakDays: 91,
      freezeCount: 1,
      updatedAt: capturedAtIso,
    });
  });
});

describe('parseDomProfileSnapshot', () => {
  it('parses profile progress and streak fixtures matching Kick screenshots', () => {
    const capturedAtIso = '2026-11-28T15:00:00.000Z';
    const result = parseDomProfileSnapshot(
      {
        username: 'nanuk007',
        progressLine: '75% towards Lvl 64',
        streakText: 'x90',
        freezeText: '1',
      },
      capturedAtIso,
    );

    expect(result.progress).toEqual({
      username: 'nanuk007',
      level: 63,
      progressXp: null,
      xpToNextLevel: null,
      totalXp: null,
      percentToNextLevel: 75,
      source: 'dom',
      updatedAt: capturedAtIso,
    });

    expect(result.streak).toEqual({
      currentStreakDays: 90,
      freezeCount: 1,
      updatedAt: capturedAtIso,
    });
  });

  it('returns empty object when profile DOM fields are empty or invalid', () => {
    const result = parseDomProfileSnapshot(
      { username: null, progressLine: '', streakText: 'none', freezeText: null },
      '2026-11-28T15:00:00.000Z',
    );
    expect(result).toEqual({});
  });
});

describe('parseDomRewardsModalSnapshot', () => {
  it('parses unpacked Daily Reward duplicate modal with bonus watch time and reset timestamp', () => {
    const capturedAtIso = '2026-11-28T15:00:00.000Z';
    const result = parseDomRewardsModalSnapshot(
      {
        caseTitle: 'Daily Reward',
        outcomeHeading: 'You Already Have This Reward!',
        bonusWatchText: '+25m watch time to Level 64',
        itemTypeText: 'EMOTE',
        itemNameText: 'FEELSCOMFYMAN',
        activeRarityDotIndex: 2,
        resetFooterText: 'Daily Reward resets at Nov 29, 01:00 AM',
      },
      capturedAtIso,
    );

    expect(result.reward).toBeDefined();
    expect(result.reward).toMatchObject({
      caseType: 'daily',
      caseName: 'Daily Reward',
      itemName: 'FEELSCOMFYMAN',
      itemCategory: 'emote',
      rarity: 'rare',
      isDuplicate: true,
      bonusWatchMinutes: 25,
      source: 'auto_dom',
      openedAt: capturedAtIso,
    });
    expect(result.reward?.dedupeKey).toBe(
      buildRewardDedupeKey('daily', 'FEELSCOMFYMAN', capturedAtIso),
    );

    expect(result.streak?.dailyResetAtIso).toBe('2026-11-29T01:00:00.000Z');
  });

  it('parses +<N>h bonus watch time and color hint fallback for rarity', () => {
    const capturedAtIso = '2026-11-28T15:00:00.000Z';
    const result = parseDomRewardsModalSnapshot(
      {
        caseTitle: 'Daily Reward',
        outcomeHeading: 'New Reward Unlocked!',
        bonusWatchText: '+2h watch time to Level 64',
        itemTypeText: 'Badge',
        itemNameText: 'GOLD_CROWN',
        activeRarityColorHint: '#F59E0B',
      },
      capturedAtIso,
    );

    expect(result.reward).toMatchObject({
      isDuplicate: false,
      bonusWatchMinutes: 120,
      itemCategory: 'badge',
      rarity: 'legendary',
      itemName: 'GOLD_CROWN',
    });
  });

  it('parses Sunset Reward Case status modal without emitting a fake reward unpack', () => {
    const capturedAtIso = '2026-11-28T15:00:00.000Z';
    const result = parseDomRewardsModalSnapshot(
      {
        caseTitle: 'Sunset Reward Case',
        subtitleText: 'Watch any stream for 3 hours to unlock a Sunset Reward Case',
        resetFooterText: 'Sunset Reward Case resets at Nov 29, 01:00 AM',
        claimButtonAvailable: false,
      },
      capturedAtIso,
    );

    expect(result.reward).toBeUndefined();
    expect(result.streak).toMatchObject({
      watchCaseName: 'Sunset Reward Case',
      watchCaseTargetMinutes: 180,
      dailyResetAtIso: '2026-11-29T01:00:00.000Z',
    });
  });

  it('rolls reset footer year forward when parsed date is more than 180 days in the past (Dec -> Jan rollover)', () => {
    const capturedAtIso = '2026-12-31T20:00:00.000Z';
    const result = parseDomRewardsModalSnapshot(
      {
        caseTitle: 'Daily Reward',
        resetFooterText: 'Daily Reward resets at Jan 1, 01:00 AM',
      },
      capturedAtIso,
    );

    expect(result.streak?.dailyResetAtIso).toBe('2027-01-01T01:00:00.000Z');
  });

  it('deduplicates repeated note segments across alternating upsertRewardUnpack merges', () => {
    const base = {
      id: 'kick-reward:1',
      dedupeKey: 'kick:reward:1',
      openedAt: '2026-12-01T14:33:00.000Z',
      caseType: 'watch_event' as const,
      caseName: 'Sunset Reward Case',
      itemName: 'Car',
      itemCategory: 'emote' as const,
      rarity: 'rare' as const,
      isDuplicate: false,
      bonusWatchMinutes: 0,
      source: 'auto_api' as const,
    };

    let records = upsertRewardUnpack([], { ...base, notes: 'Synced from Kick Rewards' }).records;
    records = upsertRewardUnpack(records, { ...base, notes: 'Boxed Kick Reward' }).records;
    records = upsertRewardUnpack(records, { ...base, notes: 'Synced from Kick Rewards' }).records;
    records = upsertRewardUnpack(records, { ...base, notes: 'Boxed Kick Reward' }).records;

    expect(records).toHaveLength(1);
    expect(records[0].notes).toBe('Synced from Kick Rewards; Boxed Kick Reward');
  });
});
