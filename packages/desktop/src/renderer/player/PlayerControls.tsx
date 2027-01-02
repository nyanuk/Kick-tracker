import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import { Icon, type IconName } from '../components/Icon.js';

export interface PlayerControlsProps {
  /** A stream is loaded, so there is something to control. */
  ready: boolean;
  /** A channel is picked, live or not. */
  tuned: boolean;
  paused: boolean;
  muted: boolean;
  volume: number;
  latencySec: number | null;
  theatre: boolean;
  fullscreen: boolean;
  busy?: boolean;
  /** Quality, low latency and reload, shown from the settings button. */
  settings: ReactNode;
  onTogglePlay: () => void;
  onStop: () => void;
  onToggleMute: () => void;
  onVolume: (volume: number) => void;
  onJumpToLive: () => void;
  onPopOut: () => void;
  onToggleTheatre: () => void;
  onToggleFullscreen: () => void;
}

/** Further behind than this and the player no longer calls itself live. */
const LIVE_EDGE_SECONDS = 12;

function ControlButton({
  icon,
  label,
  onClick,
  disabled,
  pressed,
}: {
  icon: IconName;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  pressed?: boolean;
}) {
  return (
    <button
      type="button"
      className="kd-player-btn"
      title={label}
      aria-label={label}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
    >
      <Icon name={icon} size={18} />
    </button>
  );
}

/** The bar along the bottom of the stream. */
export function PlayerControls({
  ready,
  tuned,
  paused,
  muted,
  volume,
  latencySec,
  theatre,
  fullscreen,
  busy,
  settings,
  onTogglePlay,
  onStop,
  onToggleMute,
  onVolume,
  onJumpToLive,
  onPopOut,
  onToggleTheatre,
  onToggleFullscreen,
}: PlayerControlsProps) {
  const settingsRef = useRef<HTMLDetailsElement | null>(null);
  useEffect(() => {
    const close = (event: MouseEvent | KeyboardEvent): void => {
      const menu = settingsRef.current;
      if (!menu?.open) return;
      const outside = event instanceof MouseEvent && !menu.contains(event.target as Node);
      if (outside || (event instanceof KeyboardEvent && event.key === 'Escape')) menu.open = false;
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, []);
  const shown = muted ? 0 : volume;
  const atLive = !paused && (latencySec === null || latencySec <= LIVE_EDGE_SECONDS);
  return (
    <div className="kd-player-bar" role="group" aria-label="Player controls">
      <ControlButton
        icon={paused ? 'play' : 'pause'}
        label={paused ? 'Play (Space)' : 'Pause (Space)'}
        disabled={!ready}
        onClick={onTogglePlay}
      />
      <ControlButton icon="stop" label="Stop" disabled={busy || !tuned} onClick={onStop} />
      <ControlButton
        icon={shown === 0 ? 'muted' : 'volume'}
        label={muted ? 'Unmute (M)' : 'Mute (M)'}
        onClick={onToggleMute}
      />
      <input
        type="range"
        min={0}
        max={1}
        step={0.05}
        value={shown}
        aria-label="Volume"
        aria-valuetext={`${Math.round(shown * 100)}%`}
        className="kd-player-volume"
        style={{ '--kd-volume': `${shown * 100}%` } as CSSProperties}
        onChange={(e) => onVolume(Number(e.target.value))}
      />
      {ready && (
        <button
          type="button"
          className={`kd-player-live${atLive ? ' is-live' : ''}`}
          title="Jump to live"
          onClick={onJumpToLive}
        >
          Live
          {latencySec !== null && (
            <span className="kd-player-latency">{`${latencySec.toFixed(1)}s behind`}</span>
          )}
        </button>
      )}
      <span className="kd-player-space" />
      <details ref={settingsRef} className="kd-player-settings">
        <summary className="kd-player-btn" title="Settings" aria-label="Player settings">
          <Icon name="settings" size={18} />
        </summary>
        <div className="kd-player-menu">{settings}</div>
      </details>
      <ControlButton icon="popout" label="Pop out" disabled={!ready} onClick={onPopOut} />
      <ControlButton
        icon="theatre"
        label={theatre ? 'Leave theatre (T)' : 'Theatre (T)'}
        pressed={theatre}
        onClick={onToggleTheatre}
      />
      <ControlButton
        icon={fullscreen ? 'shrink' : 'expand'}
        label={fullscreen ? 'Leave fullscreen (F)' : 'Fullscreen (F)'}
        disabled={!ready}
        onClick={onToggleFullscreen}
      />
    </div>
  );
}
