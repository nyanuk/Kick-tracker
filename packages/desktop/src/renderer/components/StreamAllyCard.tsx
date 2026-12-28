import { useState } from 'react';
import type { DesktopRendererAction, StreamAllyStatus } from '../../shared/ipc.js';
import { EXTERNAL_LINK_REL, type DesktopActionOutcome } from '../desktopView.js';
import { KICK_THEME } from '../theme.js';

const BADGE_PAGE = 'https://www.streamally.gg/hardcore/odznaky';

export interface StreamAllyCardProps {
  status?: StreamAllyStatus;
  enabled: boolean;
  onDispatch: (action: DesktopRendererAction) => Promise<DesktopActionOutcome>;
}

function clock(iso: string | null): string {
  if (!iso) return 'not yet';
  const ms = Date.parse(iso);
  return Number.isFinite(ms)
    ? new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : 'not yet';
}

function minutesLeft(iso: string): string {
  const ms = Date.parse(iso) - Date.now();
  return `${Math.max(1, Math.ceil(ms / 60_000))} min`;
}

const RESULT_TEXT: Record<StreamAllyStatus['log'][number]['result'], string> = {
  claimed: 'claimed',
  already: 'already had',
  closed: 'closed before claiming',
  missed: 'missed',
};

/** StreamAlly Hardcore Challenge: claims Haiset's badges while their window is open. */
export function StreamAllyCard({ status, enabled, onDispatch }: StreamAllyCardProps) {
  const [busy, setBusy] = useState(false);
  const run = async (action: DesktopRendererAction): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      await onDispatch(action);
    } finally {
      setBusy(false);
    }
  };

  const live = status?.streamerLive;
  const accounts = status?.accounts ?? [];
  const open = status?.openClaims ?? [];
  const recent = [...(status?.log ?? [])].reverse().slice(0, 5);
  const nameFor = (id: string): string => accounts.find((a) => a.accountId === id)?.label ?? id;

  return (
    <section
      className="kd-card"
      style={{ background: KICK_THEME.card, borderColor: KICK_THEME.border }}
      aria-label="StreamAlly badges"
    >
      <div className="kd-row" style={{ flexWrap: 'wrap', gap: '10px', marginBottom: '10px' }}>
        <div>
          <h2 className="kd-section-title">
            StreamAlly badges{' '}
            <span className="kd-badge" style={{ marginLeft: '6px', color: enabled ? KICK_THEME.accent : undefined }}>
              {enabled ? 'ON' : 'OFF'}
            </span>
          </h2>
          <p className="kd-muted kd-subtext">
            Claims Haiset's Hardcore Challenge badges for every signed-in account as soon as they
            open (each stays open about 15 minutes). Never buys anything.
          </p>
        </div>
        <div className="kd-row" style={{ gap: '8px', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="kd-btn"
            disabled={busy || !enabled}
            onClick={() => void run({ type: 'STREAMALLY_CHECK_NOW' })}
          >
            Check now
          </button>
          <a className="kd-btn" href={BADGE_PAGE} target="_blank" rel={EXTERNAL_LINK_REL}>
            Badge page
          </a>
          <button
            type="button"
            className={enabled ? 'kd-btn' : 'kd-btn kd-btn-primary'}
            disabled={busy}
            onClick={() =>
              void run({ type: 'UPDATE_DESKTOP_CONFIG', patch: { streamAllyBadgesEnabled: !enabled } })
            }
          >
            {enabled ? 'Turn off' : 'Turn on'}
          </button>
        </div>
      </div>

      {enabled && (
        <div className="kd-stack" style={{ gap: '8px' }}>
          <div className="kd-muted" style={{ fontSize: '12px' }}>
            {status?.streamerSlug ?? 'haiset'}:{' '}
            {live === true ? 'live, checking every 2 min' : live === false ? 'offline, checking every 10 min' : 'checking…'}
            {' · last check '}
            {clock(status?.lastCheckAt ?? null)}
            {status?.lastError ? ` · ${status.lastError}` : ''}
          </div>

          {open.length > 0 && (
            <div className="kd-subcard" style={{ borderColor: 'rgba(83, 252, 24, 0.4)' }}>
              <strong>Open now: </strong>
              {open.map((c) => `${c.badgeName} (closes in ${minutesLeft(c.closesAt)})`).join(', ')}
            </div>
          )}

          {accounts.map((acc) => (
            <div key={acc.accountId} className="kd-row" style={{ gap: '10px', flexWrap: 'wrap' }}>
              <div style={{ flex: '1 1 240px' }}>
                <div style={{ fontWeight: 700, fontSize: '13px' }}>{acc.label}</div>
                <div className="kd-muted" style={{ fontSize: '11px' }}>
                  {acc.signedIn === true
                    ? `Signed in to StreamAlly${acc.userName ? ` as ${acc.userName}` : ''}`
                    : acc.signedIn === false
                      ? 'Not signed in to StreamAlly: badges cannot be claimed'
                      : 'Checking sign-in…'}
                  {acc.lastResult ? ` · ${acc.lastResult}` : ''}
                </div>
              </div>
              {acc.signedIn !== true && (
                <button
                  type="button"
                  className="kd-btn kd-btn-primary"
                  disabled={busy}
                  onClick={() => void run({ type: 'STREAMALLY_SIGN_IN', accountId: acc.accountId })}
                >
                  Sign in to StreamAlly
                </button>
              )}
            </div>
          ))}

          {recent.length > 0 && (
            <div className="kd-muted" style={{ fontSize: '11px' }}>
              Recent:{' '}
              {recent
                .map((e) => `${clock(e.at)} ${nameFor(e.accountId)} ${RESULT_TEXT[e.result]} ${e.badgeName}`)
                .join(' · ')}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
