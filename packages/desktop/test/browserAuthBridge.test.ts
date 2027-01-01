import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBrowserAuthBridge, type BrowserAuthBridge } from '../src/main/browserAuthBridge.js';
import type { PersistedKickCookie } from '../src/main/cookieVault.js';
import { classifyBrowserProgId, parseRegQueryProgId } from '../src/main/defaultBrowser.js';
import type { NamedBrowserTarget } from '../src/shared/ipc.js';

describe('createBrowserAuthBridge', () => {
  const bridges: BrowserAuthBridge[] = [];

  afterEach(() => {
    while (bridges.length > 0) {
      bridges.pop()?.destroy();
    }
  });

  it('starts loopback listener, rejects wrong state and guest-only cookies, accepts session_token once, and closes', async () => {
    let openedUrl = '';
    const receivedBatches: PersistedKickCookie[][] = [];
    const statuses: string[] = [];

    const bridge = createBrowserAuthBridge({
      openExternalUrl: (url) => {
        openedUrl = url;
      },
      onCookiesReceived: async (cookies) => {
        receivedBatches.push(cookies);
        return { ok: true, username: 'nanuk007' };
      },
      onStatusChanged: (st) => {
        statuses.push(st.phase);
      },
    });
    bridges.push(bridge);

    const startStatus = await bridge.startLoginFlow();
    expect(startStatus.phase).toBe('waiting');
    expect(openedUrl).toMatch(/^https:\/\/kick\.com\/\?kt_desktop_port=\d+&kt_desktop_state=[a-f0-9]{48}$/);

    const parsed = new URL(openedUrl);
    const port = parsed.searchParams.get('kt_desktop_port')!;
    const state = parsed.searchParams.get('kt_desktop_state')!;
    const baseUrl = `http://127.0.0.1:${port}`;

    // Health check with valid state
    const healthOk = await fetch(`${baseUrl}/health?state=${state}`);
    expect(healthOk.status).toBe(200);

    // Invalid state is rejected with 403
    const badStateRes = await fetch(`${baseUrl}/auth/callback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        state: '0'.repeat(48),
        cookies: [{ name: 'session_token', value: 'secret-1', domain: '.kick.com' }],
      }),
    });
    expect(badStateRes.status).toBe(403);
    expect(receivedBatches).toHaveLength(0);

    // Guest-only cookies (no session_token) return 400 and keep server open
    const guestRes = await fetch(`${baseUrl}/auth/callback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        state,
        cookies: [{ name: 'kick_session', value: 'guest-only', domain: '.kick.com' }],
      }),
    });
    expect(guestRes.status).toBe(400);
    expect(bridge.getStatus().phase).toBe('waiting');
    expect(receivedBatches).toHaveLength(0);

    // Authenticated session_token + non-kick domain filtering succeeds and consumes single-use server
    const validRes = await fetch(`${baseUrl}/auth/callback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        state,
        cookies: [
          { name: 'session_token', value: '123456%7Csome-token', domain: '.kick.com', httpOnly: false },
          { name: 'XSRF-TOKEN', value: 'xsrf-123', domain: '.kick.com', httpOnly: false },
          { name: 'evil_cookie', value: 'bad', domain: 'evil.com' },
        ],
      }),
    });
    expect(validRes.status).toBe(200);
    await expect(validRes.json()).resolves.toEqual({ ok: true, username: 'nanuk007' });
    expect(bridge.getStatus().phase).toBe('connected');
    expect(bridge.getStatus().message).toContain('@nanuk007');
    expect(receivedBatches).toHaveLength(1);
    expect(receivedBatches[0].map((c) => c.name)).toEqual(['session_token', 'XSRF-TOKEN']);
    expect(statuses).toContain('connected');

    // Replay is impossible because server closed after single-use consumption
    await expect(
      fetch(`${baseUrl}/auth/callback`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          state,
          cookies: [{ name: 'session_token', value: '123456%7Csome-token', domain: '.kick.com' }],
        }),
      }),
    ).rejects.toThrow();
  });

  it('cancels waiting session cleanly', async () => {
    const bridge = createBrowserAuthBridge({
      openExternalUrl: vi.fn(),
      onCookiesReceived: async () => ({ ok: true }),
    });
    bridges.push(bridge);

    await bridge.startLoginFlow();
    expect(bridge.getStatus().phase).toBe('waiting');

    bridge.cancelLoginFlow();
    expect(bridge.getStatus().phase).toBe('idle');
    expect(bridge.getActiveTargetPortForTest?.()).toBeNull();
  });

  it('expires automatically when timeout elapses', async () => {
    vi.useFakeTimers();
    try {
      const bridge = createBrowserAuthBridge({
        openExternalUrl: vi.fn(),
        onCookiesReceived: async () => ({ ok: true }),
        timeoutMs: 1_000,
      });
      bridges.push(bridge);

      await bridge.startLoginFlow();
      expect(bridge.getStatus().phase).toBe('waiting');

      vi.advanceTimersByTime(1_001);
      expect(bridge.getStatus().phase).toBe('expired');
    } finally {
      vi.useRealTimers();
    }
  });

  it('returns 202 processing while callback is in-flight and keeps server open on retryable error', async () => {
    let openedUrl = '';
    let attempt = 0;
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const bridge = createBrowserAuthBridge({
      openExternalUrl: (url) => {
        openedUrl = url;
      },
      onCookiesReceived: async () => {
        attempt += 1;
        if (attempt === 1) {
          await firstGate;
          return { ok: false, error: 'Transient error' };
        }
        return { ok: true, username: 'nanuk007' };
      },
    });
    bridges.push(bridge);

    await bridge.startLoginFlow();
    const parsed = new URL(openedUrl);
    const port = parsed.searchParams.get('kt_desktop_port')!;
    const state = parsed.searchParams.get('kt_desktop_state')!;
    const callbackUrl = `http://127.0.0.1:${port}/auth/callback`;
    const body = JSON.stringify({
      state,
      cookies: [{ name: 'session_token', value: '123456%7Csome-token', domain: '.kick.com', httpOnly: false }],
    });

    const firstReq = fetch(callbackUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    });

    await vi.waitFor(() => expect(attempt).toBe(1));

    // Concurrent poll while first import is running receives 202 processing without double-importing.
    const secondReq = await fetch(callbackUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    });
    expect(secondReq.status).toBe(202);
    await expect(secondReq.json()).resolves.toEqual({ ok: true, status: 'processing' });
    expect(attempt).toBe(1);

    // Finish first attempt with failure; server stays alive so user can retry immediately.
    releaseFirst();
    const firstRes = await firstReq;
    expect(firstRes.status).toBe(500);
    expect(bridge.getStatus().phase).toBe('error');

    const retryRes = await fetch(callbackUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    });
    expect(retryRes.status).toBe(200);
    await expect(retryRes.json()).resolves.toEqual({ ok: true, username: 'nanuk007' });
    expect(bridge.getStatus().phase).toBe('connected');
    expect(attempt).toBe(2);
  });

  it('marks the extension as detected when it checks in via /health, naming the browser', async () => {
    let openedUrl = '';
    const bridge = createBrowserAuthBridge({
      openExternalUrl: (url) => {
        openedUrl = url;
      },
      onCookiesReceived: async () => ({ ok: true }),
      getBrowserInfo: () => classifyBrowserProgId('ChromeHTML'),
    });
    bridges.push(bridge);

    const start = await bridge.startLoginFlow();
    expect(start.message).toContain('Google Chrome');
    expect(start.browser?.id).toBe('chrome');
    expect(start.extensionDetected).toBeUndefined();

    const parsed = new URL(openedUrl);
    const port = parsed.searchParams.get('kt_desktop_port')!;
    const state = parsed.searchParams.get('kt_desktop_state')!;

    const wrong = await fetch(`http://127.0.0.1:${port}/health?state=${'f'.repeat(48)}`);
    expect(wrong.status).toBe(403);
    expect(bridge.getStatus().extensionDetected).toBeUndefined();

    const ok = await fetch(`http://127.0.0.1:${port}/health?state=${state}`);
    expect(ok.status).toBe(200);
    const status = bridge.getStatus();
    expect(status.phase).toBe('waiting');
    expect(status.extensionDetected).toBe(true);
    expect(status.needsExtensionSetup).toBeUndefined();
    expect(status.message).toContain('Connected to Google Chrome');
  });

  it('offers extension setup help when nothing checks in before the detect timeout', async () => {
    vi.useFakeTimers();
    try {
      const bridge = createBrowserAuthBridge({
        openExternalUrl: vi.fn(),
        onCookiesReceived: async () => ({ ok: true }),
        getBrowserInfo: () => classifyBrowserProgId('MSEdgeHTM'),
        extensionDetectTimeoutMs: 500,
      });
      bridges.push(bridge);

      await bridge.startLoginFlow();
      expect(bridge.getStatus().needsExtensionSetup).toBeUndefined();

      vi.advanceTimersByTime(501);
      const status = bridge.getStatus();
      expect(status.phase).toBe('waiting');
      expect(status.needsExtensionSetup).toBe(true);
      expect(status.message).toContain("Microsoft Edge hasn't connected yet");
    } finally {
      vi.useRealTimers();
    }
  });

  it('flags browsers that cannot run the extension immediately and can relaunch in Edge', async () => {
    const opened: string[] = [];
    const named: Array<{ browser: NamedBrowserTarget; url: string }> = [];
    const bridge = createBrowserAuthBridge({
      openExternalUrl: (url) => {
        opened.push(url);
      },
      openInBrowser: (browser, url) => {
        named.push({ browser, url });
      },
      onCookiesReceived: async () => ({ ok: true }),
      getBrowserInfo: () => classifyBrowserProgId('FirefoxURL-308046B0AF4A39CB'),
    });
    bridges.push(bridge);

    const viaDefault = await bridge.startLoginFlow();
    expect(opened).toHaveLength(1);
    expect(viaDefault.needsExtensionSetup).toBe(true);
    expect(viaDefault.message).toContain("Firefox can't run");

    const viaEdge = await bridge.startLoginFlow({ browser: 'edge' });
    expect(named).toHaveLength(1);
    expect(named[0].browser).toBe('edge');
    expect(named[0].url).toMatch(/^https:\/\/kick\.com\/\?kt_desktop_port=\d+/);
    expect(viaEdge.launchedVia).toBe('edge');
    expect(viaEdge.needsExtensionSetup).toBeUndefined();
    expect(viaEdge.message).toContain('Microsoft Edge');

    const viaBrave = await bridge.startLoginFlow({ browser: 'brave' });
    expect(named).toHaveLength(2);
    expect(named[1].browser).toBe('brave');
    expect(viaBrave.launchedVia).toBe('brave');
    expect(viaBrave.needsExtensionSetup).toBeUndefined();
    expect(viaBrave.message).toContain('Brave');
  });

  it('reports the error when the picked browser cannot be launched', async () => {
    const bridge = createBrowserAuthBridge({
      openExternalUrl: () => {},
      openInBrowser: () => {
        throw new Error('Brave was not found on this PC.');
      },
      onCookiesReceived: async () => ({ ok: true }),
      getBrowserInfo: () => classifyBrowserProgId('ChromeHTML'),
    });
    bridges.push(bridge);

    const status = await bridge.startLoginFlow({ browser: 'brave' });
    expect(status.phase).toBe('error');
    expect(status.message).toContain('Brave was not found');
  });
});

