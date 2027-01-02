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
import {
  CHAT_COMMANDS,
  formatMinutes,
  parseChatCommand,
  type ChatModRequest,
  type UserRole,
  wantsModTools,
} from '../../shared/chatMod.js';
import { Icon, isIconName, type IconName } from '../components/Icon.js';
import type { DesktopActionOutcome } from '../desktopView.js';
import { ChatModesPanel } from './ChatModesPanel.js';
import { chatTime } from './chatTime.js';
import { ModLog } from './ModLog.js';
import { UserCard } from './UserCard.js';
import type { Moderation } from './useModeration.js';

/** Kick draws these itself and sends no artwork, so they get a small icon. */
const ROLE_BADGES: Record<string, { mark: IconName | string; color: string }> = {
  broadcaster: { mark: 'video', color: '#F43F5E' },
  moderator: { mark: 'sword', color: '#00C7FF' },
  vip: { mark: 'gem', color: '#F472B6' },
  og: { mark: 'OG', color: '#22D3EE' },
  founder: { mark: '1', color: '#FBBF24' },
  verified: { mark: 'check', color: '#53FC18' },
  staff: { mark: 'K', color: '#53FC18' },
  bot: { mark: 'B', color: '#A78BFA' },
  subscriber: { mark: 'star', color: '#53FC18' },
  sub_gifter: { mark: 'gift', color: '#34D399' },
};

