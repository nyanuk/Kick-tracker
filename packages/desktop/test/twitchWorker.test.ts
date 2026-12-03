import type { BrowserWindowConstructorOptions } from 'electron';
import { describe, expect, it } from 'vitest';
import { createDefaultDesktopConfig, type DesktopConfig } from '../src/shared/desktopConfig.js';
import {
  extractTwitchChannelSlugFromUrl,
  TWITCH_WORKER_IPC_CHANNELS,
} from '../src/shared/workerIpc.js';
import type { ResourceFilterSession } from '../src/main/resourceFilter.js';
import {
  buildTwitchWorkerWindowOptions,
  createTwitchWorkerManager,
  isAllowedTwitchNavigationUrl,
  isTwitchLoginUrl,
  normalizeTwitchChannelSlug,
  parseTwitchAuthTokenInput,
  shouldBlockTwitchRequest,
  TWITCH_DROPS_CAMPAIGNS_URL,
  TWITCH_DROPS_INVENTORY_URL,
  TWITCH_LOGIN_URL,
  TWITCH_WORKER_PARTITION,
  type TwitchManagedWindow,
} from '../src/main/twitchWorker.js';

const PRELOAD = 'twitchPreload.cjs';
const TOKEN = 'abcdefghijklmnopqrstuvwxyz0123';

function config(patch: Partial<DesktopConfig> = {}): DesktopConfig {
  return { ...createDefaultDesktopConfig(), ...patch };
}

describe('buildTwitchWorkerWindowOptions', () => {
  it('builds hidden worker options on persist:twitch with throttling and spellcheck off', () => {
    const opts = buildTwitchWorkerWindowOptions(config({ workerMode: 'hidden' }), PRELOAD);
    expect(opts.show).toBe(false);
    expect(opts.skipTaskbar).toBe(true);
    expect(opts.webPreferences).toMatchObject({
      partition: TWITCH_WORKER_PARTITION,
      backgroundThrottling: false,
      spellcheck: false,
      contextIsolation: true,
      nodeIntegration: false,
      preload: PRELOAD,
    });
    expect(opts.webPreferences?.offscreen).toBeUndefined();
  });

  it('builds offscreen_1fps worker options', () => {
    const opts = buildTwitchWorkerWindowOptions(config({ workerMode: 'offscreen_1fps' }), PRELOAD);
    expect(opts.show).toBe(false);
    expect(opts.webPreferences).toMatchObject({ offscreen: true, partition: 'persist:twitch' });
  });

  it('builds micro_window worker options as a 180x110 frameless window', () => {
    const opts = buildTwitchWorkerWindowOptions(config({ workerMode: 'micro_window' }), PRELOAD);
    expect(opts).toMatchObject({ show: true, frame: false, width: 180, height: 110, alwaysOnTop: false });
    expect(opts.webPreferences).toMatchObject({ partition: 'persist:twitch', backgroundThrottling: false });
  });

  it('builds a visible 640x720 login window without the worker preload', () => {
    const opts = buildTwitchWorkerWindowOptions(config({ workerMode: 'offscreen_1fps' }), PRELOAD, 'login');
    expect(opts).toMatchObject({ show: true, frame: true, width: 640, height: 720 });
    expect(opts.webPreferences?.partition).toBe('persist:twitch');
    expect(opts.webPreferences?.preload).toBeUndefined();
    expect(opts.webPreferences?.offscreen).toBeUndefined();
  });

  it('builds a framed non-offscreen preview window', () => {
    const opts = buildTwitchWorkerWindowOptions(config({ workerMode: 'offscreen_1fps' }), PRELOAD, 'preview');
    expect(opts).toMatchObject({ show: true, frame: true, width: 640, height: 360 });
    expect(opts.webPreferences).toMatchObject({ offscreen: false, preload: PRELOAD });
  });
});

