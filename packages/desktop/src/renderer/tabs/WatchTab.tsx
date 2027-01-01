import Hls, { type Level } from 'hls.js';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChannelLiveInfo } from '@kick-tracker/core';
import type { DesktopStateSnapshot, WatchChatLine } from '../../shared/ipc.js';
import type { DesktopActionOutcome } from '../desktopView.js';
import {
  emoteUrl,
  liveLatencySeconds,
  lowLatencyConfig,
  parseChatTokens,
} from '../player/lowLatency.js';

export interface WatchTabProps {
  snapshot: DesktopStateSnapshot;
  busy?: boolean;
  onWatch: (slug: string | null) => Promise<DesktopActionOutcome>;
  onRefresh: () => Promise<DesktopActionOutcome>;
  onPollChat?: () => Promise<DesktopActionOutcome>;
  onSendChat?: (channelSlug: string, text: string) => Promise<DesktopActionOutcome>;
}

/** How much room the player gets. Theatre is the one people actually watch in. */
export type WatchLayout = 'default' | 'theatre';

/** Which panel the side rail is showing. */
type SidePanel = 'chat' | 'browse';

const LAYOUT_STORAGE_KEY = 'kd.watch.layout';
const PANEL_STORAGE_KEY = 'kd.watch.panel';
const VOLUME_STORAGE_KEY = 'kd.watch.volume';
const MUTED_STORAGE_KEY = 'kd.watch.muted';
const LOW_LATENCY_STORAGE_KEY = 'kd.watch.lowLatency';

/** How often the chat panel asks the main process for new lines. */
const CHAT_POLL_MS = 2_000;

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

