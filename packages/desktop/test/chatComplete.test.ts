import { describe, expect, it, vi } from 'vitest';
import {
  completeWord,
  encodePickedEmotes,
  insertCompletion,
  pingsUser,
  wordAtCaret,
} from '../src/shared/chatComplete.js';
import { plainChatText, type ChatLine } from '../src/shared/chat.js';
import { formatUptime, parseChannelCards, parseChannelInfo } from '../src/shared/channelInfo.js';
import { parseKickEmotes } from '../src/main/liveChat.js';
import { sendKickChatMessage } from '../src/main/kickChat.js';
import { addChatters, readChatters, saveChatters } from '../src/renderer/chat/chatters.js';

const sources = {
  names: ['Kubik', 'lukavery', 'Luki'],
  emotes: { LULW: { id: 'a' }, LUL: { id: 'b' }, catJAM: { id: 'c' } },
  kickEmotes: [{ id: 9, name: 'LULkick', subscribersOnly: true }],
};
const inserts = (word: string): string[] => completeWord(word, sources).map((c) => c.insert);

describe('chat completion', () => {
  it('offers only people after an @, best match first', () => {
    expect(inserts('@lu')).toEqual(['@lukavery', '@Luki']);
    expect(inserts('@ub')).toEqual(['@Kubik']);
    expect(inserts('@')).toHaveLength(3);
  });

  it('offers emotes first otherwise, and only emotes after a colon', () => {
    expect(inserts('lu')).toEqual(['LUL', 'LULW', 'LULkick', 'lukavery', 'Luki']);
    expect(inserts(':jam')).toEqual(['catJAM']);
    expect(inserts('zzz')).toEqual([]);
  });

  it('fills the word in, and can swap it for the next one', () => {
    const word = wordAtCaret('hi @lu there', 6);
    expect(word).toEqual({ start: 3, end: 6, text: '@lu' });
    const first = insertCompletion('hi @lu there', word!, '@lukavery');
    expect(first.text).toBe('hi @lukavery there');
    expect(insertCompletion(first.text, { start: 3, end: first.end }, '@Luki').text).toBe('hi @Luki there');
    expect(insertCompletion('@lu', { start: 0, end: 3 }, '@Luki')).toMatchObject({ text: '@Luki ', caret: 6 });
    expect(wordAtCaret('hi ', 3)).toBeNull();
  });

  it('only codes Kick emotes that were picked', () => {
    const picked = new Map([['LULkick', '[emote:9:LULkick]']]);
    expect(encodePickedEmotes('ok LULkick LUL', picked)).toBe('ok [emote:9:LULkick] LUL');
    expect(plainChatText('ok [emote:9:LULkick] LUL')).toBe('ok LULkick LUL');
  });

  it('reads Kick emotes without duplicates', () => {
    const emote = { id: 1, name: 'KEKW', subscribers_only: false };
    expect(parseKickEmotes([{ emotes: [emote] }, { emotes: [emote, { id: 2, name: 'a b' }] }])).toEqual([
      { id: 1, name: 'KEKW' },
    ]);
  });
});

describe('pings', () => {
  const says = (text: string, extra = {}) => pingsUser({ text, sender: 'someone', ...extra }, 'Nya_nuk');
  it('spots an @, the bare name and replies, but not longer names, emotes or yourself', () => {
    expect(says('hey @nya_nuk!')).toBe(true);
    expect(says('nya_nuk, hi')).toBe(true);
    expect(says('hi', { replyTo: 'NYA_NUK' })).toBe(true);
    expect(says('@nya_nuk2 hi')).toBe(false);
    expect(says('[emote:1:nya_nuk]')).toBe(false);
    expect(says('@nya_nuk', { sender: 'nya_nuk' })).toBe(false);
    expect(pingsUser({ text: 'hi', sender: 'a' }, null)).toBe(false);
  });
});

describe('remembered chatters', () => {
  const line = (sender: string, at: number): ChatLine => ({
    id: `${sender}${at}`, at, senderId: 1, sender, color: null, text: '', badges: [],
  });
  it('keeps one entry per name, newest first, and survives a restart', () => {
    const list = addChatters([], [line('Ann', 1), line('bob', 2), line('ann', 3)]);
    expect(list.map((c) => c.name)).toEqual(['ann', 'bob']);
    expect(addChatters(list, [line('bob', 2)])).toBe(list);

    const data = new Map<string, string>();
    const storage = {
      get length() { return data.size; },
      key: (i: number) => [...data.keys()][i] ?? null,
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
      removeItem: (k: string) => void data.delete(k),
      clear: () => data.clear(),
    } as Storage;
    for (let i = 0; i < 25; i += 1) saveChatters(storage, `c${i}`, list, i);
    expect(data.size).toBe(20);
    expect(readChatters(storage, 'c24')).toEqual(list);
    expect(readChatters(storage, 'c0')).toEqual([]);
  });
});

describe('replies', () => {
  it('are sent the way kick.com sends them', async () => {
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({ status: { error: false } })));
    await sendKickChatMessage({
      chatroomId: 42,
      text: 'yes',
      sessionToken: 't',
      fetchFn: fetchFn as unknown as typeof fetch,
      replyTo: { messageId: 'm1', text: 'you there?', senderId: 7, sender: 'Ann', threadId: 'm0' },
    });
    const init = (fetchFn.mock.calls as unknown as Array<[string, RequestInit]>)[0][1];
    expect(JSON.parse(String(init.body))).toMatchObject({
      content: 'yes',
      type: 'reply',
      metadata: {
        original_message: { id: 'm1', content: 'you there?' },
        original_sender: { id: 7, username: 'Ann' },
      },
      thread_parent_id: 'm0',
    });
  });
});

describe('channel details', () => {
  it('reads the about text, socials and cards, and drops unsafe links', () => {
    const cards = parseChannelCards([
      { id: 2, order: 1, title: 'Shop', description: '', link: 'javascript:alert(1)', image: null },
      { id: 1, order: 0, title: '', description: '', link: 'https://x.example/', image: { url: 'https://files.kick.com/a.webp' } },
      { id: 3, order: 2, title: '', description: '', link: '', image: { url: 'https://evil.example/a.png' } },
    ]);
    expect(cards.map((c) => [c.id, c.link])).toEqual([['1', 'https://x.example/'], ['2', null]]);
    const info = parseChannelInfo(
      {
        id: 1,
        followers_count: '2126192',
        user: { bio: ' hi ', instagram: 'xqcow1/', youtube: 'channel/UC1', twitter: 'https://x.com/xqc', discord: '', tiktok: '@me' },
        livestream: { is_live: true, start_time: '2027-01-02 08:00:00', language: 'English', tags: ['irl'] },
      },
      cards,
    );
    expect(info).toMatchObject({ bio: 'hi', followers: 2126192, language: 'English', tags: ['irl'] });
    expect(info?.socials.map((s) => s.url)).toEqual([
      'https://www.instagram.com/xqcow1',
      'https://x.com/xqc',
      'https://www.youtube.com/channel/UC1',
      'https://www.tiktok.com/@me',
    ]);
    expect(formatUptime(info!.startedAt!, Date.UTC(2027, 0, 2, 10, 14))).toBe('2h 14m');
    expect(parseChannelInfo({})).toBeNull();
    expect(parseChannelInfo({ id: 1, livestream: null })?.startedAt).toBeNull();
  });
});
