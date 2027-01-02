import type { ModLogEntry } from '../../shared/chatMod.js';
import { chatTime } from './chatTime.js';

const VERB: Record<ModLogEntry['action'], string> = {
  ban: 'banned',
  timeout: 'timed out',
  unban: 'unbanned',
  delete: 'deleted a message from',
  clear: 'cleared the chat',
  mode: 'changed',
};

export interface ModLogProps {
  entries: readonly ModLogEntry[];
  /** Messages this user deleted; Kick does not say who removed a message. */
  ownDeletes: ReadonlySet<string>;
  onUser: (username: string) => void;
}

export function ModLog({ entries, ownDeletes, onUser }: ModLogProps) {
  if (entries.length === 0) {
    return (
      <div className="kd-chat-log kd-muted">
        Bans, timeouts, deleted messages and mode changes show up here while this chat is open.
      </div>
    );
  }
  return (
    <ol className="kd-chat-log kd-modlog">
      {[...entries].reverse().map((entry) => {
        const by = entry.by ?? (ownDeletes.has(entry.id) ? 'You' : null);
        return (
          <li key={entry.id} className="kd-modlog-row">
            <span className="kd-muted kd-chat-time">{chatTime(entry.at)}</span>
            <span>
              {entry.action === 'mode' ? (
                entry.detail
              ) : (
                <>
                  {by ? <strong>{by}</strong> : 'A mod'} {VERB[entry.action]}{' '}
                  {entry.target ? (
                    <button
                      type="button"
                      className="kd-chat-name-btn"
                      onClick={() => onUser(entry.target ?? '')}
                    >
                      {entry.target}
                    </button>
                  ) : (
                    entry.action === 'delete' && 'someone'
                  )}
                  {entry.action === 'timeout' && entry.detail && ` for ${entry.detail}`}
                  {entry.action === 'delete' && entry.detail && (
                    <span className="kd-muted kd-modlog-text">{entry.detail}</span>
                  )}
                </>
              )}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
