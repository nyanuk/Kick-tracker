import { useEffect, useState, type FormEvent } from 'react';
import {
  RARITY_META,
  RARITY_ORDER,
  type AppState,
  type CaseType,
  type ChannelLiveInfo,
  type ItemCategory,
  type KeeperConfig,
  type PlaybackState,
  type RarityTier,
} from '@kick-tracker/core';
import { KICK_THEME } from '../shared/theme.js';
import {
  deriveTrackerMetrics,
  formatClockTime,
  formatDurationHm,
  formatMsCountdown,
  loadInitialTrackerState,
  openExtensionDashboard,
  sendRuntimeRequest,
  subscribeTrackerStorage,
} from '../shared/trackerView.js';

export interface PopupAppProps {
  initialState?: AppState;
  initialLiveChannels?: Record<string, ChannelLiveInfo>;
  nowMsOverride?: number;
  initialLogModalOpen?: boolean;
}

const CASE_TYPE_OPTIONS: Array<{ value: CaseType; label: string; defaultName: string }> = [
  { value: 'daily', label: 'Daily Reward', defaultName: 'Daily Reward' },
  { value: 'watch_event', label: '3h Watch Case', defaultName: '3h Watch Case' },
  { value: 'other', label: 'Other', defaultName: 'Bonus Case' },
];

const ITEM_CATEGORY_OPTIONS: Array<{ value: ItemCategory; label: string }> = [
  { value: 'emote', label: 'Emote' },
  { value: 'badge', label: 'Badge' },
  { value: 'collectible', label: 'Collectible' },
  { value: 'prize', label: 'Prize' },
  { value: 'xp', label: 'XP' },
  { value: 'other', label: 'Other' },
];

function getPlaybackHealthColor(state: PlaybackState): string {
  switch (state) {
    case 'playing':
      return KICK_THEME.accent;
    case 'auth_blocked':
      return KICK_THEME.colors.danger;
    case 'stalled':
    case 'paused':
      return KICK_THEME.colors.warning;
    case 'offline':
    case 'idle':
    default:
      return KICK_THEME.mutedText;
  }
}

export interface SubmitManualRewardInput {
  caseType: CaseType;
  caseName: string;
  itemName: string;
  itemCategory: ItemCategory;
  rarity: RarityTier;
  isDuplicate: boolean;
  bonusWatchMinutes: string | number;
}

export type SubmitManualRewardResult =
  | { ok: true; state?: AppState }
  | { ok: false; error: string };

/**
 * Validate manual reward input and submit LOG_MANUAL_REWARD, preserving
 * user form inputs when the background request fails or returns ok:false.
 */
export async function submitManualReward(
  input: SubmitManualRewardInput,
  sendRequest: typeof sendRuntimeRequest = sendRuntimeRequest,
): Promise<SubmitManualRewardResult> {
  const trimmedItem = input.itemName.trim();
  if (!trimmedItem) {
    return { ok: false, error: 'Item name is required.' };
  }
  const parsedMinutes = Number(input.bonusWatchMinutes);
  const safeBonusMinutes =
    Number.isFinite(parsedMinutes) && parsedMinutes > 0 ? Math.round(parsedMinutes) : 0;

  const res = await sendRequest({
    type: 'LOG_MANUAL_REWARD',
    record: {
      openedAt: new Date().toISOString(),
      caseType: input.caseType,
      caseName: input.caseName.trim() || 'Reward Case',
      itemName: trimmedItem,
      itemCategory: input.itemCategory,
      rarity: input.rarity,
      isDuplicate: input.isDuplicate,
      bonusWatchMinutes: safeBonusMinutes,
    },
  });

  if (!res || !res.ok) {
    const errorMsg =
      res && 'error' in res && typeof res.error === 'string' && res.error.trim().length > 0
        ? res.error
        : 'Failed to save reward.';
    return { ok: false, error: errorMsg };
  }

  return { ok: true, state: res.state };
}

