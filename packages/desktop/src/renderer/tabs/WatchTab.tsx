import Hls, { type Level } from 'hls.js';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import type { ChannelLiveInfo } from '@kick-tracker/core';
import type { DesktopStateSnapshot } from '../../shared/ipc.js';
import type { DesktopActionOutcome } from '../desktopView.js';
import { liveLatencySeconds, lowLatencyConfig } from '../player/lowLatency.js';
import { formatViewers } from '../channelList.js';
import { ChatPanel } from '../chat/ChatPanel.js';
import { useLiveChat } from '../chat/useLiveChat.js';
import { useRewards } from '../chat/useRewards.js';
import { useModeration } from '../chat/useModeration.js';
import { wantsModTools } from '../../shared/chatMod.js';
import { ChannelAbout, useChannelInfo } from '../components/ChannelAbout.js';
import { formatUptime } from '../../shared/channelInfo.js';
import type { ChatReplyTarget } from '../../shared/chat.js';
import { Icon } from '../components/Icon.js';
import { ChannelRail } from '../components/ChannelRail.js';
import { ChannelAvatar } from '../components/ChannelAvatar.js';
import { PlayerControls } from '../player/PlayerControls.js';
import { useChannelPictures } from '../useChannelPictures.js';

export interface WatchTabProps {
  snapshot: DesktopStateSnapshot;
  busy?: boolean;
  onWatch: (slug: string | null) => Promise<DesktopActionOutcome>;
  onRefresh: () => Promise<DesktopActionOutcome>;
  onSendChat?: (
    channelSlug: string,
    text: string,
    replyTo?: ChatReplyTarget,
  ) => Promise<DesktopActionOutcome>;
}

/** The controls fade out this long after the mouse last moved. */
const CONTROLS_HIDE_MS = 2_500;
const VOLUME_STEP = 0.05;

/** How much room the player gets. Theatre is the one people actually watch in. */
export type WatchLayout = 'default' | 'theatre';

