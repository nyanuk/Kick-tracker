import { useState } from 'react';
import type {
  BrowserAuthBridgeStatus,
  BrowserLoginTarget,
  DefaultBrowserInfo,
} from '../../shared/ipc.js';
import type { DesktopActionOutcome } from '../desktopView.js';

/** Short browser label for buttons: "Chrome", "Edge", "Opera GX"... or "Browser" when unknown. */
export function browserButtonLabel(browser: DefaultBrowserInfo | undefined): string {
  if (!browser || browser.id === 'unknown') return 'Browser';
  if (browser.id === 'chrome') return 'Chrome';
  if (browser.id === 'edge') return 'Edge';
  return browser.name;
}

/** Name of the browser the user will actually sign in with (Edge when the default can't run the extension). */
export function signInBrowserName(auth: BrowserAuthBridgeStatus | undefined): string {
  if (auth?.launchedVia === 'edge') return 'Microsoft Edge';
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
        {auth.browser || auth.launchedVia === 'edge' ? `${name} opened` : 'Browser opened'}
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
  onCopy?: (what: 'extensions_url' | 'extension_folder') => Promise<DesktopActionOutcome>;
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
  // Set up in Edge when the default browser can't run the extension, or when Edge was picked.
  const useEdge = unsupported || auth?.launchedVia === 'edge';
  const targetBrowser: BrowserLoginTarget | undefined = useEdge ? 'edge' : undefined;
  const setupBrowserName = useEdge
    ? 'Microsoft Edge'
    : browser && browser.id !== 'unknown'
      ? browser.name
      : 'your browser (Chrome, Edge, Opera GX, Brave…)';
  const extensionsUrl = useEdge
    ? 'edge://extensions'
    : (browser?.extensionsUrl ?? 'chrome://extensions');

  const copy = async (what: 'extensions_url' | 'extension_folder'): Promise<void> => {
    if (!onCopy) return;
    setError(null);
    const res = await onCopy(what);
    if (res.ok) {
      setCopied(what);
      setTimeout(() => setCopied((c) => (c === what ? null : c)), 2_000);
    } else {
      setError(res.error);
    }
  };

  return (
    <div className="kd-setup-guide">
      {unsupported && (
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
              {unsupported ? 'Sign in with Edge' : 'Try Again'}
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
