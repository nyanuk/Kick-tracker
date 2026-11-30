import { useEffect, useState } from 'react';
import { formatWatchMinutes } from '@kick-tracker/core';
import type {
  DesktopConfig,
  DesktopWorkerMode,
} from '../shared/desktopConfig.js';
import type {
  DesktopDialogResult,
  DesktopImportDialogResult,
  DesktopRendererAction,
  DesktopStateSnapshot,
} from '../shared/ipc.js';
import { KICK_THEME } from './theme.js';
import {
  deriveDashboardMetrics,
  deriveWorkerStatusPill,
  formatWorkerModeLabel,
  getKickDesktopApi,
  type DesktopActionOutcome,
  type StatusTone,
} from './desktopView.js';
import { ChannelsTab } from './tabs/ChannelsTab.js';
import { CollectiblesInventoryView } from './components/CollectiblesInventoryView.js';
import { OverviewTab } from './tabs/OverviewTab.js';
import { RewardsTab, type ManualRewardPayload } from './tabs/RewardsTab.js';
import { SettingsTab } from './tabs/SettingsTab.js';

export type DashboardTabId = 'overview' | 'rewards' | 'collectibles' | 'channels' | 'settings';

export interface DashboardAppProps {
  initialSnapshot?: DesktopStateSnapshot;
  initialTab?: DashboardTabId;
  nowMsOverride?: number;
}

const TABS: Array<{ id: DashboardTabId; label: string }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'rewards', label: 'Rewards' },
  { id: 'collectibles', label: 'Collectibles' },
  { id: 'channels', label: 'Channels' },
  { id: 'settings', label: 'Settings' },
];