const LAYOUT_STORAGE_KEY = 'kd.watch.layout';
const CHAT_STORAGE_KEY = 'kd.watch.chat';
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
  const stageRef = useRef<HTMLDivElement | null>(null);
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
  const [paused, setPaused] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [controlsAwake, setControlsAwake] = useState(false);
  const sleepTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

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

  const [chatShown, setChatShown] = useState(
    () => readStored(CHAT_STORAGE_KEY, ['shown', 'hidden'] as const, 'shown') === 'shown',
  );
  const toggleChat = useCallback((): void => {
    setChatShown((shown) => {
      store(CHAT_STORAGE_KEY, shown ? 'hidden' : 'shown');
      return !shown;
    });
  }, []);

  const watch = snapshot.status.watch;
  const playbackUrl = watch?.playbackUrl ?? null;
  const watchedSlug = watch?.slug ?? null;
  const chat = useLiveChat(watchedSlug);
  const info = useChannelInfo(watchedSlug, watch?.isLive === true);
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    setNowMs(Date.now());
    const timer = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [info]);
  const { roles, modTimeoutMinutes, activeKickAccountId } = snapshot.desktopConfig;
  const moderation = useModeration(watchedSlug, wantsModTools(roles), activeKickAccountId);
  const rewards = useRewards(watchedSlug, moderation.ask, activeKickAccountId);

  const liveChannels = useMemo<ChannelLiveInfo[]>(() => {
    const all = Object.values(snapshot.status.liveChannels ?? {});
    return all
      .filter((channel) => channel.isLive)
      .sort((a, b) => (b.viewerCount ?? 0) - (a.viewerCount ?? 0));
  }, [snapshot.status.liveChannels]);

  const pinnedSlugs = snapshot.appState.keeperConfig.priorityChannels;
  // Your own channels first, then whoever is live, in the order they are listed.
  const pictureSlugs = useMemo(
    () => [
      ...new Set(
        [...(watchedSlug ? [watchedSlug] : []), ...pinnedSlugs, ...liveChannels.map((c) => c.slug)].map(
          (slug) => slug.toLowerCase(),
        ),
      ),
    ],
    [watchedSlug, pinnedSlugs, liveChannels],
  );
  const pictures = useChannelPictures(pictureSlugs);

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
  }, [volume, muted, playbackUrl]);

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

  const togglePlay = useCallback((): void => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) void video.play().catch(() => setNeedsGesture(true));
    else video.pause();
  }, []);

  // The whole stage goes fullscreen, so the controls come along.
  const toggleFullscreen = useCallback((): void => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    else void stageRef.current?.requestFullscreen().catch(() => undefined);
  }, []);

  useEffect(() => {
    const onChange = (): void => setFullscreen(document.fullscreenElement !== null);
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  const wakeControls = useCallback((): void => {
    setControlsAwake(true);
    if (sleepTimer.current) clearTimeout(sleepTimer.current);
    sleepTimer.current = setTimeout(() => setControlsAwake(false), CONTROLS_HIDE_MS);
  }, []);

  useEffect(
    () => () => {
      if (sleepTimer.current) clearTimeout(sleepTimer.current);
    },
    [],
  );

  const changeVolume = useCallback((next: number): void => {
    const clamped = Math.min(1, Math.max(0, Math.round(next * 100) / 100));
    // Dragging to zero mutes, and keeps the old level for when sound comes back.
    setMuted(clamped === 0);
    if (clamped > 0) setVolume(clamped);
  }, []);

  const toggleMute = useCallback((): void => setMuted((m) => !m), []);

  const toggleLayout = useCallback((): void => {
    setLayout((current) => {
      const next: WatchLayout = current === 'theatre' ? 'default' : 'theatre';
      store(LAYOUT_STORAGE_KEY, next);
      return next;
    });
  }, []);

  const onStageKey = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    // The slider and the quality list keep their own keys, and Space presses a button.
    const target = event.target as HTMLElement;
    if (target.matches('input, select')) return;
    if (event.key === ' ' && target !== event.currentTarget) return;
    const level = muted ? 0 : volume;
    const actions: Record<string, () => void> = {
      ' ': togglePlay,
      k: togglePlay,
      m: toggleMute,
      t: toggleLayout,
      c: toggleChat,
      f: toggleFullscreen,
      ArrowUp: () => changeVolume(level + VOLUME_STEP),
      ArrowDown: () => changeVolume(level - VOLUME_STEP),
    };
    const action = actions[event.key.length === 1 ? event.key.toLowerCase() : event.key];
    if (!action) return;
    event.preventDefault();
    wakeControls();
    action();
  };

  const title = watch?.streamTitle ?? null;
  const name = watch?.displayName ?? watch?.slug ?? null;
  const theatre = layout === 'theatre';

  return (
    <div
      className={`kd-watch${theatre ? ' kd-watch-theatre' : ''}${chatShown ? '' : ' kd-watch-nochat'}`}
    >
      {!theatre && (
        <ChannelRail
          liveChannels={liveChannels}
          pinnedSlugs={pinnedSlugs}
          pictures={pictures}
          watchedSlug={watchedSlug}
          busy={busy}
          onPick={(slug) => void startWatching(slug)}
        />
      )}
      <div className="kd-watch-main">
        {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- player shortcuts */}
        <div
          ref={stageRef}
          className={[
            'kd-watch-stage',
            controlsAwake || paused || !playbackUrl ? 'is-awake' : '',
          ]
            .filter(Boolean)
            .join(' ')}
          role="region"
          aria-label="Player"
          tabIndex={0}
          onKeyDown={onStageKey}
          onMouseMove={wakeControls}
          onMouseLeave={() => setControlsAwake(false)}
        >
          {playbackUrl ? (
            // eslint-disable-next-line jsx-a11y/media-has-caption -- live stream, no track
            <video
              ref={videoRef}
              className="kd-watch-video"
              playsInline
              autoPlay
              onPlay={() => setPaused(false)}
              onPause={() => setPaused(true)}
              onClick={togglePlay}
              onDoubleClick={toggleFullscreen}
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
          <PlayerControls
            ready={Boolean(playbackUrl)}
            tuned={Boolean(watch?.slug)}
            paused={paused || !playbackUrl}
            muted={muted}
            volume={volume}
            latencySec={latencySec}
            theatre={theatre}
            fullscreen={fullscreen}
            busy={busy}
            onTogglePlay={togglePlay}
            onStop={() => {
              if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
              void startWatching(null);
            }}
            onToggleMute={toggleMute}
            onVolume={changeVolume}
            onJumpToLive={jumpToLive}
            onPopOut={togglePictureInPicture}
            onToggleTheatre={toggleLayout}
            onToggleFullscreen={toggleFullscreen}
            settings={
              <>
                <label className="kd-player-row">
                  <span>Quality</span>
                  <select
                    className="kd-input kd-watch-quality"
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
                </label>
                <label
                  className="kd-player-row"
                  title="Closer to live, but more likely to stop and load"
                >
                  <span>Low latency</span>
                  <input
                    type="checkbox"
                    checked={lowLatency}
                    onChange={(e) => {
                      setLowLatency(e.target.checked);
                      store(LOW_LATENCY_STORAGE_KEY, e.target.checked ? 'true' : 'false');
                    }}
                  />
                </label>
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
              </>
            }
          />
        </div>

        {name && (
          <div className="kd-watch-meta">
            <ChannelAvatar
              slug={watch?.slug ?? name}
              name={name}
              url={watchedSlug ? pictures[watchedSlug.toLowerCase()]?.avatarUrl : null}
            />
            <div className="kd-watch-meta-text">
              <div className="kd-watch-name">{name}</div>
              {title && <div className="kd-watch-title">{title}</div>}
              <div className="kd-muted kd-watch-sub">
                {[watch?.category ?? 'No category', info?.language, ...(info?.tags ?? [])]
                  .filter(Boolean)
                  .join(' · ')}
              </div>
            </div>
            <div className="kd-watch-meta-side">
              {watch?.isLive && (
                <span className="kd-watch-viewers">
                  {formatViewers(watch.viewerCount)} watching
                </span>
              )}
              {watch?.isLive && info?.startedAt != null && (
                <span className="kd-muted kd-watch-uptime">
                  Live for {formatUptime(info.startedAt, nowMs)}
                </span>
              )}
            </div>
          </div>
        )}

        {(error ?? watch?.error) && <div className="kd-alert">{error ?? watch?.error}</div>}

        {name && info && !theatre && <ChannelAbout name={name} info={info} />}
      </div>

      <aside className="kd-watch-side" aria-label="Chat">
        {!chatShown && (
          <button
            type="button"
            className="kd-chat-show"
            title="Show chat (C)"
            aria-label="Show chat"
            onClick={toggleChat}
          >
            <Icon name="left" />
            <span>Chat</span>
          </button>
        )}
        {/* Only hidden, so a half-written message and the chatter list carry on. */}
        <div className="kd-watch-chat" hidden={!chatShown}>
          <ChatPanel
            chat={chat}
            roles={roles}
            moderation={moderation}
            timeoutMinutes={modTimeoutMinutes}
            myUsername={snapshot.appState.profileProgress?.username ?? null}
            onHide={toggleChat}
            rewards={rewards}
            onSend={
              onSendChat && watchedSlug
                ? (text, replyTo) => onSendChat(watchedSlug, text, replyTo)
                : undefined
            }
          />
        </div>
      </aside>
    </div>
  );
}
