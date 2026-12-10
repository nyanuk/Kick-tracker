import { useEffect, useState } from 'react';
import type {
  AppState,
  ChannelLiveInfo,
  KeeperConfig,
  RewardUnpackRecord,
  UiPrefs,
} from '@kick-tracker/core';
import type { ExtensionRuntimeMessage } from '../shared/messages.js';
import { KICK_THEME } from '../shared/theme.js';
import {
  deriveTrackerMetrics,
  extractRuntimeError,
  loadInitialTrackerState,
  sendRuntimeRequest,
  submitManualReward,
  subscribeTrackerStorage,
  type KeeperBadgeTone,
  type SubmitManualRewardInput,
  type SubmitManualRewardResult,
} from '../shared/trackerView.js';
import { ChannelsTab } from './tabs/ChannelsTab.js';
import { OverviewTab } from './tabs/OverviewTab.js';
import { removeRewardById, RewardsTab, saveRewardEdit } from './tabs/RewardsTab.js';
import { importJsonBackup, SettingsTab } from './tabs/SettingsTab.js';

export type DashboardTabId = 'overview' | 'rewards' | 'channels' | 'settings';

export interface DashboardAppProps {
  initialState?: AppState;
  initialLiveChannels?: Record<string, ChannelLiveInfo>;
  initialTab?: DashboardTabId;
  nowMsOverride?: number;
}

const TABS: Array<{ id: DashboardTabId; label: string }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'rewards', label: 'Rewards' },
  { id: 'channels', label: 'Channels' },
  { id: 'settings', label: 'Settings' },
];

function resolveInitialTab(initialTab?: DashboardTabId): DashboardTabId {
  if (initialTab) return initialTab;
  if (typeof window !== 'undefined') {
    const hash = window.location.hash.replace(/^#/, '').toLowerCase();
    if (hash === 'overview' || hash === 'rewards' || hash === 'channels' || hash === 'settings') {
      return hash;
    }
  }
  return 'overview';
}

function getKeeperToneStyle(tone: KeeperBadgeTone): {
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
        background: KICK_THEME.card,
      };
  }
}

