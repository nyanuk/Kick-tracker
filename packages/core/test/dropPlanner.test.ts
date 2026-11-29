import { describe, expect, it } from 'vitest';
import { parseDropCampaignsAndProgress } from '../src/drops/dropPlanner.js';
import { selectNextDropCampaign } from '../src/drops/dropPlanner.js';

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
});
