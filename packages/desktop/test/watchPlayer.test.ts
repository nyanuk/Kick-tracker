import { describe, expect, it } from 'vitest';
import {
  appendChatMessage,
  chatroomChannelName,
  parseChatFrame,
  pusherSocketUrl,
  type ChatMessage,
} from '../src/renderer/player/chatSocket.js';
import {
  injectPrefetchSegments,
  liveLatencySeconds,
} from '../src/renderer/player/lowLatency.js';

const PREFETCH_1 = 'https://cdn.example/seg/9001.ts?dna=a';
const PREFETCH_2 = 'https://cdn.example/seg/9002.ts?dna=b';

function ivsPlaylist(prefetch: readonly string[]): string {
  return [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXT-X-TARGETDURATION:6',
    '#EXT-X-MEDIA-SEQUENCE:6555',
    '#EXT-X-PROGRAM-DATE-TIME:2027-01-01T18:14:21.628Z',
    '#EXTINF:4.167,live',
    'https://cdn.example/seg/8999.ts',
    '#EXTINF:4.166,live',
    'https://cdn.example/seg/9000.ts',
    ...prefetch.map((url) => `#EXT-X-PREFETCH:${url}`),
    '',
  ].join('\n');
}

describe('IVS prefetch playlist rewriting', () => {
  it('turns the first prefetch tag into a real segment and drops the rest', () => {
    const out = injectPrefetchSegments(ivsPlaylist([PREFETCH_1, PREFETCH_2]));
    const lines = out.split('\n');

    // The prefetched segment becomes the new live edge, described with the
    // same duration as the segments around it.
    expect(lines).toContain('#EXTINF:4.166,');
    expect(lines).toContain(PREFETCH_1);
    expect(lines.indexOf(PREFETCH_1)).toBe(lines.indexOf('#EXTINF:4.166,') + 1);

    // The second prefetch is a segment the encoder has not started; fetching
    // it would stall the loader for a whole segment.
    expect(out).not.toContain(PREFETCH_2);
    expect(out).not.toContain('#EXT-X-PREFETCH:');

    // Everything the parser needs is untouched.
    expect(out).toContain('#EXT-X-MEDIA-SEQUENCE:6555');
    expect(out).toContain('#EXT-X-PROGRAM-DATE-TIME:2027-01-01T18:14:21.628Z');
    expect(out).toContain('https://cdn.example/seg/9000.ts');
  });

  it('leaves a playlist without prefetch tags exactly as it found it', () => {
    const plain = ivsPlaylist([]);
    expect(injectPrefetchSegments(plain)).toBe(plain);
  });

  it('skips injection when there is no segment to copy a duration from', () => {
    const noSegments = ['#EXTM3U', '#EXT-X-VERSION:3', `#EXT-X-PREFETCH:${PREFETCH_1}`, ''].join(
      '\n',
    );
    // A prefetch with no duration would be an unplayable entry, so the
    // playlist is better off unchanged.
    expect(injectPrefetchSegments(noSegments)).toBe(noSegments);
  });
});

describe('latency readout', () => {
  const now = Date.parse('2027-01-01T18:14:31.600Z');

  it('measures the gap between the frame on screen and the wall clock', () => {
    const playing = new Date('2027-01-01T18:14:29.600Z');
    expect(liveLatencySeconds(playing, now)).toBeCloseTo(2, 3);
  });

  it('reports nothing without program-date-time, and rejects nonsense', () => {
    expect(liveLatencySeconds(null, now)).toBeNull();
    // Clock skew can put the stamp in the future; a negative lag is not a lag.
    expect(liveLatencySeconds(new Date(now + 5_000), now)).toBeNull();
    // A VOD-sized gap means we read the wrong thing, not a ten-hour delay.
    expect(liveLatencySeconds(new Date(now - 36_000_000), now)).toBeNull();
  });
});

describe('Kick chat socket', () => {
  it('builds the Pusher endpoint and chatroom channel Kick uses', () => {
    expect(pusherSocketUrl()).toContain('wss://ws-us2.pusher.com/app/32cbd69e4b950bf97679');
    expect(pusherSocketUrl()).toContain('protocol=7');
    expect(chatroomChannelName(123456)).toBe('chatrooms.123456.v2');
  });

  it('reads a chat message out of a double-encoded Pusher frame', () => {
    const frame = JSON.stringify({
      event: 'App\\Events\\ChatMessageEvent',
      channel: 'chatrooms.123456.v2',
      data: JSON.stringify({
        id: 'msg-1',
        content: 'hello chat',
        created_at: '2027-01-01T18:14:31.000Z',
        sender: { username: 'nanuk007', identity: { color: '#53FC18' } },
      }),
    });
    expect(parseChatFrame(frame)).toEqual({
      id: 'msg-1',
      sender: 'nanuk007',
      color: '#53FC18',
      text: 'hello chat',
      at: Date.parse('2027-01-01T18:14:31.000Z'),
    });
  });

  it('ignores frames that are not chat messages', () => {
    expect(parseChatFrame(JSON.stringify({ event: 'pusher:pong', data: '{}' }))).toBeNull();
    expect(
      parseChatFrame(
        JSON.stringify({ event: 'App\\Events\\MessageDeletedEvent', data: '{"id":"x"}' }),
      ),
    ).toBeNull();
    expect(parseChatFrame('not json at all')).toBeNull();
  });

  it('keeps the log bounded and free of repeats', () => {
    const make = (id: string): ChatMessage => ({
      id,
      sender: 's',
      color: null,
      text: id,
      at: 0,
    });
    const three = [make('a'), make('b'), make('c')];

    // Pusher can replay a message on reconnect; the log must not double it.
    expect(appendChatMessage(three, make('b'))).toBe(three);

    const trimmed = appendChatMessage(three, make('d'), 3);
    expect(trimmed.map((m) => m.id)).toEqual(['b', 'c', 'd']);
  });
});