describe('shouldBlockTwitchRequest', () => {
  const hidden = config({ resourceSaverEnabled: true });

  it('never blocks while visible or with resource saver off', () => {
    const img = 'https://static-cdn.jtvnw.net/emoticons/v2/1/default/dark/1.0.png';
    expect(shouldBlockTwitchRequest(img, 'image', hidden, true)).toBe(false);
    expect(shouldBlockTwitchRequest(img, 'image', config({ resourceSaverEnabled: false }), false)).toBe(false);
  });

  it('allows Twitch core, GQL, auth and HLS video', () => {
    for (const [url, type] of [
      ['https://www.twitch.tv/somechannel', 'mainFrame'],
      ['https://gql.twitch.tv/gql', 'xhr'],
      ['https://id.twitch.tv/oauth2/validate', 'xhr'],
      ['https://passport.twitch.tv/login', 'xhr'],
      ['https://video-weaver.fra05.hls.ttvnw.net/v1/playlist/abc.m3u8', 'xhr'],
      ['https://video-edge-1.fra05.abs.hls.ttvnw.net/v1/segment/xyz.ts', 'media'],
      ['https://usher.ttvnw.net/api/channel/hls/somechannel.m3u8', 'xhr'],
      ['https://challenges.cloudflare.com/turnstile/v0/api.js', 'script'],
      ['https://client-api.arkoselabs.com/fc/gt2/public_key/abc', 'xhr'],
      ['https://hcaptcha.com/1/api.js', 'script'],
      ['https://www.recaptcha.net/recaptcha/api.js', 'script'],
      ['wss://irc-ws.chat.twitch.tv/', 'websocket'],
    ] as const) {
      expect(shouldBlockTwitchRequest(url, type, hidden, false), url).toBe(false);
    }
  });

  it('allows challenge provider images even while hidden', () => {
    expect(
      shouldBlockTwitchRequest('https://client-api.arkoselabs.com/cdn/fc/assets/image.png', 'image', hidden, false),
    ).toBe(false);
  });

  it('blocks cosmetic images, fonts and analytics while hidden', () => {
    expect(
      shouldBlockTwitchRequest('https://static-cdn.jtvnw.net/jtv_user_pictures/x-profile_image-70x70.png', 'image', hidden, false),
    ).toBe(true);
    expect(shouldBlockTwitchRequest('https://www.twitch.tv/assets/font.woff2', 'font', hidden, false)).toBe(true);
    expect(
      shouldBlockTwitchRequest('https://www.google-analytics.com/analytics.js', 'script', hidden, false),
    ).toBe(true);
    expect(shouldBlockTwitchRequest('https://cdn.7tv.app/emote/1/1x.webp', 'image', hidden, false)).toBe(true);
  });

  it('fails open for malformed or non-http URLs', () => {
    expect(shouldBlockTwitchRequest('not a url', 'image', hidden, false)).toBe(false);
    expect(shouldBlockTwitchRequest('data:image/png;base64,AAAA', 'image', hidden, false)).toBe(false);
  });
});

describe('Twitch URL helpers', () => {
  it('allows Twitch and challenge navigation only over https', () => {
    expect(isAllowedTwitchNavigationUrl('https://www.twitch.tv/login')).toBe(true);
    expect(isAllowedTwitchNavigationUrl('https://id.twitch.tv/oauth2/authorize')).toBe(true);
    expect(isAllowedTwitchNavigationUrl('https://challenges.cloudflare.com/x')).toBe(true);
    expect(isAllowedTwitchNavigationUrl('about:blank')).toBe(true);
    expect(isAllowedTwitchNavigationUrl('http://www.twitch.tv/')).toBe(false);
    expect(isAllowedTwitchNavigationUrl('https://twitch.tv.evil.com/')).toBe(false);
    expect(isAllowedTwitchNavigationUrl('https://kick.com/')).toBe(false);
  });

  it('extracts channel slugs and skips reserved routes', () => {
    expect(extractTwitchChannelSlugFromUrl('https://www.twitch.tv/Shroud')).toBe('shroud');
    expect(extractTwitchChannelSlugFromUrl('https://www.twitch.tv/some_user/videos')).toBe('some_user');
    expect(extractTwitchChannelSlugFromUrl('https://www.twitch.tv/drops/inventory')).toBeNull();
    expect(extractTwitchChannelSlugFromUrl('https://www.twitch.tv/directory/category/rust')).toBeNull();
    expect(extractTwitchChannelSlugFromUrl('https://kick.com/shroud')).toBeNull();
  });

  it('normalizes channel logins', () => {
    expect(normalizeTwitchChannelSlug('  @Some_User ')).toBe('some_user');
    expect(normalizeTwitchChannelSlug('bad slug')).toBeNull();
    expect(normalizeTwitchChannelSlug(null)).toBeNull();
  });

  it('recognizes Twitch sign-in pages', () => {
    expect(isTwitchLoginUrl('https://www.twitch.tv/login')).toBe(true);
    expect(isTwitchLoginUrl('https://www.twitch.tv/login?redirect=%2Fdrops%2Finventory')).toBe(true);
    expect(isTwitchLoginUrl('https://twitch.tv/signup')).toBe(true);
    expect(isTwitchLoginUrl('https://passport.twitch.tv/login')).toBe(true);
    expect(isTwitchLoginUrl('https://id.twitch.tv/oauth2/authorize')).toBe(true);

    expect(isTwitchLoginUrl('https://www.twitch.tv/drops/inventory')).toBe(false);
    expect(isTwitchLoginUrl('https://www.twitch.tv/loginchannel')).toBe(false);
    expect(isTwitchLoginUrl('https://www.twitch.tv/somechannel/login')).toBe(false);
    expect(isTwitchLoginUrl('http://www.twitch.tv/login')).toBe(false);
    expect(isTwitchLoginUrl('https://evil.com/login')).toBe(false);
    expect(isTwitchLoginUrl(null)).toBe(false);
    expect(isTwitchLoginUrl('')).toBe(false);
  });

  it('exposes the drops campaigns directory as an allowed URL', () => {
    expect(TWITCH_DROPS_CAMPAIGNS_URL).toBe('https://www.twitch.tv/drops/campaigns');
    expect(isAllowedTwitchNavigationUrl(TWITCH_DROPS_CAMPAIGNS_URL)).toBe(true);
    expect(extractTwitchChannelSlugFromUrl(TWITCH_DROPS_CAMPAIGNS_URL)).toBeNull();
  });
});

