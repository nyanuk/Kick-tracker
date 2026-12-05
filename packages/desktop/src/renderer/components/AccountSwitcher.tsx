import { useState } from 'react';
import type { KickAccountSummary } from '../../shared/ipc.js';
import type { KickAccountId } from '../../shared/kickAccounts.js';
import { KICK_THEME } from '../theme.js';

export interface AccountSwitcherProps {
  accounts: KickAccountSummary[];
  activeAccountId: KickAccountId;
  busy?: boolean;
  onSwitch: (accountId: KickAccountId) => void;
  onEnable: (accountId: KickAccountId) => void;
  onRename: (accountId: KickAccountId, label: string) => void;
}

function statusLine(account: KickAccountSummary): string {
  if (!account.signedIn) return 'not signed in';
  if (account.farming) {
    return account.activeChannelSlug ? `farming #${account.activeChannelSlug}` : 'farming';
  }
  return account.level !== null ? `Lvl ${account.level} • idle` : 'idle';
}

/**
 * Compact account strip in the dashboard header. Both accounts keep farming in
 * the background; this only picks which one the dashboard is showing.
 */
export function AccountSwitcher({
  accounts,
  activeAccountId,
  busy,
  onSwitch,
  onEnable,
  onRename,
}: AccountSwitcherProps) {
  const [editingId, setEditingId] = useState<KickAccountId | null>(null);
  const [draftLabel, setDraftLabel] = useState('');

  const enabled = accounts.filter((acc) => acc.enabled);
  const firstDisabled = accounts.find((acc) => !acc.enabled);

  // Nothing to switch between and nothing to add: stay out of the way.
  if (enabled.length < 2 && !firstDisabled) return null;

  const commitRename = (accountId: KickAccountId): void => {
    const label = draftLabel.trim();
    setEditingId(null);
    if (label) onRename(accountId, label);
  };

  return (
    <div className="kd-account-switcher" role="group" aria-label="Kick accounts">
      {enabled.map((account) => {
        const isActive = account.id === activeAccountId;
        if (editingId === account.id) {
          return (
            <input
              key={account.id}
              className="kd-input kd-mono kd-account-rename"
              autoFocus
              value={draftLabel}
              maxLength={40}
              aria-label={`Rename ${account.label}`}
              onChange={(e) => setDraftLabel(e.target.value)}
              onBlur={() => commitRename(account.id)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitRename(account.id);
                if (e.key === 'Escape') setEditingId(null);
              }}
            />
          );
        }
        return (
          <button
            key={account.id}
            type="button"
            className="kd-badge kd-mono kd-account-chip"
            aria-pressed={isActive}
            disabled={busy}
            title={`${account.label} — ${statusLine(account)} (double-click to rename)`}
            onClick={() => {
              if (!isActive) onSwitch(account.id);
            }}
            onDoubleClick={() => {
              setDraftLabel(account.label);
              setEditingId(account.id);
            }}
            style={{
              cursor: busy ? 'progress' : 'pointer',
              color: isActive ? KICK_THEME.accent : KICK_THEME.mutedText,
              borderColor: isActive ? 'rgba(83, 252, 24, 0.45)' : KICK_THEME.border,
              background: isActive ? 'rgba(83, 252, 24, 0.12)' : 'transparent',
            }}
          >
            <span
              className={
                account.farming ? 'kd-live-dot kd-account-dot' : 'kd-live-dot kd-live-dot-idle kd-account-dot'
              }
              style={{ background: account.farming ? KICK_THEME.accent : KICK_THEME.mutedText }}
            />
            {account.username ?? account.label}
            <span className="kd-muted kd-account-chip-sub">{statusLine(account)}</span>
          </button>
        );
      })}

      {firstDisabled && (
        <button
          type="button"
          className="kd-badge kd-mono kd-account-chip kd-account-add"
          disabled={busy}
          title="Set up a second Kick account with its own background player"
          onClick={() => onEnable(firstDisabled.id)}
          style={{ cursor: busy ? 'progress' : 'pointer', color: KICK_THEME.mutedText }}
        >
          + Add account
        </button>
      )}
    </div>
  );
}
