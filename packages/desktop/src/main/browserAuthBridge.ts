import crypto from 'node:crypto';
import http, { type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type {
  BrowserAuthBridgeStatus,
  BrowserLoginTarget,
  DefaultBrowserInfo,
  NamedBrowserTarget,
} from '../shared/ipc.js';
import { NAMED_BROWSER_NAMES } from './namedBrowsers.js';
import type { PersistedKickCookie } from './cookieVault.js';
import { isSessionCookieName } from './kickWorker.js';

export type { BrowserAuthBridgeStatus };

const DEFAULT_TIMEOUT_MS = 5 * 60_000;
const DEFAULT_EXTENSION_DETECT_MS = 20_000;
const MAX_BODY_BYTES = 128 * 1024;
const VALID_SAME_SITE = new Set(['unspecified', 'no_restriction', 'lax', 'strict']);

/** Which site the bridge signs in to. */
export type BrowserAuthPlatform = 'kick' | 'twitch';

const PLATFORM_SITES: Record<
  BrowserAuthPlatform,
  { name: string; landing: string; domain: string; isSessionCookie: (name: string) => boolean }
> = {
  kick: { name: 'Kick', landing: 'https://kick.com/', domain: 'kick.com', isSessionCookie: isSessionCookieName },
  twitch: {
    name: 'Twitch',
    landing: 'https://www.twitch.tv/',
    domain: 'twitch.tv',
    isSessionCookie: (name) => name === 'auth-token',
  },
};

export interface BrowserAuthBridgeOptions {
  /** Kick unless set; Twitch opens twitch.tv and takes its auth-token cookie. */
  platform?: BrowserAuthPlatform;
  openExternalUrl: (url: string) => Promise<void> | void;
  onCookiesReceived: (
    cookies: PersistedKickCookie[],
  ) => Promise<{ ok: boolean; error?: string; username?: string }>;
  onStatusChanged?: (status: BrowserAuthBridgeStatus) => void;
  timeoutMs?: number;
  /**
   * Open a URL in a browser the user picked by name (Edge, Brave), rather than
   * their default one. Used when the default can't run the extension, or when a
   * second Kick account lives in a different browser.
   */
  openInBrowser?: (browser: NamedBrowserTarget, url: string) => Promise<void> | void;
  /** Detected default browser, used for messages and setup help. */
  getBrowserInfo?: () => DefaultBrowserInfo | undefined;
  /** How long to wait for the companion extension to check in before offering setup help. */
  extensionDetectTimeoutMs?: number;
}

export interface BrowserAuthBridge {
  startLoginFlow(opts?: { browser?: BrowserLoginTarget }): Promise<BrowserAuthBridgeStatus>;
  cancelLoginFlow(): void;
  getStatus(): BrowserAuthBridgeStatus;
  getActiveTargetPortForTest?(): number | null;
  destroy(): void;
}

function constantTimeMatch(a: string, b: string): boolean {
  if (!a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function isAllowedOrigin(origin: string | undefined): string | null {
  if (!origin) return null;
  if (
    origin === 'https://kick.com' ||
    origin === 'https://www.twitch.tv' ||
    origin.startsWith('chrome-extension://')
  ) {
    return origin;
  }
  return null;
}

function writeJsonResponse(
  res: ServerResponse,
  statusCode: number,
  body: Record<string, unknown>,
  corsOrigin: string | null,
  closeConnection = false,
): void {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  };
  if (closeConnection) {
    headers.Connection = 'close';
  }
  if (corsOrigin) {
    headers['Access-Control-Allow-Origin'] = corsOrigin;
    headers['Vary'] = 'Origin';
  }
  res.writeHead(statusCode, headers);
  res.end(JSON.stringify(body));
}

function sanitizeIncomingCookies(rawCookies: unknown, siteDomain = 'kick.com'): PersistedKickCookie[] {
  if (!Array.isArray(rawCookies)) {
    return [];
  }
  const out: PersistedKickCookie[] = [];
  for (const raw of rawCookies) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const c = raw as Record<string, unknown>;
    const name = typeof c.name === 'string' ? c.name.trim() : '';
    const value = typeof c.value === 'string' ? c.value.trim() : '';
    if (!name || !value || /[\s:;]/.test(name)) continue;

    const domain = typeof c.domain === 'string' ? c.domain.trim().toLowerCase() : '';
    const isHostPrefixed = name.startsWith('__Host-');
    const isKickDomain =
      domain === '' || domain === siteDomain || domain.endsWith(`.${siteDomain}`);
    if (!isKickDomain && !isHostPrefixed) {
      continue;
    }

    const sameSiteRaw = typeof c.sameSite === 'string' ? c.sameSite.trim() : '';
    const sameSite = VALID_SAME_SITE.has(sameSiteRaw)
      ? (sameSiteRaw as PersistedKickCookie['sameSite'])
      : undefined;

    out.push({
      name,
      value,
      ...(domain && !isHostPrefixed ? { domain } : {}),
      ...(typeof c.path === 'string' && c.path.trim() ? { path: c.path.trim() } : { path: '/' }),
      ...(typeof c.secure === 'boolean' ? { secure: c.secure } : { secure: true }),
      ...(typeof c.httpOnly === 'boolean' ? { httpOnly: c.httpOnly } : {}),
      ...(sameSite ? { sameSite } : {}),
      ...(typeof c.expirationDate === 'number' && Number.isFinite(c.expirationDate)
        ? { expirationDate: c.expirationDate }
        : {}),
    });
  }
  return out;
}

function readJsonBody(req: IncomingMessage): Promise<{ ok: true; data: unknown } | { ok: false; status: number; error: string }> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const finish = (res: { ok: true; data: unknown } | { ok: false; status: number; error: string }) => {
      if (settled) return;
      settled = true;
      resolve(res);
    };

    req.on('data', (chunk: Buffer | string) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.length;
      if (totalBytes > MAX_BODY_BYTES) {
        finish({ ok: false, status: 413, error: 'Payload too large.' });
        req.destroy();
        return;
      }
      chunks.push(buf);
    });

    req.on('end', () => {
      if (settled) return;
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        const parsed = text.trim() ? (JSON.parse(text) as unknown) : {};
        finish({ ok: true, data: parsed });
      } catch {
        finish({ ok: false, status: 400, error: 'Invalid JSON payload.' });
      }
    });

    req.on('error', () => {
      finish({ ok: false, status: 400, error: 'Failed reading request stream.' });
    });
  });
}

