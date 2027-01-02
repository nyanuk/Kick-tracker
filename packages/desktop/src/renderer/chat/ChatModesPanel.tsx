import { formatMinutes, type ChatModes } from '../../shared/chatMod.js';

export interface ChatModesPanelProps {
  modes: ChatModes;
  busy: boolean;
  onChange: (patch: Partial<ChatModes>) => void;
}

const SLOW_SECONDS = [3, 5, 10, 30, 60, 120];
const FOLLOW_MINUTES = [0, 10, 60, 1440, 10_080];

/** Keep a value Kick already has even when it is not one of ours. */
function withCurrent(options: readonly number[], current: number | null): number[] {
  return current === null || options.includes(current)
    ? [...options]
    : [...options, current].sort((a, b) => a - b);
}

export function ChatModesPanel({ modes, busy, onChange }: ChatModesPanelProps) {
  const read = (value: string): number | null => (value === '' ? null : Number(value));
  return (
    <div className="kd-chat-modes">
      <label>
        <span>Slow mode</span>
        <select
          className="kd-input"
          value={modes.slowSeconds ?? ''}
          disabled={busy}
          onChange={(e) => onChange({ slowSeconds: read(e.target.value) })}
        >
          <option value="">Off</option>
          {withCurrent(SLOW_SECONDS, modes.slowSeconds).map((s) => (
            <option key={s} value={s}>
              {s}s
            </option>
          ))}
        </select>
      </label>
      <label>
        <span>Followers only</span>
        <select
          className="kd-input"
          value={modes.followersMinutes ?? ''}
          disabled={busy}
          onChange={(e) => onChange({ followersMinutes: read(e.target.value) })}
        >
          <option value="">Off</option>
          {withCurrent(FOLLOW_MINUTES, modes.followersMinutes).map((m) => (
            <option key={m} value={m}>
              {m === 0 ? 'Any follower' : formatMinutes(m)}
            </option>
          ))}
        </select>
      </label>
      <label>
        <span>Subscribers only</span>
        <input
          type="checkbox"
          checked={modes.subscribersOnly}
          disabled={busy}
          onChange={(e) => onChange({ subscribersOnly: e.target.checked })}
        />
      </label>
      <label>
        <span>Emotes only</span>
        <input
          type="checkbox"
          checked={modes.emotesOnly}
          disabled={busy}
          onChange={(e) => onChange({ emotesOnly: e.target.checked })}
        />
      </label>
    </div>
  );
}
