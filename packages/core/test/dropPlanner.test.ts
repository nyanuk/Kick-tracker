import { describe, expect, it } from 'vitest';
import {
  parseDropCampaignsAndProgress,
  planDropSchedule,
  refreshDropCampaignStatuses,
  selectNextDropCampaign,
} from '../src/drops/dropPlanner.js';

const NOW_MS = Date.parse('2026-11-29T15:00:00.000Z');

describe('parseDropCampaignsAndProgress & selectNextDropCampaign', () => {
  it('merges Kick campaigns and authenticated progress, skipping expired/upcoming campaigns', () => {
    const campaignsPayload = {
      data: [
        {
          id: 'camp-ark',
          name: 'Arkheron Launch',
          status: 'active',
          starts_at: '2026-11-27T15:00:00Z',
          ends_at: '2026-11-30T15:00:00Z',
          category: { name: 'Arkheron', slug: 'arkheron' },
          organization: { name: 'ArkStudios' },
          channels: [],
          rewards: [
            { id: 'r1', name: 'Mask', required_units: 30 },
            { id: 'r2', name: 'Skin', required_units: 240 },
          ],
        },
        {
          id: 'camp-cs2',
          name: 'CS2 Major 2026',
          status: 'active',
          starts_at: '2026-11-27T05:45:00Z',
          ends_at: '2026-12-13T17:30:00Z',
          category: { name: 'Counter-Strike 2', slug: 'counter-strike-2' },
          channels: [{ slug: 'esl_cs2' }, { user: { username: 'pgl' } }],
          rewards: [{ id: 'r3', name: 'Emote', required_units: 120 }],
        },
        {
          id: 'camp-old',
          name: 'Expired Drops',
          status: 'active',
          starts_at: '2026-06-01T00:00:00Z',
          ends_at: '2026-06-21T23:00:00Z',
          category: { name: 'Rust', slug: 'rust' },
          rewards: [{ id: 'r4', name: 'Box', required_units: 60 }],
        },
      ],
    };

    const progressPayload = {
      data: [
        {
          id: 'camp-ark',
          progress_units: 45,
          rewards: [
            { id: 'r1', progress_units: 30, claimed: true },
            { id: 'r2', progress_units: 45, claimed: false },
          ],
        },
        {
          id: 'camp-cs2',
          progress_units: 120,
          rewards: [{ id: 'r3', progress_units: 120, claimed: false }],
        },
      ],
    };

    const parsed = parseDropCampaignsAndProgress(campaignsPayload, progressPayload, NOW_MS);
    expect(parsed).toHaveLength(2);

    const ark = parsed.find((c) => c.id === 'camp-ark')!;
    expect(ark.status).toBe('active');
    expect(ark.progressMinutes).toBe(45);
    expect(ark.maxRequiredMinutes).toBe(240);
    expect(ark.remainingMinutes).toBe(195);
    expect(ark.allClaimed).toBe(false);
    expect(ark.rewards[0].claimed).toBe(true);
    expect(ark.rewards[1].readyToClaim).toBe(false);

    const cs2 = parsed.find((c) => c.id === 'camp-cs2')!;
    expect(cs2.status).toBe('completed');
    expect(cs2.eligibleChannelSlugs).toEqual(['esl_cs2', 'pgl']);
    expect(cs2.hasReadyReward).toBe(true);
    expect(cs2.remainingMinutes).toBe(0);
  });

  it('prioritizes urgent (<72h achievable) campaigns, respects pinned and excluded campaigns', () => {
    const campaigns = parseDropCampaignsAndProgress(
      {
        data: [
          {
            id: 'camp-long',
            name: 'Sunset Drop',
            starts_at: '2026-11-18T00:00:00Z',
            ends_at: '2027-01-01T00:00:00Z',
            category: { name: 'GTA VI', slug: 'grand-theft-auto-vi' },
            rewards: [{ id: 'g1', name: 'Badge', required_units: 15000 }],
          },
          {
            id: 'camp-quick',
            name: 'Quick Loot',
            starts_at: '2026-11-28T00:00:00Z',
            ends_at: '2026-12-20T00:00:00Z',
            category: { name: 'Valorant', slug: 'valorant' },
            rewards: [{ id: 'v1', name: 'Card', required_units: 60 }],
          },
          {
            id: 'camp-urgent',
            name: 'Urgent Drop',
            starts_at: '2026-11-28T00:00:00Z',
            ends_at: '2026-11-30T10:00:00Z', // 19h left (< 72h), 180m needed -> achievable!
            category: { name: 'Arkheron', slug: 'arkheron' },
            rewards: [{ id: 'a1', name: 'Skin', required_units: 180 }],
          },
        ],
      },
      null,
      NOW_MS,
    );

    // Default picks urgent achievable campaign first
    expect(
      selectNextDropCampaign(campaigns, {
        dropsPinnedCampaignId: null,
        dropsExcludedCampaignIds: [],
      }, NOW_MS)?.id,
    ).toBe('camp-urgent');

    // Excluding urgent falls back to shortest remaining (camp-quick)
    expect(
      selectNextDropCampaign(campaigns, {
        dropsPinnedCampaignId: null,
        dropsExcludedCampaignIds: ['camp-urgent'],
      }, NOW_MS)?.id,
    ).toBe('camp-quick');

    // Pinning overrides urgency
    expect(
      selectNextDropCampaign(campaigns, {
        dropsPinnedCampaignId: 'camp-long',
        dropsExcludedCampaignIds: [],
      }, NOW_MS)?.id,
    ).toBe('camp-long');
  });

  it('preserves upcoming campaigns, infers badge/emote category & imageUrl, and promotes upcoming->active & active->expired', () => {
    const parsed = parseDropCampaignsAndProgress(
      {
        data: [
          {
            id: 'camp-upcoming',
            name: 'Flash Event',
            status: 'upcoming',
            starts_at: '2026-11-29T16:00:00Z',
            ends_at: '2026-11-29T19:00:00Z',
            category: { name: 'Valorant', slug: 'valorant' },
            rewards: [
              {
                id: 'r-badge',
                name: 'Flash Chat Badge',
                required_units: 60,
                type: 'badge',
                image_url: 'https://cdn.kick.com/badge.png',
              },
              {
                id: 'r-emote',
                name: 'Flash Pog Emote',
                required_units: 120,
                imageUrl: 'https://cdn.kick.com/emote.png',
              },
            ],
          },
          {
            id: 'camp-ending-soon',
            name: 'Ending Event',
            status: 'active',
            starts_at: '2026-11-29T12:00:00Z',
            ends_at: '2026-11-29T16:30:00Z',
            category: { name: 'Rust', slug: 'rust' },
            rewards: [{ id: 'r-rust', name: 'Rust Crate', required_units: 60 }],
          },
        ],
      },
      null,
      NOW_MS,
    );

    expect(parsed).toHaveLength(2);
    const upcoming = parsed.find((c) => c.id === 'camp-upcoming')!;
    expect(upcoming.status).toBe('upcoming');
    expect(upcoming.rewards[0].itemCategory).toBe('badge');
    expect(upcoming.rewards[0].imageUrl).toBe('https://cdn.kick.com/badge.png');
    expect(upcoming.rewards[1].itemCategory).toBe('emote');
    expect(upcoming.rewards[1].imageUrl).toBe('https://cdn.kick.com/emote.png');

    // Advance clock to 16:35Z: camp-upcoming is active, camp-ending-soon expired
    const laterMs = Date.parse('2026-11-29T16:35:00.000Z');
    const refreshed = refreshDropCampaignStatuses(parsed, laterMs);
    expect(refreshed.newlyActivated.map((c) => c.id)).toEqual(['camp-upcoming']);
    expect(refreshed.newlyExpired.map((c) => c.id)).toEqual(['camp-ending-soon']);
    expect(refreshed.campaigns).toHaveLength(1);
    expect(refreshed.campaigns[0].id).toBe('camp-upcoming');
    expect(refreshed.campaigns[0].status).toBe('active');
  });

  it('uses EDF + Moore-Hodgson scheduling to finish maximum campaigns and skips impossible campaigns', () => {
    const campaigns = parseDropCampaignsAndProgress(
      {
        data: [
          // 14-day marathon drop
          {
            id: 'camp-long',
            name: 'Long Event',
            starts_at: '2026-11-20T00:00:00Z',
            ends_at: '2026-12-15T00:00:00Z',
            category: { name: 'GTA V', slug: 'grand-theft-auto-v' },
            rewards: [{ id: 'l1', name: 'Long Badge', required_units: 600 }],
          },
          // Tight flash drop: 2h needed in 3h window
          {
            id: 'camp-flash',
            name: 'Flash Drop',
            starts_at: '2026-11-29T14:00:00Z',
            ends_at: '2026-11-29T18:00:00Z',
            category: { name: 'CS2', slug: 'counter-strike-2' },
            rewards: [{ id: 'f1', name: 'Flash Badge', required_units: 120 }],
          },
          // Tight drop #2: 2h needed in 5h window
          {
            id: 'camp-tight2',
            name: 'Second Tight Drop',
            starts_at: '2026-11-29T14:00:00Z',
            ends_at: '2026-11-29T20:00:00Z',
            category: { name: 'Valorant', slug: 'valorant' },
            rewards: [{ id: 't1', name: 'Valo Emote', required_units: 120 }],
          },
          // Impossible drop: 4h needed in 1h remaining
          {
            id: 'camp-impossible',
            name: 'Too Late Drop',
            starts_at: '2026-11-29T10:00:00Z',
            ends_at: '2026-11-29T16:00:00Z',
            category: { name: 'Rust', slug: 'rust' },
            rewards: [{ id: 'i1', name: 'Rust Badge', required_units: 240 }],
          },
        ],
      },
      null,
      NOW_MS,
    );

    const plan = planDropSchedule(
      campaigns,
      { dropsPinnedCampaignId: null, dropsExcludedCampaignIds: [] },
      NOW_MS,
    );

    expect(plan.activeTarget?.id).toBe('camp-flash');
    const flash = plan.entries.find((e) => e.campaign.id === 'camp-flash')!;
    const tight2 = plan.entries.find((e) => e.campaign.id === 'camp-tight2')!;
    const long = plan.entries.find((e) => e.campaign.id === 'camp-long')!;
    const impossible = plan.entries.find((e) => e.campaign.id === 'camp-impossible')!;

    expect(flash.state).toBe('farming');
    expect(flash.isShortWindow).toBe(true);
    expect(flash.queueOrder).toBe(1);
    expect(tight2.queueOrder).toBe(2);
    expect(tight2.willCompleteAllInQueue).toBe(true);
    expect(long.queueOrder).toBe(3);
    expect(impossible.state).toBe('impossible');
    expect(plan.totals.activeBadgesRemaining).toBe(3);
    expect(plan.totals.activeEmotesRemaining).toBe(1);
  });

  it('handles partial-tier achievability and live-channel-aware fallback switching', () => {
    const campaigns = parseDropCampaignsAndProgress(
      {
        data: [
          {
            id: 'camp-partial',
            name: 'Partial Flash',
            starts_at: '2026-11-29T13:00:00Z',
            ends_at: '2026-11-29T17:00:00Z', // 2h left
            category: { name: 'Arkheron', slug: 'arkheron' },
            rewards: [
              { id: 'p-emote', name: 'Quick Emote', required_units: 60 },
              { id: 'p-badge', name: 'Long Badge', required_units: 240 },
            ],
          },
          {
            id: 'camp-backup',
            name: 'Backup Drop',
            starts_at: '2026-11-29T00:00:00Z',
            ends_at: '2026-12-05T00:00:00Z',
            category: { name: 'Valorant', slug: 'valorant' },
            rewards: [{ id: 'b-badge', name: 'Val Badge', required_units: 90 }],
          },
        ],
      },
      null,
      NOW_MS,
    );

    // #1 has no live channels; #2 does -> select #2 and record #1 in waitingForLive
    const planOfflineTop = planDropSchedule(
      campaigns,
      { dropsPinnedCampaignId: null, dropsExcludedCampaignIds: [] },
      NOW_MS,
      {
        valostreamer: {
          slug: 'valostreamer',
          isLive: true,
          category: 'Valorant',
          categorySlug: 'valorant',
          viewerCount: 500,
        },
      },
    );
    expect(planOfflineTop.activeTarget?.id).toBe('camp-backup');
    expect(planOfflineTop.waitingForLive.map((w) => w.campaign.id)).toEqual(['camp-partial']);
    const partialEntry = planOfflineTop.entries.find((e) => e.campaign.id === 'camp-partial')!;
    expect(partialEntry.achievableWatchMinutes).toBe(60);
    expect(partialEntry.achievableRewardsCount).toBe(1);
    expect(partialEntry.unclaimedRewardsCount).toBe(2);

    // Once #1 gets a live channel, scheduler switches immediately to #1
    const planLiveTop = planDropSchedule(
      campaigns,
      { dropsPinnedCampaignId: null, dropsExcludedCampaignIds: [] },
      NOW_MS,
      {
        arkstreamer: {
          slug: 'arkstreamer',
          isLive: true,
          category: 'Arkheron',
          categorySlug: 'arkheron',
          viewerCount: 120,
        },
        valostreamer: {
          slug: 'valostreamer',
          isLive: true,
          category: 'Valorant',
          categorySlug: 'valorant',
          viewerCount: 500,
        },
      },
    );
    expect(planLiveTop.activeTarget?.id).toBe('camp-partial');
    expect(planLiveTop.waitingForLive).toHaveLength(0);
  });
});

