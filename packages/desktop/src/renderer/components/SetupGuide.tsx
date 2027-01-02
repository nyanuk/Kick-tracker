import { Icon } from './Icon.js';
import { useMemo, useState, type ReactNode } from 'react';
import type { DashboardTabId } from '../DashboardApp.js';
import type {
  BrowserLoginTarget,
  DesktopRendererAction,
  DesktopStateSnapshot,
} from '../../shared/ipc.js';
import type { DesktopActionOutcome } from '../desktopView.js';
import { ModalPortal } from './ModalPortal.js';
import {
  BrowserSignInProgress,
  ExtensionSetupGuide,
  browserButtonLabel,
} from './BrowserSignIn.js';
import { RolePicker } from './RolePicker.js';
import {
  countSetupStepsRemaining,
  deriveSetupSteps,
  firstUnfinishedSetupStepIndex,
  type SetupStep,
  type SetupStepRequirement,
} from './setupGuideSteps.js';

export interface SetupGuideProps {
  snapshot: DesktopStateSnapshot;
  busy?: boolean;
  onDispatch: (action: DesktopRendererAction) => Promise<DesktopActionOutcome>;
  /** Jump to a tab; the guide closes first so the user lands on it. */
  onNavigateTab: (tab: DashboardTabId) => void;
  /** Close the guide and remember that it has been seen. */
  onClose: () => void;
}

const REQUIREMENT_LABEL: Record<SetupStepRequirement, string | null> = {
  required: 'Required',
  recommended: 'Recommended',
  optional: 'Optional',
  none: null,
};

function stepRailClass(step: SetupStep, isCurrent: boolean): string {
  const classes = ['kd-onboard-rail-item'];
  if (isCurrent) classes.push('kd-onboard-rail-item-current');
  if (step.done && step.requirement !== 'none') classes.push('kd-onboard-rail-item-done');
  return classes.join(' ');
}

/**
 * First-run setup guide: a step-by-step walk through everything Kicker
 * needs before it is useful. Every step reads the live snapshot, so a user who
 * is already part-way set up sees what is done and can skip ahead.
 */
