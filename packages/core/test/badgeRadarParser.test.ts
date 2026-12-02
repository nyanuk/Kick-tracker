import { describe, expect, it } from 'vitest';
import {
  classifyBadgeCost,
  mergeBadgeRadarRecords,
  parseBadgeBaseCoHtml,
  parseBadgeBaseDeHtml,
  parseDiscordBadgeMessages,
  parseStreamDatabaseEventsHtml,
  type ObtainableBadgeRecord,
} from '../src/index.js';

const NOW_ISO = '2026-12-02T12:00:00.000Z';
const CDN = 'https://static-cdn.jtvnw.net/badges/v1';

describe('classifyBadgeCost', () => {
  it('treats watch / drops requirements as free', () => {
    const watch = classifyBadgeCost('Watch any <b>Twitch Recap</b> stream for 30 minutes during the event.');
    expect(watch.costKind).toBe('free');
    expect(watch.estimatedCost).toBeNull();
    expect(watch.howToGet).toBe('Watch any Twitch Recap stream for 30 minutes during the event.');

    expect(classifyBadgeCost('Earn it via Drops – kostenlos!').costKind).toBe('free');
    expect(classifyBadgeCost('Claim it, no purchase necessary.').costKind).toBe('free');
  });

  it('extracts gift sub counts', () => {
    const result = classifyBadgeCost('Gift 2 subs to any channel during the Holiday event.');
    expect(result.costKind).toBe('paid');
    expect(result.estimatedCost).toBe('2 Gift Subs');

    expect(classifyBadgeCost('Verschenke 5 Abos im Event-Zeitraum').estimatedCost).toBe('5 Gift Subs');
    expect(classifyBadgeCost('Gift a sub to unlock').estimatedCost).toBe('1 Gift Sub');
  });

  it('extracts currency amounts and bits', () => {
    const dollars = classifyBadgeCost('Subscribe to a partner for $9.99 to receive the badge.');
    expect(dollars.costKind).toBe('paid');
    expect(dollars.estimatedCost).toBe('$9.99');

    const euros = classifyBadgeCost('Kaufe das Abo für 4,99 €');
    expect(euros.costKind).toBe('paid');
    expect(euros.estimatedCost).toBe('€4.99');

    const bits = classifyBadgeCost('Cheer 300 Bits in any channel with Hype Chat.');
    expect(bits.costKind).toBe('paid');
    expect(bits.estimatedCost).toBe('300 Bits');

    expect(classifyBadgeCost('Subscribe to the streamer').estimatedCost).toBe('1 Sub');
    expect(classifyBadgeCost('Buy a ticket or official merch').estimatedCost).toBe('Ticket / Merch');
  });

  it('returns unknown when there are no signals and caps howToGet length', () => {
    const unknown = classifyBadgeCost('A mysterious limited edition emblem.');
    expect(unknown.costKind).toBe('unknown');
    expect(unknown.estimatedCost).toBeNull();

    const long = classifyBadgeCost(`Watch ${'very '.repeat(100)}long streams`);
    expect(long.howToGet.length).toBeLessThanOrEqual(220);
    expect(long.howToGet.endsWith('…')).toBe(true);
  });
});

