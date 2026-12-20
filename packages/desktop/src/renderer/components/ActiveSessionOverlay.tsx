import { useEffect, useState, type CSSProperties } from 'react';
import {
  formatAutoChatMoment,
  nextScheduledLine,
  type AppState,
  type DropCampaignProgress,
} from '@kick-tracker/core';
import type {
  ActiveSessionTelemetry,
  DesktopRuntimeStatus,
  DesktopUpdateCheckResult,
} from '../../shared/ipc.js';
import {
  AUTO_CHAT_SOURCE_LABEL,
  EXTERNAL_LINK_REL,
  formatAgo,
  formatDateTimeCompact,
  formatMinutesCompact,
  kickChannelUrl,
  twitchChannelUrl,
} from '../desktopView.js';

export interface ActiveSessionOverlayProps {
  appState: AppState;
  status: DesktopRuntimeStatus;
  busy?: boolean;
  /** Fixed clock for tests / static rendering (disables the live ticker). */
  nowMsOverride?: number;
  onShowDashboard: () => void;
  onPreviewKickWindow: () => void;
  onStopPlayer: () => void;
  /** Shown in the Twitch section when the Twitch player is enabled. */
  onPreviewTwitchWindow?: () => void;
  onStopTwitchPlayer?: () => void;
  /** Pending app update to remind about (null/undefined hides the banner). */
  availableUpdate?: DesktopUpdateCheckResult | null;
  installingUpdate?: boolean;
  onInstallUpdate?: () => void;
  onDismissUpdate?: () => void;
}

