import Hls from 'hls.js';
import type {
  HlsConfig,
  LoaderCallbacks,
  LoaderConfiguration,
  LoaderResponse,
  LoaderStats,
  NullableNetworkDetails,
  PlaylistLoaderConstructor,
  PlaylistLoaderContext,
} from 'hls.js';

/**
 * Kick streams through Amazon IVS, which does NOT serve real low-latency HLS:
 * the media playlist is `#EXT-X-VERSION:3` with ~4.2s segments and no
 * `#EXT-X-PART`, so hls.js's `lowLatencyMode` has nothing to follow. What IVS
 * does serve is Twitch's older trick, `#EXT-X-PREFETCH`: the URL of the
 * segment being encoded right now, handed out before it is finished.
 *
 * A plain hls.js only ever sees the last *completed* segment, which already
 * ends about 1.5s in the past, and then holds a few seconds of buffer behind
 * that. Measured against kick.com's own playlist, that is where the six
 * seconds came from.
 *
 * Rewriting the first prefetch tag into an ordinary `#EXTINF` segment moves
 * the playlist's live edge a full segment forward, into the present. The
 * request for it blocks until the encoder finishes the segment, which is
 * exactly the wait we want: when it lands we are at the true edge.
 */
export const PREFETCH_TAG = '#EXT-X-PREFETCH:';

/** Longest plausible latency, in seconds; past this the reading is junk. */
const MAX_SANE_LATENCY_SEC = 600;

/**
 * Turn the first `#EXT-X-PREFETCH` tag into a real segment and drop the rest.
 *
 * Only the first is usable. The second prefetch URL is a segment the encoder
 * has not started yet, so requesting it stalls the loader for a whole segment
 * with nothing to show for the wait.
 */
export function injectPrefetchSegments(playlist: string): string {
  if (!playlist.includes(PREFETCH_TAG)) return playlist;

  const lines = playlist.split('\n');
  let lastDuration = '';
  for (const line of lines) {
    if (line.startsWith('#EXTINF:')) {
      const value = line.slice('#EXTINF:'.length).split(',', 1)[0];
      if (value) lastDuration = value.trim();
    }
  }
  // Without a segment to copy the duration from we cannot describe the
  // prefetched one, and a playlist with no segments has no edge to chase.
  if (!lastDuration) return playlist;

  const out: string[] = [];
  let injected = false;
  for (const line of lines) {
    if (!line.startsWith(PREFETCH_TAG)) {
      out.push(line);
      continue;
    }
    if (injected) continue;
    const url = line.slice(PREFETCH_TAG.length).trim();
    if (!url) continue;
    out.push(`#EXTINF:${lastDuration},`);
    out.push(url);
    injected = true;
  }
  return out.join('\n');
}

/**
 * A playlist loader that feeds hls.js the rewritten playlist. hls.js has no
 * hook for "change the text before you parse it", so we wrap the loader's own
 * success callback, which is the last point the body is still a string.
 */
export function createPrefetchPlaylistLoader(
  base: PlaylistLoaderConstructor,
): PlaylistLoaderConstructor {
  return class PrefetchPlaylistLoader extends base {
    load(
      context: PlaylistLoaderContext,
      config: LoaderConfiguration,
      callbacks: LoaderCallbacks<PlaylistLoaderContext>,
    ): void {
      const inner = callbacks.onSuccess;
      const patched: LoaderCallbacks<PlaylistLoaderContext> = {
        ...callbacks,
        onSuccess: (
          response: LoaderResponse,
          stats: LoaderStats,
          ctx: PlaylistLoaderContext,
          networkDetails: NullableNetworkDetails,
        ): void => {
          if (typeof response.data === 'string') {
            response.data = injectPrefetchSegments(response.data);
          }
          inner(response, stats, ctx, networkDetails);
        },
      };
      super.load(context, config, patched);
    }
  };
}

/**
 * hls.js tuned to sit as close to the live edge as IVS allows.
 *
 * `liveSyncDuration` is the buffer we keep between the playhead and the edge,
 * and so very nearly the latency itself: with the prefetched segment injected
 * the edge is roughly real time. One second chases the stream hard and will
 * stutter on a bad connection, which is why it is a switch rather than a
 * constant; four seconds is the comfortable setting.
 */
export function lowLatencyConfig(lowLatency = true): Partial<HlsConfig> {
  return {
    enableWorker: true,
    backBufferLength: 30,
    liveDurationInfinity: true,
    liveSyncDuration: lowLatency ? 1 : 4,
    liveMaxLatencyDuration: 12,
    // Barely-audible catch-up after a stall. Higher values are heard as
    // fast-forward; use the Jump to live button for an instant snap instead.
    maxLiveSyncPlaybackRate: 1.1,
    // Give up on a stalled fragment quickly rather than buffering behind the edge.
    fragLoadingMaxRetry: 2,
    manifestLoadingMaxRetry: 3,
    pLoader: createPrefetchPlaylistLoader(Hls.DefaultConfig.loader as PlaylistLoaderConstructor),
  };
}

/**
 * True seconds behind the broadcast, from the frame on screen.
 *
 * IVS stamps every segment with `#EXT-X-PROGRAM-DATE-TIME`, so the playhead
 * carries the wall-clock time it was encoded. That is the honest number:
 * hls.js's own `latency` only measures the gap to the end of the playlist,
 * which says nothing about how far the playlist itself lags the stream.
 */
export function liveLatencySeconds(playingDate: Date | null, now: number): number | null {
  if (!playingDate) return null;
  const seconds = (now - playingDate.getTime()) / 1000;
  if (!Number.isFinite(seconds) || seconds < 0 || seconds > MAX_SANE_LATENCY_SEC) return null;
  return seconds;
}

/** One piece of a chat line: plain text, or an emote Kick tagged inline. */
export type ChatToken =
  | { kind: 'text'; text: string }
  | { kind: 'emote'; id: string; name: string };

const EMOTE_TAG = /\[emote:(\d+):([^\]]*)\]/g;

/**
 * Split a chat line into text and emotes.
 *
 * Kick sends emotes inline as `[emote:5747898:collectiblesOMEGALUL]`. Shown
 * raw they swamp the line, so they are pulled out and drawn as pictures.
 */
export function parseChatTokens(text: string): ChatToken[] {
  const tokens: ChatToken[] = [];
  let last = 0;
  EMOTE_TAG.lastIndex = 0;
  for (let m = EMOTE_TAG.exec(text); m !== null; m = EMOTE_TAG.exec(text)) {
    if (m.index > last) tokens.push({ kind: 'text', text: text.slice(last, m.index) });
    tokens.push({ kind: 'emote', id: m[1], name: m[2] || 'emote' });
    last = m.index + m[0].length;
  }
  if (last < text.length) tokens.push({ kind: 'text', text: text.slice(last) });
  return tokens;
}

/** Where Kick serves an emote image. */
export function emoteUrl(id: string): string {
  return `https://files.kick.com/emotes/${id}/fullsize`;
}
