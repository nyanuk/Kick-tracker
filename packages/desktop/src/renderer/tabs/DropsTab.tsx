import { useState } from 'react';
import {
  dropCategoryKey,
  formatWatchMinutes,
  isDropCampaignCategoryExcluded,
  type AppState,
  type DropCampaignScheduleEntry,
  type DropRewardCalculation,
  type ItemCategory,
  type KeeperConfig,
} from '@kick-tracker/core';
import type { DesktopRuntimeStatus } from '../../shared/ipc.js';
import { KICK_THEME } from '../theme.js';
import { CollapsibleSection } from '../components/CollapsibleSection.js';
import {
  deriveWatchTimeRewardCalculations,
  formatDateTimeCompact,
  formatMinutesCompact,
  formatSlackLabel,
  type DesktopActionOutcome,
} from '../desktopView.js';

export interface DropsTabProps {
  state: AppState;
  status?: DesktopRuntimeStatus;
  nowMs: number;
  onUpdateKeeperConfig: (patch: Partial<KeeperConfig>) => Promise<DesktopActionOutcome>;
  onScanDrops?: () => Promise<DesktopActionOutcome>;
  onClaimReadyNow?: () => Promise<DesktopActionOutcome>;
}

const MS_PER_MINUTE = 60_000;

// Inline styles keep this tab self-contained against the shared stylesheet.
const CALC_CELL_STYLE = {
  background: KICK_THEME.bg,
  border: `1px solid ${KICK_THEME.border}`,
  borderRadius: '8px',
  padding: '8px 10px',
  minWidth: 0,
} as const;
const CALC_VALUE_STYLE = {
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  fontVariantNumeric: 'tabular-nums',
  fontSize: '13px',
  fontWeight: 700,
  marginTop: '2px',
} as const;
const CALC_SUB_STYLE = { fontSize: '11px', color: KICK_THEME.mutedText, marginTop: '2px' } as const;

function stepBadgeStyle(active: boolean) {
  return {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    minWidth: '26px',
    height: '26px',
    padding: '0 7px',
    borderRadius: '8px',
    fontSize: '12px',
    fontWeight: 800,
    flexShrink: 0,
    background: active ? KICK_THEME.accent : KICK_THEME.bg,
    border: `1px solid ${active ? KICK_THEME.accent : KICK_THEME.border}`,
    color: active ? KICK_THEME.bg : KICK_THEME.mutedText,
  } as const;
}
const FLASH_WINDOW_MINUTES = 24 * 60;
const TIGHT_BUFFER_MINUTES = 12 * 60;
const COMPACT_BTN_STYLE = { padding: '4px 8px', fontSize: '11px' } as const;
const ARROW_BTN_STYLE = { padding: '4px 7px', fontSize: '11px', lineHeight: 1 } as const;

type QueueFilter = 'all' | 'active' | 'skipped';

export interface DropQueueStateLabel {
  label: string;
  pillClass: string;
}

/**
 * Map a scheduled drop entry to its queue label (`#1 Farming Now`, `#2 Up Next`, ...).
 */
export function describeDropQueueState(
  entry: DropCampaignScheduleEntry,
  position: number = entry.queueOrder ?? 1,
): DropQueueStateLabel {
  switch (entry.state) {
    case 'farming':
      return { label: `#${position} Farming Now`, pillClass: 'kd-pill-live' };
    case 'queued':
      return {
        label: position === 2 ? `#${position} Up Next` : `#${position} Queued`,
        pillClass: 'kd-pill-muted',
      };
    case 'waiting_live':
      return { label: 'Waiting for Live', pillClass: 'kd-pill-tight' };
    case 'partial':
      return { label: 'Partial Only', pillClass: 'kd-pill-tight' };
    case 'impossible':
      return { label: "Won't Fit", pillClass: 'kd-pill-danger' };
    case 'excluded':
      return { label: 'Skipped', pillClass: 'kd-pill-muted' };
    case 'upcoming':
      return { label: 'Upcoming', pillClass: 'kd-pill-upcoming' };
    case 'completed':
    default:
      return { label: 'Completed', pillClass: 'kd-pill-live' };
  }
}

/**
 * Minutes left between the planned finish (after everything queued ahead of it)
 * and the campaign deadline. Falls back to the planner's raw slack.
 */
export function computeScheduledBufferMinutes(entry: DropCampaignScheduleEntry): number | null {
  const endsMs = entry.campaign.endsAt ? Date.parse(entry.campaign.endsAt) : NaN;
  const finishMs = entry.scheduledFinishIso ? Date.parse(entry.scheduledFinishIso) : NaN;
  if (Number.isFinite(endsMs) && Number.isFinite(finishMs)) {
    return Math.round((endsMs - finishMs) / MS_PER_MINUTE);
  }
  return entry.slackMinutes;
}

function slackPillClass(slack: number | null): string {
  if (slack === null) return 'kd-pill-muted';
  if (slack < 0) return 'kd-pill-urgent';
  if (slack <= TIGHT_BUFFER_MINUTES) return 'kd-pill-tight';
  return 'kd-pill-live';
}