/** Format elapsed milliseconds as `HH:MM:SS`. */
export function formatElapsedClock(ms: number): string {
  const total = Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : 0;
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)}`;
}

/** Format gained minutes as `+Xm` or `+Xh Ym`. */
export function formatGainedMinutes(minutes: number): string {
  const total = Number.isFinite(minutes) && minutes > 0 ? Math.round(minutes) : 0;
  const h = Math.floor(total / 60);
  const m = total % 60;
  return h > 0 ? `+${h}h ${m}m` : `+${m}m`;
}

function clampPct(value: number | null | undefined): number {
  if (value === null || value === undefined || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, value));
}

/** Pixel offset applied by the burn-in guard. */
export interface BurnInShift {
  x: number;
  y: number;
}

// Irrational, mutually incommensurate frequencies: the orbit never closes, so the
// drifting elements never come back to rest on exactly the same set of pixels.
const BURN_IN_FREQ_X1 = 0.618034; // golden ratio conjugate
const BURN_IN_FREQ_X2 = 1.324718; // plastic number
const BURN_IN_FREQ_Y1 = 0.414214; // sqrt(2) - 1
const BURN_IN_FREQ_Y2 = 0.866025; // sqrt(3) / 2

/**
 * Smooth Lissajous-style burn-in offset for `step` (any finite number), bounded to
 * whole pixels within `[-maxX, maxX]` x `[-maxY, maxY]`. `step = 0` is `(0, 0)`.
 */
export function computeBurnInShift(step: number, maxX: number, maxY: number): BurnInShift {
  const s = Number.isFinite(step) ? step : 0;
  const limitX = Number.isFinite(maxX) ? Math.max(0, Math.floor(maxX)) : 0;
  const limitY = Number.isFinite(maxY) ? Math.max(0, Math.floor(maxY)) : 0;
  // Weights sum to 1, so each axis stays within [-1, 1] before scaling.
  const ux = 0.7 * Math.sin(s * BURN_IN_FREQ_X1) + 0.3 * Math.sin(s * BURN_IN_FREQ_X2);
  const uy = 0.7 * Math.sin(s * BURN_IN_FREQ_Y1) + 0.3 * Math.sin(s * BURN_IN_FREQ_Y2);
  const fit = (unit: number, limit: number): number =>
    Math.max(-limit, Math.min(limit, Math.round(unit * limit))) || 0; // `|| 0` drops -0
  return { x: fit(ux, limitX), y: fit(uy, limitY) };
}

/** How often the burn-in guard moves things (the CSS transition makes each move a 2.4 s glide). */
const BURN_IN_STEP_MS = 40_000;
const BURN_IN_STORAGE_KEY = 'kickTracker.burnInGuard';
const NO_SHIFT: BurnInShift = { x: 0, y: 0 };

function readBurnInPreference(): boolean {
  try {
    return globalThis.localStorage?.getItem(BURN_IN_STORAGE_KEY) !== 'off';
  } catch {
    return true;
  }
}

function writeBurnInPreference(on: boolean): void {
  try {
    globalThis.localStorage?.setItem(BURN_IN_STORAGE_KEY, on ? 'on' : 'off');
  } catch {
    // Storage unavailable: the toggle still works for this session.
  }
}

/** Calm step counter for the burn-in orbit; only advances while `active` and visible. */
function useBurnInStep(active: boolean): number {
  const [step, setStep] = useState(0);
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => {
      if (document.visibilityState !== 'hidden') setStep((s) => s + 1);
    }, BURN_IN_STEP_MS);
    return () => clearInterval(timer);
  }, [active]);
  return step;
}

function shiftStyle(shift: BurnInShift): CSSProperties {
  return { transform: `translate3d(${shift.x}px, ${shift.y}px, 0)` };
}

/** Seconds-precision clock that only ticks while the window is visible. */
function useLiveNow(nowMsOverride: number | undefined): number {
  const [nowMs, setNowMs] = useState<number>(() => nowMsOverride ?? Date.now());
  useEffect(() => {
    if (nowMsOverride !== undefined) {
      setNowMs(nowMsOverride);
      return;
    }
    let timer: ReturnType<typeof setInterval> | null = null;
    const tick = (): void => setNowMs(Date.now());
    const start = (): void => {
      if (timer === null) timer = setInterval(tick, 1000);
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
    if (document.visibilityState !== 'hidden') start();
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [nowMsOverride]);
  return nowMsOverride ?? nowMs;
}

function describeLevelDelta(
  session: ActiveSessionTelemetry | null,
  level: number | null,
  pct: number | null,
): string | null {
  if (!session || level === null) return null;
  if (session.baselineLevel !== null && level > session.baselineLevel) {
    const gained = level - session.baselineLevel;
    return `+${gained} lvl`;
  }
  if (
    session.baselineLevel !== null &&
    level === session.baselineLevel &&
    pct !== null &&
    session.baselinePercentToNext !== null
  ) {
    const delta = Math.round(pct - session.baselinePercentToNext);
    if (delta > 0) return `+${delta}%`;
  }
  return null;
}

function nextDropReward(campaign: DropCampaignProgress) {
  return (
    campaign.rewards.find((r) => !r.claimed && r.readyToClaim) ??
    campaign.rewards
      .filter((r) => !r.claimed && r.progressMinutes < r.requiredMinutes)
      .sort((a, b) => a.requiredMinutes - b.requiredMinutes)[0] ??
    null
  );
}

function nextRewardLabel(campaign: DropCampaignProgress, nowMs: number): string | null {
  const reward = nextDropReward(campaign);
  if (!reward) return null;
  if (reward.readyToClaim) return `${reward.name} • Ready to claim`;
  const remaining = Math.max(0, reward.requiredMinutes - reward.progressMinutes);
  const etaIso = new Date(nowMs + remaining * 60_000).toISOString();
  return `${reward.name} • ${formatMinutesCompact(remaining)} left • ETA ${formatDateTimeCompact(etaIso)}`;
}

/** Twitch half of the Live Focus view; `compact` when the Kick session is shown too. */
function TwitchSessionSection({
  appState,
  status,
  nowMs,
  fallbackStartMs,
  compact,
  clockShift,
}: {
  appState: AppState;
  status: DesktopRuntimeStatus;
  nowMs: number;
  fallbackStartMs: number;
  compact: boolean;
  /** Burn-in guard offset for the clock; `null` leaves it in place. */
  clockShift: BurnInShift | null;
}) {
  const twitch = appState.twitch;
  const session = status.twitch?.activeSession ?? null;
  const startedMs = session ? Date.parse(session.startedAtIso) : fallbackStartMs;
  const elapsed = formatElapsedClock(nowMs - (Number.isFinite(startedMs) ? startedMs : fallbackStartMs));
  const slug = twitch?.runtime.activeChannelSlug ?? null;
  const username = twitch?.runtime.username ?? null;
  const playing = twitch?.runtime.playbackState === 'playing';
  const chestsClaimed = twitch?.runtime.channelPointsClaimedCount ?? 0;
  const pointsGained = session?.channelPointsGained ?? 0;

  const campaigns = status.twitch?.dropsCampaigns ?? twitch?.dropsCampaigns ?? [];
  const activeId = status.twitch?.activeDropCampaignId ?? null;
  const campaign = activeId ? (campaigns.find((c) => c.id === activeId) ?? null) : null;
  const campaignPct =
    campaign && campaign.maxRequiredMinutes > 0
      ? clampPct((campaign.progressMinutes / campaign.maxRequiredMinutes) * 100)
      : 0;
  const nextText = campaign ? nextRewardLabel(campaign, nowMs) : null;
  const recentGains = session?.recentGains ?? [];

  return (
    <section
      className={compact ? 'kd-session-twitch kd-session-twitch-compact' : 'kd-session-twitch'}
      aria-label="Twitch session"
    >
      <div className="kd-session-status">
        <span className="kd-session-badge kd-session-badge-twitch">
          <span
            className={playing ? 'kd-session-dot' : 'kd-session-dot kd-session-dot-idle'}
            aria-hidden="true"
          />
          TWITCH LIVE
        </span>
        {slug ? (
          <a
            className="kd-session-chip kd-session-chip-link kd-session-chip-link-twitch kd-mono"
            href={twitchChannelUrl(slug)}
            target="_blank"
            rel={EXTERNAL_LINK_REL}
            title={`Open #${slug} on Twitch`}
          >
            {`#${slug}`}
          </a>
        ) : (
          <span className="kd-session-chip kd-mono" title="Active Twitch channel">
            #searching…
          </span>
        )}
        {username && (
          <span className="kd-session-chip kd-mono" title="Twitch account">
            {`@${username}`}
          </span>
        )}
      </div>

      <div className="kd-session-timer-wrap" style={clockShift ? shiftStyle(clockShift) : undefined}>
        <div className="kd-session-label">Twitch session time</div>
        <div
          className={compact ? 'kd-session-timer kd-session-timer-sm kd-mono' : 'kd-session-timer kd-mono'}
          role="timer"
          aria-live="off"
        >
          {elapsed}
        </div>
      </div>

      <div className="kd-session-kpis">
        <div className="kd-session-kpi">
          <div className="kd-session-kpi-label">Watch Time Gained</div>
          <div className="kd-session-kpi-value kd-mono">
            {formatGainedMinutes(session?.watchMinutesGained ?? 0)}
          </div>
        </div>
        <div className="kd-session-kpi">
          <div className="kd-session-kpi-label">Drops Claimed</div>
          <div className="kd-session-kpi-value kd-mono">+{session?.dropsClaimedGained ?? 0}</div>
          <div className="kd-session-kpi-sub">this session</div>
        </div>
        <div className="kd-session-kpi">
          <div className="kd-session-kpi-label">Channel Points Chests Claimed</div>
          <div className="kd-session-kpi-value kd-mono">{chestsClaimed}</div>
          <div className="kd-session-kpi-sub">total</div>
        </div>
        <div className="kd-session-kpi">
          <div className="kd-session-kpi-label">Channel Points Gained</div>
          <div className="kd-session-kpi-value kd-mono">+{pointsGained.toLocaleString()}</div>
          <div className="kd-session-kpi-sub">this session</div>
        </div>
      </div>

      {campaign && (
        <div className="kd-session-drop" aria-label="Active Twitch drop target">
          <div className="kd-row" style={{ gap: '10px', flexWrap: 'wrap' }}>
            <div>
              <div className="kd-session-label">Twitch Drop Target</div>
              <div className="kd-session-drop-name">{campaign.name}</div>
              <div className="kd-muted" style={{ fontSize: '12px' }}>
                {campaign.categoryName}
              </div>
            </div>
            <div className="kd-mono kd-session-drop-progress">
              {formatMinutesCompact(campaign.progressMinutes)} /{' '}
              {formatMinutesCompact(campaign.maxRequiredMinutes)}
            </div>
          </div>
          <div className="kd-bar-track" style={{ marginTop: '10px' }}>
            <div className="kd-bar-fill kd-session-bar" style={{ width: `${campaignPct}%` }} />
          </div>
          {nextText && <div className="kd-session-drop-next kd-mono">Next: {nextText}</div>}
        </div>
      )}

      {recentGains.length > 0 && (
        <div className="kd-session-gains" aria-label="Recent Twitch gains">
          {recentGains.map((gain, idx) => (
            <span key={`${gain}-${idx}`} className="kd-session-gain">
              {gain}
            </span>
          ))}
        </div>
      )}
    </section>
  );
}