function chatTime(at: number): string {
  const d = new Date(at);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export interface CategoryGroup {
  category: string;
  channels: ChannelLiveInfo[];
  viewers: number;
}

/**
 * Group the live channels we know about by what they are streaming.
 *
 * Busiest category first, and busiest channel first inside each, so the list
 * reads the way a browse page does rather than in lookup order.
 */
export function groupByCategory(channels: readonly ChannelLiveInfo[]): CategoryGroup[] {
  const groups = new Map<string, ChannelLiveInfo[]>();
  for (const channel of channels) {
    const key = channel.category?.trim() || 'Uncategorised';
    const list = groups.get(key);
    if (list) list.push(channel);
    else groups.set(key, [channel]);
  }
  return [...groups.entries()]
    .map(([category, list]) => ({
      category,
      channels: list.slice().sort((a, b) => (b.viewerCount ?? 0) - (a.viewerCount ?? 0)),
      viewers: list.reduce((sum, c) => sum + (c.viewerCount ?? 0), 0),
    }))
    .sort((a, b) => b.viewers - a.viewers || a.category.localeCompare(b.category));
}

/**
 * The watch screen: an in-app player pulling the channel's IVS playlist
 * directly, with chat, the live channels you follow, and a category browser
 * in the rail beside it.
 */
export function WatchTab({
  snapshot,
  busy,
  onWatch,
  onRefresh,
  onSendChat,
  onPollChat,
}: WatchTabProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const chatLogRef = useRef<HTMLDivElement | null>(null);
  /** Whether chat sticks to the newest line; off while reading back. */
  const followChatRef = useRef(true);
  const lastChatTopRef = useRef(0);
  const [slugInput, setSlugInput] = useState('');
  const [chatInput, setChatInput] = useState('');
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
  // Chat is useless until a channel is picked, so start on the channel list.
  const [panel, setPanel] = useState<SidePanel>(() =>
    readStored(
      PANEL_STORAGE_KEY,
      ['chat', 'browse'] as const,
      snapshot.status.watch?.slug ? 'chat' : 'browse',
    ),
  );

  const watch = snapshot.status.watch;
  const playbackUrl = watch?.playbackUrl ?? null;
  const messages: readonly WatchChatLine[] = watch?.chat ?? [];
  const watchedSlug = watch?.slug ?? null;

  const liveChannels = useMemo<ChannelLiveInfo[]>(() => {
    const all = Object.values(snapshot.status.liveChannels ?? {});
    return all
      .filter((channel) => channel.isLive)
      .sort((a, b) => (b.viewerCount ?? 0) - (a.viewerCount ?? 0));
  }, [snapshot.status.liveChannels]);

  const categories = useMemo(() => groupByCategory(liveChannels), [liveChannels]);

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

  // The parent passes a new callback on every render. Kept in a ref so that
  // doesn't restart the poll: each poll re-renders, so it would never pause.
  const pollChatRef = useRef(onPollChat);
  useEffect(() => {
    pollChatRef.current = onPollChat;
  }, [onPollChat]);
  const canPollChat = Boolean(onPollChat);

  // Poll chat only while its panel is open, so a hidden panel costs nothing.
  useEffect(() => {
    if (panel !== 'chat' || !watchedSlug || !canPollChat) return undefined;
    let stopped = false;
    const tick = (): void => {
      if (!stopped) void pollChatRef.current?.();
    };
    tick();
    const timer = setInterval(tick, CHAT_POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [panel, watchedSlug, canPollChat]);

  // A different channel, or chat reopened, starts at the newest message.
  useEffect(() => {
    followChatRef.current = true;
  }, [panel, watchedSlug]);

  // Follow the newest message by scrolling the chat box alone. scrollIntoView
  // would also scroll the page, yanking it back on every chat poll.
  useEffect(() => {
    const log = chatLogRef.current;
    if (panel !== 'chat' || !log || !followChatRef.current) return;
    log.scrollTop = log.scrollHeight;
  }, [messages, panel, watchedSlug]);

  const handleChatScroll = useCallback((): void => {
    const log = chatLogRef.current;
    if (!log) return;
    const gap = log.scrollHeight - log.scrollTop - log.clientHeight;
    if (log.scrollTop < lastChatTopRef.current && gap > 2) followChatRef.current = false;
    else if (gap < 40) followChatRef.current = true;
    lastChatTopRef.current = log.scrollTop;
  }, []);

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

  const choosePanel = useCallback((next: SidePanel): void => {
    setPanel(next);
    store(PANEL_STORAGE_KEY, next);
  }, []);

  const sendChat = useCallback(async (): Promise<void> => {
    const text = chatInput.trim();
    if (!text || !watchedSlug || !onSendChat) return;
    setChatInput('');
    const res = await onSendChat(watchedSlug, text);
    if (!res.ok) setError(res.error);
  }, [chatInput, onSendChat, watchedSlug]);

  const title = watch?.streamTitle ?? null;
  const name = watch?.displayName ?? watch?.slug ?? null;
  const theatre = layout === 'theatre';

  const channelButton = (channel: ChannelLiveInfo) => (
    <button
      key={channel.slug}
      type="button"
      className={`kd-watch-channel${channel.slug === watchedSlug ? ' is-active' : ''}`}
      disabled={busy}
      onClick={() => void startWatching(channel.slug)}
    >
      <span className="kd-watch-channel-name">{channel.displayName ?? channel.slug}</span>
      <span className="kd-muted kd-watch-channel-sub">
        {channel.category ?? 'No category'} · {formatViewers(channel.viewerCount)}
      </span>
    </button>
  );

  return (
    <div className={`kd-watch${theatre ? ' kd-watch-theatre' : ''}`}>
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
        <div className="kd-watch-panels" role="tablist" aria-label="Watch panels">
          {(['chat', 'browse'] as const).map((id) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={panel === id}
              className={`kd-watch-panel-tab${panel === id ? ' is-active' : ''}`}
              onClick={() => choosePanel(id)}
            >
              {id === 'chat' ? 'Chat' : 'Browse'}
            </button>
          ))}
        </div>

        {panel === 'chat' && (
          <div className="kd-watch-chat">
            <div ref={chatLogRef} className="kd-watch-chat-log" onScroll={handleChatScroll}>
              {messages.length === 0 ? (
                <div className="kd-muted kd-watch-chat-empty">
                  {watchedSlug
                    ? 'Loading chat…'
                    : 'Pick a channel to load its chat.'}
                </div>
              ) : (
                messages.map((message) => (
                  <div key={message.id} className="kd-watch-chat-line">
                    <span className="kd-muted kd-watch-chat-time">{chatTime(message.at)}</span>
                    <span className="kd-watch-chat-user">{message.sender}</span>
                    <span className="kd-watch-chat-text">
                      {parseChatTokens(message.text).map((token, i) =>
                        token.kind === 'text' ? (
                          <span key={i}>{token.text}</span>
                        ) : (
                          <img
                            key={i}
                            className="kd-watch-emote"
                            src={emoteUrl(token.id)}
                            alt={token.name}
                            title={token.name}
                          />
                        ),
                      )}
                    </span>
                  </div>
                ))
              )}
            </div>
            <form
              className="kd-watch-chat-send"
              onSubmit={(e) => {
                e.preventDefault();
                void sendChat();
              }}
            >
              <input
                className="kd-input"
                placeholder={onSendChat ? 'Send a message' : 'Sign in to chat'}
                value={chatInput}
                disabled={!onSendChat || !watchedSlug}
                onChange={(e) => setChatInput(e.target.value)}
              />
              <button
                type="submit"
                className="kd-btn kd-btn-sm"
                disabled={!onSendChat || !watchedSlug || chatInput.trim().length === 0}
              >
                Send
              </button>
            </form>
          </div>
        )}

        {panel === 'browse' && (
          <>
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
            <div className="kd-watch-list">
              {categories.length === 0 ? (
                <div className="kd-muted kd-watch-chat-empty">
                  Nothing live yet — channels fill in as they are scanned.
                </div>
              ) : (
                categories.map((group) => (
                  <div key={group.category} className="kd-watch-cat">
                    <div className="kd-watch-cat-head">
                      <span className="kd-watch-cat-name">{group.category}</span>
                      <span className="kd-muted kd-watch-cat-count">
                        {group.channels.length} · {formatViewers(group.viewers)}
                      </span>
                    </div>
                    <div className="kd-watch-cat-body">{group.channels.map(channelButton)}</div>
                  </div>
                ))
              )}
            </div>
          </>
        )}

        {watchedSlug && (
          <button
            type="button"
            className="kd-btn kd-btn-sm kd-watch-stop"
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
