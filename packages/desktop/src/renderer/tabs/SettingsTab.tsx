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
import { TwitchBrowserSignIn } from '../components/TwitchBrowserSignIn.js';
import { KICK_THEME } from '../theme.js';
import { ChatRoleSettings } from '../components/ChatRoleSettings.js';
import { CollapsibleSection } from '../components/CollapsibleSection.js';
import { DrillHeading, DrillInGroup } from '../components/DrillIn.js';
import { APP_VERSION } from '../appVersion.js';
import {
  BrowserSignInProgress,
  ExtensionSetupGuide,
  browserButtonLabel,
} from '../components/BrowserSignIn.js';
import {
  NAMED_BROWSER_SHORT_NAMES,
  NAMED_BROWSER_TARGETS,
} from '../../shared/namedBrowsers.js';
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
  /**
   * Locks the tab to one group and hides the category switcher. Used by the Kick
   * workspace's "Kick settings" subfolder (`forcedSection="kick"`).
   */
  forcedSection?: Exclude<SettingsSectionFilter, 'all'>;
  externalSection?: { section: SettingsSectionFilter; nonce: number } | null;
  onDispatch?: (action: DesktopRendererAction) => Promise<DesktopActionOutcome>;
  onOpenInAppLogin?: () => Promise<DesktopActionOutcome>;
  onStartBrowserLogin?: (browser?: BrowserLoginTarget) => Promise<DesktopActionOutcome>;
  onCancelBrowserLogin?: () => Promise<DesktopActionOutcome>;
  onOpenExtensionFolder?: () => Promise<DesktopActionOutcome>;
  onCopySignInHelp?: (
    what: 'extensions_url' | 'extension_folder',
    browser?: BrowserLoginTarget,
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
  /** Reopen the first-run setup guide. */
  onOpenSetupGuide?: () => void;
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
    label: 'Daily reward ready',
    description: 'Notify once per cycle via Windows notifications when your daily reward opens.',
  },
  {
    key: 'watchCaseReady',
    label: '3-hour case ready',
    description: 'Notify when watch-case progress hits 180/180 minutes.',
  },
  {
    key: 'priorityLive',
    label: 'First priority channel live',
    description: 'Notify when your first priority channel goes live.',
  },
  {
    key: 'actionNeeded',
    label: 'Action needed',
    description: 'Notify when sign-in, reloading or claiming needs you.',
  },
];

