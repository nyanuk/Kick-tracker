import type { ChatterStyle, NamePaint, SevenTvEmote } from '../shared/chat.js';

const API = 'https://7tv.io/v3';
const TIMEOUT_MS = 10_000;
const COSMETICS_TTL_MS = 6 * 60 * 60_000;
const STYLE_TTL_MS = 30 * 60_000;
/** Chatters are looked up one by one, so keep a busy chat from flooding 7TV. */
const MAX_PARALLEL_LOOKUPS = 4;
const MAX_QUEUED_LOOKUPS = 150;
const MAX_CACHED_STYLES = 5_000;

type Json = Record<string, unknown>;

function asRecord(value: unknown): Json | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Json)
    : null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** 7TV ids are ULIDs (or older hex ids); anything else never reaches a URL. */
function asId(value: unknown): string | null {
  return typeof value === 'string' && /^[0-9a-z]{10,40}$/i.test(value) ? value : null;
}

/** 7TV packs RGBA into a signed 32-bit integer. */
export function sevenTvColor(value: number): string {
  const n = value >>> 0;
  const alpha = Math.round(((n & 0xff) / 255) * 1000) / 1000;
  return `rgba(${(n >>> 24) & 0xff}, ${(n >>> 16) & 0xff}, ${(n >>> 8) & 0xff}, ${alpha})`;
}

/** Turn a 7TV paint into CSS, or null when it describes nothing we can draw. */
export function paintToCss(raw: unknown): NamePaint | null {
  const paint = asRecord(raw);
  if (!paint) return null;
  const repeat = paint.repeat === true ? 'repeating-' : '';
  const stops = asArray(paint.stops)
    .map(asRecord)
    .filter((s): s is Json => typeof s?.at === 'number' && typeof s.color === 'number')
    .map((s) => `${sevenTvColor(s.color as number)} ${Math.round((s.at as number) * 1000) / 10}%`);

  let background: string | null = null;
  if (paint.function === 'URL') {
    const url = typeof paint.image_url === 'string' ? paint.image_url : '';
    if (/^https:\/\/cdn\.7tv\.app\/[\w./-]+$/.test(url)) background = `url("${url}")`;
  } else if (stops.length > 0) {
    // CSS needs two stops; a single one is a flat colour.
    const list = (stops.length === 1 ? [stops[0], stops[0]] : stops).join(', ');
    if (paint.function === 'LINEAR_GRADIENT') {
      const angle = typeof paint.angle === 'number' ? paint.angle : 0;
      background = `${repeat}linear-gradient(${angle}deg, ${list})`;
    } else if (paint.function === 'RADIAL_GRADIENT') {
      const shape = paint.shape === 'ellipse' ? 'ellipse' : 'circle';
      background = `${repeat}radial-gradient(${shape}, ${list})`;
    }
  }
  if (!background) return null;

  const filter = asArray(paint.shadows)
    .map(asRecord)
    .filter((s): s is Json =>
      [s?.x_offset, s?.y_offset, s?.radius, s?.color].every((v) => typeof v === 'number'),
    )
    .map(
      (s) =>
        `drop-shadow(${s.x_offset}px ${s.y_offset}px ${s.radius}px ${sevenTvColor(s.color as number)})`,
    )
    .join(' ');
  return {
    name: typeof paint.name === 'string' ? paint.name : '7TV paint',
    background,
    ...(filter ? { filter } : {}),
  };
}

function parseEmoteSet(raw: unknown): Record<string, SevenTvEmote> {
  const emotes: Record<string, SevenTvEmote> = {};
  for (const entry of asArray(asRecord(raw)?.emotes)) {
    const emote = asRecord(entry);
    const id = asId(emote?.id);
    if (!emote || !id || typeof emote.name !== 'string') continue;
    const active = typeof emote.flags === 'number' ? emote.flags : 0;
    const own = asRecord(emote.data)?.flags;
    const zeroWidth = (active & 1) !== 0 || (typeof own === 'number' && (own & 256) !== 0);
    emotes[emote.name] = zeroWidth ? { id, zeroWidth: true } : { id };
  }
  return emotes;
}

export interface SevenTvClient {
  /** Global emotes plus the channel's own set; the channel wins a name clash. */
  loadEmotes(channelUserId: number | null): Promise<Record<string, SevenTvEmote>>;
  /** Look up chatters in the background; `onStyles` fires for those with 7TV cosmetics. */
  requestStyles(userIds: readonly number[], onStyles: (styles: Record<number, ChatterStyle>) => void): void;
}

