import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { AppState } from '@kick-tracker/core';
import { KICK_THEME } from '../../shared/theme.js';
import {
  computeHudPositionClamped,
  deriveTrackerMetrics,
  formatMsCountdown,
  formatWatchSeconds,
  getChannelWatchSummary,
  loadInitialTrackerState,
  sendRuntimeRequest,
  subscribeTrackerStorage,
  type KeeperBadgeTone,
} from '../../shared/trackerView.js';
import { extractChannelSlugFromUrl } from '../playerMonitor.js';

export interface HudAppProps {
  initialState?: AppState;
  nowMsOverride?: number;
  currentChannelSlugOverride?: string | null;
}

const BADGE_STYLE_BY_TONE: Record<KeeperBadgeTone, string> = {
  accent: 'kt-badge kt-badge-accent',
  info: 'kt-badge kt-badge-info',
  danger: 'kt-badge kt-badge-danger',
  warning: 'kt-badge kt-badge-warning',
  muted: 'kt-badge kt-badge-muted',
};

export const HUD_SHADOW_STYLES = `
  :host {
    all: initial;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
    color: ${KICK_THEME.colors.text};
  }

  *, *::before, *::after {
    box-sizing: border-box;
  }

  .kt-hud {
    position: fixed;
    pointer-events: auto;
    background: ${KICK_THEME.bg};
    color: ${KICK_THEME.colors.text};
    border: 1px solid ${KICK_THEME.border};
    border-radius: 12px;
    box-shadow: 0 10px 28px rgba(0, 0, 0, 0.55);
    user-select: none;
    touch-action: none;
    font-size: 12px;
    line-height: 1.35;
  }

  .kt-pill {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 6px 10px;
    border-radius: 999px;
    cursor: grab;
    max-width: calc(100vw - 16px);
    white-space: nowrap;
  }

  .kt-pill:active,
  .kt-card-header:active {
    cursor: grabbing;
  }

  .kt-card {
    width: 312px;
    max-width: calc(100vw - 16px);
    padding: 10px 12px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .kt-card-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    cursor: grab;
    padding-bottom: 6px;
    border-bottom: 1px solid ${KICK_THEME.border};
  }

  .kt-title-row {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }

  .kt-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: ${KICK_THEME.accent};
    flex-shrink: 0;
  }

  .kt-mono {
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-variant-numeric: tabular-nums;
  }

  .kt-sep {
    color: ${KICK_THEME.border};
  }

  .kt-muted {
    color: ${KICK_THEME.mutedText};
  }

  .kt-accent {
    color: ${KICK_THEME.accent};
  }

  .kt-badge {
    display: inline-flex;
    align-items: center;
    padding: 2px 7px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 600;
    border: 1px solid transparent;
    flex-shrink: 0;
  }

  .kt-badge-accent {
    background: rgba(83, 252, 24, 0.14);
    color: ${KICK_THEME.accent};
    border-color: rgba(83, 252, 24, 0.35);
  }

  .kt-badge-info {
    background: rgba(59, 130, 246, 0.15);
    color: #60A5FA;
    border-color: rgba(59, 130, 246, 0.35);
  }

  .kt-badge-danger {
    background: rgba(239, 68, 68, 0.16);
    color: ${KICK_THEME.colors.danger};
    border-color: rgba(239, 68, 68, 0.4);
  }

  .kt-badge-warning {
    background: rgba(245, 158, 11, 0.16);
    color: ${KICK_THEME.colors.warning};
    border-color: rgba(245, 158, 11, 0.4);
  }

  .kt-badge-muted {
    background: ${KICK_THEME.card};
    color: ${KICK_THEME.mutedText};
    border-color: ${KICK_THEME.border};
  }

  .kt-section {
    background: ${KICK_THEME.card};
    border: 1px solid ${KICK_THEME.border};
    border-radius: 8px;
    padding: 8px 10px;
    display: flex;
    flex-direction: column;
    gap: 5px;
  }

  .kt-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .kt-bar-track {
    width: 100%;
    height: 5px;
    border-radius: 999px;
    background: ${KICK_THEME.bg};
    border: 1px solid ${KICK_THEME.border};
    overflow: hidden;
  }

  .kt-bar-fill {
    height: 100%;
    background: ${KICK_THEME.accent};
    transition: width 150ms ease;
  }

  .kt-actions {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .kt-btn {
    appearance: none;
    border: 1px solid ${KICK_THEME.border};
    background: ${KICK_THEME.card};
    color: ${KICK_THEME.colors.text};
    border-radius: 7px;
    padding: 4px 8px;
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
    line-height: 1.2;
  }

  .kt-btn:hover {
    border-color: ${KICK_THEME.mutedText};
  }

  .kt-btn-primary {
    background: ${KICK_THEME.accent};
    color: ${KICK_THEME.bg};
    border-color: ${KICK_THEME.accent};
    flex: 1;
  }

  .kt-btn-primary:hover {
    opacity: 0.92;
    border-color: ${KICK_THEME.accent};
  }

  .kt-btn-icon {
    padding: 3px 7px;
    font-size: 11px;
  }

  .kt-warn-text {
    color: ${KICK_THEME.colors.warning};
  }
`;