describe('parseStreamDatabaseEventsHtml', () => {
  const nextData = {
    props: {
      pageProps: {
        initialEvents: [
          {
            id: 101,
            title: 'Twitch Recap 2026',
            content: '<p>Watch the Recap stream and share your recap to earn this badge.</p>',
            start_at_date: '2026-12-01',
            start_at_time: '17:00',
            end_at_date: '2026-12-15',
            end_at_time: null,
            twitch_global_badges: [
              {
                current: {
                  set_id: 'twitch-recap-2026',
                  version: {
                    id: '1',
                    title: 'Twitch Recap 2026',
                    description: 'Watch any stream with Recap enabled for free.',
                    click_url: 'https://www.twitch.tv/annual-recap',
                    image_url_1x: `${CDN}/aaaa-1111/1`,
                    image_url_2x: `${CDN}/aaaa-1111/2`,
                    image_url_4x: `${CDN}/aaaa-1111/3`,
                  },
                },
              },
            ],
          },
          {
            id: 102,
            title: 'Holiday Gifting Event',
            content: 'Gift 2 subs to any channel.',
            start_at_date: '2026-12-20',
            start_at_time: '00:00:00',
            end_at_date: '2026-12-31',
            end_at_time: '23:59:00',
            twitch_global_badges: [
              {
                current: {
                  set_id: 'holiday-gifter-2026',
                  version: {
                    title: 'Holiday Gifter 2026',
                    description: '',
                    click_url: null,
                    image_url_1x: `${CDN}/bbbb-2222/1`,
                    image_url_2x: `${CDN}/bbbb-2222/2`,
                    image_url_4x: null,
                  },
                },
              },
            ],
          },
          {
            id: 103,
            title: 'Community meetup',
            content: 'Just hanging out.',
            start_at_date: '2026-11-01',
            start_at_time: '10:00',
            end_at_date: '2026-11-01',
            end_at_time: '12:00',
            twitch_global_badges: [],
          },
        ],
      },
    },
    page: '/twitch/events',
  };
  const html = `<!DOCTYPE html><html><head><title>Events</title></head><body><div id="__next"></div>
<script id="__NEXT_DATA__" type="application/json">${JSON.stringify(nextData)}</script></body></html>`;

  it('extracts badge events with dates, images and active state', () => {
    const records = parseStreamDatabaseEventsHtml(html, NOW_ISO);
    expect(records).toHaveLength(2);

    const recap = records.find((record) => record.title === 'Twitch Recap 2026');
    expect(recap).toMatchObject({
      platform: 'twitch',
      costKind: 'free',
      estimatedCost: null,
      startsAt: '2026-12-01T17:00:00.000Z',
      endsAt: '2026-12-15T23:59:59.000Z',
      isActive: true,
      imageUrl: `${CDN}/aaaa-1111/3`,
      sourceUrl: 'https://www.twitch.tv/annual-recap',
      sources: ['streamdatabase'],
      firstSeenAt: NOW_ISO,
    });
    expect(recap?.howToGet).toBe('Watch any stream with Recap enabled for free.');

    const gifter = records.find((record) => record.title === 'Holiday Gifter 2026');
    expect(gifter).toMatchObject({
      costKind: 'paid',
      estimatedCost: '2 Gift Subs',
      isActive: false,
      imageUrl: `${CDN}/bbbb-2222/2`,
      sourceUrl: null,
    });
  });

  it('returns an empty list for pages without valid __NEXT_DATA__', () => {
    expect(parseStreamDatabaseEventsHtml('<html></html>', NOW_ISO)).toEqual([]);
    expect(
      parseStreamDatabaseEventsHtml('<script id="__NEXT_DATA__" type="application/json">{oops</script>', NOW_ISO),
    ).toEqual([]);
  });
});

describe('parseBadgeBaseDeHtml', () => {
  const html = `
<main class="grid">
  <a href="/badge/twitch-recap-2026" class="rounded-xl border p-4">
    <div class="flex items-center gap-2">
      <span class="h-2 w-2 rounded-full bg-emerald-500"></span>
      <img src="${CDN}/aaaa-1111/1" srcset="${CDN}/aaaa-1111/2 2x, ${CDN}/aaaa-1111/3 4x" alt="Twitch Recap 2026 Badge">
    </div>
    <h2 class="text-lg font-bold">Twitch Recap 2026</h2>
    <p>Schaue einen Recap-Stream, um das Badge kostenlos zu erhalten.</p>
    <p class="text-sm">01.12.2026 – 15.12.2026</p>
  </a>
  <a href="https://badgebase.de/badge/subtember-2026" class="rounded-xl border p-4">
    <img src="${CDN}/cccc-3333/3" alt="Subtember">
    <h2 class="text-lg font-bold">Subtember 2026</h2>
    <p>Abonniere einen Kanal oder verschenke 1 Abo.</p>
    <p class="text-sm">01.09.2026 – 30.09.2026</p>
  </a>
  <a href="/impressum">Impressum</a>
</main>`;

  it('parses badge cards with titles, links, dates and the green active dot', () => {
    const records = parseBadgeBaseDeHtml(html, NOW_ISO);
    expect(records).toHaveLength(2);

    const recap = records.find((record) => record.title === 'Twitch Recap 2026');
    expect(recap).toMatchObject({
      platform: 'twitch',
      costKind: 'free',
      isActive: true,
      imageUrl: `${CDN}/aaaa-1111/3`,
      sourceUrl: 'https://badgebase.de/badge/twitch-recap-2026',
      startsAt: '2026-12-01T00:00:00.000Z',
      endsAt: '2026-12-15T23:59:59.000Z',
      sources: ['badgebase.de'],
    });
    expect(recap?.howToGet).toBe('Schaue einen Recap-Stream, um das Badge kostenlos zu erhalten.');

    const subtember = records.find((record) => record.title === 'Subtember 2026');
    expect(subtember).toMatchObject({
      costKind: 'paid',
      estimatedCost: '1 Gift Sub',
      isActive: false,
      sourceUrl: 'https://badgebase.de/badge/subtember-2026',
      endsAt: '2026-09-30T23:59:59.000Z',
    });
  });
});

