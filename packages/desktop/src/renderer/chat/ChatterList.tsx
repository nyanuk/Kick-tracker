import { useState } from 'react';
import { readableNameColor } from '../../shared/chat.js';
import { chatTime } from './chatTime.js';
import type { Chatter } from './chatters.js';

const MAX_SHOWN = 200;

function lastSeen(at: number): string {
  const date = new Date(at);
  return date.toDateString() === new Date().toDateString()
    ? chatTime(at)
    : date.toLocaleDateString(undefined, { day: 'numeric', month: 'numeric' });
}

/** Everyone seen in this chat, to find a name and ping it. */
export function ChatterList({
  chatters,
  onPick,
}: {
  chatters: readonly Chatter[];
  onPick: (name: string) => void;
}) {
  const [query, setQuery] = useState('');
  const wanted = query.trim().replace(/^@/, '').toLowerCase();
  const found = wanted ? chatters.filter((c) => c.name.toLowerCase().includes(wanted)) : chatters;
  return (
    <div className="kd-chatters">
      <input
        className="kd-input"
        placeholder="Search chatters"
        aria-label="Search chatters"
        autoFocus
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && wanted && found[0]) onPick(found[0].name);
        }}
      />
      {found.length === 0 ? (
        <div className="kd-muted kd-watch-note">
          {wanted ? 'Nobody by that name has written here yet' : 'Nobody has written here yet'}
        </div>
      ) : (
        <ul>
          {found.slice(0, MAX_SHOWN).map((chatter) => (
            <li key={chatter.name}>
              <button type="button" title={`Ping ${chatter.name}`} onClick={() => onPick(chatter.name)}>
                <span style={{ color: readableNameColor(chatter.color) }}>{chatter.name}</span>
                <span className="kd-muted">{lastSeen(chatter.at)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {found.length > MAX_SHOWN && (
        <div className="kd-muted kd-watch-note">
          Showing {MAX_SHOWN} of {found.length}. Search to find the rest.
        </div>
      )}
    </div>
  );
}
