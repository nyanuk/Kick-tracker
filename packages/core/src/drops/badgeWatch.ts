/**
 * Daily badge watch: Twitch global badge quests such as the Pokémon chat
 * badges ("Unlock Piplup, then watch 20 minutes each day for 3 days") count
 * watching ANY channel in a set of categories. One watch per day therefore
 * moves every free badge and evolution forward at once. Paid steps (buying a
 * sub) are never part of this; only watching.
 */

export interface BadgeWatchQuest {
  id: string;
  name: string;
  startsAt: string;
  endsAt: string;
  /** Minutes Twitch wants per day. */
  dailyMinutes: number;
  /** Category names as Twitch shows them. */
  categories: readonly string[];
}

/** Progress of today's badge watch (UTC day). */
export interface BadgeWatchProgress {
  dayKey: string;
  seconds: number;
}

const POKEMON_CATEGORIES = [
  'Just Chatting',
  'DJs',
  'Art',
  'Special Events',
  'Sports',
  'Music',
  'Talk Shows & Podcasts',
  'Animals, Aquariums, and Zoos',
  'Co-working & Studying',
  'Makers & Crafting',
  'Trading Cards & Collectibles',
  'Pokémon FireRed/LeafGreen',
  'Pokémon Pokopia',
  'Pokémon UNITE',
  'Pokémon Champions',
  'Pokémon GO',
  'Pokémon Legends: Z-A',
  'Pokémon Scarlet/Violet',
  'Pokémon Trading Card Game',
  'Pokémon Trading Card Game Pocket',
  'Pokémon Trading Card Game Live',
  'Pokémon: Diamond/Pearl',
] as const;

export const BADGE_WATCH_QUESTS: readonly BadgeWatchQuest[] = [
  {
    id: 'pokemon-first-partners-2026',
    name: 'Pokémon First Partners evolutions',
    startsAt: '2026-10-16T17:00:00.000Z',
    endsAt: '2027-01-30T22:59:00.000Z',
    dailyMinutes: 20,
    categories: POKEMON_CATEGORIES,
  },
  {
    id: 'pokemon-winter-drops-fest-2026',
    name: 'Pokémon Winter Drops Fest badges',
    startsAt: '2026-12-10T18:00:00.000Z',
    endsAt: '2027-03-02T08:00:00.000Z',
    dailyMinutes: 20,
    categories: POKEMON_CATEGORIES,
  },
];

/** Watch a bit longer than asked, so a stalled minute never misses the day. */
const SAFETY_MINUTES = 10;

/** The category the keeper opens to find a stream when none is known. */
export const BADGE_WATCH_DISCOVERY_CATEGORY = 'just-chatting';

/** "Pokémon Legends: Z-A" and "pokemon-legends-z-a" both become "pokemonlegendsza". */
export function badgeWatchCategoryKey(nameOrSlug: string): string {
  return nameOrSlug
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, '')
    .replace(/\band\b/g, '')
    .replace(/[^a-z0-9]/g, '');
}

export function badgeWatchDayKey(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

export interface ActiveBadgeWatch {
  quests: BadgeWatchQuest[];
  targetSeconds: number;
  categoryKeys: Set<string>;
}

/** The quests running now, or null when there is nothing to watch for. */
export function activeBadgeWatch(
  nowMs: number,
  quests: readonly BadgeWatchQuest[] = BADGE_WATCH_QUESTS,
): ActiveBadgeWatch | null {
  const running = quests.filter((q) => Date.parse(q.startsAt) <= nowMs && nowMs < Date.parse(q.endsAt));
  if (running.length === 0) return null;
  const minutes = Math.max(...running.map((q) => q.dailyMinutes)) + SAFETY_MINUTES;
  const categoryKeys = new Set(running.flatMap((q) => q.categories.map(badgeWatchCategoryKey)));
  return { quests: running, targetSeconds: minutes * 60, categoryKeys };
}

/** Whether a stream in this category counts (matches by name or slug). */
export function isBadgeWatchCategory(
  watch: ActiveBadgeWatch,
  category: { category?: string | null; categorySlug?: string | null } | undefined,
): boolean {
  if (!category) return false;
  return [category.category, category.categorySlug].some(
    (value) => typeof value === 'string' && value.trim() !== '' && watch.categoryKeys.has(badgeWatchCategoryKey(value)),
  );
}

/** Seconds watched today; yesterday's progress counts as zero. */
export function badgeWatchSecondsToday(progress: BadgeWatchProgress | null | undefined, nowMs: number): number {
  return progress && progress.dayKey === badgeWatchDayKey(nowMs) ? progress.seconds : 0;
}

/** Add watched seconds, starting over on a new day. */
export function addBadgeWatchSeconds(
  progress: BadgeWatchProgress | null | undefined,
  seconds: number,
  nowMs: number,
): BadgeWatchProgress {
  return { dayKey: badgeWatchDayKey(nowMs), seconds: badgeWatchSecondsToday(progress, nowMs) + seconds };
}

export function normalizeBadgeWatchProgress(raw: unknown): BadgeWatchProgress | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const { dayKey, seconds } = raw as Record<string, unknown>;
  if (typeof dayKey !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dayKey)) return null;
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return null;
  return { dayKey, seconds };
}
