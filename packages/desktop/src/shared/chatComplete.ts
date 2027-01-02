/** Tab completion for the chat box: names after an @, emotes and names otherwise. */
import {
  kickEmoteUrl,
  sevenTvEmoteUrl,
  type ChatLine,
  type KickEmote,
  type SevenTvEmote,
} from './chat.js';

export interface Completion {
  key: string;
  /** What goes into the box. */
  insert: string;
  label: string;
  /** Picture, for emotes. */
  url?: string;
  /** Small print: where the emote is from. */
  note?: string;
  /** How Kick wants this emote written in the message it is sent. */
  token?: string;
}

export interface CompletionSources {
  /** Most recent chatters first. */
  names: readonly string[];
  emotes: Record<string, SevenTvEmote>;
  kickEmotes: readonly KickEmote[];
}

export interface WordAtCaret {
  start: number;
  end: number;
  text: string;
}

const MAX_COMPLETIONS = 50;

/** The word the caret is in or right behind, or null on a blank. */
export function wordAtCaret(text: string, caret: number): WordAtCaret | null {
  const start = text.slice(0, caret).search(/\S+$/);
  if (start < 0) return null;
  const rest = /^\S*/.exec(text.slice(caret))?.[0].length ?? 0;
  return { start, end: caret + rest, text: text.slice(start, caret) };
}

/** Names starting with what was typed come before names merely containing it. */
function rank<T>(items: readonly T[], name: (item: T) => string, query: string): T[] {
  const wanted = query.toLowerCase();
  const starts: T[] = [];
  const contains: T[] = [];
  for (const item of items) {
    const at = name(item).toLowerCase().indexOf(wanted);
    if (at === 0) starts.push(item);
    else if (at > 0) contains.push(item);
  }
  return [...starts, ...contains];
}

export function completeWord(word: string, sources: CompletionSources): Completion[] {
  const people = (query: string, at: string): Completion[] =>
    rank(sources.names, (name) => name, query).map((name) => ({
      key: `name:${name}`,
      insert: `${at}${name}`,
      label: name,
    }));
  if (word.startsWith('@')) return people(word.slice(1), '@').slice(0, MAX_COMPLETIONS);

  const query = word.replace(/^:/, '');
  if (!query) return [];
  const emotes: Completion[] = [
    ...sources.kickEmotes.map((emote) => ({
      key: `kick:${emote.id}`,
      insert: emote.name,
      label: emote.name,
      url: kickEmoteUrl(String(emote.id)),
      note: emote.subscribersOnly ? 'Kick, subscribers' : 'Kick',
      token: `[emote:${emote.id}:${emote.name}]`,
    })),
    ...Object.entries(sources.emotes).map(([name, emote]) => ({
      key: `7tv:${emote.id}:${name}`,
      insert: name,
      label: name,
      url: sevenTvEmoteUrl(emote.id),
      note: '7TV',
    })),
  ];
  const found = rank(emotes, (emote) => emote.label, query);
  // Shortest first among the ones that start with it: the closest match.
  const lower = query.toLowerCase();
  const closest = found
    .filter((emote) => emote.label.toLowerCase().startsWith(lower))
    .sort((a, b) => a.label.length - b.label.length || a.label.localeCompare(b.label));
  const others = found.slice(closest.length);
  const names = word.startsWith(':') ? [] : people(query, '');
  return [...closest, ...names.filter((n) => n.label.toLowerCase().startsWith(lower)), ...others].slice(
    0,
    MAX_COMPLETIONS,
  );
}

/** Put a completion in place of a word, with a space after it. */
export function insertCompletion(
  text: string,
  word: { start: number; end: number },
  insert: string,
): { text: string; caret: number; end: number } {
  const after = text.slice(word.end);
  const space = after.startsWith(' ') ? '' : ' ';
  return {
    text: `${text.slice(0, word.start)}${insert}${space}${after}`,
    caret: word.start + insert.length + 1,
    end: word.start + insert.length,
  };
}

/** Write the Kick emotes picked from the list the way Kick expects them. */
export function encodePickedEmotes(text: string, picked: ReadonlyMap<string, string>): string {
  return text.replace(/\S+/g, (word) => picked.get(word) ?? word);
}

/** Whether a message pings this account: an @, the bare name, or a reply to them. */
export function pingsUser(
  line: Pick<ChatLine, 'text' | 'sender' | 'replyTo' | 'event'>,
  username: string | null,
): boolean {
  const me = username?.trim().replace(/^@/, '').toLowerCase();
  if (!me || line.event?.kind === 'notice' || line.sender.toLowerCase() === me) return false;
  if (line.replyTo?.toLowerCase() === me) return true;
  const plain = line.text.replace(/\[emote:\d+:[^\]]*\]/g, ' ').toLowerCase();
  return plain.split(/[^\w-]+/).includes(me);
}