describe('parseTwitchAuthTokenInput', () => {
  it('accepts a raw token', () => {
    expect(parseTwitchAuthTokenInput(`  ${TOKEN}  `)).toBe(TOKEN);
    expect(parseTwitchAuthTokenInput(`"${TOKEN}"`)).toBe(TOKEN);
  });

  it('accepts auth-token= and auth_token= assignments and cookie headers', () => {
    expect(parseTwitchAuthTokenInput(`auth-token=${TOKEN}`)).toBe(TOKEN);
    expect(parseTwitchAuthTokenInput(`auth_token=${TOKEN}`)).toBe(TOKEN);
    expect(parseTwitchAuthTokenInput(`Cookie: unique_id=abc; auth-token=${TOKEN}; twilight-user=xyz`)).toBe(TOKEN);
  });

  it('accepts a DevTools table row', () => {
    expect(parseTwitchAuthTokenInput(`auth-token\t${TOKEN}\t.twitch.tv\t/`)).toBe(TOKEN);
  });

  it('rejects input without a usable token', () => {
    expect(parseTwitchAuthTokenInput('')).toBeNull();
    expect(parseTwitchAuthTokenInput('unique_id=abc; persistent=1')).toBeNull();
    expect(parseTwitchAuthTokenInput('auth-token=short')).toBeNull();
    expect(parseTwitchAuthTokenInput('not a token at all')).toBeNull();
  });
});

interface FakeWindow extends TwitchManagedWindow {
  options: BrowserWindowConstructorOptions;
  loadedUrls: string[];
  sent: Array<{ channel: string; payload: unknown }>;
  muted: boolean[];
  frameRates: number[];
  showCount: number;
  hideCount: number;
  destroyCount: number;
  emitContents(event: string, ...args: unknown[]): void;
  emitWindow(event: string, ...args: unknown[]): void;
}

