import { useMemo } from 'react';
import { parseChatMessage, type SevenTvEmote } from '../../shared/chat.js';

/** A message with its emotes, mentions and links drawn. */
export function MessageText({
  text,
  emotes,
}: {
  text: string;
  emotes: Record<string, SevenTvEmote>;
}) {
  const parts = useMemo(() => parseChatMessage(text, emotes), [text, emotes]);
  return (
    <span className="kd-chat-text">
      {parts.map((part, i) => {
        if (part.kind === 'text') return <span key={i}>{part.text}</span>;
        if (part.kind === 'link') {
          return (
            <a key={i} className="kd-chat-link" href={part.text} target="_blank" rel="noreferrer">
              {part.text}
            </a>
          );
        }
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
  );
}
