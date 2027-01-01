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
import type { KickAccountId } from '../shared/kickAccounts.js';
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
import { AutoChatTab } from './tabs/AutoChatTab.js';
import { CollectiblesInventoryView } from './components/CollectiblesInventoryView.js';
import { DropsTab } from './tabs/DropsTab.js';
import { OverviewTab } from './tabs/OverviewTab.js';
import { WatchTab } from './tabs/WatchTab.js';
import { RewardsTab, type ManualRewardPayload } from './tabs/RewardsTab.js';
import { SettingsTab, type SettingsSectionFilter } from './tabs/SettingsTab.js';
import { TWITCH_SECTIONS, TwitchTab, type TwitchSection } from './tabs/TwitchTab.js';
import { BadgeRadarTab } from './tabs/BadgeRadarTab.js';
import { CommandPalette, type PaletteCommand } from './components/CommandPalette.js';
import { ToastStack, useToasts } from './components/ToastStack.js';
import { AccountSwitcher } from './components/AccountSwitcher.js';
import { ActiveSessionOverlay } from './components/ActiveSessionOverlay.js';
import { APP_VERSION } from './appVersion.js';
import {
  BrowserSignInProgress,
  ExtensionSetupGuide,
  browserButtonLabel,
  namedTarget,
  otherSignInBrowsers,
  signInBrowserButtonLabel,
} from './components/BrowserSignIn.js';
import {
  NAMED_BROWSER_NAMES,
  NAMED_BROWSER_SHORT_NAMES,
} from '../shared/namedBrowsers.js';

export type DashboardTabId =
  | 'watch'
  | 'overview'
  | 'drops'
  | 'twitch'
  | 'rewards'
  | 'collectibles'
  | 'channels'
  | 'auto-chat'
  | 'settings'
  | 'badges'
  | 'kick-settings';

/** Top-level workspaces shown in the main navigation bar. */
type DashboardWorkspace = 'kick' | 'twitch' | 'badges' | 'settings';

function workspaceOf(tab: DashboardTabId): DashboardWorkspace {
  if (tab === 'twitch') return 'twitch';
  if (tab === 'badges') return 'badges';
  if (tab === 'settings') return 'settings';
  return 'kick';
}

export interface DashboardAppProps {
  initialSnapshot?: DesktopStateSnapshot;
  initialTab?: DashboardTabId;
  nowMsOverride?: number;
}

const TABS: Array<{ id: DashboardTabId; label: string }> = [
  { id: 'watch', label: 'Watch' },
  { id: 'overview', label: 'Overview' },
  { id: 'drops', label: 'Drops' },
  { id: 'twitch', label: 'Twitch' },
  { id: 'rewards', label: 'Rewards' },
  { id: 'collectibles', label: 'Collectibles' },
  { id: 'channels', label: 'Channels' },
  { id: 'settings', label: 'Settings' },
  { id: 'badges', label: 'Badge Radar' },
];

/** Subfolders of the Kick workspace (rendered in the green `.kd-folder-bar`). */
const KICK_TABS: Array<{ id: DashboardTabId; label: string; shortcut: string | null }> = [
  { id: 'watch', label: 'Watch', shortcut: 'Alt+1' },
  { id: 'overview', label: 'Overview', shortcut: 'Alt+2' },
  { id: 'drops', label: 'Drops', shortcut: 'Alt+3' },
  { id: 'rewards', label: 'Rewards', shortcut: 'Alt+5' },
  { id: 'collectibles', label: 'Collectibles', shortcut: 'Alt+6' },
  { id: 'channels', label: 'Channels', shortcut: 'Alt+7' },
  { id: 'auto-chat', label: 'Auto-Chat', shortcut: null },
  { id: 'kick-settings', label: 'Kick Settings', shortcut: null },
];

