import { startTransition, useEffect, useMemo, useRef, useState } from 'react';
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
  DesktopUpdateCheckResult,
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
import { DropsTab } from './tabs/DropsTab.js';
import { OverviewTab } from './tabs/OverviewTab.js';
import { RewardsTab, type ManualRewardPayload } from './tabs/RewardsTab.js';
import { SettingsTab } from './tabs/SettingsTab.js';
import { TwitchTab } from './tabs/TwitchTab.js';
import { BadgeRadarTab } from './tabs/BadgeRadarTab.js';
import { CommandPalette, type PaletteCommand } from './components/CommandPalette.js';
import { ToastStack, useToasts } from './components/ToastStack.js';
import { ActiveSessionOverlay } from './components/ActiveSessionOverlay.js';
import { APP_VERSION } from './appVersion.js';
import {
  BrowserSignInProgress,
  ExtensionSetupGuide,
  browserButtonLabel,
} from './components/BrowserSignIn.js';

export type DashboardTabId =
  | 'overview'
  | 'drops'
  | 'twitch'
  | 'rewards'
  | 'collectibles'
  | 'channels'
  | 'settings'
  | 'badges';

export interface DashboardAppProps {
  initialSnapshot?: DesktopStateSnapshot;
  initialTab?: DashboardTabId;
  nowMsOverride?: number;
}

const TABS: Array<{ id: DashboardTabId; label: string }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'drops', label: 'Drops' },
  { id: 'twitch', label: 'Twitch' },
  { id: 'rewards', label: 'Rewards' },
  { id: 'collectibles', label: 'Collectibles' },
  { id: 'channels', label: 'Channels' },
  { id: 'settings', label: 'Settings' },
  { id: 'badges', label: 'Badge Radar' },
];

const KICK_TABS: Array<{ id: DashboardTabId; label: string; shortcut: string }> = [
  { id: 'overview', label: 'Overview', shortcut: 'Alt+1' },
  { id: 'drops', label: 'Drops', shortcut: 'Alt+2' },
  { id: 'rewards', label: 'Rewards', shortcut: 'Alt+4' },
  { id: 'collectibles', label: 'Collectibles', shortcut: 'Alt+5' },
  { id: 'channels', label: 'Channels', shortcut: 'Alt+6' },
];