describe('default browser detection', () => {
  it('classifies Windows https ProgIds and parses reg query output', () => {
    expect(classifyBrowserProgId('ChromeHTML')).toMatchObject({ id: 'chrome', extensionsUrl: 'chrome://extensions' });
    expect(classifyBrowserProgId('MSEdgeHTM')).toMatchObject({ id: 'edge', extensionsUrl: 'edge://extensions' });
    expect(classifyBrowserProgId('OperaGXStable')).toMatchObject({ id: 'opera-gx', name: 'Opera GX' });
    expect(classifyBrowserProgId('Opera GXStable')).toMatchObject({ id: 'opera-gx' });
    expect(classifyBrowserProgId('OperaStable')).toMatchObject({ id: 'opera' });
    expect(classifyBrowserProgId('BraveHTML')).toMatchObject({ id: 'brave', extensionsUrl: 'brave://extensions' });
    expect(classifyBrowserProgId('FirefoxURL-308046B0AF4A39CB')).toMatchObject({ id: 'firefox', supportsExtension: false, extensionsUrl: null });
    expect(classifyBrowserProgId(null)).toMatchObject({ id: 'unknown', supportsExtension: true });

    const stdout = [
      '',
      'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice',
      '    ProgId    REG_SZ    OperaGXStable',
      '',
    ].join('\r\n');
    expect(parseRegQueryProgId(stdout)).toBe('OperaGXStable');
    expect(parseRegQueryProgId('ERROR: The system was unable to find the specified registry key')).toBeNull();
  });
});