describe('parseBadgeBaseCoHtml', () => {
  const html = `
<section class="home-hero">
  <div class="home-hero__badges">
    <img class="home-hero__badge" src="${CDN}/dead-0000/3" alt="Decorative">
    <a class="home-hero__badge home-hero__badge--2" href="/badges/decor"><img src="${CDN}/dead-0001/3" alt="Decor 2"></a>
  </div>
</section>
<section class="badge-list">
  <article class="badge-card">
    <a href="/badges/twitch-recap-2026"><img src="${CDN}/aaaa-1111/2" alt="Twitch Recap 2026"></a>
    <h3 class="badge-card__title"><a href="/badges/twitch-recap-2026">Twitch Recap 2026</a></h3>
    <p>Available now – watch a Recap stream until Dec 15, 2026.</p>
  </article>
  <a class="post-card" href="https://badgebase.co/posts/gamer-gift-badge">
    <img src="${CDN}/eeee-5555/3" alt="Gamer Gifter">
    <span class="post-card__title">Gamer Gifter</span>
    <p>Cheer 500 Bits during the charity stream.</p>
  </a>
</section>`;

  it('ignores hero decorations and parses linked badge cards/posts', () => {
    const records = parseBadgeBaseCoHtml(html, NOW_ISO);
    expect(records.map((record) => record.title).sort()).toEqual(['Gamer Gifter', 'Twitch Recap 2026']);
    expect(records.some((record) => record.imageUrl?.includes('dead-'))).toBe(false);

    const recap = records.find((record) => record.title === 'Twitch Recap 2026');
    expect(recap).toMatchObject({
      costKind: 'free',
      isActive: true,
      startsAt: null,
      endsAt: '2026-12-15T23:59:59.000Z',
      imageUrl: `${CDN}/aaaa-1111/2`,
      sourceUrl: 'https://badgebase.co/badges/twitch-recap-2026',
      sources: ['badgebase.co'],
    });

    const gifter = records.find((record) => record.title === 'Gamer Gifter');
    expect(gifter).toMatchObject({
      costKind: 'paid',
      estimatedCost: '500 Bits',
      sourceUrl: 'https://badgebase.co/posts/gamer-gift-badge',
    });
  });
});

describe('parseDiscordBadgeMessages', () => {
  const messages: unknown[] = [
    {
      id: '1',
      channel_id: '99',
      timestamp: '2026-12-01T18:00:00.000+00:00',
      content: '',
      embeds: [
        {
          title: '🎉 New Global Badge: Twitch Recap 2026',
          description: 'Watch any Recap stream to get the **Twitch Recap 2026** badge. Ends <t:1797292799:F>.',
          url: 'https://www.twitch.tv/annual-recap',
          thumbnail: { url: `${CDN}/aaaa-1111/3` },
        },
      ],
    },
    {
      id: '2',
      channel_id: '99',
      timestamp: '2026-11-30T10:00:00.000+00:00',
      content: '**Kick Holiday Badge**\nGift 5 subs on kick.com to unlock the badge!',
      embeds: [],
    },
    {
      id: '3',
      channel_id: '99',
      timestamp: '2026-12-01T09:00:00.000+00:00',
      content: 'gm everyone, how is the stream going?',
      embeds: [],
    },
  ];

  it('parses embeds and plain content, skipping chatter', () => {
    const records = parseDiscordBadgeMessages(messages, NOW_ISO);
    expect(records).toHaveLength(2);

    const recap = records.find((record) => record.platform === 'twitch');
    expect(recap).toMatchObject({
      title: 'New Global Badge: Twitch Recap 2026',
      costKind: 'free',
      endsAt: '2026-12-14T23:59:59.000Z',
      isActive: true,
      imageUrl: `${CDN}/aaaa-1111/3`,
      sourceUrl: 'https://www.twitch.tv/annual-recap',
      sources: ['discord'],
    });

    const kick = records.find((record) => record.platform === 'kick');
    expect(kick).toMatchObject({
      title: 'Kick Holiday Badge',
      costKind: 'paid',
      estimatedCost: '5 Gift Subs',
      isActive: true,
    });
  });

  it('tolerates junk input', () => {
    expect(parseDiscordBadgeMessages([null, 42, 'x', { embeds: 'nope' }], NOW_ISO)).toEqual([]);
  });
});

