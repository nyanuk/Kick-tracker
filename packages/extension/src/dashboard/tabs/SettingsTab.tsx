import { useEffect, useMemo, useState, type ChangeEvent } from 'react';
import {
  exportChannelsToCsv,
  exportRewardsToCsv,
  exportStateToJson,
  type AppState,
  type AutoChatConfig,
  type KeeperConfig,
  type NotificationPrefs,
  type UiPrefs,
} from '@kick-tracker/core';
import { KICK_THEME } from '../../shared/theme.js';
import {
  downloadTextFile,
  extractRuntimeError,
  formatDateTimeCompact,
  sendRuntimeRequest,
  type SubmitManualRewardResult,
} from '../../shared/trackerView.js';
import { AutoChatSettings } from './AutoChatSettings.js';

export interface SettingsTabProps {
  state: AppState;
  onUpdateUiPrefs: (patch: Partial<UiPrefs>) => Promise<SubmitManualRewardResult>;
  onUpdateStreakResetHour: (resetHourLocal: number) => Promise<SubmitManualRewardResult>;
  onUpdateKeeperConfig: (patch: Partial<KeeperConfig>) => Promise<SubmitManualRewardResult>;
  onUpdateAutoChatConfig: (patch: Partial<AutoChatConfig>) => Promise<SubmitManualRewardResult>;
  onClearAutoChatLog: () => Promise<SubmitManualRewardResult>;
  onImportState: (
    rawJson: string,
    mode: 'replace' | 'merge',
  ) => Promise<SubmitManualRewardResult>;
}

const NOTIFICATION_TOGGLES: Array<{
  key: keyof Pick<
    NotificationPrefs,
    'dailyReady' | 'watchCaseReady' | 'priorityLive' | 'actionNeeded'
  >;
  label: string;
  description: string;
}> = [
  {
    key: 'dailyReady',
    label: 'Daily Reward Ready',
    description: 'Notify once per cycle when your daily reward streak window opens.',
  },
  {
    key: 'watchCaseReady',
    label: '3-Hour Case Ready',
    description: 'Notify when watch-case progress hits 180/180 minutes.',
  },
  {
    key: 'priorityLive',
    label: 'Priority #1 Live',
    description: 'Notify when Keeper snaps back to your #1 priority channel.',
  },
  {
    key: 'actionNeeded',
    label: 'Action Needed',
    description: 'Notify on auth/Cloudflare walls, reload caps, or auto-claim aborts.',
  },
];

/**
 * Validate and send IMPORT_STATE to the background service worker.
 */
export async function importJsonBackup(
  rawJson: string,
  mode: 'replace' | 'merge',
  sendRequest: typeof sendRuntimeRequest = sendRuntimeRequest,
): Promise<SubmitManualRewardResult> {
  if (!rawJson.trim()) {
    return { ok: false, error: 'Selected JSON file is empty.' };
  }
  const res = await sendRequest({
    type: 'IMPORT_STATE',
    rawJson,
    mode,
  });
  if (!res || !res.ok) {
    return { ok: false, error: extractRuntimeError(res, 'Failed to import state.') };
  }
  return { ok: true, state: res.state };
}