/** Compact Auto-Chat readout for the focus view: state, last messages sent, what is next. */
function AutoChatSessionPanel({ appState, nowMs }: { appState: AppState; nowMs: number }) {
  const autoChat = appState.autoChat;
  if (!autoChat || (!autoChat.config.enabled && autoChat.runtime.log.length === 0)) return null;
  const { config, runtime } = autoChat;
  const pausedUntilMs = config.pausedUntilIso ? Date.parse(config.pausedUntilIso) : Number.NaN;
  const paused = nowMs < pausedUntilMs;
  const stateLabel = !config.enabled ? 'OFF' : paused ? `PAUSED until ${formatAutoChatMoment(pausedUntilMs, nowMs)}` : 'ON';
  const recent = [...runtime.log].reverse().slice(0, 4);
  const next = config.enabled && !paused ? nextScheduledLine(autoChat) : null;
  return (
    <section className="kd-session-drop" aria-label="Auto-Chat">
      <div className="kd-row" style={{ gap: '10px', flexWrap: 'wrap' }}>
        <div className="kd-session-label">Auto-Chat</div>
        <span
          className={config.enabled && !paused ? 'kd-badge kd-pill-live kd-mono' : 'kd-badge kd-pill-muted kd-mono'}
        >
          {stateLabel}
        </span>
      </div>
      {recent.length === 0 ? (
        <div className="kd-muted" style={{ fontSize: '12px', marginTop: '8px' }}>
          Nothing sent yet.
        </div>
      ) : (
        <ul style={{ listStyle: 'none', margin: '8px 0 0', padding: 0, display: 'grid', gap: '4px' }}>
          {recent.map((entry) => (
            <li
              key={`${entry.at}-${entry.text}`}
              style={{ display: 'flex', gap: '10px', alignItems: 'baseline', fontSize: '13px' }}
            >
              <span className="kd-meta-sm kd-mono" style={{ flex: '0 0 74px' }} title={formatDateTimeCompact(entry.at)}>
                {formatAgo(entry.at, nowMs)}
              </span>
              <span style={{ flex: '1 1 auto', minWidth: 0, overflowWrap: 'anywhere' }}>{entry.text}</span>
              <span className="kd-meta-sm" style={{ flex: '0 0 auto' }}>
                {entry.channelSlug ?? 'chat'}
                {AUTO_CHAT_SOURCE_LABEL[entry.source] ? ` · ${AUTO_CHAT_SOURCE_LABEL[entry.source]}` : ''}
              </span>
            </li>
          ))}
        </ul>
      )}
      {next && <div className="kd-session-drop-next kd-mono">Next: {next}</div>}
    </section>
  );
}

