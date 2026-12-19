import { useMemo, useState } from 'react';
import {
  createDefaultTwitchState,
  dropCategoryKey,
  formatWatchMinutes,
  isDropCampaignCategoryExcluded,
  planDropSchedule,
  type DropCampaignScheduleEntry,
  type TwitchConfig,
} from '@kick-tracker/core';
import type { DesktopRendererAction, DesktopStateSnapshot } from '../../shared/ipc.js';
import { KICK_THEME } from '../theme.js';
import {
  EXTERNAL_LINK_REL,
  formatDateTimeCompact,
  formatMinutesCompact,
  formatSlackLabel,
  twitchChannelUrl,
  type DesktopActionOutcome,
} from '../desktopView.js';
import { computeScheduledBufferMinutes, describeDropQueueState } from './DropsTab.js';

/** Twitch workspace subfolders rendered by the dashboard's purple folder bar. */
export type TwitchSection = 'overview' | 'drops' | 'channels' | 'settings';

export const TWITCH_SECTIONS: Array<{ id: TwitchSection; label: string }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'drops', label: 'Drops' },
  { id: 'channels', label: 'Channels' },
  { id: 'settings', label: 'Twitch Settings' },
];

export interface TwitchTabProps {
  snapshot: DesktopStateSnapshot;
  nowMs: number;
  busy?: boolean;
  onDispatch: (action: DesktopRendererAction) => Promise<DesktopActionOutcome>;
  /** Subfolder to render. Omit (or pass 'all') to stack every section on one page. */
  section?: TwitchSection | 'all';
  onNavigateSection?: (section: TwitchSection) => void;
  onOpenLiveFocus?: () => void;
}

type QueueFilter = 'all' | 'active' | 'skipped';

const TWITCH_PURPLE = '#A970FF';
const TWITCH_BRAND = '#9146FF';
const TIGHT_BUFFER_MINUTES = 12 * 60;

