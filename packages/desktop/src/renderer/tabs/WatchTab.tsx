import Hls, { type Level } from 'hls.js';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChannelLiveInfo } from '@kick-tracker/core';
import type { DesktopStateSnapshot } from '../../shared/ipc.js';
import type { DesktopActionOutcome } from '../desktopView.js';

export interface WatchTabProps {
  snapshot: DesktopStateSnapshot;
  busy?: boolean;
  onWatch: (slug: string | null) => Promise<DesktopActionOutcome>;
  onRefresh: () => Promise<DesktopActionOutcome>;
}

/**
 * hls.js tuned to sit as close to the live edge as the stream allows.
 *
 * Kick streams through Amazon IVS, which serves low-latency HLS with partial
 * segments. `lowLatencyMode` makes hls.js follow those parts, and the small
 * sync counts plus a catch-up playback rate keep us from drifting behind after
 * a stall. Latency lands around two to four seconds, against roughly ten for
 * kick.com's own page player.
 */
function lowLatencyConfig(): Partial<ConstructorParameters<typeof Hls>[0]> {
  return {
    lowLatencyMode: true,
    enableWorker: true,
    backBufferLength: 30,
    liveDurationInfinity: true,
    liveSyncDurationCount: 1,
    liveMaxLatencyDurationCount: 6,
    maxLiveSyncPlaybackRate: 1.5,
    // Give up on a stalled fragment quickly instead of buffering behind the edge.
    fragLoadingMaxRetry: 2,
    manifestLoadingMaxRetry: 3,
  };
}

function formatViewers(count: number | null | undefined): string {
  if (typeof count !== 'number' || !Number.isFinite(count)) return '—';
  return count >= 1000 ? `${(count / 1000).toFixed(1)}k` : String(count);
}

function levelLabel(level: Level): string {
  const height = level.height || 0;
  const fps = level.frameRate ? Math.round(level.frameRate) : 0;
  if (!height) return `${Math.round(level.bitrate / 1000)} kbps`;
  return fps > 30 ? `${height}p${fps}` : `${height}p`;
}

/**
 * The watch screen: an in-app player pulling the channel's IVS playlist
 * directly, with the live channels you follow down the side.
 */
