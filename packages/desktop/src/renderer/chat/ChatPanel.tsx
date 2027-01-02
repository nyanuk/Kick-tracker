import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import {
  plainChatText,
  readableNameColor,
  type ChatBadge,
  type ChatLine,
  type ChatReplyTarget,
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
import {
  completeWord,
  encodePickedEmotes,
  insertCompletion,
  pingsUser,
  wordAtCaret,
  type Completion,
} from '../../shared/chatComplete.js';
import { Icon, isIconName, type IconName } from '../components/Icon.js';
import type { DesktopActionOutcome } from '../desktopView.js';
import { ChatModesPanel } from './ChatModesPanel.js';
import { ChatterList } from './ChatterList.js';
import { useChatters } from './chatters.js';
import { chatTime } from './chatTime.js';
import { MessageMenu } from './MessageMenu.js';
import { MessageText } from './MessageText.js';
import { ModLog } from './ModLog.js';
import { PinnedMessage } from './PinnedMessage.js';
import { RewardsPanel } from './RewardsPanel.js';
import type { Rewards } from './useRewards.js';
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
  /** It mentions or answers the signed-in account. */
  pinged?: boolean;
  onMenu?: (line: ChatLine, x: number, y: number) => void;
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
  pinged = false,
  onMenu,
  onUser,
  onModerate,
  timeoutMinutes = [],
}: ChatRowProps) {
  if (line.event?.kind === 'notice') {
    return (
      <div className="kd-chat-line kd-muted">
        <span className="kd-chat-time">{chatTime(line.at)}</span>
        {line.text}
      </div>
    );
  }
  if (line.event) {
    return (
      <div
        className="kd-chat-line kd-chat-redeem"
        style={{
          borderLeftColor: (line.event.kind === 'redeem' && line.event.color) || '#A3A5A9',
        }}
      >
        <div>
          <span className="kd-muted kd-chat-time">{chatTime(line.at)}</span>
          <button
            type="button"
            className="kd-chat-name-btn kd-chat-name"
            onClick={() => onUser?.(line.sender)}
          >
            {line.sender}
          </button>{' '}
          {line.event.kind === 'raid' ? (
            <>
              raided with{' '}
              <strong>
                {line.event.viewers.toLocaleString('en-US')}{' '}
                {line.event.viewers === 1 ? 'viewer' : 'viewers'}
              </strong>
            </>
          ) : (
            <>
              claimed <strong>{line.event.title}</strong>
            </>
          )}
        </div>
        {line.text && <MessageText text={line.text} emotes={emotes} />}
      </div>
    );
  }
  return (
    <div
      className={`kd-chat-line${removed ? ' is-removed' : ''}${pinged ? ' is-ping' : ''}`}
      onContextMenu={(e) => {
        if (!onMenu) return;
        e.preventDefault();
        onMenu(line, e.clientX, e.clientY);
      }}
    >
      {line.replyTo && (
        <div
          className="kd-muted kd-chat-reply"
          title={line.replyText && plainChatText(line.replyText)}
        >
          Replying to <span>@{line.replyTo}</span>
          {line.replyText && `: ${plainChatText(line.replyText)}`}
        </div>
      )}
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
      <MessageText text={line.text} emotes={emotes} />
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
  onSend?: (text: string, replyTo?: ChatReplyTarget) => Promise<DesktopActionOutcome>;
  roles?: readonly UserRole[];
  moderation?: Moderation;
  timeoutMinutes?: readonly number[];
  onHide?: () => void;
  rewards?: Rewards;
  /** The signed-in account, whose own lines get no ban button. */
  myUsername?: string | null;
}

/** How many suggestions fit above the box. */
const MAX_SUGGESTIONS = 8;

/** The list above the box. `index` is the one in the box now, or -1 before Tab. */
interface Completing {
  items: Completion[];
  index: number;
  start: number;
  end: number;
  /** What was typed, to put back with Escape. */
  typed: string;
}

/** Kick refuses to moderate the streamer, and nobody bans themselves. */
function canActOn(line: ChatLine, myUsername: string | null): boolean {
  return (
    !line.event &&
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
  onHide,
  rewards,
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
  const [view, setView] = useState<'chat' | 'log' | 'chatters'>('chat');
  const [modesOpen, setModesOpen] = useState(false);
  const [modBusy, setModBusy] = useState(false);
  const [cardUser, setCardUser] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [notice, setNotice] = useState<{ text: string; undo?: ChatModRequest } | null>(null);
  const [ownDeletes, setOwnDeletes] = useState<ReadonlySet<string>>(() => new Set());

  const [menu, setMenu] = useState<{ line: ChatLine; x: number; y: number } | null>(null);
  const [rewardsOpen, setRewardsOpen] = useState(false);
  const [replyTo, setReplyTo] = useState<ChatLine | null>(null);
  const [completing, setCompleting] = useState<Completing | null>(null);
  /** Kick emotes put in from the list, by name, with the code Kick needs. */
  const pickedRef = useRef(new Map<string, string>());
  /** Where the caret goes once the new text is in the box. */
  const caretRef = useRef<number | null>(null);
  const chatters = useChatters(chat.slug, chat.lines);
  const names = useMemo(() => chatters.map((c) => c.name), [chatters]);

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
  const openMenu = useCallback(
    (line: ChatLine, x: number, y: number) => {
      setCompleting(null);
      setMenu({ line, x, y });
    },
    [],
  );
  const closeMenu = useCallback(() => setMenu(null), []);

  useLayoutEffect(() => {
    const box = inputRef.current;
    if (!box || caretRef.current === null) return;
    box.focus();
    box.setSelectionRange(caretRef.current, caretRef.current);
    caretRef.current = null;
    // Every render: filling in the same word again leaves the text as it was.
  });

  const copy = async (text: string, done: string): Promise<void> => {
    setError(null);
    try {
      await navigator.clipboard.writeText(text);
      setNotice({ text: done });
    } catch {
      setError('Could not copy the message');
    }
  };

  const ping = (name: string): void => {
    const before = input && !/\s$/.test(input) ? `${input} ` : input;
    const next = `${before}@${name} `;
    caretRef.current = next.length;
    setCompleting(null);
    setView('chat');
    setInput(next);
  };

  /** Suggestions open by themselves after an @ or a colon, and on Tab otherwise. */
  const suggest = (text: string, caret: number, asked: boolean): Completing | null => {
    const word = wordAtCaret(text, caret);
    if (!word || (!asked && !/^(@|:\w)/.test(word.text))) return null;
    const items = completeWord(word.text, {
      names,
      // Commands such as /ban take a name, never an emote.
      emotes: text.startsWith('/') ? {} : chat.emotes,
      kickEmotes: text.startsWith('/') ? [] : chat.kickEmotes,
    });
    return items.length > 0
      ? { items, index: -1, start: word.start, end: word.end, typed: text.slice(word.start, word.end) }
      : null;
  };

  const complete = (list: Completing, index: number): void => {
    const item = list.items[index];
    if (!item) return;
    const next = insertCompletion(input, list, item.insert);
    if (item.token) pickedRef.current.set(item.insert, item.token);
    else pickedRef.current.delete(item.insert);
    caretRef.current = next.caret;
    setInput(next.text);
    setCompleting({ ...list, index, end: next.end });
  };

  const onInputKey = (e: ReactKeyboardEvent<HTMLInputElement>): void => {
    if (e.nativeEvent.isComposing || e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.key === 'Escape') {
      if (completing) {
        if (completing.index >= 0) {
          caretRef.current = completing.start + completing.typed.length;
          setInput(input.slice(0, completing.start) + completing.typed + input.slice(completing.end));
        }
        setCompleting(null);
      } else if (replyTo) setReplyTo(null);
      return;
    }
    const caret = e.currentTarget.selectionStart ?? input.length;
    const arrow = e.key === 'ArrowDown' || e.key === 'ArrowUp';
    if (e.key !== 'Tab' && !(arrow && completing)) return;
    const list = completing ?? suggest(input, caret, true);
    if (!list) {
      // Nothing to fill in: keep the caret here unless the box is empty.
      if (e.key === 'Tab' && !e.shiftKey && wordAtCaret(input, caret)) e.preventDefault();
      return;
    }
    if (e.key === 'Tab' && e.shiftKey && list.index < 0) return;
    e.preventDefault();
    const back = e.key === 'ArrowUp' || e.shiftKey;
    const count = list.items.length;
    complete(list, back ? (Math.max(list.index, 0) - 1 + count) % count : (list.index + 1) % count);
  };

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
    setMenu(null);
    setRewardsOpen(false);
    setReplyTo(null);
    setCompleting(null);
    pickedRef.current.clear();
  }, [chat.slug, setFollow]);

  // Scroll the chat box alone. scrollIntoView would also move the page.
  useEffect(() => {
    const log = logRef.current;
    if (log && followRef.current && !held && !menu) log.scrollTop = log.scrollHeight;
  }, [chat.lines, chat.emotes, chat.styles, chat.slug, view, held, menu]);

  // The box shrinks when suggestions or a reply open under it: stay on the newest line.
  useEffect(() => {
    const log = logRef.current;
    if (!log || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => {
      if (followRef.current) log.scrollTop = log.scrollHeight;
    });
    observer.observe(log);
    return () => observer.disconnect();
  }, []);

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
    setCompleting(null);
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
    const answering = replyTo;
    setReplyTo(null);
    const encoded = encodePickedEmotes(text, pickedRef.current);
    const res = await (answering && answering.senderId !== null
      ? onSend(encoded, {
          messageId: answering.id,
          text: answering.text,
          senderId: answering.senderId,
          sender: answering.sender,
          ...(answering.threadId ? { threadId: answering.threadId } : {}),
        })
      : onSend(encoded));
    if (!res.ok) {
      setError(res.error);
      setReplyTo((current) => current ?? answering);
      // Give the text back rather than losing it, unless they typed on.
      setInput((current) => current || text);
    }
  };

  return (
    <div className="kd-chat">
      <div className="kd-chat-head">
        {chat.slug ? (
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
              aria-selected={view === 'chatters'}
              onClick={() => setView('chatters')}
            >
              Chatters
            </button>
            {showLog && (
              <button
                type="button"
                role="tab"
                aria-selected={view === 'log'}
                onClick={() => setView('log')}
              >
                Mod log
                {chat.log.length > 0 && <span className="kd-muted">{chat.log.length}</span>}
              </button>
            )}
            {canModerate && chat.modes && (
              <button
                type="button"
                title="Chat modes"
                aria-label="Chat modes"
                aria-expanded={modesOpen}
                onClick={() => setModesOpen((open) => !open)}
              >
                <Icon name="settings" />
              </button>
            )}
          </div>
        ) : (
          <strong>Chat</strong>
        )}
        {chat.slug && (
          <span className="kd-muted kd-chat-status">
            {(held || menu) && view === 'chat'
              ? 'Paused'
              : chat.status === 'live'
              ? 'Live'
              : chat.status === 'polling'
                ? 'Reconnecting…'
                : 'Connecting…'}
          </span>
        )}
        {onHide && (
          <button
            type="button"
            className="kd-icon-btn"
            title="Hide chat (C)"
            aria-label="Hide chat"
            onClick={onHide}
          >
            <Icon name="right" />
          </button>
        )}
      </div>
      {modesOpen && canModerate && chat.modes && (
        <ChatModesPanel
          modes={chat.modes}
          busy={modBusy}
          onChange={(patch) => void moderate({ type: 'modes', patch })}
        />
      )}
      {chat.pin && view === 'chat' && (
        <PinnedMessage
          key={chat.pin.line.id}
          pin={chat.pin}
          emotes={chat.emotes}
          onUser={setCardUser}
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
        {view === 'chatters' && <ChatterList chatters={chatters} onPick={ping} />}
        <div
          ref={logRef}
          className="kd-chat-log"
          hidden={view !== 'chat'}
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
                pinged={pingsUser(line, myUsername)}
                onMenu={openMenu}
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
      {rewardsOpen && rewards && ask && (
        <RewardsPanel
          rewards={rewards.rewards}
          points={rewards.points}
          ask={ask}
          onClose={() => setRewardsOpen(false)}
          onClaimed={(reward) => {
            setRewardsOpen(false);
            setNotice({ text: `Claimed ${reward.title}` });
            void rewards.refresh();
          }}
        />
      )}
      {completing && (
        <ul className="kd-chat-suggest" role="listbox" aria-label="Suggestions">
          {(() => {
            // Keep the chosen one in view without a scrollbar.
            const first = Math.max(
              0,
              Math.min(completing.index - MAX_SUGGESTIONS + 1, completing.items.length - MAX_SUGGESTIONS),
            );
            return completing.items.slice(first, first + MAX_SUGGESTIONS).map((item, i) => (
              <li key={item.key} role="option" aria-selected={first + i === completing.index}>
                <button
                  type="button"
                  tabIndex={-1}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    complete(completing, first + i);
                    setCompleting(null);
                  }}
                >
                  {item.url && <img src={item.url} alt="" />}
                  <span>{item.label}</span>
                  {item.note && <span className="kd-muted">{item.note}</span>}
                </button>
              </li>
            ));
          })()}
          <li className="kd-muted kd-chat-suggest-hint" role="presentation">
            <kbd className="kd-kbd">Tab</kbd> to fill in, again for the next
          </li>
        </ul>
      )}
      {replyTo && (
        <div className="kd-chat-replying">
          <div>
            <span>Replying to {replyTo.sender}</span>
            <div className="kd-muted">{plainChatText(replyTo.text)}</div>
          </div>
          <button
            type="button"
            className="kd-icon-btn"
            aria-label="Cancel reply"
            onClick={() => setReplyTo(null)}
          >
            <Icon name="close" />
          </button>
        </div>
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
          autoComplete="off"
          onChange={(e) => {
            const { value, selectionStart } = e.target;
            setInput(value);
            setCompleting(suggest(value, selectionStart ?? value.length, false));
          }}
          onKeyDown={onInputKey}
          onBlur={() => setCompleting(null)}
        />
        <button
          type="submit"
          className="kd-btn kd-btn-primary kd-btn-sm"
          disabled={!onSend || !chat.slug || input.trim().length === 0}
        >
          Chat
        </button>
      </form>
      {rewards && ask && rewards.rewards.length > 0 && (
        <button
          type="button"
          className="kd-chat-points"
          aria-expanded={rewardsOpen}
          onClick={() => {
            if (!rewardsOpen) void rewards.refresh();
            setRewardsOpen((open) => !open);
          }}
        >
          <Icon name="gift" />
          <span>Rewards</span>
          {rewards.points !== null && (
            <span className="kd-muted">{rewards.points.toLocaleString()} points</span>
          )}
        </button>
      )}
      {menu && (
        <MessageMenu
          x={menu.x}
          y={menu.y}
          onClose={closeMenu}
          items={[
            {
              label: 'Reply',
              disabled: !onSend || menu.line.senderId === null || chat.removed.has(menu.line.id),
              onSelect: () => {
                setReplyTo(menu.line);
                inputRef.current?.focus();
              },
            },
            {
              label: 'Copy message',
              onSelect: () => void copy(plainChatText(menu.line.text), 'Message copied'),
            },
            {
              label: 'Copy full message',
              onSelect: () =>
                void copy(
                  `[${chatTime(menu.line.at)}] ${menu.line.sender}: ${plainChatText(menu.line.text)}`,
                  'Full message copied',
                ),
            },
          ]}
        />
      )}
    </div>
  );
}