function resolveInitialTab(initialTab?: DashboardTabId): DashboardTabId {
  if (initialTab) return initialTab;
  if (typeof window !== 'undefined') {
    const hash = window.location.hash.replace(/^#/, '').toLowerCase();
    if (
      hash === 'overview' ||
      hash === 'rewards' ||
      hash === 'collectibles' ||
      hash === 'channels' ||
      hash === 'settings'
    ) {
      return hash;
    }
  }
  return 'overview';
}

function getToneStyle(tone: StatusTone): {
  color: string;
  borderColor: string;
  background: string;
} {
  switch (tone) {
    case 'accent':
      return {
        color: KICK_THEME.accent,
        borderColor: 'rgba(83, 252, 24, 0.35)',
        background: 'rgba(83, 252, 24, 0.12)',
      };
    case 'info':
      return {
        color: '#60A5FA',
        borderColor: 'rgba(59, 130, 246, 0.4)',
        background: 'rgba(59, 130, 246, 0.14)',
      };
    case 'danger':
      return {
        color: KICK_THEME.colors.danger,
        borderColor: 'rgba(239, 68, 68, 0.45)',
        background: 'rgba(239, 68, 68, 0.16)',
      };
    case 'warning':
      return {
        color: KICK_THEME.colors.warning,
        borderColor: 'rgba(245, 158, 11, 0.4)',
        background: 'rgba(245, 158, 11, 0.14)',
      };
    case 'muted':
    default:
      return {
        color: KICK_THEME.mutedText,
        borderColor: KICK_THEME.border,
        background: KICK_THEME.bg,
      };
  }
}

export function DashboardApp({
  initialSnapshot,
  initialTab,
  nowMsOverride,
}: DashboardAppProps) {
  const [snapshot, setSnapshot] = useState<DesktopStateSnapshot | null>(initialSnapshot ?? null);
  const [activeTab, setActiveTab] = useState<DashboardTabId>(() => resolveInitialTab(initialTab));
  const [nowMs, setNowMs] = useState<number>(() => nowMsOverride ?? Date.now());
  const [headerError, setHeaderError] = useState<string | null>(null);
  const [busyWorkerControl, setBusyWorkerControl] = useState<boolean>(false);

  useEffect(() => {
    if (initialSnapshot !== undefined) {
      setSnapshot(initialSnapshot);
      return;
    }

    const api = getKickDesktopApi();
    if (!api) {
      setHeaderError('Desktop IPC bridge (window.kickDesktop) is unavailable.');
      return;
    }

    let mounted = true;
    void api
      .getSnapshot()
      .then((loaded) => {
        if (mounted) setSnapshot(loaded);
      })
      .catch((err) => {
        if (mounted) {
          setHeaderError(err instanceof Error ? err.message : 'Failed to load desktop snapshot.');
        }
      });

    const unsubscribe = api.subscribeSnapshot((nextSnapshot) => {
      if (mounted) setSnapshot(nextSnapshot);
    });

    return () => {
      mounted = false;
      unsubscribe();
    };
  }, [initialSnapshot]);

  useEffect(() => {
    if (nowMsOverride !== undefined) {
      setNowMs(nowMsOverride);
      return;
    }
    const timer = setInterval(() => setNowMs(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, [nowMsOverride]);

  const handleSelectTab = (tab: DashboardTabId): void => {
    setActiveTab(tab);
    if (initialTab === undefined && typeof window !== 'undefined') {
      try {
        window.history.replaceState(null, '', `#${tab}`);
      } catch {
        // Ignore history restrictions in file:// environments.
      }
    }
  };

  if (!snapshot) {
    return (
      <div className="kd-shell" style={{ background: KICK_THEME.bg, color: KICK_THEME.colors.text }}>
        <div
          className="kd-card kd-muted"
          style={{ background: KICK_THEME.card, borderColor: KICK_THEME.border }}
        >
          {headerError || 'Loading Kick Tracker Desktop Dashboard...'}
        </div>
      </div>
    );
  }

  const { appState, desktopConfig, status } = snapshot;
  const effectiveNowMs = nowMsOverride ?? nowMs;
  const metrics = deriveDashboardMetrics(appState, effectiveNowMs);
  const statusPill = deriveWorkerStatusPill(snapshot);
  const pillStyle = getToneStyle(statusPill.tone);
  const memoryBadgeText =
    status.workerMemoryMb !== null && Number.isFinite(status.workerMemoryMb)
      ? `${Math.round(status.workerMemoryMb)} MB`
      : '-- MB';

  const dispatch = async (action: DesktopRendererAction): Promise<DesktopActionOutcome> => {
    const api = getKickDesktopApi();
    if (!api) {
      return { ok: false, error: 'Desktop IPC bridge is unavailable.' };
    }
    try {
      const res = await api.dispatchAction(action);
      if (!res.ok) {
        return { ok: false, error: res.error };
      }
      setSnapshot(res.snapshot);
      return { ok: true, snapshot: res.snapshot };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Desktop IPC request failed.',
      };
    }
  };

  const runHeaderAction = async (action: DesktopRendererAction): Promise<void> => {
    if (busyWorkerControl) return;
    setBusyWorkerControl(true);
    setHeaderError(null);
    try {
      const res = await dispatch(action);
      if (!res.ok) {
        setHeaderError(res.error);
      }
    } finally {
      setBusyWorkerControl(false);
    }
  };

  const switchWorkerMode = async (mode: DesktopWorkerMode): Promise<void> => {
    await runHeaderAction({ type: 'UPDATE_DESKTOP_CONFIG', patch: { workerMode: mode } });
  };

  const handleExportJsonDialog = async (): Promise<DesktopDialogResult> => {
    const api = getKickDesktopApi();
    if (!api) return { ok: false, error: 'Desktop IPC bridge is unavailable.' };
    return api.exportJsonDialog();
  };

  const handleImportJsonDialog = async (
    mode: 'merge' | 'replace',
  ): Promise<DesktopImportDialogResult> => {
    const api = getKickDesktopApi();
    if (!api) return { ok: false, error: 'Desktop IPC bridge is unavailable.' };
    const res = await api.importJsonDialog(mode);
    if (res.ok && res.snapshot) {
      setSnapshot(res.snapshot);
    }
    return res;
  };

  const handleExportCsvDialog = async (
    kind: 'rewards' | 'channels',
  ): Promise<DesktopDialogResult> => {
    const api = getKickDesktopApi();
    if (!api) return { ok: false, error: 'Desktop IPC bridge is unavailable.' };
    return api.exportCsvDialog(kind);
  };

  return (
    <div className="kd-shell" style={{ background: KICK_THEME.bg, color: KICK_THEME.colors.text }}>
      <header
        className="kd-card kd-header"
        style={{ background: KICK_THEME.card, borderColor: KICK_THEME.border }}
      >
        <div className="kd-row" style={{ flexWrap: 'wrap', gap: '12px' }}>
          <div className="kd-row" style={{ gap: '10px' }}>
            <span
              style={{
                width: '12px',
                height: '12px',
                borderRadius: '50%',
                background: KICK_THEME.accent,
                display: 'inline-block',
              }}
            />
            <div>
              <h1 style={{ margin: 0, fontSize: '18px', fontWeight: 800 }}>Kick Tracker</h1>
              <div className="kd-muted kd-mono" style={{ fontSize: '12px' }}>
                {appState.profileProgress?.username || 'Profile not synced'} • {metrics.levelSummaryText}
              </div>
            </div>
          </div>

          <div className="kd-row" style={{ gap: '8px', flexWrap: 'wrap' }}>
            <span className="kd-badge kd-mono" style={pillStyle}>
              {statusPill.label}
            </span>
            <button
              type="button"
              className="kd-btn"
              disabled={busyWorkerControl}
              onClick={() => void runHeaderAction({ type: 'TOGGLE_KICK_WINDOW' })}
            >
              {status.isKickWindowVisible ? 'Hide Kick Window' : 'Show Kick Window'}
            </button>
            <button
              type="button"
              className={
                appState.keeperConfig.enabled ? 'kd-btn kd-btn-danger' : 'kd-btn kd-btn-primary'
              }
              disabled={busyWorkerControl}
              onClick={() =>
                void runHeaderAction({
                  type: appState.keeperConfig.enabled ? 'KEEPER_STOP' : 'KEEPER_START',
                })
              }
            >
              {appState.keeperConfig.enabled
                ? 'Stop Background Player'
                : 'Start Background Player'}
            </button>
          </div>
        </div>

        <div
          className="kd-row kd-status-strip"
          style={{ flexWrap: 'wrap', gap: '8px', justifyContent: 'flex-start' }}
        >
          <span className="kd-badge kd-mono">{formatWorkerModeLabel(desktopConfig.workerMode)}</span>
          <span
            className="kd-badge kd-mono"
            style={
              desktopConfig.resourceSaverEnabled
                ? {
                    color: KICK_THEME.accent,
                    borderColor: 'rgba(83, 252, 24, 0.35)',
                    background: 'rgba(83, 252, 24, 0.08)',
                  }
                : undefined
            }
          >
            Resource Saver: {desktopConfig.resourceSaverEnabled ? 'ON' : 'OFF'}
          </span>
          <span className="kd-badge kd-mono">
            {status.isKickWindowVisible
              ? status.isPreviewUnmuted
                ? 'Audio: Preview Unmuted'
                : 'Audio: Preview Muted'
              : 'Audio: Muted (Background)'}
          </span>
          {status.isKickWindowVisible && (
            <button
              type="button"
              className="kd-btn"
              style={{ padding: '4px 10px' }}
              disabled={busyWorkerControl}
              onClick={() =>
                void runHeaderAction({
                  type: 'SET_PREVIEW_UNMUTED',
                  unmuted: !status.isPreviewUnmuted,
                })
              }
            >
              {status.isPreviewUnmuted ? 'Mute Preview' : 'Unmute Preview'}
            </button>
          )}
          <span className="kd-badge kd-mono kd-muted" title="Background Kick worker memory">
            Worker RAM: {memoryBadgeText}
          </span>
          {appState.keeperConfig.autoDropsEnabled && (() => {
            const activeCamp = (status.dropsCampaigns ?? []).find(
              (c) => c.id === status.activeDropCampaignId,
            );
            const label = activeCamp
              ? `Auto Drops: ${activeCamp.categoryName} (${formatWatchMinutes(activeCamp.progressMinutes)} / ${formatWatchMinutes(activeCamp.maxRequiredMinutes)})`
              : 'Auto Drops: Active / Scanning';
            return (
              <span
                className="kd-badge kd-mono"
                style={{
                  color: KICK_THEME.accent,
                  borderColor: 'rgba(83, 252, 24, 0.35)',
                  background: 'rgba(83, 252, 24, 0.08)',
                }}
              >
                {label}
              </span>
            );
          })()}
        </div>

        <nav className="kd-tabs" role="tablist" aria-label="Dashboard sections">
          {TABS.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                className={active ? 'kd-tab kd-tab-active' : 'kd-tab'}
                style={
                  active
                    ? {
                        color: KICK_THEME.bg,
                        background: KICK_THEME.accent,
                        borderColor: KICK_THEME.accent,
                      }
                    : {
                        color: KICK_THEME.mutedText,
                        background: KICK_THEME.bg,
                        borderColor: KICK_THEME.border,
                      }
                }
                onClick={() => handleSelectTab(tab.id)}
              >
                {tab.label}
              </button>
            );
          })}
        </nav>
      </header>

      {status.xpStagnationWarning && (
        <div
          className="kd-alert"
          style={{
            background: 'rgba(245, 158, 11, 0.14)',
            borderColor: 'rgba(245, 158, 11, 0.45)',
            color: '#FDE68A',
          }}
        >
          <div className="kd-row" style={{ flexWrap: 'wrap', gap: '10px' }}>
            <div>
              <strong>XP Stagnation Warning:</strong> Hidden playback produced 0 XP movement for{' '}
              {desktopConfig.xpStagnationThresholdMinutes} minutes or longer. Switch worker mode or
              preview the Kick window to confirm XP is accruing.
            </div>
            <div className="kd-row" style={{ gap: '6px', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="kd-btn"
                disabled={busyWorkerControl}
                onClick={() => void switchWorkerMode('offscreen_1fps')}
              >
                Switch to Offscreen 1-FPS
              </button>
              <button
                type="button"
                className="kd-btn"
                disabled={busyWorkerControl}
                onClick={() => void switchWorkerMode('micro_window')}
              >
                Switch to Micro-Window
              </button>
              <button
                type="button"
                className="kd-btn kd-btn-primary"
                disabled={busyWorkerControl}
                onClick={() =>
                  void runHeaderAction({ type: 'TOGGLE_KICK_WINDOW', visible: true })
                }
              >
                Show Kick Window
              </button>
            </div>
          </div>
        </div>
      )}

      {appState.keeperRuntime.playbackState === 'auth_blocked' && (
        <div className="kd-alert">
          <div className="kd-row" style={{ flexWrap: 'wrap', gap: '10px' }}>
            <div>
              <strong>Action Needed — Auth Blocked:</strong> Kick login or Cloudflare verification
              challenge detected. Automatic reloads, channel switching, and auto-claim are halted
              until you click <strong>Sign in Inside App</strong>,{' '}
              <strong>Sign in via Browser</strong>, or <strong>Show Kick Window</strong> and
              complete verification.
              {status.inAppLoginPending && (
                <div style={{ marginTop: '4px', color: KICK_THEME.accent, fontSize: '12px' }}>
                  Kick sign-in window is open — log in with your Kick email/password and Kick
                  Tracker will automatically sync everything.
                </div>
              )}
              {status.browserAuth?.phase === 'waiting' && (
                <div style={{ marginTop: '4px', color: '#FDE68A', fontSize: '12px' }}>
                  Waiting for you to finish signing in on Kick.com in your browser...
                </div>
              )}
            </div>
            <div className="kd-row" style={{ gap: '8px', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="kd-btn kd-btn-primary"
                disabled={busyWorkerControl}
                onClick={() => void runHeaderAction({ type: 'OPEN_IN_APP_LOGIN' })}
              >
                Sign in Inside App
              </button>
              <button
                type="button"
                className="kd-btn"
                disabled={busyWorkerControl}
                onClick={() => void runHeaderAction({ type: 'START_BROWSER_LOGIN' })}
              >
                Sign in via Browser
              </button>
              <button
                type="button"
                className="kd-btn"
                disabled={busyWorkerControl}
                onClick={() =>
                  void runHeaderAction({ type: 'TOGGLE_KICK_WINDOW', visible: true })
                }
              >
                Show Kick Window
              </button>
              <button
                type="button"
                className="kd-btn"
                disabled={busyWorkerControl}
                onClick={() => void runHeaderAction({ type: 'CLEAR_AUTH_BLOCKED' })}
              >
                Resume / Clear Auth Block
              </button>
            </div>
          </div>
        </div>
      )}

      {!status.hasSavedSessionCookie &&
        !appState.profileProgress &&
        appState.keeperRuntime.playbackState !== 'auth_blocked' && (
          <section
            className="kd-card"
            style={{
              background: KICK_THEME.card,
              borderColor: 'rgba(83, 252, 24, 0.45)',
              marginBottom: '12px',
            }}
          >
            <div className="kd-row" style={{ flexWrap: 'wrap', gap: '12px' }}>
              <div style={{ flex: '1 1 320px' }}>
                <div style={{ fontSize: '15px', fontWeight: 700, color: KICK_THEME.accent }}>
                  Connect Your Kick Account
                </div>
                <div className="kd-muted" style={{ fontSize: '12px', marginTop: '4px' }}>
                  Use <strong>Sign in Inside App</strong> for Kick email/password (no extension
                  needed — automatically syncs &amp; backtracks your data), or{' '}
                  <strong>Sign in with Browser</strong> for Google / Apple sign-in via Opera GX or
                  Chrome.
                </div>
                {status.inAppLoginPending && (
                  <div
                    style={{
                      marginTop: '8px',
                      padding: '6px 10px',
                      borderRadius: '6px',
                      background: 'rgba(83, 252, 24, 0.1)',
                      border: '1px solid rgba(83, 252, 24, 0.35)',
                      color: KICK_THEME.accent,
                      fontSize: '12px',
                    }}
                  >
                    Kick sign-in window is open — log in with your Kick email/password and Kick
                    Tracker will automatically close it, sync your profile, and backtrack your
                    rewards.
                  </div>
                )}
                {status.browserAuth?.phase === 'waiting' && (
                  <div
                    style={{
                      marginTop: '8px',
                      padding: '6px 10px',
                      borderRadius: '6px',
                      background: 'rgba(245, 158, 11, 0.12)',
                      border: '1px solid rgba(245, 158, 11, 0.35)',
                      color: '#FDE68A',
                      fontSize: '12px',
                    }}
                  >
                    Browser opened — finish signing in on Kick.com and Kick Tracker will connect
                    automatically.
                  </div>
                )}
                {(status.browserAuth?.phase === 'expired' ||
                  status.browserAuth?.phase === 'error') &&
                  status.browserAuth.message && (
                    <div
                      style={{
                        marginTop: '8px',
                        padding: '6px 10px',
                        borderRadius: '6px',
                        background: 'rgba(239, 68, 68, 0.12)',
                        border: '1px solid rgba(239, 68, 68, 0.35)',
                        color: '#FCA5A5',
                        fontSize: '12px',
                      }}
                    >
                      {status.browserAuth.message}
                    </div>
                  )}
              </div>
              <div className="kd-row" style={{ gap: '8px', flexWrap: 'wrap' }}>
                {status.inAppLoginPending ? (
                  <>
                    <button
                      type="button"
                      className="kd-btn kd-btn-primary"
                      disabled={busyWorkerControl}
                      onClick={() => void runHeaderAction({ type: 'OPEN_IN_APP_LOGIN' })}
                    >
                      Focus Login Window
                    </button>
                    <button
                      type="button"
                      className="kd-btn"
                      disabled={busyWorkerControl}
                      onClick={() =>
                        void runHeaderAction({ type: 'TOGGLE_KICK_WINDOW', visible: false })
                      }
                    >
                      Cancel
                    </button>
                  </>
                ) : status.browserAuth?.phase === 'waiting' ? (
                  <>
                    <button
                      type="button"
                      className="kd-btn kd-btn-primary"
                      disabled={busyWorkerControl}
                      onClick={() => void runHeaderAction({ type: 'START_BROWSER_LOGIN' })}
                    >
                      Open Browser Again
                    </button>
                    <button
                      type="button"
                      className="kd-btn"
                      disabled={busyWorkerControl}
                      onClick={() => void runHeaderAction({ type: 'CANCEL_BROWSER_LOGIN' })}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="kd-btn"
                      onClick={() => handleSelectTab('settings')}
                    >
                      Extension Setup Help
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      className="kd-btn kd-btn-primary"
                      disabled={busyWorkerControl}
                      onClick={() => void runHeaderAction({ type: 'OPEN_IN_APP_LOGIN' })}
                    >
                      Sign in Inside App
                    </button>
                    <button
                      type="button"
                      className="kd-btn"
                      disabled={busyWorkerControl}
                      onClick={() => void runHeaderAction({ type: 'START_BROWSER_LOGIN' })}
                    >
                      Sign in with Browser
                    </button>
                    <button
                      type="button"
                      className="kd-btn"
                      onClick={() => handleSelectTab('settings')}
                    >
                      Setup Guide
                    </button>
                  </>
                )}
              </div>
            </div>
          </section>
        )}

      {headerError && <div className="kd-alert">{headerError}</div>}

      <main>
        {activeTab === 'overview' && (
          <OverviewTab
            state={appState}
            nowMs={effectiveNowMs}
            status={status}
            onSyncAccountNow={() => dispatch({ type: 'SYNC_ACCOUNT_NOW' })}
            onUpdateUiPrefs={(patch) => dispatch({ type: 'UPDATE_UI_PREFS', patch })}
          />
        )}

        {activeTab === 'rewards' && (
          <RewardsTab
            state={appState}
            status={status}
            onUpdateKeeperConfig={(patch) => dispatch({ type: 'KEEPER_UPDATE_CONFIG', patch })}
            onSyncAccountNow={() => dispatch({ type: 'SYNC_ACCOUNT_NOW' })}
            onDownloadCollectiblesLibrary={() =>
              dispatch({ type: 'DOWNLOAD_COLLECTIBLES_LIBRARY' })
            }
            onOpenCollectiblesPage={() => dispatch({ type: 'OPEN_COLLECTIBLES_PAGE' })}
            onClaimReadyNow={() => dispatch({ type: 'CLAIM_READY_NOW' })}
            onLogReward={(record: ManualRewardPayload) =>
              dispatch({ type: 'LOG_MANUAL_REWARD', record })
            }
            onUpdateReward={(id, patch) => dispatch({ type: 'UPDATE_REWARD', id, patch })}
            onDeleteReward={(id) => dispatch({ type: 'DELETE_REWARD', id })}
          />
        )}

        {activeTab === 'collectibles' && (
          <CollectiblesInventoryView
            state={appState}
            status={status}
            showSyncButton
            onSyncAccountNow={() => dispatch({ type: 'SYNC_ACCOUNT_NOW' })}
            onDownloadCollectiblesLibrary={() =>
              dispatch({ type: 'DOWNLOAD_COLLECTIBLES_LIBRARY' })
            }
            onOpenCollectiblesPage={() => dispatch({ type: 'OPEN_COLLECTIBLES_PAGE' })}
          />
        )}

        {activeTab === 'channels' && (
          <ChannelsTab
            state={appState}
            desktopConfig={desktopConfig}
            liveChannels={status.liveChannels}
            lastChannelLookup={status.lastChannelLookup}
            dropsCampaigns={status.dropsCampaigns}
            activeDropCampaignId={status.activeDropCampaignId}
            dropsLastScannedAt={status.dropsLastScannedAt}
            onUpdateKeeperConfig={(patch) => dispatch({ type: 'KEEPER_UPDATE_CONFIG', patch })}
            onUpdateDesktopConfig={(patch: Partial<DesktopConfig>) =>
              dispatch({ type: 'UPDATE_DESKTOP_CONFIG', patch })
            }
            onLookupChannel={(slug) => dispatch({ type: 'LOOKUP_KICK_CHANNEL', slug })}
            onScanCategory={(category) => dispatch({ type: 'SCAN_FALLBACK_CATEGORY', category })}
            onScanDrops={() => dispatch({ type: 'SCAN_DROPS_NOW' })}
            onExportChannelsCsv={() => handleExportCsvDialog('channels')}
          />
        )}

        {activeTab === 'settings' && (
          <SettingsTab
            state={appState}
            desktopConfig={desktopConfig}
            status={status}
            onOpenInAppLogin={() => dispatch({ type: 'OPEN_IN_APP_LOGIN' })}
            onStartBrowserLogin={() => dispatch({ type: 'START_BROWSER_LOGIN' })}
            onCancelBrowserLogin={() => dispatch({ type: 'CANCEL_BROWSER_LOGIN' })}
            onOpenExtensionFolder={() => dispatch({ type: 'OPEN_EXTENSION_FOLDER' })}
            onOpenKickWindow={() => dispatch({ type: 'TOGGLE_KICK_WINDOW', visible: true })}
            onClearKickSession={() => dispatch({ type: 'CLEAR_KICK_SESSION' })}
            onImportKickCookie={(cookieValue) =>
              dispatch({ type: 'IMPORT_KICK_COOKIE', cookieValue })
            }
            onUpdateUiPrefs={(patch) => dispatch({ type: 'UPDATE_UI_PREFS', patch })}
            onUpdateStreakResetHour={(resetHourLocal) =>
              dispatch({ type: 'UPDATE_STREAK_PREFS', resetHourLocal })
            }
            onUpdateKeeperConfig={(patch) => dispatch({ type: 'KEEPER_UPDATE_CONFIG', patch })}
            onUpdateDesktopConfig={(patch) => dispatch({ type: 'UPDATE_DESKTOP_CONFIG', patch })}
            onExportJsonDialog={handleExportJsonDialog}
            onImportJsonDialog={handleImportJsonDialog}
            onExportCsvDialog={handleExportCsvDialog}
          />
        )}
      </main>
    </div>
  );
}
