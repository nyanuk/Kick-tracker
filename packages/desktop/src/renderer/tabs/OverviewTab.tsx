import { useEffect, useMemo, useState } from 'react';
import {
  planDropSchedule,
  projectMultiLevelEta,
  RARITY_META,
  summarizeLifetime,
  type AppState,
  type UiPrefs,
  type WatchSession,
} from '@kick-tracker/core';
import type { DesktopRendererAction, DesktopRuntimeStatus } from '../../shared/ipc.js';
import { KICK_THEME } from '../theme.js';
import { CollapsibleSection } from '../components/CollapsibleSection.js';
import { DrillInGroup } from '../components/DrillIn.js';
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
  kickChannelUrl,
  twitchChannelUrl,
  type DesktopActionOutcome,
} from '../desktopView.js';
import type { TwitchSection } from './TwitchTab.js';

const TWITCH_PURPLE = '#A970FF';

export interface OverviewTabProps {
  state: AppState;
  nowMs: number;
  status?: DesktopRuntimeStatus;
  onSyncAccountNow?: () => Promise<DesktopActionOutcome>;
  onUpdateUiPrefs: (patch: Partial<UiPrefs>) => Promise<DesktopActionOutcome>;
  onDispatch?: (action: DesktopRendererAction) => Promise<DesktopActionOutcome>;
  onOpenLiveFocus?: () => void;
  onNavigateTab?: (
    tab:
      | 'overview'
      | 'drops'
      | 'twitch'
      | 'rewards'
      | 'collectibles'
      | 'channels'
      | 'settings'
      | 'badges'
      | 'kick-settings',
  ) => void;
  onOpenTwitchSection?: (section: TwitchSection) => void;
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

function percentOf(progress: number, max: number): number {
  return max > 0 ? Math.min(100, Math.max(0, Math.round((progress / max) * 100))) : 0;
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
  onOpenTwitchSection,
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

  const twitchState = state.twitch;
  const twitchStatus = status?.twitch;
  const twitchCampaigns = twitchStatus?.dropsCampaigns ?? twitchState?.dropsCampaigns;
  const twitchConfig = twitchState?.config;
  const twitchLive = twitchStatus?.liveChannels;
  const twitchPlan = useMemo(
    () =>
      twitchCampaigns && twitchConfig
        ? planDropSchedule(twitchCampaigns, twitchConfig, nowMs, twitchLive)
        : null,
    [twitchCampaigns, twitchConfig, nowMs, twitchLive],
  );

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
  const lifetime = useMemo(() => summarizeLifetime(state), [state]);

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

  const runSync = (withSuccessMessage: boolean): void => {
    if (!onSyncAccountNow) return;
    setSyncBusy(true);
    setSyncError(null);
    if (withSuccessMessage) setSyncSuccess(null);
    void onSyncAccountNow()
      .then((res) => {
        if (!res.ok) {
          setSyncError(res.error);
        } else if (withSuccessMessage) {
          setSyncSuccess('Account data and historical rewards backtracked and synced successfully.');
        }
      })
      .finally(() => setSyncBusy(false));
  };

  // ---------- Platform status ----------
  const kickActive = state.keeperConfig.enabled;
  const twitchActive = Boolean(twitchState?.config.enabled);
  const twitchSignedIn = Boolean(twitchStatus?.hasSavedSessionCookie);

  // ---------- Drops: now / ready / soon / recently dropped ----------
  const kickPlan = rewardCalcs.dropPlan;
  const kickNow = kickPlan.activeTarget
    ? kickPlan.entries.find((e) => e.campaign.id === kickPlan.activeTarget!.id) ?? null
    : null;
  const twitchNow =
    twitchPlan?.activeTarget
      ? twitchPlan.entries.find((e) => e.campaign.id === twitchPlan.activeTarget!.id) ?? null
      : null;

  const kickReadyDrops = (status?.dropsCampaigns ?? []).reduce(
    (sum, c) => sum + c.rewards.filter((r) => !r.claimed && r.readyToClaim).length,
    0,
  );
  const claimableChallenges = (status?.kickChallenges ?? []).filter((c) => c.status === 'claimable');
  const boxedCount = status?.boxedRewardIds?.length ?? 0;
  const kickReadyCount =
    kickReadyDrops +
    claimableChallenges.length +
    boxedCount +
    (rewardCalcs.watchCase.ready && !rewardCalcs.watchCase.claimed ? 1 : 0);
  const twitchReadyCount = (twitchPlan?.entries ?? []).reduce(
    (sum, e) =>
      sum +
      e.campaign.rewards.filter(
        (r) =>
          !r.claimed &&
          (r.readyToClaim ||
            Math.max(e.campaign.progressMinutes, r.progressMinutes) >= r.requiredMinutes),
      ).length,
    0,
  );

  const soonItems = [
    ...kickPlan.entries
      .filter((e) => e.state === 'upcoming')
      .map((e) => ({ platform: 'kick' as const, entry: e })),
    ...(twitchPlan?.entries ?? [])
      .filter((e) => e.state === 'upcoming')
      .map((e) => ({ platform: 'twitch' as const, entry: e })),
  ]
    .sort((a, b) => (a.entry.startsInMinutes ?? Infinity) - (b.entry.startsInMinutes ?? Infinity))
    .slice(0, 3);

  const recentDrops = state.rewardUnpacks
    .slice()
    .sort((a, b) => Date.parse(b.openedAt) - Date.parse(a.openedAt))
    .slice(0, 4);

  const claimAll = (): void => {
    if (!onDispatch) return;
    if (kickReadyCount > 0 || twitchReadyCount === 0) void onDispatch({ type: 'CLAIM_READY_NOW' });
    if (twitchReadyCount > 0) void onDispatch({ type: 'TWITCH_CLAIM_READY_NOW' });
  };

  const renderNowLine = (
    platform: 'kick' | 'twitch',
    entry: NonNullable<typeof kickNow>,
  ) => {
    const camp = entry.campaign;
    const percent = percentOf(camp.progressMinutes, camp.maxRequiredMinutes);
    return (
      <div key={`${platform}-${camp.id}`} style={{ marginTop: '6px' }}>
        <div className="kd-drop-line">
          <span>
            <span className={`kd-badge kd-mono ${platform === 'kick' ? 'kd-pill-live' : 'kd-pill-muted'}`} style={platform === 'twitch' ? { color: TWITCH_PURPLE } : undefined}>
              {platform === 'kick' ? 'Kick' : 'Twitch'}
            </span>{' '}
            <strong>{camp.name}</strong>
          </span>
          <span className="kd-meta-sm kd-mono">
            {entry.windowRemainingMinutes !== null
              ? `${formatMinutesCompact(entry.neededWatchMinutes)} left • ends in ${formatMinutesCompact(entry.windowRemainingMinutes)}`
              : `${formatMinutesCompact(entry.neededWatchMinutes)} left`}
          </span>
        </div>
        <div className="kd-bar-track" style={{ marginTop: '6px', height: '6px' }}>
          <div
            className="kd-bar-fill"
            style={{ width: `${percent}%`, background: platform === 'kick' ? KICK_THEME.accent : TWITCH_PURPLE }}
          />
        </div>
      </div>
    );
  };

  return (
    <DrillInGroup>
    <div className="kd-stack">
      {/* ---------- Row 1: platform status ---------- */}
      <div className="kd-grid-2">
        <section className={`kd-card kd-platform-card${kickActive ? ' is-active' : ''}`} aria-label="Kick status">
          <div className="kd-card-head" style={{ marginBottom: 0 }}>
            <span className="kd-platform-name" style={{ color: kickActive ? KICK_THEME.accent : undefined }}>
              <span className={kickActive ? 'kd-status-dot is-kick' : 'kd-status-dot'} />
              KICK
            </span>
            <span className={`kd-badge kd-mono ${kickActive ? 'kd-pill-live' : 'kd-pill-muted'}`}>
              {kickActive ? 'Running' : 'Stopped'}
            </span>
          </div>

          <dl className="kd-kv">
            <dt>Channel</dt>
            <dd className="kd-mono">
              {state.keeperRuntime.activeChannelSlug ? (
                <a
                  className="kd-channel-link"
                  href={kickChannelUrl(state.keeperRuntime.activeChannelSlug)}
                  target="_blank"
                  rel={EXTERNAL_LINK_REL}
                  title={`Open #${state.keeperRuntime.activeChannelSlug} on Kick`}
                >
                  {`#${state.keeperRuntime.activeChannelSlug}`}
                </a>
              ) : kickActive ? (
                'Searching…'
              ) : (
                '—'
              )}
            </dd>
            <dt>Level</dt>
            <dd className="kd-mono">
              {state.profileProgress
                ? `Lvl ${metrics.eta.currentLevel} (${Math.round(pct)}%)`
                : 'Not synced'}
            </dd>
            <dt>Session</dt>
            <dd className="kd-mono">
              {status?.activeSession ? `+${status.activeSession.watchMinutesGained}m watched` : '—'}
            </dd>
          </dl>

          <div className="kd-card-foot">
            {onDispatch && (
              <button
                type="button"
                className={kickActive ? 'kd-btn kd-btn-danger' : 'kd-btn kd-btn-primary'}
                onClick={() => void onDispatch({ type: kickActive ? 'KEEPER_STOP' : 'KEEPER_START' })}
              >
                {kickActive ? 'Stop Kick' : 'Start Kick'}
              </button>
            )}
            {kickActive && onOpenLiveFocus && (
              <button type="button" className="kd-btn" onClick={onOpenLiveFocus}>
                Live Focus
              </button>
            )}
            {onNavigateTab && (
              <button
                type="button"
                className="kd-btn"
                title="Kick Settings"
                onClick={() => onNavigateTab('kick-settings')}
              >
                Kick Settings
              </button>
            )}
          </div>
        </section>

        <section
          className={`kd-card kd-platform-card kd-platform-card-twitch${twitchActive ? ' is-active' : ''}`}
          aria-label="Twitch status"
        >
          <div className="kd-card-head" style={{ marginBottom: 0 }}>
            <span className="kd-platform-name" style={{ color: twitchActive ? '#C084FC' : undefined }}>
              <span className={twitchActive ? 'kd-status-dot is-twitch' : 'kd-status-dot'} />
              TWITCH
            </span>
            <span
              className="kd-badge kd-mono kd-pill-muted"
              style={twitchActive ? { color: '#C084FC', borderColor: 'rgba(145, 70, 255, 0.45)' } : undefined}
            >
              {twitchActive ? 'Running' : 'Stopped'}
            </span>
          </div>

          <dl className="kd-kv">
            <dt>Channel</dt>
            <dd className="kd-mono">
              {twitchState?.runtime.activeChannelSlug ? (
                <a
                  className="kd-channel-link kd-channel-link-twitch"
                  href={twitchChannelUrl(twitchState.runtime.activeChannelSlug)}
                  target="_blank"
                  rel={EXTERNAL_LINK_REL}
                  title={`Open #${twitchState.runtime.activeChannelSlug} on Twitch`}
                >
                  {`#${twitchState.runtime.activeChannelSlug}`}
                </a>
              ) : twitchActive ? (
                'Searching…'
              ) : (
                '—'
              )}
            </dd>
            <dt>Account</dt>
            <dd className="kd-mono">
              {twitchState?.runtime.username
                ? `@${twitchState.runtime.username}`
                : twitchSignedIn
                  ? 'Signed in'
                  : 'Not signed in'}
            </dd>
            <dt>Session</dt>
            <dd className="kd-mono">
              {twitchStatus?.activeSession
                ? `+${twitchStatus.activeSession.watchMinutesGained}m • +${twitchStatus.activeSession.channelPointsGained ?? 0} pts`
                : `${twitchState?.runtime.channelPointsClaimedCount ?? 0} chests claimed`}
            </dd>
          </dl>

          <div className="kd-card-foot">
            {onDispatch && (
              <button
                type="button"
                className={twitchActive ? 'kd-btn kd-btn-danger' : 'kd-btn kd-btn-twitch-primary'}
                onClick={() => void onDispatch({ type: twitchActive ? 'TWITCH_STOP' : 'TWITCH_START' })}
              >
                {twitchActive ? 'Stop Twitch' : 'Start Twitch'}
              </button>
            )}
            {twitchActive && onOpenLiveFocus && (
              <button type="button" className="kd-btn" onClick={onOpenLiveFocus}>
                Live Focus
              </button>
            )}
            {(onOpenTwitchSection || onNavigateTab) && (
              <button
                type="button"
                className="kd-btn kd-btn-twitch"
                title="Twitch Settings"
                onClick={() =>
                  onOpenTwitchSection ? onOpenTwitchSection('settings') : onNavigateTab?.('twitch')
                }
              >
                Twitch Settings
              </button>
            )}
          </div>
        </section>
      </div>

      {/* ---------- Row 2: streak & cases + drops radar ---------- */}
      <div className="kd-grid-2">
        <section className="kd-card kd-card-fill" aria-label="Daily streak and cases">
          <div className="kd-card-head">
            <div>
              <div className="kd-eyebrow">Daily Streak &amp; Cases</div>
              <div className="kd-value-lg kd-mono" style={{ color: KICK_THEME.accent }}>
                {`Streak x${state.streakState.currentStreakDays}`}
              </div>
            </div>
            <span className="kd-badge kd-mono">
              {`${state.streakState.freezeCount} freeze${state.streakState.freezeCount === 1 ? '' : 's'}`}
            </span>
          </div>

          <div className="kd-stack" style={{ gap: '10px' }}>
            <div className="kd-subcard kd-row">
              <span className="kd-muted">Daily Reward</span>
              <span
                className="kd-mono"
                style={{
                  color: metrics.streak.streakWarningActive
                    ? KICK_THEME.colors.warning
                    : metrics.streak.dailyClaimedInCurrentCycle
                      ? KICK_THEME.accent
                      : KICK_THEME.colors.text,
                  fontWeight: 600,
                }}
              >
                {`${metrics.streak.dailyClaimedInCurrentCycle ? 'Claimed' : 'Unclaimed'} • resets in ${formatMsCountdown(metrics.streak.msUntilReset)}`}
              </span>
            </div>

            <div className="kd-subcard">
              <div className="kd-row" style={{ marginBottom: '8px' }}>
                <span>{state.streakState.watchCaseName || '3-Hour Watch Case'}</span>
                <span className="kd-mono" style={{ fontWeight: 700, color: KICK_THEME.accent }}>
                  {metrics.caseProgressLabel}
                </span>
              </div>
              <div className="kd-bar-track">
                <div
                  className="kd-bar-fill"
                  style={{ width: `${metrics.casePercent}%`, background: KICK_THEME.accent }}
                />
              </div>
              <div className="kd-row kd-meta-sm kd-mono" style={{ marginTop: '8px' }}>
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

            <div className="kd-subcard">
              <div className="kd-row" style={{ marginBottom: '6px', flexWrap: 'wrap' }}>
                <span className="kd-muted kd-label">Badges &amp; Emotes Watch-Time</span>
                <span className="kd-mono kd-meta-sm" style={{ color: KICK_THEME.accent }}>
                  {`${rewardCalcs.badgeEmoteCounts.activeDropBadgesRemaining} badges • ${rewardCalcs.badgeEmoteCounts.activeDropEmotesRemaining} emotes active`}
                </span>
              </div>
              <div className="kd-row kd-mono kd-meta-sm" style={{ flexWrap: 'wrap' }}>
                <span>
                  {`Daily: ${rewardCalcs.badgeEmoteCounts.dailyBadgesOwned}/${rewardCalcs.badgeEmoteCounts.dailyBadgesTotal} badges • ${rewardCalcs.badgeEmoteCounts.dailyEmotesOwned}/${rewardCalcs.badgeEmoteCounts.dailyEmotesTotal} emotes`}
                </span>
                <span style={{ color: KICK_THEME.colors.text }}>
                  {`Drops Needed: ${formatMinutesCompact(rewardCalcs.dropPlan.totals.totalWatchMinutesNeeded)}`}
                </span>
              </div>
            </div>
          </div>
        </section>

        <section className="kd-card kd-card-fill" aria-label="Drops radar">
          <div className="kd-card-head">
            <div>
              <h2 className="kd-section-title">Event Drops Radar</h2>
              <p className="kd-muted kd-subtext">What&apos;s dropping now, ready, soon, and recently dropped.</p>
            </div>
            {kickNow || twitchNow ? (
              <span className="kd-badge kd-pill-live kd-mono">
                {kickNow?.state === 'waiting_live' ? 'Waiting for Live' : 'Farming Now'}
              </span>
            ) : kickPlan.nextUpcoming ? (
              <span className="kd-badge kd-pill-upcoming kd-mono">
                {`Next in ${formatMinutesCompact(kickPlan.nextUpcoming.startsInMinutes)}`}
              </span>
            ) : (
              <span className="kd-badge kd-pill-muted kd-mono">No Active Drops</span>
            )}
          </div>

          <div className="kd-drop-block">
            <div className="kd-drop-block-head">
              <span className="kd-eyebrow">Dropping Now</span>
            </div>
            {kickNow || twitchNow ? (
              <>
                {kickNow && renderNowLine('kick', kickNow)}
                {twitchNow && renderNowLine('twitch', twitchNow)}
              </>
            ) : (
              <div className="kd-meta">
                Scan Drops or enable Autonomous Drop Farming to schedule badge/emote drops.
              </div>
            )}
          </div>

          <div className="kd-drop-block">
            <div className="kd-drop-block-head">
              <span className="kd-eyebrow">Ready to Claim</span>
              {onDispatch && kickReadyCount + twitchReadyCount > 0 && (
                <button type="button" className="kd-btn kd-btn-sm kd-btn-primary" onClick={claimAll}>
                  {`Claim ${kickReadyCount + twitchReadyCount}`}
                </button>
              )}
            </div>
            {kickReadyCount + twitchReadyCount === 0 ? (
              <div className="kd-meta">Nothing waiting right now.</div>
            ) : (
              <div className="kd-meta kd-mono">
                {[
                  claimableChallenges.length > 0 ? `${claimableChallenges.length} daily/case` : null,
                  boxedCount > 0 ? `${boxedCount} boxed` : null,
                  kickReadyDrops > 0 ? `${kickReadyDrops} Kick drops` : null,
                  rewardCalcs.watchCase.ready && !rewardCalcs.watchCase.claimed ? 'watch case' : null,
                  twitchReadyCount > 0 ? `${twitchReadyCount} Twitch drops` : null,
                ]
                  .filter(Boolean)
                  .join(' • ')}
              </div>
            )}
          </div>

          <div className="kd-drop-block">
            <div className="kd-drop-block-head">
              <span className="kd-eyebrow">Dropping Soon</span>
            </div>
            {soonItems.length === 0 ? (
              <div className="kd-meta">No upcoming campaigns announced.</div>
            ) : (
              soonItems.map(({ platform, entry }) => (
                <div key={`${platform}-${entry.campaign.id}`} className="kd-drop-line">
                  <span>
                    <span className="kd-meta-sm">{platform === 'kick' ? 'Kick · ' : 'Twitch · '}</span>
                    {entry.campaign.name}
                  </span>
                  <span className="kd-badge kd-mono kd-pill-upcoming">
                    {entry.startsInMinutes !== null
                      ? `Starts in ${formatMinutesCompact(entry.startsInMinutes)}`
                      : 'Upcoming'}
                  </span>
                </div>
              ))
            )}
          </div>

          <div className="kd-drop-block">
            <div className="kd-drop-block-head">
              <span className="kd-eyebrow">Recently Dropped</span>
            </div>
            {recentDrops.length === 0 ? (
              <div className="kd-meta">No rewards tracked yet.</div>
            ) : (
              recentDrops.map((r) => (
                <div key={r.id} className="kd-drop-line">
                  <span>
                    <span
                      className="kd-rarity-dot"
                      style={{ background: KICK_THEME.rarityColors[r.rarity] }}
                      aria-hidden="true"
                    />
                    {r.itemName}
                  </span>
                  <span className="kd-meta-sm kd-mono" style={{ color: KICK_THEME.rarityColors[r.rarity] }}>
                    {RARITY_META[r.rarity].label}
                  </span>
                </div>
              ))
            )}
          </div>

          <div className="kd-card-foot">
            <button
              type="button"
              className="kd-btn kd-btn-primary"
              onClick={() => onNavigateTab?.('drops')}
            >
              Open Drops Planner &rarr;
            </button>
            {onNavigateTab && (
              <button type="button" className="kd-btn" onClick={() => onNavigateTab('rewards')}>
                Rewards
              </button>
            )}
            {onOpenTwitchSection && (
              <button type="button" className="kd-btn kd-btn-twitch" onClick={() => onOpenTwitchSection('drops')}>
                Twitch Drops
              </button>
            )}
          </div>
        </section>
      </div>

      {/* ---------- Row 3: profile & level ---------- */}
      <section className="kd-card" aria-label="Profile and level progress">
        <div className="kd-card-head">
          <div>
            <div className="kd-eyebrow">Profile Progress</div>
            <div className="kd-row" style={{ justifyContent: 'flex-start', flexWrap: 'wrap', gap: '8px' }}>
              <strong className="kd-value-lg">
                {state.profileProgress?.username || 'Sync Kick profile'}
              </strong>
              <span className="kd-badge kd-mono" style={confidenceStyle}>
                {`${Math.round(metrics.calibration.effectiveXpPerHour)} XP/hr • ${metrics.calibration.confidence}`}
              </span>
            </div>
          </div>
          <div className="kd-card-actions">
            <div style={{ textAlign: 'right' }}>
              <div className="kd-value-lg kd-mono" style={{ color: KICK_THEME.accent }}>
                {state.profileProgress ? `Lvl ${metrics.eta.currentLevel}` : 'Lvl --'}
              </div>
              <div className="kd-meta-sm kd-mono">
                {state.profileProgress ? `Target Lvl ${metrics.eta.targetLevel}` : 'No profile yet'}
              </div>
            </div>
            {onSyncAccountNow && (
              <button
                type="button"
                className="kd-btn kd-btn-sm"
                disabled={syncBusy}
                onClick={() => runSync(false)}
              >
                {syncBusy ? 'Syncing...' : 'Sync Account & Inventory'}
              </button>
            )}
          </div>
        </div>

        {syncError && (
          <div className="kd-alert" style={{ marginBottom: '10px' }}>
            {syncError}
          </div>
        )}

        <div className="kd-bar-track" style={{ height: '10px', marginBottom: '8px' }}>
          <div className="kd-bar-fill" style={{ width: `${pct}%`, background: KICK_THEME.accent }} />
        </div>

        <div className="kd-row kd-mono" style={{ marginBottom: '14px', flexWrap: 'wrap' }}>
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
            <div className="kd-meta-sm kd-mono">
              {formatDateTimeCompact(metrics.eta.continuousCompletionIso)}
            </div>
          </div>
          <div className="kd-subcard">
            <div className="kd-muted kd-label">{`Paced (${dailyGoalDraft}h/day)`}</div>
            <div className="kd-mono kd-kpi-sm">
              {formatClockTime(metrics.eta.pacedCompletionIso)}
            </div>
            <div className="kd-meta-sm kd-mono">
              {formatDateTimeCompact(metrics.eta.pacedCompletionIso)}
            </div>
          </div>
        </div>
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
        <div className="kd-row" style={{ marginBottom: '12px', flexWrap: 'wrap' }}>
          <div className="kd-meta">Sync your Kick account &amp; historical rewards inventory.</div>
          {onSyncAccountNow && (
            <button
              type="button"
              className="kd-btn kd-btn-primary"
              disabled={syncBusy}
              onClick={() => runSync(true)}
            >
              {syncBusy ? 'Backtracking...' : 'Backtrack & Sync All Data'}
            </button>
          )}
        </div>

        {syncSuccess && (
          <div className="kd-alert kd-alert-success" style={{ marginBottom: '12px' }}>
            {syncSuccess}
          </div>
        )}

        <div className="kd-calc-grid">
          <div className="kd-subcard">
            <div className="kd-muted kd-label">Profile &amp; Level</div>
            <div
              className="kd-mono"
              style={{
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
            <div className="kd-mono" style={{ fontWeight: 700 }}>
              {`${state.rewardUnpacks.length} tracked`}
            </div>
            {status?.accountSync && (
              <div className="kd-meta-sm kd-mono">
                {`${status.accountSync.collectiblesOwnedCount} collectibles • ${status.accountSync.rewardsInventoryCount} rewards`}
              </div>
            )}
          </div>

          <div className="kd-subcard">
            <div className="kd-muted kd-label">Drops Campaigns</div>
            <div className="kd-mono" style={{ fontWeight: 700 }}>
              {`${status?.dropsCampaigns?.length ?? 0} active • ${status?.accountSync?.claimedDropsCount ?? 0} claimed`}
            </div>
          </div>

          <div className="kd-subcard">
            <div className="kd-muted kd-label">Followed Channels</div>
            <div className="kd-mono" style={{ fontWeight: 700 }}>
              {`${status?.accountSync?.followedChannelsCount ?? 0} followed`}
            </div>
          </div>
        </div>

        {status?.accountSync &&
          !status.accountSync.authenticated &&
          !status.hasSavedSessionCookie && (
            <div className="kd-meta" style={{ marginTop: '10px' }}>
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
          <div className="kd-meta">Adjust target level and daily watch goal:</div>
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
              style={{ width: '100%', cursor: 'pointer' }}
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
              <div className="kd-mono kd-meta" style={{ marginTop: '4px' }}>
                {formatDurationHm(projection.pureWatchHours)} active watch
              </div>
              <div className="kd-meta-sm kd-mono" style={{ marginTop: '2px' }}>
                Finish: {formatDateTimeCompact(projection.pureCompletionIso)}
              </div>
            </div>

            <div className="kd-subcard" style={{ borderColor: 'rgba(83, 252, 24, 0.35)' }}>
              <div className="kd-muted kd-label">Effective ETA (with Avg Duplicate Bonuses)</div>
              <div className="kd-mono kd-kpi" style={{ color: KICK_THEME.accent }}>
                {projection.effectiveCalendarDays.toFixed(1)} days
              </div>
              <div className="kd-mono kd-meta" style={{ marginTop: '4px' }}>
                Saved{' '}
                {Math.max(0, projection.pureCalendarDays - projection.effectiveCalendarDays).toFixed(
                  1,
                )}{' '}
                days
              </div>
              <div className="kd-meta-sm kd-mono" style={{ marginTop: '2px' }}>
                Finish: {formatDateTimeCompact(projection.effectiveCompletionIso)}
              </div>
            </div>

            <div className="kd-subcard">
              <div className="kd-muted kd-label">Avg Daily Bonus Saved</div>
              <div className="kd-mono kd-kpi">
                {projection.avgDailyBonusMinutes.toFixed(1)} min/day
              </div>
              <div className="kd-mono kd-meta" style={{ marginTop: '4px' }}>
                Total XP: {Math.round(projection.totalXpNeeded).toLocaleString()}
              </div>
              <div className="kd-meta-sm kd-mono" style={{ marginTop: '2px' }}>
                Rate: {Math.round(metrics.calibration.effectiveXpPerHour)} XP/hr
              </div>
            </div>
          </div>
        )}
      </CollapsibleSection>

      <CollapsibleSection
        title="All-Time Totals"
        subtitle="Everything this app has watched and collected on this account since it was installed, across every session."
        defaultOpen={false}
        summaryRight={
          <span className="kd-badge kd-mono">
            {formatWatchSeconds(lifetime.totalWatchSeconds)} watched
          </span>
        }
      >
        <div className="kd-stat-grid">
          {[
            {
              label: 'Kick Watch Time',
              value: formatWatchSeconds(lifetime.watchSeconds),
              sub: `${lifetime.channelsTracked} channels tracked`,
            },
            {
              label: 'Twitch Watch Time',
              value: formatWatchSeconds(lifetime.twitchWatchSeconds),
              sub: lifetime.twitchWatchSeconds > 0 ? 'credited by the Twitch worker' : 'no Twitch time yet',
            },
            {
              label: 'Watch Sessions',
              value: lifetime.sessionCount.toLocaleString(),
              sub: lifetime.firstTrackedAt
                ? `since ${formatDateTimeCompact(lifetime.firstTrackedAt)}`
                : 'no sessions recorded yet',
            },
            {
              label: 'Rewards Unpacked',
              value: lifetime.rewardsUnpacked.toLocaleString(),
              sub: `${lifetime.collectiblesOwned.toLocaleString()} collectibles in catalog`,
            },
            {
              label: 'Drops Claimed',
              value: lifetime.dropsClaimed.toLocaleString(),
              sub: `${lifetime.challengesClaimed.toLocaleString()} cases auto-claimed`,
            },
            {
              label: 'Levels Gained',
              value: lifetime.levelsGained.toLocaleString(),
              sub:
                lifetime.currentLevel !== null
                  ? `now level ${lifetime.currentLevel}`
                  : 'profile not synced',
            },
          ].map((card) => (
            <div key={card.label} className="kd-stat">
              <div className="kd-muted kd-stat-label">{card.label}</div>
              <div className="kd-stat-value kd-mono">{card.value}</div>
              <div className="kd-muted kd-subtext">{card.sub}</div>
            </div>
          ))}
        </div>

        {lifetime.topChannels.length > 0 && (
          <div className="kd-lifetime-channels">
            <div className="kd-muted kd-subtext">Most-watched channels, all time</div>
            <ol className="kd-lifetime-list">
              {lifetime.topChannels.map((channel) => (
                <li key={channel.slug} className="kd-mono">
                  <span>#{channel.slug}</span>
                  <span className="kd-muted">{formatWatchSeconds(channel.watchSeconds)}</span>
                </li>
              ))}
            </ol>
          </div>
        )}

        {lifetime.xpGained > 0 && (
          <p className="kd-muted kd-subtext">
            {lifetime.xpGained.toLocaleString()} XP earned while the app was running
            {lifetime.lastUpdatedAt
              ? ` • last credited ${formatDateTimeCompact(lifetime.lastUpdatedAt)}`
              : ''}
          </p>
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

        <div className="kd-row kd-meta-sm" style={{ justifyContent: 'flex-end', gap: '16px' }}>
          <span className="kd-row" style={{ gap: '6px' }}>
            <span
              className="kd-rarity-dot"
              style={{ borderRadius: '2px', background: KICK_THEME.accent, margin: 0 }}
            />
            Keeper Watch Time
          </span>
          <span className="kd-row" style={{ gap: '6px' }}>
            <span
              className="kd-rarity-dot"
              style={{ borderRadius: '2px', background: '#3B82F6', margin: 0 }}
            />
            Manual Watch Time
          </span>
        </div>
      </CollapsibleSection>
    </div>
    </DrillInGroup>
  );
}
