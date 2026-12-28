import type {
  DesktopAuthPlatform,
  ExtensionRuntimeMessage,
  ExtensionRuntimeResponse,
} from '../shared/messages.js';

export const DESKTOP_HANDOFF_STORAGE_KEY = 'kt_desktop_handoff_v1';
export const DESKTOP_HANDOFF_TTL_MS = 5 * 60_000;
const DESKTOP_HANDOFF_POLL_MS = 2_000;
const AUTO_DISMISS_CONNECTED_MS = 8_000;
const DESKTOP_STATE_RE = /^[a-f0-9]{16,128}$/i;
const BANNER_ELEMENT_ID = 'kick-tracker-desktop-auth-banner';

export interface StoredDesktopHandoff {
  port: number;
  state: string;
  startedAt: number;
}

export interface DesktopAuthHandoffDeps {
  sendMessage?: (message: ExtensionRuntimeMessage) => Promise<ExtensionRuntimeResponse | void>;
  nowMs?: () => number;
  pollIntervalMs?: number;
  /** Which site this page belongs to; Kick unless the Twitch script says otherwise. */
  platform?: DesktopAuthPlatform;
}

function defaultSendMessage(
  message: ExtensionRuntimeMessage,
): Promise<ExtensionRuntimeResponse | void> {
  return new Promise((resolve) => {
    try {
      const send = globalThis.chrome?.runtime?.sendMessage;
      if (typeof send !== 'function') {
        resolve(undefined);
        return;
      }
      const maybePromise = chrome.runtime.sendMessage(
        message,
        (response: unknown) => {
          resolve(response as ExtensionRuntimeResponse | undefined);
        },
      ) as unknown;
      if (
        maybePromise &&
        typeof maybePromise === 'object' &&
        'then' in maybePromise &&
        typeof (maybePromise as Promise<unknown>).then === 'function'
      ) {
        void (maybePromise as Promise<ExtensionRuntimeResponse | undefined>)
          .then((res) => resolve(res))
          .catch(() => resolve(undefined));
      }
    } catch {
      resolve(undefined);
    }
  });
}

function isValidPort(port: number): boolean {
  return Number.isInteger(port) && port >= 1024 && port <= 65535;
}

function isValidState(state: string): boolean {
  return DESKTOP_STATE_RE.test(state);
}