export function ActiveSessionOverlay({
  appState,
  status,
  busy = false,
  nowMsOverride,
  onShowDashboard,
  onPreviewKickWindow,
  onStopPlayer,
  onPreviewTwitchWindow,
  onStopTwitchPlayer,
  availableUpdate,
  installingUpdate = false,
  onInstallUpdate,
  onDismissUpdate,
}: ActiveSessionOverlayProps) {
  const nowMs = useLiveNow(nowMsOverride);
  // Fallback start for the brief window before the main process reports a session.
  const [mountedAtMs] = useState<number>(() => nowMsOverride ?? Date.now());
  const session = status.activeSession;
  const startedMs = session ? Date.parse(session.startedAtIso) : mountedAtMs;
  const elapsed = formatElapsedClock(nowMs - (Number.isFinite(startedMs) ? startedMs : mountedAtMs));

  const channelSlug = appState.keeperRuntime.activeChannelSlug;
  const playback = appState.keeperRuntime.playbackState;
  const memoryText =
    status.workerMemoryMb !== null && Number.isFinite(status.workerMemoryMb)
      ? `${Math.round(status.workerMemoryMb)} MB`
      : '-- MB';

  const profile = appState.profileProgress;
  const level = profile?.level ?? null;
  const pct = profile?.percentToNextLevel ?? null;
  const levelDelta = describeLevelDelta(session, level, pct);

  const campaign = status.activeDropCampaignId
    ? (status.dropsCampaigns ?? []).find((c) => c.id === status.activeDropCampaignId) ?? null
    : null;
  const campaignPct =
    campaign && campaign.maxRequiredMinutes > 0
      ? clampPct((campaign.progressMinutes / campaign.maxRequiredMinutes) * 100)
      : 0;
  const nextRewardText = campaign ? nextRewardLabel(campaign, nowMs) : null;

  const recentGains = session?.recentGains ?? [];

  // Twitch-only sessions hide the Kick blocks; with neither enabled, keep the Kick view.
  const showTwitch = Boolean(appState.twitch?.config.enabled);
  const showKick = appState.keeperConfig.enabled || !showTwitch;

  // Burn-in guard: drift the whole layout gently and the big clocks on wider orbits.
  // Static renders (nowMsOverride) stay put so markup is deterministic.
  const [burnInGuard, setBurnInGuard] = useState<boolean>(readBurnInPreference);
  const burnInLive = burnInGuard && nowMsOverride === undefined;
  const burnInStep = useBurnInStep(burnInLive);
  const innerShift = burnInLive ? computeBurnInShift(burnInStep, 18, 12) : NO_SHIFT;
  const kickClockShift = burnInLive ? computeBurnInShift(burnInStep * 1.7, 42, 14) : NO_SHIFT;
  const twitchClockShift = burnInLive
    ? computeBurnInShift(burnInStep * 1.7 + 3, showKick ? 24 : 42, showKick ? 8 : 14)
    : NO_SHIFT;
  const ambientShift = burnInLive ? computeBurnInShift(burnInStep * 0.8, 10, 6) : NO_SHIFT;
  const overlayStyle = burnInLive
    ? ({
        '--kd-glow-x': `${50 + ambientShift.x}%`,
        '--kd-glow-y': `${ambientShift.y}%`,
      } as CSSProperties)
    : undefined;
  const toggleBurnInGuard = (): void => {
    setBurnInGuard((on) => {
      writeBurnInPreference(!on);
      return !on;
    });
  };

  return (
    <div className="kd-session-overlay" role="region" aria-label="Active session" style={overlayStyle}>
      <div className="kd-session-inner" style={burnInLive ? shiftStyle(innerShift) : undefined}>
        {availableUpdate && (
          <div className="kd-update-banner kd-update-banner-compact" role="status">
            <div className="kd-update-banner-text">
              <span className="kd-update-banner-dot" aria-hidden="true" />
              <span>
                <strong>Update available:</strong> v{availableUpdate.latestVersion}{' '}
                <span className="kd-muted">(current v{availableUpdate.currentVersion})</span>
              </span>
            </div>
            <div className="kd-update-banner-actions">
              <button
                type="button"
                className="kd-btn kd-btn-primary"
                disabled={installingUpdate}
                onClick={onInstallUpdate}
              >
                {installingUpdate ? 'Downloading…' : 'Download & Install'}
              </button>
              <button type="button" className="kd-btn" onClick={onDismissUpdate}>
                Later
              </button>
            </div>
          </div>
        )}

        {showKick && (
          <>
            <div className="kd-session-status">
              <span className="kd-session-badge">
                <span
                  className={playback === 'playing' ? 'kd-session-dot' : 'kd-session-dot kd-session-dot-idle'}
                  aria-hidden="true"
                />
                LIVE SESSION
              </span>
              {channelSlug ? (
                <a
                  className="kd-session-chip kd-session-chip-link kd-mono"
                  href={kickChannelUrl(channelSlug)}
                  target="_blank"
                  rel={EXTERNAL_LINK_REL}
                  title={`Open #${channelSlug} on Kick`}
                >
                  {`#${channelSlug}`}
                </a>
              ) : (
                <span className="kd-session-chip kd-mono" title="Active channel">
                  #searching…
                </span>
              )}
              <span className="kd-session-chip kd-mono" title="Background Kick worker memory">
                {memoryText}
              </span>
            </div>

            <div
              className="kd-session-timer-wrap"
              style={burnInLive ? shiftStyle(kickClockShift) : undefined}
            >
              <div className="kd-session-label">Session time</div>
              <div className="kd-session-timer kd-mono" role="timer" aria-live="off">
                {elapsed}
              </div>
            </div>

            <section aria-label="Gained this session">
              <div className="kd-session-label">Gained this session</div>
              <div className="kd-session-kpis">
                <div className="kd-session-kpi">
                  <div className="kd-session-kpi-label">Watch Time Gained</div>
                  <div className="kd-session-kpi-value kd-mono">
                    {formatGainedMinutes(session?.watchMinutesGained ?? 0)}
                  </div>
                </div>
                <div className="kd-session-kpi">
                  <div className="kd-session-kpi-label">Level &amp; XP</div>
                  <div className="kd-session-kpi-value kd-mono">
                    {level !== null ? `Lvl ${level} • ${Math.round(clampPct(pct))}%` : 'Lvl --'}
                    {levelDelta && <span className="kd-session-delta">{levelDelta}</span>}
                  </div>
                  <div className="kd-bar-track" style={{ marginTop: '10px' }}>
                    <div
                      className="kd-bar-fill kd-session-bar"
                      style={{ width: `${clampPct(pct)}%` }}
                    />
                  </div>
                </div>
                <div className="kd-session-kpi">
                  <div className="kd-session-kpi-label">Drops Claimed</div>
                  <div className="kd-session-kpi-value kd-mono">+{session?.dropsClaimedGained ?? 0}</div>
                  <div className="kd-session-kpi-sub">this session</div>
                </div>
                <div className="kd-session-kpi">
                  <div className="kd-session-kpi-label">Rewards Unpacked</div>
                  <div className="kd-session-kpi-value kd-mono">+{session?.rewardsGained ?? 0}</div>
                  <div className="kd-session-kpi-sub">this session</div>
                </div>
              </div>
            </section>

            <AutoChatSessionPanel appState={appState} nowMs={nowMs} />

            {campaign && (
              <section className="kd-session-drop" aria-label="Active drop target">
                <div className="kd-row" style={{ gap: '10px', flexWrap: 'wrap' }}>
                  <div>
                    <div className="kd-session-label">Active Drop Target</div>
                    <div className="kd-session-drop-name">{campaign.name}</div>
                    <div className="kd-muted" style={{ fontSize: '12px' }}>
                      {campaign.categoryName}
                    </div>
                  </div>
                  <div className="kd-mono kd-session-drop-progress">
                    {formatMinutesCompact(campaign.progressMinutes)} /{' '}
                    {formatMinutesCompact(campaign.maxRequiredMinutes)}
                  </div>
                </div>
                <div className="kd-bar-track" style={{ marginTop: '10px' }}>
                  <div className="kd-bar-fill kd-session-bar" style={{ width: `${campaignPct}%` }} />
                </div>
                {nextRewardText && (
                  <div className="kd-session-drop-next kd-mono">Next: {nextRewardText}</div>
                )}
              </section>
            )}

            {recentGains.length > 0 && (
              <section aria-label="Recent gains">
                <div className="kd-session-label">Recent Gains</div>
                <div className="kd-session-gains">
                  {recentGains.map((gain, idx) => (
                    <span key={`${gain}-${idx}`} className="kd-session-gain">
                      {gain}
                    </span>
                  ))}
                </div>
              </section>
            )}
          </>
        )}

        {showTwitch && (
          <TwitchSessionSection
            appState={appState}
            status={status}
            nowMs={nowMs}
            fallbackStartMs={mountedAtMs}
            compact={showKick}
            clockShift={burnInLive ? twitchClockShift : null}
          />
        )}

        <div className="kd-session-controls">
          <button type="button" className="kd-btn kd-btn-primary" onClick={onShowDashboard}>
            Show Full Dashboard
          </button>
          {showKick && (
            <>
              <button type="button" className="kd-btn" disabled={busy} onClick={onPreviewKickWindow}>
                Preview Kick Window
              </button>
              <button type="button" className="kd-btn kd-btn-danger" disabled={busy} onClick={onStopPlayer}>
                Stop Background Player
              </button>
            </>
          )}
          {showTwitch && (
            <>
              <button
                type="button"
                className="kd-btn kd-btn-twitch"
                disabled={busy || !onPreviewTwitchWindow}
                onClick={onPreviewTwitchWindow}
              >
                Preview Twitch Window
              </button>
              <button
                type="button"
                className="kd-btn kd-btn-danger"
                disabled={busy || !onStopTwitchPlayer}
                onClick={onStopTwitchPlayer}
              >
                Stop Twitch Player
              </button>
            </>
          )}
          <button
            type="button"
            className={burnInGuard ? 'kd-btn kd-btn-burnin kd-btn-burnin-on' : 'kd-btn kd-btn-burnin'}
            aria-pressed={burnInGuard}
            title="Gently drifts the clock and cards a few pixels every ~40 seconds so nothing sits on the same pixels for hours. Prevents monitor / OLED burn-in."
            onClick={toggleBurnInGuard}
          >
            <span className="kd-burnin-dot" aria-hidden="true" />
            {`Burn-In Guard: ${burnInGuard ? 'ON' : 'OFF'}`}
          </button>
        </div>
      </div>
    </div>
  );
}