function Badge({ badge }: { badge: ChatBadge }) {
  if (badge.url) {
    return <img className="kd-chat-badge" src={badge.url} alt={badge.label} title={badge.label} />;
  }
  const role = ROLE_BADGES[badge.id];
  const mark = role?.mark ?? badge.label.slice(0, 1).toUpperCase();
  return (
    <span
      className="kd-chat-badge kd-chat-badge-role"
      style={{ background: role?.color ?? '#A3A5A9' }}
      title={badge.label}
      role="img"
      aria-label={badge.label}
    >
      {isIconName(mark) ? <Icon name={mark} size={12} /> : mark}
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
  onUser?: (username: string) => void;
  /** Set when this line can be moderated. */
  onModerate?: (request: ChatModRequest) => void;
  timeoutMinutes?: readonly number[];
}

// Memoized: a busy chat re-renders several times a second, old lines never do.
export const ChatRow = memo(function ChatRow({
  line,
  style,
  emotes,
  removed,
  onUser,
  onModerate,
  timeoutMinutes = [],
}: ChatRowProps) {
  const parts = useMemo(() => parseChatMessage(line.text, emotes), [line.text, emotes]);
  return (
    <div className={`kd-chat-line${removed ? ' is-removed' : ''}`}>
      {line.replyTo && <div className="kd-muted kd-chat-reply">↪ replying to @{line.replyTo}</div>}
      <span className="kd-muted kd-chat-time">{chatTime(line.at)}</span>
      {line.badges.map((badge, i) => (
        <Badge key={`${badge.id}-${i}`} badge={badge} />
      ))}
      {style?.badge && <Badge badge={style.badge} />}
      <button
        type="button"
        className="kd-chat-name-btn kd-chat-name"
        style={nameStyle(line, style)}
        title={style?.paint?.name}
        onClick={() => onUser?.(line.sender)}
      >
        {line.sender}
      </button>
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
      {onModerate && (
        <span className="kd-chat-mod" role="group" aria-label={`Moderate ${line.sender}`}>
          {!removed && (
            <button
              type="button"
              className="kd-icon-btn"
              title="Delete message"
              aria-label="Delete message"
              onClick={() => onModerate({ type: 'delete', messageId: line.id })}
            >
              <Icon name="trash" />
            </button>
          )}
          {timeoutMinutes.map((minutes) => (
            <button
              key={minutes}
              type="button"
              className="kd-icon-btn"
              title={`Time out for ${formatMinutes(minutes)}`}
              onClick={() => onModerate({ type: 'timeout', username: line.sender, minutes })}
            >
              {formatMinutes(minutes)}
            </button>
          ))}
          <button
            type="button"
            className="kd-icon-btn kd-icon-btn-danger"
            title="Ban"
            aria-label={`Ban ${line.sender}`}
            onClick={() => onModerate({ type: 'ban', username: line.sender })}
          >
            <Icon name="ban" />
          </button>
        </span>
      )}
    </div>
  );
});

export interface ChatPanelProps {
  chat: ChatState;
  onSend?: (text: string) => Promise<DesktopActionOutcome>;
  roles?: readonly UserRole[];
  moderation?: Moderation;
  timeoutMinutes?: readonly number[];
  /** The signed-in account, whose own lines get no ban button. */
  myUsername?: string | null;
}

/** Kick refuses to moderate the streamer, and nobody bans themselves. */
function canActOn(line: ChatLine, myUsername: string | null): boolean {
  return (
    line.sender.toLowerCase() !== myUsername?.toLowerCase() &&
    !line.badges.some((badge) => badge.id === 'broadcaster')
  );
}

/** What to say once an action went through, and how to take it back. */
function describeDone(request: ChatModRequest): { text: string; undo?: ChatModRequest } | null {
  switch (request.type) {
    case 'ban':
      return {
        text: `Banned ${request.username}`,
        undo: { type: 'unban', username: request.username },
      };
    case 'timeout':
      return {
        text: `Timed out ${request.username} for ${formatMinutes(request.minutes)}`,
        undo: { type: 'unban', username: request.username },
      };
    case 'unban':
      return { text: `${request.username} can chat again` };
    case 'clear':
      return { text: 'Chat cleared' };
    default:
      return null;
  }
}

export function ChatPanel({
  chat,
  onSend,
  roles = [],
  moderation,
  timeoutMinutes = [],
  myUsername = null,
}: ChatPanelProps) {
  const logRef = useRef<HTMLDivElement | null>(null);
  /** Whether chat sticks to the newest line; off while reading back. */
  const followRef = useRef(true);
  const lastTopRef = useRef(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [paused, setPaused] = useState(false);
  /** Held still under a mod's mouse, so a button never slides onto someone else. */
  const [held, setHeld] = useState(false);
  const [input, setInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<'chat' | 'log'>('chat');
  const [modesOpen, setModesOpen] = useState(false);
  const [modBusy, setModBusy] = useState(false);
  const [cardUser, setCardUser] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [notice, setNotice] = useState<{ text: string; undo?: ChatModRequest } | null>(null);
  const [ownDeletes, setOwnDeletes] = useState<ReadonlySet<string>>(() => new Set());

  const showLog = wantsModTools(roles);
  const canModerate = showLog && moderation?.canModerate === true;
  const ask = moderation?.ask;

  const moderate = useCallback(
    async (request: ChatModRequest): Promise<void> => {
      if (!ask) return;
      setError(null);
      setNotice(null);
      setModBusy(true);
      const res = await ask(request);
      setModBusy(false);
      if (!res.ok) {
        setError(res.error ?? 'That did not work');
        return;
      }
      if (request.type === 'delete') {
        setOwnDeletes((current) => new Set([...current, `delete:${request.messageId}`]));
      }
      setNotice(describeDone(request));
      setRevision((n) => n + 1);
    },
    [ask],
  );
  const closeCard = useCallback(() => setCardUser(null), []);

  useEffect(() => {
    if (!notice) return undefined;
    const timer = setTimeout(() => setNotice(null), 8_000);
    return () => clearTimeout(timer);
  }, [notice]);

  const setFollow = useCallback((follow: boolean): void => {
    followRef.current = follow;
    setPaused(!follow);
  }, []);

  useEffect(() => {
    setFollow(true);
    setError(null);
    setNotice(null);
    setCardUser(null);
    setModesOpen(false);
    setView('chat');
    setOwnDeletes(new Set());
  }, [chat.slug, setFollow]);

  // Scroll the chat box alone. scrollIntoView would also move the page.
  useEffect(() => {
    const log = logRef.current;
    if (log && followRef.current && !held) log.scrollTop = log.scrollHeight;
  }, [chat.lines, chat.emotes, chat.styles, chat.slug, view, held]);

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
    if (!text || !chat.slug) return;
    const command = parseChatCommand(text);
    if (command) {
      if (command.kind === 'error') {
        setError(command.error);
        return;
      }
      if (command.kind === 'user') {
        setInput('');
        setCardUser(command.username);
        return;
      }
      if (!canModerate) {
        setError('You are not a mod in this chat');
        return;
      }
      setInput('');
      await moderate(command.request);
      return;
    }
    if (!onSend) return;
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
        {showLog ? (
          <div className="kd-chat-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={view === 'chat'}
              onClick={() => setView('chat')}
            >
              Chat
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={view === 'log'}
              onClick={() => setView('log')}
            >
              Mod log
              {chat.log.length > 0 && <span className="kd-muted">{chat.log.length}</span>}
            </button>
            {canModerate && chat.modes && (
              <button
                type="button"
                aria-expanded={modesOpen}
                onClick={() => setModesOpen((open) => !open)}
              >
                Modes
              </button>
            )}
          </div>
        ) : (
          <strong>Chat</strong>
        )}
        {chat.slug && (
          <span className="kd-muted kd-chat-status">
            {held && view === 'chat'
              ? 'Paused'
              : chat.status === 'live'
              ? 'Live'
              : chat.status === 'polling'
                ? 'Reconnecting…'
                : 'Connecting…'}
          </span>
        )}
      </div>
      {modesOpen && canModerate && chat.modes && (
        <ChatModesPanel
          modes={chat.modes}
          busy={modBusy}
          onChange={(patch) => void moderate({ type: 'modes', patch })}
        />
      )}
      <div className="kd-chat-body">
        {cardUser && ask && (
          <UserCard
            key={cardUser}
            username={cardUser}
            lines={chat.lines.filter((l) => l.sender.toLowerCase() === cardUser.toLowerCase())}
            canModerate={canModerate}
            timeoutMinutes={timeoutMinutes}
            revision={revision}
            ask={ask}
            onAction={(request) => void moderate(request)}
            onClose={closeCard}
          />
        )}
        {view === 'log' && (
          <ModLog entries={chat.log} ownDeletes={ownDeletes} onUser={setCardUser} />
        )}
        <div
          ref={logRef}
          className="kd-chat-log"
          hidden={view === 'log'}
          onScroll={handleScroll}
          onMouseEnter={() => setHeld(canModerate)}
          onMouseLeave={() => setHeld(false)}
        >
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
                onUser={setCardUser}
                onModerate={
                  canModerate && canActOn(line, myUsername) ? moderate : undefined
                }
                timeoutMinutes={timeoutMinutes}
              />
            ))
          )}
        </div>
        {paused && view === 'chat' && (
          <button
            type="button"
            className="kd-btn kd-btn-sm kd-chat-resume"
            onClick={() => {
              const log = logRef.current;
              if (log) log.scrollTop = log.scrollHeight;
              setFollow(true);
            }}
          >
            <Icon name="down" /> Newest messages
          </button>
        )}
      </div>
      {error && (
        <div className="kd-alert kd-chat-error" role="alert">
          {error}
        </div>
      )}
      {notice && (
        <div className="kd-chat-notice" role="status">
          <span>{notice.text}</span>
          {notice.undo && (
            <button
              type="button"
              className="kd-btn kd-btn-sm"
              onClick={() => notice.undo && void moderate(notice.undo)}
            >
              Undo
            </button>
          )}
        </div>
      )}
      {canModerate && /^\/\S*$/.test(input) && (
        <ul className="kd-chat-commands">
          {CHAT_COMMANDS.filter((c) => c.usage.startsWith(input.toLowerCase())).map((c) => (
            <li key={c.usage}>
              <button
                type="button"
                onClick={() => {
                  setInput(`${c.usage.split(' ')[0]} `);
                  inputRef.current?.focus();
                }}
              >
                <code>{c.usage}</code>
                <span className="kd-muted">{c.does}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <form
        className="kd-chat-send"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <input
          ref={inputRef}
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