export function HudApp({
  initialState,
  nowMsOverride,
  currentChannelSlugOverride,
}: HudAppProps) {
  const [appState, setAppState] = useState<AppState | null>(initialState ?? null);
  const [nowMs, setNowMs] = useState<number>(() => nowMsOverride ?? Date.now());
  const [currentUrlSlug, setCurrentUrlSlug] = useState<string | null>(() => {
    if (currentChannelSlugOverride !== undefined) {
      return currentChannelSlugOverride;
    }
    if (typeof window !== 'undefined') {
      return extractChannelSlugFromUrl(window.location.href);
    }
    return null;
  });
  const [dragPos, setDragPos] = useState<{ x: number; y: number } | null>(null);

  const panelRef = useRef<HTMLDivElement | null>(null);
  const dragSessionRef = useRef<{
    pointerId: number;
    startPointerX: number;
    startPointerY: number;
    originX: number;
    originY: number;
    moved: boolean;
    latestPos: { x: number; y: number };
  } | null>(null);

  useEffect(() => {
    if (initialState !== undefined) {
      setAppState(initialState);
      return;
    }

    let mounted = true;
    void loadInitialTrackerState().then(({ state }) => {
      if (mounted) {
        setAppState(state);
      }
    });

    const unsubscribe = subscribeTrackerStorage((nextState) => {
      if (mounted) {
        setAppState(nextState);
      }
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
    const timer = setInterval(() => {
      setNowMs(Date.now());
      if (currentChannelSlugOverride === undefined && typeof window !== 'undefined') {
        setCurrentUrlSlug(extractChannelSlugFromUrl(window.location.href));
      }
    }, 15_000);
    return () => clearInterval(timer);
  }, [nowMsOverride, currentChannelSlugOverride]);

  useEffect(() => {
    if (currentChannelSlugOverride !== undefined || typeof window === 'undefined') {
      return;
    }
    const syncUrlSlug = (): void => {
      setCurrentUrlSlug(extractChannelSlugFromUrl(window.location.href));
    };
    window.addEventListener('popstate', syncUrlSlug);
    return () => window.removeEventListener('popstate', syncUrlSlug);
  }, [currentChannelSlugOverride]);

  if (!appState || !appState.uiPrefs.hudVisible) {
    return null;
  }

  const effectiveNowMs = nowMsOverride ?? nowMs;
  const metrics = deriveTrackerMetrics(appState, effectiveNowMs);
  const channelSummary = getChannelWatchSummary(
    appState,
    currentChannelSlugOverride ?? currentUrlSlug,
    effectiveNowMs,
  );

  const collapsed = appState.uiPrefs.hudCollapsed;
  const viewport =
    typeof window !== 'undefined'
      ? { width: window.innerWidth, height: window.innerHeight }
      : { width: 1280, height: 720 };
  const estimatedSize = collapsed
    ? { width: 420, height: 40 }
    : { width: 312, height: 220 };
  const clampedPosition = computeHudPositionClamped(
    dragPos ?? appState.uiPrefs.hudPosition,
    viewport,
    estimatedSize,
  );

  const updateUiPrefs = (patch: Partial<AppState['uiPrefs']>): void => {
    setAppState((prev) =>
      prev
        ? {
            ...prev,
            uiPrefs: {
              ...prev.uiPrefs,
              ...patch,
              hudPosition: patch.hudPosition
                ? { ...prev.uiPrefs.hudPosition, ...patch.hudPosition }
                : prev.uiPrefs.hudPosition,
            },
          }
        : prev,
    );
    void sendRuntimeRequest({ type: 'UPDATE_UI_PREFS', patch });
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLElement>): void => {
    if (event.button !== 0) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('button, input, select, a')) {
      return;
    }

    const origin = clampedPosition;
    dragSessionRef.current = {
      pointerId: event.pointerId,
      startPointerX: event.clientX,
      startPointerY: event.clientY,
      originX: origin.x,
      originY: origin.y,
      moved: false,
      latestPos: origin,
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLElement>): void => {
    const session = dragSessionRef.current;
    if (!session || session.pointerId !== event.pointerId) return;

    const dx = event.clientX - session.startPointerX;
    const dy = event.clientY - session.startPointerY;
    if (!session.moved && Math.hypot(dx, dy) < 4) {
      return;
    }
    session.moved = true;

    const rect = panelRef.current?.getBoundingClientRect();
    const panelSize =
      rect && rect.width > 0 && rect.height > 0
        ? { width: rect.width, height: rect.height }
        : estimatedSize;
    const nextPos = computeHudPositionClamped(
      { x: session.originX + dx, y: session.originY + dy },
      { width: window.innerWidth, height: window.innerHeight },
      panelSize,
    );
    session.latestPos = nextPos;
    setDragPos(nextPos);
  };

  const finishDrag = (event: ReactPointerEvent<HTMLElement>): void => {
    const session = dragSessionRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    dragSessionRef.current = null;
    try {
      event.currentTarget.releasePointerCapture?.(event.pointerId);
    } catch {
      // Ignore if pointer capture already released.
    }
    if (session.moved) {
      const committed = session.latestPos;
      setDragPos(null);
      updateUiPrefs({ hudPosition: committed });
    }
  };

  const xpRateText = `${Math.round(metrics.calibration.effectiveXpPerHour)} XP/hr`;
  const badgeClass = BADGE_STYLE_BY_TONE[metrics.keeperBadge.tone];

  if (collapsed) {
    return (
      <div
        ref={panelRef}
        className="kt-hud kt-pill"
        data-testid="kick-hud-collapsed"
        style={{ left: `${clampedPosition.x}px`, top: `${clampedPosition.y}px` }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishDrag}
        onPointerCancel={finishDrag}
      >
        <span className="kt-dot" />
        <span className="kt-mono">{metrics.levelSummaryText}</span>
        <span className="kt-sep">|</span>
        <span className="kt-mono kt-accent">{xpRateText}</span>
        <span className="kt-sep">|</span>
        <span className="kt-mono">{metrics.caseProgressLabel}</span>
        <span className={badgeClass}>{metrics.keeperBadge.label}</span>
        <button
          type="button"
          className="kt-btn kt-btn-icon"
          onClick={() => updateUiPrefs({ hudCollapsed: false })}
          title="Expand HUD"
        >
          Expand
        </button>
      </div>
    );
  }

  return (
    <div
      ref={panelRef}
      className="kt-hud kt-card"
      data-testid="kick-hud-expanded"
      style={{ left: `${clampedPosition.x}px`, top: `${clampedPosition.y}px` }}
    >
      <div
        className="kt-card-header"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishDrag}
        onPointerCancel={finishDrag}
      >
        <div className="kt-title-row">
          <span className="kt-dot" />
          <strong style={{ fontSize: '12px' }}>Kick Tracker</strong>
        </div>
        <span className={badgeClass}>{metrics.keeperBadge.label}</span>
      </div>

      <div className="kt-section">
        <div className="kt-row">
          <span className="kt-mono" style={{ fontWeight: 600 }}>
            {metrics.levelSummaryText}
          </span>
          <span className="kt-mono kt-accent" style={{ fontWeight: 600 }}>
            {xpRateText}
          </span>
        </div>
        <div className="kt-row">
          <span className={metrics.streak.streakWarningActive ? 'kt-warn-text kt-mono' : 'kt-mono'}>
            x{appState.streakState.currentStreakDays} • resets in{' '}
            {formatMsCountdown(metrics.streak.msUntilReset)}
          </span>
          <span className="kt-muted kt-mono">
            {appState.streakState.freezeCount} freeze
            {appState.streakState.freezeCount === 1 ? '' : 's'}
          </span>
        </div>
      </div>

      <div className="kt-section">
        <div className="kt-row">
          <span className="kt-muted">
            {appState.streakState.watchCaseName || '3h Watch Case'}
          </span>
          <span className="kt-mono">{metrics.caseProgressLabel}</span>
        </div>
        <div className="kt-bar-track">
          <div className="kt-bar-fill" style={{ width: `${metrics.casePercent}%` }} />
        </div>
        <div className="kt-row" style={{ marginTop: '2px' }}>
          <span className="kt-muted">
            {channelSummary.slug ? `#${channelSummary.slug}` : 'No active channel'}
          </span>
          <span className="kt-mono">
            {channelSummary.slug
              ? `${formatWatchSeconds(channelSummary.sessionSeconds)} session • ${formatWatchSeconds(channelSummary.totalSeconds)} total`
              : '--'}
          </span>
        </div>
      </div>

      <div className="kt-actions">
        <button
          type="button"
          className="kt-btn kt-btn-primary"
          onClick={() => void sendRuntimeRequest({ type: 'OPEN_DASHBOARD' })}
        >
          Open Dashboard
        </button>
        <button
          type="button"
          className="kt-btn"
          onClick={() => updateUiPrefs({ hudCollapsed: true })}
        >
          Collapse
        </button>
        <button
          type="button"
          className="kt-btn"
          onClick={() => updateUiPrefs({ hudVisible: false })}
        >
          Hide HUD
        </button>
      </div>
    </div>
  );
}