describe('mergeBadgeRadarRecords', () => {
  const base = (overrides: Partial<ObtainableBadgeRecord>): ObtainableBadgeRecord => ({
    id: 'twitch:twitch-recap-2026',
    title: 'Twitch Recap 2026',
    platform: 'twitch',
    costKind: 'unknown',
    estimatedCost: null,
    howToGet: 'Twitch Recap 2026',
    startsAt: null,
    endsAt: null,
    isActive: true,
    imageUrl: null,
    sourceUrl: null,
    sources: [],
    firstSeenAt: NOW_ISO,
    ...overrides,
  });

  it('deduplicates across sources and keeps the richest fields', () => {
    const existing = [
      base({
        sources: ['badgebase.de'],
        imageUrl: `${CDN}/aaaa-1111/1`,
        sourceUrl: 'https://badgebase.de/badge/twitch-recap-2026',
        firstSeenAt: '2026-11-20T08:00:00.000Z',
      }),
    ];
    const incoming = [
      base({
        title: 'Twitch Recap 2026 Badge',
        sources: ['streamdatabase'],
        costKind: 'free',
        howToGet: 'Watch any stream with Recap enabled for free.',
        imageUrl: `${CDN}/aaaa-1111/3`,
        sourceUrl: 'https://www.twitch.tv/annual-recap',
        endsAt: '2026-12-15T23:59:59.000Z',
      }),
      base({ title: 'twitch recap 2026', sources: ['discord'] }),
      base({
        id: 'twitch:holiday-gifter-2026',
        title: 'Holiday Gifter 2026',
        sources: ['streamdatabase'],
        costKind: 'paid',
        estimatedCost: '2 Gift Subs',
      }),
    ];

    const merged = mergeBadgeRadarRecords(existing, incoming, NOW_ISO);
    expect(merged).toHaveLength(2);

    const recap = merged.find((record) => record.id === 'twitch:twitch-recap-2026');
    expect(recap).toMatchObject({
      title: 'Twitch Recap 2026',
      costKind: 'free',
      howToGet: 'Watch any stream with Recap enabled for free.',
      imageUrl: `${CDN}/aaaa-1111/3`,
      sourceUrl: 'https://www.twitch.tv/annual-recap',
      endsAt: '2026-12-15T23:59:59.000Z',
      firstSeenAt: '2026-11-20T08:00:00.000Z',
      isNew: false,
    });
    expect(recap?.sources.sort()).toEqual(['badgebase.de', 'discord', 'streamdatabase']);

    const gifter = merged.find((record) => record.title === 'Holiday Gifter 2026');
    expect(gifter).toMatchObject({ isNew: true, estimatedCost: '2 Gift Subs', firstSeenAt: NOW_ISO });
  });

  it('keeps items first seen within 24h flagged as new and expires ended items', () => {
    const existing = [
      base({ sources: ['discord'], firstSeenAt: '2026-12-02T01:00:00.000Z' }),
      base({
        id: 'twitch:old',
        title: 'Old Event',
        sources: ['discord'],
        firstSeenAt: '2026-10-01T00:00:00.000Z',
        endsAt: '2026-11-01T00:00:00.000Z',
        isActive: true,
      }),
    ];
    const merged = mergeBadgeRadarRecords(existing, [], NOW_ISO);
    expect(merged.find((record) => record.title === 'Twitch Recap 2026')?.isNew).toBe(true);
    const old = merged.find((record) => record.title === 'Old Event');
    expect(old).toMatchObject({ isNew: false, isActive: false });
  });
});
