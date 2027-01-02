import { useState } from 'react';
import {
  formatMinutes,
  MAX_TIMEOUT_MINUTES,
  parseMinutes,
  wantsModTools,
} from '../../shared/chatMod.js';
import type { DesktopConfig } from '../../shared/desktopConfig.js';
import type { DesktopActionOutcome } from '../desktopView.js';
import { RolePicker } from './RolePicker.js';

export interface ChatRoleSettingsProps {
  config: DesktopConfig;
  disabled?: boolean;
  onUpdate: (patch: Partial<DesktopConfig>) => Promise<DesktopActionOutcome>;
}

/** Settings: what the user does on Kick, and their quick timeout lengths. */
export function ChatRoleSettings({ config, disabled, onUpdate }: ChatRoleSettingsProps) {
  const saved = config.modTimeoutMinutes.map((m) => formatMinutes(m).replaceAll(' ', '')).join(', ');
  const [draft, setDraft] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const save = async (patch: Partial<DesktopConfig>): Promise<boolean> => {
    setMessage(null);
    const res = await onUpdate(patch);
    if (!res.ok) setMessage(res.error);
    return res.ok;
  };

  const saveTimeouts = async (): Promise<void> => {
    const lengths = (draft ?? saved)
      .split(/[,\s]+/)
      .filter(Boolean)
      .map(parseMinutes);
    if (
      lengths.length === 0 ||
      lengths.length > 6 ||
      lengths.some((m) => m === null || m < 1 || m > MAX_TIMEOUT_MINUTES)
    ) {
      setMessage('Use 1 to 6 lengths between 1m and 7d, like 1m, 10m, 1h, 1d');
      return;
    }
    if (await save({ modTimeoutMinutes: lengths as number[] })) setDraft(null);
  };

  return (
    <div className="kd-stack">
      <RolePicker
        roles={config.roles}
        disabled={disabled}
        onChange={(roles) => void save({ roles })}
      />
      {wantsModTools(config.roles) && (
        <form
          className="kd-stack"
          style={{ gap: '8px' }}
          onSubmit={(e) => {
            e.preventDefault();
            void saveTimeouts();
          }}
        >
          <label htmlFor="kd-timeouts" style={{ fontWeight: 600 }}>
            Quick timeout lengths
          </label>
          <div className="kd-row" style={{ gap: '8px' }}>
            <input
              id="kd-timeouts"
              className="kd-input"
              value={draft ?? saved}
              disabled={disabled}
              onChange={(e) => setDraft(e.target.value)}
            />
            <button type="submit" className="kd-btn" disabled={disabled || draft === null}>
              Save
            </button>
          </div>
        </form>
      )}
      {message && <div className="kd-alert">{message}</div>}
    </div>
  );
}