export function createSevenTvClient(fetchFn: typeof fetch, now: () => number = Date.now): SevenTvClient {
  interface Cosmetics {
    paints: Map<string, NamePaint>;
    badges: Map<string, { label: string; url: string }>;
  }
  let cosmetics: { at: number; value: Promise<Cosmetics | null> } | null = null;
  const styles = new Map<number, { at: number; style: ChatterStyle | null }>();
  const waiting = new Map<number, (styles: Record<number, ChatterStyle>) => void>();
  let running = 0;

  /** `undefined` means the request failed; null means 7TV does not know it. */
  const getJson = async (url: string, init?: RequestInit): Promise<unknown> => {
    try {
      const res = await fetchFn(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (res.status === 404) return null;
      return res.ok ? await res.json() : undefined;
    } catch {
      return undefined;
    }
  };

  const fetchCosmetics = async (): Promise<Cosmetics | null> => {
    const body = asRecord(
      await getJson(`${API}/gql`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query:
            '{cosmetics{paints{id name function angle shape image_url repeat stops{at color} ' +
            'shadows{x_offset y_offset radius color}} badges{id name tooltip}}}',
        }),
      }),
    );
    const data = asRecord(asRecord(body?.data)?.cosmetics);
    if (!data) return null;
    const paints = new Map<string, NamePaint>();
    for (const raw of asArray(data.paints)) {
      const id = asId(asRecord(raw)?.id);
      const css = paintToCss(raw);
      if (id && css) paints.set(id, css);
    }
    const badges = new Map<string, { label: string; url: string }>();
    for (const raw of asArray(data.badges)) {
      const badge = asRecord(raw);
      const id = asId(badge?.id);
      if (!badge || !id) continue;
      const label = [badge.tooltip, badge.name].find((v) => typeof v === 'string' && v !== '');
      badges.set(id, {
        label: typeof label === 'string' ? label : '7TV badge',
        url: `https://cdn.7tv.app/badge/${id}/2x.webp`,
      });
    }
    return { paints, badges };
  };

  const loadCosmetics = (): Promise<Cosmetics | null> => {
    if (!cosmetics || now() - cosmetics.at > COSMETICS_TTL_MS) {
      const entry = { at: now(), value: fetchCosmetics() };
      cosmetics = entry;
      void entry.value.then((value) => {
        // Try again for the next chatter rather than caching the failure.
        if (!value && cosmetics === entry) cosmetics = null;
      });
    }
    return cosmetics.value;
  };

  const lookup = async (userId: number): Promise<ChatterStyle | null | undefined> => {
    const profile = await getJson(`${API}/users/kick/${userId}`);
    if (profile === undefined) return undefined;
    const equipped = asRecord(asRecord(asRecord(profile)?.user)?.style);
    const paintId = asId(equipped?.paint_id);
    const badgeId = asId(equipped?.badge_id);
    if (!paintId && !badgeId) return null;
    const known = await loadCosmetics();
    if (!known) return undefined;
    const paint = paintId ? known.paints.get(paintId) : undefined;
    const badge = badgeId ? known.badges.get(badgeId) : undefined;
    if (!paint && !badge) return null;
    return {
      ...(paint ? { paint } : {}),
      ...(badge ? { badge: { id: '7tv', ...badge } } : {}),
    };
  };

  const pump = (): void => {
    while (running < MAX_PARALLEL_LOOKUPS) {
      const next = waiting.entries().next();
      if (next.done) return;
      const [userId, notify] = next.value;
      waiting.delete(userId);
      running += 1;
      void lookup(userId)
        .then((style) => {
          if (style === undefined) return;
          if (styles.size >= MAX_CACHED_STYLES) styles.clear();
          styles.set(userId, { at: now(), style });
          if (style) notify({ [userId]: style });
        })
        .finally(() => {
          running -= 1;
          pump();
        });
    }
  };

  return {
    async loadEmotes(channelUserId) {
      const [globalSet, channel] = await Promise.all([
        getJson(`${API}/emote-sets/global`),
        channelUserId === null ? null : getJson(`${API}/users/kick/${channelUserId}`),
      ]);
      return { ...parseEmoteSet(globalSet), ...parseEmoteSet(asRecord(channel)?.emote_set) };
    },

    requestStyles(userIds, onStyles) {
      const ready: Record<number, ChatterStyle> = {};
      for (const userId of new Set(userIds)) {
        const cached = styles.get(userId);
        if (cached && now() - cached.at < STYLE_TTL_MS) {
          if (cached.style) ready[userId] = cached.style;
        } else if (waiting.has(userId) || waiting.size < MAX_QUEUED_LOOKUPS) {
          waiting.set(userId, onStyles);
        }
      }
      if (Object.keys(ready).length > 0) onStyles(ready);
      pump();
    },
  };
}