function formatCategoryLabel(category: ItemCategory | undefined): string {
  switch (category) {
    case 'badge':
      return 'Badge';
    case 'emote':
      return 'Emote';
    case 'collectible':
      return 'Collectible';
    case 'prize':
      return 'Prize';
    case 'xp':
      return 'XP';
    default:
      return 'Reward';
  }
}

function describeLiveAvailability(entry: DropCampaignScheduleEntry): {
  label: string;
  pillClass: string;
} {
  if (entry.hasLiveEligibleChannel === true) {
    const top = entry.recommendedChannelSlug ?? entry.liveEligibleChannels[0]?.slug ?? '?';
    return {
      label: `${entry.liveEligibleChannels.length} live (top: #${top})`,
      pillClass: 'kd-pill-live',
    };
  }
  if (entry.hasLiveEligibleChannel === false) {
    return { label: 'No Live Channel', pillClass: 'kd-pill-danger' };
  }
  return { label: 'Live status unknown', pillClass: 'kd-pill-muted' };
}

function RewardTierPills({
  calculations,
  upcoming,
}: {
  calculations: DropRewardCalculation[];
  upcoming?: boolean;
}) {
  if (calculations.length === 0) return null;
  return (
    <div className="kd-row" style={{ justifyContent: 'flex-start', flexWrap: 'wrap', gap: '6px' }}>
      {calculations.map((calc) => {
        const { reward } = calc;
        const category = formatCategoryLabel(reward.itemCategory);
        let detail: string;
        let pillClass: string;
        if (reward.claimed) {
          detail = 'Claimed ✓';
          pillClass = 'kd-pill-live';
        } else if (calc.remainingMinutes === 0 || reward.readyToClaim) {
          detail = 'Ready to Claim';
          pillClass = 'kd-pill-live';
        } else if (!calc.achievableBeforeEnd) {
          detail = `${formatMinutesCompact(calc.remainingMinutes)} left • Won't make it`;
          pillClass = 'kd-pill-danger';
        } else {
          detail = `${formatMinutesCompact(calc.remainingMinutes)} left • ETA ${formatDateTimeCompact(calc.etaFinishIso)}`;
          pillClass =
            calc.slackMinutes !== null && calc.slackMinutes <= TIGHT_BUFFER_MINUTES
              ? 'kd-pill-tight'
              : upcoming
                ? 'kd-pill-upcoming'
                : 'kd-pill-muted';
        }
        return (
          <span
            key={reward.id}
            className={`kd-badge kd-mono ${pillClass}`}
            style={{ fontSize: '10px' }}
            title={`${reward.name}: ${Math.round(calc.percentComplete)}% complete`}
          >
            {`[${category}] ${reward.name} (${formatWatchMinutes(reward.requiredMinutes)}) — ${detail}`}
          </span>
        );
      })}
    </div>
  );
}

function CalcCell({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div style={CALC_CELL_STYLE}>
      <div className="kd-muted kd-label">{label}</div>
      <div style={CALC_VALUE_STYLE}>{value}</div>
      {sub && <div style={CALC_SUB_STYLE}>{sub}</div>}
    </div>
  );
}

