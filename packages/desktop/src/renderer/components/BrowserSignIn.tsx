import { useState } from 'react';
import type {
  BrowserAuthBridgeStatus,
  BrowserLoginTarget,
  DefaultBrowserInfo,
  NamedBrowserTarget,
} from '../../shared/ipc.js';
import {
  NAMED_BROWSER_EXTENSIONS_URLS,
  NAMED_BROWSER_NAMES,
  NAMED_BROWSER_SHORT_NAMES,
  NAMED_BROWSER_TARGETS,
} from '../../shared/namedBrowsers.js';
import type { DesktopActionOutcome } from '../desktopView.js';

/** Short browser label for buttons: "Chrome", "Edge", "Opera GX"... or "Browser" when unknown. */
export function browserButtonLabel(browser: DefaultBrowserInfo | undefined): string {
  if (!browser || browser.id === 'unknown') return 'Browser';
  if (browser.id === 'chrome') return 'Chrome';
  if (browser.id === 'edge') return 'Edge';
  return browser.name;
}

/**
 * Browsers worth offering as an extra sign-in target: every one we can launch
 * by name except the one the main button already opens (the user's default, or
 * Edge when that default cannot run the extension).
 */
export function otherSignInBrowsers(
  browser: DefaultBrowserInfo | undefined,
): NamedBrowserTarget[] {
  const alreadyOffered = browser?.supportsExtension === false ? 'edge' : browser?.id;
  return NAMED_BROWSER_TARGETS.filter((target) => target !== alreadyOffered);
}

/** Short label of the browser a sign-in attempt was opened in. */
export function signInBrowserButtonLabel(auth: BrowserAuthBridgeStatus | undefined): string {
  const picked = namedTarget(auth?.launchedVia);
  return picked ? NAMED_BROWSER_SHORT_NAMES[picked] : browserButtonLabel(auth?.browser);
}

/** The browser explicitly picked for a sign-in, or null when the default one is used. */
export function namedTarget(target: BrowserLoginTarget | undefined): NamedBrowserTarget | null {
  return target && target !== 'default' ? target : null;
}

/** Name of the browser the user will actually sign in with (a picked one wins over the default). */
export function signInBrowserName(auth: BrowserAuthBridgeStatus | undefined): string {
  const picked = namedTarget(auth?.launchedVia);
  if (picked) return NAMED_BROWSER_NAMES[picked];
  return auth?.browser?.name ?? 'your browser';
}

type StepState = 'done' | 'active' | 'blocked' | 'todo';

function stepClass(state: StepState): string {
  switch (state) {
    case 'done':
      return 'kd-signin-step kd-signin-step-done';
    case 'active':
      return 'kd-signin-step kd-signin-step-active';
    case 'blocked':
      return 'kd-signin-step kd-signin-step-blocked';
    default:
      return 'kd-signin-step';
  }
}

/**
 * Three-step live tracker for browser sign-in:
 * Opened browser → Extension connected → Signed in.
 */
export function BrowserSignInProgress({ auth }: { auth: BrowserAuthBridgeStatus | undefined }) {
  if (!auth || auth.phase === 'idle') return null;
  const name = signInBrowserName(auth);
  const opened: StepState = auth.phase === 'error' ? 'blocked' : 'done';
  const extension: StepState =
    auth.phase === 'connected' || auth.extensionDetected
      ? 'done'
      : auth.needsExtensionSetup || auth.phase === 'expired' || auth.phase === 'error'
        ? 'blocked'
        : 'active';
  const signedIn: StepState =
    auth.phase === 'connected' ? 'done' : extension === 'done' ? 'active' : 'todo';

  return (
    <div className="kd-signin-progress" role="status" aria-live="polite">
      <span className={stepClass(opened)}>
        {auth.browser || namedTarget(auth.launchedVia) ? `${name} opened` : 'Browser opened'}
      </span>
      <span className="kd-signin-sep" aria-hidden="true" />
      <span className={stepClass(extension)}>
        {extension === 'blocked' ? 'Extension not found' : 'Extension connected'}
      </span>
      <span className="kd-signin-sep" aria-hidden="true" />
      <span className={stepClass(signedIn)}>Signed in</span>
    </div>
  );
}

export interface ExtensionSetupGuideProps {
  auth: BrowserAuthBridgeStatus | undefined;
  busy?: boolean;
  onCopy?: (
    what: 'extensions_url' | 'extension_folder',
    browser?: BrowserLoginTarget,
  ) => Promise<DesktopActionOutcome>;
  onOpenFolder?: () => Promise<DesktopActionOutcome>;
  onRetry?: (browser?: BrowserLoginTarget) => Promise<DesktopActionOutcome>;
  /** Site being signed in to, for the last step's wording. */
  siteName?: string;
}

