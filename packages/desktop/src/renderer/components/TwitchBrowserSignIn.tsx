import { useState } from 'react';
import type {
  BrowserAuthBridgeStatus,
  BrowserLoginTarget,
  DesktopRendererAction,
} from '../../shared/ipc.js';
import type { DesktopActionOutcome } from '../desktopView.js';
import {
  browserButtonLabel,
  BrowserSignInProgress,
  ExtensionSetupGuide,
  otherSignInBrowsers,
} from './BrowserSignIn.js';
import { NAMED_BROWSER_SHORT_NAMES } from '../../shared/namedBrowsers.js';

export interface TwitchBrowserSignInProps {
  auth: BrowserAuthBridgeStatus | undefined;
  busy: boolean;
  signedIn: boolean;
  onDispatch: (action: DesktopRendererAction) => Promise<DesktopActionOutcome>;
}

/**
 * Twitch sign-in through the browser you already use for Twitch, the same way
 * Kick signs in: the companion extension hands over the session, so Google,
 * passkeys and 2FA all work. The in-app window stays as a fallback.
 */
export function TwitchBrowserSignIn({ auth, busy, signedIn, onDispatch }: TwitchBrowserSignInProps) {
  const [showGuide, setShowGuide] = useState(false);
  const browser = auth?.browser;
  const defaultCanRun = browser?.supportsExtension !== false;
  // Every other browser we can launch, so a second Twitch account signed in
  // elsewhere (Edge, Brave) can be picked up too.
  const alternatives = otherSignInBrowsers(browser);
  const active = auth && auth.phase !== 'idle';
  const start = (target?: BrowserLoginTarget): Promise<DesktopActionOutcome> =>
    onDispatch({ type: 'TWITCH_BROWSER_LOGIN', ...(target ? { browser: target } : {}) });

  return (
    <div className="kd-stack" style={{ gap: '8px' }}>
      <p className="kd-muted kd-subtext" style={{ margin: 0 }}>
        Each Kick account has its own Twitch account. Pick the account at the top, then sign in.
      </p>
      <div className="kd-row" style={{ flexWrap: 'wrap', justifyContent: 'flex-start', gap: '8px' }}>
        {defaultCanRun && (
          <button
            type="button"
            className={signedIn ? 'kd-btn kd-btn-twitch' : 'kd-btn kd-btn-twitch-primary'}
            disabled={busy}
            onClick={() => void start()}
          >
            Sign in with {browserButtonLabel(browser)}
          </button>
        )}
        {alternatives.map((target, index) => (
          <button
            key={target}
            type="button"
            className={
              !defaultCanRun && !signedIn && index === 0
                ? 'kd-btn kd-btn-twitch-primary'
                : 'kd-btn kd-btn-twitch'
            }
            disabled={busy}
            onClick={() => void start(target)}
          >
            {`Sign in with ${NAMED_BROWSER_SHORT_NAMES[target]}`}
          </button>
        ))}
        <button
          type="button"
          className="kd-btn"
          disabled={busy}
          onClick={() => void onDispatch({ type: 'TWITCH_OPEN_LOGIN' })}
        >
          Sign in inside app
        </button>
        {active && auth.phase === 'waiting' && (
          <button
            type="button"
            className="kd-btn"
            disabled={busy}
            onClick={() => void onDispatch({ type: 'TWITCH_BROWSER_LOGIN_CANCEL' })}
          >
            Cancel
          </button>
        )}
        <button type="button" className="kd-link-btn" onClick={() => setShowGuide((v) => !v)}>
          {showGuide ? 'Hide Extension Setup Guide' : 'First time? Extension Setup Guide'}
        </button>
      </div>
      {active && (
        <>
          <BrowserSignInProgress auth={auth} />
          {auth.message && (
            <div
              className={
                auth.needsExtensionSetup || auth.phase === 'error' || auth.phase === 'expired'
                  ? 'kd-signin-message kd-signin-message-warn'
                  : 'kd-signin-message'
              }
            >
              {auth.message}
            </div>
          )}
        </>
      )}
      {(showGuide || auth?.needsExtensionSetup) && (
        <ExtensionSetupGuide
          auth={auth}
          busy={busy}
          siteName="Twitch"
          onCopy={(what) => onDispatch({ type: 'COPY_SIGN_IN_HELP', what })}
          onOpenFolder={() => onDispatch({ type: 'OPEN_EXTENSION_FOLDER' })}
          onRetry={(target) => start(target)}
        />
      )}
    </div>
  );
}
