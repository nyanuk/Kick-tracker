import { useState } from 'react';
import type { DesktopRendererAction, StreamAllyStatus } from '../../shared/ipc.js';
import type { DesktopActionOutcome } from '../desktopView.js';
import { KICK_THEME } from '../theme.js';
import {
  NAMED_BROWSER_SHORT_NAMES,
  NAMED_BROWSER_TARGETS,
} from '../../shared/namedBrowsers.js';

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

/** StreamAlly Hardcore Challenge: alerts you while one of Haiset's badges is open. */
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
  const open = (status?.openClaims ?? []).filter((c) => Date.parse(c.closesAt) > Date.now());
  const recent = [...(status?.log ?? [])].reverse().slice(0, 5);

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
            Alerts you when one of Haiset's Hardcore Challenge badges opens (each stays open about
            15 minutes), so you can claim it on each account. StreamAlly blocks bots, so the app
            never claims anything itself.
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
          <button
            type="button"
            className="kd-btn"
            disabled={busy}
            onClick={() => void run({ type: 'STREAMALLY_TEST_ALERT' })}
          >
            Test alert
          </button>
          <button
            type="button"
            className="kd-btn"
            disabled={busy}
            onClick={() => void run({ type: 'STREAMALLY_OPEN_PAGE' })}
          >
            Open in Opera
          </button>
          {NAMED_BROWSER_TARGETS.map((target) => (
            <button
              key={target}
              type="button"
              className="kd-btn"
              disabled={busy}
              onClick={() => void run({ type: 'STREAMALLY_OPEN_PAGE', browser: target })}
            >
              {`Open in ${NAMED_BROWSER_SHORT_NAMES[target]}`}
            </button>
          ))}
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
            {live === true
              ? 'live, watching the badge page (reloads every 5 min)'
              : live === false
                ? 'offline, checking every 10 min'
                : 'checking…'}
            {' · last check '}
            {clock(status?.lastCheckAt ?? null)}
            {status?.lastError ? ` · ${status.lastError}` : ''}
          </div>

          {open.length > 0 && (
            <div className="kd-subcard" style={{ borderColor: 'rgba(83, 252, 24, 0.4)' }}>
              <strong>Open now, claim it on both accounts: </strong>
              {open.map((c) => `${c.badgeName} (until ${clock(c.closesAt)}, ${minutesLeft(c.closesAt)} left)`).join(', ')}
            </div>
          )}

          {recent.length > 0 && (
            <div className="kd-muted" style={{ fontSize: '11px' }}>
              Opened recently:{' '}
              {recent.map((e) => `${clock(e.at)} ${e.badgeName}`).join(' · ')}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
