import { useEffect, useState } from 'react';
import { readableNameColor, type ChatPin, type SevenTvEmote } from '../../shared/chat.js';
import { Icon } from '../components/Icon.js';
import { MessageText } from './MessageText.js';

/** Pins put away by hand; they stay away until something new is pinned. */
const hiddenPins = new Set<string>();

export function PinnedMessage({
  pin,
  emotes,
  onUser,
}: {
  pin: ChatPin;
  emotes: Record<string, SevenTvEmote>;
  onUser: (username: string) => void;
}) {
  const { line, by, until } = pin;
  const [hidden, setHidden] = useState(() => hiddenPins.has(line.id));
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (until === null) return undefined;
    const left = until - Date.now();
    // Browsers cannot wait longer than this; such a pin outlasts the stream anyway.
    if (left > 2 ** 31 - 1) return undefined;
    const timer = setTimeout(() => setHidden(true), Math.max(0, left));
    return () => clearTimeout(timer);
  }, [until]);

  if (hidden) return null;
  return (
    <section className={`kd-chat-pin${open ? ' is-open' : ''}`} aria-label="Pinned message">
      <header>
        <Icon name="pin" />
        <span className="kd-muted">{by ? `Pinned by ${by}` : 'Pinned'}</span>
        <button
          type="button"
          className="kd-icon-btn"
          title={open ? 'Show less' : 'Show all'}
          aria-label={open ? 'Show less of the pinned message' : 'Show the whole pinned message'}
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
        >
          <Icon name={open ? 'up' : 'down'} />
        </button>
        <button
          type="button"
          className="kd-icon-btn"
          title="Hide"
          aria-label="Hide the pinned message"
          onClick={() => {
            hiddenPins.add(line.id);
            setHidden(true);
          }}
        >
          <Icon name="close" />
        </button>
      </header>
      <div className="kd-chat-pin-text">
        <button
          type="button"
          className="kd-chat-name-btn"
          style={{ color: readableNameColor(line.color) }}
          onClick={() => onUser(line.sender)}
        >
          {line.sender}
        </button>
        <span className="kd-muted">: </span>
        <MessageText text={line.text} emotes={emotes} />
      </div>
    </section>
  );
}
