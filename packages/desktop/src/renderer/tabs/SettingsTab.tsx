import { useEffect, useMemo, useState } from 'react';
import type {
  AppState,
  KeeperConfig,
  NotificationPrefs,
  UiPrefs,
} from '@kick-tracker/core';
import {
  MAX_AUTO_START_IDLE_MINUTES,
  MAX_XP_STAGNATION_THRESHOLD_MINUTES,
  MIN_AUTO_START_IDLE_MINUTES,
  MIN_XP_STAGNATION_THRESHOLD_MINUTES,
  type DesktopConfig,
} from '../../shared/desktopConfig.js';
import type {
  BrowserLoginTarget,
  DesktopDialogResult,
  DesktopImportDialogResult,
  DesktopRendererAction,
  DesktopRuntimeStatus,
  DesktopUpdateCheckResult,
} from '../../shared/ipc.js';
import { KICK_THEME } from '../theme.js';
import { CollapsibleSection } from '../components/CollapsibleSection.js';
import { APP_VERSION } from '../appVersion.js';
import {
  BrowserSignInProgress,
  ExtensionSetupGuide,
  browserButtonLabel,
} from '../components/BrowserSignIn.js';
import {
  formatDateTimeCompact,
  getKickDesktopApi,
  type DesktopActionOutcome,
} from '../desktopView.js';

export type SettingsSectionFilter = 'all' | 'kick' | 'twitch' | 'app';

export interface SettingsTabProps {
  state: AppState;
  desktopConfig: DesktopConfig;
  status?: DesktopRuntimeStatus;
  initialSection?: SettingsSectionFilter;
  externalSection?: { section: SettingsSectionFilter; nonce: number } | null;
  onDispatch?: (action: DesktopRendererAction) => Promise<DesktopActionOutcome>;
  onOpenInAppLogin?: () => Promise<DesktopActionOutcome>;
  onStartBrowserLogin?: (browser?: BrowserLoginTarget) => Promise<DesktopActionOutcome>;
  onCancelBrowserLogin?: () => Promise<DesktopActionOutcome>;
  onOpenExtensionFolder?: () => Promise<DesktopActionOutcome>;
  onCopySignInHelp?: (
    what: 'extensions_url' | 'extension_folder',
  ) => Promise<DesktopActionOutcome>;
  onOpenKickWindow?: () => Promise<DesktopActionOutcome>;
  onClearKickSession?: () => Promise<DesktopActionOutcome>;
  onImportKickCookie?: (cookieValue: string) => Promise<DesktopActionOutcome>;
  onUpdateUiPrefs: (patch: Partial<UiPrefs>) => Promise<DesktopActionOutcome>;
  onUpdateStreakResetHour: (resetHourLocal: number) => Promise<DesktopActionOutcome>;
  onUpdateKeeperConfig: (patch: Partial<KeeperConfig>) => Promise<DesktopActionOutcome>;
  onUpdateDesktopConfig: (patch: Partial<DesktopConfig>) => Promise<DesktopActionOutcome>;
  onExportJsonDialog: () => Promise<DesktopDialogResult>;
  onImportJsonDialog: (mode: 'merge' | 'replace') => Promise<DesktopImportDialogResult>;
  onExportCsvDialog: (kind: 'rewards' | 'channels') => Promise<DesktopDialogResult>;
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
    description: 'Notify once per cycle via Windows notifications when your daily reward opens.',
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

export function SettingsTab({
  state,
  desktopConfig,
  status,
  initialSection,
  externalSection = null,
  onDispatch,
  onOpenInAppLogin,
  onStartBrowserLogin,
  onCancelBrowserLogin,
  onOpenExtensionFolder,
  onCopySignInHelp,
  onOpenKickWindow,
  onClearKickSession,
  onImportKickCookie,
  onUpdateUiPrefs,
  onUpdateStreakResetHour,
  onUpdateKeeperConfig,
  onUpdateDesktopConfig,
  onExportJsonDialog,
  onImportJsonDialog,
  onExportCsvDialog,
}: SettingsTabProps) {
  const [warningHoursDraft, setWarningHoursDraft] = useState<string>(
    String(state.uiPrefs.notifications.streakWarningHoursBeforeReset),
  );
  const [resetHourDraft, setResetHourDraft] = useState<string>(
    String(state.streakState.resetHourLocal),
  );
  const [stagnationDraft, setStagnationDraft] = useState<string>(
    String(desktopConfig.xpStagnationThresholdMinutes),
  );
  const [idleMinutesDraft, setIdleMinutesDraft] = useState<string>(
    String(desktopConfig.autoStartOnIdleMinutes),
  );
  const [cutoffHourDraft, setCutoffHourDraft] = useState<string>(
    state.keeperConfig.autoClaimCutoffHourLocal !== null
      ? String(state.keeperConfig.autoClaimCutoffHourLocal)
      : '',
  );
  const [cookieDraft, setCookieDraft] = useState<string>('');
  const [importMode, setImportMode] = useState<'merge' | 'replace'>('merge');
  const [syncFeedback, setSyncFeedback] = useState<{
    tone: 'success' | 'error';
    message: string;
  } | null>(null);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [busy, setBusy] = useState<boolean>(false);
  const [updateResult, setUpdateResult] = useState<DesktopUpdateCheckResult | null>(null);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [updateBusy, setUpdateBusy] = useState<'checking' | 'installing' | null>(null);
  const [tokenDraft, setTokenDraft] = useState<string>('');
  const [discordTokenDraft, setDiscordTokenDraft] = useState<string>('');
  const [discordChannelDraft, setDiscordChannelDraft] = useState<string>(
    desktopConfig.discordChannelId ?? '',
  );
  const [section, setSection] = useState<SettingsSectionFilter>(initialSection ?? 'all');
  const [twitchCookieDraft, setTwitchCookieDraft] = useState<string>('');

  useEffect(() => {
    if (initialSection) setSection(initialSection);
  }, [initialSection]);

  useEffect(() => {
    if (externalSection) setSection(externalSection.section);
  }, [externalSection]);

  const showKick = section === 'all' || section === 'kick';
  const showTwitch = section === 'all' || section === 'twitch';
  const showApp = section === 'all' || section === 'app';
  const twitchState = state.twitch;
  const twitchStatus = status?.twitch;

  useEffect(() => {
    setWarningHoursDraft(String(state.uiPrefs.notifications.streakWarningHoursBeforeReset));
  }, [state.uiPrefs.notifications.streakWarningHoursBeforeReset]);

  useEffect(() => {
    setResetHourDraft(String(state.streakState.resetHourLocal));
  }, [state.streakState.resetHourLocal]);

  useEffect(() => {
    setStagnationDraft(String(desktopConfig.xpStagnationThresholdMinutes));
  }, [desktopConfig.xpStagnationThresholdMinutes]);

  useEffect(() => {
    setIdleMinutesDraft(String(desktopConfig.autoStartOnIdleMinutes));
  }, [desktopConfig.autoStartOnIdleMinutes]);

  useEffect(() => {
    setCutoffHourDraft(
      state.keeperConfig.autoClaimCutoffHourLocal !== null
        ? String(state.keeperConfig.autoClaimCutoffHourLocal)
        : '',
    );
  }, [state.keeperConfig.autoClaimCutoffHourLocal]);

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

  const handleStartMinimizedToggle = async (checked: boolean): Promise<void> => {
    setSettingsError(null);
    const res = await onUpdateDesktopConfig({ startMinimizedToTray: checked });
    if (!res.ok) setSettingsError(res.error);
  };

  const handleAutoStartOnIdleToggle = async (checked: boolean): Promise<void> => {
    setSettingsError(null);
    const res = await onUpdateDesktopConfig({ autoStartOnIdleEnabled: checked });
    if (!res.ok) setSettingsError(res.error);
  };

  const handleIdleMinutesChange = async (rawValue: string): Promise<void> => {
    setIdleMinutesDraft(rawValue);
    if (rawValue.trim() === '') return;
    const parsed = Number(rawValue);
    if (!Number.isFinite(parsed)) return;
    const clamped = Math.min(
      MAX_AUTO_START_IDLE_MINUTES,
      Math.max(MIN_AUTO_START_IDLE_MINUTES, Math.round(parsed)),
    );
    setSettingsError(null);
    const res = await onUpdateDesktopConfig({ autoStartOnIdleMinutes: clamped });
    if (!res.ok) setSettingsError(res.error);
  };

  const handleStagnationMinutesChange = async (rawValue: string): Promise<void> => {
    setStagnationDraft(rawValue);
    if (rawValue.trim() === '') return;
    const parsed = Number(rawValue);
    if (!Number.isFinite(parsed)) return;
    const clamped = Math.min(
      MAX_XP_STAGNATION_THRESHOLD_MINUTES,
      Math.max(MIN_XP_STAGNATION_THRESHOLD_MINUTES, Math.round(parsed)),
    );
    setSettingsError(null);
    const res = await onUpdateDesktopConfig({ xpStagnationThresholdMinutes: clamped });
    if (!res.ok) setSettingsError(res.error);
  };

  const handleAutoClaimToggle = async (checked: boolean): Promise<void> => {
    setSettingsError(null);
    const res = await onUpdateKeeperConfig({ autoClaimEnabled: checked });
    if (!res.ok) setSettingsError(res.error);
  };

  const handleAutoClaimDropsToggle = async (checked: boolean): Promise<void> => {
    setSettingsError(null);
    const res = await onUpdateKeeperConfig({ autoClaimDropsEnabled: checked });
    if (!res.ok) setSettingsError(res.error);
  };

  const handleCutoffHourChange = async (val: string): Promise<void> => {
    setCutoffHourDraft(val);
    if (!val.trim()) {
      await onUpdateKeeperConfig({ autoClaimCutoffHourLocal: null });
      return;
    }
    const parsed = parseInt(val, 10);
    if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 23) {
      await onUpdateKeeperConfig({ autoClaimCutoffHourLocal: parsed });
    }
  };