export function PopupApp({
  initialState,
  initialLiveChannels,
  nowMsOverride,
  initialLogModalOpen = false,
}: PopupAppProps) {
  const [appState, setAppState] = useState<AppState | null>(initialState ?? null);
  const [liveChannels, setLiveChannels] = useState<Record<string, ChannelLiveInfo>>(
    initialLiveChannels ?? {},
  );
  const [nowMs, setNowMs] = useState<number>(() => nowMsOverride ?? Date.now());
  const [priorityInput, setPriorityInput] = useState<string>(
    initialState?.keeperConfig.priorityChannels[0] ?? '',
  );
  const [prioritySavedMsg, setPrioritySavedMsg] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState(false);

  const [logModalOpen, setLogModalOpen] = useState(initialLogModalOpen);
  const [caseType, setCaseType] = useState<CaseType>('daily');
  const [caseName, setCaseName] = useState<string>('Daily Reward');
  const [itemName, setItemName] = useState<string>('');
  const [itemCategory, setItemCategory] = useState<ItemCategory>('emote');
  const [rarity, setRarity] = useState<RarityTier>('common');
  const [isDuplicate, setIsDuplicate] = useState<boolean>(false);
  const [bonusWatchMinutes, setBonusWatchMinutes] = useState<string>('0');
  const [logError, setLogError] = useState<string | null>(null);

  useEffect(() => {
    if (initialState !== undefined) {
      setAppState(initialState);
      setPriorityInput(initialState.keeperConfig.priorityChannels[0] ?? '');
      return;
    }

    let mounted = true;
    void loadInitialTrackerState().then(({ state, liveChannels: live }) => {
      if (!mounted) return;
      setAppState(state);
      setLiveChannels(live);
      setPriorityInput(state.keeperConfig.priorityChannels[0] ?? '');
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

  if (!appState) {
    return (
      <div className="kp-shell">
        <div className="kp-card kp-muted">Loading Kick Tracker...</div>
      </div>
    );
  }

  const effectiveNowMs = nowMsOverride ?? nowMs;
  const metrics = deriveTrackerMetrics(appState, effectiveNowMs);

  const ringRadius = 23;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const ringPercent = metrics.eta.percentComplete ?? 0;
  const ringDashOffset = ringCircumference * (1 - Math.min(100, Math.max(0, ringPercent)) / 100);

  const topPriority = appState.keeperConfig.priorityChannels[0] ?? null;
  const topPriorityLive = topPriority ? liveChannels[topPriority] : undefined;

  const updateKeeperConfig = async (patch: Partial<KeeperConfig>): Promise<void> => {
    setAppState((prev) =>
      prev
        ? {
            ...prev,
            keeperConfig: {
              ...prev.keeperConfig,
              ...patch,
            },
          }
        : prev,
    );
    const res = await sendRuntimeRequest({ type: 'KEEPER_UPDATE_CONFIG', patch });
    if (res?.ok && res.state) {
      setAppState(res.state);
    }
  };

  const handleToggleKeeper = async (): Promise<void> => {
    if (busyAction) return;
    setBusyAction(true);
    try {
      const type = appState.keeperConfig.enabled ? 'KEEPER_STOP' : 'KEEPER_START';
      const res = await sendRuntimeRequest({ type });
      if (res?.ok && res.state) {
        setAppState(res.state);
      }
    } finally {
      setBusyAction(false);
    }
  };

  const handleSavePriority = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    const cleaned = priorityInput.trim().toLowerCase().replace(/^@/, '');
    const rest = appState.keeperConfig.priorityChannels.slice(1).filter((s) => s !== cleaned);
    const nextPriorities = cleaned ? [cleaned, ...rest] : rest;
    await updateKeeperConfig({ priorityChannels: nextPriorities });
    setPriorityInput(cleaned);
    setPrioritySavedMsg('Saved');
    setTimeout(() => setPrioritySavedMsg(null), 1500);
  };

  const handleCaseTypeChange = (nextType: CaseType): void => {
    const prevDefault = CASE_TYPE_OPTIONS.find((opt) => opt.value === caseType)?.defaultName;
    const nextDefault =
      CASE_TYPE_OPTIONS.find((opt) => opt.value === nextType)?.defaultName ?? 'Reward';
    setCaseType(nextType);
    if (!caseName.trim() || caseName === prevDefault) {
      setCaseName(nextDefault);
    }
  };

  const handleSubmitReward = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    setBusyAction(true);
    setLogError(null);
    try {
      const result = await submitManualReward({
        caseType,
        caseName,
        itemName,
        itemCategory,
        rarity,
        isDuplicate,
        bonusWatchMinutes,
      });
      if (!result.ok) {
        setLogError(result.error);
        return;
      }
      if (result.state) {
        setAppState(result.state);
      }
      setItemName('');
      setIsDuplicate(false);
      setBonusWatchMinutes('0');
      setLogModalOpen(false);
    } finally {
      setBusyAction(false);
    }
  };

  const etaDurationLabel =
    metrics.eta.hoursRemaining !== null
      ? `${metrics.eta.isEstimate ? '~' : ''}${formatDurationHm(metrics.eta.hoursRemaining)}`
      : '--';
  const etaClockLabel = formatClockTime(metrics.eta.continuousCompletionIso);
  const playbackColor = getPlaybackHealthColor(appState.keeperRuntime.playbackState);

  return (
    <div className="kp-shell">
      <header className="kp-card kp-header">
        <div className="kp-ring-wrap" aria-label="Level progress">
          <svg width="56" height="56" viewBox="0 0 56 56">
            <circle
              cx="28"
              cy="28"
              r={ringRadius}
              fill="none"
              stroke={KICK_THEME.border}
              strokeWidth="5"
            />
            <circle
              cx="28"
              cy="28"
              r={ringRadius}
              fill="none"
              stroke={KICK_THEME.accent}
              strokeWidth="5"
              strokeLinecap="round"
              strokeDasharray={ringCircumference}
              strokeDashoffset={ringDashOffset}
              transform="rotate(-90 28 28)"
            />
          </svg>
          <span className="kp-ring-level kp-mono">
            {appState.profileProgress ? appState.profileProgress.level : '--'}
          </span>
        </div>

        <div className="kp-header-meta">
          <div className="kp-row">
            <strong className="kp-username">
              {appState.profileProgress?.username || 'Sync Kick profile'}
            </strong>
            <span className="kp-pill-tag kp-mono">
              {Math.round(metrics.calibration.effectiveXpPerHour)} XP/hr •{' '}
              {metrics.calibration.confidence}
            </span>
          </div>

          <div className="kp-mono kp-sub">
            {appState.profileProgress
              ? `${metrics.eta.percentComplete !== null ? `${Math.round(metrics.eta.percentComplete)}%` : '--%'} -> Lvl ${metrics.eta.targetLevel}`
              : 'Open kick.com to capture level'}
          </div>

          <div className="kp-mono kp-muted" style={{ fontSize: '11px' }}>
            {metrics.eta.hoursRemaining !== null
              ? `${etaDurationLabel} • ETA ${etaClockLabel}`
              : 'ETA unavailable'}
          </div>
        </div>
      </header>

      <section className="kp-card kp-section">
        <div className="kp-row">
          <span className="kp-mono" style={{ fontWeight: 700 }}>
            Streak x{appState.streakState.currentStreakDays}
            <span className="kp-muted" style={{ fontWeight: 400 }}>
              {' '}
              • {appState.streakState.freezeCount} freeze
              {appState.streakState.freezeCount === 1 ? '' : 's'}
            </span>
          </span>
          <span
            className="kp-mono"
            style={{
              fontSize: '11px',
              color: metrics.streak.streakWarningActive
                ? KICK_THEME.colors.warning
                : KICK_THEME.mutedText,
            }}
          >
            {metrics.streak.dailyClaimedInCurrentCycle ? 'Claimed • ' : ''}
            resets in {formatMsCountdown(metrics.streak.msUntilReset)}
          </span>
        </div>

        <div className="kp-row" style={{ marginTop: '4px' }}>
          <span className="kp-muted" style={{ fontSize: '11px' }}>
            {appState.streakState.watchCaseName || '3h Watch Case'}
          </span>
          <span className="kp-mono" style={{ fontSize: '11px', fontWeight: 600 }}>
            {metrics.caseProgressLabel}
          </span>
        </div>
        <div className="kp-bar-track">
          <div className="kp-bar-fill" style={{ width: `${metrics.casePercent}%` }} />
        </div>
      </section>

      <section className="kp-card kp-section">
        <div className="kp-row">
          <div>
            <div style={{ fontWeight: 700, fontSize: '12px' }}>Stream Keeper</div>
            <div className="kp-mono kp-muted" style={{ fontSize: '11px' }}>
              {appState.keeperRuntime.activeChannelSlug
                ? `#${appState.keeperRuntime.activeChannelSlug}`
                : 'No active channel'}{' '}
              •{' '}
              <span style={{ color: playbackColor, fontWeight: 700 }}>
                {appState.keeperRuntime.playbackState}
              </span>
            </div>
          </div>

          <button
            type="button"
            className={appState.keeperConfig.enabled ? 'kp-btn kp-btn-danger' : 'kp-btn kp-btn-primary'}
            disabled={busyAction}
            onClick={() => void handleToggleKeeper()}
          >
            {appState.keeperConfig.enabled ? 'Stop Keeper' : 'Start Keeper'}
          </button>
        </div>

        {appState.keeperRuntime.playbackState === 'auth_blocked' && (
          <div className="kp-alert">
            Auth or verification challenge detected. Complete it manually in the Keeper tab to
            resume.
          </div>
        )}

        <div className="kp-mode-group" role="group" aria-label="Keeper mode">
          <button
            type="button"
            className={
              appState.keeperConfig.mode === 'compact_window'
                ? 'kp-seg kp-seg-active'
                : 'kp-seg'
            }
            onClick={() => void updateKeeperConfig({ mode: 'compact_window' })}
          >
            Compact Window
          </button>
          <button
            type="button"
            className={
              appState.keeperConfig.mode === 'pinned_tab' ? 'kp-seg kp-seg-active' : 'kp-seg'
            }
            onClick={() => void updateKeeperConfig({ mode: 'pinned_tab' })}
          >
            Pinned Tab
          </button>
        </div>

        <form className="kp-priority-form" onSubmit={(e) => void handleSavePriority(e)}>
          <label className="kp-muted" htmlFor="kp-priority-input" style={{ fontSize: '11px' }}>
            #1 Priority Channel
            {topPriority && (
              <span
                className="kp-live-pill kp-mono"
                style={{
                  color: topPriorityLive?.isLive ? KICK_THEME.accent : KICK_THEME.mutedText,
                  borderColor: topPriorityLive?.isLive
                    ? 'rgba(83, 252, 24, 0.35)'
                    : KICK_THEME.border,
                }}
              >
                {topPriorityLive?.isLive ? 'LIVE' : 'OFFLINE'}
              </span>
            )}
          </label>
          <div className="kp-row" style={{ gap: '6px' }}>
            <input
              id="kp-priority-input"
              type="text"
              className="kp-input"
              placeholder="channel slug (e.g. xqc)"
              value={priorityInput}
              onChange={(e) => setPriorityInput(e.target.value)}
            />
            <button type="submit" className="kp-btn">
              {prioritySavedMsg ?? 'Save'}
            </button>
          </div>
        </form>

        <div className="kp-checks">
          <label className="kp-check">
            <input
              type="checkbox"
              checked={appState.keeperConfig.ecoMode160p}
              onChange={(e) => void updateKeeperConfig({ ecoMode160p: e.target.checked })}
            />
            <span>Eco 160p</span>
          </label>
          <label className="kp-check">
            <input
              type="checkbox"
              checked={appState.keeperConfig.tabMute}
              onChange={(e) => void updateKeeperConfig({ tabMute: e.target.checked })}
            />
            <span>Tab Mute</span>
          </label>
        </div>
      </section>

      <footer className="kp-footer">
        <button
          type="button"
          className="kp-btn kp-btn-primary"
          style={{ flex: 1 }}
          onClick={() => void openExtensionDashboard()}
        >
          Open Full Dashboard
        </button>
        <button
          type="button"
          className="kp-btn"
          onClick={() => setLogModalOpen((prev) => !prev)}
        >
          + Log Reward
        </button>
      </footer>

      {logModalOpen && (
        <div className="kp-modal-backdrop" role="dialog" aria-modal="true" aria-label="Log Reward">
          <form className="kp-modal" onSubmit={(e) => void handleSubmitReward(e)}>
            <div className="kp-row">
              <strong style={{ fontSize: '13px' }}>Log Manual Reward</strong>
              <button
                type="button"
                className="kp-btn"
                onClick={() => setLogModalOpen(false)}
              >
                Close
              </button>
            </div>

            <div className="kp-field-grid">
              <label className="kp-field">
                <span>Case Type</span>
                <select
                  className="kp-input"
                  value={caseType}
                  onChange={(e) => handleCaseTypeChange(e.target.value as CaseType)}
                >
                  {CASE_TYPE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="kp-field">
                <span>Category</span>
                <select
                  className="kp-input"
                  value={itemCategory}
                  onChange={(e) => setItemCategory(e.target.value as ItemCategory)}
                >
                  {ITEM_CATEGORY_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <label className="kp-field">
              <span>Case Name</span>
              <input
                type="text"
                className="kp-input"
                value={caseName}
                onChange={(e) => setCaseName(e.target.value)}
              />
            </label>

            <label className="kp-field">
              <span>Item Name</span>
              <input
                type="text"
                className="kp-input"
                placeholder="e.g. FEELSCOMFYMAN"
                value={itemName}
                onChange={(e) => setItemName(e.target.value)}
              />
            </label>

            <div className="kp-field">
              <span>Rarity</span>
              <div className="kp-rarity-grid">
                {RARITY_ORDER.map((tier) => {
                  const meta = RARITY_META[tier];
                  const selected = rarity === tier;
                  return (
                    <button
                      key={tier}
                      type="button"
                      className={selected ? 'kp-rarity-btn kp-rarity-selected' : 'kp-rarity-btn'}
                      onClick={() => setRarity(tier)}
                    >
                      <span
                        className="kp-rarity-swatch"
                        style={{ background: KICK_THEME.rarityColors[tier] }}
                      />
                      <span>{meta.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="kp-field-grid" style={{ alignItems: 'center' }}>
              <label className="kp-check">
                <input
                  type="checkbox"
                  checked={isDuplicate}
                  onChange={(e) => setIsDuplicate(e.target.checked)}
                />
                <span>Duplicate</span>
              </label>

              <label className="kp-field">
                <span>Bonus Watch Min</span>
                <input
                  type="number"
                  min={0}
                  step={1}
                  className="kp-input kp-mono"
                  value={bonusWatchMinutes}
                  onChange={(e) => setBonusWatchMinutes(e.target.value)}
                />
              </label>
            </div>

            {logError && <div className="kp-alert">{logError}</div>}

            <div className="kp-row" style={{ justifyContent: 'flex-end', gap: '6px' }}>
              <button
                type="button"
                className="kp-btn"
                onClick={() => setLogModalOpen(false)}
              >
                Cancel
              </button>
              <button type="submit" className="kp-btn kp-btn-primary" disabled={busyAction}>
                Save Reward
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
