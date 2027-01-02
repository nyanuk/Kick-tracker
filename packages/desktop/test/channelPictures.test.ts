import { describe, expect, it, vi } from 'vitest';
import { createChannelPictures } from '../src/main/channelPictures.js';
import { livePictureUrl, parseChannelPicture } from '../src/shared/channelPictures.js';

const payload = {
  id: 10415120,
  user: { username: 'HAISET', profile_pic: 'https://files.kick.com/images/user/1/a.webp' },
};
const ok = () => new Response(JSON.stringify(payload), { status: 200 });

describe('channel pictures', () => {
  it('reads the name, picture and id off a channel', () => {
    expect(parseChannelPicture(payload)).toEqual({
      displayName: 'HAISET',
      avatarUrl: 'https://files.kick.com/images/user/1/a.webp',
      channelId: 10415120,
    });
  });

  it('ignores pictures that are not hosted by Kick', () => {
    for (const profile_pic of ['https://kick.com.evil.test/a.png', 'javascript:alert(1)', 'http://files.kick.com/a', null]) {
      expect(parseChannelPicture({ user: { profile_pic } })?.avatarUrl).toBeNull();
    }
  });

  it('looks each channel up once and skips names that are not channels', async () => {
    const fetchFn = vi.fn(async () => ok());
    const pictures = createChannelPictures({ fetchFn: fetchFn as unknown as typeof fetch });
    await Promise.all([pictures.get(['Haiset', 'haiset', '../x', 5]), pictures.get(['haiset'])]);
    expect(Object.keys(await pictures.get(['haiset']))).toEqual(['haiset']);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('waits before trying a failed channel again', async () => {
    let nowMs = 1_000_000;
    const fetchFn = vi.fn(async () => new Response('', { status: 403 }));
    const pictures = createChannelPictures({
      fetchFn: fetchFn as unknown as typeof fetch,
      now: () => nowMs,
    });
    expect(await pictures.get(['haiset'])).toEqual({});
    await pictures.get(['haiset']);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    nowMs += 6 * 60_000;
    await pictures.get(['haiset']);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('asks for a new live picture each minute', () => {
    expect(livePictureUrl(7, 0)).toBe(livePictureUrl(7, 59_999));
    expect(livePictureUrl(7, 0)).not.toBe(livePictureUrl(7, 60_000));
    // Kick answers 400 to any parameter it does not know.
    expect(new URL(livePictureUrl(7, 0)).search).toBe('?height=360');
  });
});
