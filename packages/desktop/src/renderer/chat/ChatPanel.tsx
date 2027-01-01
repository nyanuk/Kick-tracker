import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import {
  parseChatMessage,
  readableNameColor,
  type ChatBadge,
  type ChatLine,
  type ChatState,
  type ChatterStyle,
  type SevenTvEmote,
} from '../../shared/chat.js';
import type { DesktopActionOutcome } from '../desktopView.js';

/** Kick draws these itself and sends no artwork, so they get a small glyph. */
const ROLE_GLYPHS: Record<string, { glyph: string; color: string }> = {
  broadcaster: { glyph: '●', color: '#F43F5E' },
  moderator: { glyph: '⚔', color: '#00C7FF' },
  vip: { glyph: '◆', color: '#F472B6' },
  og: { glyph: 'OG', color: '#22D3EE' },
  founder: { glyph: '1', color: '#FBBF24' },
  verified: { glyph: '✓', color: '#53FC18' },
  staff: { glyph: 'K', color: '#53FC18' },
  bot: { glyph: 'B', color: '#A78BFA' },
  subscriber: { glyph: '★', color: '#53FC18' },
  sub_gifter: { glyph: '✚', color: '#34D399' },
};

function Badge({ badge }: { badge: ChatBadge }) {
  if (badge.url) {
    return <img className="kd-chat-badge" src={badge.url} alt={badge.label} title={badge.label} />;
  }
  const role = ROLE_GLYPHS[badge.id];
  return (
    <span
      className="kd-chat-badge kd-chat-badge-role"
      style={{ background: role?.color ?? '#9CA3AF' }}
      title={badge.label}
      role="img"
      aria-label={badge.label}
    >
      {role?.glyph ?? badge.label.slice(0, 1).toUpperCase()}
    </span>
  );
}

function nameStyle(line: ChatLine, style: ChatterStyle | undefined): CSSProperties {
  const color = readableNameColor(line.color);
  if (!style?.paint) return { color };
  return {
    // Shows through wherever the paint itself is transparent.
    backgroundColor: color,
    backgroundImage: style.paint.background,
    backgroundSize: '100% 100%',
    backgroundClip: 'text',
    WebkitBackgroundClip: 'text',
    color: 'transparent',
    ...(style.paint.filter ? { filter: style.paint.filter } : {}),
  };
}

interface ChatRowProps {
  line: ChatLine;
  style: ChatterStyle | undefined;
  emotes: Record<string, SevenTvEmote>;
  removed: boolean;
}