/**
 * Create a short-lived, single-use localhost callback bridge (`127.0.0.1`)
 * that lets the companion browser extension hand off authenticated Kick cookies
 * from the user's browser (Chrome, Edge, Opera GX, Brave...) after OAuth or 2FA login completes.
 */
export function createBrowserAuthBridge(options: BrowserAuthBridgeOptions): BrowserAuthBridge {
  const site = PLATFORM_SITES[options.platform ?? 'kick'];
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const extensionDetectMs = options.extensionDetectTimeoutMs ?? DEFAULT_EXTENSION_DETECT_MS;
  let server: Server | null = null;
  let activePort: number | null = null;
  let activeState: string | null = null;
  let expiryTimer: ReturnType<typeof setTimeout> | null = null;
  let detectTimer: ReturnType<typeof setTimeout> | null = null;
  let inFlightCallback = false;
  let extensionSeen = false;
  let launchedVia: BrowserLoginTarget = 'default';
  let status: BrowserAuthBridgeStatus = { phase: 'idle' };

  const browserInfo = (): DefaultBrowserInfo | undefined => options.getBrowserInfo?.();
  const launchedBrowserName = (): string =>
    launchedVia === 'default'
      ? (browserInfo()?.name ?? 'your browser')
      : NAMED_BROWSER_NAMES[launchedVia];

  function updateStatus(next: BrowserAuthBridgeStatus): BrowserAuthBridgeStatus {
    const browser = browserInfo();
    status = {
      ...next,
      ...(browser ? { browser } : {}),
      ...(next.phase !== 'idle' ? { launchedVia } : {}),
    };
    options.onStatusChanged?.({ ...status });
    return { ...status };
  }

  function clearDetectTimer(): void {
    if (detectTimer !== null) {
      clearTimeout(detectTimer);
      detectTimer = null;
    }
  }

  /** The companion extension reached us for the active attempt. */
  function markExtensionSeen(): void {
    clearDetectTimer();
    if (extensionSeen) return;
    extensionSeen = true;
    if (status.phase === 'waiting') {
      updateStatus({
        phase: 'waiting',
        extensionDetected: true,
        message: `Connected to ${launchedBrowserName()}. Finish signing in to ${site.name} in the browser tab — Kick Tracker will connect automatically.`,
        ...(status.expiresAt ? { expiresAt: status.expiresAt } : {}),
      });
    }
  }

  function closeServerAndResetToken(): void {
    activeState = null;
    activePort = null;
    inFlightCallback = false;
    clearDetectTimer();
    if (expiryTimer !== null) {
      clearTimeout(expiryTimer);
      expiryTimer = null;
    }
    if (server) {
      const s = server;
      server = null;
      try {
        s.close();
      } catch {
        // Ignore close errors.
      }
    }
  }

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const corsOrigin = isAllowedOrigin(
      typeof req.headers.origin === 'string' ? req.headers.origin : undefined,
    );

    if (req.method === 'OPTIONS') {
      const headers: Record<string, string> = {
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Max-Age': '60',
      };
      if (corsOrigin) {
        headers['Access-Control-Allow-Origin'] = corsOrigin;
        headers['Vary'] = 'Origin';
      }
      res.writeHead(204, headers);
      res.end();
      return;
    }

    const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');

    if (req.method === 'GET' && reqUrl.pathname === '/health') {
      const queryState = reqUrl.searchParams.get('state') ?? '';
      if (!activeState || !constantTimeMatch(queryState, activeState)) {
        writeJsonResponse(res, 403, { ok: false, error: 'Invalid or expired auth session.' }, corsOrigin);
        return;
      }
      markExtensionSeen();
      writeJsonResponse(res, 200, { ok: true, waiting: true }, corsOrigin);
      return;
    }

    if (req.method === 'POST' && reqUrl.pathname === '/auth/callback') {
      const bodyRes = await readJsonBody(req);
      if (!bodyRes.ok) {
        writeJsonResponse(res, bodyRes.status, { ok: false, error: bodyRes.error }, corsOrigin);
        return;
      }

      const payload =
        bodyRes.data && typeof bodyRes.data === 'object' && !Array.isArray(bodyRes.data)
          ? (bodyRes.data as Record<string, unknown>)
          : {};
      const providedState = typeof payload.state === 'string' ? payload.state.trim() : '';

      if (!activeState || !constantTimeMatch(providedState, activeState)) {
        writeJsonResponse(res, 403, { ok: false, error: 'Invalid or expired auth state token.' }, corsOrigin);
        return;
      }
      markExtensionSeen();

      if (inFlightCallback) {
        writeJsonResponse(res, 202, { ok: true, status: 'processing' }, corsOrigin);
        return;
      }

      const cookies = sanitizeIncomingCookies(payload.cookies, site.domain);
      if (!cookies.some((c) => site.isSessionCookie(c.name))) {
        writeJsonResponse(
          res,
          400,
          { ok: false, error: `No logged-in ${site.name} session cookie found yet.` },
          corsOrigin,
        );
        return;
      }

      inFlightCallback = true;

      try {
        const importRes = await options.onCookiesReceived(cookies);
        if (!importRes.ok) {
          inFlightCallback = false;
          const msg = importRes.error || `Failed importing ${site.name} session cookies.`;
          updateStatus({ phase: 'error', message: msg });
          writeJsonResponse(res, 500, { ok: false, error: msg }, corsOrigin);
          return;
        }
        // Single-use session: invalidate state immediately before replying,
        // and close the HTTP server only after the 200 OK response finishes.
        activeState = null;
        const username =
          typeof importRes.username === 'string' && importRes.username.trim()
            ? importRes.username.trim()
            : undefined;
        updateStatus({
          phase: 'connected',
          message: username
            ? `Signed in as @${username} and saved ${site.name} session securely.`
            : `Signed in via browser extension and saved ${site.name} session securely.`,
        });
        let closed = false;
        const closeOnce = (): void => {
          if (!closed) {
            closed = true;
            closeServerAndResetToken();
          }
        };
        res.once('finish', closeOnce);
        res.once('close', closeOnce);
        writeJsonResponse(
          res,
          200,
          { ok: true, ...(username ? { username } : {}) },
          corsOrigin,
          true,
        );
      } catch (err) {
        inFlightCallback = false;
        const msg = err instanceof Error ? err.message : 'Browser sign-in callback failed.';
        updateStatus({ phase: 'error', message: msg });
        writeJsonResponse(res, 500, { ok: false, error: msg }, corsOrigin);
      }
      return;
    }

    writeJsonResponse(res, 404, { ok: false, error: 'Not found' }, corsOrigin);
  }

  return {
    async startLoginFlow(opts?: { browser?: BrowserLoginTarget }): Promise<BrowserAuthBridgeStatus> {
      closeServerAndResetToken();
      extensionSeen = false;
      const requested = opts?.browser;
      launchedVia =
        requested && requested !== 'default' && options.openInBrowser ? requested : 'default';
      const token = crypto.randomBytes(24).toString('hex');
      activeState = token;

      const createdServer = http.createServer((req, res) => {
        void handleRequest(req, res).catch(() => {
          if (!res.headersSent) {
            writeJsonResponse(res, 500, { ok: false, error: 'Internal bridge error.' }, null);
          }
        });
      });
      server = createdServer;

      let boundPort: number;
      try {
        boundPort = await new Promise<number>((resolve, reject) => {
          createdServer.once('error', reject);
          createdServer.listen(0, '127.0.0.1', () => {
            const addr = createdServer.address();
            if (!addr || typeof addr === 'string') {
              reject(new Error('Failed to bind local auth bridge port.'));
              return;
            }
            resolve(addr.port);
          });
        });
      } catch (err) {
        closeServerAndResetToken();
        const msg = err instanceof Error ? err.message : 'Failed to start local auth callback server.';
        return updateStatus({ phase: 'error', message: msg });
      }

      activePort = boundPort;
      const expiresAt = new Date(Date.now() + timeoutMs).toISOString();
      expiryTimer = setTimeout(() => {
        closeServerAndResetToken();
        updateStatus({
          phase: 'expired',
          message: extensionSeen
            ? 'Browser sign-in timed out after 5 minutes. Try again when ready.'
            : `Browser sign-in timed out — ${launchedBrowserName()} never connected. Set up the Kick Tracker extension there, or use Email & password sign-in.`,
          needsExtensionSetup: !extensionSeen,
        });
      }, timeoutMs);
      if (typeof (expiryTimer as { unref?: () => void }).unref === 'function') {
        (expiryTimer as { unref: () => void }).unref();
      }

      const handoffUrl = `${site.landing}?kt_desktop_port=${boundPort}&kt_desktop_state=${token}`;
      try {
        if (launchedVia !== 'default' && options.openInBrowser) {
          await options.openInBrowser(launchedVia, handoffUrl);
        } else {
          await options.openExternalUrl(handoffUrl);
        }
      } catch (err) {
        closeServerAndResetToken();
        const msg =
          err instanceof Error ? err.message : `Could not open ${launchedBrowserName()}.`;
        return updateStatus({ phase: 'error', message: msg });
      }

      const browser = browserInfo();
      if (launchedVia === 'default' && browser && !browser.supportsExtension) {
        // e.g. Firefox: the companion extension can never check in, say so now.
        return updateStatus({
          phase: 'waiting',
          needsExtensionSetup: true,
          message: `${browser.name} can't run the Kick Tracker extension. Use Microsoft Edge instead (already on your PC), or sign in with Email & password.`,
          expiresAt,
        });
      }

      detectTimer = setTimeout(() => {
        detectTimer = null;
        if (!extensionSeen && activeState === token && status.phase === 'waiting') {
          updateStatus({
            phase: 'waiting',
            needsExtensionSetup: true,
            message: `${launchedBrowserName()} hasn't connected yet. Already signed in there? Then the Kick Tracker extension probably isn't installed — set it up below (one time, about a minute).`,
            expiresAt,
          });
        }
      }, extensionDetectMs);
      if (typeof (detectTimer as { unref?: () => void }).unref === 'function') {
        (detectTimer as { unref: () => void }).unref();
      }

      return updateStatus({
        phase: 'waiting',
        message: `Opened ${launchedBrowserName()} — sign in to ${site.name} in the new tab. Kick Tracker connects automatically.`,
        expiresAt,
      });
    },

    cancelLoginFlow(): void {
      closeServerAndResetToken();
      extensionSeen = false;
      updateStatus({ phase: 'idle' });
    },

    getStatus(): BrowserAuthBridgeStatus {
      return { ...status };
    },

    getActiveTargetPortForTest(): number | null {
      return activePort;
    },

    destroy(): void {
      closeServerAndResetToken();
    },
  };
}
