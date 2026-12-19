import { describe, expect, it } from 'vitest';
import {
  activeBadgeWatch,
  addBadgeWatchSeconds,
  badgeWatchSecondsToday,
  isBadgeWatchCategory,
} from '../src/drops/badgeWatch.js';

describe('badge watch', () => {
  it('runs during the Pokémon quests and asks for 30 minutes a day', () => {
    const watch = activeBadgeWatch(Date.parse('2026-12-20T10:00:00Z'));
    expect(watch?.targetSeconds).toBe(1800);
    expect(watch?.quests.map((q) => q.id)).toEqual(['pokemon-first-partners-2026', 'pokemon-winter-drops-fest-2026']);
    expect(activeBadgeWatch(Date.parse('2027-03-03T00:00:00Z'))).toBeNull();
  });

  it('matches categories by name or Twitch slug', () => {
    const watch = activeBadgeWatch(Date.parse('2026-12-20T10:00:00Z'))!;
    expect(isBadgeWatchCategory(watch, { categorySlug: 'just-chatting' })).toBe(true);
    expect(isBadgeWatchCategory(watch, { category: 'Pokémon Legends: Z-A' })).toBe(true);
    expect(isBadgeWatchCategory(watch, { categorySlug: 'pokemon-legends-z-a' })).toBe(true);
    expect(isBadgeWatchCategory(watch, { categorySlug: 'animals-aquariums-and-zoos' })).toBe(true);
    expect(isBadgeWatchCategory(watch, { category: 'Talk Shows & Podcasts' })).toBe(true);
    expect(isBadgeWatchCategory(watch, { category: 'Rust', categorySlug: 'rust' })).toBe(false);
    expect(isBadgeWatchCategory(watch, undefined)).toBe(false);
  });

  it('starts each UTC day from zero', () => {
    const day1 = Date.parse('2026-12-20T23:50:00Z');
    const p = addBadgeWatchSeconds(null, 600, day1);
    expect(badgeWatchSecondsToday(p, day1)).toBe(600);
    expect(badgeWatchSecondsToday(p, day1 + 20 * 60_000)).toBe(0);
    expect(addBadgeWatchSeconds(p, 30, day1 + 20 * 60_000)).toEqual({ dayKey: '2026-12-21', seconds: 30 });
  });
});
