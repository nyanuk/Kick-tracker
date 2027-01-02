import { parseChannelCards, parseChannelInfo, type ChannelInfo } from '../shared/channelInfo.js';

const TIMEOUT_MS = 10_000;

/** What a channel shows under its stream, or null when Kick did not answer. */
export async function fetchChannelInfo(
  slug: unknown,
  fetchFn: typeof fetch,
): Promise<ChannelInfo | null> {
  if (typeof slug !== 'string' || !/^[a-z0-9_-]{1,64}$/i.test(slug)) return null;
  const base = `https://kick.com/api/v2/channels/${slug.toLowerCase()}`;
  const load = async (url: string): Promise<unknown> => {
    try {
      const res = await fetchFn(url, {
        credentials: 'omit',
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      return res.ok ? await res.json() : null;
    } catch {
      return null;
    }
  };
  const [channel, links] = await Promise.all([load(base), load(`${base}/links`)]);
  return parseChannelInfo(channel, parseChannelCards(links));
}