export function SetupGuide({
  snapshot,
  busy,
  onDispatch,
  onNavigateTab,
  onClose,
}: SetupGuideProps) {
  const steps = useMemo(() => deriveSetupSteps(snapshot), [snapshot]);
  // Opened at the first thing that still needs doing, not always at page one.
  const [index, setIndex] = useState<number>(() => firstUnfinishedSetupStepIndex(steps));
  const [error, setError] = useState<string | null>(null);

  const clamped = Math.min(Math.max(index, 0), steps.length - 1);
  const step = steps[clamped];
  const remaining = countSetupStepsRemaining(steps);
  const isLast = clamped === steps.length - 1;

  const { appState, desktopConfig, status } = snapshot;
  const keeper = appState.keeperConfig;

  const run = async (action: DesktopRendererAction): Promise<void> => {
    setError(null);
    const res = await onDispatch(action);
    if (!res.ok) setError(res.error);
  };

  const goToTab = (tab: DashboardTabId): void => {
    onClose();
    onNavigateTab(tab);
  };

  const toggleRow = (
    label: string,
    description: string,
    checked: boolean,
    onChange: (next: boolean) => void,
  ): ReactNode => (
    <label className="kd-toggle-row">
      <div>
        <div style={{ fontWeight: 600 }}>{label}</div>
        <div className="kd-muted" style={{ fontSize: '12px' }}>
          {description}
        </div>
      </div>
      <input
        type="checkbox"
        checked={checked}
        disabled={busy}
        onChange={(e) => onChange(e.target.checked)}
      />
    </label>
  );

  const renderBody = (): ReactNode => {
    switch (step.id) {
      case 'welcome':
        return (
          <div className="kd-stack" style={{ gap: '12px' }}>
            <ul className="kd-steps">
              <li>A hidden Kick player banks watch time while you do something else.</li>
              <li>Daily and 3-hour reward cases are opened for you once they are ready.</li>
              <li>Drop campaigns are planned by deadline so none of them expire unfinished.</li>
              <li>Badges, emotes and XP are tracked across every account you add.</li>
            </ul>
            <div className="kd-muted" style={{ fontSize: '12px' }}>
              {remaining === 0
                ? 'Everything below is already set up — have a look anyway, or close the guide.'
                : `${remaining} ${remaining === 1 ? 'thing needs' : 'things need'} setting up. Each step shows whether it is already done, so you can skip what you have.`}
            </div>
          </div>
        );

      case 'role':
        return (
          <RolePicker
            roles={desktopConfig.roles}
            disabled={busy}
            onChange={(roles) => void run({ type: 'UPDATE_DESKTOP_CONFIG', patch: { roles } })}
          />
        );

      case 'account':
        return (
          <div className="kd-stack" style={{ gap: '12px' }}>
            {status.browserAuth?.phase !== 'idle' && (
              <BrowserSignInProgress auth={status.browserAuth} />
            )}
            {status.browserAuth?.message && (
              <div className="kd-signin-message">{status.browserAuth.message}</div>
            )}
            {step.done ? (
              <div className="kd-row" style={{ gap: '8px', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="kd-btn"
                  disabled={busy}
                  onClick={() => void run({ type: 'SYNC_ACCOUNT_NOW' })}
                >
                  Sync account now
                </button>
                <button type="button" className="kd-btn" onClick={() => goToTab('kick-settings')}>
                  Open Kick settings
                </button>
              </div>
            ) : (
              <div className="kd-row" style={{ gap: '8px', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="kd-btn kd-btn-primary"
                  disabled={busy}
                  onClick={() => void run({ type: 'OPEN_IN_APP_LOGIN' })}
                >
                  Sign in with email &amp; password
                </button>
                <button
                  type="button"
                  className="kd-btn"
                  disabled={busy}
                  onClick={() => void run({ type: 'START_BROWSER_LOGIN' })}
                >
                  {`Sign in with ${browserButtonLabel(status.browserAuth?.browser)}`}
                </button>
              </div>
            )}
          </div>
        );

      case 'extension':
        return (
          <div className="kd-stack" style={{ gap: '12px' }}>
            <ExtensionSetupGuide
              auth={status.browserAuth}
              busy={busy}
              onCopy={(what: 'extensions_url' | 'extension_folder', browser?: BrowserLoginTarget) =>
                onDispatch({ type: 'COPY_SIGN_IN_HELP', what, ...(browser ? { browser } : {}) })
              }
              onOpenFolder={() => onDispatch({ type: 'OPEN_EXTENSION_FOLDER' })}
              onRetry={(browser?: BrowserLoginTarget) =>
                onDispatch({ type: 'START_BROWSER_LOGIN', ...(browser ? { browser } : {}) })
              }
            />
          </div>
        );

      case 'channels':
        return (
          <div className="kd-stack" style={{ gap: '12px' }}>
            {keeper.priorityChannels.length > 0 && (
              <div className="kd-row" style={{ gap: '6px', flexWrap: 'wrap' }}>
                {keeper.priorityChannels.map((slug, i) => (
                  <span key={slug} className="kd-badge kd-mono">
                    {i + 1}. #{slug}
                  </span>
                ))}
              </div>
            )}
            <div className="kd-row" style={{ gap: '8px', flexWrap: 'wrap' }}>
              <button
                type="button"
                className={step.done ? 'kd-btn' : 'kd-btn kd-btn-primary'}
                onClick={() => goToTab('channels')}
              >
                {step.done ? 'Edit channels' : 'Pick channels'}
              </button>
              <button type="button" className="kd-btn" onClick={() => goToTab('watch')}>
                Open the player
              </button>
            </div>
          </div>
        );

      case 'drops':
        return (
          <div className="kd-stack" style={{ gap: '12px' }}>
            {toggleRow(
              'Automatic drop farming',
              'Scan Kick drop campaigns and park the background player on an eligible channel.',
              keeper.autoDropsEnabled,
              (next) =>
                void run({ type: 'KEEPER_UPDATE_CONFIG', patch: { autoDropsEnabled: next } }),
            )}
            <div className="kd-row" style={{ gap: '8px', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="kd-btn"
                disabled={busy}
                onClick={() => void run({ type: 'SCAN_DROPS_NOW' })}
              >
                Scan drops now
              </button>
              <button type="button" className="kd-btn" onClick={() => goToTab('drops')}>
                Open drops
              </button>
            </div>
          </div>
        );

      case 'rewards':
        return (
          <div className="kd-stack" style={{ gap: '12px' }}>
            {toggleRow(
              'Auto-claim daily & 3-hour cases',
              'Open the daily reward and the 3-hour watch case as soon as they are ready.',
              keeper.autoClaimEnabled,
              (next) =>
                void run({ type: 'KEEPER_UPDATE_CONFIG', patch: { autoClaimEnabled: next } }),
            )}
            {toggleRow(
              'Auto-claim finished drops',
              'Claim a drop reward the moment its watch requirement is met.',
              keeper.autoClaimDropsEnabled,
              (next) =>
                void run({ type: 'KEEPER_UPDATE_CONFIG', patch: { autoClaimDropsEnabled: next } }),
            )}
            <button type="button" className="kd-btn" onClick={() => goToTab('rewards')}>
              Open rewards
            </button>
          </div>
        );

      case 'auto-chat':
        return (
          <div className="kd-stack" style={{ gap: '12px' }}>
            <div className="kd-muted" style={{ fontSize: '12px' }}>
              Auto-Chat needs at least one message of your own before it can be switched on.
            </div>
            <button
              type="button"
              className={step.done ? 'kd-btn' : 'kd-btn kd-btn-primary'}
              onClick={() => goToTab('auto-chat')}
            >
              {step.done ? 'Edit Auto-Chat' : 'Set up Auto-Chat'}
            </button>
          </div>
        );

      case 'background':
        return (
          <div className="kd-stack" style={{ gap: '12px' }}>
            {toggleRow(
              'Auto-start farming when the PC is idle',
              `Start signed-in background players after ${desktopConfig.autoStartOnIdleMinutes} minutes of inactivity.`,
              desktopConfig.autoStartOnIdleEnabled,
              (next) =>
                void run({
                  type: 'UPDATE_DESKTOP_CONFIG',
                  patch: { autoStartOnIdleEnabled: next },
                }),
            )}
            {toggleRow(
              'Start minimized to the system tray',
              'Launch without opening the dashboard window.',
              desktopConfig.startMinimizedToTray,
              (next) =>
                void run({ type: 'UPDATE_DESKTOP_CONFIG', patch: { startMinimizedToTray: next } }),
            )}
          </div>
        );

      case 'done':
        return (
          <div className="kd-stack" style={{ gap: '12px' }}>
            <ul className="kd-steps">
              {steps
                .filter((s) => s.requirement !== 'none')
                .map((s) => (
                  <li key={s.id}>
                    <strong>{s.title}</strong> — {s.statusLabel}
                  </li>
                ))}
            </ul>
            {remaining > 0 && (
              <div className="kd-muted" style={{ fontSize: '12px' }}>
                {remaining} {remaining === 1 ? 'step is' : 'steps are'} still unset. You can come
                back to them any time.
              </div>
            )}
            {!keeper.enabled && (
              <button
                type="button"
                className="kd-btn kd-btn-primary"
                disabled={busy}
                onClick={() => void run({ type: 'KEEPER_START' })}
              >
                Start background player
              </button>
            )}
          </div>
        );
    }
  };

  const requirementLabel = REQUIREMENT_LABEL[step.requirement];

  return (
    <ModalPortal onClose={onClose}>
      <div
        className="kd-palette-backdrop kd-onboard-backdrop"
        role="presentation"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div className="kd-onboard" role="dialog" aria-modal="true" aria-label="Kicker setup">
          <div className="kd-onboard-head">
            <div>
              <div className="kd-onboard-kicker">Setup guide</div>
              <h2 className="kd-onboard-title">{step.title}</h2>
              <div className="kd-muted" style={{ fontSize: '12px' }}>
                {step.blurb}
              </div>
            </div>
            <button
              type="button"
              className="kd-btn kd-btn-sm"
              aria-label="Close setup guide"
              onClick={onClose}
            >
              Skip setup
            </button>
          </div>

          <div className="kd-onboard-body">
            <ol className="kd-onboard-rail" aria-label="Setup steps">
              {steps.map((s, i) => (
                <li key={s.id}>
                  <button
                    type="button"
                    className={stepRailClass(s, i === clamped)}
                    aria-current={i === clamped ? 'step' : undefined}
                    onClick={() => setIndex(i)}
                  >
                    <span className="kd-onboard-rail-mark" aria-hidden="true">
                      {s.done && s.requirement !== 'none' ? <Icon name="check" size={12} /> : i + 1}
                    </span>
                    <span className="kd-onboard-rail-label">{s.title}</span>
                  </button>
                </li>
              ))}
            </ol>

            <div className="kd-onboard-panel">
              <div className="kd-row" style={{ gap: '8px', flexWrap: 'wrap' }}>
                {step.requirement !== 'none' && (
                  <span
                    className={
                      step.done
                        ? 'kd-badge kd-onboard-status kd-onboard-status-done'
                        : 'kd-badge kd-onboard-status'
                    }
                  >
                    {step.statusLabel}
                  </span>
                )}
                {requirementLabel && <span className="kd-badge kd-mono">{requirementLabel}</span>}
              </div>

              <p className="kd-onboard-detail">{step.detail}</p>

              {renderBody()}

              {error && (
                <div className="kd-alert" style={{ marginTop: '12px', marginBottom: 0 }}>
                  {error}
                </div>
              )}
            </div>
          </div>

          <div className="kd-onboard-foot">
            <span className="kd-muted kd-mono" style={{ fontSize: '12px' }}>
              Step {clamped + 1} of {steps.length}
            </span>
            <div className="kd-row" style={{ gap: '8px' }}>
              <button
                type="button"
                className="kd-btn"
                disabled={clamped === 0}
                onClick={() => setIndex(clamped - 1)}
              >
                Back
              </button>
              {isLast ? (
                <button type="button" className="kd-btn kd-btn-primary" onClick={onClose}>
                  Finish
                </button>
              ) : (
                <button
                  type="button"
                  className="kd-btn kd-btn-primary"
                  onClick={() => setIndex(clamped + 1)}
                >
                  {step.done && step.requirement !== 'none' ? 'Already done, next' : 'Next'}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </ModalPortal>
  );
}
