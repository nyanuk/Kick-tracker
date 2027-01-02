import { safeKickImageUrl } from './channelPictures.js';

/** A card the streamer put under their stream. */
export interface ChannelCard {
  id: string;
  title: string;
  text: string;
  imageUrl: string | null;
  link: string | null;
}

export interface ChannelSocial {
  label: string;
  url: string;
}

/** What kick.com shows under the player. */
export interface ChannelInfo {
  bio: string;
  followers: number | null;
  verified: boolean;
  socials: ChannelSocial[];
  cards: ChannelCard[];
  /** Epoch ms the stream started, or null while offline. */
  startedAt: number | null;
  language: string | null;
  tags: string[];
}

type Json = Record<string, unknown>;

const SOCIALS: ReadonlyArray<{ key: string; label: string; base: string }> = [
  { key: 'instagram', label: 'Instagram', base: 'https://www.instagram.com/' },
  { key: 'twitter', label: 'X', base: 'https://x.com/' },
  { key: 'youtube', label: 'YouTube', base: 'https://www.youtube.com/' },
  { key: 'discord', label: 'Discord', base: 'https://discord.gg/' },
  { key: 'tiktok', label: 'TikTok', base: 'https://www.tiktok.com/@' },
  { key: 'facebook', label: 'Facebook', base: 'https://www.facebook.com/' },
];

const MAX_CARDS = 60;

function asRecord(value: unknown): Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : {};
}

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/** Streamers write these themselves, so only ordinary web addresses are kept. */
export function safeWebUrl(value: unknown): string | null {
  try {
    const url = new URL(text(value));
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
}

function socialUrl(base: string, value: string): string | null {
  if (/^https?:\/\//i.test(value)) return safeWebUrl(value);
  const handle = value.replace(/^[@/]+|\/+$/g, '');
  if (!handle || /\s/.test(handle)) return null;
  // A bare YouTube name only opens as a handle.
  const at = base.includes('youtube.com') && !handle.includes('/') ? '@' : '';
  return safeWebUrl(`${base}${at}${handle}`);
}

export function parseChannelCards(payload: unknown): ChannelCard[] {
  if (!Array.isArray(payload)) return [];
  const order = (raw: Json): number => (typeof raw.order === 'number' ? raw.order : 0);
  return payload
    .map(asRecord)
    .sort((a, b) => order(a) - order(b))
    .map((raw, i) => ({
      id: String(raw.id ?? i),
      title: text(raw.title),
      text: text(raw.description),
      imageUrl: safeKickImageUrl(asRecord(raw.image).url),
      link: safeWebUrl(raw.link),
    }))
    .filter((card) => card.title || card.text || card.imageUrl || card.link)
    .slice(0, MAX_CARDS);
}

/** Read Kick's channel answer, or null when it is not one. */
export function parseChannelInfo(payload: unknown, cards: ChannelCard[] = []): ChannelInfo | null {
  const channel = asRecord(payload);
  if (typeof channel.id !== 'number') return null;
  const user = asRecord(channel.user);
  const stream = asRecord(channel.livestream);
  const followers = Number(channel.followers_count ?? channel.followersCount ?? NaN);
  // Kick writes "2027-01-02 08:13:41", in UTC and without saying so.
  const started = Date.parse(`${text(stream.start_time).replace(' ', 'T')}Z`);
  return {
    bio: text(user.bio),
    followers: Number.isFinite(followers) ? followers : null,
    verified: channel.verified === true || (typeof channel.verified === 'object' && channel.verified !== null),
    socials: SOCIALS.flatMap(({ key, label, base }) => {
      const url = socialUrl(base, text(user[key]));
      return url ? [{ label, url }] : [];
    }),
    cards,
    startedAt: stream.is_live !== false && Number.isFinite(started) ? started : null,
    language: text(stream.language) || null,
    tags: Array.isArray(stream.tags)
      ? stream.tags.filter((tag): tag is string => typeof tag === 'string' && tag !== '')
      : [],
  };
}

/** "2h 14m", for how long a stream has been running. */
export function formatUptime(startedAt: number, nowMs: number): string {
  const minutes = Math.max(0, Math.floor((nowMs - startedAt) / 60_000));
  const hours = Math.floor(minutes / 60);
  return hours > 0 ? `${hours}h ${minutes % 60}m` : `${minutes}m`;
}
