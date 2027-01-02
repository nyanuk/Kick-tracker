import { useEffect, useState } from 'react';
import { livePictureUrl, type ChannelPicture } from '../shared/channelPictures.js';
import { getKickDesktopApi } from './desktopView.js';

const STORAGE_KEY = 'kd.channelPictures';
/** People change their picture now and then, so saved ones are looked up again. */
const KEEP_MS = 3 * 24 * 60 * 60_000;
const MAX_SAVED = 300;
/** Small batches, so the top of the list fills in first. */
const BATCH = 12;
/** Live pictures fetched ahead, so they are there the moment you hover. */
const PRELOAD_LIVE = 12;

type Saved = Record<string, ChannelPicture & { at: number }>;

function readSaved(): Saved {
  try {
    const raw: unknown = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}');
    if (typeof raw !== 'object' || raw === null) return {};
    const fresh = Object.entries(raw as Saved).filter(
      ([, p]) => p && typeof p.at === 'number' && Date.now() - p.at < KEEP_MS,
    );
    return Object.fromEntries(fresh);
  } catch {
    return {};
  }
}

/**
 * Pictures for these channels, filled in as they load. Saved between starts,
 * so the list has faces straight away.
 */
export function useChannelPictures(
  slugs: readonly string[],
): Readonly<Record<string, ChannelPicture>> {
  const [pictures, setPictures] = useState<Saved>(readSaved);
  const key = slugs.join(',');

  useEffect(() => {
    const api = getKickDesktopApi();
    const missing = key.split(',').filter((slug) => slug && !pictures[slug]);
    if (!api?.channelPictures || missing.length === 0) return undefined;
    let stale = false;
    void api
      .channelPictures(missing.slice(0, BATCH))
      .then((found) => {
        if (stale || Object.keys(found).length === 0) return;
        const at = Date.now();
        setPictures((current) => {
          const next: Saved = { ...current };
          for (const [slug, picture] of Object.entries(found)) next[slug] = { ...picture, at };
          try {
            const newest = Object.entries(next)
              .sort(([, a], [, b]) => b.at - a.at)
              .slice(0, MAX_SAVED);
            window.localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(newest)));
          } catch {
            // Not saved: they are simply looked up again next time.
          }
          return next;
        });
      })
      .catch(() => undefined);
    return () => {
      stale = true;
    };
    // `pictures` changing means the next batch is due.
  }, [key, pictures]);

  return pictures;
}

/** Keep the first few live pictures loaded. Returns the current minute's time. */
export function usePreloadedLivePictures(channelIds: readonly number[]): number {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const key = channelIds.slice(0, PRELOAD_LIVE).join(',');

  useEffect(() => {
    const timer = setInterval(() => {
      if (!document.hidden) setNowMs(Date.now());
    }, 60_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!key) return;
    for (const id of key.split(',')) new Image().src = livePictureUrl(Number(id), nowMs);
  }, [key, nowMs]);

  return nowMs;
}