function chatTime(at: number): string {
  const d = new Date(at);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

// Memoized: a busy chat re-renders several times a second, old lines never do.
export const ChatRow = memo(function ChatRow({ line, style, emotes, removed }: ChatRowProps) {
  const parts = useMemo(() => parseChatMessage(line.text, emotes), [line.text, emotes]);
  return (
    <div className={`kd-chat-line${removed ? ' is-removed' : ''}`}>
      {line.replyTo && <div className="kd-muted kd-chat-reply">↪ replying to @{line.replyTo}</div>}
      <span className="kd-muted kd-chat-time">{chatTime(line.at)}</span>
      {line.badges.map((badge, i) => (
        <Badge key={`${badge.id}-${i}`} badge={badge} />
      ))}
      {style?.badge && <Badge badge={style.badge} />}
      <span className="kd-chat-name" style={nameStyle(line, style)} title={style?.paint?.name}>
        {line.sender}
      </span>
      <span className="kd-muted">: </span>
      <span className="kd-chat-text">
        {parts.map((part, i) => {
          if (part.kind === 'text') return <span key={i}>{part.text}</span>;
          if (part.kind === 'mention') {
            return (
              <strong key={i} className="kd-chat-mention">
                {part.text}
              </strong>
            );
          }
          return (
            <span
              key={i}
              className="kd-chat-emote"
              title={[part.name, ...part.overlays.map((o) => o.name)].join(' + ')}
            >
              <img src={part.url} alt={part.name} />
              {part.overlays.map((overlay, j) => (
                <img key={j} className="kd-chat-overlay" src={overlay.url} alt={overlay.name} />
              ))}
            </span>
          );
        })}
      </span>
      {removed && <span className="kd-muted kd-chat-removed-tag"> (removed)</span>}
    </div>
  );
});

export interface ChatPanelProps {
  chat: ChatState;
  onSend?: (text: string) => Promise<DesktopActionOutcome>;
}

export function ChatPanel({ chat, onSend }: ChatPanelProps) {
  const logRef = useRef<HTMLDivElement | null>(null);
  /** Whether chat sticks to the newest line; off while reading back. */
  const followRef = useRef(true);
  const lastTopRef = useRef(0);
  const [paused, setPaused] = useState(false);
  const [input, setInput] = useState('');
  const [error, setError] = useState<string | null>(null);

  const setFollow = useCallback((follow: boolean): void => {
    followRef.current = follow;
    setPaused(!follow);
  }, []);

  useEffect(() => {
    setFollow(true);
    setError(null);
  }, [chat.slug, setFollow]);

  // Scroll the chat box alone. scrollIntoView would also move the page.
  useEffect(() => {
    const log = logRef.current;
    if (log && followRef.current) log.scrollTop = log.scrollHeight;
  }, [chat.lines, chat.emotes, chat.styles, chat.slug]);

  const handleScroll = useCallback((): void => {
    const log = logRef.current;
    if (!log) return;
    const gap = log.scrollHeight - log.scrollTop - log.clientHeight;
    if (log.scrollTop < lastTopRef.current && gap > 2) setFollow(false);
    else if (gap < 40) setFollow(true);
    lastTopRef.current = log.scrollTop;
  }, [setFollow]);

  const send = async (): Promise<void> => {
    const text = input.trim();
    if (!text || !chat.slug || !onSend) return;
    setInput('');
    setError(null);
    setFollow(true);
    const res = await onSend(text);
    if (!res.ok) {
      setError(res.error);
      // Give the text back rather than losing it, unless they typed on.
      setInput((current) => current || text);
    }
  };

  return (
    <div className="kd-chat">
      <div className="kd-chat-head">
        <strong>Chat</strong>
        {chat.slug && (
          <span className="kd-muted kd-chat-status">
            {chat.status === 'live'
              ? 'Live'
              : chat.status === 'polling'
                ? 'Reconnecting…'
                : 'Connecting…'}
          </span>
        )}
      </div>
      <div className="kd-chat-body">
        <div ref={logRef} className="kd-chat-log" onScroll={handleScroll}>
          {chat.lines.length === 0 ? (
            <div className="kd-muted kd-watch-note">
              {chat.slug ? 'Loading chat…' : 'Pick a channel to load its chat.'}
            </div>
          ) : (
            chat.lines.map((line) => (
              <ChatRow
                key={line.id}
                line={line}
                style={line.senderId === null ? undefined : chat.styles[line.senderId]}
                emotes={chat.emotes}
                removed={chat.removed.has(line.id)}
              />
            ))
          )}
        </div>
        {paused && (
          <button
            type="button"
            className="kd-btn kd-btn-sm kd-chat-resume"
            onClick={() => {
              const log = logRef.current;
              if (log) log.scrollTop = log.scrollHeight;
              setFollow(true);
            }}
          >
            ↓ Newest messages
          </button>
        )}
      </div>
      {error && <div className="kd-alert kd-chat-error">{error}</div>}
      <form
        className="kd-chat-send"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <input
          className="kd-input"
          placeholder="Send a message"
          aria-label="Chat message"
          value={input}
          disabled={!onSend || !chat.slug}
          onChange={(e) => setInput(e.target.value)}
        />
        <button
          type="submit"
          className="kd-btn kd-btn-primary kd-btn-sm"
          disabled={!onSend || !chat.slug || input.trim().length === 0}
        >
          Chat
        </button>
      </form>
    </div>
  );
}
