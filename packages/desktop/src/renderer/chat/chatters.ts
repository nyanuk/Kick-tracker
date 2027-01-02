import { useEffect, useMemo, useRef, useState } from 'react';
import type { ChatLine } from '../../shared/chat.js';

export interface Chatter {
  name: string;
  /** Epoch ms of the last message we saw from them. */
  at: number;
  color: string | null;
}

const PREFIX = 'kd.chatters.';
const SAVE_EVERY_MS = 5_000;
/** Names kept per channel, and channels kept; the oldest go first. */
export const MAX_CHATTERS = 3_000;
const MAX_CHANNELS = 20;

type Saved = { at: number; names: Array<[string, number, string | null]> };

function parseSaved(raw: string | null): Saved | null {
  try {
    const saved = JSON.parse(raw ?? 'null') as Saved | null;
    return saved && typeof saved.at === 'number' && Array.isArray(saved.names) ? saved : null;
  } catch {
    return null;
  }
}

/** Add whoever wrote these lines. Gives the same list back when nothing is new. */
export function addChatters(known: readonly Chatter[], lines: readonly ChatLine[]): Chatter[] {
  const byName = new Map(known.map((chatter) => [chatter.name.toLowerCase(), chatter]));
  let changed = false;
  for (const line of lines) {
    if (!line.sender) continue;
    const key = line.sender.toLowerCase();
    const before = byName.get(key);
    if (before && before.at >= line.at) continue;
    byName.set(key, { name: line.sender, at: line.at, color: line.color });
    changed = true;
  }
  if (!changed) return known as Chatter[];
  return [...byName.values()].sort((a, b) => b.at - a.at).slice(0, MAX_CHATTERS);
}

export function readChatters(storage: Storage, slug: string): Chatter[] {
  return (parseSaved(storage.getItem(PREFIX + slug))?.names ?? [])
    .filter((entry) => Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1] === 'number')
    .map(([name, at, color]) => ({ name, at, color: typeof color === 'string' ? color : null }));
}

export function saveChatters(
  storage: Storage,
  slug: string,
  chatters: readonly Chatter[],
  nowMs: number,
): void {
  try {
    const saved: Saved = { at: nowMs, names: chatters.map((c) => [c.name, c.at, c.color]) };
    storage.setItem(PREFIX + slug, JSON.stringify(saved));
    const channels = Array.from({ length: storage.length }, (_, i) => storage.key(i) ?? '')
      .filter((key) => key.startsWith(PREFIX))
      .map((key) => ({ key, at: parseSaved(storage.getItem(key))?.at ?? 0 }))
      .sort((a, b) => b.at - a.at);
    for (const { key } of channels.slice(MAX_CHANNELS)) storage.removeItem(key);
  } catch {
    // Storage is full or blocked: names are then only known until the chat is closed.
  }
}

/** Everyone who wrote in this chat while it was open, now or earlier. Newest first. */
export function useChatters(slug: string | null, lines: readonly ChatLine[]): readonly Chatter[] {
  const [state, setState] = useState<{ slug: string | null; list: Chatter[] }>({
    slug: null,
    list: [],
  });
  const latest = useRef(state);
  latest.current = state;

  useEffect(() => {
    if (!slug) return undefined;
    let list: Chatter[] = [];
    try {
      list = readChatters(window.localStorage, slug);
    } catch {
      // No storage: start empty.
    }
    setState({ slug, list });
    let savedList = list;
    const save = (): void => {
      const now = latest.current;
      if (now.slug !== slug || now.list === savedList) return;
      savedList = now.list;
      saveChatters(window.localStorage, slug, now.list, Date.now());
    };
    const timer = setInterval(save, SAVE_EVERY_MS);
    window.addEventListener('pagehide', save);
    return () => {
      clearInterval(timer);
      window.removeEventListener('pagehide', save);
      save();
    };
  }, [slug]);

  useEffect(() => {
    setState((current) => {
      if (!slug || current.slug !== slug) return current;
      const list = addChatters(current.list, lines);
      return list === current.list ? current : { slug, list };
    });
  }, [slug, state.slug, lines]);

  return useMemo(() => (state.slug === slug ? state.list : []), [state, slug]);
}