describe('createBrowserAuthBridge for Twitch', () => {
  it('opens twitch.tv, ignores Kick cookies and hands over only twitch.tv cookies with auth-token', async () => {
    let openedUrl = '';
    const received: PersistedKickCookie[][] = [];
    const bridge = createBrowserAuthBridge({
      platform: 'twitch',
      openExternalUrl: (url) => {
        openedUrl = url;
      },
      onCookiesReceived: async (cookies) => {
        received.push(cookies);
        return { ok: true };
      },
    });
    try {
      const start = await bridge.startLoginFlow();
      expect(start.message).toContain('sign in to Twitch');
      expect(openedUrl).toMatch(/^https:\/\/www\.twitch\.tv\/\?kt_desktop_port=\d+&kt_desktop_state=[a-f0-9]{48}$/);
      const parsed = new URL(openedUrl);
      const base = `http://127.0.0.1:${parsed.searchParams.get('kt_desktop_port')}`;
      const state = parsed.searchParams.get('kt_desktop_state')!;
      const post = (cookies: unknown[]) =>
        fetch(`${base}/auth/callback`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ state, cookies, platform: 'twitch' }),
        });

      const kickOnly = await post([{ name: 'session_token', value: 'kick', domain: '.kick.com' }]);
      expect(kickOnly.status).toBe(400);
      expect(received).toHaveLength(0);

      const ok = await post([
        { name: 'auth-token', value: 'tw-token', domain: '.twitch.tv' },
        { name: 'session_token', value: 'kick', domain: '.kick.com' },
      ]);
      expect(ok.status).toBe(200);
      expect(received).toHaveLength(1);
      expect(received[0]!.map((c) => c.name)).toEqual(['auth-token']);
      expect(bridge.getStatus().message).toContain('Twitch session');
    } finally {
      bridge.destroy();
    }
  });
});
