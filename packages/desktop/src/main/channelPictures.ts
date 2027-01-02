import {
  MAX_PICTURE_BATCH,
  parseChannelPicture,
  type ChannelPicture,
} from '../shared/channelPictures.js';

const AT_ONCE = 4;
const TIMEOUT_MS = 10_000;
/** A failed lookup is left alone for a while instead of being hammered. */
const RETRY_AFTER_MS = 5 * 60_000;

export interface ChannelPictures {
  get(slugs: readonly unknown[]): Promise<Record<string, ChannelPicture>>;
}

/** Looks channels up once and remembers them for as long as the app runs. */
export function createChannelPictures({
  fetchFn,
  now = Date.now,
}: {
  fetchFn: typeof fetch;
  now?: () => number;
}): ChannelPictures {
  const known = new Map<string, ChannelPicture>();
  const failedAt = new Map<string, number>();
  const running = new Map<string, Promise<void>>();

  async function load(slug: string): Promise<void> {
    try {
      const res = await fetchFn(`https://kick.com/api/v2/channels/${slug}`, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const picture = res.ok ? parseChannelPicture(await res.json()) : null;
      if (picture) known.set(slug, picture);
      else failedAt.set(slug, now());
    } catch {
      failedAt.set(slug, now());
    }
  }

  function loadOnce(slug: string): Promise<void> {
    let job = running.get(slug);
    if (!job) {
      job = load(slug).finally(() => running.delete(slug));
      running.set(slug, job);
    }
    return job;
  }

  return {
    async get(slugs) {
      const wanted = [
        ...new Set(
          slugs
            .filter((slug): slug is string => typeof slug === 'string')
            .map((slug) => slug.toLowerCase())
            .filter((slug) => /^[a-z0-9_-]{1,64}$/.test(slug)),
        ),
      ].slice(0, MAX_PICTURE_BATCH);
      const queue = wanted.filter(
        (slug) => !known.has(slug) && now() - (failedAt.get(slug) ?? -Infinity) > RETRY_AFTER_MS,
      );
      await Promise.all(
        Array.from({ length: AT_ONCE }, async () => {
          for (let slug = queue.shift(); slug; slug = queue.shift()) await loadOnce(slug);
        }),
      );
      const result: Record<string, ChannelPicture> = {};
      for (const slug of wanted) {
        const picture = known.get(slug);
        if (picture) result[slug] = picture;
      }
      return result;
    },
  };
}
