import type { AppUpdateStatus } from '../../shared/ipc.js';

const megabytes = (bytes: number): number => Math.round(bytes / 1_000_000);

/** A newer version: on offer, on its way, or ready to install. */
export function UpdateBanner({
  update,
  automatic,
  busy,
  onInstall,
  onDismiss,
}: {
  update: AppUpdateStatus;
  automatic: boolean;
  busy: boolean;
  onInstall: () => void;
  onDismiss: () => void;
}) {
  const downloading = update.phase === 'downloading';
  const ready = update.phase === 'ready';
  const received = update.received ?? 0;
  const total = update.total ?? 0;
  const percent = total > 0 ? Math.min(100, Math.floor((received / total) * 100)) : 0;
  return (
    <div className="kd-update-banner">
      <div className="kd-update-banner-text" role="status">
        <span className="kd-update-banner-dot" aria-hidden="true" />
        <span>
          <strong>
            {downloading
              ? `Downloading Kicker ${update.version}`
              : `Kicker ${update.version} ${ready ? 'is ready' : 'is available'}`}
          </strong>{' '}
          {ready && automatic && (
            <span className="kd-muted">Installs when Kicker is idle, or when you quit</span>
          )}
        </span>
      </div>
      <div className="kd-update-banner-actions">
        {downloading && total > 0 && (
          <span className="kd-update-banner-amount">
            {`${megabytes(received)} of ${megabytes(total)} MB`}
          </span>
        )}
        {!downloading && (
          <button
            type="button"
            className="kd-btn kd-btn-primary"
            disabled={busy}
            onClick={onInstall}
          >
            {ready ? 'Restart to update' : busy ? 'Starting…' : 'Download and install'}
          </button>
        )}
        <button type="button" className="kd-btn" onClick={onDismiss}>
          {downloading ? 'Hide' : 'Later'}
        </button>
      </div>
      {downloading && (
        <div
          className="kd-bar-track kd-update-banner-bar"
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
  );
}