export function DashboardApp({
  initialState,
  initialLiveChannels,
  initialTab,
  nowMsOverride,
}: DashboardAppProps) {
  const [appState, setAppState] = useState<AppState | null>(initialState ?? null);
  const [liveChannels, setLiveChannels] = useState<Record<string, ChannelLiveInfo>>(
    initialLiveChannels ?? {},
  );
  const [activeTab, setActiveTab] = useState<DashboardTabId>(() => resolveInitialTab(initialTab));
  const [nowMs, setNowMs] = useState<number>(() => nowMsOverride ?? Date.now());
  const [headerError, setHeaderError] = useState<string | null>(null);
  const [busyKeeper, setBusyKeeper] = useState<boolean>(false);

  useEffect(() => {
    if (initialState !== undefined) {
      setAppState(initialState);
      return;
    }

    let mounted = true;
    void loadInitialTrackerState().then(({ state, liveChannels: live }) => {
      if (!mounted) return;
      setAppState(state);
      setLiveChannels(live);
    });

    const unsubscribe = subscribeTrackerStorage((nextState) => {
      if (!mounted) return;
      setAppState(nextState);
    });

    return () => {
      mounted = false;
      unsubscribe();
    };
  }, [initialState]);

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
        // Ignore history restrictions.
      }
    }
  };

  if (!appState) {
    return (
      <div className="kd-shell" style={{ background: KICK_THEME.bg }}>
        <div
          className="kd-card kd-muted"
          style={{ background: KICK_THEME.card, borderColor: KICK_THEME.border }}
        >
          Loading Kick Tracker Dashboard...
        </div>
      </div>
    );
  }

  const effectiveNowMs = nowMsOverride ?? nowMs;
  const metrics = deriveTrackerMetrics(appState, effectiveNowMs);
  const badgeStyle = getKeeperToneStyle(metrics.keeperBadge.tone);

  const sendMutation = async (
    message: ExtensionRuntimeMessage,
    fallbackError: string,
  ): Promise<SubmitManualRewardResult> => {
    const res = await sendRuntimeRequest(message);
    if (!res || !res.ok) {
      return { ok: false, error: extractRuntimeError(res, fallbackError) };
    }
    if (res.state) {
      setAppState(res.state);
    }
    if (res.liveChannels) {
      setLiveChannels((prev) => ({ ...prev, ...res.liveChannels }));
    }
    return { ok: true, state: res.state };
  };

  const handleToggleKeeper = async (): Promise<void> => {
    if (busyKeeper) return;
    setBusyKeeper(true);
    setHeaderError(null);
    try {
      const type = appState.keeperConfig.enabled ? 'KEEPER_STOP' : 'KEEPER_START';
      const res = await sendMutation({ type }, 'Failed to toggle Keeper.');
      if (!res.ok) {
        setHeaderError(res.error);
      }
    } finally {
      setBusyKeeper(false);
    }
  };

  const handleUpdateUiPrefs = async (patch: Partial<UiPrefs>): Promise<SubmitManualRewardResult> => {
    const prev = appState;
    setAppState((cur) =>
      cur
        ? {
            ...cur,
            uiPrefs: {
              ...cur.uiPrefs,
              ...patch,
              hudPosition: patch.hudPosition
                ? { ...cur.uiPrefs.hudPosition, ...patch.hudPosition }
                : cur.uiPrefs.hudPosition,
              notifications: patch.notifications
                ? { ...cur.uiPrefs.notifications, ...patch.notifications }
                : cur.uiPrefs.notifications,
            },
          }
        : cur,
    );
    const res = await sendMutation(
      { type: 'UPDATE_UI_PREFS', patch },
      'Failed to update UI preferences.',
    );
    if (!res.ok) {
      setAppState(prev);
    }
    return res;
  };

  const handleUpdateStreakResetHour = async (
    resetHourLocal: number,
  ): Promise<SubmitManualRewardResult> => {
    const prev = appState;
    setAppState((cur) =>
      cur
        ? {
            ...cur,
            streakState: { ...cur.streakState, resetHourLocal },
          }
        : cur,
    );
    const res = await sendMutation(
      { type: 'UPDATE_STREAK_PREFS', resetHourLocal },
      'Failed to update reset hour.',
    );
    if (!res.ok) {
      setAppState(prev);
    }
    return res;
  };

  const handleUpdateKeeperConfig = async (
    patch: Partial<KeeperConfig>,
  ): Promise<SubmitManualRewardResult> => {
    const prev = appState;
    setAppState((cur) =>
      cur
        ? {
            ...cur,
            keeperConfig: { ...cur.keeperConfig, ...patch },
          }
        : cur,
    );
    const res = await sendMutation(
      { type: 'KEEPER_UPDATE_CONFIG', patch },
      'Failed to update Keeper configuration.',
    );
    if (!res.ok) {
      setAppState(prev);
    }
    return res;
  };

  const handleLogReward = async (
    input: SubmitManualRewardInput,
  ): Promise<SubmitManualRewardResult> => {
    const res = await submitManualReward(input);
    if (res.ok && res.state) {
      setAppState(res.state);
    }
    return res;
  };

  const handleUpdateReward = async (
    id: string,
    patch: Partial<RewardUnpackRecord>,
  ): Promise<SubmitManualRewardResult> => {
    const res = await saveRewardEdit(id, patch);
    if (res.ok && res.state) {
      setAppState(res.state);
    }
    return res;
  };

  const handleDeleteReward = async (id: string): Promise<SubmitManualRewardResult> => {
    const res = await removeRewardById(id);
    if (res.ok && res.state) {
      setAppState(res.state);
    }
    return res;
  };

  const handleImportState = async (
    rawJson: string,
    mode: 'replace' | 'merge',
  ): Promise<SubmitManualRewardResult> => {
    const res = await importJsonBackup(rawJson, mode);
    if (res.ok && res.state) {
      setAppState(res.state);
    }
    return res;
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
            <span className="kd-badge kd-mono" style={badgeStyle}>
              {metrics.keeperBadge.label}
              {appState.keeperRuntime.activeChannelSlug
                ? ` • #${appState.keeperRuntime.activeChannelSlug}`
                : ''}
            </span>
            <button
              type="button"
              className={
                appState.keeperConfig.enabled ? 'kd-btn kd-btn-danger' : 'kd-btn kd-btn-primary'
              }
              disabled={busyKeeper}
              onClick={() => void handleToggleKeeper()}
            >
              {appState.keeperConfig.enabled ? 'Stop Keeper' : 'Start Keeper'}
            </button>
          </div>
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

      {appState.keeperRuntime.playbackState === 'auth_blocked' && (
        <div className="kd-alert">
          <div className="kd-row" style={{ flexWrap: 'wrap', gap: '10px' }}>
            <div>
              <strong>Auth Blocked:</strong> Kick login or Cloudflare verification challenge detected
              on the Keeper tab. Reloads, channel switching, and auto-claim are halted until you
              complete verification manually in the Keeper tab or resume below.
            </div>
            <button
              type="button"
              className="kd-btn"
              disabled={busyKeeper}
              onClick={() =>
                void sendMutation(
                  { type: 'KEEPER_CLEAR_AUTH_BLOCKED' },
                  'Failed to clear auth block.',
                ).then((res) => {
                  if (!res.ok) setHeaderError(res.error);
                })
              }
            >
              Resume / Clear Auth Block
            </button>
          </div>
        </div>
      )}

      {headerError && <div className="kd-alert">{headerError}</div>}

      <main>
        {activeTab === 'overview' && (
          <OverviewTab
            state={appState}
            nowMs={effectiveNowMs}
            onUpdateUiPrefs={async (patch) => {
              const res = await handleUpdateUiPrefs(patch);
              setHeaderError(res.ok ? null : res.error);
            }}
          />
        )}

        {activeTab === 'rewards' && (
          <RewardsTab
            state={appState}
            onLogReward={handleLogReward}
            onUpdateReward={handleUpdateReward}
            onDeleteReward={handleDeleteReward}
          />
        )}

        {activeTab === 'channels' && (
          <ChannelsTab
            state={appState}
            liveChannels={liveChannels}
            onUpdateKeeperConfig={handleUpdateKeeperConfig}
          />
        )}

        {activeTab === 'settings' && (
          <SettingsTab
            state={appState}
            onUpdateUiPrefs={handleUpdateUiPrefs}
            onUpdateStreakResetHour={handleUpdateStreakResetHour}
            onUpdateKeeperConfig={handleUpdateKeeperConfig}
            onUpdateAutoChatConfig={(patch) =>
              sendMutation(
                { type: 'AUTO_CHAT_UPDATE_CONFIG', patch },
                'Failed to update Auto-Chat settings.',
              )
            }
            onClearAutoChatLog={() =>
              sendMutation({ type: 'AUTO_CHAT_CLEAR_LOG' }, 'Failed to clear the Auto-Chat list.')
            }
            onImportState={handleImportState}
          />
        )}
      </main>
    </div>
  );
}
