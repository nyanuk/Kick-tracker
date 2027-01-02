import { useEffect, useState } from 'react';
import type { AppUpdateStatus } from '../../shared/ipc.js';

const megabytes = (bytes: number): number => Math.round(bytes / 1_000_000);

export function downloadPercent(update: AppUpdateStatus): number {
  const total = update.total ?? 0;
  return total > 0 ? Math.min(100, Math.floor(((update.received ?? 0) / total) * 100)) : 0;
}

export interface UpdateBannerProps {
  /** Null slides the strip away. */
  update: AppUpdateStatus | null;
  automatic: boolean;
  busy: boolean;
  onInstall: () => void;
  onDismiss: () => void;
}

/** A newer version, on a strip that slides down from the top edge of the app. */
export function UpdateBanner({
  update,
  automatic,
  busy,
  onInstall,
  onDismiss,
}: UpdateBannerProps) {
  /** What to draw while the strip slides away. */
  const [last, setLast] = useState(update);
  useEffect(() => {
    if (update) setLast(update);
  }, [update]);
  const shown = update ?? last;
  if (!shown) return null;

  const downloading = shown.phase === 'downloading';
  const ready = shown.phase === 'ready';
  const received = shown.received ?? 0;
  const total = shown.total ?? 0;
  const percent = downloadPercent(shown);
  return (
    <div
      className={`kd-update${update ? '' : ' is-leaving'}`}
      inert={!update}
      onAnimationEnd={(e) => {
        if (!update && e.target === e.currentTarget) setLast(null);
      }}
    >
      <div className="kd-update-clip">
        <div className="kd-update-strip">
          {/* Keyed, so each new step comes in with its own small movement. */}
          <div key={shown.phase} className="kd-update-text" role="status">
            <span className="kd-update-dot" aria-hidden="true" />
            <strong>
              {downloading
                ? `Downloading Kicker ${shown.version}`
                : `Kicker ${shown.version} ${ready ? 'is ready' : 'is available'}`}
            </strong>
            {ready && automatic && (
              <span className="kd-muted">Installs when Kicker is idle, or when you quit</span>
            )}
            {downloading && total > 0 && (
              <span className="kd-muted">{`${megabytes(received)} of ${megabytes(total)} MB`}</span>
            )}
          </div>
          <div className="kd-update-actions">
            {!downloading && (
              <button
                type="button"
                className="kd-btn kd-btn-sm kd-btn-primary"
                disabled={busy}
                onClick={onInstall}
              >
                {ready ? 'Restart to update' : busy ? 'Starting…' : 'Download and install'}
              </button>
            )}
            <button type="button" className="kd-btn kd-btn-sm" onClick={onDismiss}>
              {downloading ? 'Hide' : 'Later'}
            </button>
          </div>
          {downloading && (
            <div
              className="kd-bar-track kd-update-bar"
              role="progressbar"
              aria-label="Download"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent}
            >
              <div className="kd-bar-fill" style={{ width: `${percent}%` }} />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