export function DropsTab({
  state,
  status,
  nowMs,
  onUpdateKeeperConfig,
  onScanDrops,
  onClaimReadyNow,
}: DropsTabProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [queueFilter, setQueueFilter] = useState<QueueFilter>('all');

  const calcs = deriveWatchTimeRewardCalculations(state, status, nowMs);
  const plan = calcs.dropPlan;
  const { totals } = plan;
  const config = state.keeperConfig;

  const queueEntries = plan.entries.filter(
    (e) =>
      e.state === 'farming' ||
      e.state === 'queued' ||
      e.state === 'waiting_live' ||
      e.state === 'partial' ||
      e.state === 'impossible' ||
      (e.state === 'excluded' && e.campaign.status !== 'upcoming'),
  );
  const upcomingEntries = plan.entries.filter(
    (e) => e.state === 'upcoming' || (e.state === 'excluded' && e.campaign.status === 'upcoming'),
  );
  const completedEntries = plan.entries.filter((e) => e.state === 'completed');
  const scheduledEntries = queueEntries.filter((e) => e.queueOrder !== null);
  const skippedQueueCount = queueEntries.filter((e) => e.state === 'excluded').length;
  const visibleQueueEntries =
    queueFilter === 'active'
      ? queueEntries.filter((e) => e.state !== 'excluded')
      : queueFilter === 'skipped'
        ? queueEntries.filter((e) => e.state === 'excluded')
        : queueEntries;

  // Priority list, pruned to campaigns we still know about so badge numbers stay contiguous.
  const knownCampaignIds = new Set(plan.entries.map((e) => e.campaign.id));
  const priorityIds = Array.from(new Set(config.dropsPriorityCampaignIds ?? [])).filter((id) =>
    knownCampaignIds.has(id),
  );
  const excludedCategories = config.dropsExcludedCategories ?? [];

  const targetEntry =
    plan.activeTarget !== null
      ? (plan.entries.find((e) => e.campaign.id === plan.activeTarget?.id) ?? null)
      : null;

  const scheduledBuffers = scheduledEntries
    .map((e) => computeScheduledBufferMinutes(e))
    .filter((v): v is number => v !== null);
  const tightestBuffer = scheduledBuffers.length > 0 ? Math.min(...scheduledBuffers) : null;
  const hasConflict =
    !totals.allActiveCanFinishInTime || queueEntries.some((e) => e.state === 'impossible');
  const hasTight =
    !hasConflict &&
    ((tightestBuffer !== null && tightestBuffer <= TIGHT_BUFFER_MINUTES) ||
      scheduledEntries.some((e) => e.isShortWindow));
  const feasibility = totals.activeCount === 0
    ? { label: 'No Active Drops', pillClass: 'kd-pill-muted' }
    : hasConflict
      ? { label: 'Deadline Conflict', pillClass: 'kd-pill-urgent' }
      : hasTight
        ? { label: 'Tight Window', pillClass: 'kd-pill-tight' }
        : { label: 'All Drops Fit', pillClass: 'kd-pill-live' };

  const nextUpcoming = plan.nextUpcoming;

  const persist = async (patch: Partial<KeeperConfig>): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const res = await onUpdateKeeperConfig(patch);
      if (!res.ok) setError(res.error);
    } finally {
      setBusy(false);
    }
  };

  const readyRewardsCount = plan.entries.reduce(
    (sum, e) =>
      sum +
      e.campaign.rewards.filter(
        (r) =>
          !r.claimed &&
          (r.readyToClaim || Math.max(e.campaign.progressMinutes, r.progressMinutes) >= r.requiredMinutes),
      ).length,
    0,
  );

  const handleClaimReady = async (): Promise<void> => {
    if (!onClaimReadyNow) return;
    setBusy(true);
    setError(null);
    try {
      const res = await onClaimReadyNow();
      if (!res.ok) setError(res.error);
    } finally {
      setBusy(false);
    }
  };

  const handleScan = async (): Promise<void> => {
    if (!onScanDrops) return;
    setBusy(true);
    setError(null);
    try {
      const res = await onScanDrops();
      if (!res.ok) setError(res.error);
    } finally {
      setBusy(false);
    }
  };

  const toggleSkip = (campaignId: string): void => {
    const current = config.dropsExcludedCampaignIds ?? [];
    const exists = current.includes(campaignId);
    void persist({
      dropsExcludedCampaignIds: exists
        ? current.filter((id) => id !== campaignId)
        : [...current, campaignId],
      dropsPinnedCampaignId:
        !exists && config.dropsPinnedCampaignId === campaignId
          ? null
          : config.dropsPinnedCampaignId,
    });
  };

  const togglePin = (campaignId: string): void => {
    const isPinned = config.dropsPinnedCampaignId === campaignId;
    void persist({
      dropsPinnedCampaignId: isPinned ? null : campaignId,
      autoDropsEnabled: true,
    });
  };

  // ↑: add to the end of the priority list, or move one step up.
  const movePriorityUp = (campaignId: string): void => {
    const idx = priorityIds.indexOf(campaignId);
    if (idx === 0) return;
    const next = [...priorityIds];
    if (idx < 0) {
      next.push(campaignId);
    } else {
      [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
    }
    void persist({ dropsPriorityCampaignIds: next });
  };

  // ↓: move one step down, or drop off the list when already last.
  const movePriorityDown = (campaignId: string): void => {
    const idx = priorityIds.indexOf(campaignId);
    if (idx < 0) return;
    const next = [...priorityIds];
    if (idx === next.length - 1) {
      next.splice(idx, 1);
    } else {
      [next[idx], next[idx + 1]] = [next[idx + 1], next[idx]];
    }
    void persist({ dropsPriorityCampaignIds: next });
  };

  const toggleSkipGame = (entry: DropCampaignScheduleEntry): void => {
    const camp = entry.campaign;
    const campKeys = new Set(
      [dropCategoryKey(camp.categorySlug), dropCategoryKey(camp.categoryName)].filter(Boolean),
    );
    if (campKeys.size === 0) return;
    if (isDropCampaignCategoryExcluded(camp, excludedCategories)) {
      void persist({
        dropsExcludedCategories: excludedCategories.filter((c) => !campKeys.has(dropCategoryKey(c))),
      });
      return;
    }
    const pinnedEntry = config.dropsPinnedCampaignId
      ? plan.entries.find((e) => e.campaign.id === config.dropsPinnedCampaignId)
      : undefined;
    const pinnedInGame =
      pinnedEntry !== undefined &&
      [dropCategoryKey(pinnedEntry.campaign.categorySlug), dropCategoryKey(pinnedEntry.campaign.categoryName)]
        .some((k) => k !== '' && campKeys.has(k));
    void persist({
      dropsExcludedCategories: [...excludedCategories, camp.categorySlug || camp.categoryName],
      ...(pinnedInGame ? { dropsPinnedCampaignId: null } : {}),
    });
  };

  const removeExcludedCategory = (category: string): void => {
    const key = dropCategoryKey(category);
    void persist({
      dropsExcludedCategories: excludedCategories.filter((c) => dropCategoryKey(c) !== key),
    });
  };

  // Friendly label for an excluded category: the matching campaign's display name when known.
  const describeExcludedCategory = (category: string): string => {
    const key = dropCategoryKey(category);
    const match = plan.entries.find(
      (e) =>
        dropCategoryKey(e.campaign.categorySlug) === key ||
        dropCategoryKey(e.campaign.categoryName) === key,
    );
    return match?.campaign.categoryName || category;
  };

  const renderActions = (entry: DropCampaignScheduleEntry) => {
    const id = entry.campaign.id;
    const isPinned = config.dropsPinnedCampaignId === id;
    const isExcluded = (config.dropsExcludedCampaignIds ?? []).includes(id);
    const isGameExcluded = isDropCampaignCategoryExcluded(entry.campaign, excludedCategories);
    const hasGame = Boolean(entry.campaign.categorySlug || entry.campaign.categoryName);
    const gameLabel = entry.campaign.categoryName || entry.campaign.categorySlug;
    const priorityIdx = priorityIds.indexOf(id);
    const inPriority = priorityIdx >= 0;
    const isLastPriority = inPriority && priorityIdx === priorityIds.length - 1;
    return (
      <div className="kd-row kd-drop-actions">
        {inPriority && (
          <span
            className="kd-badge kd-mono kd-prio-badge"
            title="Farmed in this order right after the pinned drop"
          >
            {`Priority #${priorityIdx + 1}`}
          </span>
        )}
        <div className="kd-prio-arrows" role="group" aria-label="Priority order">
          <button
            type="button"
            className="kd-btn"
            style={ARROW_BTN_STYLE}
            disabled={busy || priorityIdx === 0}
            title={inPriority ? 'Move up in priority' : 'Add to priority list'}
            aria-label={inPriority ? 'Move up in priority' : 'Add to priority list'}
            onClick={() => movePriorityUp(id)}
          >
            ↑
          </button>
          <button
            type="button"
            className="kd-btn"
            style={ARROW_BTN_STYLE}
            disabled={busy || !inPriority}
            title={isLastPriority ? 'Remove from priority list' : 'Move down in priority'}
            aria-label={isLastPriority ? 'Remove from priority list' : 'Move down in priority'}
            onClick={() => movePriorityDown(id)}
          >
            ↓
          </button>
        </div>
        <button
          type="button"
          className={isPinned ? 'kd-btn kd-btn-primary' : 'kd-btn'}
          style={COMPACT_BTN_STYLE}
          disabled={busy || isExcluded || isGameExcluded || entry.campaign.status === 'upcoming'}
          onClick={() => togglePin(id)}
        >
          {isPinned ? 'Pinned' : 'Pin'}
        </button>
        <button
          type="button"
          className="kd-btn"
          style={COMPACT_BTN_STYLE}
          disabled={busy}
          onClick={() => toggleSkip(id)}
        >
          {isExcluded ? 'Include' : 'Skip'}
        </button>
        <button
          type="button"
          className={isGameExcluded ? 'kd-btn kd-game-btn is-excluded' : 'kd-btn kd-game-btn'}
          style={COMPACT_BTN_STYLE}
          disabled={busy || !hasGame}
          title={
            isGameExcluded
              ? `Include every ${gameLabel} drop again`
              : `Skip every ${gameLabel} drop`
          }
          onClick={() => toggleSkipGame(entry)}
        >
          {isGameExcluded ? 'Include Game' : 'Skip Game'}
        </button>
      </div>
    );
  };

  return (
    <div className="kd-stack">
      {error && <div className="kd-alert">{error}</div>}

      <section
        className="kd-card"
        style={{ background: KICK_THEME.card, borderColor: KICK_THEME.border }}
      >
        <div className="kd-row" style={{ flexWrap: 'wrap', gap: '10px', marginBottom: '12px' }}>
          <div>
            <h2 className="kd-section-title">Optimal Event Drops Scheduler</h2>
            <p className="kd-muted kd-subtext">
              Earliest-deadline-first schedule across every active &amp; upcoming Kick Drop, with
              live-channel checks and per-reward watch-time ETAs.
            </p>
          </div>
          <div className="kd-row" style={{ gap: '8px', flexWrap: 'wrap' }}>
            <span className="kd-muted kd-mono" style={{ fontSize: '11px' }}>
              {status?.dropsLastScannedAt
                ? `Last scanned ${formatDateTimeCompact(status.dropsLastScannedAt)}`
                : 'Not scanned yet'}
            </span>
            {onClaimReadyNow && readyRewardsCount > 0 && (
              <button
                type="button"
                className="kd-btn"
                disabled={busy}
                onClick={() => void handleClaimReady()}
              >
                {`Claim Ready Drops (${readyRewardsCount})`}
              </button>
            )}
            <button
              type="button"
              className="kd-btn kd-btn-primary"
              disabled={busy || !onScanDrops}
              onClick={() => void handleScan()}
            >
              Scan Drops Now
            </button>
          </div>
        </div>

        <div className="kd-grid-2">
          <label className="kd-toggle-row">
            <div>
              <div style={{ fontWeight: 600 }}>Autonomous Drop Farming</div>
              <div className="kd-muted" style={{ fontSize: '11px' }}>
                Follow the optimized queue below and switch channels automatically
              </div>
            </div>
            <input
              type="checkbox"
              checked={config.autoDropsEnabled}
              disabled={busy}
              onChange={(e) => void persist({ autoDropsEnabled: e.target.checked })}
            />
          </label>
          <label className="kd-toggle-row">
            <div>
              <div style={{ fontWeight: 600 }}>Auto-Claim Completed Drops</div>
              <div className="kd-muted" style={{ fontSize: '11px' }}>
                Claim drop rewards as soon as their watch time is reached
              </div>
            </div>
            <input
              type="checkbox"
              checked={config.autoClaimDropsEnabled}
              disabled={busy}
              onChange={(e) => void persist({ autoClaimDropsEnabled: e.target.checked })}
            />
          </label>
        </div>
      </section>

      <CollapsibleSection
        title="Stream Hopping & Matching Rules"
        subtitle="How the worker picks and leaves channels while farming drops."
        defaultOpen={false}
        summaryRight={
          <>
            <span className={`kd-badge kd-mono ${config.hopOnCategoryMismatch ? 'kd-pill-live' : 'kd-pill-muted'}`}>
              Category Hop {config.hopOnCategoryMismatch ? 'ON' : 'OFF'}
            </span>
            <span className={`kd-badge kd-mono ${config.prefer247InCategory ? 'kd-pill-live' : 'kd-pill-muted'}`}>
              24/7 {config.prefer247InCategory ? 'ON' : 'OFF'}
            </span>
          </>
        }
      >
        <div className="kd-grid-3">
          <label className="kd-toggle-row">
            <div>
              <div style={{ fontWeight: 600 }}>Hop on Category Switch</div>
              <div className="kd-muted" style={{ fontSize: '11px' }}>
                Switch streams immediately if channel leaves the drop category
              </div>
            </div>
            <input
              type="checkbox"
              checked={config.hopOnCategoryMismatch}
              disabled={busy}
              onChange={(e) => void persist({ hopOnCategoryMismatch: e.target.checked })}
            />
          </label>
          <label className="kd-toggle-row">
            <div>
              <div style={{ fontWeight: 600 }}>Hop on Stream Refresh / Stall</div>
              <div className="kd-muted" style={{ fontSize: '11px' }}>
                Auto-reload restarts and hop if a stream stays stalled
              </div>
            </div>
            <input
              type="checkbox"
              checked={config.hopOnStreamRefresh}
              disabled={busy}
              onChange={(e) => void persist({ hopOnStreamRefresh: e.target.checked })}
            />
          </label>
          <label className="kd-toggle-row">
            <div>
              <div style={{ fontWeight: 600 }}>Prefer 24/7 Streams</div>
              <div className="kd-muted" style={{ fontSize: '11px' }}>
                Rank always-on / marathon streams first among eligible channels
              </div>
            </div>
            <input
              type="checkbox"
              checked={config.prefer247InCategory}
              disabled={busy}
              onChange={(e) => void persist({ prefer247InCategory: e.target.checked })}
            />
          </label>
        </div>
      </CollapsibleSection>

      <div className="kd-grid-4">
        <section className="kd-card" style={{ background: KICK_THEME.card, borderColor: KICK_THEME.border }}>
          <div className="kd-muted kd-label">Current Target</div>
          {targetEntry ? (
            <>
              <div className="kd-kpi-sm" style={{ color: KICK_THEME.accent }}>
                {targetEntry.campaign.name}
              </div>
              <div className="kd-row" style={{ justifyContent: 'flex-start', gap: '6px', flexWrap: 'wrap', marginTop: '6px' }}>
                <span className={`kd-badge kd-mono ${describeLiveAvailability(targetEntry).pillClass}`}>
                  {targetEntry.state === 'waiting_live'
                    ? 'Waiting for Live'
                    : describeLiveAvailability(targetEntry).label}
                </span>
              </div>
              <div className="kd-mono" style={CALC_SUB_STYLE}>
                Finish ETA {formatDateTimeCompact(targetEntry.scheduledFinishIso)}
              </div>
            </>
          ) : (
            <>
              <div className="kd-kpi-sm kd-muted">No active target</div>
              <div style={CALC_SUB_STYLE}>Scan drops to build a schedule</div>
            </>
          )}
        </section>

        <section className="kd-card" style={{ background: KICK_THEME.card, borderColor: KICK_THEME.border }}>
          <div className="kd-muted kd-label">Active Watch Time Needed</div>
          <div className="kd-kpi-sm kd-mono">{formatWatchMinutes(totals.totalWatchMinutesNeeded)}</div>
          <div className="kd-mono" style={CALC_SUB_STYLE}>
            {`${totals.activeBadgesRemaining} badges • ${totals.activeEmotesRemaining} emotes${
              totals.activeOtherRemaining > 0 ? ` • ${totals.activeOtherRemaining} other` : ''
            } remaining`}
          </div>
          <div className="kd-mono" style={CALC_SUB_STYLE}>
            Est. All Done {formatDateTimeCompact(totals.estimatedAllDoneIso)}
          </div>
        </section>

        <section className="kd-card" style={{ background: KICK_THEME.card, borderColor: KICK_THEME.border }}>
          <div className="kd-muted kd-label">Schedule Feasibility</div>
          <div style={{ marginTop: '6px' }}>
            <span className={`kd-badge kd-mono ${feasibility.pillClass}`}>{feasibility.label}</span>
          </div>
          <div className="kd-mono" style={{ ...CALC_SUB_STYLE, marginTop: '6px' }}>
            Tightest: {formatSlackLabel(tightestBuffer)}
          </div>
          <div className="kd-mono" style={CALC_SUB_STYLE}>
            {totals.activeCount} active • {plan.waitingForLive.length} waiting for live
          </div>
        </section>

        <section className="kd-card" style={{ background: KICK_THEME.card, borderColor: KICK_THEME.border }}>
          <div className="kd-muted kd-label">Upcoming Drops</div>
          <div className="kd-kpi-sm kd-mono">{totals.upcomingCount}</div>
          {nextUpcoming ? (
            <>
              <div className="kd-mono" style={CALC_SUB_STYLE}>
                {`Next: ${nextUpcoming.campaign.name} • Starts in ${formatMinutesCompact(nextUpcoming.startsInMinutes)}`}
              </div>
              <div className="kd-mono" style={CALC_SUB_STYLE}>
                Window {formatMinutesCompact(nextUpcoming.windowTotalMinutes)} •{' '}
                {formatWatchMinutes(totals.upcomingWatchMinutesNeeded)} watch queued
              </div>
            </>
          ) : (
            <div style={CALC_SUB_STYLE}>No upcoming drops announced</div>
          )}
        </section>
      </div>

      <section className="kd-card" style={{ background: KICK_THEME.card, borderColor: KICK_THEME.border }}>
        <div className="kd-row" style={{ marginBottom: '12px', flexWrap: 'wrap' }}>
          <div>
            <h2 className="kd-section-title">Optimized Active Drops Queue</h2>
            <p className="kd-muted kd-subtext">
              Ordered by deadline (EDF) with Moore-Hodgson overflow handling — short flash drops
              go first, drops that can&apos;t finish are pushed back.
            </p>
          </div>
          <span className="kd-badge kd-mono">{queueEntries.length} in queue</span>
        </div>

        {queueEntries.length > 0 && (
          <div className="kd-queue-toolbar">
            <div className="kd-filter-bar" role="tablist" aria-label="Queue filter">
              {(
                [
                  ['all', 'All'],
                  ['active', 'Active'],
                  ['skipped', `Skipped (${skippedQueueCount})`],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  role="tab"
                  aria-selected={queueFilter === value}
                  className={`kd-filter-btn${queueFilter === value ? ' is-active' : ''}`}
                  onClick={() => setQueueFilter(value)}
                >
                  {label}
                </button>
              ))}
            </div>
            {priorityIds.length > 0 && (
              <span className="kd-muted kd-mono" style={{ fontSize: '11px' }}>
                {`${priorityIds.length} prioritized`}
              </span>
            )}
          </div>
        )}

        {excludedCategories.length > 0 && (
          <div className="kd-excluded-games">
            <span className="kd-muted kd-label">Excluded Games</span>
            {excludedCategories.map((category) => {
              const label = describeExcludedCategory(category);
              return (
                <button
                  key={category}
                  type="button"
                  className="kd-game-pill"
                  disabled={busy}
                  title={`Include ${label} drops again`}
                  aria-label={`Include ${label} drops again`}
                  onClick={() => removeExcludedCategory(category)}
                >
                  <span>{label}</span>
                  <span className="kd-game-pill-x" aria-hidden="true">
                    ×
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {queueEntries.length === 0 ? (
          <div className="kd-empty">
            No active Drop campaigns right now. Click <strong>Scan Drops Now</strong> (sign in to
            include your personal progress).
          </div>
        ) : visibleQueueEntries.length === 0 ? (
          <div className="kd-empty">
            {queueFilter === 'skipped'
              ? 'No skipped campaigns.'
              : 'Every active campaign is skipped.'}
          </div>
        ) : (
          <div className="kd-stack" style={{ gap: '8px' }}>
            {visibleQueueEntries.map((entry, idx) => {
              const position = entry.queueOrder ?? idx + 1;
              const camp = entry.campaign;
              const stateLabel = describeDropQueueState(entry, position);
              const live = describeLiveAvailability(entry);
              const buffer = entry.queueOrder !== null ? computeScheduledBufferMinutes(entry) : entry.slackMinutes;
              const pct =
                camp.maxRequiredMinutes > 0
                  ? Math.min(100, Math.round((camp.progressMinutes / camp.maxRequiredMinutes) * 100))
                  : 0;
              const isActive = entry.state === 'farming';
              return (
                <details
                  key={camp.id}
                  className={`kd-subcard kd-disclosure kd-queue-card${isActive ? ' is-active' : ''}`}
                  open={isActive}
                  style={{ opacity: entry.state === 'excluded' ? 0.6 : 1 }}
                >
                  <summary className="kd-disclosure-summary kd-queue-summary">
                    <div className="kd-queue-head">
                      <div className="kd-queue-title">
                        <span style={stepBadgeStyle(isActive)}>#{position}</span>
                        <strong className="kd-queue-name">{camp.name}</strong>
                        <span className={`kd-badge kd-mono ${stateLabel.pillClass}`}>{stateLabel.label}</span>
                      </div>
                      <div
                        className="kd-queue-actions"
                        onClick={(e) => {
                          // Keep Pin/Skip clicks from toggling the <details>.
                          e.preventDefault();
                          e.stopPropagation();
                        }}
                      >
                        {renderActions(entry)}
                      </div>
                      <span className="kd-disclosure-chevron" aria-hidden="true">
                        ▾
                      </span>
                    </div>

                    <div className="kd-queue-meta">
                      <span className="kd-badge">{camp.categoryName}</span>
                      {entry.isShortWindow && (
                        <span className="kd-badge kd-mono kd-pill-urgent">Flash Window</span>
                      )}
                      <span className={`kd-badge kd-mono ${live.pillClass}`}>{live.label}</span>
                    </div>

                    <div className="kd-queue-stats kd-mono">
                      <span>{`${formatWatchMinutes(entry.neededWatchMinutes)} needed`}</span>
                      <span className="kd-queue-dot">·</span>
                      <span>
                        {entry.windowRemainingMinutes !== null
                          ? `ends in ${formatMinutesCompact(entry.windowRemainingMinutes)}`
                          : 'no end date'}
                      </span>
                      <span className="kd-queue-dot">·</span>
                      <span className={`kd-badge kd-mono ${slackPillClass(buffer)}`}>
                        {formatSlackLabel(buffer)}
                      </span>
                      <span className="kd-queue-progress-text">
                        {formatWatchMinutes(camp.progressMinutes)} / {formatWatchMinutes(camp.maxRequiredMinutes)} ({pct}%)
                      </span>
                    </div>
                    <div className="kd-bar-track">
                      <div className="kd-bar-fill" style={{ width: `${pct}%`, background: KICK_THEME.accent }} />
                    </div>
                  </summary>

                  <div className="kd-disclosure-body kd-queue-body">
                    <div className="kd-calc-grid" style={{ marginBottom: '8px' }}>
                      <CalcCell
                        label="Watch Needed"
                        value={formatWatchMinutes(entry.neededWatchMinutes)}
                        sub={
                          entry.state === 'partial'
                            ? `${formatWatchMinutes(entry.achievableWatchMinutes)} achievable • ${entry.achievableRewardsCount}/${entry.unclaimedRewardsCount} tiers`
                            : `${entry.unclaimedRewardsCount} tier${entry.unclaimedRewardsCount === 1 ? '' : 's'} unclaimed`
                        }
                      />
                      <CalcCell
                        label="Window Left"
                        value={
                          entry.windowRemainingMinutes !== null
                            ? `Ends in ${formatMinutesCompact(entry.windowRemainingMinutes)}`
                            : 'No end date'
                        }
                        sub={
                          entry.windowTotalMinutes !== null
                            ? `${formatMinutesCompact(entry.windowTotalMinutes)} total window`
                            : undefined
                        }
                      />
                      <div style={CALC_CELL_STYLE}>
                        <div className="kd-muted kd-label">Slack / Buffer</div>
                        <div style={{ marginTop: '3px' }}>
                          <span className={`kd-badge kd-mono ${slackPillClass(buffer)}`}>
                            {formatSlackLabel(buffer)}
                          </span>
                        </div>
                      </div>
                      <CalcCell
                        label="Planned Window"
                        value={
                          entry.scheduledStartIso
                            ? `${formatDateTimeCompact(entry.scheduledStartIso)} → ${formatDateTimeCompact(entry.scheduledFinishIso)}`
                            : 'Not scheduled'
                        }
                        sub={entry.willCompleteAllInQueue ? 'Completes all tiers' : undefined}
                      />
                    </div>

                    <RewardTierPills calculations={entry.rewardCalculations} />
                  </div>
                </details>
              );
            })}
          </div>
        )}
      </section>

      <section className="kd-card" style={{ background: KICK_THEME.card, borderColor: KICK_THEME.border }}>
        <div className="kd-row" style={{ marginBottom: '12px', flexWrap: 'wrap' }}>
          <div>
            <h2 className="kd-section-title">{`Upcoming Drops Watchlist (${upcomingEntries.length})`}</h2>
            <p className="kd-muted kd-subtext">
              Announced drops with countdowns, window length, and a live-channel pre-check so the
              worker can switch the moment they start.
            </p>
          </div>
          <span className="kd-badge kd-mono kd-pill-upcoming">{upcomingEntries.length} upcoming</span>
        </div>

        {upcomingEntries.length === 0 ? (
          <div className="kd-empty">No upcoming drops announced yet.</div>
        ) : (
          <div className="kd-grid-2">
            {upcomingEntries.map((entry) => {
              const camp = entry.campaign;
              const live = describeLiveAvailability(entry);
              const isFlash =
                entry.windowTotalMinutes !== null && entry.windowTotalMinutes <= FLASH_WINDOW_MINUTES;
              return (
                <div
                  key={camp.id}
                  className="kd-subcard"
                  style={{ opacity: entry.state === 'excluded' ? 0.6 : 1 }}
                >
                  <div className="kd-row" style={{ flexWrap: 'wrap', gap: '8px', marginBottom: '8px' }}>
                    <div className="kd-row" style={{ gap: '6px', flexWrap: 'wrap', justifyContent: 'flex-start' }}>
                      <strong>{camp.name}</strong>
                      <span className="kd-badge">{camp.categoryName}</span>
                      <span className="kd-badge kd-mono kd-pill-upcoming">
                        {`Starts in ${formatMinutesCompact(entry.startsInMinutes)}`}
                      </span>
                      {isFlash && <span className="kd-badge kd-mono kd-pill-urgent">Flash Event</span>}
                      {entry.state === 'excluded' && (
                        <span className="kd-badge kd-mono kd-pill-muted">Skipped</span>
                      )}
                    </div>
                    {renderActions(entry)}
                  </div>

                  <div className="kd-calc-grid" style={{ marginBottom: '8px' }}>
                    <CalcCell label="Starts" value={formatDateTimeCompact(camp.startsAt)} />
                    <CalcCell
                      label="Window"
                      value={formatMinutesCompact(entry.windowTotalMinutes)}
                      sub={camp.endsAt ? `Ends ${formatDateTimeCompact(camp.endsAt)}` : 'No end date'}
                    />
                    <CalcCell label="Watch Needed" value={formatWatchMinutes(entry.neededWatchMinutes)} />
                    <div style={CALC_CELL_STYLE}>
                      <div className="kd-muted kd-label">Expected Buffer</div>
                      <div style={{ marginTop: '3px' }}>
                        <span className={`kd-badge kd-mono ${slackPillClass(entry.slackMinutes)}`}>
                          {formatSlackLabel(entry.slackMinutes)}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="kd-row" style={{ justifyContent: 'flex-start', gap: '6px', marginBottom: '8px', flexWrap: 'wrap' }}>
                    <span className="kd-muted" style={{ fontSize: '11px' }}>Live pre-check:</span>
                    <span className={`kd-badge kd-mono ${live.pillClass}`}>
                      {entry.hasLiveEligibleChannel === false ? 'No eligible channel live yet' : live.label}
                    </span>
                  </div>

                  <RewardTierPills calculations={entry.rewardCalculations} upcoming />
                </div>
              );
            })}
          </div>
        )}
      </section>

      <CollapsibleSection
        title={`Completed Drops (${completedEntries.length})`}
        subtitle="Campaigns where every tier is earned or claimed."
        defaultOpen={false}
      >
        {completedEntries.length === 0 ? (
          <div className="kd-empty">No completed drops yet.</div>
        ) : (
          <div className="kd-stack" style={{ gap: '8px' }}>
            {completedEntries.map((entry) => (
              <div key={entry.campaign.id} className="kd-subcard">
                <div className="kd-row" style={{ flexWrap: 'wrap', gap: '8px', marginBottom: '6px' }}>
                  <div className="kd-row" style={{ gap: '6px', flexWrap: 'wrap', justifyContent: 'flex-start' }}>
                    <strong>{entry.campaign.name}</strong>
                    <span className="kd-badge">{entry.campaign.categoryName}</span>
                    <span className="kd-badge kd-mono kd-pill-live">Completed</span>
                  </div>
                  <span className="kd-mono kd-muted" style={{ fontSize: '11px' }}>
                    {formatWatchMinutes(entry.campaign.maxRequiredMinutes)} watched
                  </span>
                </div>
                <RewardTierPills calculations={entry.rewardCalculations} />
              </div>
            ))}
          </div>
        )}
      </CollapsibleSection>
    </div>
  );
}
