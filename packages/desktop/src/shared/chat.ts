/**
 * Live chat types and pure helpers, shared by the main process (which talks to
 * Kick and 7TV) and the renderer (which draws the lines).
 */

export interface ChatBadge {
  /** Kick's badge type ("moderator", "subscriber"…) or the badge's own name. */
  id: string;
  label: string;
  /** Artwork; role badges without any are drawn by the renderer. */
  url?: string;
}

export interface ChatLine {
  id: string;
  /** Epoch ms the message was posted. */
  at: number;
  senderId: number | null;
  sender: string;
  /** Name colour the chatter picked on Kick, `#rrggbb`. */
  color: string | null;
  text: string;
  badges: ChatBadge[];
  /** Who this line answers, when it is a reply. */
  replyTo?: string;
}

export interface SevenTvEmote {
  id: string;
  /** Drawn on top of the emote before it. */
  zeroWidth?: boolean;
}

/** A 7TV name paint, ready to use as CSS. */
export interface NamePaint {
  name: string;
  background: string;
  filter?: string;
}

/** What a chatter has equipped on 7TV. */
export interface ChatterStyle {
  paint?: NamePaint;
  badge?: ChatBadge;
}

export type ChatConnection = 'connecting' | 'live' | 'polling';

/** One push from the main process. `slug` lets the renderer drop stale ones. */
export type ChatUpdate = { slug: string } & (
  | { type: 'reset' }
  | { type: 'status'; status: ChatConnection }
  | { type: 'lines'; lines: ChatLine[] }
  | { type: 'removed'; ids: string[] }
  | { type: 'removedUser'; senderId: number }
  | { type: 'cleared' }
  | { type: 'emotes'; emotes: Record<string, SevenTvEmote> }
  | { type: 'styles'; styles: Record<number, ChatterStyle> }
);

/** Lines kept on screen. */
export const MAX_CHAT_LINES = 300;

export interface ChatState {
  slug: string | null;
  status: ChatConnection;
  lines: ChatLine[];
  /** Ids of lines a moderator removed: kept, but greyed out. */
  removed: ReadonlySet<string>;
  emotes: Record<string, SevenTvEmote>;
  styles: Record<number, ChatterStyle>;
}

export function createChatState(slug: string | null = null): ChatState {
  return { slug, status: 'connecting', lines: [], removed: new Set(), emotes: {}, styles: {} };
}

/** Merge new lines in, without duplicates, oldest first and capped. */
export function mergeChatLines(
  current: readonly ChatLine[],
  incoming: readonly ChatLine[],
): ChatLine[] {
  const known = new Set(current.map((line) => line.id));
  const fresh = incoming.filter((line) => {
    if (known.has(line.id)) return false;
    known.add(line.id);
    return true;
  });
  if (fresh.length === 0) return current as ChatLine[];
  return [...current, ...fresh].sort((a, b) => a.at - b.at).slice(-MAX_CHAT_LINES);
}

export function applyChatUpdate(state: ChatState, update: ChatUpdate): ChatState {
  if (update.slug !== state.slug) return state;
  switch (update.type) {
    case 'reset':
      return createChatState(state.slug);
    case 'status':
      return { ...state, status: update.status };
    case 'lines': {
      const lines = mergeChatLines(state.lines, update.lines);
      if (lines === state.lines) return state;
      const shown = new Set(lines.map((line) => line.id));
      const removed = new Set([...state.removed].filter((id) => shown.has(id)));
      return { ...state, lines, removed };
    }
    case 'removed':
      return { ...state, removed: new Set([...state.removed, ...update.ids]) };
    case 'removedUser':
      return {
        ...state,
        removed: new Set([
          ...state.removed,
          ...state.lines.filter((l) => l.senderId === update.senderId).map((l) => l.id),
        ]),
      };
    case 'cleared':
      return { ...state, removed: new Set(state.lines.map((l) => l.id)) };
    case 'emotes':
      return { ...state, emotes: update.emotes };
    case 'styles':
      return { ...state, styles: { ...state.styles, ...update.styles } };
  }
}

// ---- Name colours -------------------------------------------------------

function channelLuminance(value: number): number {
  const c = value / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** Lighten a name colour until it can be read on the dark chat background. */
export function readableNameColor(color: string | null, fallback = '#53FC18'): string {
  const match = /^#([0-9a-f]{6})$/i.exec(color ?? '');
  if (!match) return fallback;
  let rgb = [0, 2, 4].map((i) => Number.parseInt(match[1].slice(i, i + 2), 16));
  const luminance = (): number =>
    0.2126 * channelLuminance(rgb[0]) +
    0.7152 * channelLuminance(rgb[1]) +
    0.0722 * channelLuminance(rgb[2]);
  // 0.18 is roughly 4.5:1 against #0B0E0F.
  for (let i = 0; i < 12 && luminance() < 0.18; i += 1) {
    rgb = rgb.map((v) => Math.round(v + (255 - v) * 0.12));
  }
  return `#${rgb.map((v) => v.toString(16).padStart(2, '0')).join('')}`.toUpperCase();
}

// ---- Message text -------------------------------------------------------

export type ChatPart =
  | { kind: 'text'; text: string }
  | { kind: 'mention'; text: string }
  | { kind: 'emote'; name: string; url: string; overlays: Array<{ name: string; url: string }> };

const KICK_EMOTE = /\[emote:(\d+):([^\]]*)\]/g;

export function kickEmoteUrl(id: string): string {
  return `https://files.kick.com/emotes/${id}/fullsize`;
}

export function sevenTvEmoteUrl(id: string): string {
  return `https://cdn.7tv.app/emote/${id}/2x.webp`;
}

/** Split a message into text, mentions, Kick emotes and 7TV emotes. */
export function parseChatMessage(
  text: string,
  emotes: Record<string, SevenTvEmote>,
): ChatPart[] {
  const parts: ChatPart[] = [];
  const pushText = (value: string): void => {
    const last = parts[parts.length - 1];
    if (last?.kind === 'text') last.text += value;
    else parts.push({ kind: 'text', text: value });
  };
  const pushWords = (chunk: string): void => {
    for (const word of chunk.split(/(\s+)/)) {
      if (!word) continue;
      const emote = Object.hasOwn(emotes, word) ? emotes[word] : undefined;
      if (emote) {
        const drawn = { name: word, url: sevenTvEmoteUrl(emote.id) };
        // A zero-width emote sits on the emote before it, across the space.
        let target = parts[parts.length - 1];
        const gap = target?.kind === 'text' && target.text.trim() === '';
        if (gap) target = parts[parts.length - 2];
        if (emote.zeroWidth && target?.kind === 'emote') {
          if (gap) parts.pop();
          target.overlays.push(drawn);
        } else {
          parts.push({ kind: 'emote', ...drawn, overlays: [] });
        }
      } else if (/^@\w/.test(word)) {
        parts.push({ kind: 'mention', text: word });
      } else {
        pushText(word);
      }
    }
  };

  let last = 0;
  for (const match of text.matchAll(KICK_EMOTE)) {
    if (match.index > last) pushWords(text.slice(last, match.index));
    parts.push({
      kind: 'emote',
      name: match[2] || 'emote',
      url: kickEmoteUrl(match[1]),
      overlays: [],
    });
    last = match.index + match[0].length;
  }
  if (last < text.length) pushWords(text.slice(last));
  return parts;
}