function resolveInitialTab(initialTab?: DashboardTabId): DashboardTabId {
  if (initialTab) return initialTab;
  if (typeof window !== 'undefined') {
    const hash = window.location.hash.replace(/^#/, '').toLowerCase();
    if (
      hash === 'watch' ||
      hash === 'overview' ||
      hash === 'drops' ||
      hash === 'twitch' ||
      hash === 'rewards' ||
      hash === 'collectibles' ||
      hash === 'channels' ||
      hash === 'auto-chat' ||
      hash === 'settings' ||
      hash === 'badges' ||
      hash === 'kick-settings'
    ) {
      return hash;
    }
  }
  return 'watch';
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
  const [twitchSection, setTwitchSection] = useState<TwitchSection>('overview');
  // Remember the last Kick subfolder so the Kick workspace tab reopens where you left off.
  const lastKickTabRef = useRef<DashboardTabId>(
    workspaceOf(resolveInitialTab(initialTab)) === 'kick' ? resolveInitialTab(initialTab) : 'overview',
  );
  const [nowMs, setNowMs] = useState<number>(() => nowMsOverride ?? Date.now());
  const [headerError, setHeaderError] = useState<string | null>(null);
  const [busyWorkerControl, setBusyWorkerControl] = useState<boolean>(false);
  const menuRef = useRef<HTMLDetailsElement | null>(null);
  const [paletteOpen, setPaletteOpen] = useState<boolean>(false);
  const [showSignInSetup, setShowSignInSetup] = useState<boolean>(false);
  const searchNonceRef = useRef(0);
  const [channelsSearchPreset, setChannelsSearchPreset] = useState<{
    query: string;
    platform?: 'kick' | 'twitch';
    nonce: number;
  } | null>(null);
  const [badgesSearchPreset, setBadgesSearchPreset] = useState<{
    query: string;
    nonce: number;
  } | null>(null);
  const [collectiblesSearchPreset, setCollectiblesSearchPreset] = useState<{
    query: string;
    includeDrops?: boolean;
    nonce: number;
  } | null>(null);
  const [settingsSectionPreset, setSettingsSectionPreset] = useState<{
    section: SettingsSectionFilter;
    nonce: number;
  } | null>(null);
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
      if (event.altKey && !event.ctrlKey && !event.metaKey && /^[1-8]$/.test(event.key)) {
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
    if (workspaceOf(tab) === 'kick') lastKickTabRef.current = tab;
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

  const openTwitchSection = (section: TwitchSection): void => {
    setTwitchSection(section);
    handleSelectTab('twitch');
  };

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
  const accounts = snapshot.accounts ?? [];
  const activeAccountId = snapshot.accountId ?? desktopConfig.activeKickAccountId;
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
  const twitchActiveCampaigns = (status.twitch?.dropsCampaigns ?? appState.twitch?.dropsCampaigns ?? []).filter(
    (c) => c.status === 'active',
  ).length;
  const freeBadgeCount = (status.badgeRadar?.badges ?? []).filter(
    (b) => b.isActive && b.costKind === 'free',
  ).length;
  const workspace = workspaceOf(activeTab);

  const closeMenu = (): void => {
    if (menuRef.current) {
      menuRef.current.open = false;
    }
  };

  const keeperEnabled = appState.keeperConfig.enabled;
  const twitchEnabled = Boolean(appState.twitch?.config.enabled);
  const liveEnabled = keeperEnabled || twitchEnabled;
  const autoDropsEnabled = appState.keeperConfig.autoDropsEnabled;

  const jumpToChannelsSearch = (query: string, platform: 'kick' | 'twitch', runKickLookup = false): void => {
    const clean = query.trim();
    searchNonceRef.current += 1;
    setChannelsSearchPreset({ query: clean, platform, nonce: searchNonceRef.current });
    handleSelectTab('channels');
    if (runKickLookup && platform === 'kick' && clean) {
      const slug = clean
        .toLowerCase()
        .replace(/^https?:\/\/(www\.)?kick\.com\//, '')
        .replace(/^@/, '')
        .split(/[/?#]/)[0]
        ?.trim();
      if (slug && /^[a-z0-9_-]+$/.test(slug)) {
        void runHeaderAction({ type: 'LOOKUP_KICK_CHANNEL', slug });
      }
    }
  };

  const jumpToBadgesSearch = (query: string): void => {
    searchNonceRef.current += 1;
    setBadgesSearchPreset({ query: query.trim(), nonce: searchNonceRef.current });
    handleSelectTab('badges');
  };

  const jumpToCollectiblesSearch = (query: string, includeDrops = false): void => {
    searchNonceRef.current += 1;
    setCollectiblesSearchPreset({ query: query.trim(), includeDrops, nonce: searchNonceRef.current });
    handleSelectTab('collectibles');
  };

  const jumpToSettingsSection = (section: SettingsSectionFilter): void => {
    searchNonceRef.current += 1;
    setSettingsSectionPreset({ section, nonce: searchNonceRef.current });
    handleSelectTab('settings');
  };

  const tabKeywords = (id: DashboardTabId): string => {
    switch (id) {
      case 'watch':
        return 'tab open page watch player stream live low latency video chat';
      case 'overview':
        return 'tab open page home xp eta level streak progress';
      case 'drops':
        return 'tab open page kick drops campaigns progress claim';
      case 'twitch':
        return 'tab open page twitch drops channel points 160p eco mute mature adult';
      case 'rewards':
        return 'tab open page daily case 3h watch cases unpacks history';
      case 'collectibles':
        return 'tab open page emotes badges library unlocked missing gallery';
      case 'channels':
        return 'tab open page streamer priority lookup search category backup';
      case 'settings':
        return 'tab open page config preferences discord token updates sign in cookie export import';
      case 'badges':
        return 'tab open page badge radar streamdatabase badgebase free paid alerts';
      case 'auto-chat':
        return 'tab open page auto chat messages send schedule spam copy badge event';
      case 'kick-settings':
        return 'tab open page kick settings login cookie auto-claim cutoff streak reset discord backup export';
    }
  };

  const twitchCfg = appState.twitch?.config;
  const paletteCommands: PaletteCommand[] = [
    ...TABS.map((tab, idx) => ({
      id: `nav-${tab.id}`,
      label: `Go to ${tab.label}`,
      group: 'Navigate',
      hint: `Alt+${idx + 1}`,
      keywords: tabKeywords(tab.id),
      run: () => handleSelectTab(tab.id),
    })),
    {
      id: 'nav-auto-chat',
      label: 'Go to Auto-Chat',
      group: 'Navigate',
      keywords: tabKeywords('auto-chat'),
      run: () => handleSelectTab('auto-chat'),
    },
    {
      id: 'nav-kick-settings',
      label: 'Go to Kick Settings',
      group: 'Navigate',
      keywords: tabKeywords('kick-settings'),
      run: () => handleSelectTab('kick-settings'),
    },
    ...TWITCH_SECTIONS.filter((s) => s.id !== 'overview').map((s) => ({
      id: `nav-twitch-${s.id}`,
      label: s.id === 'settings' ? 'Go to Twitch Settings' : `Go to Twitch ${s.label}`,
      group: 'Navigate',
      keywords: `twitch ${s.label.toLowerCase()} folder`,
      searchOnly: true,
      run: () => openTwitchSection(s.id),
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
      keywords: 'keeper worker play pause kick stream start stop',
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
      keywords: 'preview stream kick window',
      disabled: busyWorkerControl,
      run: () => void runHeaderAction({ type: 'TOGGLE_KICK_WINDOW' }),
    },
    {
      id: 'twitch-player-toggle',
      label: twitchEnabled ? 'Stop Twitch Player' : 'Start Twitch Player',
      group: 'Twitch',
      keywords: 'twitch player worker play pause start stop',
      disabled: busyWorkerControl,
      run: () =>
        void runHeaderAction(
          { type: twitchEnabled ? 'TWITCH_STOP' : 'TWITCH_START' },
          twitchEnabled ? 'Twitch player stopped' : 'Twitch player started',
        ),
    },
    {
      id: 'twitch-window',
      label: status.twitch?.isWindowVisible ? 'Hide Twitch Window' : 'Show Twitch Window',
      group: 'Twitch',
      keywords: 'preview stream twitch window login mature',
      disabled: busyWorkerControl,
      run: () => void runHeaderAction({ type: 'TWITCH_TOGGLE_WINDOW' }),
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
      id: 'twitch-eco-toggle',
      label: twitchCfg?.ecoMode160p ? 'Disable Twitch 160p Eco Mode' : 'Enable Twitch 160p Eco Mode',
      group: 'Twitch',
      keywords: 'twitch 160p quality eco low bandwidth cpu',
      searchOnly: true,
      disabled: busyWorkerControl,
      run: () =>
        void runHeaderAction(
          { type: 'TWITCH_UPDATE_CONFIG', patch: { ecoMode160p: !twitchCfg?.ecoMode160p } },
          twitchCfg?.ecoMode160p ? 'Twitch 160p Eco Mode off' : 'Twitch 160p Eco Mode on',
        ),
    },
    {
      id: 'twitch-points-toggle',
      label: twitchCfg?.autoClaimChannelPointsEnabled
        ? 'Disable Twitch Auto-Claim Channel Points'
        : 'Enable Twitch Auto-Claim Channel Points',
      group: 'Twitch',
      keywords: 'twitch channel points chest bonus claim',
      searchOnly: true,
      disabled: busyWorkerControl,
      run: () =>
        void runHeaderAction(
          {
            type: 'TWITCH_UPDATE_CONFIG',
            patch: { autoClaimChannelPointsEnabled: !twitchCfg?.autoClaimChannelPointsEnabled },
          },
          twitchCfg?.autoClaimChannelPointsEnabled
            ? 'Twitch Channel Points auto-claim off'
            : 'Twitch Channel Points auto-claim on',
        ),
    },
    {
      id: 'auto-drops',
      label: autoDropsEnabled ? 'Disable Autonomous Drop Farming' : 'Enable Autonomous Drop Farming',
      group: 'Drops',
      keywords: 'auto drops farm kick',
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
      keywords: 'refresh campaigns kick',
      disabled: busyWorkerControl,
      run: () => void runHeaderAction({ type: 'SCAN_DROPS_NOW' }, 'Drops scan complete'),
    },
    {
      id: 'scan-badges',
      label: 'Scan Badge Radar Now',
      group: 'Badges',
      keywords: 'badge radar streamdatabase badgebase scan free paid',
      disabled: busyWorkerControl,
      run: () => void runHeaderAction({ type: 'SCAN_BADGE_RADAR' }, 'Badge Radar scan complete'),
    },
    {
      id: 'claim-ready',
      label: 'Claim Ready Rewards Now',
      group: 'Rewards',
      keywords: 'open cases claim drops daily watch case',
      disabled: busyWorkerControl,
      run: () => void runHeaderAction({ type: 'CLAIM_READY_NOW' }, 'Claim attempt finished'),
    },
    {
      id: 'download-collectibles',
      label: 'Download Collectibles Library',
      group: 'Collectibles',
      keywords: 'emotes badges artwork cache download library',
      searchOnly: true,
      disabled: busyWorkerControl,
      run: () =>
        void runHeaderAction(
          { type: 'DOWNLOAD_COLLECTIBLES_LIBRARY' },
          'Collectibles library updated',
        ),
    },
    {
      id: 'sync-account',
      label: 'Sync Account & Inventory',
      group: 'Account',
      keywords: 'refresh profile backtrack xp',
      disabled: busyWorkerControl,
      run: () => void runHeaderAction({ type: 'SYNC_ACCOUNT_NOW' }, 'Account & inventory synced'),
    },
    {
      id: 'settings-kick',
      label: 'Settings: Kick Settings',
      group: 'Settings',
      keywords: 'kick login cookie streak reset notifications discord',
      searchOnly: true,
      run: () => handleSelectTab('kick-settings'),
    },
    {
      id: 'settings-twitch',
      label: 'Settings: Twitch Settings',
      group: 'Settings',
      keywords: 'twitch login auth-token cookie eco 160p mute',
      searchOnly: true,
      run: () => openTwitchSection('settings'),
    },
    {
      id: 'settings-app',
      label: 'Settings: App & Updates',
      group: 'Settings',
      keywords: 'update version release github token backup import export',
      searchOnly: true,
      run: () => jumpToSettingsSection('app'),
    },
    {
      id: 'idle-auto-start',
      label: desktopConfig.autoStartOnIdleEnabled
        ? `Disable PC Idle Auto-Start (${desktopConfig.autoStartOnIdleMinutes}m)`
        : `Enable PC Idle Auto-Start (${desktopConfig.autoStartOnIdleMinutes}m)`,
      group: 'Worker',
      keywords: 'idle afk 30 min background auto start forgot',
      searchOnly: true,
      disabled: busyWorkerControl,
      run: () =>
        void runHeaderAction(
          {
            type: 'UPDATE_DESKTOP_CONFIG',
            patch: { autoStartOnIdleEnabled: !desktopConfig.autoStartOnIdleEnabled },
          },
          desktopConfig.autoStartOnIdleEnabled
            ? 'PC idle auto-start off'
            : `PC idle auto-start on (${desktopConfig.autoStartOnIdleMinutes}m)`,
        ),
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
    // Dynamic searchable entries (shown only when typing in Ctrl+K)
    ...appState.keeperConfig.priorityChannels.map((slug) => ({
      id: `kick-ch-${slug}`,
      label: `Kick Channel: #${slug}`,
      group: 'Channels',
      hint: 'Kick',
      keywords: `streamer channel kick priority lookup ${slug}`,
      searchOnly: true,
      run: () => jumpToChannelsSearch(slug, 'kick', true),
    })),
    ...(appState.twitch?.config.priorityChannels ?? []).map((slug) => ({
      id: `twitch-ch-${slug}`,
      label: `Twitch Channel: #${slug}`,
      group: 'Channels',
      hint: 'Twitch',
      keywords: `streamer channel twitch priority ${slug}`,
      searchOnly: true,
      run: () => jumpToChannelsSearch(slug, 'twitch'),
    })),
    ...(status.dropsCampaigns ?? []).map((c) => ({
      id: `kick-drop-${c.id}`,
      label: `Kick Drop: ${c.name}`,
      group: 'Drops',
      hint: c.categoryName,
      keywords: `kick drop campaign ${c.categoryName} ${c.eligibleChannelSlugs.join(' ')}`,
      searchOnly: true,
      run: () => handleSelectTab('drops'),
    })),
    ...(status.twitch?.dropsCampaigns ?? appState.twitch?.dropsCampaigns ?? []).map((c) => ({
      id: `twitch-drop-${c.id}`,
      label: `Twitch Drop: ${c.name}`,
      group: 'Twitch',
      hint: c.categoryName,
      keywords: `twitch drop campaign ${c.categoryName} ${c.eligibleChannelSlugs.join(' ')}`,
      searchOnly: true,
      run: () => openTwitchSection('drops'),
    })),
    ...(status.badgeRadar?.badges ?? []).map((b) => ({
      id: `badge-${b.id}`,
      label: `Badge: ${b.title}`,
      group: 'Badge Radar',
      hint: b.costKind.toUpperCase(),
      keywords: `badge ${b.platform} ${b.costKind} ${b.howToGet} ${b.sources.join(' ')}`,
      searchOnly: true,
      run: () => jumpToBadgesSearch(b.title),
    })),
    ...(appState.collectiblesCatalog ?? []).map((item) => ({
      id: `collectible-${item.id}`,
      label: `${item.itemCategory === 'badge' ? 'Badge' : 'Emote'}: ${item.name}`,
      group: 'Collectibles',
      hint: item.unlocked ? 'Unlocked' : 'Missing',
      keywords: `collectible ${item.rarity} ${item.itemCategory} ${item.unlocked ? 'unlocked' : 'missing'} ${item.sourceLabel ?? ''}`,
      searchOnly: true,
      run: () => jumpToCollectiblesSearch(item.name, true),
    })),
  ];

  const buildFallbackCommands = (rawQuery: string): PaletteCommand[] => {
    const q = rawQuery.trim();
    if (!q) return [];
    return [
      {
        id: 'fallback-kick-lookup',
        label: `Look up "${q}" on Kick`,
        group: 'Search Instead',
        hint: 'Channels',
        run: () => jumpToChannelsSearch(q, 'kick', true),
      },
      {
        id: 'fallback-twitch-search',
        label: `Search "${q}" on Twitch`,
        group: 'Search Instead',
        hint: 'Channels',
        run: () => jumpToChannelsSearch(q, 'twitch'),
      },
      {
        id: 'fallback-collectibles',
        label: `Search "${q}" in Collectibles (Emotes & Badges)`,
        group: 'Search Instead',
        hint: 'Collectibles',
        run: () => jumpToCollectiblesSearch(q, true),
      },
      {
        id: 'fallback-badges',
        label: `Search "${q}" in Badge Radar`,
        group: 'Search Instead',
        hint: 'Badge Radar',
        run: () => jumpToBadgesSearch(q),
      },
      {
        id: 'fallback-settings',
        label: 'Browse All Settings',
        group: 'Search Instead',
        hint: 'Settings',
        run: () => jumpToSettingsSection('all'),
      },
    ];
  };

  return (
    <div className="kd-shell" style={{ background: KICK_THEME.bg, color: KICK_THEME.colors.text }}>
      <header
        className="kd-card kd-header"
        style={{ background: KICK_THEME.card, borderColor: KICK_THEME.border }}
      >
        <div className="kd-topbar">
          <div className="kd-brand">
            <span
              className={
                appState.keeperRuntime.playbackState === 'playing' && appState.keeperConfig.enabled
                  ? 'kd-live-dot kd-brand-dot'
                  : 'kd-live-dot kd-live-dot-idle kd-brand-dot'
              }
              title={statusPill.label}
              style={{ background: KICK_THEME.accent }}
            />
            <div className="kd-brand-text">
              <div className="kd-brand-title">
                <h1>Kick Tracker</h1>
                <div className="kd-header-pills">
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
                        className="kd-badge kd-mono kd-pill-live"
                        style={{ cursor: 'pointer' }}
                        title="Open Kick Drops"
                        onClick={() => handleSelectTab('drops')}
                      >
                        {label}
                      </button>
                    );
                  })()}
                </div>
              </div>
              <div className="kd-muted kd-mono kd-brand-sub">
                {appState.profileProgress?.username || 'Profile not synced'} • {metrics.levelSummaryText}
              </div>
              <AccountSwitcher
                accounts={accounts}
                activeAccountId={activeAccountId}
                onSwitch={(accountId) => {
                  void dispatch({ type: 'SET_ACTIVE_KICK_ACCOUNT', accountId });
                }}
                onEnable={(accountId) => {
                  void dispatch({
                    type: 'SET_KICK_ACCOUNT_ENABLED',
                    accountId,
                    enabled: true,
                  }).then((res) => {
                    if (res.ok) {
                      pushToast(
                        'success',
                        'Second account added. Sign in to it from Kick Settings.',
                      );
                      void dispatch({ type: 'SET_ACTIVE_KICK_ACCOUNT', accountId });
                    }
                  });
                }}
                onRename={(accountId: KickAccountId, label: string) => {
                  void dispatch({ type: 'RENAME_KICK_ACCOUNT', accountId, label });
                }}
              />
            </div>
          </div>

          <div className="kd-topbar-actions">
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
                  <span
                    className="kd-badge kd-mono"
                    title="Auto-start background farming after PC inactivity"
                  >
                    Idle Auto-Start:{' '}
                    {desktopConfig.autoStartOnIdleEnabled
                      ? `${desktopConfig.autoStartOnIdleMinutes}m`
                      : 'OFF'}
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

        <nav className="kd-nav" aria-label="Workspaces">
          <div className="kd-tabs" role="tablist" aria-label="Workspaces">
            <button
              type="button"
              role="tab"
              aria-selected={workspace === 'kick'}
              className={workspace === 'kick' ? 'kd-tab kd-tab-active' : 'kd-tab'}
              title="Kick (Alt+1)"
              onClick={() => {
                if (workspace !== 'kick') handleSelectTab(lastKickTabRef.current);
              }}
            >
              Kick
              {dropsBadgeCount > 0 && <span className="kd-tab-count">{dropsBadgeCount}</span>}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={workspace === 'twitch'}
              className={workspace === 'twitch' ? 'kd-tab kd-tab-twitch kd-tab-active' : 'kd-tab kd-tab-twitch'}
              title="Twitch (Alt+3)"
              onClick={() => handleSelectTab('twitch')}
            >
              Twitch
              {twitchActiveCampaigns > 0 && <span className="kd-tab-count">{twitchActiveCampaigns}</span>}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={workspace === 'badges'}
              className={workspace === 'badges' ? 'kd-tab kd-tab-active' : 'kd-tab'}
              title="Badge Radar (Alt+8)"
              onClick={() => handleSelectTab('badges')}
            >
              Badge Radar
              {freeBadgeCount > 0 && <span className="kd-tab-count">{freeBadgeCount}</span>}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={workspace === 'settings'}
              className={workspace === 'settings' ? 'kd-tab kd-tab-active' : 'kd-tab'}
              title="Settings (Alt+7)"
              onClick={() => handleSelectTab('settings')}
            >
              Settings
            </button>
          </div>

          {workspace === 'kick' && (
            <div className="kd-folder-bar" role="tablist" aria-label="Kick folders">
              {KICK_TABS.map((tab) => {
                const active = activeTab === tab.id;
                const label =
                  tab.id === 'drops' && dropsBadgeCount > 0
                    ? `${tab.label} (${dropsBadgeCount})`
                    : tab.id === 'auto-chat' && appState.autoChat?.config.enabled
                      ? `${tab.label} · ON`
                      : tab.label;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    className={[
                      'kd-folder-tab',
                      active ? 'is-active' : '',
                      tab.id === 'kick-settings' ? 'kd-folder-tab-settings' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    title={tab.shortcut ? `${tab.label} (${tab.shortcut})` : tab.label}
                    onClick={() => handleSelectTab(tab.id)}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          )}

          {workspace === 'twitch' && (
            <div className="kd-folder-bar kd-folder-bar-twitch" role="tablist" aria-label="Twitch folders">
              {TWITCH_SECTIONS.map((section) => {
                const active = twitchSection === section.id;
                return (
                  <button
                    key={section.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    className={[
                      'kd-folder-tab',
                      active ? 'is-active' : '',
                      section.id === 'settings' ? 'kd-folder-tab-settings' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    title={`Twitch ${section.label === 'Twitch Settings' ? 'Settings' : section.label}`}
                    onClick={() => openTwitchSection(section.id)}
                  >
                    {section.label}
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
                        ...(namedTarget(status.browserAuth?.launchedVia)
                          ? { browser: status.browserAuth?.launchedVia }
                          : {}),
                      })
                    }
                  >
                    {status.browserAuth.phase === 'waiting'
                      ? `Open ${signInBrowserButtonLabel(status.browserAuth)} Again`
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
                    onCopy={(what, browser) =>
                      dispatch({ type: 'COPY_SIGN_IN_HELP', what, ...(browser ? { browser } : {}) })
                    }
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
                    <div className="kd-signin-alt">
                      <span className="kd-muted">Another account, in another browser?</span>
                      {otherSignInBrowsers(status.browserAuth?.browser).map((target) => (
                        <button
                          key={target}
                          type="button"
                          className="kd-btn kd-btn-sm"
                          disabled={busyWorkerControl}
                          title={`For a Kick account that is signed in to ${NAMED_BROWSER_NAMES[target]} instead`}
                          onClick={() =>
                            void runHeaderAction({ type: 'START_BROWSER_LOGIN', browser: target })
                          }
                        >
                          {`Use ${NAMED_BROWSER_SHORT_NAMES[target]}`}
                        </button>
                      ))}
                    </div>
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
                    onCopy={(what, browser) =>
                      dispatch({ type: 'COPY_SIGN_IN_HELP', what, ...(browser ? { browser } : {}) })
                    }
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

      <main key={activeTab === 'twitch' ? `twitch-${twitchSection}` : activeTab} className="kd-tab-panel">
        {activeTab === 'watch' && (
          <WatchTab
            snapshot={snapshot}
            busy={busyWorkerControl}
            onWatch={(slug) => dispatch({ type: 'WATCH_CHANNEL', slug })}
            onRefresh={() => dispatch({ type: 'WATCH_REFRESH' })}
            onSendChat={(channelSlug, text) =>
              dispatch({ type: 'AUTO_CHAT_REPLY', channelSlug, text })
            }
            onPollChat={() => dispatch({ type: 'WATCH_CHAT_REFRESH' })}
          />
        )}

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
            onOpenTwitchSection={openTwitchSection}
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
            section={twitchSection}
            onNavigateSection={openTwitchSection}
            onOpenLiveFocus={() => setFocusViewOpen(true)}
          />
        )}

        {activeTab === 'badges' && (
          <BadgeRadarTab
            badgeRadar={status.badgeRadar}
            streamAlly={status.streamAlly}
            streamAllyEnabled={desktopConfig.streamAllyBadgesEnabled}
            hasDiscordConfigured={Boolean(desktopConfig.discordBotToken && desktopConfig.discordChannelId)}
            externalSearch={badgesSearchPreset}
            onDispatch={dispatch}
            onOpenSettings={() => handleSelectTab('kick-settings')}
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
            externalSearch={collectiblesSearchPreset}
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
            externalSearch={channelsSearchPreset}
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

        {activeTab === 'auto-chat' && (
          <AutoChatTab
            autoChat={appState.autoChat}
            status={status.autoChatStatus}
            nowMs={nowMs}
            phoneLink={desktopConfig.phoneLink}
            phoneStatus={status.phoneLink}
            onDispatch={dispatch}
          />
        )}

        {(activeTab === 'settings' || activeTab === 'kick-settings') && (
          <SettingsTab
            state={appState}
            desktopConfig={desktopConfig}
            status={status}
            {...(activeTab === 'kick-settings'
              ? { forcedSection: 'kick' as const }
              : { initialSection: 'app' as const, externalSection: settingsSectionPreset })}
            onDispatch={dispatch}
            onOpenInAppLogin={() => dispatch({ type: 'OPEN_IN_APP_LOGIN' })}
            onStartBrowserLogin={(browser) =>
              dispatch({ type: 'START_BROWSER_LOGIN', ...(browser ? { browser } : {}) })
            }
            onCopySignInHelp={(what, browser) =>
              dispatch({ type: 'COPY_SIGN_IN_HELP', what, ...(browser ? { browser } : {}) })
            }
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
        fallbackCommands={buildFallbackCommands}
        onClose={() => setPaletteOpen(false)}
      />
      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