describe('planDropSchedule multi-drop priority & category exclusions', () => {
  const buildCampaigns = () =>
    parseDropCampaignsAndProgress(
      {
        data: [
          {
            id: 'camp-flash',
            name: 'Flash Drop',
            starts_at: '2026-11-29T14:00:00Z',
            ends_at: '2026-11-29T18:00:00Z',
            category: { name: 'Counter-Strike 2', slug: 'counter-strike-2' },
            rewards: [{ id: 'f1', name: 'Flash Badge', required_units: 120 }],
          },
          {
            id: 'camp-long',
            name: 'Long Event',
            starts_at: '2026-11-20T00:00:00Z',
            ends_at: '2026-12-25T00:00:00Z',
            category: { name: 'GTA V', slug: 'grand-theft-auto-v' },
            rewards: [{ id: 'l1', name: 'Long Badge', required_units: 600 }],
          },
          {
            id: 'camp-mid',
            name: 'Mid Event',
            starts_at: '2026-11-20T00:00:00Z',
            ends_at: '2026-12-20T00:00:00Z',
            category: { name: 'Valorant', slug: 'valorant' },
            rewards: [{ id: 'm1', name: 'Valo Card', required_units: 300 }],
          },
          {
            id: 'camp-rust',
            name: 'Rust Event',
            starts_at: '2026-11-20T00:00:00Z',
            ends_at: '2026-12-22T00:00:00Z',
            category: { name: 'Rust', slug: 'rust' },
            rewards: [{ id: 'r1', name: 'Rust Box', required_units: 60 }],
          },
        ],
      },
      null,
      NOW_MS,
    );

  const queueIds = (plan: ReturnType<typeof planDropSchedule>) =>
    plan.entries
      .filter((e) => e.queueOrder !== null)
      .sort((a, b) => (a.queueOrder ?? 0) - (b.queueOrder ?? 0))
      .map((e) => e.campaign.id);

  it('places priority campaigns after the pinned one, in the exact priority-list order', () => {
    const campaigns = buildCampaigns();

    const baseline = planDropSchedule(campaigns, {}, NOW_MS);
    expect(queueIds(baseline)).toEqual(['camp-flash', 'camp-rust', 'camp-mid', 'camp-long']);

    const prioritized = planDropSchedule(
      campaigns,
      { dropsPriorityCampaignIds: ['camp-long', 'unknown-id', 'camp-mid'] },
      NOW_MS,
    );
    expect(queueIds(prioritized)).toEqual(['camp-long', 'camp-mid', 'camp-rust', 'camp-flash']);
    expect(prioritized.activeTarget?.id).toBe('camp-long');

    const pinnedAndPrioritized = planDropSchedule(
      campaigns,
      {
        dropsPinnedCampaignId: 'camp-rust',
        dropsPriorityCampaignIds: ['camp-mid', 'camp-rust', 'camp-long'],
      },
      NOW_MS,
    );
    expect(queueIds(pinnedAndPrioritized)).toEqual([
      'camp-rust',
      'camp-mid',
      'camp-long',
      'camp-flash',
    ]);
  });

  it('ignores excluded campaigns in the priority list', () => {
    const plan = planDropSchedule(
      buildCampaigns(),
      {
        dropsPriorityCampaignIds: ['camp-long', 'camp-mid'],
        dropsExcludedCampaignIds: ['camp-long'],
      },
      NOW_MS,
    );
    expect(queueIds(plan)).toEqual(['camp-mid', 'camp-rust', 'camp-flash']);
    expect(plan.entries.find((e) => e.campaign.id === 'camp-long')?.state).toBe('excluded');
  });

  it('excludes campaigns whose game matches dropsExcludedCategories (slug or name, case-insensitive)', () => {
    const campaigns = buildCampaigns();

    const bySlug = planDropSchedule(
      campaigns,
      { dropsExcludedCategories: ['COUNTER-STRIKE-2'] },
      NOW_MS,
    );
    const flash = bySlug.entries.find((e) => e.campaign.id === 'camp-flash')!;
    expect(flash.state).toBe('excluded');
    expect(flash.queueOrder).toBeNull();
    expect(bySlug.activeTarget?.id).toBe('camp-rust');
    expect(queueIds(bySlug)).toEqual(['camp-rust', 'camp-mid', 'camp-long']);

    const byName = planDropSchedule(
      campaigns,
      {
        dropsExcludedCategories: ['  valorant ', 'Grand Theft Auto V'],
        dropsPriorityCampaignIds: ['camp-mid'],
      },
      NOW_MS,
    );
    expect(byName.entries.find((e) => e.campaign.id === 'camp-mid')?.state).toBe('excluded');
    expect(byName.entries.find((e) => e.campaign.id === 'camp-long')?.state).toBe('excluded');
    expect(queueIds(byName)).toEqual(['camp-flash', 'camp-rust']);

    expect(
      selectNextDropCampaign(campaigns, { dropsExcludedCategories: ['Counter-Strike 2', 'rust'] }, NOW_MS)
        ?.id,
    ).toBe('camp-mid');
  });
});
