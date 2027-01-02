import Hls, { type Level } from 'hls.js';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChannelLiveInfo } from '@kick-tracker/core';
import type { DesktopStateSnapshot } from '../../shared/ipc.js';
import type { DesktopActionOutcome } from '../desktopView.js';
import { liveLatencySeconds, lowLatencyConfig } from '../player/lowLatency.js';
import { formatViewers } from '../channelList.js';
import { ChatPanel } from '../chat/ChatPanel.js';
import { useLiveChat } from '../chat/useLiveChat.js';
import { useModeration } from '../chat/useModeration.js';
import { wantsModTools } from '../../shared/chatMod.js';
import { ChannelRail } from '../components/ChannelRail.js';

export interface WatchTabProps {
  snapshot: DesktopStateSnapshot;
  busy?: boolean;
  onWatch: (slug: string | null) => Promise<DesktopActionOutcome>;
  onRefresh: () => Promise<DesktopActionOutcome>;
  onSendChat?: (channelSlug: string, text: string) => Promise<DesktopActionOutcome>;
}

/** How much room the player gets. Theatre is the one people actually watch in. */
export type WatchLayout = 'default' | 'theatre';

const LAYOUT_STORAGE_KEY = 'kd.watch.layout';
const VOLUME_STORAGE_KEY = 'kd.watch.volume';
const MUTED_STORAGE_KEY = 'kd.watch.muted';
const LOW_LATENCY_STORAGE_KEY = 'kd.watch.lowLatency';

function readStored<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try {
    const saved = window.localStorage.getItem(key);
    return allowed.includes(saved as T) ? (saved as T) : fallback;
  } catch {
    return fallback;
  }
}

/** Last volume the player was left at, 0..1. */
export function readStoredVolume(raw: string | null): number | null {
  if (raw === null) return null;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0 || value > 1) return null;
  return value;
}

function store(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Private mode or a wiped profile: the layout just won't be remembered.
  }
}

function levelLabel(level: Level): string {
  const height = level.height || 0;
  const fps = level.frameRate ? Math.round(level.frameRate) : 0;
  if (!height) return `${Math.round(level.bitrate / 1000)} kbps`;
  return fps > 30 ? `${height}p${fps}` : `${height}p`;
}

/**
 * The watch screen, laid out like kick.com: channels on the left, an in-app
 * player pulling the channel's IVS playlist directly, and live chat on the right.
 */