function readStoredHandoff(win: Window, nowMs: number): StoredDesktopHandoff | null {
  try {
    const raw = win.sessionStorage?.getItem(DESKTOP_HANDOFF_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredDesktopHandoff>;
    if (
      !parsed ||
      typeof parsed.port !== 'number' ||
      !isValidPort(parsed.port) ||
      typeof parsed.state !== 'string' ||
      !isValidState(parsed.state) ||
      typeof parsed.startedAt !== 'number' ||
      !Number.isFinite(parsed.startedAt)
    ) {
      win.sessionStorage?.removeItem(DESKTOP_HANDOFF_STORAGE_KEY);
      return null;
    }
    if (nowMs - parsed.startedAt > DESKTOP_HANDOFF_TTL_MS) {
      win.sessionStorage?.removeItem(DESKTOP_HANDOFF_STORAGE_KEY);
      return null;
    }
    return {
      port: parsed.port,
      state: parsed.state,
      startedAt: parsed.startedAt,
    };
  } catch {
    return null;
  }
}

function writeStoredHandoff(win: Window, handoff: StoredDesktopHandoff): void {
  try {
    win.sessionStorage?.setItem(DESKTOP_HANDOFF_STORAGE_KEY, JSON.stringify(handoff));
  } catch {
    // Ignore storage quota / restriction errors cleanly.
  }
}

function clearStoredHandoff(win: Window): void {
  try {
    win.sessionStorage?.removeItem(DESKTOP_HANDOFF_STORAGE_KEY);
  } catch {
    // Ignore storage errors.
  }
}

/**
 * Capture `kt_desktop_port` and `kt_desktop_state` from `kick.com` landing URL,
 * persist in `sessionStorage` across Google/Apple OAuth redirects back to Kick,
 * and strip the handoff query parameters from the visible URL.
 */
export function resolveAndPersistDesktopHandoff(
  win: Window,
  nowMs: number,
): StoredDesktopHandoff | null {
  try {
    const currentUrl = new URL(win.location.href);
    const rawPort = currentUrl.searchParams.get('kt_desktop_port');
    const rawState = currentUrl.searchParams.get('kt_desktop_state');

    if (rawPort !== null && rawState !== null) {
      const parsedPort = Number.parseInt(rawPort, 10);
      const cleanState = rawState.trim();
      currentUrl.searchParams.delete('kt_desktop_port');
      currentUrl.searchParams.delete('kt_desktop_state');
      try {
        win.history?.replaceState?.(null, '', currentUrl.pathname + currentUrl.search + currentUrl.hash);
      } catch {
        // Ignore history restriction in test mocks.
      }

      if (isValidPort(parsedPort) && isValidState(cleanState)) {
        const handoff: StoredDesktopHandoff = {
          port: parsedPort,
          state: cleanState,
          startedAt: nowMs,
        };
        writeStoredHandoff(win, handoff);
        return handoff;
      }
    }
  } catch {
    // Fall back to sessionStorage check below.
  }

  return readStoredHandoff(win, nowMs);
}

/**
 * Coordinate Desktop login cookie handoff inside an external browser Kick tab,
 * showing a floating status banner and polling the background service worker until
 * the user finishes signing in (or the 5-minute TTL expires).
 */
export function startDesktopAuthHandoff(
  win: Window,
  doc: Document,
  deps: DesktopAuthHandoffDeps = {},
): () => void {
  const nowFn = deps.nowMs ?? (() => Date.now());
  const sendMessage = deps.sendMessage ?? defaultSendMessage;
  const pollMs = deps.pollIntervalMs ?? DESKTOP_HANDOFF_POLL_MS;
  const platform: DesktopAuthPlatform = deps.platform ?? 'kick';
  const site = platform === 'twitch' ? 'Twitch' : 'Kick';

  const handoff = resolveAndPersistDesktopHandoff(win, nowFn());
  if (!handoff) {
    return () => {};
  }

  let stopped = false;
  let inFlight = false;
  let consecutiveUnreachable = 0;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let autoDismissTimer: ReturnType<typeof setTimeout> | null = null;

  let titleEl: HTMLElement | null = null;
  let statusEl: HTMLElement | null = null;
  let syncBtn: HTMLButtonElement | null = null;
  let dismissBtn: HTMLButtonElement | null = null;
  let bannerEl: HTMLElement | null = null;

  const ensureBanner = (): void => {
    if (bannerEl) return;
    const parent = doc.body ?? doc.documentElement;
    if (!parent || typeof doc.createElement !== 'function') return;

    const existing = doc.getElementById?.(BANNER_ELEMENT_ID);
    existing?.remove?.();

    const container = doc.createElement('div');
    container.id = BANNER_ELEMENT_ID;
    container.setAttribute(
      'style',
      [
        'position:fixed',
        'top:16px',
        'right:16px',
        'z-index:2147483647',
        'max-width:360px',
        'background:#14171A',
        'color:#F9FAFB',
        'border:1px solid #53FC18',
        'border-radius:10px',
        'padding:12px 14px',
        'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Inter,sans-serif',
        'font-size:12px',
        'line-height:1.45',
        'box-shadow:0 8px 28px rgba(0,0,0,0.65)',
        'display:flex',
        'flex-direction:column',
        'gap:8px',
      ].join(';'),
    );

    const title = doc.createElement('div');
    title.setAttribute('style', 'font-weight:700;color:#53FC18;font-size:13px;');
    title.textContent = 'Kick Tracker Desktop Sign-In';

    const message = doc.createElement('div');
    message.textContent =
      `Step 1 of 2: Sign in to ${site} on this page — Kick Tracker Desktop will connect automatically.`;

    const row = doc.createElement('div');
    row.setAttribute('style', 'display:flex;gap:8px;justify-content:flex-end;');

    const syncButton = doc.createElement('button');
    syncButton.type = 'button';
    syncButton.textContent = 'Sync Now';
    syncButton.setAttribute(
      'style',
      'background:#53FC18;color:#0B0E0F;border:0;border-radius:6px;padding:5px 10px;font-weight:700;font-size:11px;cursor:pointer;',
    );
    syncButton.addEventListener('click', () => {
      void attemptSync();
    });

    const dismissButton = doc.createElement('button');
    dismissButton.type = 'button';
    dismissButton.textContent = 'Dismiss';
    dismissButton.setAttribute(
      'style',
      'background:#0B0E0F;color:#9CA3AF;border:1px solid #24292E;border-radius:6px;padding:5px 10px;font-weight:600;font-size:11px;cursor:pointer;',
    );
    dismissButton.addEventListener('click', () => {
      clearStoredHandoff(win);
      cleanup();
    });

    row.appendChild(syncButton);
    row.appendChild(dismissButton);
    container.appendChild(title);
    container.appendChild(message);
    container.appendChild(row);
    parent.appendChild(container);

    bannerEl = container;
    titleEl = title;
    statusEl = message;
    syncBtn = syncButton;
    dismissBtn = dismissButton;
  };

  const stopPolling = (): void => {
    if (pollTimer !== null) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  };

  const clearAutoDismiss = (): void => {
    if (autoDismissTimer !== null) {
      clearTimeout(autoDismissTimer);
      autoDismissTimer = null;
    }
  };

  const cleanup = (): void => {
    stopped = true;
    stopPolling();
    clearAutoDismiss();
    bannerEl?.remove?.();
    bannerEl = null;
  };

  const setBannerState = (
    text: string,
    opts: { hideSyncButton?: boolean; tone?: 'accent' | 'warning'; dismissLabel?: string } = {},
  ): void => {
    ensureBanner();
    if (statusEl) {
      statusEl.textContent = text;
    }
    if (syncBtn) {
      syncBtn.style.display = opts.hideSyncButton ? 'none' : '';
    }
    if (dismissBtn && opts.dismissLabel) {
      dismissBtn.textContent = opts.dismissLabel;
    }
    const accentColor = opts.tone === 'warning' ? '#F59E0B' : '#53FC18';
    if (bannerEl) {
      bannerEl.style.borderColor = accentColor;
    }
    if (titleEl) {
      titleEl.style.color = accentColor;
    }
  };

  const attemptSync = async (): Promise<void> => {
    if (stopped || inFlight) return;
    if (nowFn() - handoff.startedAt > DESKTOP_HANDOFF_TTL_MS) {
      clearStoredHandoff(win);
      stopPolling();
      setBannerState(
        'Sign-in session timed out. Open Kick Tracker Desktop and click "Sign in with Browser" to try again.',
        { hideSyncButton: true, tone: 'warning', dismissLabel: 'Close' },
      );
      return;
    }

    inFlight = true;
    try {
      const response = await sendMessage({
        type: 'DESKTOP_AUTH_SYNC',
        port: handoff.port,
        state: handoff.state,
        ...(platform === 'kick' ? {} : { platform }),
      });
      if (stopped || !response) return;

      if (response.desktopAuthStatus === 'connected') {
        consecutiveUnreachable = 0;
        clearStoredHandoff(win);
        stopPolling();
        const username =
          'username' in response && typeof response.username === 'string' && response.username.trim()
            ? response.username.trim()
            : null;
        setBannerState(
          username
            ? `Connected ${site} to Kick Tracker Desktop as @${username}! You can close this tab.`
            : 'Connected to Kick Tracker Desktop! You can close this tab.',
          { hideSyncButton: true, tone: 'accent', dismissLabel: 'Close' },
        );
        clearAutoDismiss();
        autoDismissTimer = setTimeout(() => {
          cleanup();
        }, AUTO_DISMISS_CONNECTED_MS);
        return;
      }

      if (response.desktopAuthStatus === 'expired') {
        consecutiveUnreachable = 0;
        clearStoredHandoff(win);
        stopPolling();
        setBannerState(
          'Sign-in session timed out. Open Kick Tracker Desktop and click "Sign in with Browser" to try again.',
          { hideSyncButton: true, tone: 'warning', dismissLabel: 'Close' },
        );
        return;
      }

      if (response.desktopAuthStatus === 'processing') {
        consecutiveUnreachable = 0;
        setBannerState(`Step 2 of 2: Connecting your ${site} account to Kick Tracker Desktop...`, {
          tone: 'accent',
        });
        return;
      }

      if (response.desktopAuthStatus === 'unreachable') {
        consecutiveUnreachable += 1;
        if (consecutiveUnreachable >= 2) {
          clearStoredHandoff(win);
          stopPolling();
          setBannerState(
            'This sign-in link has ended. Open Kick Tracker Desktop and click "Sign in with Browser" to start a fresh connection.',
            { hideSyncButton: true, tone: 'warning', dismissLabel: 'Close' },
          );
          return;
        }
        setBannerState('Reconnecting to Kick Tracker Desktop...', {
          tone: 'warning',
        });
        return;
      }

      consecutiveUnreachable = 0;
      if (!response.ok) {
        setBannerState(response.error || `Waiting for ${site} sign-in...`, { tone: 'warning' });
      } else {
        setBannerState(
          `Step 1 of 2: Sign in to ${site} on this page — Kick Tracker Desktop will connect automatically.`,
          { tone: 'accent' },
        );
      }
    } finally {
      inFlight = false;
    }
  };

  ensureBanner();
  void attemptSync();
  pollTimer = setInterval(() => {
    void attemptSync();
  }, pollMs);

  return cleanup;
}