function createHarness() {
  const windows: FakeWindow[] = [];
  let nextId = 1;
  type StoredCookie = { name: string; value: string; domain?: string };
  let cookies: StoredCookie[] = [];
  const setCalls: Array<Record<string, unknown>> = [];
  let beforeRequest: ((d: { url: string; resourceType: string }, cb: (r: { cancel?: boolean }) => void) => void) | null =
    null;
  let cookieChanged: ((...args: unknown[]) => void) | null = null;
  let userAgent = 'Mozilla/5.0 Chrome/140.0 Electron/38.0.0 Safari/537.36';

  const ses: ResourceFilterSession = {
    webRequest: {
      onBeforeRequest: (listener) => {
        beforeRequest = listener;
      },
    },
    getUserAgent: () => userAgent,
    setUserAgent: (ua) => {
      userAgent = ua;
    },
    clearStorageData: async () => {
      cookies = [];
    },
    cookies: {
      set: async (details) => {
        setCalls.push({ ...details });
        cookies = cookies.filter((c) => c.name !== details.name);
        cookies.push({ name: details.name, value: details.value, domain: details.domain });
      },
      get: async (filter) => cookies.filter((c) => !filter.name || c.name === filter.name),
      flushStore: async () => {},
      on: (_event, listener) => {
        cookieChanged = listener;
      },
    },
  };

  const createWindow = (options: BrowserWindowConstructorOptions): TwitchManagedWindow => {
    const contentsListeners = new Map<string, Array<(...args: any[]) => void>>();
    const windowListeners = new Map<string, Array<(...args: any[]) => void>>();
    let destroyed = false;
    let url = '';
    const win: FakeWindow = {
      options,
      loadedUrls: [],
      sent: [],
      muted: [],
      frameRates: [],
      showCount: 0,
      hideCount: 0,
      destroyCount: 0,
      webContents: {
        id: nextId++,
        setAudioMuted: (m) => {
          win.muted.push(m);
        },
        send: (channel, payload) => {
          win.sent.push({ channel, payload });
        },
        setFrameRate: (fps) => {
          win.frameRates.push(fps);
        },
        getURL: () => url,
        getOSProcessId: () => 0,
        isDestroyed: () => destroyed,
        setWindowOpenHandler: () => {},
        on: (event, listener) => {
          contentsListeners.set(event, [...(contentsListeners.get(event) ?? []), listener]);
        },
      },
      isDestroyed: () => destroyed,
      show: () => {
        win.showCount += 1;
      },
      focus: () => {},
      hide: () => {
        win.hideCount += 1;
      },
      close: () => {
        win.emitWindow('close', { preventDefault: () => {} });
      },
      destroy: () => {
        if (destroyed) return;
        destroyed = true;
        win.destroyCount += 1;
        win.emitWindow('closed');
      },
      loadURL: async (target) => {
        url = target;
        win.loadedUrls.push(target);
      },
      on: (event, listener) => {
        windowListeners.set(event, [...(windowListeners.get(event) ?? []), listener]);
      },
      emitContents: (event, ...args) => {
        for (const l of contentsListeners.get(event) ?? []) l(...args);
      },
      emitWindow: (event, ...args) => {
        for (const l of windowListeners.get(event) ?? []) l(...args);
      },
    };
    windows.push(win);
    return win;
  };

  return {
    windows,
    ses,
    setCalls,
    createWindow,
    getSession: () => ses,
    filter: (url: string, resourceType: string) => {
      let cancel: boolean | undefined;
      beforeRequest?.({ url, resourceType }, (r) => {
        cancel = r.cancel;
      });
      return cancel;
    },
    addCookie: (c: StoredCookie) => {
      cookies = cookies.filter((existing) => existing.name !== c.name);
      cookies.push(c);
      cookieChanged?.({}, c, 'explicit', false);
    },
    emitCookieChange: (c: StoredCookie, cause: string, removed: boolean) => {
      if (removed) {
        cookies = cookies.filter((existing) => existing.name !== c.name);
      } else {
        cookies = cookies.filter((existing) => existing.name !== c.name);
        cookies.push(c);
      }
      cookieChanged?.({}, c, cause, removed);
    },
    getUserAgent: () => userAgent,
  };
}

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe('createTwitchWorkerManager', () => {
  function create(h: ReturnType<typeof createHarness>, extra: Partial<Parameters<typeof createTwitchWorkerManager>[0]> = {}) {
    return createTwitchWorkerManager({
      preloadPath: PRELOAD,
      initialConfig: config({ workerMode: 'offscreen_1fps' }),
      isAppQuitting: () => false,
      createWindow: h.createWindow,
      getSession: h.getSession,
      retryDelayMs: 0,
      ...extra,
    });
  }

  it('navigates to a channel in an offscreen 1fps worker and installs the request filter', async () => {
    const h = createHarness();
    const manager = create(h);
    const res = await manager.navigateToChannel('SomeChannel');

    expect(res.ok).toBe(true);
    expect(h.windows).toHaveLength(1);
    expect(h.windows[0].options.webPreferences?.offscreen).toBe(true);
    expect(h.windows[0].frameRates).toEqual([1]);
    expect(h.windows[0].loadedUrls).toEqual(['https://www.twitch.tv/somechannel']);
    expect(manager.getWebContentsId()).toBe(h.windows[0].webContents.id);
    expect(h.getUserAgent()).not.toContain('Electron');
    expect(h.filter('https://static-cdn.jtvnw.net/a.png', 'image')).toBe(true);
    expect(h.filter('https://gql.twitch.tv/gql', 'xhr')).toBe(false);
  });

  it('rejects invalid channel slugs without creating a window', async () => {
    const h = createHarness();
    const manager = create(h);
    const res = await manager.navigateToChannel('../evil');
    expect(res.ok).toBe(false);
    expect(h.windows).toHaveLength(0);
  });

  it('opens the drops inventory and mutes / pushes prefs to the worker', async () => {
    const h = createHarness();
    const manager = create(h);
    manager.syncWorkerPrefs({ autoClaimChannelPoints: true, autoClaimDrops: true, ecoMode160p: true, tabMute: false });
    await manager.navigateToDropsInventory();
    const win = h.windows[0];
    expect(win.loadedUrls).toEqual([TWITCH_DROPS_INVENTORY_URL]);
    expect(win.muted.at(-1)).toBe(true); // hidden worker is always muted
    const prefsMsg = win.sent.filter((m) => m.channel === TWITCH_WORKER_IPC_CHANNELS.SET_PREFS).at(-1);
    expect(prefsMsg?.payload).toEqual({
      autoClaimChannelPoints: true,
      autoClaimDrops: true,
      suppressChat: true,
      ecoMode160p: true,
      muted: true,
    });
  });

  it('opens the drops campaigns directory in the same worker after the inventory', async () => {
    const h = createHarness();
    const manager = create(h);
    await manager.navigateToDropsInventory();
    const res = await manager.navigateToDropsCampaigns();
    expect(res.ok).toBe(true);
    expect(h.windows).toHaveLength(1);
    expect(h.windows[0].loadedUrls).toEqual([TWITCH_DROPS_INVENTORY_URL, TWITCH_DROPS_CAMPAIGNS_URL]);
    expect(manager.getCurrentUrl()).toBe(TWITCH_DROPS_CAMPAIGNS_URL);
  });

  it('reports auth cookie loss so the keeper can block farming', async () => {
    const h = createHarness();
    const authChanges: boolean[] = [];
    const manager = create(h, { onAuthCookieChanged: (has) => authChanges.push(has) });
    await manager.importAuthTokenCookie(TOKEN);
    expect(authChanges).toEqual([true]);
    await manager.clearSession();
    expect(authChanges).toEqual([true, false]);
    await expect(manager.hasAuthCookie()).resolves.toBe(false);
  });

  it('opens the in-app login window and confirms login once auth-token appears', async () => {
    const h = createHarness();
    let detected = 0;
    const authChanges: boolean[] = [];
    const manager = create(h, {
      onLoginDetected: () => {
        detected += 1;
      },
      onAuthCookieChanged: (has) => authChanges.push(has),
      loginPollIntervalMs: 60_000,
    });

    const res = await manager.openInAppLogin();
    expect(res).toEqual({});
    const loginWin = h.windows[0];
    expect(loginWin.options).toMatchObject({ width: 640, height: 720, show: true });
    expect(loginWin.loadedUrls).toEqual([TWITCH_LOGIN_URL]);
    expect(manager.isLoginPending()).toBe(true);

    h.addCookie({ name: 'auth-token', value: TOKEN, domain: '.twitch.tv' });
    await flush();

    expect(detected).toBe(1);
    expect(authChanges).toContain(true);
    expect(manager.isLoginPending()).toBe(false);
    expect(loginWin.destroyCount).toBe(1);
    await expect(manager.hasAuthCookie()).resolves.toBe(true);
    manager.destroy();
  });

  it('clears the pending flag when the user closes the login window', async () => {
    const h = createHarness();
    let closed = 0;
    const manager = create(h, { onLoginWindowClosed: () => (closed += 1), loginPollIntervalMs: 60_000 });
    await manager.openInAppLogin();
    h.windows[0].emitWindow('closed');
    expect(manager.isLoginPending()).toBe(false);
    expect(closed).toBe(1);
    manager.destroy();
  });

  it('ignores transient overwrite cookie removals and keeps login window open until token changes', async () => {
    const h = createHarness();
    const authChanges: boolean[] = [];
    let detected = 0;
    const manager = create(h, {
      onLoginDetected: () => (detected += 1),
      onAuthCookieChanged: (has) => authChanges.push(has),
      loginPollIntervalMs: 60_000,
    });

    h.addCookie({ name: 'auth-token', value: TOKEN, domain: '.twitch.tv' });
    await expect(manager.hasAuthCookie()).resolves.toBe(true);

    // Chromium fires removed=true with cause='overwrite' milliseconds before writing the new cookie.
    h.emitCookieChange({ name: 'auth-token', value: TOKEN, domain: '.twitch.tv' }, 'overwrite', true);
    h.emitCookieChange({ name: 'auth-token', value: TOKEN, domain: '.twitch.tv' }, 'explicit', false);
    await flush();
    expect(authChanges).toEqual([true]);

    // Opening login when an existing cookie is already present should NOT close immediately.
    await manager.openInAppLogin();
    const loginWin = h.windows[0];
    expect(manager.isLoginPending()).toBe(true);
    expect(loginWin.destroyCount).toBe(0);

    // Once Twitch issues a fresh auth-token, login completes cleanly.
    const nextToken = `${TOKEN}_rotated`;
    h.addCookie({ name: 'auth-token', value: nextToken, domain: '.twitch.tv' });
    await flush();
    expect(detected).toBe(1);
    expect(manager.isLoginPending()).toBe(false);
    expect(loginWin.destroyCount).toBe(1);
    manager.destroy();
  });

  it('imports an auth-token cookie into persist:twitch', async () => {
    const h = createHarness();
    let detected = 0;
    const manager = create(h, { onLoginDetected: () => (detected += 1) });

    const res = await manager.importAuthTokenCookie(`auth_token=${TOKEN}`);
    expect(res).toEqual({ ok: true });
    expect(h.setCalls).toHaveLength(1);
    expect(h.setCalls[0]).toMatchObject({
      url: 'https://www.twitch.tv',
      name: 'auth-token',
      value: TOKEN,
      domain: '.twitch.tv',
      path: '/',
      secure: true,
      httpOnly: false,
    });
    expect(detected).toBe(1);
    await expect(manager.hasAuthCookie()).resolves.toBe(true);
  });

  it('rejects an unusable cookie paste', async () => {
    const h = createHarness();
    const manager = create(h);
    const res = await manager.importAuthTokenCookie('hello');
    expect(res.ok).toBe(false);
    expect(h.setCalls).toHaveLength(0);
  });

  it('promotes the offscreen worker to a preview window and restores it on hide', async () => {
    const h = createHarness();
    const manager = create(h);
    await manager.navigateToChannel('somechannel');

    const shown = await manager.toggleWindow(true);
    expect(shown.visible).toBe(true);
    expect(manager.isWindowVisible()).toBe(true);
    expect(h.windows).toHaveLength(2);
    expect(h.windows[0].destroyCount).toBe(1);
    expect(h.windows[1].options.webPreferences?.offscreen).toBe(false);
    expect(h.windows[1].loadedUrls).toEqual(['https://www.twitch.tv/somechannel']);

    const hidden = await manager.toggleWindow(false);
    expect(hidden.visible).toBe(false);
    expect(h.windows).toHaveLength(3);
    expect(h.windows[2].options.webPreferences?.offscreen).toBe(true);
    expect(h.windows[2].loadedUrls).toEqual(['https://www.twitch.tv/somechannel']);
  });

  it('hides (not destroys) a hidden-mode window shown then closed by the user', async () => {
    const h = createHarness();
    let closedByUser = 0;
    const manager = createTwitchWorkerManager({
      preloadPath: PRELOAD,
      initialConfig: config({ workerMode: 'hidden' }),
      isAppQuitting: () => false,
      createWindow: h.createWindow,
      getSession: h.getSession,
      onUserClosedWindow: () => (closedByUser += 1),
    });
    await manager.toggleWindow(true);
    expect(h.windows[0].loadedUrls).toEqual(['https://www.twitch.tv/']);
    h.windows[0].close();
    expect(h.windows[0].hideCount).toBe(1);
    expect(h.windows[0].destroyCount).toBe(0);
    expect(manager.isWindowVisible()).toBe(false);
    expect(closedByUser).toBe(1);
  });

  it('stop() and destroy() tear down windows', async () => {
    const h = createHarness();
    const manager = create(h);
    await manager.navigateToChannel('somechannel');
    manager.stop();
    expect(h.windows[0].destroyCount).toBe(1);
    expect(manager.getWebContentsId()).toBeNull();
    await manager.navigateToChannel('other');
    manager.destroy();
    expect(h.windows[1].destroyCount).toBe(1);
  });
});
