/**
 * Live chat types and pure helpers, shared by the main process (which talks to
 * Kick and 7TV) and the renderer (which draws the lines).
 */

import {
  describeModeChanges,
  type ChatModes,
  type ModLogEntry,
} from './chatMod.js';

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
  /** What that message said. */
  replyText?: string;
  /** Set when this is not a message but something that happened in chat. */
  event?:
    | { kind: 'redeem'; title: string; color: string | null }
    /** Another streamer sent their viewers here. Kick calls it a host. */
    | { kind: 'raid'; viewers: number }
    | { kind: 'notice' };
  /** The thread this line belongs to, needed to answer it. */
  threadId?: string;
}

/** The message a mod pinned to the top of chat. */
export interface ChatPin {
  line: ChatLine;
  by: string | null;
  /** Epoch ms it comes down by itself, or null when it stays. */
  until: number | null;
}

/** The message a new line answers. */
export interface ChatReplyTarget {
  messageId: string;
  text: string;
  senderId: number;
  sender: string;
  threadId?: string;
}

/** A Kick emote this channel's chat can use. */
export interface KickEmote {
  id: number;
  name: string;
  subscribersOnly?: boolean;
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
  /** `at` is set when it just happened, which also puts it in the mod log. */
  | { type: 'removed'; ids: string[]; at?: number; by?: string }
  | { type: 'removedUser'; senderId: number }
  | { type: 'cleared'; at?: number }
  | { type: 'log'; entry: ModLogEntry }
  | { type: 'modes'; modes: ChatModes; at?: number }
  | { type: 'emotes'; emotes: Record<string, SevenTvEmote> }
  | { type: 'kickEmotes'; emotes: KickEmote[] }
  | { type: 'pinned'; pin: ChatPin | null }
  | { type: 'styles'; styles: Record<number, ChatterStyle> }
);

/** Lines kept on screen. */
export const MAX_CHAT_LINES = 300;
/** Mod log entries kept while the chat is open. */
export const MAX_MOD_LOG = 300;

export interface ChatState {
  slug: string | null;
  status: ChatConnection;
  lines: ChatLine[];
  /** Ids of lines a moderator removed: kept, but greyed out. */
  removed: ReadonlySet<string>;
  emotes: Record<string, SevenTvEmote>;
  kickEmotes: KickEmote[];
  pin: ChatPin | null;
  styles: Record<number, ChatterStyle>;
  /** Null until Kick has told us. */
  modes: ChatModes | null;
  /** What moderators did since the chat was opened, oldest first. */
  log: ModLogEntry[];
}

export function createChatState(slug: string | null = null): ChatState {
  return {
    slug,
    status: 'connecting',
    lines: [],
    removed: new Set(),
    emotes: {},
    kickEmotes: [],
    pin: null,
    styles: {},
    modes: null,
    log: [],
  };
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

function addToLog(log: ModLogEntry[], entries: readonly ModLogEntry[]): ModLogEntry[] {
  const known = new Set(log.map((entry) => entry.id));
  const fresh = entries.filter((entry) => !known.has(entry.id));
  return fresh.length === 0 ? log : [...log, ...fresh].slice(-MAX_MOD_LOG);
}

/** Bans and timeouts are also told in the chat itself. */
function noticeLine(entry: ModLogEntry): ChatLine | null {
  if (!entry.target) return null;
  const by = entry.by ?? 'A mod';
  const said: Partial<Record<ModLogEntry['action'], string>> = {
    ban: `${by} banned ${entry.target}`,
    timeout: `${by} timed out ${entry.target}${entry.detail ? ` for ${entry.detail}` : ''}`,
    unban: `${by} unbanned ${entry.target}`,
  };
  const text = said[entry.action];
  return text
    ? {
        id: `notice:${entry.id}`,
        at: entry.at,
        senderId: null,
        sender: '',
        color: null,
        text,
        badges: [],
        event: { kind: 'notice' },
      }
    : null;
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
      return {
        ...state,
        removed: new Set([...state.removed, ...update.ids]),
        log:
          update.at === undefined
            ? state.log
            : addToLog(
                state.log,
                update.ids.map((id) => {
                  const line = state.lines.find((l) => l.id === id);
                  return {
                    id: `delete:${id}`,
                    at: update.at as number,
                    action: 'delete' as const,
                    by: update.by ?? null,
                    ...(line ? { target: line.sender, detail: line.text } : {}),
                  };
                }),
              ),
      };
    case 'removedUser':
      return {
        ...state,
        removed: new Set([
          ...state.removed,
          ...state.lines.filter((l) => l.senderId === update.senderId).map((l) => l.id),
        ]),
      };
    case 'cleared':
      return {
        ...state,
        removed: new Set(state.lines.map((l) => l.id)),
        log:
          update.at === undefined
            ? state.log
            : addToLog(state.log, [
                { id: `clear:${update.at}`, at: update.at, action: 'clear', by: null },
              ]),
      };
    case 'log': {
      const notice = noticeLine(update.entry);
      return {
        ...state,
        lines: notice ? mergeChatLines(state.lines, [notice]) : state.lines,
        log: addToLog(state.log, [update.entry]),
      };
    }
    case 'modes': {
      const { at, modes } = update;
      // The first answer is what was already set, not a change.
      const changes = state.modes && at !== undefined ? describeModeChanges(state.modes, modes) : [];
      return {
        ...state,
        modes,
        log: addToLog(
          state.log,
          changes.map((detail) => ({
            id: `mode:${at}:${detail}`,
            at: at ?? 0,
            action: 'mode' as const,
            by: null,
            detail,
          })),
        ),
      };
    }
    case 'emotes':
      return { ...state, emotes: update.emotes };
    case 'pinned':
      return { ...state, pin: update.pin };
    case 'kickEmotes':
      return { ...state, kickEmotes: update.emotes };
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
  | { kind: 'link'; text: string }
  | { kind: 'emote'; name: string; url: string; overlays: Array<{ name: string; url: string }> };

const KICK_EMOTE = /\[emote:(\d+):([^\]]*)\]/g;

export function kickEmoteUrl(id: string): string {
  return `https://files.kick.com/emotes/${id}/fullsize`;
}

export function sevenTvEmoteUrl(id: string): string {
  return `https://cdn.7tv.app/emote/${id}/2x.webp`;
}

/** A message as people read it, with Kick's emote codes written as their names. */
export function plainChatText(text: string): string {
  return text.replace(KICK_EMOTE, '$2');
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
      } else if (/^https?:\/\/[^\s/]+\.[^\s]+$/i.test(word)) {
        parts.push({ kind: 'link', text: word });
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