export function SettingsTab({
  state,
  desktopConfig,
  status,
  forcedSection,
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
  onOpenSetupGuide,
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
  const [twitchCookieDraft, setTwitchCookieDraft] = useState<string>('');

  const activeSection: SettingsSectionFilter = forcedSection ?? 'all';
  const showHeadings = !forcedSection;
  const showKick = activeSection === 'all' || activeSection === 'kick';
  const showTwitch = activeSection === 'all' || activeSection === 'twitch';
  const showApp = activeSection === 'all' || activeSection === 'app';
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

  const handleAutoUpdateToggle = async (checked: boolean): Promise<void> => {
    setSettingsError(null);
    const res = await onUpdateDesktopConfig({ autoUpdateEnabled: checked });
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

  const handleStartBrowserLogin = async (browser?: BrowserLoginTarget): Promise<void> => {
    if (!onStartBrowserLogin) return;
    setBusy(true);
    setSettingsError(null);
    setSyncFeedback(null);
    try {
      // A browser picked by name wins; otherwise browsers that can't run the
      // companion extension (Firefox) fall back to Edge.
      const res = await onStartBrowserLogin(
        browser ??
          (status?.browserAuth?.browser?.supportsExtension === false ? 'edge' : undefined),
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
          message: 'Cookie imported and saved securely! Kicker will remember your session across restarts.',
        });
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <DrillInGroup>
    <div className="kd-stack">
      {settingsError && <div className="kd-alert">{settingsError}</div>}
      {syncFeedback && (
        <div className={`kd-alert ${syncFeedback.tone === 'success' ? 'kd-alert-success' : ''}`}>
          {syncFeedback.message}
        </div>
      )}

      {showHeadings && <DrillHeading>Kick</DrillHeading>}
      {showKick && (
      <CollapsibleSection
        title="Kick account"
        subtitle="Sign in, sign out, or fix a broken sign-in"
        defaultOpen={true}
        summaryRight={
          <div className="kd-row" style={{ gap: '8px' }}>
            {status && (
              <span className="kd-muted" style={{ fontSize: '12px' }}>
                Preview window: {status.isKickWindowVisible ? 'Open' : 'Hidden'}
              </span>
            )}
            {state.profileProgress?.username ? (
              <span
                className="kd-badge"
                style={{
                  color: KICK_THEME.accent,
                }}
              >
                Logged in as @{state.profileProgress.username}
              </span>
            ) : state.keeperRuntime.playbackState === 'auth_blocked' ? (
              <span
                className="kd-badge"
                style={{
                  color: '#EF4444',
                }}
              >
                Sign-in needed
              </span>
            ) : status?.hasSavedSessionCookie ? (
              <span
                className="kd-badge"
                style={{
                  color: KICK_THEME.accent,
                }}
              >
                Session saved
              </span>
            ) : (
              <span
                className="kd-badge"
                style={{
                  color: '#A3A5A9',
                }}
              >
                Not logged in
              </span>
            )}
          </div>
        }
      >

        <div className="kd-subcard kd-stack" style={{ gap: '12px' }}>
          <div className="kd-row" style={{ flexWrap: 'wrap', gap: '12px' }}>
            <div style={{ flex: '1 1 300px' }}>
              <div style={{ fontSize: '13px', fontWeight: 600, marginBottom: '4px' }}>
                Sign in with browser (recommended)
              </div>
              <div className="kd-muted" style={{ fontSize: '12px', lineHeight: '1.45' }}>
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
                  fontSize: '12px',
                }}
              >
                <span className="kd-badge">1. Click “Sign in with browser”</span>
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
                  Sign in inside app (email / password)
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
              {NAMED_BROWSER_TARGETS.map((target) => (
                <button
                  key={target}
                  type="button"
                  className="kd-btn"
                  disabled={busy}
                  onClick={() => void handleStartBrowserLogin(target)}
                >
                  {`Sign in with ${NAMED_BROWSER_SHORT_NAMES[target]}`}
                </button>
              ))}
              <button
                type="button"
                className="kd-btn"
                disabled={busy}
                onClick={() => void handleOpenKickWindow()}
              >
                Open Kick window
              </button>
              <button
                type="button"
                className="kd-btn kd-btn-danger"
                disabled={busy}
                onClick={() => void handleClearKickSession()}
              >
                Log out
              </button>
            </div>
          </div>

          {status?.browserAuth?.phase === 'waiting' && (
            <div
              className="kd-row"
              style={{
                flexWrap: 'wrap',
                gap: '8px',
                padding: '8px 12px',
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
              style={{ marginBottom: 0, padding: '8px 12px', fontSize: '12px' }}
            >
              {status.browserAuth.message ??
                'Signed in via browser extension and saved Kick session securely.'}
            </div>
          )}

          {(status?.browserAuth?.phase === 'expired' || status?.browserAuth?.phase === 'error') &&
            status.browserAuth.message && (
              <div className="kd-alert" style={{ marginBottom: 0, padding: '8px 12px' }}>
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
                color: '#D6D7D9',
              }}
            >
              First-time browser extension setup (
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
              <strong>Remembered session active:</strong>{' '}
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
              <strong>Sign in with browser</strong> (or import your <code>session_token</code> below) to stay logged in.
            </div>
          ) : null}

          <details>
            <summary
              style={{
                cursor: 'pointer',
                fontSize: '12px',
                fontWeight: 600,
                color: '#A3A5A9',
              }}
            >
              Import a cookie by hand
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
                  placeholder="Paste session_token value (e.g. 123456%7C...) or full cookie header from your browser"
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
                    Import cookie
                  </button>
                </div>
              </div>
            </div>
          </details>
        </div>
      </CollapsibleSection>
      )}

      {showKick && (
        <CollapsibleSection
          title="Auto-claim & daily streak"
          subtitle="Claim cases and drops by itself. Off by default."
          defaultOpen={Boolean(forcedSection)}
          summaryRight={
            <span
              className={
                state.keeperConfig.autoClaimEnabled
                  ? 'kd-badge kd-pill-good kd-mono'
                  : 'kd-badge kd-pill-muted kd-mono'
              }
            >
              Auto-claim: {state.keeperConfig.autoClaimEnabled ? 'On' : 'Off'}
            </span>
          }
        >
          <div className="kd-stack" style={{ gap: '12px' }}>
            <div className="kd-alert kd-alert-warn">
              <strong>Off by default:</strong> Automatic clicking can break when Kick changes its site, and carries some account risk. Auto-claim never attempts to bypass login walls, Cloudflare challenges, or CAPTCHAs — if any verification challenge appears, Kicker stops, turns auto-claim off and tells you.
            </div>

            <label className="kd-toggle-row">
              <div>
                <div style={{ fontWeight: 600 }}>
                  Enable opt-in auto-claim ({state.keeperConfig.autoClaimEnabled ? 'On' : 'Off'})
                </div>
                <div className="kd-meta-sm">
                  Automatically claims/opens daily &amp; watch cases via Kick&apos;s API (with safe
                  DOM button fallback) when available
                </div>
              </div>
              <input
                type="checkbox"
                checked={state.keeperConfig.autoClaimEnabled}
                onChange={(e) => void handleAutoClaimToggle(e.target.checked)}
              />
            </label>

            <label className="kd-toggle-row">
              <div>
                <div style={{ fontWeight: 600 }}>
                  Auto-claim completed drops (
                  {state.keeperConfig.autoClaimDropsEnabled ? 'On' : 'Off'})
                </div>
                <div className="kd-meta-sm">
                  Automatically claims finished Kick drops rewards as soon as they reach 100%
                </div>
              </div>
              <input
                type="checkbox"
                checked={Boolean(state.keeperConfig.autoClaimDropsEnabled)}
                onChange={(e) => void handleAutoClaimDropsToggle(e.target.checked)}
              />
            </label>

            <div className="kd-subcard">
              <label className="kd-field">
                <span style={{ fontWeight: 600 }}>
                  Auto-Claim Cutoff Hour (0–23 Local, e.g. 23 = 11:00 PM)
                </span>
                <p className="kd-muted kd-subtext" style={{ margin: '0 0 6px' }}>
                  When set to 23 (11:00 PM), auto-claim stays dormant during the day so you can claim
                  cases manually, and automatically claims ready cases (sunset &amp; daily) if
                  unclaimed by 11:00 PM. Leave empty to claim anytime.
                </p>
                <div className="kd-row" style={{ justifyContent: 'flex-start', flexWrap: 'wrap' }}>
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
                    className="kd-btn kd-btn-sm"
                    onClick={() => void handleCutoffHourChange(cutoffHourDraft === '23' ? '' : '23')}
                  >
                    {cutoffHourDraft === '23' ? 'Clear (claim anytime)' : 'Default: 11 PM (23:00)'}
                  </button>
                </div>
              </label>
            </div>

            <div className="kd-grid-2" style={{ gap: '12px' }}>
              <label className="kd-field">
                <span>Streak warning (hours before reset)</span>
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
                <span>Fallback streak reset hour (0–23 UTC)</span>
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
          </div>
        </CollapsibleSection>
      )}

      {showKick && (
        <CollapsibleSection
          title="Badge radar & Discord alerts"
          subtitle="Optional: also watch a Discord channel for badge news"
          defaultOpen={false}
          summaryRight={
            <span className="kd-badge kd-mono">
              {desktopConfig.discordBotToken && desktopConfig.discordChannelId ? 'Discord connected' : 'Web only'}
            </span>
          }
        >
          <div className="kd-stack" style={{ gap: '12px' }}>
            <div className="kd-grid-2" style={{ gap: '12px' }}>
              <label className="kd-field">
                <span>Discord bot token</span>
                <input
                  type="password"
                  className="kd-input kd-mono"
                  autoComplete="off"
                  placeholder={
                    desktopConfig.discordBotToken
                      ? 'Bot token saved — enter a new one to replace it'
                      : 'Paste Discord bot token (read-only channel history)'
                  }
                  value={discordTokenDraft}
                  onChange={(e) => setDiscordTokenDraft(e.target.value)}
                />
              </label>
              <label className="kd-field">
                <span>Discord channel ID</span>
                <input
                  type="text"
                  className="kd-input kd-mono"
                  placeholder="e.g. 123456789012345678"
                  value={discordChannelDraft}
                  onChange={(e) => setDiscordChannelDraft(e.target.value)}
                />
              </label>
            </div>
            <div className="kd-row" style={{ justifyContent: 'flex-start', flexWrap: 'wrap' }}>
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
                Save Discord source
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
                  Clear Discord source
                </button>
              )}
            </div>
          </div>
        </CollapsibleSection>
      )}

      {showKick && (
        <CollapsibleSection
          title="Backup & export"
          subtitle="Save or load all your data, or export a CSV"
          defaultOpen={false}
          summaryRight={<span className="kd-badge kd-mono">JSON • CSV</span>}
        >
          <div className="kd-stack" style={{ gap: '12px' }}>
            <div className="kd-row" style={{ justifyContent: 'flex-start', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="kd-btn kd-btn-primary"
                disabled={busy}
                onClick={() => void handleExportJson()}
              >
                Export full JSON
              </button>
              <button
                type="button"
                className="kd-btn"
                disabled={busy}
                onClick={() => void handleExportCsv('rewards')}
              >
                Export rewards CSV
              </button>
              <button
                type="button"
                className="kd-btn"
                disabled={busy}
                onClick={() => void handleExportCsv('channels')}
              >
                Export channels CSV
              </button>
            </div>

            <div className="kd-subcard">
              <div className="kd-row" style={{ marginBottom: '12px', flexWrap: 'wrap' }}>
                <strong>Import extension / desktop JSON backup</strong>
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

              <div className="kd-row" style={{ flexWrap: 'wrap' }}>
                <span className="kd-meta">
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
            </div>
          </div>
        </CollapsibleSection>
      )}

      {showHeadings && <DrillHeading>Twitch</DrillHeading>}
      {showTwitch && (
        <CollapsibleSection
          title="Twitch"
          subtitle="Twitch sign-in, drops, channel points and eco mode"
          defaultOpen={true}
          summaryRight={
            <span
              className="kd-badge kd-mono"
              style={
                twitchStatus?.hasSavedSessionCookie
                  ? { color: '#C084FC' }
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
          <div className="kd-stack" style={{ gap: '12px' }}>
            {onDispatch && (
              <TwitchBrowserSignIn
                auth={status?.twitchBrowserAuth}
                busy={Boolean(busy)}
                signedIn={Boolean(twitchStatus?.hasSavedSessionCookie)}
                onDispatch={onDispatch}
              />
            )}
            {onDispatch && (
              <div className="kd-row" style={{ gap: '8px', flexWrap: 'wrap', justifyContent: 'flex-start' }}>
                <button
                  type="button"
                  className="kd-btn"
                  disabled={busy}
                  onClick={() => void onDispatch({ type: 'TWITCH_TOGGLE_WINDOW' })}
                >
                  {twitchStatus?.isWindowVisible ? 'Hide Twitch window' : 'Open Twitch window'}
                </button>
                <button
                  type="button"
                  className="kd-btn kd-btn-danger"
                  disabled={busy}
                  onClick={() => void onDispatch({ type: 'TWITCH_CLEAR_SESSION' })}
                >
                  Log out Twitch
                </button>
              </div>
            )}

            {onDispatch && twitchState && (
              <div className="kd-stack" style={{ gap: '8px' }}>
                {(
                  [
                    {
                      key: 'autoDropsEnabled',
                      label: 'Auto-farm Twitch drops',
                      desc: 'Follow the Twitch drops queue and switch channels automatically.',
                    },
                    {
                      key: 'autoClaimDropsEnabled',
                      label: 'Auto-claim completed Twitch drops',
                      desc: 'Automatically claim completed Twitch drop rewards.',
                    },
                    {
                      key: 'autoClaimChannelPointsEnabled',
                      label: 'Auto-claim channel points chests',
                      desc: 'Automatically click the channel points bonus chest when it appears.',
                    },
                    {
                      key: 'ecoMode160p',
                      label: 'Twitch eco mode (160p)',
                      desc: 'Force lowest 160p stream quality to minimize CPU and bandwidth.',
                    },
                    {
                      key: 'tabMute',
                      label: 'Mute Twitch audio',
                      desc: 'Keep the background Twitch player muted.',
                    },
                  ] as const
                ).map((item) => (
                  <label key={item.key} className="kd-toggle-row">
                    <div>
                      <div style={{ fontWeight: 600 }}>{item.label}</div>
                      <div className="kd-muted" style={{ fontSize: '12px' }}>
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
                  Import Twitch cookie
                </button>
              </div>
            )}
          </div>
        </CollapsibleSection>
      )}

      {showApp && (
      <>
      {showHeadings && <DrillHeading>App</DrillHeading>}
      <CollapsibleSection
        title="Watch, mod & stream"
        subtitle="What you do on Kick, and your mod buttons"
        defaultOpen={false}
        summaryRight={
          <span className="kd-badge kd-mono">
            {desktopConfig.roles.length > 0
              ? desktopConfig.roles.map((role) => role[0].toUpperCase() + role.slice(1)).join(', ')
              : 'Watch'}
          </span>
        }
      >
        <ChatRoleSettings
          config={desktopConfig}
          disabled={busy}
          onUpdate={onUpdateDesktopConfig}
        />
      </CollapsibleSection>

      <CollapsibleSection
        title="Windows notifications & desktop startup"
        subtitle="Windows alerts, start with Windows, tray"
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
                  <div className="kd-muted" style={{ fontSize: '12px' }}>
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
                <div style={{ fontWeight: 600 }}>Start minimized to system tray</div>
                <div className="kd-muted" style={{ fontSize: '12px' }}>
                  Keep the dashboard window closed on launch and run silently in the system tray.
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
                <div style={{ fontWeight: 600 }}>Auto-start background farming when PC is idle</div>
                <div className="kd-muted" style={{ fontSize: '12px' }}>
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

          <div className="kd-grid-2" style={{ gap: '12px' }}>
            <label className="kd-field">
              <span>PC idle auto-start (min)</span>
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
              <span>Warn when XP stops for (min)</span>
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
        title="Debug captures"
        subtitle="Recent Kick responses, for troubleshooting"
        defaultOpen={false}
        summaryRight={
          <span className="kd-badge kd-mono">
            {debugCapturesNewestFirst.length} captures
          </span>
        }
      >
        <div className="kd-row" style={{ marginBottom: '12px', flexWrap: 'wrap', gap: '12px' }}>
          <div className="kd-muted" style={{ fontSize: '12px' }}>
            Toggle sanitized API &amp; DOM payload capture:
          </div>
          <label className="kd-check">
            <input
              type="checkbox"
              checked={state.uiPrefs.debugCaptureEnabled}
              onChange={(e) => void handleDebugCaptureToggle(e.target.checked)}
            />
            <span>Save debug captures</span>
          </label>
        </div>

        {debugCapturesNewestFirst.length === 0 ? (
          <div className="kd-empty">
            No debug captures stored yet. Enable debug captures above and run the Kick worker to
            inspect payloads.
          </div>
        ) : (
          <div className="kd-stack" style={{ gap: '12px' }}>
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
                      {capture.channel}
                    </span>
                    <strong className="kd-mono">{capture.endpointOrSelector}</strong>
                  </div>
                  <span className="kd-muted kd-mono" style={{ fontSize: '12px' }}>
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
        title="About & keyboard shortcuts"
        subtitle="Version, updates and shortcuts"
        defaultOpen={false}
        summaryRight={<span className="kd-badge kd-mono">v{APP_VERSION}</span>}
      >
        <div className="kd-grid-2">
          <div className="kd-subcard">
            <div className="kd-muted kd-label">Kicker desktop</div>
            <div className="kd-mono kd-kpi-sm">v{APP_VERSION}</div>
            <div className="kd-muted" style={{ fontSize: '12px', marginTop: '6px' }}>
              Background watch-time keeper, drop planner and rewards tracker for Kick.
            </div>
            {onOpenSetupGuide && (
              <button
                type="button"
                className="kd-btn kd-btn-sm"
                style={{ marginTop: '12px' }}
                title="Walk through sign-in, channels, drops and Auto-Chat again"
                onClick={onOpenSetupGuide}
              >
                Open setup guide
              </button>
            )}
          </div>
          <div className="kd-subcard">
            <div className="kd-muted kd-label" style={{ marginBottom: '8px' }}>
              Keyboard shortcuts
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
                {updateBusy === 'checking' ? 'Checking…' : 'Check for updates'}
              </button>
              <button
                type="button"
                className="kd-btn"
                title="Opens the GitHub releases page in your default browser"
                onClick={() => void handleOpenReleases()}
              >
                Open releases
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
                  {updateBusy === 'installing' ? 'Downloading…' : 'Download & install update'}
                </button>
              ) : (
                <span className="kd-muted">Installer not attached — use “Open releases”.</span>
              )}
            </div>
          ) : updateResult?.ok ? (
            <div className="kd-muted" style={{ fontSize: '12px', marginBottom: '8px' }}>
              Up to date (v{updateResult.currentVersion})
            </div>
          ) : null}

          <label className="kd-toggle-row" style={{ marginBottom: '12px' }}>
            <div>
              <div style={{ fontWeight: 600 }}>Install updates automatically</div>
              <div className="kd-muted" style={{ fontSize: '12px' }}>
                Downloads in the background. Installs when you quit, or after 5 minutes away with
                nothing farming or playing.
              </div>
            </div>
            <input
              type="checkbox"
              checked={desktopConfig.autoUpdateEnabled}
              onChange={(e) => void handleAutoUpdateToggle(e.target.checked)}
            />
          </label>

          <label className="kd-field">
            <span>GitHub token (private repo)</span>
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
      </>
      )}
    </div>
    </DrillInGroup>
  );
}