export function WatchTab({ snapshot, busy, onWatch, onRefresh }: WatchTabProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const [slugInput, setSlugInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [latencySec, setLatencySec] = useState<number | null>(null);
  const [levels, setLevels] = useState<Level[]>([]);
  const [levelIndex, setLevelIndex] = useState(-1);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [needsGesture, setNeedsGesture] = useState(false);

  const watch = snapshot.status.watch;
  const playbackUrl = watch?.playbackUrl ?? null;

  const liveChannels = useMemo<ChannelLiveInfo[]>(() => {
    const all = Object.values(snapshot.status.liveChannels ?? {});
    return all
      .filter((channel) => channel.isLive)
      .sort((a, b) => (b.viewerCount ?? 0) - (a.viewerCount ?? 0));
  }, [snapshot.status.liveChannels]);

  // Attach hls.js to the current playlist, and tear the old one down first:
  // leaking a player keeps its fragment loader running in the background.
  useEffect(() => {
    const video = videoRef.current;
    hlsRef.current?.destroy();
    hlsRef.current = null;
    setLevels([]);
    setLevelIndex(-1);
    setLatencySec(null);
    if (!video || !playbackUrl) return undefined;

    if (!Hls.isSupported()) {
      setError('This build of Electron cannot play HLS.');
      return undefined;
    }

    const hls = new Hls(lowLatencyConfig());
    hlsRef.current = hls;
    hls.on(Hls.Events.MANIFEST_PARSED, () => {
      setLevels(hls.levels.slice());
      void video.play().catch(() => setNeedsGesture(true));
    });
    hls.on(Hls.Events.LEVEL_SWITCHED, (_event, data) => setLevelIndex(data.level));
    hls.on(Hls.Events.ERROR, (_event, data) => {
      if (!data.fatal) return;
      if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
        hls.startLoad();
      } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
        hls.recoverMediaError();
      } else {
        setError(`Playback failed: ${data.details}`);
        hls.destroy();
      }
    });
    hls.loadSource(playbackUrl);
    hls.attachMedia(video);
    setError(null);

    return () => {
      hls.destroy();
      if (hlsRef.current === hls) hlsRef.current = null;
    };
  }, [playbackUrl]);

  // Keep the latency readout live; hls.latency is only set in low-latency mode.
  useEffect(() => {
    if (!playbackUrl) return undefined;
    const timer = setInterval(() => {
      const hls = hlsRef.current;
      const video = videoRef.current;
      if (!hls || !video) return;
      const fromHls = typeof hls.latency === 'number' && hls.latency > 0 ? hls.latency : null;
      const fromEdge =
        typeof hls.liveSyncPosition === 'number' && hls.liveSyncPosition > 0
          ? Math.max(0, hls.liveSyncPosition - video.currentTime)
          : null;
      setLatencySec(fromHls ?? fromEdge);
    }, 1_000);
    return () => clearInterval(timer);
  }, [playbackUrl]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.volume = volume;
    video.muted = muted;
  }, [volume, muted]);

  const jumpToLive = useCallback((): void => {
    const hls = hlsRef.current;
    const video = videoRef.current;
    if (!hls || !video) return;
    const target = hls.liveSyncPosition;
    if (typeof target === 'number' && Number.isFinite(target)) {
      video.currentTime = target;
    }
    void video.play().catch(() => setNeedsGesture(true));
  }, []);

  const startWatching = useCallback(
    async (slug: string | null): Promise<void> => {
      setError(null);
      const res = await onWatch(slug);
      if (!res.ok) setError(res.error);
    },
    [onWatch],
  );

  const togglePictureInPicture = useCallback((): void => {
    const video = videoRef.current;
    if (!video) return;
    if (document.pictureInPictureElement) {
      void document.exitPictureInPicture().catch(() => undefined);
    } else {
      void video.requestPictureInPicture().catch(() => {
        setError('Picture-in-picture is not available for this stream.');
      });
    }
  }, []);

  const goFullscreen = useCallback((): void => {
    const video = videoRef.current;
    if (!video) return;
    void video.requestFullscreen?.().catch(() => undefined);
  }, []);

  const title = watch?.streamTitle ?? null;
  const name = watch?.displayName ?? watch?.slug ?? null;

  return (
    <div className="kd-watch">
      <div className="kd-watch-main">
        <div className="kd-watch-stage">
          {playbackUrl ? (
            // eslint-disable-next-line jsx-a11y/media-has-caption -- live stream, no track
            <video
              ref={videoRef}
              className="kd-watch-video"
              playsInline
              autoPlay
              onClick={() => {
                const video = videoRef.current;
                if (!video) return;
                if (video.paused) void video.play().catch(() => undefined);
                else video.pause();
              }}
            />
          ) : (
            <div className="kd-watch-empty">
              {watch?.slug
                ? `${watch.displayName ?? watch.slug} is offline.`
                : 'Pick a live channel to start watching.'}
            </div>
          )}
          {needsGesture && playbackUrl && (
            <button
              type="button"
              className="kd-btn kd-btn-primary kd-watch-gesture"
              onClick={() => {
                setNeedsGesture(false);
                setMuted(false);
                void videoRef.current?.play().catch(() => undefined);
              }}
            >
              Click to play
            </button>
          )}
        </div>

        <div className="kd-watch-bar">
          <button
            type="button"
            className="kd-btn kd-btn-sm"
            disabled={!playbackUrl}
            onClick={() => setMuted((m) => !m)}
          >
            {muted ? 'Unmute' : 'Mute'}
          </button>
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={volume}
            aria-label="Volume"
            className="kd-watch-volume"
            onChange={(e) => {
              setVolume(Number(e.target.value));
              setMuted(false);
            }}
          />
          <span className="kd-watch-latency" title="Seconds behind the live edge">
            {latencySec === null ? '—' : `${latencySec.toFixed(1)}s behind`}
          </span>
          <button
            type="button"
            className="kd-btn kd-btn-sm"
            disabled={!playbackUrl}
            onClick={jumpToLive}
          >
            Jump to live
          </button>
          <select
            className="kd-input kd-watch-quality"
            aria-label="Quality"
            value={levelIndex}
            disabled={levels.length === 0}
            onChange={(e) => {
              const next = Number(e.target.value);
              setLevelIndex(next);
              if (hlsRef.current) hlsRef.current.currentLevel = next;
            }}
          >
            <option value={-1}>Auto</option>
            {levels.map((level, index) => (
              <option key={`${level.height}-${level.bitrate}`} value={index}>
                {levelLabel(level)}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="kd-btn kd-btn-sm"
            disabled={!playbackUrl}
            onClick={togglePictureInPicture}
          >
            Pop out
          </button>
          <button
            type="button"
            className="kd-btn kd-btn-sm"
            disabled={!playbackUrl}
            onClick={goFullscreen}
          >
            Fullscreen
          </button>
          <button
            type="button"
            className="kd-btn kd-btn-sm"
            disabled={busy || !watch?.slug}
            onClick={() => {
              setError(null);
              void onRefresh().then((res) => {
                if (!res.ok) setError(res.error);
              });
            }}
          >
            Reload stream
          </button>
        </div>

        {(name ?? title) && (
          <div className="kd-watch-meta">
            <div className="kd-watch-name">{name}</div>
            {title && <div className="kd-muted kd-watch-title">{title}</div>}
            <div className="kd-muted kd-watch-sub">
              {watch?.category ?? 'No category'} · {formatViewers(watch?.viewerCount)} watching
            </div>
          </div>
        )}
        {(error ?? watch?.error) && <div className="kd-alert">{error ?? watch?.error}</div>}
      </div>

      <aside className="kd-watch-side">
        <form
          className="kd-watch-pick"
          onSubmit={(e) => {
            e.preventDefault();
            const slug = slugInput.trim();
            if (!slug) return;
            setSlugInput('');
            void startWatching(slug);
          }}
        >
          <input
            className="kd-input"
            placeholder="Channel name"
            value={slugInput}
            onChange={(e) => setSlugInput(e.target.value)}
          />
          <button type="submit" className="kd-btn kd-btn-sm" disabled={busy}>
            Watch
          </button>
        </form>
        <div className="kd-watch-side-title">Live now</div>
        <div className="kd-watch-list">
          {liveChannels.length === 0 && (
            <div className="kd-muted kd-watch-sub">
              No live channels yet. They appear once the app syncs your follows.
            </div>
          )}
          {liveChannels.map((channel) => (
            <button
              key={channel.slug}
              type="button"
              className={
                channel.slug === watch?.slug
                  ? 'kd-watch-channel kd-watch-channel-active'
                  : 'kd-watch-channel'
              }
              disabled={busy}
              onClick={() => void startWatching(channel.slug)}
            >
              <span className="kd-watch-channel-name">
                {channel.displayName ?? channel.slug}
              </span>
              <span className="kd-muted kd-watch-channel-sub">
                {channel.category ?? '—'} · {formatViewers(channel.viewerCount)}
              </span>
            </button>
          ))}
        </div>
        {watch?.slug && (
          <button
            type="button"
            className="kd-btn kd-btn-sm"
            disabled={busy}
            onClick={() => void startWatching(null)}
          >
            Stop watching
          </button>
        )}
      </aside>
    </div>
  );
}