function resolveInitialTab(initialTab?: DashboardTabId): DashboardTabId {
  if (initialTab) return initialTab;
  if (typeof window !== 'undefined') {
    const hash = window.location.hash.replace(/^#/, '').toLowerCase();
    if (
      hash === 'overview' ||
      hash === 'drops' ||
      hash === 'twitch' ||
      hash === 'rewards' ||
      hash === 'collectibles' ||
      hash === 'channels' ||
      hash === 'settings' ||
      hash === 'badges'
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
  const menuRef = useRef<HTMLDetailsElement | null>(null);
  const [paletteOpen, setPaletteOpen] = useState<boolean>(false);
  const [showSignInSetup, setShowSignInSetup] = useState<boolean>(false);
  // Full-screen Active Session view. Tests pass `initialTab`, so they keep the tab view.
  const [focusViewOpen, setFocusViewOpen] = useState<boolean>(() =>
    Boolean(
      (initialSnapshot?.appState.keeperConfig.enabled ||
        initialSnapshot?.appState.twitch?.config.enabled) &&
        initialTab === undefined,
    ),
  );
  const [availableUpdate, setAvailableUpdate] = useState<DesktopUpdateCheckResult | null>(null);
  const [updateBannerDismissed, setUpdateBannerDismissed] = useState<boolean>(false);
  const [installingUpdate, setInstallingUpdate] = useState<boolean>(false);
  const { toasts, pushToast, dismissToast } = useToasts();

  // Background update check: on mount and every 6 hours (live app only, needs a token).
  const updateToken = snapshot?.desktopConfig.githubUpdateToken ?? null;
  useEffect(() => {
    if (initialSnapshot !== undefined || !updateToken) return;
    let mounted = true;
    const check = async (): Promise<void> => {
      const api = getKickDesktopApi();
      if (!api) return;
      try {
        const res = await api.checkForUpdates();
        if (mounted && res.ok && res.updateAvailable && res.downloadUrl) {
          setAvailableUpdate(res);
          setUpdateBannerDismissed(false);
        }
      } catch {
        // Silent in the background; Settings shows explicit check errors.
      }
    };
    void check();
    const timer = setInterval(() => void check(), 6 * 60 * 60 * 1000);
    return () => {
      mounted = false;
      clearInterval(timer);
    };
  }, [initialSnapshot, updateToken]);

  // Open the focus view when a player (Kick or Twitch) starts; close it when both stop.
  const liveEnabledFlag = snapshot
    ? Boolean(snapshot.appState.keeperConfig.enabled || snapshot.appState.twitch?.config.enabled)
    : undefined;
  const prevLiveEnabledRef = useRef<boolean | undefined>(liveEnabledFlag);
  useEffect(() => {
    const prev = prevLiveEnabledRef.current;
    prevLiveEnabledRef.current = liveEnabledFlag;
    if (liveEnabledFlag === undefined || liveEnabledFlag === prev) return;
    if (!liveEnabledFlag) {
      setFocusViewOpen(false);
    } else if (prev === false || initialTab === undefined) {
      setFocusViewOpen(true);
    }
  }, [liveEnabledFlag, initialTab]);

  // Keep the page behind the overlay from scrolling.
  const overlayVisible = Boolean(liveEnabledFlag && focusViewOpen);
  useEffect(() => {
    if (!overlayVisible || typeof document === 'undefined') return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previous;
    };
  }, [overlayVisible]);

  // Celebrate a completed sign-in (browser or in-app) from whichever tab is open.
  const authPhase = snapshot?.status.browserAuth?.phase;
  const authMessage = snapshot?.status.browserAuth?.message;
  const prevAuthPhaseRef = useRef<string | undefined>(authPhase);
  useEffect(() => {
    const prev = prevAuthPhaseRef.current;
    prevAuthPhaseRef.current = authPhase;
    if (authPhase === 'connected' && prev !== undefined && prev !== 'connected') {
      pushToast('success', authMessage ?? 'Signed in to Kick');
    }
  }, [authPhase, authMessage, pushToast]);
  // Latest tab selector for the global keyboard handler (avoids re-binding listeners).
  const selectTabRef = useRef<(tab: DashboardTabId) => void>(() => undefined);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const handlePointerDown = (event: MouseEvent): void => {
      if (menuRef.current && menuRef.current.open && !menuRef.current.contains(event.target as Node)) {
        menuRef.current.open = false;
      }
    };
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && menuRef.current?.open) {
        menuRef.current.open = false;
        return;
      }
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        if (menuRef.current) menuRef.current.open = false;
        setPaletteOpen((open) => !open);
        return;
      }
      if (event.altKey && !event.ctrlKey && !event.metaKey && /^[1-7]$/.test(event.key)) {
        const tab = TABS[Number(event.key) - 1];
        if (tab) {
          event.preventDefault();
          selectTabRef.current(tab.id);
        }
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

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

    // Background pushes are non-urgent: let typing/clicks interrupt a large re-render.
    const unsubscribe = api.subscribeSnapshot((nextSnapshot) => {
      if (mounted) startTransition(() => setSnapshot(nextSnapshot));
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
    // Countdowns only need minute precision; pause entirely while the window is
    // hidden/minimized and catch up instantly when it becomes visible again.
    let timer: ReturnType<typeof setInterval> | null = null;
    const tick = (): void => startTransition(() => setNowMs(Date.now()));
    const start = (): void => {
      if (timer === null) timer = setInterval(tick, 15_000);
    };
    const stop = (): void => {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    };
    const handleVisibility = (): void => {
      if (document.visibilityState === 'hidden') {
        stop();
      } else {
        tick();
        start();
      }
    };
    start();
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [nowMsOverride]);

  const handleSelectTab = (tab: DashboardTabId): void => {
    setActiveTab(tab);
    setFocusViewOpen(false);
    if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
    if (initialTab === undefined && typeof window !== 'undefined') {
      try {
        window.history.replaceState(null, '', `#${tab}`);
      } catch {
        // Ignore history restrictions in file:// environments.
      }
    }
  };

  selectTabRef.current = handleSelectTab;

  // Memoized so UI-only state changes (toasts, menus, palette) don't recompute metrics.
  // Declared before the early return below to keep hook order stable.
  const effectiveNowMs = nowMsOverride ?? nowMs;
  const memoAppState = snapshot?.appState ?? null;
  const memoMetrics = useMemo(
    () => (memoAppState ? deriveDashboardMetrics(memoAppState, effectiveNowMs) : null),
    [memoAppState, effectiveNowMs],
  );
  const memoStatusPill = useMemo(
    () => (snapshot ? deriveWorkerStatusPill(snapshot) : null),
    [snapshot],
  );

  if (!snapshot || !memoMetrics || !memoStatusPill) {
    return (
      <div className="kd-shell" style={{ background: KICK_THEME.bg, color: KICK_THEME.colors.text }}>
        <div
          className="kd-card kd-muted"
          style={{ background: KICK_THEME.card, borderColor: KICK_THEME.border }}
        >
          {headerError || 'Loading Kick Tracker Desktop Dashboard...'}
        </div>
        {!headerError && (
          <div className="kd-grid-2" aria-hidden="true">
            <div className="kd-skeleton" style={{ height: '180px' }} />
            <div className="kd-skeleton" style={{ height: '180px' }} />
          </div>
        )}
      </div>
    );
  }

  const { appState, desktopConfig, status } = snapshot;
  const metrics = memoMetrics;
  const statusPill = memoStatusPill;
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

  const runHeaderAction = async (
    action: DesktopRendererAction,
    successMessage?: string,
  ): Promise<void> => {
    if (busyWorkerControl) return;
    setBusyWorkerControl(true);
    setHeaderError(null);
    try {
      const res = await dispatch(action);
      if (!res.ok) {
        setHeaderError(res.error);
        pushToast('error', res.error);
      } else if (successMessage) {
        pushToast('success', successMessage);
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

  const handleInstallUpdate = async (): Promise<void> => {
    const downloadUrl = availableUpdate?.downloadUrl;
    if (!downloadUrl || installingUpdate) return;
    const api = getKickDesktopApi();
    if (!api) {
      pushToast('error', 'Desktop IPC bridge is unavailable.');
      return;
    }
    setInstallingUpdate(true);
    try {
      const res = await api.installUpdate(downloadUrl);
      if (!res.ok) pushToast('error', res.error ?? 'Failed to download the update.');
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Failed to download the update.');
    } finally {
      setInstallingUpdate(false);
    }
  };

  const dismissUpdateBanner = (): void => setUpdateBannerDismissed(true);
  const visibleUpdate = updateBannerDismissed ? null : availableUpdate;

  const dropsBadgeCount = (status.dropsCampaigns ?? []).filter(
    (c) => c.status === 'active' || c.status === 'upcoming',
  ).length;

  const closeMenu = (): void => {
    if (menuRef.current) {
      menuRef.current.open = false;
    }
  };

  const keeperEnabled = appState.keeperConfig.enabled;
  const twitchEnabled = Boolean(appState.twitch?.config.enabled);
  const liveEnabled = keeperEnabled || twitchEnabled;
  const autoDropsEnabled = appState.keeperConfig.autoDropsEnabled;
  const paletteCommands: PaletteCommand[] = [
    ...TABS.map((tab, idx) => ({
      id: `nav-${tab.id}`,
      label: `Go to ${tab.label}`,
      group: 'Navigate',
      hint: `Alt+${idx + 1}`,
      keywords: tab.id === 'twitch' ? 'tab open page twitch drops channel points' : 'tab open page',
      run: () => handleSelectTab(tab.id),
    })),
    ...(liveEnabled
      ? [
          {
            id: 'live-focus',
            label: focusViewOpen ? 'Show Full Dashboard' : 'Open Live Focus View',
            group: 'Navigate',
            keywords: 'active session focus live timer',
            run: () => setFocusViewOpen((open) => !open),
          },
        ]
      : []),
    {
      id: 'player-toggle',
      label: keeperEnabled ? 'Stop Background Player' : 'Start Background Player',
      group: 'Player',
      keywords: 'keeper worker play pause',
      disabled: busyWorkerControl,
      run: () =>
        void runHeaderAction(
          { type: keeperEnabled ? 'KEEPER_STOP' : 'KEEPER_START' },
          keeperEnabled ? 'Background player stopped' : 'Background player started',
        ),
    },
    {
      id: 'kick-window',
      label: status.isKickWindowVisible ? 'Hide Kick Window' : 'Show Kick Window',
      group: 'Player',
      keywords: 'preview stream',
      disabled: busyWorkerControl,
      run: () => void runHeaderAction({ type: 'TOGGLE_KICK_WINDOW' }),
    },
    {
      id: 'twitch-player-toggle',
      label: twitchEnabled ? 'Stop Twitch Player' : 'Start Twitch Player',
      group: 'Twitch',
      keywords: 'twitch player worker play pause',
      disabled: busyWorkerControl,
      run: () =>
        void runHeaderAction(
          { type: twitchEnabled ? 'TWITCH_STOP' : 'TWITCH_START' },
          twitchEnabled ? 'Twitch player stopped' : 'Twitch player started',
        ),
    },
    {
      id: 'twitch-scan-drops',
      label: 'Scan Twitch Drops',
      group: 'Twitch',
      keywords: 'twitch refresh campaigns drops',
      disabled: busyWorkerControl,
      run: () => void runHeaderAction({ type: 'TWITCH_SCAN_DROPS_NOW' }, 'Twitch drops scan complete'),
    },
    {
      id: 'auto-drops',
      label: autoDropsEnabled ? 'Disable Autonomous Drop Farming' : 'Enable Autonomous Drop Farming',
      group: 'Drops',
      keywords: 'auto drops farm',
      disabled: busyWorkerControl,
      run: () =>
        void runHeaderAction(
          { type: 'KEEPER_UPDATE_CONFIG', patch: { autoDropsEnabled: !autoDropsEnabled } },
          autoDropsEnabled ? 'Auto drop farming off' : 'Auto drop farming on',
        ),
    },
    {
      id: 'scan-drops',
      label: 'Scan Drops Now',
      group: 'Drops',
      keywords: 'refresh campaigns',
      disabled: busyWorkerControl,
      run: () => void runHeaderAction({ type: 'SCAN_DROPS_NOW' }, 'Drops scan complete'),
    },
    {
      id: 'claim-ready',
      label: 'Claim Ready Rewards Now',
      group: 'Rewards',
      keywords: 'open cases claim drops',
      disabled: busyWorkerControl,
      run: () => void runHeaderAction({ type: 'CLAIM_READY_NOW' }, 'Claim attempt finished'),
    },
    {
      id: 'sync-account',
      label: 'Sync Account & Inventory',
      group: 'Account',
      keywords: 'refresh profile backtrack',
      disabled: busyWorkerControl,
      run: () => void runHeaderAction({ type: 'SYNC_ACCOUNT_NOW' }, 'Account & inventory synced'),
    },
    {
      id: 'resource-saver',
      label: desktopConfig.resourceSaverEnabled ? 'Turn Resource Saver Off' : 'Turn Resource Saver On',
      group: 'Worker',
      keywords: 'cpu memory performance eco',
      disabled: busyWorkerControl,
      run: () =>
        void runHeaderAction(
          {
            type: 'UPDATE_DESKTOP_CONFIG',
            patch: { resourceSaverEnabled: !desktopConfig.resourceSaverEnabled },
          },
          desktopConfig.resourceSaverEnabled ? 'Resource saver off' : 'Resource saver on',
        ),
    },
    ...(['hidden', 'offscreen_1fps', 'micro_window'] as const).map((mode) => ({
      id: `mode-${mode}`,
      label: `Worker Mode: ${formatWorkerModeLabel(mode)}`,
      group: 'Worker',
      keywords: 'mode background',
      disabled: busyWorkerControl || desktopConfig.workerMode === mode,
      run: () =>
        void runHeaderAction(
          { type: 'UPDATE_DESKTOP_CONFIG', patch: { workerMode: mode } },
          `Worker mode: ${formatWorkerModeLabel(mode)}`,
        ),
    })),
    {
      id: 'export-json',
      label: 'Export Full JSON Backup…',
      group: 'Data',
      keywords: 'backup save',
      run: () =>
        void handleExportJsonDialog().then((res) => {
          if (!res.ok) pushToast('error', res.error ?? 'Export failed');
          else if (!res.canceled) pushToast('success', 'Backup exported');
        }),
    },
  ];

  return (
    <div className="kd-shell" style={{ background: KICK_THEME.bg, color: KICK_THEME.colors.text }}>
      <header
        className="kd-card kd-header"
        style={{ background: KICK_THEME.card, borderColor: KICK_THEME.border }}
      >
        <div className="kd-topbar">
          <div className="kd-row" style={{ gap: '10px' }}>
            <span
              className={
                appState.keeperRuntime.playbackState === 'playing' && appState.keeperConfig.enabled
                  ? 'kd-live-dot'
                  : 'kd-live-dot kd-live-dot-idle'
              }
              title={statusPill.label}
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
            {appState.keeperConfig.autoDropsEnabled && (() => {
              const activeCamp = (status.dropsCampaigns ?? []).find(
                (c) => c.id === status.activeDropCampaignId,
              );
              const label = activeCamp
                ? `Auto Drops: ${activeCamp.categoryName} (${formatWatchMinutes(activeCamp.progressMinutes)} / ${formatWatchMinutes(activeCamp.maxRequiredMinutes)})`
                : 'Auto Drops: Active / Scanning';
              return (
                <button
                  type="button"
                  className="kd-badge kd-mono"
                  style={{
                    color: KICK_THEME.accent,
                    borderColor: 'rgba(83, 252, 24, 0.35)',
                    background: 'rgba(83, 252, 24, 0.08)',
                    cursor: 'pointer',
                  }}
                  onClick={() => handleSelectTab('drops')}
                >
                  {label}
                </button>
              );
            })()}
            {liveEnabled && !focusViewOpen && (
              <button
                type="button"
                className="kd-btn kd-live-focus-btn"
                title="Return to the full-screen Active Session view"
                onClick={() => setFocusViewOpen(true)}
              >
                <span className="kd-live-focus-dot" aria-hidden="true" /> Live Focus
              </button>
            )}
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

            <button
              type="button"
              className="kd-btn kd-palette-trigger"
              title="Command palette (Ctrl+K)"
              onClick={() => setPaletteOpen(true)}
            >
              <span aria-hidden="true">⌕</span> Search <kbd className="kd-kbd">Ctrl K</kbd>
            </button>

            <details ref={menuRef} className="kd-menu-popover">
              <summary className="kd-menu-trigger" aria-label="Controls Menu">
                Menu ▾
              </summary>
              <div className="kd-menu-panel">
                <div className="kd-muted kd-label">Worker Telemetry</div>
                <div className="kd-row" style={{ flexWrap: 'wrap', gap: '6px', justifyContent: 'flex-start' }}>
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
                  <span className="kd-badge kd-mono kd-muted" title="Background Kick worker memory">
                    Worker RAM: {memoryBadgeText}
                  </span>
                </div>

                <div
                  className="kd-muted kd-label"
                  style={{ borderTop: `1px solid ${KICK_THEME.border}`, paddingTop: '8px' }}
                >
                  Quick Actions
                </div>
                <div className="kd-stack" style={{ gap: '6px' }}>
                  <button
                    type="button"
                    className="kd-btn"
                    disabled={busyWorkerControl}
                    onClick={() => {
                      closeMenu();
                      void runHeaderAction({ type: 'TOGGLE_KICK_WINDOW' });
                    }}
                  >
                    {status.isKickWindowVisible ? 'Hide Kick Window' : 'Show Kick Window'}
                  </button>
                  {status.isKickWindowVisible && (
                    <button
                      type="button"
                      className="kd-btn"
                      disabled={busyWorkerControl}
                      onClick={() => {
                        closeMenu();
                        void runHeaderAction({
                          type: 'SET_PREVIEW_UNMUTED',
                          unmuted: !status.isPreviewUnmuted,
                        });
                      }}
                    >
                      {status.isPreviewUnmuted ? 'Mute Preview' : 'Unmute Preview'}
                    </button>
                  )}
                  <button
                    type="button"
                    className="kd-btn"
                    disabled={busyWorkerControl}
                    onClick={() => {
                      closeMenu();
                      void runHeaderAction({ type: 'SYNC_ACCOUNT_NOW' }, 'Account & inventory synced');
                    }}
                  >
                    Sync Account &amp; Inventory
                  </button>
                  <button
                    type="button"
                    className="kd-btn"
                    disabled={busyWorkerControl}
                    onClick={() => {
                      closeMenu();
                      void runHeaderAction({ type: 'SCAN_DROPS_NOW' }, 'Drops scan complete');
                    }}
                  >
                    Scan Drops Now
                  </button>
                  <button
                    type="button"
                    className="kd-btn"
                    disabled={busyWorkerControl}
                    onClick={() => {
                      closeMenu();
                      void runHeaderAction({ type: 'CLAIM_READY_NOW' }, 'Claim attempt finished');
                    }}
                  >
                    Claim Ready Now
                  </button>
                  <button
                    type="button"
                    className="kd-btn"
                    onClick={() => {
                      closeMenu();
                      handleSelectTab('settings');
                    }}
                  >
                    Open Settings
                  </button>
                </div>
                <div className="kd-menu-version kd-muted kd-mono">
                  Kick Tracker v{APP_VERSION} • <kbd className="kd-kbd">Ctrl K</kbd> for commands
                </div>
              </div>
            </details>
          </div>
        </div>

        <nav className="kd-tabs" role="tablist" aria-label="Platform and dashboard sections" style={{ justifyContent: 'space-between' }}>
          <div className="kd-row" style={{ gap: '6px', flexWrap: 'wrap' }}>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab !== 'twitch' && activeTab !== 'badges' && activeTab !== 'settings'}
              className={
                activeTab !== 'twitch' && activeTab !== 'badges' && activeTab !== 'settings'
                  ? 'kd-tab kd-tab-active'
                  : 'kd-tab'
              }
              style={
                activeTab !== 'twitch' && activeTab !== 'badges' && activeTab !== 'settings'
                  ? { color: KICK_THEME.bg, background: KICK_THEME.accent, borderColor: KICK_THEME.accent }
                  : { color: KICK_THEME.mutedText, background: KICK_THEME.bg, borderColor: KICK_THEME.border }
              }
              onClick={() => {
                if (activeTab === 'twitch' || activeTab === 'badges' || activeTab === 'settings') {
                  handleSelectTab('overview');
                }
              }}
            >
              Kick{dropsBadgeCount > 0 ? ` (${dropsBadgeCount})` : ''}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'twitch'}
              className={activeTab === 'twitch' ? 'kd-tab kd-tab-active' : 'kd-tab'}
              style={
                activeTab === 'twitch'
                  ? { color: '#FFFFFF', background: '#9146FF', borderColor: '#9146FF' }
                  : { color: KICK_THEME.mutedText, background: KICK_THEME.bg, borderColor: KICK_THEME.border }
              }
              title="Twitch (Alt+3)"
              onClick={() => handleSelectTab('twitch')}
            >
              Twitch
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'badges'}
              className={activeTab === 'badges' ? 'kd-tab kd-tab-active' : 'kd-tab'}
              style={
                activeTab === 'badges'
                  ? { color: KICK_THEME.bg, background: KICK_THEME.accent, borderColor: KICK_THEME.accent }
                  : { color: KICK_THEME.mutedText, background: KICK_THEME.bg, borderColor: KICK_THEME.border }
              }
              onClick={() => handleSelectTab('badges')}
            >
              Badge Radar
              {(status.badgeRadar?.badges?.filter((b) => b.isActive && b.costKind === 'free').length ?? 0) > 0
                ? ` (${status.badgeRadar!.badges.filter((b) => b.isActive && b.costKind === 'free').length})`
                : ''}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'settings'}
              className={activeTab === 'settings' ? 'kd-tab kd-tab-active' : 'kd-tab'}
              style={
                activeTab === 'settings'
                  ? { color: KICK_THEME.bg, background: KICK_THEME.accent, borderColor: KICK_THEME.accent }
                  : { color: KICK_THEME.mutedText, background: KICK_THEME.bg, borderColor: KICK_THEME.border }
              }
              title="Settings (Alt+7)"
              onClick={() => handleSelectTab('settings')}
            >
              Settings
            </button>
          </div>
          {activeTab !== 'twitch' && activeTab !== 'badges' && activeTab !== 'settings' && (
            <div className="kd-row" style={{ gap: '6px', flexWrap: 'wrap' }}>
              {KICK_TABS.map((tab) => {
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
                            padding: '5px 10px',
                            fontSize: '12px',
                          }
                        : {
                            color: KICK_THEME.mutedText,
                            background: KICK_THEME.bg,
                            borderColor: KICK_THEME.border,
                            padding: '5px 10px',
                            fontSize: '12px',
                          }
                    }
                    title={`${tab.label} (${tab.shortcut})`}
                    onClick={() => handleSelectTab(tab.id)}
                  >
                    {tab.label}
                    {tab.id === 'drops' && dropsBadgeCount > 0 ? ` (${dropsBadgeCount})` : ''}
                  </button>
                );
              })}
            </div>
          )}
        </nav>
      </header>

      {visibleUpdate && (
        <div className="kd-update-banner" role="status">
          <div className="kd-update-banner-text">
            <span className="kd-update-banner-dot" aria-hidden="true" />
            <span>
              <strong>Update available:</strong> v{visibleUpdate.latestVersion}{' '}
              <span className="kd-muted">(current v{visibleUpdate.currentVersion})</span>
            </span>
          </div>
          <div className="kd-update-banner-actions">
            <button
              type="button"
              className="kd-btn kd-btn-primary"
              disabled={installingUpdate}
              onClick={() => void handleInstallUpdate()}
            >
              {installingUpdate ? 'Downloading…' : 'Download & Install'}
            </button>
            <button type="button" className="kd-btn" onClick={dismissUpdateBanner}>
              Later
            </button>
          </div>
        </div>
      )}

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
          <section className="kd-card kd-signin-card">
            <div style={{ marginBottom: '12px' }}>
              <div style={{ fontSize: '15px', fontWeight: 700, color: KICK_THEME.accent }}>
                Connect Your Kick Account
              </div>
              <div className="kd-muted" style={{ fontSize: '12px', marginTop: '4px' }}>
                Pick how you sign in to Kick. Your session is saved securely and renewed
                automatically — you only do this once.
              </div>
            </div>

            {status.inAppLoginPending ? (
              <div className="kd-signin-pending">
                <div style={{ color: KICK_THEME.accent, fontSize: '12px' }}>
                  Kick sign-in window is open — log in with your Kick email/password (2FA works too).
                  Kick Tracker closes it automatically, then syncs your profile and rewards.
                </div>
                <div className="kd-row" style={{ gap: '8px', justifyContent: 'flex-start' }}>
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
                </div>
              </div>
            ) : status.browserAuth?.phase === 'waiting' ||
              status.browserAuth?.phase === 'expired' ||
              status.browserAuth?.phase === 'error' ? (
              <div className="kd-signin-pending">
                <BrowserSignInProgress auth={status.browserAuth} />
                {status.browserAuth.message && (
                  <div
                    className={
                      status.browserAuth.phase === 'waiting' &&
                      !status.browserAuth.needsExtensionSetup
                        ? 'kd-signin-message'
                        : 'kd-signin-message kd-signin-message-warn'
                    }
                  >
                    {status.browserAuth.message}
                  </div>
                )}
                <div className="kd-row" style={{ gap: '8px', justifyContent: 'flex-start', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="kd-btn kd-btn-primary"
                    disabled={busyWorkerControl}
                    onClick={() =>
                      void runHeaderAction({
                        type: 'START_BROWSER_LOGIN',
                        ...(status.browserAuth?.launchedVia === 'edge'
                          ? { browser: 'edge' as const }
                          : {}),
                      })
                    }
                  >
                    {status.browserAuth.phase === 'waiting'
                      ? `Open ${status.browserAuth.launchedVia === 'edge' ? 'Edge' : browserButtonLabel(status.browserAuth.browser)} Again`
                      : 'Try Again'}
                  </button>
                  <button
                    type="button"
                    className="kd-btn"
                    disabled={busyWorkerControl}
                    onClick={() => void runHeaderAction({ type: 'CANCEL_BROWSER_LOGIN' })}
                  >
                    Cancel
                  </button>
                  {!status.browserAuth.needsExtensionSetup && (
                    <button
                      type="button"
                      className="kd-btn"
                      onClick={() => setShowSignInSetup((v) => !v)}
                    >
                      Extension Setup Help
                    </button>
                  )}
                  <button
                    type="button"
                    className="kd-btn"
                    disabled={busyWorkerControl}
                    onClick={() => void runHeaderAction({ type: 'OPEN_IN_APP_LOGIN' })}
                  >
                    Use Email &amp; Password Instead
                  </button>
                </div>
                {(status.browserAuth.needsExtensionSetup || showSignInSetup) && (
                  <ExtensionSetupGuide
                    auth={status.browserAuth}
                    busy={busyWorkerControl}
                    onCopy={(what) => dispatch({ type: 'COPY_SIGN_IN_HELP', what })}
                    onOpenFolder={() => dispatch({ type: 'OPEN_EXTENSION_FOLDER' })}
                    onRetry={(browser) =>
                      dispatch({ type: 'START_BROWSER_LOGIN', ...(browser ? { browser } : {}) })
                    }
                  />
                )}
              </div>
            ) : (
              <>
                <div className="kd-signin-choices">
                  <div className="kd-signin-choice">
                    <div className="kd-signin-choice-title">Email &amp; password</div>
                    <div className="kd-muted kd-signin-choice-desc">
                      Fastest. Signs in right here — no browser or extension needed.
                    </div>
                    <button
                      type="button"
                      className="kd-btn kd-btn-primary"
                      disabled={busyWorkerControl}
                      onClick={() => void runHeaderAction({ type: 'OPEN_IN_APP_LOGIN' })}
                    >
                      Sign in Inside App
                    </button>
                  </div>
                  <div className="kd-signin-choice">
                    <div className="kd-signin-choice-title">Google, Apple or other</div>
                    <div className="kd-muted kd-signin-choice-desc">
                      {status.browserAuth?.browser?.supportsExtension === false
                        ? `${status.browserAuth.browser.name} can't run the companion extension, so this opens Microsoft Edge.`
                        : `Opens ${status.browserAuth?.browser?.name ?? 'your browser'}. Already signed in to Kick there? It connects automatically.`}
                    </div>
                    <button
                      type="button"
                      className="kd-btn"
                      disabled={busyWorkerControl}
                      onClick={() =>
                        void runHeaderAction({
                          type: 'START_BROWSER_LOGIN',
                          ...(status.browserAuth?.browser?.supportsExtension === false
                            ? { browser: 'edge' as const }
                            : {}),
                        })
                      }
                    >
                      {status.browserAuth?.browser?.supportsExtension === false
                        ? 'Sign in with Edge'
                        : `Sign in with ${browserButtonLabel(status.browserAuth?.browser)}`}
                    </button>
                    <button
                      type="button"
                      className="kd-link-btn"
                      onClick={() => setShowSignInSetup((v) => !v)}
                    >
                      {showSignInSetup ? 'Hide Extension Setup Guide' : 'First time? Extension Setup Guide'}
                    </button>
                  </div>
                </div>
                {showSignInSetup && (
                  <ExtensionSetupGuide
                    auth={status.browserAuth}
                    busy={busyWorkerControl}
                    onCopy={(what) => dispatch({ type: 'COPY_SIGN_IN_HELP', what })}
                    onOpenFolder={() => dispatch({ type: 'OPEN_EXTENSION_FOLDER' })}
                    onRetry={(browser) =>
                      dispatch({ type: 'START_BROWSER_LOGIN', ...(browser ? { browser } : {}) })
                    }
                  />
                )}
              </>
            )}
          </section>
        )}

      {headerError && <div className="kd-alert">{headerError}</div>}

      <main key={activeTab} className="kd-tab-panel">
        {activeTab === 'overview' && (
          <OverviewTab
            state={appState}
            nowMs={effectiveNowMs}
            status={status}
            onSyncAccountNow={() => dispatch({ type: 'SYNC_ACCOUNT_NOW' })}
            onUpdateUiPrefs={(patch) => dispatch({ type: 'UPDATE_UI_PREFS', patch })}
            onDispatch={dispatch}
            onOpenLiveFocus={() => setFocusViewOpen(true)}
            onNavigateTab={handleSelectTab}
          />
        )}

        {activeTab === 'drops' && (
          <DropsTab
            state={appState}
            status={status}
            nowMs={effectiveNowMs}
            onUpdateKeeperConfig={(patch) => dispatch({ type: 'KEEPER_UPDATE_CONFIG', patch })}
            onScanDrops={() => dispatch({ type: 'SCAN_DROPS_NOW' })}
            onClaimReadyNow={() => dispatch({ type: 'CLAIM_READY_NOW' })}
          />
        )}

        {activeTab === 'twitch' && (
          <TwitchTab
            snapshot={snapshot}
            nowMs={effectiveNowMs}
            busy={busyWorkerControl}
            onDispatch={dispatch}
          />
        )}

        {activeTab === 'badges' && (
          <BadgeRadarTab
            badgeRadar={status.badgeRadar}
            hasDiscordConfigured={Boolean(desktopConfig.discordBotToken && desktopConfig.discordChannelId)}
            onDispatch={dispatch}
            onOpenSettings={() => handleSelectTab('settings')}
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
            onNavigateTab={handleSelectTab}
            nowMs={effectiveNowMs}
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
            twitchLiveChannels={status.twitch?.liveChannels}
            lastChannelLookup={status.lastChannelLookup}
            dropsCampaigns={status.dropsCampaigns}
            activeDropCampaignId={status.activeDropCampaignId}
            dropsLastScannedAt={status.dropsLastScannedAt}
            onDispatch={dispatch}
            onUpdateKeeperConfig={(patch) => dispatch({ type: 'KEEPER_UPDATE_CONFIG', patch })}
            onUpdateDesktopConfig={(patch: Partial<DesktopConfig>) =>
              dispatch({ type: 'UPDATE_DESKTOP_CONFIG', patch })
            }
            onLookupChannel={(slug) => dispatch({ type: 'LOOKUP_KICK_CHANNEL', slug })}
            onScanCategory={(category) => dispatch({ type: 'SCAN_FALLBACK_CATEGORY', category })}
            onScanDrops={() => dispatch({ type: 'SCAN_DROPS_NOW' })}
            onExportChannelsCsv={() => handleExportCsvDialog('channels')}
            onNavigateTab={handleSelectTab}
          />
        )}

        {activeTab === 'settings' && (
          <SettingsTab
            state={appState}
            desktopConfig={desktopConfig}
            status={status}
            onDispatch={dispatch}
            onOpenInAppLogin={() => dispatch({ type: 'OPEN_IN_APP_LOGIN' })}
            onStartBrowserLogin={(browser) =>
              dispatch({ type: 'START_BROWSER_LOGIN', ...(browser ? { browser } : {}) })
            }
            onCopySignInHelp={(what) => dispatch({ type: 'COPY_SIGN_IN_HELP', what })}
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

      {liveEnabled && focusViewOpen && (
        <ActiveSessionOverlay
          appState={appState}
          status={status}
          busy={busyWorkerControl}
          {...(nowMsOverride !== undefined ? { nowMsOverride } : {})}
          onShowDashboard={() => setFocusViewOpen(false)}
          onPreviewKickWindow={() => void runHeaderAction({ type: 'TOGGLE_KICK_WINDOW', visible: true })}
          onStopPlayer={() => void runHeaderAction({ type: 'KEEPER_STOP' }, 'Background player stopped')}
          onPreviewTwitchWindow={() =>
            void runHeaderAction({ type: 'TWITCH_TOGGLE_WINDOW', visible: true })
          }
          onStopTwitchPlayer={() =>
            void runHeaderAction({ type: 'TWITCH_STOP' }, 'Twitch player stopped')
          }
          availableUpdate={visibleUpdate}
          installingUpdate={installingUpdate}
          onInstallUpdate={() => void handleInstallUpdate()}
          onDismissUpdate={dismissUpdateBanner}
        />
      )}

      <CommandPalette
        open={paletteOpen}
        commands={paletteCommands}
        onClose={() => setPaletteOpen(false)}
      />
      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