export function WatchTab({
  snapshot,
  busy,
  onWatch,
  onRefresh,
  onSendChat,
}: WatchTabProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [latencySec, setLatencySec] = useState<number | null>(null);
  const [levels, setLevels] = useState<Level[]>([]);
  const [levelIndex, setLevelIndex] = useState(-1);
  const [volume, setVolume] = useState(() => {
    try {
      return readStoredVolume(window.localStorage.getItem(VOLUME_STORAGE_KEY)) ?? 1;
    } catch {
      return 1;
    }
  });
  const [muted, setMuted] = useState(() => {
    try {
      return window.localStorage.getItem(MUTED_STORAGE_KEY) === 'true';
    } catch {
      return false;
    }
  });
  const [needsGesture, setNeedsGesture] = useState(false);

  const [lowLatency, setLowLatency] = useState(() => {
    try {
      return window.localStorage.getItem(LOW_LATENCY_STORAGE_KEY) !== 'false';
    } catch {
      return true;
    }
  });
  const [layout, setLayout] = useState<WatchLayout>(() =>
    readStored(LAYOUT_STORAGE_KEY, ['default', 'theatre'] as const, 'default'),
  );

  const watch = snapshot.status.watch;
  const playbackUrl = watch?.playbackUrl ?? null;
  const watchedSlug = watch?.slug ?? null;
  const chat = useLiveChat(watchedSlug);
  const { roles, modTimeoutMinutes, activeKickAccountId } = snapshot.desktopConfig;
  const moderation = useModeration(watchedSlug, wantsModTools(roles), activeKickAccountId);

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

    const hls = new Hls(lowLatencyConfig(lowLatency));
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
  }, [playbackUrl, lowLatency]);

  // How far behind the broadcast we actually are, read off the segment stamps.
  useEffect(() => {
    if (!playbackUrl) return undefined;
    const timer = setInterval(() => {
      const hls = hlsRef.current;
      if (!hls) return;
      setLatencySec(liveLatencySeconds(hls.playingDate ?? null, Date.now()));
    }, 1_000);
    return () => clearInterval(timer);
  }, [playbackUrl]);

  useEffect(() => {
    const video = videoRef.current;
    if (video) {
      video.volume = volume;
      video.muted = muted;
    }
    // Remembered, so the next stream starts where this one was left.
    store(VOLUME_STORAGE_KEY, String(volume));
    store(MUTED_STORAGE_KEY, muted ? 'true' : 'false');
  }, [volume, muted]);

  /**
   * Snap straight to the live edge.
   *
   * The end of the buffer is the newest frame we actually hold, so seeking
   * there lands on live in one step. hls.liveSyncPosition is only the target
   * hls.js is drifting toward, and seeking to it leaves the catch-up rate
   * running, which is the fast-forward you hear instead of a jump.
   */
  const jumpToLive = useCallback((): void => {
    const hls = hlsRef.current;
    const video = videoRef.current;
    if (!video) return;
    const buffered = video.buffered;
    const bufferEnd = buffered.length > 0 ? buffered.end(buffered.length - 1) : null;
    const target = bufferEnd ?? hls?.liveSyncPosition ?? null;
    if (typeof target === 'number' && Number.isFinite(target)) {
      // A hair short of the very end: seeking onto the boundary itself stalls.
      video.currentTime = Math.max(0, target - 0.25);
    }
    // Cancel any catch-up still in progress so playback resumes at normal speed.
    video.playbackRate = 1;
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

  const toggleLayout = useCallback((): void => {
    setLayout((current) => {
      const next: WatchLayout = current === 'theatre' ? 'default' : 'theatre';
      store(LAYOUT_STORAGE_KEY, next);
      return next;
    });
  }, []);

  const title = watch?.streamTitle ?? null;
  const name = watch?.displayName ?? watch?.slug ?? null;
  const theatre = layout === 'theatre';

  return (
    <div className={`kd-watch${theatre ? ' kd-watch-theatre' : ''}`}>
      {!theatre && (
        <ChannelRail
          liveChannels={liveChannels}
          pinnedSlugs={snapshot.appState.keeperConfig.priorityChannels}
          watchedSlug={watchedSlug}
          busy={busy}
          onPick={(slug) => void startWatching(slug)}
        />
      )}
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

        {name && (
          <div className="kd-watch-meta">
            <div className="kd-watch-meta-text">
              <div className="kd-watch-name">{name}</div>
              {title && <div className="kd-watch-title">{title}</div>}
              <div className="kd-muted kd-watch-sub">{watch?.category ?? 'No category'}</div>
            </div>
            <div className="kd-watch-meta-side">
              {watch?.isLive && (
                <span className="kd-watch-viewers">
                  {formatViewers(watch.viewerCount)} watching
                </span>
              )}
              <button
                type="button"
                className="kd-btn kd-btn-sm"
                disabled={busy}
                onClick={() => void startWatching(null)}
              >
                Stop watching
              </button>
            </div>
          </div>
        )}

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
          <span className="kd-watch-latency" title="Seconds behind the live broadcast">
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
          <button
            type="button"
            className={`kd-btn kd-btn-sm${lowLatency ? ' kd-btn-primary' : ''}`}
            title="Chase the live edge. Closer to live, but more likely to rebuffer."
            onClick={() =>
              setLowLatency((on) => {
                const next = !on;
                store(LOW_LATENCY_STORAGE_KEY, next ? 'true' : 'false');
                return next;
              })
            }
          >
            Low latency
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
            className={`kd-btn kd-btn-sm${theatre ? ' kd-btn-primary' : ''}`}
            title="Give the player the whole window"
            onClick={toggleLayout}
          >
            Theatre
          </button>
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

        {(error ?? watch?.error) && <div className="kd-alert">{error ?? watch?.error}</div>}
      </div>

      <aside className="kd-watch-side" aria-label="Chat">
        <ChatPanel
          chat={chat}
          roles={roles}
          moderation={moderation}
          timeoutMinutes={modTimeoutMinutes}
          myUsername={snapshot.appState.profileProgress?.username ?? null}
          onSend={
            onSendChat && watchedSlug ? (text) => onSendChat(watchedSlug, text) : undefined
          }
        />
      </aside>
    </div>
  );
}