export function SettingsTab({
  state,
  onUpdateUiPrefs,
  onUpdateStreakResetHour,
  onUpdateKeeperConfig,
  onUpdateAutoChatConfig,
  onClearAutoChatLog,
  onImportState,
}: SettingsTabProps) {
  const [warningHoursDraft, setWarningHoursDraft] = useState<string>(
    String(state.uiPrefs.notifications.streakWarningHoursBeforeReset),
  );
  const [resetHourDraft, setResetHourDraft] = useState<string>(
    String(state.streakState.resetHourLocal),
  );
  const [importMode, setImportMode] = useState<'merge' | 'replace'>('merge');
  const [importFeedback, setImportFeedback] = useState<{
    tone: 'success' | 'error';
    message: string;
  } | null>(null);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [busy, setBusy] = useState<boolean>(false);

  useEffect(() => {
    setWarningHoursDraft(String(state.uiPrefs.notifications.streakWarningHoursBeforeReset));
  }, [state.uiPrefs.notifications.streakWarningHoursBeforeReset]);

  useEffect(() => {
    setResetHourDraft(String(state.streakState.resetHourLocal));
  }, [state.streakState.resetHourLocal]);

  const debugCapturesNewestFirst = useMemo(
    () => state.debugCaptures.slice().reverse(),
    [state.debugCaptures],
  );

  const handleNotificationToggle = async (
    key: keyof Pick<
      NotificationPrefs,
      'dailyReady' | 'watchCaseReady' | 'priorityLive' | 'actionNeeded'
    >,
    checked: boolean,
  ): Promise<void> => {
    setSettingsError(null);
    const res = await onUpdateUiPrefs({
      notifications: {
        ...state.uiPrefs.notifications,
        [key]: checked,
      },
    });
    if (!res.ok) setSettingsError(res.error);
  };

  const handleWarningHoursChange = async (rawValue: string): Promise<void> => {
    setWarningHoursDraft(rawValue);
    if (rawValue.trim() === '') return;
    const parsed = Number(rawValue);
    if (!Number.isFinite(parsed)) return;
    const clamped = Math.max(0, Math.min(24, Math.round(parsed)));
    setSettingsError(null);
    const res = await onUpdateUiPrefs({
      notifications: {
        ...state.uiPrefs.notifications,
        streakWarningHoursBeforeReset: clamped,
      },
    });
    if (!res.ok) setSettingsError(res.error);
  };

  const handleResetHourChange = async (rawValue: string): Promise<void> => {
    setResetHourDraft(rawValue);
    if (rawValue.trim() === '') return;
    const parsed = Number(rawValue);
    if (!Number.isFinite(parsed)) return;
    const clamped = Math.max(0, Math.min(23, Math.floor(parsed)));
    setSettingsError(null);
    const res = await onUpdateStreakResetHour(clamped);
    if (!res.ok) setSettingsError(res.error);
  };

  const handleHudToggle = async (checked: boolean): Promise<void> => {
    setSettingsError(null);
    const res = await onUpdateUiPrefs({ hudVisible: checked });
    if (!res.ok) setSettingsError(res.error);
  };

  const handleAutoClaimToggle = async (checked: boolean): Promise<void> => {
    setSettingsError(null);
    const res = await onUpdateKeeperConfig({ autoClaimEnabled: checked });
    if (!res.ok) setSettingsError(res.error);
  };

  const handleDebugCaptureToggle = async (checked: boolean): Promise<void> => {
    setSettingsError(null);
    const res = await onUpdateUiPrefs({ debugCaptureEnabled: checked });
    if (!res.ok) setSettingsError(res.error);
  };

  const handleImportFile = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    setBusy(true);
    setImportFeedback(null);
    try {
      const rawJson = await file.text();
      if (!rawJson.trim()) {
        setImportFeedback({ tone: 'error', message: 'Selected JSON file is empty.' });
        return;
      }
      const res = await onImportState(rawJson, importMode);
      if (!res.ok) {
        setImportFeedback({ tone: 'error', message: res.error });
      } else {
        setImportFeedback({
          tone: 'success',
          message: `Imported "${file.name}" (${importMode} mode) successfully.`,
        });
      }
    } catch (err) {
      setImportFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : 'Failed to read selected file.',
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="kd-stack">
      {settingsError && <div className="kd-alert">{settingsError}</div>}

      <div className="kd-grid-2">
        <section
          className="kd-card"
          style={{ background: KICK_THEME.card, borderColor: KICK_THEME.border }}
        >
          <div style={{ marginBottom: '10px' }}>
            <h2 className="kd-section-title">Notifications &amp; On-Page HUD</h2>
            <p className="kd-muted kd-subtext">
              Configure desktop notification alerts, daily reset fallback hour, and the Kick.com
              overlay HUD.
            </p>
          </div>

          <div className="kd-stack" style={{ gap: '8px', marginBottom: '12px' }}>
            {NOTIFICATION_TOGGLES.map((item) => (
              <label key={item.key} className="kd-toggle-row">
                <div>
                  <div style={{ fontWeight: 600 }}>{item.label}</div>
                  <div className="kd-muted" style={{ fontSize: '11px' }}>
                    {item.description}
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={state.uiPrefs.notifications[item.key]}
                  onChange={(e) => void handleNotificationToggle(item.key, e.target.checked)}
                />
              </label>
            ))}

            <label className="kd-toggle-row">
              <div>
                <div style={{ fontWeight: 600 }}>Show Kick.com On-Page HUD</div>
                <div className="kd-muted" style={{ fontSize: '11px' }}>
                  Display the floating draggable Shadow DOM tracker widget on kick.com tabs.
                </div>
              </div>
              <input
                type="checkbox"
                checked={state.uiPrefs.hudVisible}
                onChange={(e) => void handleHudToggle(e.target.checked)}
              />
            </label>
          </div>

          <div className="kd-grid-2">
            <label className="kd-field">
              <span>Streak Warning (Hours Before Reset)</span>
              <input
                type="number"
                min={0}
                max={24}
                step={1}
                className="kd-input kd-mono"
                value={warningHoursDraft}
                onChange={(e) => void handleWarningHoursChange(e.target.value)}
              />
            </label>

            <label className="kd-field">
              <span>Fallback Reset Hour (0–23 UTC)</span>
              <input
                type="number"
                min={0}
                max={23}
                step={1}
                className="kd-input kd-mono"
                value={resetHourDraft}
                onChange={(e) => void handleResetHourChange(e.target.value)}
              />
            </label>
          </div>
        </section>

        <section
          className="kd-card"
          style={{ background: KICK_THEME.card, borderColor: KICK_THEME.border }}
        >
          <div style={{ marginBottom: '10px' }}>
            <h2 className="kd-section-title">Opt-In Auto-Claim &amp; Safety Guardrails</h2>
            <p className="kd-muted kd-subtext">
              Disabled by default. Only interacts with visible reward claim buttons inside the
              Keeper tab.
            </p>
          </div>

          <div
            className="kd-alert"
            style={{
              background: 'rgba(245, 158, 11, 0.12)',
              borderColor: 'rgba(245, 158, 11, 0.45)',
              color: '#FDE68A',
              marginBottom: '12px',
            }}
          >
            <strong>Risk &amp; Safety Notice:</strong> Automated clicking carries UI-change and
            account-policy risks. Auto-Claim NEVER attempts to bypass login walls, Cloudflare
            challenges, or CAPTCHAs — if any verification challenge appears, Keeper immediately
            aborts, disables Auto-Claim, halts reloads/switching, and notifies Action Needed.
          </div>

          <label className="kd-toggle-row" style={{ marginBottom: '16px' }}>
            <div>
              <div style={{ fontWeight: 700 }}>
                Enable Opt-In Auto-Claim ({state.keeperConfig.autoClaimEnabled ? 'ON' : 'OFF'})
              </div>
              <div className="kd-muted" style={{ fontSize: '11px' }}>
                Attempts at most one safe claim per cycle on the active Keeper tab when a claim
                button is visible.
              </div>
            </div>
            <input
              type="checkbox"
              checked={state.keeperConfig.autoClaimEnabled}
              onChange={(e) => void handleAutoClaimToggle(e.target.checked)}
            />
          </label>

          <div style={{ borderTop: `1px solid ${KICK_THEME.border}`, paddingTop: '12px' }}>
            <h3 className="kd-section-title" style={{ fontSize: '14px', marginBottom: '6px' }}>
              Data Portability (JSON &amp; CSV)
            </h3>
            <div className="kd-row" style={{ gap: '8px', flexWrap: 'wrap', marginBottom: '12px' }}>
              <button
                type="button"
                className="kd-btn kd-btn-primary"
                onClick={() =>
                  downloadTextFile(
                    'kick-tracker-backup.json',
                    exportStateToJson(state),
                    'application/json',
                  )
                }
              >
                Export Full JSON
              </button>
              <button
                type="button"
                className="kd-btn"
                onClick={() =>
                  downloadTextFile(
                    'kick-rewards.csv',
                    exportRewardsToCsv(state.rewardUnpacks),
                    'text/csv;charset=utf-8',
                  )
                }
              >
                Export Rewards CSV
              </button>
              <button
                type="button"
                className="kd-btn"
                onClick={() =>
                  downloadTextFile(
                    'kick-channels.csv',
                    exportChannelsToCsv(state.channelStats),
                    'text/csv;charset=utf-8',
                  )
                }
              >
                Export Channels CSV
              </button>
            </div>

            <div className="kd-subcard">
              <div className="kd-row" style={{ marginBottom: '8px', flexWrap: 'wrap', gap: '8px' }}>
                <strong style={{ fontSize: '13px' }}>Import JSON Backup</strong>
                <div className="kd-row" style={{ gap: '6px' }}>
                  <button
                    type="button"
                    className={importMode === 'merge' ? 'kd-seg kd-seg-active' : 'kd-seg'}
                    onClick={() => setImportMode('merge')}
                  >
                    Merge
                  </button>
                  <button
                    type="button"
                    className={importMode === 'replace' ? 'kd-seg kd-seg-active' : 'kd-seg'}
                    onClick={() => setImportMode('replace')}
                  >
                    Replace
                  </button>
                </div>
              </div>

              <label className="kd-field">
                <span>
                  Choose backup `.json` file ({importMode === 'merge' ? 'deduplicates & merges history' : 'replaces entire state'})
                </span>
                <input
                  type="file"
                  accept=".json,application/json"
                  disabled={busy}
                  className="kd-input"
                  onChange={(e) => void handleImportFile(e)}
                />
              </label>

              {importFeedback && (
                <div
                  className="kd-alert"
                  style={
                    importFeedback.tone === 'success'
                      ? {
                          marginTop: '8px',
                          background: 'rgba(83, 252, 24, 0.12)',
                          borderColor: 'rgba(83, 252, 24, 0.35)',
                          color: KICK_THEME.accent,
                        }
                      : { marginTop: '8px' }
                  }
                >
                  {importFeedback.message}
                </div>
              )}
            </div>
          </div>
        </section>
      </div>

      <AutoChatSettings
        autoChat={state.autoChat}
        onUpdateConfig={onUpdateAutoChatConfig}
        onClearLog={onClearAutoChatLog}
      />

      <section
        className="kd-card"
        style={{ background: KICK_THEME.card, borderColor: KICK_THEME.border }}
      >
        <div className="kd-row" style={{ marginBottom: '12px', flexWrap: 'wrap', gap: '10px' }}>
          <div>
            <h2 className="kd-section-title">Debug Payload Inspector</h2>
            <p className="kd-muted kd-subtext">
              Inspect the last 30 sanitized Kick API and DOM captures (auth tokens and cookies are
              stripped).
            </p>
          </div>
          <label className="kd-check">
            <input
              type="checkbox"
              checked={state.uiPrefs.debugCaptureEnabled}
              onChange={(e) => void handleDebugCaptureToggle(e.target.checked)}
            />
            <span>Enable Sanitized Debug Captures</span>
          </label>
        </div>

        {debugCapturesNewestFirst.length === 0 ? (
          <div className="kd-empty">
            No debug captures stored yet. Enable debug captures above and visit kick.com to inspect
            payloads.
          </div>
        ) : (
          <div className="kd-stack" style={{ gap: '10px' }}>
            {debugCapturesNewestFirst.map((capture, idx) => (
              <div
                key={`${capture.capturedAt}-${capture.endpointOrSelector}-${idx}`}
                className="kd-subcard"
              >
                <div className="kd-row" style={{ marginBottom: '6px', flexWrap: 'wrap' }}>
                  <div className="kd-row" style={{ gap: '8px' }}>
                    <span
                      className="kd-badge kd-mono"
                      style={{
                        color: capture.channel === 'api' ? KICK_THEME.accent : '#60A5FA',
                        borderColor:
                          capture.channel === 'api'
                            ? 'rgba(83, 252, 24, 0.35)'
                            : 'rgba(59, 130, 246, 0.4)',
                      }}
                    >
                      {capture.channel.toUpperCase()}
                    </span>
                    <strong className="kd-mono">{capture.endpointOrSelector}</strong>
                  </div>
                  <span className="kd-muted kd-mono" style={{ fontSize: '11px' }}>
                    {formatDateTimeCompact(capture.capturedAt)}
                  </span>
                </div>
                <pre className="kd-pre kd-mono">
                  {JSON.stringify(capture.sanitizedPreview, null, 2)}
                </pre>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
