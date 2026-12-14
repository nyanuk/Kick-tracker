import { describe, expect, it } from 'vitest';
import {
  createDefaultAutoChatState,
  findChatMentions,
  normalizeAutoChatState,
  recordAutoChatMentions,
  recordAutoChatReply,
} from '../src/index.js';

const T0 = Date.parse('2026-12-14T18:00:00.000Z');

describe('auto-chat pings', () => {
  const lines = [
    { id: 'a', at: T0 + 1_000, sender: 'viewer1', text: 'hey @Nanuk are you here?' },
    { id: 'b', at: T0 + 2_000, sender: 'viewer2', text: 'sure', replyToSender: 'nanuk' },
    { id: 'c', at: T0 + 3_000, sender: 'Nanuk', text: '@nanuk talking to myself' },
    { id: 'd', at: T0 + 4_000, sender: 'viewer3', text: 'hi @nanukfan and @nanuk_2' },
    { id: 'e', at: T0 - 60_000, sender: 'viewer4', text: '@nanuk old line' },
    { id: 'f', at: T0 + 5_000, sender: 'viewer5', text: 'email me x@nanuk.com' },
  ];

  it('finds @mentions and replies, but not its own lines, other names or old lines', () => {
    const found = findChatMentions(lines, { username: 'nanuk', channelSlug: 'Streamer', sinceMs: T0 });
    expect(found.map((m) => [m.id, m.kind])).toEqual([
      ['a', 'mention'],
      ['b', 'reply'],
    ]);
    expect(found[0]).toMatchObject({ channelSlug: 'streamer', sender: 'viewer1', answeredAt: null });
    expect(findChatMentions(lines, { username: '', channelSlug: 's', sinceMs: 0 })).toEqual([]);
  });

  it('records each ping once and marks the one a reply answers', () => {
    const found = findChatMentions(lines, { username: 'nanuk', channelSlug: 'streamer', sinceMs: T0 });
    const first = recordAutoChatMentions(createDefaultAutoChatState(), found);
    expect(first.added).toHaveLength(2);
    const again = recordAutoChatMentions(first.state, found);
    expect(again.added).toHaveLength(0);
    expect(again.state).toBe(first.state);

    const replied = recordAutoChatReply(first.state, {
      atIso: new Date(T0 + 10_000).toISOString(),
      channelSlug: 'streamer',
      text: '@viewer1 yes, here!',
      mentionId: 'a',
    });
    expect(replied.runtime.mentions.map((m) => m.answeredAt !== null)).toEqual([true, false]);
    expect(replied.runtime.log.at(-1)).toMatchObject({ source: 'reply', text: '@viewer1 yes, here!' });
    // A reply is not an automated message, so the daily caps stay untouched.
    expect(replied.runtime.sessions).toEqual({});

    // Pings and reply log entries survive a save and load.
    const loaded = normalizeAutoChatState(JSON.parse(JSON.stringify(replied)));
    expect(loaded.runtime.mentions).toEqual(replied.runtime.mentions);
    expect(loaded.runtime.log.at(-1)?.source).toBe('reply');
  });
});