/** Normalize a Twitch channel login (lowercase, `[a-z0-9_]`), or null if invalid. */
export function normalizeTwitchSlugInput(raw: string): string | null {
  const trimmed = raw
    .trim()
    .toLowerCase()
    // Accept full URLs, bare `twitch.tv/name`, and the mobile `m.twitch.tv` host.
    .replace(/^(?:https?:\/\/)?(?:www\.|m\.)?twitch\.tv\//, '')
    .replace(/^@/, '')
    .replace(/[/?#].*$/, '');
  return /^[a-z0-9_]{2,25}$/.test(trimmed) ? trimmed : null;
}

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
    background: active ? TWITCH_BRAND : KICK_THEME.bg,
    border: `1px solid ${active ? TWITCH_BRAND : KICK_THEME.border}`,
    color: active ? '#FFFFFF' : KICK_THEME.mutedText,
  } as const;
}

function slackPillClass(slack: number | null): string {
  if (slack === null) return 'kd-pill-muted';
  if (slack < 0) return 'kd-pill-urgent';
  if (slack <= TIGHT_BUFFER_MINUTES) return 'kd-pill-tight';
  return 'kd-pill-live';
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

function describePlayback(enabled: boolean, playback: string): { label: string; pillClass: string } {
  if (playback === 'auth_blocked') return { label: 'Player: sign-in needed', pillClass: 'kd-pill-danger' };
  if (!enabled) return { label: 'Player: stopped', pillClass: 'kd-pill-muted' };
  if (playback === 'playing') return { label: 'Player: playing', pillClass: 'kd-pill-live' };
  if (playback === 'stalled') return { label: 'Player: stalled', pillClass: 'kd-pill-tight' };
  return { label: `Player: ${playback}`, pillClass: 'kd-pill-muted' };
}

function campaignPercent(progress: number, max: number): number {
  return max > 0 ? Math.min(100, Math.round((progress / max) * 100)) : 0;
}

function SummaryTile({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="kd-subcard kd-summary-tile">
      <div className="kd-muted kd-label">{label}</div>
      <div className="kd-kpi-sm kd-mono">{value}</div>
      {sub && <div className="kd-meta-sm kd-mono">{sub}</div>}
    </div>
  );
}

function ToggleRow({
  title,
  description,
  checked,
  disabled,
  onChange,
}: {
  title: string;
  description: string;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="kd-toggle-row">
      <div>
        <div style={{ fontWeight: 600 }}>{title}</div>
        <div className="kd-meta-sm">{description}</div>
      </div>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
    </label>
  );
}

export function TwitchTab({
  snapshot,
  nowMs,
  busy: busyProp = false,
  onDispatch,
  section = 'all',
  onNavigateSection,
  onOpenLiveFocus,
}: TwitchTabProps) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [cookieDraft, setCookieDraft] = useState('');
  const [channelDraft, setChannelDraft] = useState('');
  const [queueFilter, setQueueFilter] = useState<QueueFilter>('all');

  const { appState, status } = snapshot;
  const twitch = appState.twitch ?? createDefaultTwitchState();
  const config = twitch.config;
  const runtimeStatus = status.twitch;
  const liveChannels = runtimeStatus?.liveChannels;
  const busy = busyProp || pending;

  const showOverview = section === 'all' || section === 'overview';
  const showDrops = section === 'all' || section === 'drops';
  const showChannels = section === 'all' || section === 'channels';
  const showSettings = section === 'all' || section === 'settings';

  const plan = useMemo(
    () => planDropSchedule(twitch.dropsCampaigns, config, nowMs, liveChannels),
    [twitch.dropsCampaigns, config, nowMs, liveChannels],
  );

  const run = async (action: DesktopRendererAction, successMessage?: string): Promise<boolean> => {
    setPending(true);
    setError(null);
    setNotice(null);
    try {
      const res = await onDispatch(action);
      if (!res.ok) {
        setError(res.error);
        return false;
      }
      if (successMessage) setNotice(successMessage);
      return true;
    } finally {
      setPending(false);
    }
  };

  const persist = (patch: Partial<TwitchConfig>): void => {
    void run({ type: 'TWITCH_UPDATE_CONFIG', patch });
  };

  // ---------- Account ----------
  const signedIn = Boolean(runtimeStatus?.hasSavedSessionCookie);
  const username = twitch.runtime.username;
  const playback = twitch.runtime.playbackState;
  const authBlocked = playback === 'auth_blocked';
  const playbackPill = describePlayback(config.enabled, playback);

  const handleImportCookie = async (): Promise<void> => {
    const trimmed = cookieDraft.trim();
    if (!trimmed) return;
    const ok = await run({ type: 'TWITCH_IMPORT_COOKIE', cookieValue: trimmed }, 'Twitch cookie imported.');
    if (ok) setCookieDraft('');
  };

  // ---------- Priority channels ----------
  const priorityChannels = config.priorityChannels ?? [];
  const addChannel = (): void => {
    const slug = normalizeTwitchSlugInput(channelDraft);
    if (!slug) {
      setError('Enter a valid Twitch channel name (letters, numbers, underscores).');
      return;
    }
    setChannelDraft('');
    if (priorityChannels.includes(slug)) return;
    persist({ priorityChannels: [...priorityChannels, slug] });
  };
  const removeChannel = (slug: string): void => {
    persist({ priorityChannels: priorityChannels.filter((s) => s !== slug) });
  };

  // ---------- Drops queue ----------
  const queueEntries = plan.entries.filter(
    (e) =>
      e.state === 'farming' ||
      e.state === 'queued' ||
      e.state === 'waiting_live' ||
      e.state === 'partial' ||
      e.state === 'impossible' ||
      e.state === 'upcoming' ||
      e.state === 'excluded',
  );
  const skippedQueueCount = queueEntries.filter((e) => e.state === 'excluded').length;
  const visibleQueueEntries =
    queueFilter === 'active'
      ? queueEntries.filter((e) => e.state !== 'excluded')
      : queueFilter === 'skipped'
        ? queueEntries.filter((e) => e.state === 'excluded')
        : queueEntries;

  const knownCampaignIds = new Set(plan.entries.map((e) => e.campaign.id));
  const priorityIds = Array.from(new Set(config.dropsPriorityCampaignIds ?? [])).filter((id) =>
    knownCampaignIds.has(id),
  );
  const excludedCategories = config.dropsExcludedCategories ?? [];

  const readyRewards = plan.entries.flatMap((e) =>
    e.campaign.rewards
      .filter(
        (r) =>
          !r.claimed &&
          (r.readyToClaim ||
            Math.max(e.campaign.progressMinutes, r.progressMinutes) >= r.requiredMinutes),
      )
      .map((r) => ({ id: `${e.campaign.id}:${r.id}`, name: r.name, game: e.campaign.categoryName })),
  );
  const readyRewardsCount = readyRewards.length;
  const claimedRewards = twitch.dropsCampaigns.flatMap((c) =>
    c.rewards
      .filter((r) => r.claimed)
      .map((r) => ({ id: `${c.id}:${r.id}`, name: r.name, game: c.categoryName })),
  );

  // ---------- Dropping now / soon ----------
  const droppingNow = plan.activeTarget
    ? plan.entries.find((e) => e.campaign.id === plan.activeTarget!.id) ?? null
    : null;
  const upcomingSoon = plan.entries
    .filter((e) => e.state === 'upcoming')
    .sort((a, b) => (a.startsInMinutes ?? Infinity) - (b.startsInMinutes ?? Infinity))
    .slice(0, 3);
  const queuedNext = plan.entries
    .filter(
      (e) =>
        e.campaign.id !== droppingNow?.campaign.id &&
        (e.state === 'queued' || e.state === 'waiting_live' || e.state === 'partial'),
    )
    .sort((a, b) => (a.queueOrder ?? Infinity) - (b.queueOrder ?? Infinity))
    .slice(0, 3);

  // ---------- Queue summary ----------
  const liveChannelCount = Object.values(liveChannels ?? {}).filter((ch) => ch?.isLive === true).length;
  const knownChannelCount = Object.keys(liveChannels ?? {}).length;
  const chestsClaimed = twitch.runtime.channelPointsClaimedCount ?? 0;
  const sessionPoints = runtimeStatus?.activeSession?.channelPointsGained ?? 0;

  const toggleSkip = (campaignId: string): void => {
    const current = config.dropsExcludedCampaignIds ?? [];
    const exists = current.includes(campaignId);
    persist({
      dropsExcludedCampaignIds: exists
        ? current.filter((id) => id !== campaignId)
        : [...current, campaignId],
      dropsPinnedCampaignId:
        !exists && config.dropsPinnedCampaignId === campaignId ? null : config.dropsPinnedCampaignId,
    });
  };

  const togglePin = (campaignId: string): void => {
    const isPinned = config.dropsPinnedCampaignId === campaignId;
    persist({ dropsPinnedCampaignId: isPinned ? null : campaignId, autoDropsEnabled: true });
  };

  const movePriorityUp = (campaignId: string): void => {
    const idx = priorityIds.indexOf(campaignId);
    if (idx === 0) return;
    const next = [...priorityIds];
    if (idx < 0) {
      next.push(campaignId);
    } else {
      [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
    }
    persist({ dropsPriorityCampaignIds: next });
  };

  const movePriorityDown = (campaignId: string): void => {
    const idx = priorityIds.indexOf(campaignId);
    if (idx < 0) return;
    const next = [...priorityIds];
    if (idx === next.length - 1) {
      next.splice(idx, 1);
    } else {
      [next[idx], next[idx + 1]] = [next[idx + 1], next[idx]];
    }
    persist({ dropsPriorityCampaignIds: next });
  };

  const toggleSkipGame = (entry: DropCampaignScheduleEntry): void => {
    const camp = entry.campaign;
    const campKeys = new Set(
      [dropCategoryKey(camp.categorySlug), dropCategoryKey(camp.categoryName)].filter(Boolean),
    );
    if (campKeys.size === 0) return;
    if (isDropCampaignCategoryExcluded(camp, excludedCategories)) {
      persist({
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
    persist({
      dropsExcludedCategories: [...excludedCategories, camp.categorySlug || camp.categoryName],
      ...(pinnedInGame ? { dropsPinnedCampaignId: null } : {}),
    });
  };

  const removeExcludedCategory = (category: string): void => {
    const key = dropCategoryKey(category);
    persist({
      dropsExcludedCategories: excludedCategories.filter((c) => dropCategoryKey(c) !== key),
    });
  };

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
            className="kd-btn kd-btn-sm kd-btn-icon"
            disabled={busy || priorityIdx === 0}
            title={inPriority ? 'Move up in priority' : 'Add to priority list'}
            aria-label={inPriority ? 'Move up in priority' : 'Add to priority list'}
            onClick={() => movePriorityUp(id)}
          >
            ↑
          </button>
          <button
            type="button"
            className="kd-btn kd-btn-sm kd-btn-icon"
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
          className={isPinned ? 'kd-btn kd-btn-sm kd-btn-twitch-primary' : 'kd-btn kd-btn-sm'}
          disabled={busy || isExcluded || isGameExcluded || entry.campaign.status === 'upcoming'}
          onClick={() => togglePin(id)}
        >
          {isPinned ? 'Pinned' : 'Pin'}
        </button>
        <button
          type="button"
          className="kd-btn kd-btn-sm"
          disabled={busy}
          onClick={() => toggleSkip(id)}
        >
          {isExcluded ? 'Include' : 'Skip'}
        </button>
        <button
          type="button"
          className={isGameExcluded ? 'kd-btn kd-btn-sm kd-game-btn is-excluded' : 'kd-btn kd-btn-sm kd-game-btn'}
          disabled={busy || !hasGame}
          title={isGameExcluded ? `Include every ${gameLabel} drop again` : `Skip every ${gameLabel} drop`}
          onClick={() => toggleSkipGame(entry)}
        >
          {isGameExcluded ? 'Include Game' : 'Skip Game'}
        </button>
      </div>
    );
  };

  const goTo = (target: TwitchSection): void => onNavigateSection?.(target);

  const claimReadyButton = (
    <button
      type="button"
      className={readyRewardsCount > 0 ? 'kd-btn kd-btn-twitch-primary' : 'kd-btn'}
      disabled={busy}
      onClick={() => void run({ type: 'TWITCH_CLAIM_READY_NOW' }, 'Twitch claim attempt finished.')}
    >
      {readyRewardsCount > 0 ? `Claim Ready Drops (${readyRewardsCount})` : 'Claim Ready Drops'}
    </button>
  );

  return (
    <div className="kd-stack">
      {error && (
        <div className="kd-alert" role="alert">
          {error}
        </div>
      )}
      {notice && (
        <div className="kd-alert kd-alert-success" role="status">
          {notice}
        </div>
      )}
      {authBlocked && (
        <div className="kd-alert kd-row" role="alert" style={{ flexWrap: 'wrap' }}>
          <span>
            <strong>Twitch sign-in needed.</strong> The session expired or was signed out, so drops
            and Channel Points are paused. Sign in again and farming resumes automatically.
          </span>
          <button
            type="button"
            className="kd-btn kd-btn-sm kd-btn-twitch-primary"
            disabled={busy}
            onClick={() => void run({ type: 'TWITCH_OPEN_LOGIN' })}
          >
            Sign In Again
          </button>
        </div>
      )}
      {runtimeStatus?.inAppLoginPending && (
        <div className="kd-alert kd-alert-success" role="status">
          Twitch sign-in window is open — log in there and Kick Tracker picks up the session
          automatically.
        </div>
      )}

      {/* ---------- Overview: status ---------- */}
      {showOverview && (
        <section
          className={`kd-card kd-platform-card kd-platform-card-twitch${config.enabled ? ' is-active' : ''}`}
          aria-label="Twitch account and player"
        >
          <div className="kd-card-head" style={{ marginBottom: 0 }}>
            <div>
              <h2 className="kd-section-title">Twitch Account &amp; Player</h2>
              <p className="kd-muted kd-subtext">
                Sign in once, then let the hidden Twitch player farm drops and Channel Points chests.
              </p>
            </div>
            <div className="kd-card-actions">
              <span
                className={`kd-badge kd-mono ${signedIn ? 'kd-pill-live' : 'kd-pill-muted'}`}
                title="Twitch session"
              >
                {signedIn ? 'Connected' : 'Not signed in'}
              </span>
              {signedIn && username && <span className="kd-badge kd-mono">{`@${username}`}</span>}
              <span className={`kd-badge kd-mono ${playbackPill.pillClass}`} title="Twitch player">
                {playbackPill.label}
              </span>
            </div>
          </div>

          <dl className="kd-kv">
            <dt>Watching</dt>
            <dd className="kd-mono">
              {twitch.runtime.activeChannelSlug ? (
                <a
                  className="kd-channel-link kd-channel-link-twitch"
                  href={twitchChannelUrl(twitch.runtime.activeChannelSlug)}
                  target="_blank"
                  rel={EXTERNAL_LINK_REL}
                  title={`Open ${twitch.runtime.activeChannelSlug} on Twitch`}
                >
                  {`#${twitch.runtime.activeChannelSlug}`}
                </a>
              ) : config.enabled ? (
                'Searching…'
              ) : (
                '—'
              )}
            </dd>
            <dt>Channel Points chests</dt>
            <dd className="kd-mono">
              {sessionPoints > 0
                ? `${chestsClaimed} claimed • +${sessionPoints.toLocaleString()} pts session`
                : `${chestsClaimed} claimed`}
            </dd>
            <dt>Drops claimed</dt>
            <dd className="kd-mono">{String(twitch.runtime.dropsClaimedCount ?? 0)}</dd>
            {runtimeStatus?.badgeWatch && (
              <>
                <dt>Daily badge watch</dt>
                <dd className="kd-mono" title={runtimeStatus.badgeWatch.questNames.join(', ')}>
                  {!runtimeStatus.badgeWatch.enabled
                    ? 'off'
                    : runtimeStatus.badgeWatch.secondsToday >= runtimeStatus.badgeWatch.targetSeconds
                      ? 'done for today'
                      : `${Math.floor(runtimeStatus.badgeWatch.secondsToday / 60)} / ${Math.round(runtimeStatus.badgeWatch.targetSeconds / 60)} min today`}
                </dd>
              </>
            )}
          </dl>

          <div className="kd-card-foot" style={{ paddingTop: 0 }}>
            {!signedIn && (
              <button
                type="button"
                className="kd-btn kd-btn-twitch-primary"
                disabled={busy}
                onClick={() => void run({ type: 'TWITCH_OPEN_LOGIN' })}
              >
                Sign In to Twitch
              </button>
            )}
            <button
              type="button"
              className={config.enabled ? 'kd-btn kd-btn-danger' : 'kd-btn kd-btn-twitch-primary'}
              disabled={busy}
              onClick={() => void run({ type: config.enabled ? 'TWITCH_STOP' : 'TWITCH_START' })}
            >
              {config.enabled ? 'Stop Twitch Player' : 'Start Twitch Player'}
            </button>
            <button
              type="button"
              className="kd-btn"
              disabled={busy}
              onClick={() => void run({ type: 'TWITCH_TOGGLE_WINDOW' })}
            >
              {runtimeStatus?.isWindowVisible ? 'Hide Twitch Window' : 'Preview Twitch Window'}
            </button>
            {config.enabled && onOpenLiveFocus && (
              <button type="button" className="kd-btn kd-btn-twitch" onClick={onOpenLiveFocus}>
                Live Focus
              </button>
            )}
            <button
              type="button"
              className="kd-btn"
              disabled={busy}
              onClick={() => void run({ type: 'TWITCH_SCAN_DROPS_NOW' }, 'Twitch drops scan complete.')}
            >
              Scan Drops Now
            </button>
          </div>
        </section>
      )}

      {/* ---------- Overview: dropped / ready + dropping now / soon ---------- */}
      {showOverview && (
        <div className="kd-grid-2">
          <section className="kd-card kd-card-fill" aria-label="Twitch drops ready and claimed">
            <div className="kd-card-head">
              <div>
                <h2 className="kd-section-title">What Dropped</h2>
                <p className="kd-muted kd-subtext">Ready to claim and already claimed rewards.</p>
              </div>
              <span className={`kd-badge kd-mono ${readyRewardsCount > 0 ? 'kd-pill-live' : 'kd-pill-muted'}`}>
                {`${readyRewardsCount} ready`}
              </span>
            </div>

            <div className="kd-drop-block">
              <div className="kd-drop-block-head">
                <span className="kd-eyebrow">Ready to Claim</span>
              </div>
              {readyRewards.length === 0 ? (
                <div className="kd-meta">Nothing waiting — finished drops show up here.</div>
              ) : (
                readyRewards.slice(0, 4).map((r) => (
                  <div key={r.id} className="kd-drop-line">
                    <span>{r.name}</span>
                    <span className="kd-meta-sm">{r.game}</span>
                  </div>
                ))
              )}
            </div>

            <div className="kd-drop-block">
              <div className="kd-drop-block-head">
                <span className="kd-eyebrow">Recently Dropped</span>
                <span className="kd-meta-sm kd-mono">
                  {`${twitch.runtime.dropsClaimedCount ?? claimedRewards.length} total`}
                </span>
              </div>
              {claimedRewards.length === 0 ? (
                <div className="kd-meta">No claimed Twitch drops tracked yet.</div>
              ) : (
                claimedRewards.slice(0, 4).map((r) => (
                  <div key={r.id} className="kd-drop-line">
                    <span>{r.name}</span>
                    <span className="kd-meta-sm">{r.game}</span>
                  </div>
                ))
              )}
            </div>

            <div className="kd-card-foot">{claimReadyButton}</div>
          </section>

          <section className="kd-card kd-card-fill" aria-label="Twitch drops dropping now and soon">
            <div className="kd-card-head">
              <div>
                <h2 className="kd-section-title">Twitch Drops Queue</h2>
                <p className="kd-muted kd-subtext">Dropping now and dropping soon.</p>
              </div>
              <span className="kd-badge kd-mono">{`${queueEntries.length} in queue`}</span>
            </div>

            <div className="kd-drop-block">
              <div className="kd-drop-block-head">
                <span className="kd-eyebrow">Dropping Now</span>
                {droppingNow && (
                  <span className="kd-meta-sm kd-mono">
                    {`${formatWatchMinutes(droppingNow.campaign.progressMinutes)} / ${formatWatchMinutes(droppingNow.campaign.maxRequiredMinutes)}`}
                  </span>
                )}
              </div>
              {droppingNow ? (
                <>
                  <div className="kd-drop-line">
                    <strong>{droppingNow.campaign.name}</strong>
                    <span className="kd-meta-sm">{droppingNow.campaign.categoryName}</span>
                  </div>
                  <div className="kd-bar-track" style={{ marginTop: '8px' }}>
                    <div
                      className="kd-bar-fill"
                      style={{
                        width: `${campaignPercent(droppingNow.campaign.progressMinutes, droppingNow.campaign.maxRequiredMinutes)}%`,
                        background: TWITCH_PURPLE,
                      }}
                    />
                  </div>
                </>
              ) : (
                <div className="kd-meta">No Twitch drop is being farmed right now.</div>
              )}
            </div>

            <div className="kd-drop-block">
              <div className="kd-drop-block-head">
                <span className="kd-eyebrow">Dropping Soon</span>
              </div>
              {upcomingSoon.length === 0 && queuedNext.length === 0 ? (
                <div className="kd-meta">No upcoming Twitch campaigns announced.</div>
              ) : (
                <>
                  {upcomingSoon.map((e) => (
                    <div key={e.campaign.id} className="kd-drop-line">
                      <span>{e.campaign.name}</span>
                      <span className="kd-badge kd-mono kd-pill-upcoming">
                        {e.startsInMinutes !== null
                          ? `Starts in ${formatMinutesCompact(e.startsInMinutes)}`
                          : 'Upcoming'}
                      </span>
                    </div>
                  ))}
                  {queuedNext.map((e) => (
                    <div key={e.campaign.id} className="kd-drop-line">
                      <span>{e.campaign.name}</span>
                      <span className="kd-meta-sm kd-mono">
                        {e.windowRemainingMinutes !== null
                          ? `ends in ${formatMinutesCompact(e.windowRemainingMinutes)}`
                          : 'no end date'}
                      </span>
                    </div>
                  ))}
                </>
              )}
            </div>

            {onNavigateSection && (
              <div className="kd-card-foot">
                <button type="button" className="kd-btn kd-btn-twitch" onClick={() => goTo('drops')}>
                  Open Full Queue →
                </button>
              </div>
            )}
          </section>
        </div>
      )}

      {/* ---------- Twitch Settings: sign-in & automation ---------- */}
      {showSettings && (
        <section className="kd-card" aria-label="Twitch sign-in">
          <div className="kd-card-head">
            <div>
              <h2 className="kd-section-title">Twitch Sign-In</h2>
              <p className="kd-muted kd-subtext">
                Your Twitch session is saved on this PC and restored automatically.
              </p>
            </div>
            <span
              className={`kd-badge kd-mono ${signedIn ? 'kd-pill-live' : 'kd-pill-muted'}`}
              title="Twitch session"
            >
              {signedIn ? (username ? `@${username}` : 'Connected') : 'Not signed in'}
            </span>
          </div>

          <div className="kd-row" style={{ flexWrap: 'wrap', justifyContent: 'flex-start' }}>
            <button
              type="button"
              className={signedIn ? 'kd-btn kd-btn-twitch' : 'kd-btn kd-btn-twitch-primary'}
              disabled={busy}
              onClick={() => void run({ type: 'TWITCH_OPEN_LOGIN' })}
            >
              Sign In to Twitch
            </button>
            <button
              type="button"
              className="kd-btn kd-btn-danger"
              disabled={busy || !signedIn}
              onClick={() => void run({ type: 'TWITCH_CLEAR_SESSION' }, 'Twitch session cleared.')}
            >
              Log Out (Clear Session)
            </button>
          </div>

          <details className="kd-disclosure" style={{ marginTop: '14px' }}>
            <summary className="kd-meta" style={{ cursor: 'pointer', fontWeight: 600 }}>
              Paste <code>auth-token</code> cookie
            </summary>
            <div style={{ marginTop: '10px' }}>
              <p className="kd-muted kd-subtext" style={{ marginBottom: '10px' }}>
                Open twitch.tv in your browser while signed in → <code>F12</code> →{' '}
                <strong>Application</strong> → <strong>Cookies</strong> → <code>https://www.twitch.tv</code>{' '}
                → copy the <code>auth-token</code> value.
              </p>
              <div className="kd-row">
                <input
                  type="password"
                  className="kd-input kd-mono"
                  aria-label="Twitch auth-token cookie"
                  placeholder="Paste auth-token value"
                  autoComplete="off"
                  value={cookieDraft}
                  onChange={(e) => setCookieDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleImportCookie();
                  }}
                  style={{ flex: 1 }}
                />
                <button
                  type="button"
                  className="kd-btn kd-btn-twitch-primary"
                  disabled={busy || !cookieDraft.trim()}
                  onClick={() => void handleImportCookie()}
                >
                  Import Cookie
                </button>
              </div>
            </div>
          </details>
        </section>
      )}

      {showSettings && (
        <section className="kd-card" aria-label="Twitch automation">
          <div className="kd-card-head">
            <div>
              <h2 className="kd-section-title">Twitch Automation</h2>
              <p className="kd-muted kd-subtext">Drops farming, auto-claim, and player quality.</p>
            </div>
          </div>
          <div className="kd-grid-2" style={{ gap: '10px' }}>
            <ToggleRow
              title="Auto-Farm Twitch Drops"
              description="Follow the drops queue and switch channels automatically"
              checked={config.autoDropsEnabled}
              disabled={busy}
              onChange={(v) => persist({ autoDropsEnabled: v })}
            />
            <ToggleRow
              title="Auto-Claim Completed Drops"
              description="Claim Twitch drop rewards once their watch time is reached"
              checked={config.autoClaimDropsEnabled}
              disabled={busy}
              onChange={(v) => persist({ autoClaimDropsEnabled: v })}
            />
            <ToggleRow
              title="Auto-Claim Channel Points Chests"
              description="Click the bonus chest as soon as it appears"
              checked={config.autoClaimChannelPointsEnabled}
              disabled={busy}
              onChange={(v) => persist({ autoClaimChannelPointsEnabled: v })}
            />
            <ToggleRow
              title="Daily Badge Watch"
              description="Watch 30 min a day in Just Chatting or a Pokémon category, for the free Pokémon badges and their evolutions. Never buys anything."
              checked={config.badgeWatchEnabled}
              disabled={busy}
              onChange={(v) => persist({ badgeWatchEnabled: v })}
            />
            <ToggleRow
              title="Eco Mode (160p)"
              description="Lowest stream quality to save CPU and bandwidth"
              checked={config.ecoMode160p}
              disabled={busy}
              onChange={(v) => persist({ ecoMode160p: v })}
            />
            <ToggleRow
              title="Mute Audio"
              description="Keep the Twitch player silent"
              checked={config.tabMute}
              disabled={busy}
              onChange={(v) => persist({ tabMute: v })}
            />
          </div>
        </section>
      )}

      {/* ---------- Priority Channels ---------- */}
      {showChannels && (
        <section className="kd-card" aria-label="Twitch priority channels">
          <div className="kd-card-head">
            <div>
              <h2 className="kd-section-title">Priority Channels</h2>
              <p className="kd-muted kd-subtext">
                Watched first (in this order) whenever they are live and no drop needs another channel.
              </p>
            </div>
            <span className="kd-badge kd-mono">{`${priorityChannels.length} channels`}</span>
          </div>

          <div className="kd-row" style={{ marginBottom: '12px' }}>
            <input
              type="text"
              className="kd-input kd-mono"
              aria-label="Twitch channel name"
              placeholder="Twitch channel (e.g. shroud)"
              value={channelDraft}
              onChange={(e) => setChannelDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') addChannel();
              }}
              style={{ flex: 1 }}
            />
            <button
              type="button"
              className="kd-btn kd-btn-twitch-primary"
              disabled={busy || !channelDraft.trim()}
              onClick={addChannel}
            >
              Add Channel
            </button>
          </div>

          {priorityChannels.length === 0 ? (
            <div className="kd-empty">No Twitch priority channels yet.</div>
          ) : (
            <div className="kd-stack" style={{ gap: '8px' }}>
              {priorityChannels.map((slug, idx) => {
                const info = liveChannels?.[slug];
                const isActive = twitch.runtime.activeChannelSlug === slug;
                const liveLabel = !info
                  ? 'Unknown'
                  : info.isLive
                    ? `Live${info.category ? ` • ${info.category}` : ''}${
                        typeof info.viewerCount === 'number' ? ` • ${info.viewerCount.toLocaleString()} viewers` : ''
                      }`
                    : 'Offline';
                return (
                  <div key={slug} className="kd-subcard kd-row" style={{ flexWrap: 'wrap' }}>
                    <div className="kd-row" style={{ gap: '8px', justifyContent: 'flex-start', flexWrap: 'wrap', minWidth: 0 }}>
                      <span style={stepBadgeStyle(isActive)}>#{idx + 1}</span>
                      <strong className="kd-mono">
                        <a
                          className="kd-channel-link kd-channel-link-twitch"
                          href={twitchChannelUrl(slug)}
                          target="_blank"
                          rel={EXTERNAL_LINK_REL}
                          title={`Open ${slug} on Twitch`}
                        >
                          {slug}
                        </a>
                      </strong>
                      <span className={`kd-badge kd-mono ${info?.isLive ? 'kd-pill-live' : 'kd-pill-muted'}`}>
                        {liveLabel}
                      </span>
                      {isActive && <span className="kd-badge kd-mono kd-pill-live">Watching</span>}
                    </div>
                    <button
                      type="button"
                      className="kd-btn kd-btn-sm"
                      disabled={busy}
                      aria-label={`Remove ${slug}`}
                      onClick={() => removeChannel(slug)}
                    >
                      Remove
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* ---------- Drops Queue ---------- */}
      {showDrops && (
        <section className="kd-card" aria-label="Twitch drops queue">
          <div className="kd-card-head">
            <div>
              <h2 className="kd-section-title">Twitch Drops Queue</h2>
              <p className="kd-muted kd-subtext">
                Earliest-deadline-first order across active &amp; upcoming Twitch drop campaigns.
              </p>
            </div>
            <div className="kd-card-actions">
              <span className="kd-meta-sm kd-mono">
                {twitch.dropsLastScannedAt
                  ? `Last scanned ${formatDateTimeCompact(twitch.dropsLastScannedAt)}`
                  : 'Not scanned yet'}
              </span>
              <span className="kd-badge kd-mono">{`${queueEntries.length} in queue`}</span>
            </div>
          </div>

          <div className="kd-summary-strip" role="group" aria-label="Twitch drops summary">
            <SummaryTile
              label="Active Campaigns"
              value={String(plan.totals.activeCount)}
              sub={`${plan.totals.upcomingCount} upcoming`}
            />
            <SummaryTile
              label="Watch Time Needed"
              value={formatWatchMinutes(plan.totals.totalWatchMinutesNeeded)}
              sub={
                readyRewardsCount > 0 ? `${readyRewardsCount} ready to claim` : 'across active campaigns'
              }
            />
            <SummaryTile
              label="Live Channels Found"
              value={String(liveChannelCount)}
              sub={knownChannelCount > 0 ? `of ${knownChannelCount} checked` : 'none checked yet'}
            />
            <SummaryTile
              label="Chests Claimed"
              value={String(chestsClaimed)}
              sub={sessionPoints > 0 ? `+${sessionPoints.toLocaleString()} pts this session` : 'Channel Points bonus'}
            />
          </div>

          {section === 'drops' && (
            <div className="kd-row" style={{ justifyContent: 'flex-start', flexWrap: 'wrap', marginBottom: '12px' }}>
              <button
                type="button"
                className="kd-btn"
                disabled={busy}
                onClick={() => void run({ type: 'TWITCH_SCAN_DROPS_NOW' }, 'Twitch drops scan complete.')}
              >
                Scan Drops Now
              </button>
              {claimReadyButton}
            </div>
          )}

          {queueEntries.length > 0 && (
            <div className="kd-queue-toolbar">
              <div className="kd-filter-bar" role="tablist" aria-label="Twitch queue filter">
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
                <span className="kd-meta-sm kd-mono">{`${priorityIds.length} prioritized`}</span>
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
              {signedIn && !authBlocked ? (
                <>
                  No active Twitch drop campaigns right now. Click <strong>Scan Drops Now</strong> to
                  check your inventory and the campaigns directory.
                </>
              ) : (
                <>
                  No Twitch drop campaigns yet. <strong>Sign in to Twitch</strong>, then click{' '}
                  <strong>Scan Drops Now</strong>.
                </>
              )}
            </div>
          ) : visibleQueueEntries.length === 0 ? (
            <div className="kd-empty">
              {queueFilter === 'skipped' ? 'No skipped campaigns.' : 'Every active campaign is skipped.'}
            </div>
          ) : (
            <div className="kd-stack" style={{ gap: '8px' }}>
              {visibleQueueEntries.map((entry, idx) => {
                const position = entry.queueOrder ?? idx + 1;
                const camp = entry.campaign;
                const stateLabel = describeDropQueueState(entry, position);
                const live = describeLiveAvailability(entry);
                const buffer =
                  entry.queueOrder !== null ? computeScheduledBufferMinutes(entry) : entry.slackMinutes;
                const pct = campaignPercent(camp.progressMinutes, camp.maxRequiredMinutes);
                const isActive = entry.state === 'farming';
                return (
                  <details
                    key={camp.id}
                    className={`kd-subcard kd-disclosure kd-queue-card kd-queue-card-twitch${isActive ? ' is-active' : ''}`}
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
                        {entry.state === 'upcoming' && entry.startsInMinutes !== null && (
                          <span className="kd-badge kd-mono kd-pill-upcoming">
                            {`Starts in ${formatMinutesCompact(entry.startsInMinutes)}`}
                          </span>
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
                        <div className="kd-bar-fill" style={{ width: `${pct}%`, background: TWITCH_PURPLE }} />
                      </div>
                    </summary>

                    <div className="kd-disclosure-body kd-queue-body">
                      <div className="kd-row" style={{ justifyContent: 'flex-start', flexWrap: 'wrap', gap: '6px' }}>
                        {entry.rewardCalculations.map((calc) => {
                          const { reward } = calc;
                          const detail = reward.claimed
                            ? 'Claimed ✓'
                            : calc.remainingMinutes === 0 || reward.readyToClaim
                              ? 'Ready to Claim'
                              : !calc.achievableBeforeEnd
                                ? `${formatMinutesCompact(calc.remainingMinutes)} left • Won't make it`
                                : `${formatMinutesCompact(calc.remainingMinutes)} left • ETA ${formatDateTimeCompact(calc.etaFinishIso)}`;
                          const pillClass =
                            reward.claimed || calc.remainingMinutes === 0 || reward.readyToClaim
                              ? 'kd-pill-live'
                              : !calc.achievableBeforeEnd
                                ? 'kd-pill-danger'
                                : 'kd-pill-muted';
                          return (
                            <span key={reward.id} className={`kd-badge kd-mono ${pillClass}`}>
                              {`${reward.name} (${formatWatchMinutes(reward.requiredMinutes)}) — ${detail}`}
                            </span>
                          );
                        })}
                      </div>
                      {entry.scheduledStartIso && (
                        <div className="kd-meta-sm kd-mono" style={{ marginTop: '8px' }}>
                          {`Planned ${formatDateTimeCompact(entry.scheduledStartIso)} → ${formatDateTimeCompact(entry.scheduledFinishIso)}`}
                        </div>
                      )}
                    </div>
                  </details>
                );
              })}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
