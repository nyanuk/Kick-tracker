import { useEffect, useState } from 'react';
import {
  projectMultiLevelEta,
  type AppState,
  type UiPrefs,
  type WatchSession,
} from '@kick-tracker/core';
import type { DesktopRendererAction, DesktopRuntimeStatus } from '../../shared/ipc.js';
import { KICK_THEME } from '../theme.js';
import { CollapsibleSection } from '../components/CollapsibleSection.js';
import {
  EXTERNAL_LINK_REL,
  deriveDashboardMetrics,
  deriveWatchTimeRewardCalculations,
  formatClockTime,
  formatDateTimeCompact,
  formatDurationHm,
  formatMinutesCompact,
  formatMsCountdown,
  formatSlackLabel,
  formatWatchSeconds,
  isHttpUrl,
  kickChannelUrl,
  twitchChannelUrl,
  type DesktopActionOutcome,
} from '../desktopView.js';

/** Compact button sizing shared by the Kick / Twitch command rows. */
const ROW_BTN_STYLE = { padding: '5px 10px', fontSize: '12px' } as const;

export interface OverviewTabProps {
  state: AppState;
  nowMs: number;
  status?: DesktopRuntimeStatus;
  onSyncAccountNow?: () => Promise<DesktopActionOutcome>;
  onUpdateUiPrefs: (patch: Partial<UiPrefs>) => Promise<DesktopActionOutcome>;
  onDispatch?: (action: DesktopRendererAction) => Promise<DesktopActionOutcome>;
  onOpenLiveFocus?: () => void;
  onNavigateTab?: (
    tab: 'overview' | 'drops' | 'twitch' | 'rewards' | 'collectibles' | 'channels' | 'settings' | 'badges',
  ) => void;
}

export interface DailyWatchBucket {
  dateKey: string;
  label: string;
  totalSeconds: number;
  keeperSeconds: number;
  manualSeconds: number;
}

const MS_PER_DAY = 86_400_000;

/**
 * Aggregate watch sessions into consecutive UTC daily buckets ending on `nowMs`.
 */
export function buildDailyWatchHistory(
  watchSessions: readonly WatchSession[],
  nowMs: number,
  days = 14,
): DailyWatchBucket[] {
  const safeDays = Math.max(1, Math.floor(days));
  const nowDate = new Date(nowMs);
  const todayUtcStartMs = Date.UTC(
    nowDate.getUTCFullYear(),
    nowDate.getUTCMonth(),
    nowDate.getUTCDate(),
  );
  const firstDayMs = todayUtcStartMs - (safeDays - 1) * MS_PER_DAY;

  const buckets: DailyWatchBucket[] = [];
  const byKey = new Map<string, DailyWatchBucket>();

  for (let i = 0; i < safeDays; i++) {
    const dayMs = firstDayMs + i * MS_PER_DAY;
    const dateKey = new Date(dayMs).toISOString().slice(0, 10);
    const bucket: DailyWatchBucket = {
      dateKey,
      label: dateKey.slice(5),
      totalSeconds: 0,
      keeperSeconds: 0,
      manualSeconds: 0,
    };
    buckets.push(bucket);
    byKey.set(dateKey, bucket);
  }

  for (const session of watchSessions) {
    if (!Number.isFinite(session.activeSeconds) || session.activeSeconds <= 0) {
      continue;
    }
    const timestampMs = Date.parse(session.endedAt || session.startedAt);
    if (!Number.isFinite(timestampMs)) {
      continue;
    }
    const dateKey = new Date(timestampMs).toISOString().slice(0, 10);
    const bucket = byKey.get(dateKey);
    if (!bucket) {
      continue;
    }
    bucket.totalSeconds += session.activeSeconds;
    if (session.keeperManaged) {
      bucket.keeperSeconds += session.activeSeconds;
    } else {
      bucket.manualSeconds += session.activeSeconds;
    }
  }

  return buckets;
}

function getConfidenceStyle(confidence: 'baseline' | 'calibrating' | 'calibrated'): {
  color: string;
  borderColor: string;
  background: string;
} {
  switch (confidence) {
    case 'calibrated':
      return {
        color: KICK_THEME.accent,
        borderColor: 'rgba(83, 252, 24, 0.35)',
        background: 'rgba(83, 252, 24, 0.12)',
      };
    case 'calibrating':
      return {
        color: KICK_THEME.colors.warning,
        borderColor: 'rgba(245, 158, 11, 0.4)',
        background: 'rgba(245, 158, 11, 0.14)',
      };
    case 'baseline':
    default:
      return {
        color: KICK_THEME.mutedText,
        borderColor: KICK_THEME.border,
        background: KICK_THEME.bg,
      };
  }
}

