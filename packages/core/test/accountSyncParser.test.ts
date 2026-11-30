import { describe, expect, it } from 'vitest';
import {
  buildBacklogRewardsFromCatalog,
  extractClaimedDropRewards,
  formatWatchMinutes,
  formatWatchMinutesText,
  inferCollectibleCatalogSource,
  mergeCollectiblesCatalog,
  parseChallengeClaimResponse,
  parseCollectiblesInventoryPayload,
  parseGamificationChallengesPayload,
  parseGamificationLevelPayload,
  parseGamificationStreakPayload,
  parseKickUserPayload,
  parseUserRewardsInventoryPayload,
} from '../src/parsers/accountSyncParser.js';
import type { DropCampaignProgress } from '../src/storage/schema.js';

const NOW_ISO = '2026-11-29T16:00:00.000Z';

describe('accountSyncParser', () => {
  it('parses Kick user profile payload defensively', () => {
    expect(parseKickUserPayload({ id: 98765, username: 'nanuk_tv' })).toEqual({
      userId: '98765',
      username: 'nanuk_tv',
    });
    expect(parseKickUserPayload({ data: { user: { user_id: '12', name: 'fallback' } } })).toEqual({
      userId: '12',
      username: 'fallback',
    });
    expect(parseKickUserPayload(null)).toEqual({ userId: null, username: null });
  });

  it('parses gamification level payload and calculates percentToNextLevel', () => {
    const progress = parseGamificationLevelPayload(
      {
        data: {
          level: 14,
          progress_xp: 250,
          xp_to_next_level: 750,
          total_xp: 8250,
        },
      },
      NOW_ISO,
      'nanuk_tv',
    );
    expect(progress).toEqual({
      username: 'nanuk_tv',
      level: 14,
      progressXp: 250,
      xpToNextLevel: 750,
      totalXp: 8250,
      percentToNextLevel: 25,
      source: 'api',
      updatedAt: NOW_ISO,
    });
    expect(parseGamificationLevelPayload({ data: {} }, NOW_ISO)).toBeUndefined();
  });

  it('parses gamification streak payload including recharge freezes and reset timestamp', () => {
    const streak = parseGamificationStreakPayload(
      {
        data: {
          current_streak: 9,
          recharge: { balance: 2, unavailable_reason: null },
          window: { ends_at: '2026-11-30T01:00:00Z' },
        },
      },
      NOW_ISO,
    );
    expect(streak).toEqual({
      currentStreakDays: 9,
      freezeCount: 2,
      dailyResetAtIso: '2026-11-30T01:00:00.000Z',
      updatedAt: NOW_ISO,
    });
  });

  it('parses challenges into daily status, 3h watch case progress, and already-claimed reward records', () => {
    const res = parseGamificationChallengesPayload(
      {
        data: [
          {
            id: 'ch-daily-1',
            name: 'Daily Reward',
            contributes_to_streak: true,
            status: 'claimed',
            window: { ends_at: '2026-11-30T01:00:00Z' },
            winner: {
              name: 'Green GG',
              type: 'emote',
              rarity: 'uncommon',
            },
            consolation: {
              watch_time_minutes: 30,
            },
          },
          {
            id: 'ch-sunset-1',
            name: 'Sunset Reward Case',
            contributes_to_streak: false,
            recurrence: 'event',
            status: 'claimable',
            current_value: 180,
            target_value: 180,
            active_period: {
              starts_at: '2026-11-01T00:00:00Z',
              ends_at: '2026-12-01T00:00:00Z',
            },
          },
        ],
      },
      NOW_ISO,
      '2026-11-29',
    );

    expect(res.challenges).toHaveLength(2);
    expect(res.challenges[1]).toMatchObject({
      id: 'ch-sunset-1',
      name: 'Sunset Reward Case',
      status: 'claimable',
      progressMinutes: 180,
      targetMinutes: 180,
    });
    expect(res.streakPatch).toMatchObject({
      dailyClaimedForCycleKey: '2026-11-29',
      dailyResetAtIso: '2026-11-30T01:00:00.000Z',
      watchCaseName: 'Sunset Reward Case',
      watchCaseProgressMinutes: 180,
      watchCaseTargetMinutes: 180,
      watchCaseCycleKey: '2026-11-29',
    });
    expect(res.claimedRewards).toHaveLength(1);
    expect(res.claimedRewards[0]).toMatchObject({
      id: 'kick-challenge:ch-daily-1:2026-11-29',
      dedupeKey: 'kick:challenge:ch-daily-1:2026-11-29',
      caseType: 'daily',
      itemName: 'Green GG',
      itemCategory: 'emote',
      rarity: 'uncommon',
      isDuplicate: true,
      bonusWatchMinutes: 30,
    });
  });

  it('parses challenge claim responses for watch-time consolation and regular items', () => {
    const watchTimeClaim = parseChallengeClaimResponse(
      {
        data: {
          winner: {
            rarity: 'rare',
            watch_time: { watch_time_minutes: 45 },
          },
        },
      },
      { id: 'ch-sunset', name: 'Sunset Reward Case', contributesToStreak: false },
      NOW_ISO,
      '2026-11-29',
    );
    expect(watchTimeClaim).toMatchObject({
      caseType: 'watch_event',
      itemCategory: 'xp',
      rarity: 'rare',
      bonusWatchMinutes: 45,
      isDuplicate: false,
    });
  });

  it('filters owned collectibles into rewards while keeping full catalog (unlocked + locked + imageUrl)', () => {
    const collectibles = parseCollectiblesInventoryPayload(
      {
        data: [
          {
            id: 'c1',
            name: 'Golden Kick',
            owned: true,
            rarity: 'legendary',
            type: 'collectible',
            image_url: 'https://files.kick.com/collectibles/c1.png',
            unlocked_at: '2026-11-20T10:00:00Z',
          },
          {
            id: 'c2',
            name: 'Locked Item',
            owned: false,
            rarity: 'mythic',
            type: 'badge',
            image_url: '//files.kick.com/collectibles/c2.webp',
          },
        ],
      },
      NOW_ISO,
    );
    expect(collectibles.totalCount).toBe(2);
    expect(collectibles.ownedCount).toBe(1);
    expect(collectibles.catalog).toEqual([
      {
        id: 'c1',
        name: 'Golden Kick',
        itemCategory: 'collectible',
        rarity: 'legendary',
        unlocked: true,
        unlockedAt: '2026-11-20T10:00:00.000Z',
        imageUrl: 'https://files.kick.com/collectibles/c1.png',
        catalogSource: 'collectibles',
      },
      {
        id: 'c2',
        name: 'Locked Item',
        itemCategory: 'badge',
        rarity: 'mythic',
        unlocked: false,
        unlockedAt: null,
        imageUrl: 'https://files.kick.com/collectibles/c2.webp',
        catalogSource: 'collectibles',
      },
    ]);
    expect(collectibles.rewards[0]).toMatchObject({
      dedupeKey: 'kick:collectible:c1',
      rarity: 'legendary',
      itemName: 'Golden Kick',
      imageUrl: 'https://files.kick.com/collectibles/c1.png',
      collectibleId: 'c1',
    });

    const merged = mergeCollectiblesCatalog(collectibles.catalog, [
      {
        id: 'c2',
        name: 'Locked Item',
        itemCategory: 'badge',
        rarity: 'mythic',
        unlocked: true,
        unlockedAt: '2026-11-29T18:00:00.000Z',
        imageUrl: null,
      },
    ]);
    expect(merged.find((c) => c.id === 'c2')).toMatchObject({
      unlocked: true,
      unlockedAt: '2026-11-29T18:00:00.000Z',
      imageUrl: 'https://files.kick.com/collectibles/c2.webp',
    });

    const boxed = parseUserRewardsInventoryPayload(
      {
        data: {
          rewards: [{ id: 'rw-9', name: 'Mystery Badge', rarity: 'epic', reward_type: 'badge' }],
        },
      },
      NOW_ISO,
      { boxed: true },
    );
    expect(boxed.boxedIds).toEqual(['rw-9']);
    expect(boxed.rewards[0]).toMatchObject({
      dedupeKey: 'kick:reward:rw-9',
      rarity: 'epic',
      itemCategory: 'badge',
      notes: 'Boxed Kick Reward',
    });
  });

  it('extracts claimed drops across campaigns cleanly', () => {
    const campaigns: DropCampaignProgress[] = [
      {
        id: 'camp-1',
        name: 'Rust Fest',
        organizationName: 'Facepunch',
        categoryName: 'Rust',
        categorySlug: 'rust',
        eligibleChannelSlugs: ['x'],
        startsAt: null,
        endsAt: null,
        status: 'active',
        progressMinutes: 120,
        maxRequiredMinutes: 240,
        remainingMinutes: 120,
        allClaimed: false,
        hasReadyReward: true,
        rewards: [
          { id: 'd1', name: 'Rust Door', requiredMinutes: 60, progressMinutes: 60, claimed: true, readyToClaim: false },
          { id: 'd2', name: 'Rust AK', requiredMinutes: 120, progressMinutes: 120, claimed: false, readyToClaim: true },
        ],
        updatedAt: NOW_ISO,
      },
    ];
    const claimed = extractClaimedDropRewards(campaigns, NOW_ISO);
    expect(claimed).toHaveLength(1);
    expect(claimed[0]).toMatchObject({
      dedupeKey: 'kick:drop:camp-1:d1',
      caseType: 'watch_event',
      caseName: 'Drop: Rust Fest',
      itemName: 'Rust Door',
    });
  });

  it('formats watch-time minutes as minutes (<60m), hours (60m-23h59m), and days (24h+)', () => {
    expect(formatWatchMinutes(0)).toBe('0m');
    expect(formatWatchMinutes(25)).toBe('25m');
    expect(formatWatchMinutes(60)).toBe('1h');
    expect(formatWatchMinutes(90)).toBe('1h 30m');
    expect(formatWatchMinutes(360)).toBe('6h');
    expect(formatWatchMinutes(1440)).toBe('1d');
    expect(formatWatchMinutes(1500)).toBe('1d 1h');
    expect(formatWatchMinutes(1530)).toBe('1d 1h 30m');
    expect(formatWatchMinutes(1445)).toBe('1d 5m');

    expect(formatWatchMinutesText('+25m Watch Time')).toBe('+25m Watch Time');
    expect(formatWatchMinutesText('+360m Watch Time XP')).toBe('+6h Watch Time XP');
    expect(formatWatchMinutesText('Duplicate consolation (+1500m)')).toBe(
      'Duplicate consolation (+1d 1h)',
    );

    const sixHourClaim = parseChallengeClaimResponse(
      {
        data: {
          winner: {
            rarity: 'common',
            watch_time: { watch_time_minutes: 360 },
          },
        },
      },
      { id: 'ch-sunset', name: 'Sunset Reward Case', contributesToStreak: false },
      NOW_ISO,
      '2026-11-29',
    );
    expect(sixHourClaim?.itemName).toBe('+6h Watch Time XP');
  });

  it('parses rarity-grouped, unlock-split, Laravel paginated, nested code/emote/badge collectibles and backlogs unlocked items', () => {
    // 1) Rarity-grouped + meta block + nested emote/badge + unlocked_at: null locked items
    const grouped = parseCollectiblesInventoryPayload(
      {
        meta: { total: 4, unlocked: 2 },
        data: {
          mythic: [
            {
              uuid: 'm-1',
              code: 'KICKCROWN',
              badge: { id: 'b-1', name: 'KICK Crown', asset_url: 'https://ext.cdn.kick.com/badges/crown.png' },
              unlocked_at: null,
            },
          ],
          legendary: [
            {
              id: 'l-1',
              code: 'GOLDENK',
              type: 'badge',
              status: 'unlocked',
              collected_at: '2026-10-01T12:00:00Z',
              urls: { large: 'https://ext.cdn.kick.com/badges/goldenk.png' },
            },
          ],
          epic: [
            {
              emote: {
                id: 'e-1',
                emote_code: 'GOLDENCLAP',
                preview_url: 'https://ext.cdn.kick.com/emotes/goldenclap.gif',
              },
              count: 1,
            },
          ],
          common: [
            {
              id: 's-1',
              name: 'RECHARGE',
              type: 'streak_recharge',
              locked: true,
            },
          ],
        },
      },
      NOW_ISO,
    );

    expect(grouped.totalCount).toBe(4);
    expect(grouped.ownedCount).toBe(2);
    expect(grouped.catalog.find((c) => c.id === 'm-1')).toMatchObject({
      name: 'KICKCROWN',
      rarity: 'mythic',
      itemCategory: 'badge',
      unlocked: false,
      unlockedAt: null,
      imageUrl: 'https://ext.cdn.kick.com/badges/crown.png',
    });
    expect(grouped.catalog.find((c) => c.id === 'l-1')).toMatchObject({
      name: 'GOLDENK',
      rarity: 'legendary',
      itemCategory: 'badge',
      unlocked: true,
      unlockedAt: '2026-10-01T12:00:00.000Z',
      imageUrl: 'https://ext.cdn.kick.com/badges/goldenk.png',
    });
    expect(grouped.catalog.find((c) => c.id === 'e-1')).toMatchObject({
      name: 'GOLDENCLAP',
      rarity: 'epic',
      itemCategory: 'emote',
      unlocked: true,
      imageUrl: 'https://ext.cdn.kick.com/emotes/goldenclap.gif',
    });
    expect(grouped.catalog.find((c) => c.id === 's-1')).toMatchObject({
      name: 'RECHARGE',
      rarity: 'common',
      itemCategory: 'collectible',
      unlocked: false,
    });

    // 2) Unlock-split + Laravel paginated data.data + numeric/object rarity
    const splitPaginated = parseCollectiblesInventoryPayload(
      {
        data: {
          current_page: 1,
          last_page: 2,
          unlocked: {
            data: [
              { id: 'u1', display_name: 'ALIEN', rarity: { name: 'Rare' }, category: 'emote' },
            ],
          },
          locked: {
            data: [
              { id: 'u2', display_name: 'GOAT', rarity: 4, category: 'badge' },
            ],
          },
        },
      },
      NOW_ISO,
    );
    expect(splitPaginated.totalCount).toBe(2);
    expect(splitPaginated.ownedCount).toBe(1);
    expect(splitPaginated.catalog.find((c) => c.id === 'u2')).toMatchObject({
      rarity: 'legendary',
      unlocked: false,
    });

    // 3) parseUserRewardsInventoryPayload with challenge-style winner / consolation / watch_time
    const v1Rewards = parseUserRewardsInventoryPayload(
      {
        data: {
          current_page: 1,
          data: [
            {
              reward_id: 'rw-hist-1',
              challenge_name: 'Daily Reward',
              rarity: 'uncommon',
              winner: { name: 'KEKWait', type: 'emote', image_url: 'https://ext.cdn.kick.com/emotes/kek.png' },
              consolation: { watch_time_minutes: 45 },
              claimed_at: '2026-11-15T10:00:00Z',
            },
            {
              reward_id: 'rw-hist-2',
              challenge_name: 'Sunset Reward Case',
              winner: { rarity: 'common', watch_time: { watch_time_minutes: 360 } },
              claimed_at: '2026-11-16T10:00:00Z',
            },
          ],
        },
      },
      NOW_ISO,
    );
    expect(v1Rewards.totalCount).toBe(2);
    expect(v1Rewards.rewards[0]).toMatchObject({
      id: 'kick-reward:rw-hist-1',
      caseType: 'daily',
      itemName: 'KEKWait',
      itemCategory: 'emote',
      rarity: 'uncommon',
      isDuplicate: true,
      bonusWatchMinutes: 45,
      notes: 'Duplicate consolation (+45m)',
    });
    expect(v1Rewards.rewards[1]).toMatchObject({
      id: 'kick-reward:rw-hist-2',
      caseType: 'watch_event',
      itemName: '+6h Watch Time XP',
      itemCategory: 'xp',
      bonusWatchMinutes: 360,
    });
    expect(v1Rewards.catalog).toHaveLength(1);
    expect(v1Rewards.catalog[0]).toMatchObject({
      id: 'rw-hist-1',
      name: 'KEKWait',
      itemCategory: 'emote',
    });

    // 4) buildBacklogRewardsFromCatalog skips existing collectibleId / dedupeKey and creates missing unlocked entries
    const backlog = buildBacklogRewardsFromCatalog(
      grouped.catalog,
      [
        {
          id: 'existing-1',
          dedupeKey: 'other',
          openedAt: NOW_ISO,
          caseType: 'daily',
          caseName: 'Daily Reward',
          itemName: 'GOLDENK',
          itemCategory: 'badge',
          rarity: 'legendary',
          isDuplicate: false,
          bonusWatchMinutes: 0,
          source: 'auto_api',
          collectibleId: 'l-1',
        },
      ],
      NOW_ISO,
    );
    expect(backlog).toHaveLength(1);
    expect(backlog[0]).toMatchObject({
      id: 'kick-collectible:e-1',
      collectibleId: 'e-1',
      itemName: 'GOLDENCLAP',
      rarity: 'epic',
    });
  });

  it('parses exact live Kick collectibles { card_url, id, owned, rarity, type } without name and rewardsV2 { display_label, source_label, reward_id, thumbnail_url }', () => {
    const colParsed = parseCollectiblesInventoryPayload(
      {
        data: [
          {
            id: '019f1226-fd7e-7b25-89f6-09817fe9eb86',
            type: 'emote',
            rarity: 'epic',
            owned: true,
            card_url: 'https://ext.cdn.kick.com/chat/emotes/shields/golden_clap_card.png',
          },
          {
            id: '019f9999-0000-7000-8000-abcdef12a4b9',
            type: 'badge',
            rarity: 'mythic',
            owned: false,
            card_url: 'https://ext.cdn.kick.com/badges/1fc8c577-5663-48f8-adc9-c62dc02c169d.png',
          },
        ],
        message: 'OK',
      },
      NOW_ISO,
    );

    expect(colParsed.totalCount).toBe(2);
    expect(colParsed.ownedCount).toBe(1);
    expect(colParsed.catalog[0]).toMatchObject({
      id: '019f1226-fd7e-7b25-89f6-09817fe9eb86',
      name: 'golden clap',
      itemCategory: 'emote',
      rarity: 'epic',
      unlocked: true,
      catalogSource: 'collectibles',
      imageUrl: 'https://ext.cdn.kick.com/chat/emotes/shields/golden_clap_card.png',
    });
    expect(colParsed.catalog[1]).toMatchObject({
      id: '019f9999-0000-7000-8000-abcdef12a4b9',
      name: 'Mythic Badge #a4b9',
      itemCategory: 'badge',
      rarity: 'mythic',
      unlocked: false,
      imageUrl: 'https://ext.cdn.kick.com/badges/1fc8c577-5663-48f8-adc9-c62dc02c169d.png',
    });

    const rwParsed = parseUserRewardsInventoryPayload(
      {
        data: {
          rewards: [
            {
              id: 'hist-1',
              reward_id: '019f9999-0000-7000-8000-abcdef12a4b9',
              display_label: 'KICKCROWN',
              rarity: 'mythic',
              source: 'watch_event',
              source_label: 'Sunset Reward Case',
              thumbnail_url: 'https://ext.cdn.kick.com/badges/1fc8c577-5663-48f8-adc9-c62dc02c169d.png',
              type: 'badge',
            },
          ],
        },
        message: 'OK',
      },
      NOW_ISO,
    );

    expect(rwParsed.totalCount).toBe(1);
    expect(rwParsed.rewards[0]).toMatchObject({
      id: 'kick-reward:hist-1',
      itemName: 'KICKCROWN',
      caseName: 'Sunset Reward Case',
      caseType: 'watch_event',
      rarity: 'mythic',
      itemCategory: 'badge',
      collectibleId: '019f9999-0000-7000-8000-abcdef12a4b9',
      imageUrl: 'https://ext.cdn.kick.com/badges/1fc8c577-5663-48f8-adc9-c62dc02c169d.png',
    });

    const merged = mergeCollectiblesCatalog(colParsed.catalog, rwParsed.catalog);
    expect(merged.find((c) => c.id === '019f9999-0000-7000-8000-abcdef12a4b9')).toMatchObject({
      name: 'KICKCROWN',
      unlocked: true,
      catalogSource: 'collectibles',
    });

    // Real 32-char hashed Kick card_url filenames + dom-* duplicate stripping
    const realCardUrls = parseCollectiblesInventoryPayload(
      {
        data: [
          {
            id: 'gk-1',
            owned: true,
            rarity: 'legendary',
            type: 'badge',
            card_url: 'https://ext.cdn.kick.com/chat/badges/cards/GoldenK_Legendary_card_6b2f352ab65d44a18e060e521d0191fb.png',
          },
          {
            id: 'uni-1',
            owned: false,
            rarity: 'mythic',
            type: 'badge',
            card_url: 'https://ext.cdn.kick.com/chat/badges/cards/Unikorn_Myth_card_24a6d34c2c384575af890cf88dd162c7.png',
          },
          {
            id: 'sr-1',
            owned: false,
            rarity: 'rare',
            type: 'streak_recharge',
            card_url: 'https://ext.cdn.kick.com/drops/reward-image/a3bbee0f-0181-47c3-982d-1dbeb88a51fd.png',
          },
        ],
      },
      NOW_ISO,
    );
    expect(realCardUrls.catalog.map((c) => c.name)).toEqual([
      'GoldenK',
      'Unikorn',
      'Streak Recharge',
    ]);

    const cleaned = mergeCollectiblesCatalog(
      [
        {
          id: 'dom-collectible-badge',
          name: 'badge',
          itemCategory: 'collectible',
          rarity: 'legendary',
          unlocked: true,
          unlockedAt: null,
          imageUrl: 'https://ext.cdn.kick.com/chat/badges/cards/GoldenK_Legendary_card_6b2f352ab65d44a18e060e521d0191fb.png',
        },
        {
          id: 'gk-1',
          name: 'Legendary Badge #gk-1',
          itemCategory: 'badge',
          rarity: 'legendary',
          unlocked: true,
          unlockedAt: null,
          imageUrl: 'https://ext.cdn.kick.com/chat/badges/cards/GoldenK_Legendary_card_6b2f352ab65d44a18e060e521d0191fb.png',
        },
      ],
      [],
    );
    expect(cleaned.some((c) => c.id.startsWith('dom-'))).toBe(false);
    expect(cleaned[0]?.name).toBe('GoldenK');

    // Non-card Drop badge on ext.cdn.kick.com/chat/badges/ is inferred as 'drops' and upgrades legacy items
    const legacyDropBadge = {
      id: '01a0c7c4-9368-7f16-a914-ee9a060a136e',
      name: 'DEDsafio Nutria',
      itemCategory: 'badge' as const,
      rarity: 'legendary' as const,
      unlocked: true,
      unlockedAt: NOW_ISO,
      imageUrl: 'https://ext.cdn.kick.com/chat/badges/DEDsafioNutria_01a0cbff-5134-75df-9dd4-8b073e36da21.png',
    };
    expect(inferCollectibleCatalogSource(legacyDropBadge)).toBe('drops');
    const upgradedDrop = mergeCollectiblesCatalog(
      [legacyDropBadge],
      [{ ...legacyDropBadge, catalogSource: 'drops', sourceLabel: 'DEDsafio 4 Minecraft' }],
    );
    expect(upgradedDrop[0]).toMatchObject({
      catalogSource: 'drops',
      sourceLabel: 'DEDsafio 4 Minecraft',
    });
  });
});