/**
 * One-time setup for the companion extension, tailored to the detected browser.
 * Uses copy buttons because browsers block apps from opening their internal
 * `chrome://` / `edge://` pages directly.
 */
export function ExtensionSetupGuide({
  auth,
  busy,
  onCopy,
  onOpenFolder,
  onRetry,
  siteName = 'Kick',
}: ExtensionSetupGuideProps) {
  const [copied, setCopied] = useState<'extensions_url' | 'extension_folder' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const browser = auth?.browser;
  const unsupported = browser?.supportsExtension === false;
  // A browser the user picked by name is what the guide is about; otherwise it
  // is their default, or Edge when that default can't run the extension.
  const picked = namedTarget(auth?.launchedVia);
  const targetBrowser: BrowserLoginTarget | undefined =
    picked ?? (unsupported ? 'edge' : undefined);
  const setupBrowserName = targetBrowser
    ? NAMED_BROWSER_NAMES[targetBrowser]
    : browser && browser.id !== 'unknown'
      ? browser.name
      : 'your browser (Chrome, Edge, Opera GX, Brave…)';
  const extensionsUrl = targetBrowser
    ? NAMED_BROWSER_EXTENSIONS_URLS[targetBrowser]
    : (browser?.extensionsUrl ?? 'chrome://extensions');

  const copy = async (what: 'extensions_url' | 'extension_folder'): Promise<void> => {
    if (!onCopy) return;
    setError(null);
    const res = await onCopy(what, targetBrowser);
    if (res.ok) {
      setCopied(what);
      setTimeout(() => setCopied((c) => (c === what ? null : c)), 2_000);
    } else {
      setError(res.error);
    }
  };

  return (
    <div className="kd-setup-guide">
      {unsupported && !picked && (
        <div className="kd-setup-note">
          <strong>{browser?.name}</strong> can&apos;t run the Kick Tracker extension. Set it up in{' '}
          <strong>Microsoft Edge</strong> instead (already installed on Windows) — you&apos;ll sign
          in to Kick there once, and that&apos;s it.
        </div>
      )}
      <div className="kd-muted" style={{ fontSize: '12px', marginBottom: '8px' }}>
        One-time setup in <strong>{setupBrowserName}</strong> (about a minute). After this, signing
        in is a single click.
      </div>
      <ol className="kd-setup-steps">
        <li>
          <div>
            Open <code>{extensionsUrl}</code> — paste it into a new tab&apos;s address bar.
          </div>
          {onCopy && (
            <button
              type="button"
              className="kd-btn kd-btn-sm"
              disabled={busy}
              onClick={() => void copy('extensions_url')}
            >
              {copied === 'extensions_url' ? 'Copied ✓' : 'Copy address'}
            </button>
          )}
        </li>
        <li>
          <div>
            Turn on <strong>Developer mode</strong> (a toggle on that page).
          </div>
        </li>
        <li>
          <div>
            Click <strong>Load unpacked</strong> and choose the Kick Tracker extension folder — you
            can paste the folder path into the picker. Already installed? Click{' '}
            <strong>Reload</strong> on its card instead (needed after each Kick Tracker update).
          </div>
          <div className="kd-row" style={{ gap: '6px', flexWrap: 'nowrap' }}>
            {onCopy && (
              <button
                type="button"
                className="kd-btn kd-btn-sm"
                disabled={busy}
                onClick={() => void copy('extension_folder')}
              >
                {copied === 'extension_folder' ? 'Copied ✓' : 'Copy folder path'}
              </button>
            )}
            <button
              type="button"
              className="kd-btn kd-btn-sm"
              disabled={busy || !onOpenFolder}
              onClick={() => {
                if (!onOpenFolder) return;
                setError(null);
                void onOpenFolder().then((res) => {
                  if (!res.ok) setError(res.error);
                });
              }}
            >
              Open Extension Folder
            </button>
          </div>
        </li>
        <li>
          <div>Done? Try again — if you&apos;re already signed in to {siteName} there, it connects instantly.</div>
          {onRetry && (
            <button
              type="button"
              className="kd-btn kd-btn-primary kd-btn-sm"
              disabled={busy}
              onClick={() => {
                setError(null);
                void onRetry(targetBrowser).then((res) => {
                  if (!res.ok) setError(res.error);
                });
              }}
            >
              {targetBrowser ? `Sign in with ${NAMED_BROWSER_NAMES[targetBrowser]}` : 'Try Again'}
            </button>
          )}
        </li>
      </ol>
      {error && (
        <div className="kd-alert" style={{ marginTop: '8px', marginBottom: 0, fontSize: '12px' }}>
          {error}
        </div>
      )}
    </div>
  );
}