  const handleDebugCaptureToggle = async (checked: boolean): Promise<void> => {
    setSettingsError(null);
    const res = await onUpdateUiPrefs({ debugCaptureEnabled: checked });
    if (!res.ok) setSettingsError(res.error);
  };

  const handleExportJson = async (): Promise<void> => {
    setBusy(true);
    setSyncFeedback(null);
    try {
      const res = await onExportJsonDialog();
      if (!res.ok) {
        setSyncFeedback({ tone: 'error', message: res.error ?? 'Failed to export JSON backup.' });
      } else if (!res.canceled && res.filePath) {
        setSyncFeedback({ tone: 'success', message: `Exported JSON backup to ${res.filePath}` });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleExportCsv = async (kind: 'rewards' | 'channels'): Promise<void> => {
    setBusy(true);
    setSyncFeedback(null);
    try {
      const res = await onExportCsvDialog(kind);
      if (!res.ok) {
        setSyncFeedback({ tone: 'error', message: res.error ?? `Failed to export ${kind} CSV.` });
      } else if (!res.canceled && res.filePath) {
        setSyncFeedback({ tone: 'success', message: `Exported ${kind} CSV to ${res.filePath}` });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleImportJson = async (mode: 'merge' | 'replace'): Promise<void> => {
    setBusy(true);
    setSyncFeedback(null);
    try {
      const res = await onImportJsonDialog(mode);
      if (!res.ok) {
        setSyncFeedback({ tone: 'error', message: res.error ?? 'Failed to import JSON backup.' });
      } else if (!res.canceled) {
        setSyncFeedback({
          tone: 'success',
          message: `Imported ${res.filePath ?? 'backup'} (${mode} mode) successfully.`,
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleStartBrowserLogin = async (): Promise<void> => {
    if (!onStartBrowserLogin) return;
    setBusy(true);
    setSettingsError(null);
    setSyncFeedback(null);
    try {
      // Browsers that can't run the companion extension (Firefox) sign in via Edge.
      const res = await onStartBrowserLogin(
        status?.browserAuth?.browser?.supportsExtension === false ? 'edge' : undefined,
      );
      if (!res.ok) setSettingsError(res.error);
    } finally {
      setBusy(false);
    }
  };

  const handleCancelBrowserLogin = async (): Promise<void> => {
    if (!onCancelBrowserLogin) return;
    setBusy(true);
    setSettingsError(null);
    try {
      const res = await onCancelBrowserLogin();
      if (!res.ok) setSettingsError(res.error);
    } finally {
      setBusy(false);
    }
  };

  const handleOpenExtensionFolder = async (): Promise<void> => {
    if (!onOpenExtensionFolder) return;
    setBusy(true);
    setSettingsError(null);
    try {
      const res = await onOpenExtensionFolder();
      if (!res.ok) setSettingsError(res.error);
    } finally {
      setBusy(false);
    }
  };

  const handleOpenKickWindow = async (): Promise<void> => {
    if (!onOpenKickWindow) return;
    setBusy(true);
    setSettingsError(null);
    try {
      const res = await onOpenKickWindow();
      if (!res.ok) setSettingsError(res.error);
    } finally {
      setBusy(false);
    }
  };

  const handleClearKickSession = async (): Promise<void> => {
    if (!onClearKickSession) return;
    setBusy(true);
    setSettingsError(null);
    setSyncFeedback(null);
    try {
      const res = await onClearKickSession();
      if (!res.ok) {
        setSettingsError(res.error);
      } else {
        setSyncFeedback({
          tone: 'success',
          message: 'Kick session cleared. All local cookies and storage have been reset.',
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleCheckForUpdates = async (): Promise<void> => {
    const api = getKickDesktopApi();
    if (!api) {
      setUpdateError('Update checks are only available in the desktop app.');
      return;
    }
    setUpdateBusy('checking');
    setUpdateError(null);
    try {
      const res = await api.checkForUpdates();
      setUpdateResult(res);
      if (!res.ok) setUpdateError(res.error ?? 'Failed to check for updates.');
    } catch (err) {
      setUpdateError(err instanceof Error ? err.message : 'Failed to check for updates.');
    } finally {
      setUpdateBusy(null);
    }
  };

  const handleInstallUpdate = async (downloadUrl: string): Promise<void> => {
    const api = getKickDesktopApi();
    if (!api) return;
    setUpdateBusy('installing');
    setUpdateError(null);
    try {
      const res = await api.installUpdate(downloadUrl);
      if (!res.ok) setUpdateError(res.error ?? 'Failed to download the update.');
    } catch (err) {
      setUpdateError(err instanceof Error ? err.message : 'Failed to download the update.');
    } finally {
      setUpdateBusy(null);
    }
  };

  const handleOpenReleases = async (): Promise<void> => {
    const api = getKickDesktopApi();
    if (!api) {
      setUpdateError('Desktop IPC bridge is unavailable.');
      return;
    }
    setUpdateError(null);
    try {
      await api.openReleasesPage();
    } catch (err) {
      setUpdateError(err instanceof Error ? err.message : 'Failed to open the releases page.');
    }
  };

  const handleSaveToken = async (): Promise<void> => {
    const trimmed = tokenDraft.trim();
    if (!trimmed) return;
    setUpdateError(null);
    const res = await onUpdateDesktopConfig({ githubUpdateToken: trimmed });
    if (!res.ok) {
      setUpdateError(res.error);
    } else {
      setTokenDraft('');
    }
  };

  const handleClearToken = async (): Promise<void> => {
    setUpdateError(null);
    const res = await onUpdateDesktopConfig({ githubUpdateToken: null });
    if (!res.ok) setUpdateError(res.error);
  };

  const handleImportCookie = async (): Promise<void> => {
    if (!onImportKickCookie) return;
    const trimmed = cookieDraft.trim();
    if (!trimmed) {
      setSettingsError('Please paste your session_token cookie value first.');
      return;
    }
    setBusy(true);
    setSettingsError(null);
    setSyncFeedback(null);
    try {
      const res = await onImportKickCookie(trimmed);
      if (!res.ok) {
        setSettingsError(res.error);
      } else {
        setCookieDraft('');
        setSyncFeedback({
          tone: 'success',
          message: 'Cookie imported and saved securely! Kick Tracker will remember your session across restarts.',
        });
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="kd-stack">
      <section className="kd-card" style={{ background: KICK_THEME.card, borderColor: KICK_THEME.border, padding: '12px 16px' }}>
        <div className="kd-row" style={{ flexWrap: 'wrap', gap: '8px', justifyContent: 'space-between' }}>
          <div>
            <strong style={{ fontSize: '14px' }}>Settings Category</strong>
            <span className="kd-muted" style={{ fontSize: '12px', marginLeft: '10px' }}>
              Kick, Twitch, and App settings are separated below.
            </span>
          </div>
          <div className="kd-row" style={{ gap: '6px', flexWrap: 'wrap' }}>
            {(
              [
                { id: 'kick', label: 'Kick Settings' },
                { id: 'twitch', label: 'Twitch Settings' },
                { id: 'app', label: 'App & Updates' },
                { id: 'all', label: 'Show All' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                className={
                  section === opt.id
                    ? opt.id === 'twitch'
                      ? 'kd-btn kd-btn-twitch-primary'
                      : 'kd-btn kd-btn-primary'
                    : 'kd-btn'
                }
                aria-pressed={section === opt.id}
                onClick={() => setSection(opt.id)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </section>

      {settingsError && <div className="kd-alert">{settingsError}</div>}
      {syncFeedback && (
        <div className={`kd-alert ${syncFeedback.tone === 'success' ? 'kd-alert-success' : ''}`}>
          {syncFeedback.message}
        </div>
      )}

      {showKick && (
      <CollapsibleSection
        title="Kick Account & Authentication"
        subtitle="Manage your Kick authentication state and session cookies for tracking and rewards."
        defaultOpen={true}
        summaryRight={
          <div className="kd-row" style={{ gap: '8px' }}>
            {status && (
              <span className="kd-muted" style={{ fontSize: '11px' }}>
                Preview Window: {status.isKickWindowVisible ? 'Open' : 'Hidden'}
              </span>
            )}
            {state.profileProgress?.username ? (
              <span
                className="kd-badge"
                style={{
                  color: KICK_THEME.accent,
                  borderColor: 'rgba(83, 252, 24, 0.4)',
                  background: 'rgba(83, 252, 24, 0.1)',
                }}
              >
                Logged in as @{state.profileProgress.username}
              </span>
            ) : state.keeperRuntime.playbackState === 'auth_blocked' ? (
              <span
                className="kd-badge"
                style={{
                  color: '#EF4444',
                  borderColor: 'rgba(239, 68, 68, 0.4)',
                  background: 'rgba(239, 68, 68, 0.12)',
                }}
              >
                Auth Needed / Blocked
              </span>
            ) : status?.hasSavedSessionCookie ? (
              <span
                className="kd-badge"
                style={{
                  color: KICK_THEME.accent,
                  borderColor: 'rgba(83, 252, 24, 0.4)',
                  background: 'rgba(83, 252, 24, 0.1)',
                }}
              >
                Session Saved
              </span>
            ) : (
              <span
                className="kd-badge"
                style={{
                  color: '#9CA3AF',
                  borderColor: '#24292E',
                  background: '#0B0E0F',
                }}
              >
                Not Logged In
              </span>
            )}
          </div>
        }
      >

        <div
          className="kd-stack"
          style={{
            gap: '10px',
            padding: '12px',
            background: '#0B0E0F',
            borderRadius: '8px',
            border: `1px solid ${KICK_THEME.border}`,
          }}
        >
          <div className="kd-row" style={{ flexWrap: 'wrap', gap: '10px' }}>
            <div style={{ flex: '1 1 300px' }}>
              <div style={{ fontSize: '13px', fontWeight: 700, marginBottom: '4px' }}>
                Sign in with Browser (Recommended)
              </div>
              <div className="kd-muted" style={{ fontSize: '11px', lineHeight: '1.45' }}>
                Uses {status?.browserAuth?.browser && status.browserAuth.browser.id !== 'unknown'
                  ? status.browserAuth.browser.supportsExtension
                    ? status.browserAuth.browser.name
                    : 'Microsoft Edge'
                  : 'your browser'}{' '}
                so Google, Apple, Passkey, and 2FA sign-in work smoothly.
              </div>
              <div
                className="kd-row"
                style={{
                  gap: '6px',
                  flexWrap: 'wrap',
                  justifyContent: 'flex-start',
                  marginTop: '8px',
                  fontSize: '11px',
                }}
              >
                <span className="kd-badge">1. Click Sign in with Browser</span>
                <span className="kd-muted">→</span>
                <span className="kd-badge">2. Log in on Kick.com</span>
                <span className="kd-muted">→</span>
                <span className="kd-badge" style={{ color: KICK_THEME.accent }}>
                  3. Connected automatically
                </span>
              </div>
            </div>
            <div className="kd-row" style={{ gap: '8px', flexWrap: 'wrap' }}>
              {onOpenInAppLogin && (
                <button
                  type="button"
                  className="kd-btn kd-btn-primary"
                  disabled={busy}
                  onClick={() => {
                    setBusy(true);
                    setSettingsError(null);
                    setSyncFeedback(null);
                    void onOpenInAppLogin()
                      .then((res) => {
                        if (!res.ok) setSettingsError(res.error);
                      })
                      .finally(() => setBusy(false));
                  }}
                >
                  Sign in Inside App (Email / Password)
                </button>
              )}
              <button
                type="button"
                className={onOpenInAppLogin ? 'kd-btn' : 'kd-btn kd-btn-primary'}
                disabled={busy}
                onClick={() => void handleStartBrowserLogin()}
              >
                {status?.browserAuth?.browser?.supportsExtension === false
                  ? 'Sign in with Edge'
                  : `Sign in with ${browserButtonLabel(status?.browserAuth?.browser)}`}
              </button>
              <button
                type="button"
                className="kd-btn"
                disabled={busy}
                onClick={() => void handleOpenKickWindow()}
              >
                Open Kick Window
              </button>
              <button
                type="button"
                className="kd-btn kd-btn-danger"
                disabled={busy}
                onClick={() => void handleClearKickSession()}
              >
                Log Out
              </button>
            </div>
          </div>

          {status?.browserAuth?.phase === 'waiting' && (
            <div
              className="kd-row"
              style={{
                flexWrap: 'wrap',
                gap: '8px',
                padding: '8px 10px',
                borderRadius: '8px',
                background: 'rgba(245, 158, 11, 0.1)',
                border: '1px solid rgba(245, 158, 11, 0.35)',
                color: '#FDE68A',
                fontSize: '12px',
              }}
            >
              <div style={{ flex: '1 1 260px' }}>
                <BrowserSignInProgress auth={status.browserAuth} />
                <div style={{ marginTop: '6px' }}>
                  {status.browserAuth.message ?? 'Waiting for you to sign in to Kick in your browser...'}
                </div>
              </div>
              <button
                type="button"
                className="kd-btn"
                disabled={busy}
                onClick={() => void handleCancelBrowserLogin()}
              >
                Cancel
              </button>
            </div>
          )}

          {status?.browserAuth?.phase === 'connected' && (
            <div
              className="kd-alert kd-alert-success"
              style={{ marginBottom: 0, padding: '8px 10px', fontSize: '12px' }}
            >
              {status.browserAuth.message ??
                'Signed in via browser extension and saved Kick session securely.'}
            </div>
          )}

          {(status?.browserAuth?.phase === 'expired' || status?.browserAuth?.phase === 'error') &&
            status.browserAuth.message && (
              <div className="kd-alert" style={{ marginBottom: 0, padding: '8px 10px' }}>
                {status.browserAuth.message}
              </div>
            )}

          <details
            open={
              !status?.hasSavedSessionCookie ||
              Boolean(status?.browserAuth?.needsExtensionSetup)
            }
            style={{
              borderTop: `1px solid ${KICK_THEME.border}`,
              paddingTop: '8px',
            }}
          >
            <summary
              style={{
                cursor: 'pointer',
                fontSize: '12px',
                fontWeight: 600,
                color: '#E5E7EB',
              }}
            >
              First-Time Browser Extension Setup (
              {status?.browserAuth?.browser && status.browserAuth.browser.id !== 'unknown'
                ? status.browserAuth.browser.supportsExtension
                  ? status.browserAuth.browser.name
                  : 'Microsoft Edge'
                : 'Chrome / Edge / Opera GX'}
              )
            </summary>
            <div style={{ marginTop: '8px' }}>
              <ExtensionSetupGuide
                auth={status?.browserAuth}
                busy={busy}
                {...(onCopySignInHelp ? { onCopy: onCopySignInHelp } : {})}
                {...(onOpenExtensionFolder
                  ? {
                      onOpenFolder: async () => {
                        await handleOpenExtensionFolder();
                        return { ok: true as const };
                      },
                    }
                  : {})}
                {...(onStartBrowserLogin ? { onRetry: (browser?: BrowserLoginTarget) => onStartBrowserLogin(browser) } : {})}
              />
            </div>
          </details>
        </div>

        <div style={{ borderTop: `1px solid ${KICK_THEME.border}`, paddingTop: '12px', marginTop: '12px' }}>
          {status?.hasSavedSessionCookie ? (
            <div
              className="kd-alert"
              style={{
                background: 'rgba(83, 252, 24, 0.08)',
                borderColor: 'rgba(83, 252, 24, 0.3)',
                color: KICK_THEME.accent,
                marginBottom: '8px',
                fontSize: '12px',
              }}
            >
              <strong>Remembered Session Active:</strong>{' '}
              {(status.savedCookieNames ?? []).slice(0, 4).join(', ')}
              {(status.savedCookieNames ?? []).length > 4
                ? ` +${status.savedCookieNames.length - 4} more`
                : ''}{' '}
              — Saved securely on this PC and restored automatically on startup.
            </div>
          ) : (status?.savedCookieCount ?? 0) > 0 ? (
            <div
              className="kd-alert"
              style={{
                background: 'rgba(245, 158, 11, 0.08)',
                borderColor: 'rgba(245, 158, 11, 0.3)',
                color: '#FBBF24',
                marginBottom: '8px',
                fontSize: '12px',
              }}
            >
              Only guest cookies are saved ({(status?.savedCookieNames ?? []).slice(0, 3).join(', ')}) — click{' '}
              <strong>Sign in with Browser</strong> (or import your <code>session_token</code> below) to stay logged in.
            </div>
          ) : null}

          <details>
            <summary
              style={{
                cursor: 'pointer',
                fontSize: '12px',
                fontWeight: 600,
                color: '#9CA3AF',
              }}
            >
              Advanced: Manual Cookie Import (Fallback)
            </summary>
            <div style={{ marginTop: '8px' }}>
              <p className="kd-muted kd-subtext" style={{ marginBottom: '8px' }}>
                If the browser extension cannot connect, open Kick.com in your browser while logged
                in → press <code>F12</code> → <strong>Application</strong> → <strong>Cookies</strong>{' '}
                → <code>https://kick.com</code> → copy your <code>session_token</code> value and paste
                it below.
              </p>
              <div className="kd-stack" style={{ gap: '8px' }}>
                <textarea
                  className="kd-input kd-mono"
                  rows={2}
                  placeholder="Paste session_token value (e.g. 123456%7C...) or full Cookie header from your browser"
                  value={cookieDraft}
                  onChange={(e) => setCookieDraft(e.target.value)}
                />
                <div className="kd-row" style={{ justifyContent: 'flex-end', gap: '8px' }}>
                  <button
                    type="button"
                    className="kd-btn kd-btn-primary"
                    disabled={busy || !cookieDraft.trim()}
                    onClick={() => void handleImportCookie()}
                  >
                    Import Cookie
                  </button>
                </div>
              </div>
            </div>
          </details>
        </div>
      </CollapsibleSection>
      )}

      {showTwitch && (
        <CollapsibleSection
          title="Twitch Account & Automation Settings"
          subtitle="Manage your Twitch session, Drops farming, Channel Points auto-claim, and 160p eco mode."
          defaultOpen={true}
          summaryRight={
            <span
              className="kd-badge kd-mono"
              style={
                twitchStatus?.hasSavedSessionCookie
                  ? { color: '#C084FC', borderColor: 'rgba(145, 70, 255, 0.45)', background: 'rgba(145, 70, 255, 0.14)' }
                  : undefined
              }
            >
              {twitchState?.runtime.username
                ? `@${twitchState.runtime.username}`
                : twitchStatus?.hasSavedSessionCookie
                  ? 'Signed in'
                  : 'Not signed in'}
            </span>
          }
        >
          <div className="kd-stack" style={{ gap: '10px' }}>
            {onDispatch && (
              <div className="kd-row" style={{ gap: '8px', flexWrap: 'wrap', justifyContent: 'flex-start' }}>
                <button
                  type="button"
                  className="kd-btn kd-btn-twitch-primary"
                  disabled={busy}
                  onClick={() => void onDispatch({ type: 'TWITCH_OPEN_LOGIN' })}
                >
                  Sign In to Twitch
                </button>
                <button
                  type="button"
                  className="kd-btn"
                  disabled={busy}
                  onClick={() => void onDispatch({ type: 'TWITCH_TOGGLE_WINDOW' })}
                >
                  {twitchStatus?.isWindowVisible ? 'Hide Twitch Window' : 'Open Twitch Window'}
                </button>
                <button
                  type="button"
                  className="kd-btn kd-btn-danger"
                  disabled={busy}
                  onClick={() => void onDispatch({ type: 'TWITCH_CLEAR_SESSION' })}
                >
                  Log Out Twitch
                </button>
              </div>
            )}

            {onDispatch && twitchState && (
              <div className="kd-stack" style={{ gap: '8px' }}>
                {(
                  [
                    {
                      key: 'autoDropsEnabled',
                      label: 'Auto-Farm Twitch Drops',
                      desc: 'Follow the Twitch Drops queue and switch channels automatically.',
                    },
                    {
                      key: 'autoClaimDropsEnabled',
                      label: 'Auto-Claim Completed Twitch Drops',
                      desc: 'Automatically claim completed Twitch drop rewards.',
                    },
                    {
                      key: 'autoClaimChannelPointsEnabled',
                      label: 'Auto-Claim Channel Points Chests',
                      desc: 'Automatically click the Channel Points bonus chest when it appears.',
                    },
                    {
                      key: 'ecoMode160p',
                      label: 'Twitch Eco Mode (160p)',
                      desc: 'Force lowest 160p stream quality to minimize CPU and bandwidth.',
                    },
                    {
                      key: 'tabMute',
                      label: 'Mute Twitch Audio',
                      desc: 'Keep the background Twitch player muted.',
                    },
                  ] as const
                ).map((item) => (
                  <label key={item.key} className="kd-toggle-row">
                    <div>
                      <div style={{ fontWeight: 600 }}>{item.label}</div>
                      <div className="kd-muted" style={{ fontSize: '11px' }}>
                        {item.desc}
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={Boolean(twitchState.config[item.key])}
                      disabled={busy}
                      onChange={(e) =>
                        void onDispatch({
                          type: 'TWITCH_UPDATE_CONFIG',
                          patch: { [item.key]: e.target.checked },
                        })
                      }
                    />
                  </label>
                ))}
              </div>
            )}

            {onDispatch && (
              <div className="kd-row" style={{ gap: '8px', flexWrap: 'nowrap' }}>
                <input
                  type="password"
                  className="kd-input kd-mono"
                  placeholder="Optional: paste Twitch auth-token cookie"
                  value={twitchCookieDraft}
                  onChange={(e) => setTwitchCookieDraft(e.target.value)}
                />
                <button
                  type="button"
                  className="kd-btn"
                  disabled={busy || !twitchCookieDraft.trim()}
                  onClick={() => {
                    setBusy(true);
                    void onDispatch({ type: 'TWITCH_IMPORT_COOKIE', cookieValue: twitchCookieDraft.trim() })
                      .then((res) => {
                        if (!res.ok) setSettingsError(res.error);
                        else setTwitchCookieDraft('');
                      })
                      .finally(() => setBusy(false));
                  }}
                >
                  Import Twitch Cookie
                </button>
              </div>
            )}
          </div>
        </CollapsibleSection>
      )}

      {showApp && (
      <>
      <CollapsibleSection
        title="Windows Notifications & Desktop Startup"
        subtitle="Configure Windows notification alerts, tray startup behavior, and XP stagnation thresholds."
        defaultOpen={false}
        summaryRight={
          <span className="kd-badge kd-mono">
            Tray: {desktopConfig.startMinimizedToTray ? 'Minimized' : 'Window'}
          </span>
        }
      >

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
                <div style={{ fontWeight: 600 }}>Start Minimized to System Tray</div>
                <div className="kd-muted" style={{ fontSize: '11px' }}>
                  Keep the Dashboard window closed on launch and run silently in the system tray.
                </div>
              </div>
              <input
                type="checkbox"
                checked={desktopConfig.startMinimizedToTray}
                onChange={(e) => void handleStartMinimizedToggle(e.target.checked)}
              />
            </label>

            <label className="kd-toggle-row">
              <div>
                <div style={{ fontWeight: 600 }}>Auto-Start Background Farming When PC Is Idle</div>
                <div className="kd-muted" style={{ fontSize: '11px' }}>
                  Automatically starts signed-in Kick and Twitch background players after{' '}
                  {desktopConfig.autoStartOnIdleMinutes} minutes of PC inactivity in case you forgot
                  to turn farming on.
                </div>
              </div>
              <input
                type="checkbox"
                checked={desktopConfig.autoStartOnIdleEnabled}
                onChange={(e) => void handleAutoStartOnIdleToggle(e.target.checked)}
              />
            </label>
          </div>

          <div className="kd-grid-4">
            <label className="kd-field">
              <span>PC Idle Auto-Start (min)</span>
              <input
                type="number"
                min={MIN_AUTO_START_IDLE_MINUTES}
                max={MAX_AUTO_START_IDLE_MINUTES}
                step={1}
                disabled={!desktopConfig.autoStartOnIdleEnabled}
                className="kd-input kd-mono"
                value={idleMinutesDraft}
                onChange={(e) => void handleIdleMinutesChange(e.target.value)}
              />
            </label>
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

            <label className="kd-field">
              <span>XP Stagnation Warning Threshold (min)</span>
              <input
                type="number"
                min={MIN_XP_STAGNATION_THRESHOLD_MINUTES}
                max={MAX_XP_STAGNATION_THRESHOLD_MINUTES}
                step={1}
                className="kd-input kd-mono"
                value={stagnationDraft}
                onChange={(e) => void handleStagnationMinutesChange(e.target.value)}
              />
            </label>
          </div>
        </CollapsibleSection>

        <CollapsibleSection
          title="Opt-In Auto-Claim & Backup / Export"
          subtitle="Disabled by default. Only interacts with visible reward claim buttons inside the background Kick worker."
          defaultOpen={false}
          summaryRight={
            <span
              className={
                state.keeperConfig.autoClaimEnabled
                  ? 'kd-badge kd-pill-live kd-mono'
                  : 'kd-badge kd-pill-muted kd-mono'
              }
            >
              Auto-Claim: {state.keeperConfig.autoClaimEnabled ? 'ON' : 'OFF'}
            </span>
          }
        >

          <div
            className="kd-alert"
            style={{
              background: 'rgba(245, 158, 11, 0.12)',
              borderColor: 'rgba(245, 158, 11, 0.45)',
              color: '#FDE68A',
              marginBottom: '12px',
            }}
          >
            <strong>Risk &amp; Safety Notice (Disabled by default):</strong> Automated clicking
            carries UI-change and account-policy risks. Auto-Claim NEVER attempts to bypass login
            walls, Cloudflare challenges, or CAPTCHAs — if any verification challenge appears,
            Keeper immediately aborts, disables Auto-Claim, halts reloads/switching, and notifies
            Action Needed.
          </div>

          <label className="kd-toggle-row" style={{ marginBottom: '10px' }}>
            <div>
              <div style={{ fontWeight: 700 }}>
                Enable Opt-In Auto-Claim ({state.keeperConfig.autoClaimEnabled ? 'ON' : 'OFF'})
              </div>
              <div className="kd-muted" style={{ fontSize: '11px' }}>
                Automatically claims/opens Daily &amp; Watch cases via Kick&apos;s API (with safe
                DOM button fallback) when available.
              </div>
            </div>
            <input
              type="checkbox"
              checked={state.keeperConfig.autoClaimEnabled}
              onChange={(e) => void handleAutoClaimToggle(e.target.checked)}
            />
          </label>

          <label className="kd-toggle-row" style={{ marginBottom: '16px' }}>
            <div>
              <div style={{ fontWeight: 700 }}>
                Auto-Claim Completed Drops (
                {state.keeperConfig.autoClaimDropsEnabled ? 'ON' : 'OFF'})
              </div>
              <div className="kd-muted" style={{ fontSize: '11px' }}>
                Automatically claims finished Kick Drops rewards as soon as they reach 100%.
              </div>
            </div>
            <input
              type="checkbox"
              checked={Boolean(state.keeperConfig.autoClaimDropsEnabled)}
              onChange={(e) => void handleAutoClaimDropsToggle(e.target.checked)}
            />
          </label>

          <div className="kd-stack" style={{ gap: '6px', marginBottom: '16px', padding: '10px 12px', background: '#0B0E0F', borderRadius: '8px', border: `1px solid ${KICK_THEME.border}` }}>
            <label className="kd-field">
              <span style={{ fontWeight: 600 }}>Auto-Claim Cutoff Hour (0–23 Local, e.g. 23 = 11:00 PM)</span>
              <p className="kd-muted kd-subtext" style={{ margin: '2px 0 6px' }}>
                When set to 23 (11:00 PM), Auto-Claim stays dormant during the day so you can claim cases manually, and automatically claims ready cases (Sunset &amp; Daily) if unclaimed by 11:00 PM. Leave empty to claim anytime.
              </p>
              <div className="kd-row" style={{ gap: '8px', flexWrap: 'wrap' }}>
                <input
                  type="number"
                  min={0}
                  max={23}
                  step={1}
                  className="kd-input kd-mono"
                  style={{ maxWidth: '140px' }}
                  placeholder="23 (11:00 PM)"
                  value={cutoffHourDraft}
                  onChange={(e) => void handleCutoffHourChange(e.target.value)}
                />
                <button
                  type="button"
                  className="kd-btn"
                  style={{ fontSize: '11px', padding: '6px 10px' }}
                  onClick={() => void handleCutoffHourChange(cutoffHourDraft === '23' ? '' : '23')}
                >
                  {cutoffHourDraft === '23' ? 'Clear (Claim Anytime)' : 'Default: 11 PM (23:00)'}
                </button>
              </div>
            </label>
          </div>

          <div style={{ borderTop: `1px solid ${KICK_THEME.border}`, paddingTop: '12px' }}>
            <h3 className="kd-section-title" style={{ fontSize: '14px', marginBottom: '6px' }}>
              Extension Sync &amp; Data Portability (JSON &amp; CSV)
            </h3>
            <div className="kd-row" style={{ gap: '8px', flexWrap: 'wrap', marginBottom: '12px' }}>
              <button
                type="button"
                className="kd-btn kd-btn-primary"
                disabled={busy}
                onClick={() => void handleExportJson()}
              >
                Export Full JSON
              </button>
              <button
                type="button"
                className="kd-btn"
                disabled={busy}
                onClick={() => void handleExportCsv('rewards')}
              >
                Export Rewards CSV
              </button>
              <button
                type="button"
                className="kd-btn"
                disabled={busy}
                onClick={() => void handleExportCsv('channels')}
              >
                Export Channels CSV
              </button>
            </div>

            <div className="kd-subcard">
              <div className="kd-row" style={{ marginBottom: '8px', flexWrap: 'wrap', gap: '8px' }}>
                <strong style={{ fontSize: '13px' }}>Import Extension / Desktop JSON Backup</strong>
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

              <div className="kd-row" style={{ flexWrap: 'wrap', gap: '8px' }}>
                <span className="kd-muted" style={{ fontSize: '12px' }}>
                  {importMode === 'merge'
                    ? 'Merge deduplicates & preserves existing history.'
                    : 'Replace overwrites current desktop state with the backup.'}
                </span>
                <button
                  type="button"
                  className="kd-btn"
                  disabled={busy}
                  onClick={() => void handleImportJson(importMode)}
                >
                  Import JSON ({importMode === 'merge' ? 'Merge' : 'Replace'})
                </button>
              </div>

              {syncFeedback && (
                <div
                  className="kd-alert"
                  style={
                    syncFeedback.tone === 'success'
                      ? {
                          marginTop: '8px',
                          background: 'rgba(83, 252, 24, 0.12)',
                          borderColor: 'rgba(83, 252, 24, 0.35)',
                          color: KICK_THEME.accent,
                        }
                      : { marginTop: '8px' }
                  }
                >
                  {syncFeedback.message}
                </div>
              )}
            </div>
          </div>
        </CollapsibleSection>

      <CollapsibleSection
        title="Debug Payload Inspector"
        subtitle="Inspect the last 30 sanitized Kick API and DOM captures (auth tokens and cookies are stripped)."
        defaultOpen={false}
        summaryRight={
          <span className="kd-badge kd-mono">
            {debugCapturesNewestFirst.length} captures
          </span>
        }
      >
        <div className="kd-row" style={{ marginBottom: '12px', flexWrap: 'wrap', gap: '10px' }}>
          <div className="kd-muted" style={{ fontSize: '12px' }}>
            Toggle sanitized API &amp; DOM payload capture:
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
            No debug captures stored yet. Enable debug captures above and run the Kick worker to
            inspect payloads.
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
      </CollapsibleSection>

      <CollapsibleSection
        title="About & Keyboard Shortcuts"
        subtitle="Version info and the fastest ways to get around the dashboard."
        defaultOpen={false}
        summaryRight={<span className="kd-badge kd-mono">v{APP_VERSION}</span>}
      >
        <div className="kd-grid-2">
          <div className="kd-subcard">
            <div className="kd-muted kd-label">Kick Tracker Desktop</div>
            <div className="kd-mono kd-kpi-sm">v{APP_VERSION}</div>
            <div className="kd-muted" style={{ fontSize: '12px', marginTop: '6px' }}>
              Background watch-time keeper, drop planner and rewards tracker for Kick.
            </div>
          </div>
          <div className="kd-subcard">
            <div className="kd-muted kd-label" style={{ marginBottom: '8px' }}>
              Keyboard Shortcuts
            </div>
            <div className="kd-stack" style={{ gap: '6px', fontSize: '12px' }}>
              <div className="kd-row">
                <span>Command palette</span>
                <span>
                  <kbd className="kd-kbd">Ctrl</kbd> + <kbd className="kd-kbd">K</kbd>
                </span>
              </div>
              <div className="kd-row">
                <span>Switch tabs</span>
                <span>
                  <kbd className="kd-kbd">Alt</kbd> + <kbd className="kd-kbd">1</kbd>–
                  <kbd className="kd-kbd">8</kbd>
                </span>
              </div>
              <div className="kd-row">
                <span>Close menu / palette</span>
                <kbd className="kd-kbd">Esc</kbd>
              </div>
            </div>
          </div>
        </div>

        <div className="kd-subcard" style={{ marginTop: '12px' }}>
          <div className="kd-row" style={{ flexWrap: 'wrap', gap: '8px', marginBottom: '8px' }}>
            <div className="kd-muted kd-label">Updates</div>
            <div className="kd-row" style={{ gap: '8px', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="kd-btn kd-btn-primary"
                disabled={updateBusy !== null}
                onClick={() => void handleCheckForUpdates()}
              >
                {updateBusy === 'checking' ? 'Checking…' : 'Check for Updates'}
              </button>
              <button
                type="button"
                className="kd-btn"
                title="Opens the GitHub releases page in your default browser"
                onClick={() => void handleOpenReleases()}
              >
                Open Releases ↗
              </button>
            </div>
          </div>

          {updateError ? (
            <div className="kd-alert" style={{ marginBottom: '8px', fontSize: '12px' }}>
              {updateError}
            </div>
          ) : updateResult?.ok && updateResult.updateAvailable ? (
            <div
              className="kd-alert kd-alert-success"
              style={{
                marginBottom: '8px',
                fontSize: '12px',
                display: 'flex',
                flexWrap: 'wrap',
                gap: '8px',
                alignItems: 'center',
                justifyContent: 'space-between',
              }}
            >
              <span>
                Update available: v{updateResult.latestVersion} (you have v
                {updateResult.currentVersion})
              </span>
              {updateResult.downloadUrl ? (
                <button
                  type="button"
                  className="kd-btn kd-btn-primary"
                  disabled={updateBusy !== null}
                  onClick={() => {
                    if (updateResult.downloadUrl) void handleInstallUpdate(updateResult.downloadUrl);
                  }}
                >
                  {updateBusy === 'installing' ? 'Downloading…' : 'Download & Install Update'}
                </button>
              ) : (
                <span className="kd-muted">Installer not attached — use Open Releases.</span>
              )}
            </div>
          ) : updateResult?.ok ? (
            <div className="kd-muted" style={{ fontSize: '12px', marginBottom: '8px' }}>
              Up to date (v{updateResult.currentVersion})
            </div>
          ) : null}

          <label className="kd-field">
            <span>GitHub Token (Private Repo)</span>
            <div className="kd-row" style={{ gap: '8px', flexWrap: 'nowrap' }}>
              <input
                type="password"
                className="kd-input kd-mono"
                autoComplete="off"
                placeholder={
                  desktopConfig.githubUpdateToken
                    ? 'Token saved — enter a new one to replace it'
                    : 'Optional: fine-grained token with Contents: Read'
                }
                value={tokenDraft}
                onChange={(e) => setTokenDraft(e.target.value)}
              />
              <button
                type="button"
                className="kd-btn"
                disabled={!tokenDraft.trim()}
                onClick={() => void handleSaveToken()}
              >
                Save
              </button>
              {desktopConfig.githubUpdateToken && (
                <button
                  type="button"
                  className="kd-btn kd-btn-danger"
                  onClick={() => void handleClearToken()}
                >
                  Clear
                </button>
              )}
            </div>
          </label>
        </div>
      </CollapsibleSection>

      <CollapsibleSection
        title="Badge Radar & Discord Bot"
        subtitle="Optional Discord Bot Token + Channel ID to scan a Discord badge-alert channel alongside StreamDatabase and BadgeBase."
        defaultOpen={false}
        summaryRight={
          <span className="kd-badge kd-mono">
            {desktopConfig.discordBotToken && desktopConfig.discordChannelId ? 'Discord Connected' : 'Web Only'}
          </span>
        }
      >
        <div className="kd-stack" style={{ gap: '10px' }}>
          <label className="kd-field">
            <span>Discord Bot Token</span>
            <input
              type="password"
              className="kd-input kd-mono"
              autoComplete="off"
              placeholder={
                desktopConfig.discordBotToken
                  ? 'Bot token saved — enter a new one to replace it'
                  : 'Paste Discord Bot Token (read-only channel history)'
              }
              value={discordTokenDraft}
              onChange={(e) => setDiscordTokenDraft(e.target.value)}
            />
          </label>
          <label className="kd-field">
            <span>Discord Channel ID</span>
            <input
              type="text"
              className="kd-input kd-mono"
              placeholder="e.g. 123456789012345678"
              value={discordChannelDraft}
              onChange={(e) => setDiscordChannelDraft(e.target.value)}
            />
          </label>
          <div className="kd-row" style={{ gap: '8px', justifyContent: 'flex-start', flexWrap: 'wrap' }}>
            <button
              type="button"
              className="kd-btn kd-btn-primary"
              disabled={busy || (!discordTokenDraft.trim() && !discordChannelDraft.trim())}
              onClick={() => {
                setSettingsError(null);
                const nextToken = discordTokenDraft.trim() || desktopConfig.discordBotToken;
                const nextChannel = discordChannelDraft.trim() || null;
                setBusy(true);
                void onUpdateDesktopConfig({
                  discordBotToken: nextToken ?? null,
                  discordChannelId: nextChannel,
                })
                  .then((res) => {
                    if (!res.ok) setSettingsError(res.error);
                    else setDiscordTokenDraft('');
                  })
                  .finally(() => setBusy(false));
              }}
            >
              Save Discord Source
            </button>
            {(desktopConfig.discordBotToken || desktopConfig.discordChannelId) && (
              <button
                type="button"
                className="kd-btn kd-btn-danger"
                disabled={busy}
                onClick={() => {
                  setBusy(true);
                  void onUpdateDesktopConfig({ discordBotToken: null, discordChannelId: null })
                    .then((res) => {
                      if (!res.ok) setSettingsError(res.error);
                      else {
                        setDiscordTokenDraft('');
                        setDiscordChannelDraft('');
                      }
                    })
                    .finally(() => setBusy(false));
                }}
              >
                Clear Discord Source
              </button>
            )}
          </div>
        </div>
      </CollapsibleSection>
      </>
      )}
    </div>
  );
}