export function OverviewTab({
  state,
  nowMs,
  status,
  onSyncAccountNow,
  onUpdateUiPrefs,
  onDispatch,
  onOpenLiveFocus,
  onNavigateTab,
}: OverviewTabProps) {
  const metrics = deriveDashboardMetrics(state, nowMs);
  const rewardCalcs = deriveWatchTimeRewardCalculations(state, status, nowMs);
  const currentLevel = state.profileProgress?.level ?? 0;

  const [syncBusy, setSyncBusy] = useState<boolean>(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [syncSuccess, setSyncSuccess] = useState<string | null>(null);
  const [targetLevelInput, setTargetLevelInput] = useState<string>(() =>
    String(currentLevel > 0 ? currentLevel + 5 : 10),
  );
  const [dailyGoalDraft, setDailyGoalDraft] = useState<number>(
    state.uiPrefs.dailyWatchGoalHours,
  );

  useEffect(() => {
    setDailyGoalDraft(state.uiPrefs.dailyWatchGoalHours);
  }, [state.uiPrefs.dailyWatchGoalHours]);

  useEffect(() => {
    if (currentLevel > 0) {
      setTargetLevelInput((prev) => {
        const parsed = Number(prev);
        if (!Number.isFinite(parsed) || parsed <= currentLevel) {
          return String(currentLevel + 5);
        }
        return prev;
      });
    }
  }, [currentLevel]);

  const parsedTargetLevel = Number(targetLevelInput);
  const projection = projectMultiLevelEta(
    state.profileProgress,
    parsedTargetLevel,
    metrics.calibration,
    state.rewardUnpacks,
    dailyGoalDraft,
    nowMs,
  );

  const history = buildDailyWatchHistory(state.watchSessions, nowMs, 14);
  const maxDaySeconds = Math.max(3600, ...history.map((bucket) => bucket.totalSeconds));
  const total14DaySeconds = history.reduce((acc, b) => acc + b.totalSeconds, 0);

  const pct =
    metrics.eta.percentComplete !== null
      ? Math.min(100, Math.max(0, metrics.eta.percentComplete))
      : 0;
  const confidenceStyle = getConfidenceStyle(metrics.calibration.confidence);
  const etaHoursText =
    metrics.eta.hoursRemaining !== null
      ? `${metrics.eta.isEstimate ? '~' : ''}${formatDurationHm(metrics.eta.hoursRemaining)}`
      : '--';

  const handleDailyGoalChange = (nextVal: number): void => {
    const clamped = Math.min(24, Math.max(1, Math.round(nextVal)));
    setDailyGoalDraft(clamped);
    void onUpdateUiPrefs({ dailyWatchGoalHours: clamped });
  };

  const kickActive = state.keeperConfig.enabled;
  const twitchState = state.twitch;
  const twitchActive = Boolean(twitchState?.config.enabled);
  const twitchStatus = status?.twitch;
  const badgeRadar = status?.badgeRadar;
  const recentFreeBadges = (badgeRadar?.badges ?? [])
    .filter((b) => b.isActive && b.costKind === 'free')
    .slice(0, 3);

  return (
    <div className="kd-stack">
      <section className="kd-card" style={{ background: KICK_THEME.card, borderColor: KICK_THEME.border }}>
        <div className="kd-stack" style={{ gap: '10px' }}>
          {/* Row 1: Kick */}
          <div
            className={`kd-subcard kd-queue-card kd-platform-row${kickActive ? ' is-active' : ''}`}
          >
            <div className="kd-row kd-platform-row-inner">
              <div className="kd-row kd-platform-row-info">
                <span
                  className={kickActive ? 'kd-live-dot' : 'kd-live-dot kd-live-dot-idle'}
                  style={{
                    width: '9px',
                    height: '9px',
                    borderRadius: '999px',
                    background: kickActive ? KICK_THEME.accent : KICK_THEME.mutedText,
                    display: 'inline-block',
                  }}
                />
                <strong
                  className="kd-platform-row-name"
                  style={{ color: kickActive ? KICK_THEME.accent : KICK_THEME.colors.text }}
                >
                  KICK
                </strong>
                {state.keeperRuntime.activeChannelSlug ? (
                  <a
                    className="kd-badge kd-mono kd-badge-link"
                    href={kickChannelUrl(state.keeperRuntime.activeChannelSlug)}
                    target="_blank"
                    rel={EXTERNAL_LINK_REL}
                    title={`Open #${state.keeperRuntime.activeChannelSlug} on Kick`}
                  >
                    {`#${state.keeperRuntime.activeChannelSlug}`}
                  </a>
                ) : (
                  <span className="kd-badge kd-mono">{kickActive ? 'Searching…' : 'Stopped'}</span>
                )}
                <span className="kd-muted kd-mono kd-platform-row-meta">
                  {state.profileProgress
                    ? `Lvl ${metrics.eta.currentLevel} (${Math.round(pct)}%)`
                    : 'Not synced'}
                  {status?.activeSession ? ` • +${status.activeSession.watchMinutesGained}m session` : ''}
                </span>
              </div>
              <div className="kd-row kd-platform-row-actions">
                {onDispatch && (
                  <button
                    type="button"
                    className={kickActive ? 'kd-btn kd-btn-danger' : 'kd-btn kd-btn-primary'}
                    style={ROW_BTN_STYLE}
                    onClick={() => void onDispatch({ type: kickActive ? 'KEEPER_STOP' : 'KEEPER_START' })}
                  >
                    {kickActive ? 'Stop Kick' : 'Start Kick'}
                  </button>
                )}
                {kickActive && onOpenLiveFocus && (
                  <button type="button" className="kd-btn" style={ROW_BTN_STYLE} onClick={onOpenLiveFocus}>
                    Live Focus
                  </button>
                )}
                {onNavigateTab && (
                  <>
                    <button
                      type="button"
                      className="kd-btn"
                      style={ROW_BTN_STYLE}
                      title="Drops (Alt+2)"
                      onClick={() => onNavigateTab('drops')}
                    >
                      Drops
                    </button>
                    <button
                      type="button"
                      className="kd-btn"
                      style={ROW_BTN_STYLE}
                      title="Settings (Alt+7)"
                      onClick={() => onNavigateTab('settings')}
                    >
                      Settings
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>

          {/* Row 2: Twitch */}
          <div
            className={`kd-subcard kd-queue-card kd-queue-card-twitch kd-platform-row${twitchActive ? ' is-active' : ''}`}
          >
            <div className="kd-row kd-platform-row-inner">
              <div className="kd-row kd-platform-row-info">
                <span
                  className={twitchActive ? 'kd-live-dot' : 'kd-live-dot kd-live-dot-idle'}
                  style={{
                    width: '9px',
                    height: '9px',
                    borderRadius: '999px',
                    background: twitchActive ? '#A970FF' : KICK_THEME.mutedText,
                    display: 'inline-block',
                  }}
                />
                <strong
                  className="kd-platform-row-name"
                  style={{ color: twitchActive ? '#C084FC' : KICK_THEME.colors.text }}
                >
                  TWITCH
                </strong>
                {twitchState?.runtime.activeChannelSlug ? (
                  <a
                    className="kd-badge kd-mono kd-badge-link kd-badge-link-twitch"
                    href={twitchChannelUrl(twitchState.runtime.activeChannelSlug)}
                    target="_blank"
                    rel={EXTERNAL_LINK_REL}
                    title={`Open #${twitchState.runtime.activeChannelSlug} on Twitch`}
                  >
                    {`#${twitchState.runtime.activeChannelSlug}`}
                  </a>
                ) : (
                  <span className="kd-badge kd-mono">{twitchActive ? 'Searching…' : 'Stopped'}</span>
                )}
                <span className="kd-muted kd-mono kd-platform-row-meta">
                  {twitchState?.runtime.username ? `@${twitchState.runtime.username}` : twitchStatus?.hasSavedSessionCookie ? 'Signed in' : 'Not signed in'}
                  {twitchStatus?.activeSession
                    ? ` • +${twitchStatus.activeSession.watchMinutesGained}m • +${twitchStatus.activeSession.channelPointsGained ?? 0} pts`
                    : ''}
                </span>
              </div>
              <div className="kd-row kd-platform-row-actions">
                {onDispatch && (
                  <button
                    type="button"
                    className={twitchActive ? 'kd-btn kd-btn-danger' : 'kd-btn kd-btn-twitch-primary'}
                    style={ROW_BTN_STYLE}
                    onClick={() => void onDispatch({ type: twitchActive ? 'TWITCH_STOP' : 'TWITCH_START' })}
                  >
                    {twitchActive ? 'Stop Twitch' : 'Start Twitch'}
                  </button>
                )}
                {twitchActive && onOpenLiveFocus && (
                  <button type="button" className="kd-btn" style={ROW_BTN_STYLE} onClick={onOpenLiveFocus}>
                    Live Focus
                  </button>
                )}
                {onNavigateTab && (
                  <>
                    <button
                      type="button"
                      className="kd-btn kd-btn-twitch"
                      style={ROW_BTN_STYLE}
                      title="Twitch (Alt+3)"
                      onClick={() => onNavigateTab('twitch')}
                    >
                      Twitch Page
                    </button>
                    <button
                      type="button"
                      className="kd-btn"
                      style={ROW_BTN_STYLE}
                      title="Settings (Alt+7)"
                      onClick={() => onNavigateTab('settings')}
                    >
                      Settings
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>

          {/* Recent Badge News strip */}
          <div className="kd-row" style={{ flexWrap: 'wrap', gap: '8px', paddingTop: '2px' }}>
            <div className="kd-row" style={{ gap: '6px', flexWrap: 'wrap', justifyContent: 'flex-start', minWidth: 0 }}>
              <span className="kd-muted kd-label">Recent Free Badges:</span>
              {recentFreeBadges.length > 0 ? (
                recentFreeBadges.map((b) =>
                  isHttpUrl(b.sourceUrl) ? (
                    <a
                      key={b.id}
                      className="kd-badge kd-mono kd-badge-link"
                      style={{ fontSize: '11px' }}
                      href={b.sourceUrl}
                      target="_blank"
                      rel={EXTERNAL_LINK_REL}
                      title={`Open ${b.title} source`}
                    >
                      {b.isNew ? 'NEW • ' : ''}{b.title}
                    </a>
                  ) : (
                    <span key={b.id} className="kd-badge kd-mono" style={{ fontSize: '11px' }}>
                      {b.isNew ? 'NEW • ' : ''}{b.title}
                    </span>
                  ),
                )
              ) : (
                <span className="kd-muted" style={{ fontSize: '12px' }}>
                  Open Badge Radar to scan StreamDatabase &amp; BadgeBase
                </span>
              )}
            </div>
            {onNavigateTab && (
              <button
                type="button"
                className="kd-btn"
                style={{ padding: '4px 10px', fontSize: '11px' }}
                title="Badge Radar (Alt+8)"
                onClick={() => onNavigateTab('badges')}
              >
                Recent News / Badges →
              </button>
            )}
          </div>
        </div>
      </section>

      <div className="kd-grid-2">
        <section
          className="kd-card"
          style={{ background: KICK_THEME.card, borderColor: KICK_THEME.border }}
        >
          <div className="kd-row" style={{ marginBottom: '10px' }}>
            <div>
              <div className="kd-muted" style={{ fontSize: '12px' }}>
                Profile Progress
              </div>
              <div className="kd-row" style={{ justifyContent: 'flex-start', gap: '8px' }}>
                <strong style={{ fontSize: '18px' }}>
                  {state.profileProgress?.username || 'Sync Kick profile'}
                </strong>
                <span className="kd-badge kd-mono" style={confidenceStyle}>
                  {Math.round(metrics.calibration.effectiveXpPerHour)} XP/hr •{' '}
                  {metrics.calibration.confidence}
                </span>
              </div>
            </div>
            <div style={{ textAlign: 'right' }}>
              <div
                className="kd-mono"
                style={{ fontSize: '22px', fontWeight: 800, color: KICK_THEME.accent }}
              >
                {state.profileProgress ? `Lvl ${metrics.eta.currentLevel}` : 'Lvl --'}
              </div>
              <div className="kd-muted kd-mono" style={{ fontSize: '12px' }}>
                {state.profileProgress ? `Target Lvl ${metrics.eta.targetLevel}` : 'No profile yet'}
              </div>
              {onSyncAccountNow && (
                <button
                  type="button"
                  className="kd-btn"
                  style={{ marginTop: '6px', fontSize: '11px', padding: '4px 9px' }}
                  disabled={syncBusy}
                  onClick={() => {
                    setSyncBusy(true);
                    setSyncError(null);
                    void onSyncAccountNow()
                      .then((res) => {
                        if (!res.ok) setSyncError(res.error);
                      })
                      .finally(() => setSyncBusy(false));
                  }}
                >
                  {syncBusy ? 'Syncing...' : 'Sync Account & Inventory'}
                </button>
              )}
            </div>
          </div>

          {syncError && (
            <div className="kd-alert" style={{ marginBottom: '8px' }}>
              {syncError}
            </div>
          )}

          {status?.accountSync && (
            <div className="kd-muted kd-mono" style={{ fontSize: '11px', marginBottom: '8px' }}>
              Synced {formatDateTimeCompact(status.accountSync.syncedAt)} •{' '}
              {status.accountSync.followedChannelsCount} followed •{' '}
              {status.accountSync.collectiblesOwnedCount + status.accountSync.rewardsInventoryCount}{' '}
              inventory items
            </div>
          )}

          <div className="kd-bar-track" style={{ height: '10px', marginBottom: '8px' }}>
            <div
              className="kd-bar-fill"
              style={{ width: `${pct}%`, background: KICK_THEME.accent }}
            />
          </div>

          <div className="kd-row kd-mono" style={{ fontSize: '13px', marginBottom: '12px' }}>
            <span>
              {metrics.eta.percentComplete !== null
                ? `${Math.round(metrics.eta.percentComplete)}% complete`
                : 'Progress unavailable'}
            </span>
            <span className="kd-muted">
              {metrics.eta.xpRemaining !== null
                ? `${Math.round(metrics.eta.xpRemaining).toLocaleString()} XP remaining`
                : metrics.eta.mode === 'percent_estimate'
                  ? 'Percent-curve estimate'
                  : 'Start player or open Kick window to sync'}
            </span>
          </div>

          <div className="kd-grid-tiles">
            <div className="kd-subcard">
              <div className="kd-muted kd-label">Next Level ETA</div>
              <div className="kd-mono kd-kpi-sm">{etaHoursText}</div>
            </div>
            <div className="kd-subcard">
              <div className="kd-muted kd-label">Continuous Clock</div>
              <div className="kd-mono kd-kpi-sm">
                {formatClockTime(metrics.eta.continuousCompletionIso)}
              </div>
              <div className="kd-muted kd-mono" style={{ fontSize: '11px' }}>
                {formatDateTimeCompact(metrics.eta.continuousCompletionIso)}
              </div>
            </div>
            <div className="kd-subcard">
              <div className="kd-muted kd-label">Paced ({dailyGoalDraft}h/day)</div>
              <div className="kd-mono kd-kpi-sm">
                {formatClockTime(metrics.eta.pacedCompletionIso)}
              </div>
              <div className="kd-muted kd-mono" style={{ fontSize: '11px' }}>
                {formatDateTimeCompact(metrics.eta.pacedCompletionIso)}
              </div>
            </div>
          </div>
        </section>

        <section
          className="kd-card"
          style={{ background: KICK_THEME.card, borderColor: KICK_THEME.border }}
        >
          <div className="kd-row" style={{ marginBottom: '10px' }}>
            <div>
              <div className="kd-muted" style={{ fontSize: '12px' }}>
                Daily Streak &amp; Watch Case
              </div>
              <strong style={{ fontSize: '18px' }} className="kd-mono">
                Streak x{state.streakState.currentStreakDays}
              </strong>
            </div>
            <span className="kd-badge kd-mono">
              {state.streakState.freezeCount} freeze
              {state.streakState.freezeCount === 1 ? '' : 's'}
            </span>
          </div>

          <div className="kd-subcard" style={{ marginBottom: '10px' }}>
            <div className="kd-row">
              <span className="kd-muted">Daily Cycle</span>
              <span
                className="kd-mono"
                style={{
                  color: metrics.streak.streakWarningActive
                    ? KICK_THEME.colors.warning
                    : KICK_THEME.colors.text,
                  fontWeight: 600,
                }}
              >
                {metrics.streak.dailyClaimedInCurrentCycle ? 'Claimed • ' : 'Unclaimed • '}
                resets in {formatMsCountdown(metrics.streak.msUntilReset)}
              </span>
            </div>
          </div>

          <div className="kd-subcard">
            <div className="kd-row" style={{ marginBottom: '6px' }}>
              <span>{state.streakState.watchCaseName || '3h Watch Case'}</span>
              <span className="kd-mono" style={{ fontWeight: 700, color: KICK_THEME.accent }}>
                {metrics.caseProgressLabel}
              </span>
            </div>
            <div className="kd-bar-track" style={{ height: '8px' }}>
              <div
                className="kd-bar-fill"
                style={{ width: `${metrics.casePercent}%`, background: KICK_THEME.accent }}
              />
            </div>
            <div className="kd-row kd-muted kd-mono" style={{ fontSize: '11px', marginTop: '6px' }}>
              <span>
                {rewardCalcs.watchCase.claimed
                  ? 'Claimed this cycle'
                  : rewardCalcs.watchCase.ready
                    ? 'Ready to open!'
                    : `${formatMinutesCompact(rewardCalcs.watchCase.remainingMinutes)} left • Ready ${formatClockTime(rewardCalcs.watchCase.etaFinishIso)}`}
              </span>
              <span
                style={{
                  color: rewardCalcs.watchCase.achievableBeforeReset
                    ? KICK_THEME.accent
                    : KICK_THEME.colors.danger,
                }}
              >
                {rewardCalcs.watchCase.claimed || rewardCalcs.watchCase.ready
                  ? `Cycle ${metrics.streak.cycleKey}`
                  : formatSlackLabel(rewardCalcs.watchCase.slackMinutes)}
              </span>
            </div>
          </div>

          <div className="kd-subcard" style={{ marginTop: '10px' }}>
            <div className="kd-row" style={{ marginBottom: '4px', flexWrap: 'wrap', gap: '6px' }}>
              <span className="kd-muted kd-label">Badges &amp; Emotes Watch-Time</span>
              <span className="kd-mono" style={{ fontSize: '11px', color: KICK_THEME.accent }}>
                {rewardCalcs.badgeEmoteCounts.activeDropBadgesRemaining} badges •{' '}
                {rewardCalcs.badgeEmoteCounts.activeDropEmotesRemaining} emotes active
              </span>
            </div>
            <div className="kd-row kd-mono" style={{ fontSize: '11px', flexWrap: 'wrap', gap: '8px' }}>
              <span className="kd-muted">
                Daily: {rewardCalcs.badgeEmoteCounts.dailyBadgesOwned}/
                {rewardCalcs.badgeEmoteCounts.dailyBadgesTotal} badges •{' '}
                {rewardCalcs.badgeEmoteCounts.dailyEmotesOwned}/
                {rewardCalcs.badgeEmoteCounts.dailyEmotesTotal} emotes
              </span>
              <span>
                Drops Needed:{' '}
                <strong>
                  {formatMinutesCompact(rewardCalcs.dropPlan.totals.totalWatchMinutesNeeded)}
                </strong>
              </span>
            </div>
          </div>
        </section>
      </div>

      <section
        className="kd-card"
        style={{ background: KICK_THEME.card, borderColor: KICK_THEME.border }}
      >
        {(() => {
          const activeDropEntry = rewardCalcs.dropPlan.activeTarget
            ? rewardCalcs.dropPlan.entries.find(
                (e) => e.campaign.id === rewardCalcs.dropPlan.activeTarget!.id,
              ) ?? null
            : null;
          const nextUpcoming = rewardCalcs.dropPlan.nextUpcoming;
          return (
            <div className="kd-row" style={{ flexWrap: 'wrap', gap: '12px' }}>
              <div style={{ flex: '1 1 320px' }}>
                <div className="kd-row" style={{ justifyContent: 'flex-start', gap: '8px', flexWrap: 'wrap' }}>
                  <h2 className="kd-section-title">Event Drops Radar</h2>
                  {activeDropEntry ? (
                    <span className="kd-badge kd-pill-live kd-mono">
                      {activeDropEntry.state === 'waiting_live' ? 'Waiting for Live' : 'Farming Now'}
                    </span>
                  ) : nextUpcoming ? (
                    <span className="kd-badge kd-pill-upcoming kd-mono">
                      Next in {formatMinutesCompact(nextUpcoming.startsInMinutes)}
                    </span>
                  ) : (
                    <span className="kd-badge kd-pill-muted kd-mono">No Active Drops</span>
                  )}
                </div>

                {activeDropEntry ? (
                  <div className="kd-muted kd-mono" style={{ fontSize: '12px', marginTop: '6px' }}>
                    <strong>{activeDropEntry.campaign.name}</strong> ({activeDropEntry.campaign.categoryName}) •{' '}
                    {formatMinutesCompact(activeDropEntry.neededWatchMinutes)} left •{' '}
                    {activeDropEntry.windowRemainingMinutes !== null
                      ? `Ends in ${formatMinutesCompact(activeDropEntry.windowRemainingMinutes)}`
                      : 'No deadline'}{' '}
                    • {formatSlackLabel(activeDropEntry.slackMinutes)}
                    {activeDropEntry.recommendedChannelSlug &&
                      ` • Live: #${activeDropEntry.recommendedChannelSlug}`}
                  </div>
                ) : nextUpcoming ? (
                  <div className="kd-muted kd-mono" style={{ fontSize: '12px', marginTop: '6px' }}>
                    Upcoming: <strong>{nextUpcoming.campaign.name}</strong> ({nextUpcoming.campaign.categoryName}) •{' '}
                    {formatMinutesCompact(nextUpcoming.neededWatchMinutes)} watch in{' '}
                    {formatMinutesCompact(nextUpcoming.windowTotalMinutes)} window
                  </div>
                ) : (
                  <div className="kd-muted" style={{ fontSize: '12px', marginTop: '6px' }}>
                    Scan Drops or enable Autonomous Drop Farming to schedule active &amp; upcoming
                    badge/emote drops automatically.
                  </div>
                )}
              </div>

              <button
                type="button"
                className="kd-btn kd-btn-primary"
                onClick={() => onNavigateTab?.('drops')}
              >
                Open Drops Planner &rarr;
              </button>
            </div>
          );
        })()}
      </section>

      <CollapsibleSection
        title="Account Sync & Data Backtrack"
        subtitle="Pulls your Kick profile, XP curve, daily streak, collectibles, reward history, boxed cases, drops, and followed channels automatically."
        defaultOpen={false}
        summaryRight={
          <span className="kd-badge kd-mono kd-muted">
            {status?.accountSync
              ? `Synced ${formatDateTimeCompact(status.accountSync.syncedAt)} • ${state.rewardUnpacks.length} tracked`
              : `${state.rewardUnpacks.length} tracked`}
          </span>
        }
      >
        <div className="kd-row" style={{ marginBottom: '10px', flexWrap: 'wrap', gap: '10px' }}>
          <div className="kd-muted" style={{ fontSize: '12px' }}>
            Sync your Kick account &amp; historical rewards inventory.
          </div>
          {onSyncAccountNow && (
            <button
              type="button"
              className="kd-btn kd-btn-primary"
              disabled={syncBusy}
              onClick={() => {
                setSyncBusy(true);
                setSyncError(null);
                setSyncSuccess(null);
                void onSyncAccountNow()
                  .then((res) => {
                    if (!res.ok) {
                      setSyncError(res.error);
                    } else {
                      setSyncSuccess(
                        'Account data and historical rewards backtracked and synced successfully.',
                      );
                    }
                  })
                  .finally(() => setSyncBusy(false));
              }}
            >
              {syncBusy ? 'Backtracking...' : 'Backtrack & Sync All Data'}
            </button>
          )}
        </div>

        {syncSuccess && (
          <div className="kd-alert kd-alert-success" style={{ marginBottom: '10px' }}>
            {syncSuccess}
          </div>
        )}

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
            gap: '8px',
          }}
        >
          <div className="kd-subcard">
            <div className="kd-muted kd-label">Profile &amp; Level</div>
            <div
              className="kd-mono"
              style={{
                fontSize: '13px',
                fontWeight: 700,
                color:
                  status?.accountSync?.levelSynced || state.profileProgress
                    ? KICK_THEME.accent
                    : KICK_THEME.mutedText,
              }}
            >
              {state.profileProgress
                ? `${state.profileProgress.username ? `@${state.profileProgress.username} • ` : ''}Lvl ${state.profileProgress.level}`
                : 'Not synced'}
            </div>
          </div>

          <div className="kd-subcard">
            <div className="kd-muted kd-label">Daily Streak</div>
            <div
              className="kd-mono"
              style={{
                fontSize: '13px',
                fontWeight: 700,
                color:
                  status?.accountSync?.streakSynced || state.streakState.currentStreakDays > 0
                    ? KICK_THEME.accent
                    : KICK_THEME.mutedText,
              }}
            >
              {status?.accountSync?.streakSynced || state.streakState.currentStreakDays > 0
                ? `x${state.streakState.currentStreakDays} days • ${state.streakState.freezeCount} freeze${state.streakState.freezeCount === 1 ? '' : 's'}`
                : 'Not synced'}
            </div>
          </div>

          <div className="kd-subcard">
            <div className="kd-muted kd-label">Rewards &amp; Collectibles</div>
            <div className="kd-mono" style={{ fontSize: '13px', fontWeight: 700 }}>
              {state.rewardUnpacks.length} tracked
            </div>
            {status?.accountSync && (
              <div className="kd-muted kd-mono" style={{ fontSize: '10px' }}>
                {status.accountSync.collectiblesOwnedCount} collectibles •{' '}
                {status.accountSync.rewardsInventoryCount} rewards
              </div>
            )}
          </div>

          <div className="kd-subcard">
            <div className="kd-muted kd-label">Drops Campaigns</div>
            <div className="kd-mono" style={{ fontSize: '13px', fontWeight: 700 }}>
              {status?.dropsCampaigns?.length ?? 0} active •{' '}
              {status?.accountSync?.claimedDropsCount ?? 0} claimed
            </div>
          </div>

          <div className="kd-subcard">
            <div className="kd-muted kd-label">Followed Channels</div>
            <div className="kd-mono" style={{ fontSize: '13px', fontWeight: 700 }}>
              {status?.accountSync?.followedChannelsCount ?? 0} followed
            </div>
          </div>
        </div>

        {status?.accountSync &&
          !status.accountSync.authenticated &&
          !status.hasSavedSessionCookie && (
            <div className="kd-muted" style={{ fontSize: '12px', marginTop: '8px' }}>
              Sign in above to pull your Kick level, streak, past rewards, and drop progress
              automatically.
            </div>
          )}
      </CollapsibleSection>

      <CollapsibleSection
        title="Multi-Level Target Calculator"
        subtitle="Compare pure watch pacing against historical duplicate watch-time bonus savings."
        defaultOpen={false}
        summaryRight={
          projection ? (
            <span className="kd-badge kd-mono">
              Target Lvl {projection.targetLevel} • {projection.effectiveCalendarDays.toFixed(1)}d effective
            </span>
          ) : undefined
        }
      >
        <div className="kd-row" style={{ marginBottom: '12px', flexWrap: 'wrap' }}>
          <div className="kd-muted" style={{ fontSize: '12px' }}>
            Adjust target level and daily watch goal:
          </div>
          {projection?.isEstimate && (
            <span className="kd-badge kd-mono">
              ~ Curve Estimate ({Math.round(projection.totalXpNeeded).toLocaleString()} XP)
            </span>
          )}
        </div>

        <div className="kd-grid-2" style={{ marginBottom: '12px' }}>
          <label className="kd-field">
            <span>Target Level (&gt; {currentLevel})</span>
            <input
              type="number"
              min={currentLevel + 1}
              step={1}
              className="kd-input kd-mono"
              value={targetLevelInput}
              onChange={(e) => setTargetLevelInput(e.target.value)}
            />
          </label>

          <label className="kd-field">
            <span>
              Daily Watch Goal:{' '}
              <strong className="kd-mono" style={{ color: KICK_THEME.accent }}>
                {dailyGoalDraft}h/day
              </strong>
            </span>
            <input
              type="range"
              min={1}
              max={24}
              step={1}
              value={dailyGoalDraft}
              onChange={(e) => handleDailyGoalChange(Number(e.target.value))}
              style={{ accentColor: KICK_THEME.accent, width: '100%', cursor: 'pointer' }}
            />
          </label>
        </div>

        {!state.profileProgress ? (
          <div className="kd-empty">
            Sync your Kick profile in the Kick worker window to enable multi-level target
            projections.
          </div>
        ) : !projection ? (
          <div className="kd-alert">
            Enter a target level greater than your current level ({currentLevel}).
          </div>
        ) : (
          <div className="kd-grid-3">
            <div className="kd-subcard">
              <div className="kd-muted kd-label">Pure Watch ETA</div>
              <div className="kd-mono kd-kpi">
                {projection.pureCalendarDays.toFixed(1)} days
              </div>
              <div className="kd-mono" style={{ fontSize: '12px', marginTop: '4px' }}>
                {formatDurationHm(projection.pureWatchHours)} active watch
              </div>
              <div className="kd-muted kd-mono" style={{ fontSize: '11px', marginTop: '2px' }}>
                Finish: {formatDateTimeCompact(projection.pureCompletionIso)}
              </div>
            </div>

            <div className="kd-subcard" style={{ borderColor: 'rgba(83, 252, 24, 0.35)' }}>
              <div className="kd-muted kd-label">Effective ETA (with Avg Duplicate Bonuses)</div>
              <div className="kd-mono kd-kpi" style={{ color: KICK_THEME.accent }}>
                {projection.effectiveCalendarDays.toFixed(1)} days
              </div>
              <div className="kd-mono" style={{ fontSize: '12px', marginTop: '4px' }}>
                Saved{' '}
                {Math.max(0, projection.pureCalendarDays - projection.effectiveCalendarDays).toFixed(
                  1,
                )}{' '}
                days
              </div>
              <div className="kd-muted kd-mono" style={{ fontSize: '11px', marginTop: '2px' }}>
                Finish: {formatDateTimeCompact(projection.effectiveCompletionIso)}
              </div>
            </div>

            <div className="kd-subcard">
              <div className="kd-muted kd-label">Avg Daily Bonus Saved</div>
              <div className="kd-mono kd-kpi">
                {projection.avgDailyBonusMinutes.toFixed(1)} min/day
              </div>
              <div className="kd-muted kd-mono" style={{ fontSize: '12px', marginTop: '4px' }}>
                Total XP: {Math.round(projection.totalXpNeeded).toLocaleString()}
              </div>
              <div className="kd-muted kd-mono" style={{ fontSize: '11px', marginTop: '2px' }}>
                Rate: {Math.round(metrics.calibration.effectiveXpPerHour)} XP/hr
              </div>
            </div>
          </div>
        )}
      </CollapsibleSection>

      <CollapsibleSection
        title="Daily Watch-Time History (Last 14 Days)"
        subtitle="Active watch minutes grouped by UTC date across manual and Keeper-managed sessions."
        defaultOpen={false}
        summaryRight={
          <span className="kd-badge kd-mono">
            14d Total: {formatWatchSeconds(total14DaySeconds)}
          </span>
        }
      >

        <div style={{ width: '100%', overflowX: 'auto' }}>
          <svg
            viewBox="0 0 700 190"
            width="100%"
            height="190"
            role="img"
            aria-label="14-day daily watch time bar chart"
          >
            <line
              x1="20"
              y1="20"
              x2="680"
              y2="20"
              stroke={KICK_THEME.border}
              strokeDasharray="4 4"
            />
            <line
              x1="20"
              y1="85"
              x2="680"
              y2="85"
              stroke={KICK_THEME.border}
              strokeDasharray="4 4"
            />
            <line x1="20" y1="150" x2="680" y2="150" stroke={KICK_THEME.border} />

            {history.map((bucket, idx) => {
              const slotWidth = 660 / history.length;
              const barWidth = Math.max(16, slotWidth - 12);
              const x = 20 + idx * slotWidth + (slotWidth - barWidth) / 2;
              const maxBarHeight = 122;
              const totalHeight =
                bucket.totalSeconds > 0
                  ? Math.max(4, Math.round((bucket.totalSeconds / maxDaySeconds) * maxBarHeight))
                  : 2;
              const keeperHeight =
                bucket.totalSeconds > 0
                  ? Math.round((bucket.keeperSeconds / bucket.totalSeconds) * totalHeight)
                  : 0;
              const manualHeight = Math.max(0, totalHeight - keeperHeight);
              const totalY = 150 - totalHeight;
              const keeperY = 150 - keeperHeight;

              return (
                <g key={bucket.dateKey}>
                  <title>
                    {`${bucket.dateKey}: ${formatWatchSeconds(bucket.totalSeconds)} (${formatWatchSeconds(bucket.keeperSeconds)} Keeper, ${formatWatchSeconds(bucket.manualSeconds)} Manual)`}
                  </title>
                  {bucket.totalSeconds === 0 ? (
                    <rect
                      x={x}
                      y={148}
                      width={barWidth}
                      height={2}
                      rx={1}
                      fill={KICK_THEME.border}
                    />
                  ) : (
                    <>
                      {manualHeight > 0 && (
                        <rect
                          x={x}
                          y={totalY}
                          width={barWidth}
                          height={manualHeight}
                          rx={3}
                          fill="#3B82F6"
                        />
                      )}
                      {keeperHeight > 0 && (
                        <rect
                          x={x}
                          y={keeperY}
                          width={barWidth}
                          height={keeperHeight}
                          rx={3}
                          fill={KICK_THEME.accent}
                        />
                      )}
                    </>
                  )}
                  <text
                    x={x + barWidth / 2}
                    y={168}
                    textAnchor="middle"
                    fill={KICK_THEME.mutedText}
                    fontSize="10"
                    fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                  >
                    {bucket.label}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>

        <div className="kd-row" style={{ justifyContent: 'flex-end', gap: '16px', fontSize: '11px' }}>
          <span className="kd-row" style={{ gap: '6px' }}>
            <span
              style={{
                width: '10px',
                height: '10px',
                borderRadius: '2px',
                background: KICK_THEME.accent,
                display: 'inline-block',
              }}
            />
            Keeper Watch Time
          </span>
          <span className="kd-row" style={{ gap: '6px' }}>
            <span
              style={{
                width: '10px',
                height: '10px',
                borderRadius: '2px',
                background: '#3B82F6',
                display: 'inline-block',
              }}
            />
            Manual Watch Time
          </span>
        </div>
      </CollapsibleSection>
    </div>
  );
}
