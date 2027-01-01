import type { BrowserWindowConstructorOptions } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { createDefaultAppState, type AppState } from '@kick-tracker/core';
import { createDefaultDesktopConfig, type DesktopConfig } from '../src/shared/desktopConfig.js';
import { WORKER_IPC_CHANNELS } from '../src/shared/workerIpc.js';
import { shouldBlockWorkerRequest } from '../src/main/resourceFilter.js';
import {
  buildKickWorkerWindowOptions,
  claimKickChallengeById,
  claimKickDropReward,
  createKickWorkerManager,
  enforceWorkerAudioAndFilterState,
  fetchCategoryLiveChannels,
  fetchChannelLiveMap,
  fetchDropsCampaignsAndProgress,
  fetchKickAccountAndInventory,
  fetchLiveChannelsForDrops,
  isAllowedKickNavigationUrl,
  isAllowedOAuthPopupUrl,
  markKickRewardsUnboxed,
  sanitizeBrowserUserAgent,
  summarizeCookies,
  parseKickCookieInput,
  type WorkerManagedWindow,
  type WorkerWindowLike,
} from '../src/main/kickWorker.js';
import type { ResourceFilterSession } from '../src/main/resourceFilter.js';
import { buildTrayTooltip } from '../src/main/tray.js';

function createMockWorkerWindow(): {
  win: WorkerWindowLike;
  muteCalls: boolean[];
  sentMessages: Array<{ channel: string; payload: unknown }>;
} {
  const muteCalls: boolean[] = [];
  const sentMessages: Array<{ channel: string; payload: unknown }> = [];

  const win: WorkerWindowLike = {
    isDestroyed: () => false,
    webContents: {
      setAudioMuted: vi.fn((muted: boolean) => {
        muteCalls.push(muted);
      }),
      send: vi.fn((channel: string, payload: unknown) => {
        sentMessages.push({ channel, payload });
      }),
    },
  };

  return { win, muteCalls, sentMessages };
}

describe('buildKickWorkerWindowOptions', () => {
  const preloadPath = 'D:\\Kick extension\\packages\\desktop\\dist\\preload\\kickPreload.cjs';

  it('builds hidden worker options with persist:kick and backgroundThrottling disabled', () => {
    const config: DesktopConfig = {
      ...createDefaultDesktopConfig(),
      workerMode: 'hidden',
    };
    const opts = buildKickWorkerWindowOptions(config, preloadPath);

    expect(opts.show).toBe(false);
    expect(opts.skipTaskbar).toBe(true);
    expect(opts.width).toBe(640);
    expect(opts.height).toBe(360);
    expect(opts.webPreferences).toMatchObject({
      backgroundThrottling: false,
      partition: 'persist:kick',
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      preload: preloadPath,
    });
    expect(opts.webPreferences?.offscreen).toBeUndefined();
  });

  it('puts a secondary account window in its own session partition', () => {
    const config: DesktopConfig = {
      ...createDefaultDesktopConfig(),
      workerMode: 'hidden',
    };

    const hidden = buildKickWorkerWindowOptions(config, preloadPath, false, 'persist:kick-a2');
    expect(hidden.webPreferences?.partition).toBe('persist:kick-a2');

    const preview = buildKickWorkerWindowOptions(config, preloadPath, true, 'persist:kick-a2');
    expect(preview.webPreferences?.partition).toBe('persist:kick-a2');
  });

  it('builds offscreen_1fps worker options with offscreen enabled and security flags', () => {
    const config: DesktopConfig = {
      ...createDefaultDesktopConfig(),
      workerMode: 'offscreen_1fps',
    };
    const opts = buildKickWorkerWindowOptions(config, preloadPath);

    expect(opts.show).toBe(false);
    expect(opts.skipTaskbar).toBe(true);
    expect(opts.width).toBe(640);
    expect(opts.height).toBe(360);
    expect(opts.webPreferences).toMatchObject({
      offscreen: true,
      backgroundThrottling: false,
      partition: 'persist:kick',
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      preload: preloadPath,
    });
  });

  it('builds micro_window worker options as 180x110 frameless non-topmost window', () => {
    const config: DesktopConfig = {
      ...createDefaultDesktopConfig(),
      workerMode: 'micro_window',
    };
    const opts = buildKickWorkerWindowOptions(config, preloadPath);

    expect(opts.show).toBe(true);
    expect(opts.skipTaskbar).toBe(true);
    expect(opts.frame).toBe(false);
    expect(opts.width).toBe(180);
    expect(opts.height).toBe(110);
    expect(opts.alwaysOnTop).toBe(false);
    expect(opts.webPreferences).toMatchObject({
      backgroundThrottling: false,
      partition: 'persist:kick',
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      preload: preloadPath,
    });
  });
});

describe('enforceWorkerAudioAndFilterState', () => {
  it('forces setAudioMuted(true) whenever isVisible is false even if allowPreviewUnmute is true', () => {
    const { win, muteCalls, sentMessages } = createMockWorkerWindow();

    enforceWorkerAudioAndFilterState(win, false, true);

    expect(muteCalls).toEqual([true]);
    expect(sentMessages).toEqual([
      { channel: WORKER_IPC_CHANNELS.SET_CHAT_CSS_ENABLED, payload: true },
    ]);
  });

  it('unmutes only when isVisible is true AND allowPreviewUnmute is true', () => {
    const mutedPreview = createMockWorkerWindow();
    enforceWorkerAudioAndFilterState(mutedPreview.win, true, false);
    expect(mutedPreview.muteCalls).toEqual([true]);
    expect(mutedPreview.sentMessages).toEqual([
      { channel: WORKER_IPC_CHANNELS.SET_CHAT_CSS_ENABLED, payload: false },
    ]);

    const unmutedPreview = createMockWorkerWindow();
    enforceWorkerAudioAndFilterState(unmutedPreview.win, true, true);
    expect(unmutedPreview.muteCalls).toEqual([false]);
    expect(unmutedPreview.sentMessages).toEqual([
      { channel: WORKER_IPC_CHANNELS.SET_CHAT_CSS_ENABLED, payload: false },
    ]);
  });

  it('re-enforces audio mute and resource-saver blocking after previewing and re-hiding Kick window', () => {
    const { win, muteCalls, sentMessages } = createMockWorkerWindow();
    const config = createDefaultDesktopConfig();

    // 1. User opens preview and unmutes audio
    enforceWorkerAudioAndFilterState(win, true, true, config.resourceSaverEnabled);
    expect(shouldBlockWorkerRequest('https://cdn.7tv.app/emote.webp', 'image', config, true)).toBe(
      false,
    );

    // 2. User hides Kick window (allowPreviewUnmute remains true in state)
    enforceWorkerAudioAndFilterState(win, false, true, config.resourceSaverEnabled);
    expect(shouldBlockWorkerRequest('https://cdn.7tv.app/emote.webp', 'image', config, false)).toBe(
      true,
    );

    expect(muteCalls).toEqual([false, true]);
    expect(sentMessages).toEqual([
      { channel: WORKER_IPC_CHANNELS.SET_CHAT_CSS_ENABLED, payload: false },
      { channel: WORKER_IPC_CHANNELS.SET_CHAT_CSS_ENABLED, payload: true },
    ]);
  });

  it('disables chat CSS suppression when resourceSaverEnabled is false while still muting when hidden', () => {
    const { win, muteCalls, sentMessages } = createMockWorkerWindow();

    enforceWorkerAudioAndFilterState(win, false, true, false);

    expect(muteCalls).toEqual([true]);
    expect(sentMessages).toEqual([
      { channel: WORKER_IPC_CHANNELS.SET_CHAT_CSS_ENABLED, payload: false },
    ]);
  });
});

describe('isAllowedKickNavigationUrl and OAuth domains', () => {
  it('allows kick.com and auth challenge domains while blocking unrelated sites and schemes', () => {
    expect(isAllowedKickNavigationUrl('https://kick.com/xqc')).toBe(true);
    expect(isAllowedKickNavigationUrl('https://www.kick.com/')).toBe(true);
    expect(isAllowedKickNavigationUrl('https://challenges.cloudflare.com/cdn-cgi/l/chk')).toBe(
      true,
    );
    expect(isAllowedKickNavigationUrl('https://hcaptcha.com/1/api.js')).toBe(true);
    expect(isAllowedKickNavigationUrl('https://www.recaptcha.net/recaptcha/api2/bframe')).toBe(
      true,
    );
    expect(isAllowedKickNavigationUrl('https://www.google.com/recaptcha/api2/anchor')).toBe(true);
    expect(isAllowedKickNavigationUrl('about:blank')).toBe(true);

    expect(isAllowedKickNavigationUrl('https://evil.example.com/phish')).toBe(false);
    expect(isAllowedKickNavigationUrl('file:///C:/Windows/System32/calc.exe')).toBe(false);
    expect(isAllowedKickNavigationUrl('javascript:alert(1)')).toBe(false);
  });

  it('allows Google and Apple OAuth identity provider domains for sign-in', () => {
    expect(
      isAllowedKickNavigationUrl(
        'https://accounts.google.com/o/oauth2/v2/auth?client_id=123&response_type=code',
      ),
    ).toBe(true);
    expect(
      isAllowedKickNavigationUrl('https://appleid.apple.com/auth/authorize?client_id=kick'),
    ).toBe(true);
    expect(isAllowedKickNavigationUrl('https://ssl.gstatic.com/accounts/ui/avatar_2x.png')).toBe(
      true,
    );
  });
});

describe('sanitizeBrowserUserAgent and isAllowedOAuthPopupUrl', () => {
  it('strips Electron and KickTracker app tokens to prevent Google 403 disallowed_useragent block', () => {
    const rawElectronUa =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) KickTracker/0.1.0 Chrome/130.0.6723.137 Electron/33.2.1 Safari/537.36';
    const cleanUa = sanitizeBrowserUserAgent(rawElectronUa);

    expect(cleanUa).not.toContain('Electron');
    expect(cleanUa).not.toContain('KickTracker');
    expect(cleanUa).toContain('Chrome/130.0.6723.137');
    expect(cleanUa).toContain('Safari/537.36');
    expect(cleanUa).toBe(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.6723.137 Safari/537.36',
    );

    const packagedScopedUa =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) @kick-tracker/desktop/0.1.0 Chrome/156.0.8078.109 Electron/45.5.0 Safari/537.36';
    expect(sanitizeBrowserUserAgent(packagedScopedUa)).toBe(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.8078.109 Safari/537.36',
    );

    const packagedSpacedUa =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Kick Tracker/0.1.0 Chrome/156.0.8078.109 Electron/45.5.0 Safari/537.36';
    expect(sanitizeBrowserUserAgent(packagedSpacedUa)).toBe(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.8078.109 Safari/537.36',
    );
    expect(sanitizeBrowserUserAgent(packagedSpacedUa.replace('Kick Tracker/', 'Kicker/'))).toBe(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.8078.109 Safari/537.36',
    );
  });

  it('identifies permitted OAuth popup URLs for Google, Apple, and Kick login', () => {
    expect(
      isAllowedOAuthPopupUrl(
        'https://accounts.google.com/o/oauth2/v2/auth?client_id=kick&response_type=code',
      ),
    ).toBe(true);
    expect(
      isAllowedOAuthPopupUrl('https://appleid.apple.com/auth/authorize?client_id=com.kick.app'),
    ).toBe(true);
    expect(isAllowedOAuthPopupUrl('https://kick.com/auth/login')).toBe(true);

    expect(isAllowedOAuthPopupUrl('https://evil.example.com/login')).toBe(false);
    expect(isAllowedOAuthPopupUrl('https://recaptcha.net/recaptcha/api2/bframe')).toBe(false);
  });
});

describe('buildTrayTooltip', () => {
  it('formats active watching tooltip with level, percentage, priority rank, and channel slug', () => {
    const state: AppState = {
      ...createDefaultAppState(),
      profileProgress: {
        username: 'tester',
        level: 63,
        totalXp: null,
        progressXp: null,
        xpToNextLevel: null,
        percentToNextLevel: 75,
        source: 'dom',
        updatedAt: '2026-11-28T20:00:00.000Z',
      },
      keeperConfig: {
        ...createDefaultAppState().keeperConfig,
        enabled: true,
        priorityChannels: ['xqc', 'shroud'],
      },
      keeperRuntime: {
        ...createDefaultAppState().keeperRuntime,
        activeChannelSlug: 'xqc',
        activeSource: 'priority',
        playbackState: 'playing',
      },
    };

    expect(buildTrayTooltip(state)).toBe('Kicker • Lvl 63 (75%) • Watching #1 xqc');
  });

  it('formats stopped and auth_blocked states accurately', () => {
    const base = createDefaultAppState();
    const stoppedState: AppState = {
      ...base,
      profileProgress: {
        username: 'tester',
        level: 63,
        totalXp: null,
        progressXp: null,
        xpToNextLevel: null,
        percentToNextLevel: 75,
        source: 'dom',
        updatedAt: '2026-11-28T20:00:00.000Z',
      },
      keeperConfig: {
        ...base.keeperConfig,
        enabled: false,
      },
    };
    expect(buildTrayTooltip(stoppedState)).toBe('Kicker • Lvl 63 (75%) • Stopped');

    const authBlockedState: AppState = {
      ...base,
      keeperConfig: {
        ...base.keeperConfig,
        enabled: true,
      },
      keeperRuntime: {
        ...base.keeperRuntime,
        playbackState: 'auth_blocked',
      },
    };
    expect(buildTrayTooltip(authBlockedState)).toBe('Kicker • Auth Needed');
  });
});

describe('createKickWorkerManager', () => {
  function createFakeWindowHarness() {
    const createdWindows: Array<{
      options: BrowserWindowConstructorOptions;
      win: WorkerManagedWindow;
      loadedUrls: string[];
      muteCalls: boolean[];
      sentMessages: Array<{ channel: string; payload: unknown }>;
      setFrameRateCalls: number[];
      reloadCount: number;
      showCount: number;
      hideCount: number;
      destroyCount: number;
      setUrl: (url: string) => void;
      emitWebContentsEvent: (event: string, ...args: unknown[]) => void;
      emitWindowEvent: (event: string, ...args: unknown[]) => void;
      getWindowOpenHandler: () =>
        | ((details: { url: string }) => {
            action: 'deny' | 'allow';
            overrideBrowserWindowOptions?: BrowserWindowConstructorOptions;
          })
        | null;
    }> = [];

    const createWindow = (options: BrowserWindowConstructorOptions) => {
      let currentLoadedUrl = 'about:blank';
      let destroyed = false;
      const loadedUrls: string[] = [];
      const muteCalls: boolean[] = [];
      const sentMessages: Array<{ channel: string; payload: unknown }> = [];
      const setFrameRateCalls: number[] = [];
      const winListeners = new Map<string, Array<(...args: unknown[]) => void>>();
      const wcListeners = new Map<string, Array<(...args: unknown[]) => void>>();
      let windowOpenHandler:
        | ((details: { url: string }) => {
            action: 'deny' | 'allow';
            overrideBrowserWindowOptions?: BrowserWindowConstructorOptions;
          })
        | null = null;

      const emit = (
        map: Map<string, Array<(...args: unknown[]) => void>>,
        event: string,
        ...args: unknown[]
      ) => {
        for (const cb of map.get(event) ?? []) {
          cb(...args);
        }
      };

      const entry = {
        options,
        loadedUrls,
        muteCalls,
        sentMessages,
        setFrameRateCalls,
        reloadCount: 0,
        showCount: 0,
        hideCount: 0,
        destroyCount: 0,
        setUrl(url: string) {
          currentLoadedUrl = url;
        },
        emitWebContentsEvent(event: string, ...args: unknown[]) {
          emit(wcListeners, event, ...args);
        },
        emitWindowEvent(event: string, ...args: unknown[]) {
          emit(winListeners, event, ...args);
        },
        getWindowOpenHandler() {
          return windowOpenHandler;
        },
        win: null as unknown as WorkerManagedWindow,
      };

      const win: WorkerManagedWindow = {
        isDestroyed: () => destroyed,
        show: () => {
          entry.showCount += 1;
        },
        focus: () => {},
        hide: () => {
          entry.hideCount += 1;
        },
        destroy: () => {
          destroyed = true;
          entry.destroyCount += 1;
          emit(winListeners, 'closed');
        },
        loadURL: async (url: string) => {
          currentLoadedUrl = url;
          loadedUrls.push(url);
          emit(wcListeners, 'did-finish-load');
        },
        on: (event: string, listener: (...args: unknown[]) => void) => {
          const list = winListeners.get(event) ?? [];
          list.push(listener);
          winListeners.set(event, list);
          return win;
        },
        webContents: {
          id: createdWindows.length + 10,
          isDestroyed: () => destroyed,
          getURL: () => currentLoadedUrl,
          getOSProcessId: () => 1234,
          reload: () => {
            entry.reloadCount += 1;
          },
          setAudioMuted: (muted: boolean) => {
            muteCalls.push(muted);
          },
          send: (channel: string, payload: unknown) => {
            sentMessages.push({ channel, payload });
          },
          setFrameRate: (fps: number) => {
            setFrameRateCalls.push(fps);
          },
          setWindowOpenHandler: (handler: (details: { url: string }) => {
            action: 'deny' | 'allow';
            overrideBrowserWindowOptions?: BrowserWindowConstructorOptions;
          }) => {
            windowOpenHandler = handler;
          },
          on: (event: string, listener: (...args: unknown[]) => void) => {
            const list = wcListeners.get(event) ?? [];
            list.push(listener);
            wcListeners.set(event, list);
            return win.webContents;
          },
        },
      };

      entry.win = win;
      createdWindows.push(entry);
      return win;
    };

    let currentSessionUserAgent =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) KickTracker/0.1.0 Chrome/130.0.6723.137 Electron/33.2.1 Safari/537.36';

    const fakeSession: ResourceFilterSession = {
      webRequest: {
        onBeforeRequest: () => {},
      },
      getUserAgent: () => currentSessionUserAgent,
      setUserAgent: (ua: string) => {
        currentSessionUserAgent = ua;
      },
    };

    return {
      createdWindows,
      createWindow,
      getSession: () => fakeSession,
      getSessionUserAgent: () => currentSessionUserAgent,
    };
  }

  function createSessionAndVaultHarness() {
    const base = createFakeWindowHarness();
    const storedCookies: Array<{
      name: string;
      value: string;
      domain?: string;
      path?: string;
      secure?: boolean;
      httpOnly?: boolean;
      sameSite?: string;
      expirationDate?: number;
    }> = [];
    let flushStoreCount = 0;
    let clearCacheCount = 0;
    let clearStorageDataCount = 0;
    const clearStorageCalls: Array<unknown> = [];
    let cookieChangeListeners: Array<(...args: any[]) => void> = [];
    let headersReceivedListener:
      | ((
          details: { url: string; resourceType: string; statusCode?: number; statusLine?: string },
          cb: (res: { cancel?: boolean }) => void,
        ) => void)
      | null = null;
    let errorOccurredListener:
      | ((details: { url: string; resourceType: string; error: string }) => void)
      | null = null;
    const loadResultsQueue: Array<Error | 'ok'> = [];

    const sessionWithCookies: ResourceFilterSession = {
      ...base.getSession(),
      webRequest: {
        ...base.getSession().webRequest,
        onHeadersReceived: (listener) => {
          headersReceivedListener = listener;
        },
        onErrorOccurred: (listener) => {
          errorOccurredListener = listener;
        },
      },
      clearCache: async () => {
        clearCacheCount += 1;
      },
      clearStorageData: async (opts) => {
        clearStorageDataCount += 1;
        clearStorageCalls.push(opts ?? null);
        if (!opts || !opts.storages || opts.storages.includes('cookies')) {
          storedCookies.length = 0;
        }
      },
      cookies: {
        set: async (details) => {
          const idx = storedCookies.findIndex((c) => c.name === details.name);
          const entry = {
            name: details.name,
            value: details.value,
            domain: details.domain,
            path: details.path,
            secure: details.secure,
            httpOnly: details.httpOnly,
            sameSite: details.sameSite,
            expirationDate: details.expirationDate,
          };
          if (idx >= 0) storedCookies[idx] = entry;
          else storedCookies.push(entry);
        },
        get: async () => storedCookies.map((c) => ({ ...c })),
        flushStore: async () => {
          flushStoreCount += 1;
        },
        on: (event, listener) => {
          if (event === 'changed') {
            cookieChangeListeners.push(listener);
          }
        },
      },
    };

    const createWindowWithFailureSupport = (opts: BrowserWindowConstructorOptions) => {
      const win = base.createWindow(opts);
      const origLoadUrl = win.loadURL.bind(win);
      win.loadURL = async (url: string) => {
        const next = loadResultsQueue.shift();
        if (next instanceof Error) {
          throw next;
        }
        return origLoadUrl(url);
      };
      return win;
    };

    let vaultCookies: Array<{
      name: string;
      value: string;
      domain?: string;
      path?: string;
      secure?: boolean;
      httpOnly?: boolean;
      sameSite?: 'unspecified' | 'no_restriction' | 'lax' | 'strict';
      expirationDate?: number;
    }> = [];
    let vaultClearCount = 0;

    const cookieVault = {
      getVaultPath: () => 'memory://kick-cookies.vault',
      load: async () => vaultCookies.map((c) => ({ ...c })),
      save: async (cookies: typeof vaultCookies) => {
        vaultCookies = cookies.map((c) => ({ ...c }));
        return true;
      },
      upsert: async (cookies: typeof vaultCookies) => {
        const map = new Map(vaultCookies.map((c) => [c.name, c]));
        for (const c of cookies) {
          if (c.name && c.value.trim()) {
            map.set(c.name, { ...c });
          }
        }
        vaultCookies = Array.from(map.values());
        return true;
      },
      clear: async () => {
        vaultClearCount += 1;
        vaultCookies = [];
      },
    };

    return {
      ...base,
      createWindow: createWindowWithFailureSupport,
      getSession: () => sessionWithCookies,
      storedCookies,
      getFlushStoreCount: () => flushStoreCount,
      getClearCacheCount: () => clearCacheCount,
      getClearStorageDataCount: () => clearStorageDataCount,
      getClearStorageCalls: () => clearStorageCalls,
      emitHeadersReceived: (details: {
        url: string;
        resourceType: string;
        statusCode?: number;
        statusLine?: string;
      }) => headersReceivedListener?.(details, () => {}),
      emitErrorOccurred: (details: { url: string; resourceType: string; error: string }) =>
        errorOccurredListener?.(details),
      queueLoadResult: (res: Error | 'ok') => loadResultsQueue.push(res),
      cookieVault,
      setVaultCookies: (c: typeof vaultCookies) => {
        vaultCookies = c.map((x) => ({ ...x }));
      },
      getVaultCookies: () => vaultCookies,
      getVaultClearCount: () => vaultClearCount,
    };
  }

  it('loads https://kick.com/ when setKickWindowVisible(true) is called before any URL is loaded', async () => {
    const harness = createFakeWindowHarness();
    const manager = createKickWorkerManager({
      preloadPath: 'kickPreload.cjs',
      initialConfig: createDefaultDesktopConfig(),
      notify: async () => {},
      isAppQuitting: () => false,
      createWindow: harness.createWindow,
      getSession: harness.getSession,
    });

    await manager.actions.setKickWindowVisible?.(true);

    expect(harness.createdWindows).toHaveLength(1);
    expect(harness.createdWindows[0].showCount).toBe(1);
    expect(harness.createdWindows[0].loadedUrls).toEqual(['https://kick.com/']);

    // Re-hiding and re-showing after Kick.com is already loaded does not needlessly reload
    await manager.actions.setKickWindowVisible?.(false);
    await manager.actions.setKickWindowVisible?.(true);
    expect(harness.createdWindows[0].loadedUrls).toEqual(['https://kick.com/']);
  });

  it('preserves active webContents URL and visibility across workerMode switches', async () => {
    const harness = createFakeWindowHarness();
    const manager = createKickWorkerManager({
      preloadPath: 'kickPreload.cjs',
      initialConfig: createDefaultDesktopConfig(),
      notify: async () => {},
      isAppQuitting: () => false,
      createWindow: harness.createWindow,
      getSession: harness.getSession,
    });

    await manager.actions.setKickWindowVisible?.(true);
    // Simulate user navigating to login/channel manually inside the preview window
    harness.createdWindows[0].setUrl('https://kick.com/login');

    await manager.syncDesktopConfig({
      ...createDefaultDesktopConfig(),
      workerMode: 'offscreen_1fps',
    });

    expect(harness.createdWindows).toHaveLength(2);
    expect(harness.createdWindows[0].destroyCount).toBe(1);
    expect(harness.createdWindows[1].showCount).toBe(1);
    expect(harness.createdWindows[1].loadedUrls).toEqual(['https://kick.com/login']);
  });

  it('promotes offscreen_1fps window to framed non-offscreen 640x360 preview on show and restores offscreen_1fps muted on hide', async () => {
    const harness = createFakeWindowHarness();
    const manager = createKickWorkerManager({
      preloadPath: 'kickPreload.cjs',
      initialConfig: { ...createDefaultDesktopConfig(), workerMode: 'offscreen_1fps' },
      notify: async () => {},
      isAppQuitting: () => false,
      createWindow: harness.createWindow,
      getSession: harness.getSession,
    });

    await manager.actions.navigateWorker('https://kick.com/xqc');
    expect(harness.createdWindows).toHaveLength(1);
    expect(harness.createdWindows[0].options.webPreferences?.offscreen).toBe(true);
    expect(harness.createdWindows[0].setFrameRateCalls).toEqual([1]);

    // Show Kick Window -> promotes to interactive framed non-offscreen 640x360 preserving URL
    await manager.actions.setKickWindowVisible?.(true);
    expect(harness.createdWindows).toHaveLength(2);
    expect(harness.createdWindows[0].destroyCount).toBe(1);

    const previewWin = harness.createdWindows[1];
    expect(previewWin.options.width).toBe(640);
    expect(previewWin.options.height).toBe(360);
    expect(previewWin.options.frame).toBe(true);
    expect(previewWin.options.show).toBe(true);
    expect(previewWin.options.skipTaskbar).toBe(false);
    expect(previewWin.options.webPreferences?.offscreen).toBe(false);
    expect(previewWin.setFrameRateCalls).toEqual([]);
    expect(previewWin.showCount).toBe(1);
    expect(previewWin.loadedUrls).toEqual(['https://kick.com/xqc']);

    // User unmutes preview and navigates to login inside preview
    manager.syncPreviewUnmuted(true);
    expect(previewWin.muteCalls[previewWin.muteCalls.length - 1]).toBe(false);
    previewWin.setUrl('https://kick.com/login');

    // Hide Kick Window -> restores offscreen_1fps with preserved URL and setAudioMuted(true)
    await manager.actions.setKickWindowVisible?.(false);
    expect(harness.createdWindows).toHaveLength(3);
    expect(previewWin.destroyCount).toBe(1);

    const restoredWin = harness.createdWindows[2];
    expect(restoredWin.options.webPreferences?.offscreen).toBe(true);
    expect(restoredWin.setFrameRateCalls).toEqual([1]);
    expect(restoredWin.loadedUrls).toEqual(['https://kick.com/login']);
    expect(restoredWin.muteCalls[restoredWin.muteCalls.length - 1]).toBe(true);
  });

  it('promotes micro_window to framed non-offscreen 640x360 preview on show and restores micro_window muted on hide or close', async () => {
    const harness = createFakeWindowHarness();
    const onUserClosedPreview = vi.fn();
    const manager = createKickWorkerManager({
      preloadPath: 'kickPreload.cjs',
      initialConfig: { ...createDefaultDesktopConfig(), workerMode: 'micro_window' },
      notify: async () => {},
      onUserClosedPreview,
      isAppQuitting: () => false,
      createWindow: harness.createWindow,
      getSession: harness.getSession,
    });

    await manager.actions.navigateWorker('https://kick.com/shroud');
    expect(harness.createdWindows[0].options.width).toBe(180);
    expect(harness.createdWindows[0].options.height).toBe(110);
    expect(harness.createdWindows[0].options.frame).toBe(false);

    await manager.actions.setKickWindowVisible?.(true);
    expect(harness.createdWindows).toHaveLength(2);
    expect(harness.createdWindows[0].destroyCount).toBe(1);

    const previewWin = harness.createdWindows[1];
    expect(previewWin.options.width).toBe(640);
    expect(previewWin.options.height).toBe(360);
    expect(previewWin.options.frame).toBe(true);
    expect(previewWin.options.show).toBe(true);
    expect(previewWin.options.skipTaskbar).toBe(false);
    expect(previewWin.options.webPreferences?.offscreen).toBe(false);
    expect(previewWin.loadedUrls).toEqual(['https://kick.com/shroud']);

    // Hide via setKickWindowVisible(false)
    await manager.actions.setKickWindowVisible?.(false);
    expect(harness.createdWindows).toHaveLength(3);
    expect(previewWin.destroyCount).toBe(1);
    const restored1 = harness.createdWindows[2];
    expect(restored1.options.width).toBe(180);
    expect(restored1.options.height).toBe(110);
    expect(restored1.options.frame).toBe(false);
    expect(restored1.loadedUrls).toEqual(['https://kick.com/shroud']);
    expect(restored1.muteCalls[restored1.muteCalls.length - 1]).toBe(true);

    // Show again and simulate user clicking X (close event)
    await manager.actions.setKickWindowVisible?.(true);
    expect(harness.createdWindows).toHaveLength(4);
    const previewWin2 = harness.createdWindows[3];
    const preventDefault = vi.fn();
    previewWin2.emitWindowEvent('close', { preventDefault });
    await Promise.resolve();
    await Promise.resolve();

    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(onUserClosedPreview).toHaveBeenCalledTimes(1);
    expect(harness.createdWindows).toHaveLength(5);
    const restored2 = harness.createdWindows[4];
    expect(restored2.options.width).toBe(180);
    expect(restored2.options.height).toBe(110);
    expect(restored2.options.frame).toBe(false);
    expect(restored2.muteCalls[restored2.muteCalls.length - 1]).toBe(true);
  });

  it('awaits did-finish-load on reloadWorker and sends APPLY_ECO_QUALITY on did-finish-load after reload and workerMode recreation', async () => {
    const harness = createFakeWindowHarness();
    const manager = createKickWorkerManager({
      preloadPath: 'kickPreload.cjs',
      initialConfig: { ...createDefaultDesktopConfig(), workerMode: 'hidden' },
      notify: async () => {},
      isAppQuitting: () => false,
      createWindow: harness.createWindow,
      getSession: harness.getSession,
    });

    manager.actions.syncKeeperConfig?.({ enabled: true, ecoMode160p: true });
    await manager.actions.navigateWorker('https://kick.com/xqc');

    const win0 = harness.createdWindows[0];
    expect(win0.sentMessages).toContainEqual({
      channel: WORKER_IPC_CHANNELS.COMMAND,
      payload: { type: 'APPLY_ECO_QUALITY' },
    });

    win0.sentMessages.length = 0;

    let reloadResolved = false;
    const reloadPromise = manager.actions.reloadWorker().then(() => {
      reloadResolved = true;
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(win0.reloadCount).toBe(1);
    expect(reloadResolved).toBe(false);
    expect(
      win0.sentMessages.some(
        (m) =>
          m.channel === WORKER_IPC_CHANNELS.COMMAND &&
          (m.payload as { type?: string })?.type === 'APPLY_ECO_QUALITY',
      ),
    ).toBe(false);

    win0.emitWebContentsEvent('did-finish-load');
    await reloadPromise;
    expect(reloadResolved).toBe(true);
    expect(win0.sentMessages).toContainEqual({
      channel: WORKER_IPC_CHANNELS.COMMAND,
      payload: { type: 'APPLY_ECO_QUALITY' },
    });

    // Mode recreation preserves Eco 160p after did-finish-load on the newly recreated window
    await manager.syncDesktopConfig({
      ...createDefaultDesktopConfig(),
      workerMode: 'offscreen_1fps',
    });
    expect(harness.createdWindows).toHaveLength(2);
    expect(harness.createdWindows[1].sentMessages).toContainEqual({
      channel: WORKER_IPC_CHANNELS.COMMAND,
      payload: { type: 'APPLY_ECO_QUALITY' },
    });

    // When ecoMode160p or keeper enabled is false, did-finish-load does NOT send APPLY_ECO_QUALITY
    manager.actions.syncKeeperConfig?.({ enabled: true, ecoMode160p: false });
    harness.createdWindows[1].sentMessages.length = 0;
    harness.createdWindows[1].emitWebContentsEvent('did-finish-load');
    expect(
      harness.createdWindows[1].sentMessages.some(
        (m) =>
          m.channel === WORKER_IPC_CHANNELS.COMMAND &&
          (m.payload as { type?: string })?.type === 'APPLY_ECO_QUALITY',
      ),
    ).toBe(false);
  });

  it('sanitizes session user-agent and configures setWindowOpenHandler to allow Google/Apple OAuth popups while denying others', async () => {
    const harness = createFakeWindowHarness();
    const manager = createKickWorkerManager({
      preloadPath: 'kickPreload.cjs',
      initialConfig: createDefaultDesktopConfig(),
      notify: async () => {},
      isAppQuitting: () => false,
      createWindow: harness.createWindow,
      getSession: harness.getSession,
    });

    await manager.actions.navigateWorker('https://kick.com/');

    // 1. Session User-Agent is sanitized (no Electron, no KickTracker)
    expect(harness.getSessionUserAgent()).not.toContain('Electron');
    expect(harness.getSessionUserAgent()).not.toContain('KickTracker');
    expect(harness.getSessionUserAgent()).toContain('Chrome');

    // 2. setWindowOpenHandler allows Google OAuth popup with persist:kick session partition
    const handler = harness.createdWindows[0].getWindowOpenHandler();
    expect(handler).not.toBeNull();

    const googleOAuthDecision = handler!({
      url: 'https://accounts.google.com/o/oauth2/v2/auth?client_id=kick&response_type=code',
    });
    expect(googleOAuthDecision.action).toBe('allow');
    expect(googleOAuthDecision.overrideBrowserWindowOptions).toMatchObject({
      width: 500,
      height: 650,
      frame: true,
      webPreferences: {
        partition: 'persist:kick',
      },
    });

    // 3. Apple OAuth popup is allowed
    const appleDecision = handler!({
      url: 'https://appleid.apple.com/auth/authorize?client_id=kick',
    });
    expect(appleDecision.action).toBe('allow');

    // 4. Untrusted external URLs are denied
    const evilDecision = handler!({
      url: 'https://evil.example.com/login',
    });
    expect(evilDecision.action).toBe('deny');
  });

  describe('parseKickCookieInput', () => {
    it('parses Laravel eyJpdiI6 raw tokens as kick_session and Sanctum/other raw tokens as session_token', () => {
      const resKickSession = parseKickCookieInput('eyJpdiI6Inh5eiIsInZhbHVlIjoiMTIzIn0=');
      expect(resKickSession).toEqual([
        { name: 'kick_session', value: 'eyJpdiI6Inh5eiIsInZhbHVlIjoiMTIzIn0=' },
      ]);

      const resSessionToken = parseKickCookieInput('123456%7Cabcdeftoken');
      expect(resSessionToken).toEqual([
        { name: 'session_token', value: '123456%7Cabcdeftoken' },
      ]);
    });

    it('parses name=value single cookie', () => {
      const res = parseKickCookieInput('kick_session=abc123xyz;');
      expect(res).toEqual([{ name: 'kick_session', value: 'abc123xyz' }]);
    });

    it('parses multiple cookies from header string', () => {
      const res = parseKickCookieInput(
        'kick_session=sess123; cf_clearance=cf456; __cf_bm=bm789;',
      );
      expect(res).toEqual([
        { name: 'kick_session', value: 'sess123' },
        { name: 'cf_clearance', value: 'cf456' },
        { name: '__cf_bm', value: 'bm789' },
      ]);
    });

    it('returns empty array on blank input', () => {
      expect(parseKickCookieInput('')).toEqual([]);
      expect(parseKickCookieInput('   ;  ; ')).toEqual([]);
    });

    it('strips Cookie: prefix and surrounding quotes from header strings', () => {
      const res = parseKickCookieInput(
        'Cookie: kick_session="quoted_sess_val"; XSRF-TOKEN=xsrf_val\n',
      );
      expect(res).toEqual([
        { name: 'kick_session', value: 'quoted_sess_val' },
        { name: 'XSRF-TOKEN', value: 'xsrf_val' },
      ]);
    });

    it('parses tab-separated DevTools cookie rows', () => {
      const res = parseKickCookieInput(
        'Name\tValue\tDomain\tPath\nkick_session\tdev_sess_val\t.kick.com\t/\ncf_clearance\tcf_val\t.kick.com\t/',
      );
      expect(res).toEqual([
        { name: 'kick_session', value: 'dev_sess_val' },
        { name: 'cf_clearance', value: 'cf_val' },
      ]);
    });
  });

  describe('cookie vault sync, flushStore, and resilient loadURL', () => {
    it('importKickCookie sets cookies, calls flushStore, saves to cookieVault, and handles __Host- cookies without domain', async () => {
      const harness = createSessionAndVaultHarness();
      const onCookiesChanged = vi.fn();
      const manager = createKickWorkerManager({
        preloadPath: 'kickPreload.cjs',
        initialConfig: createDefaultDesktopConfig(),
        notify: async () => {},
        isAppQuitting: () => false,
        createWindow: harness.createWindow,
        getSession: harness.getSession,
        cookieVault: harness.cookieVault,
        onCookiesChanged,
        retryDelayMs: 0,
      });

      const res = await manager.actions.importKickCookie?.(
        'kick_session=sess-abc; __Host-session_token=host-tok',
      );

      expect(res?.loadError).toBeUndefined();
      expect(harness.getFlushStoreCount()).toBeGreaterThanOrEqual(1);
      expect(harness.storedCookies).toHaveLength(2);
      const hostCookie = harness.storedCookies.find((c) => c.name === '__Host-session_token');
      expect(hostCookie?.domain).toBeUndefined();
      expect(hostCookie?.path).toBe('/');
      expect(hostCookie?.secure).toBe(true);

      const vaultCookies = harness.getVaultCookies();
      expect(vaultCookies.map((c) => c.name)).toEqual(['kick_session', '__Host-session_token']);
      expect(onCookiesChanged).toHaveBeenCalledWith({
        hasSavedSessionCookie: true,
        savedCookieCount: 2,
        savedCookieNames: ['__Host-session_token', 'kick_session'],
      });
    });

    it('sets httpOnly=false on session_token and XSRF-TOKEN while keeping kick_session httpOnly=true, and requires session_token for hasSavedSessionCookie', async () => {
      expect(summarizeCookies([{ name: 'kick_session', value: 'guest' }]).hasSavedSessionCookie).toBe(
        false,
      );
      expect(
        summarizeCookies([{ name: 'session_token', value: '123%7Cabc' }]).hasSavedSessionCookie,
      ).toBe(true);

      const harness = createSessionAndVaultHarness();
      const onCookiesChanged = vi.fn();
      const manager = createKickWorkerManager({
        preloadPath: 'kickPreload.cjs',
        initialConfig: createDefaultDesktopConfig(),
        notify: async () => {},
        isAppQuitting: () => false,
        createWindow: harness.createWindow,
        getSession: harness.getSession,
        cookieVault: harness.cookieVault,
        onCookiesChanged,
        retryDelayMs: 0,
      });

      const res = await manager.actions.importKickCookie?.(
        'session_token=123456%7Cabc; XSRF-TOKEN=xsrf123; kick_session=eyJpdiI6abc',
      );
      expect(res?.loadError).toBeUndefined();
      expect(harness.storedCookies.find((c) => c.name === 'session_token')?.httpOnly).toBe(false);
      expect(harness.storedCookies.find((c) => c.name === 'XSRF-TOKEN')?.httpOnly).toBe(false);
      expect(harness.storedCookies.find((c) => c.name === 'kick_session')?.httpOnly).toBe(true);
      expect(onCookiesChanged).toHaveBeenCalledWith({
        hasSavedSessionCookie: true,
        savedCookieCount: 3,
        savedCookieNames: ['session_token', 'XSRF-TOKEN', 'kick_session'],
      });
    });

    it('restoreSavedCookies re-hydrates missing cookies from cookieVault into persist:kick and flushes', async () => {
      const harness = createSessionAndVaultHarness();
      harness.setVaultCookies([
        {
          name: 'session_token',
          value: 'restored-secret',
          domain: '.kick.com',
          path: '/',
          secure: true,
          httpOnly: true,
        },
        {
          name: 'XSRF-TOKEN',
          value: 'xsrf-secret',
          domain: '.kick.com',
          path: '/',
          secure: true,
        },
      ]);

      const manager = createKickWorkerManager({
        preloadPath: 'kickPreload.cjs',
        initialConfig: createDefaultDesktopConfig(),
        notify: async () => {},
        isAppQuitting: () => false,
        createWindow: harness.createWindow,
        getSession: harness.getSession,
        cookieVault: harness.cookieVault,
        retryDelayMs: 0,
      });

      const summary = await manager.actions.restoreSavedCookies?.();
      expect(summary).toEqual({
        hasSavedSessionCookie: true,
        savedCookieCount: 2,
        savedCookieNames: ['session_token', 'XSRF-TOKEN'],
      });
      expect(harness.storedCookies).toHaveLength(2);
      const restoredToken = harness.storedCookies.find((c) => c.name === 'session_token');
      expect(restoredToken?.value).toBe('restored-secret');
      // Self-heals legacy vaulted session_token that was stored with httpOnly: true
      expect(restoredToken?.httpOnly).toBe(false);
      expect(harness.getFlushStoreCount()).toBeGreaterThanOrEqual(1);
    });

    it('restoreSavedCookies mirrors existing partition cookies into an empty cookieVault', async () => {
      const harness = createSessionAndVaultHarness();
      await harness.getSession().cookies!.set({
        url: 'https://kick.com',
        name: 'session_token',
        value: 'already-in-partition',
        domain: '.kick.com',
        path: '/',
        secure: true,
        httpOnly: false,
      });

      const manager = createKickWorkerManager({
        preloadPath: 'kickPreload.cjs',
        initialConfig: createDefaultDesktopConfig(),
        notify: async () => {},
        isAppQuitting: () => false,
        createWindow: harness.createWindow,
        getSession: harness.getSession,
        cookieVault: harness.cookieVault,
        retryDelayMs: 0,
      });

      const summary = await manager.actions.restoreSavedCookies?.();
      expect(summary?.hasSavedSessionCookie).toBe(true);
      expect(harness.getVaultCookies().map((c) => c.name)).toContain('session_token');
    });

    it('retries once after clearCache (never clearStorageData) on ERR_FAILED (-2) and handles persistent load failures without throwing', async () => {
      const harness = createSessionAndVaultHarness();
      const errFailed1 = Object.assign(new Error("ERR_FAILED (-2) loading 'https://kick.com/'"), {
        code: 'ERR_FAILED',
        errno: -2,
      });
      const errFailed2 = Object.assign(new Error("ERR_FAILED (-2) loading 'https://kick.com/'"), {
        code: 'ERR_FAILED',
        errno: -2,
      });

      const manager = createKickWorkerManager({
        preloadPath: 'kickPreload.cjs',
        initialConfig: createDefaultDesktopConfig(),
        notify: async () => {},
        isAppQuitting: () => false,
        createWindow: harness.createWindow,
        getSession: harness.getSession,
        cookieVault: harness.cookieVault,
        retryDelayMs: 0,
      });

      // 1. First load fails with ERR_FAILED (-2), retry succeeds cleanly with scoped SW/cache clear only (preserving cookies)
      harness.queueLoadResult(errFailed1);
      harness.queueLoadResult('ok');
      const importRes = await manager.actions.importKickCookie?.('eyJpdiI6InRlc3QifQ==');
      expect(importRes?.loadError).toBeUndefined();
      expect(harness.getClearCacheCount()).toBe(1);
      expect(harness.getClearStorageCalls()).toEqual([
        { storages: ['serviceworkers', 'cachestorage', 'shadercache'] },
      ]);
      expect(harness.storedCookies).toHaveLength(1);
      expect(harness.getVaultCookies()).toHaveLength(1);

      // 2. Both initial + retry fail with ERR_FAILED (-2) -> captures main-frame network diagnostics & logs safely
      const freshHarness = createSessionAndVaultHarness();
      const diagLogs: string[] = [];
      const freshManager = createKickWorkerManager({
        preloadPath: 'kickPreload.cjs',
        initialConfig: createDefaultDesktopConfig(),
        notify: async () => {},
        isAppQuitting: () => false,
        createWindow: (opts) => {
          const w = freshHarness.createWindow(opts);
          const orig = w.loadURL.bind(w);
          w.loadURL = async (url: string) => {
            freshHarness.emitHeadersReceived({
              url,
              resourceType: 'mainFrame',
              statusCode: 403,
              statusLine: 'HTTP/1.1 403 Forbidden',
            });
            freshHarness.emitErrorOccurred({
              url,
              resourceType: 'mainFrame',
              error: 'net::ERR_CONNECTION_RESET',
            });
            return orig(url);
          };
          return w;
        },
        getSession: freshHarness.getSession,
        cookieVault: freshHarness.cookieVault,
        logDiagnostic: (line) => diagLogs.push(line),
        retryDelayMs: 0,
      });
      freshHarness.queueLoadResult(errFailed1);
      freshHarness.queueLoadResult(errFailed2);
      const showRes = await freshManager.actions.setKickWindowVisible?.(true);
      expect(showRes?.loadError).toContain('ERR_FAILED');
      expect(showRes?.loadError).toContain('net=net::ERR_CONNECTION_RESET');
      expect(showRes?.loadError).toContain('status=403');
      expect(diagLogs.length).toBeGreaterThanOrEqual(1);
      expect(diagLogs[0]).toContain('net=net::ERR_CONNECTION_RESET');
      expect(freshHarness.createdWindows[0].showCount).toBe(1);

      // 3. ERR_ABORTED (-3) is treated as benign redirect / non-error
      const errAborted = Object.assign(new Error("ERR_ABORTED (-3) loading 'https://kick.com/'"), {
        code: 'ERR_ABORTED',
        errno: -3,
      });
      harness.queueLoadResult(errAborted);
      const navRes = await manager.actions.importKickCookie?.('kick_session=after-abort');
      expect(navRes?.loadError).toBeUndefined();
    });

    it('clearSessionStorage clears both session storage and cookieVault and resets saved cookie status', async () => {
      const harness = createSessionAndVaultHarness();
      const onCookiesChanged = vi.fn();
      const manager = createKickWorkerManager({
        preloadPath: 'kickPreload.cjs',
        initialConfig: createDefaultDesktopConfig(),
        notify: async () => {},
        isAppQuitting: () => false,
        createWindow: harness.createWindow,
        getSession: harness.getSession,
        cookieVault: harness.cookieVault,
        onCookiesChanged,
        retryDelayMs: 0,
      });

      await manager.actions.importKickCookie?.('kick_session=to-be-cleared');
      expect(harness.getVaultCookies()).toHaveLength(1);

      await manager.actions.clearSessionStorage?.();
      expect(harness.getClearStorageDataCount()).toBe(1);
      expect(harness.getVaultClearCount()).toBe(1);
      expect(harness.getVaultCookies()).toEqual([]);
      expect(onCookiesChanged).toHaveBeenLastCalledWith({
        hasSavedSessionCookie: false,
        savedCookieCount: 0,
        savedCookieNames: [],
      });
    });
  });

  describe('category channel directory scanner (24/7 farming)', () => {
    it('fetchCategoryLiveChannels fetches Kick subcategory directory page 1 (and page 2 when full) and parses streamTitle & categorySlug', async () => {
      const requestedUrls: string[] = [];
      const page1Items = Array.from({ length: 24 }, (_, idx) => ({
        session_title: idx === 5 ? '24/7 Chill Vibes Subathon' : `Regular Stream ${idx}`,
        is_live: true,
        viewer_count: 5000 - idx * 50,
        channel: {
          slug: idx === 5 ? 'chill247' : `chan${idx}`,
          user: { username: idx === 5 ? 'Chill247' : `Chan${idx}` },
        },
        categories: [{ name: 'Just Chatting', slug: 'just-chatting' }],
      }));
      const page2Items = [
        {
          session_title: 'Night Marathon 24-7',
          is_live: true,
          viewer_count: 150,
          channel: {
            slug: 'night247',
            user: { username: 'Night247' },
          },
          categories: [{ name: 'Just Chatting', slug: 'just-chatting' }],
        },
      ];

      const mockFetch = vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        requestedUrls.push(url);
        const isPage2 = url.includes('page=2');
        return new Response(JSON.stringify({ data: isPage2 ? page2Items : page1Items }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }) as unknown as typeof fetch;

      const results = await fetchCategoryLiveChannels('Just Chatting', mockFetch);
      expect(requestedUrls).toEqual([
        'https://kick.com/stream/livestreams/en?page=1&limit=24&subcategory=just-chatting&sort=desc',
        'https://kick.com/stream/livestreams/en?page=2&limit=24&subcategory=just-chatting&sort=desc',
      ]);
      expect(results).toHaveLength(25);
      const match = results.find((c) => c.slug === 'chill247');
      expect(match).toEqual({
        slug: 'chill247',
        displayName: 'Chill247',
        isLive: true,
        viewerCount: 4750,
        category: 'Just Chatting',
        categorySlug: 'just-chatting',
        streamTitle: '24/7 Chill Vibes Subathon',
      });
    });

    it('fetchChannelLiveMap scans fallbackCategory automatically when fallbackMode is category while preserving cached isFollowed', async () => {
      const state: AppState = {
        ...createDefaultAppState(),
        keeperConfig: {
          ...createDefaultAppState().keeperConfig,
          priorityChannels: ['alpha'],
          fallbackMode: 'category',
          fallbackCategory: 'Just Chatting',
        },
      };

      const mockFetch = vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes('/stream/livestreams/en')) {
          return new Response(
            JSON.stringify({
              data: [
                {
                  session_title: '24/7 Farming Beats',
                  is_live: true,
                  viewer_count: 880,
                  channel: { slug: 'beats247', user: { username: 'Beats247' } },
                  categories: [{ name: 'Just Chatting', slug: 'just-chatting' }],
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({
            slug: 'alpha',
            livestream: null,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }) as unknown as typeof fetch;

      const cached = {
        beats247: { slug: 'beats247', isLive: false, isFollowed: true },
      };

      const liveMap = await fetchChannelLiveMap(state, cached, mockFetch);
      expect(liveMap.beats247).toMatchObject({
        slug: 'beats247',
        isLive: true,
        isFollowed: true,
        category: 'Just Chatting',
        categorySlug: 'just-chatting',
        streamTitle: '24/7 Farming Beats',
      });
    });

    it('fetchDropsCampaignsAndProgress sends Bearer session_token and merges campaign progress', async () => {
      const seenAuthHeaders: Array<string | null> = [];
      const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        const headers = new Headers(init?.headers);
        seenAuthHeaders.push(headers.get('Authorization'));
        if (url.includes('/drops/campaigns')) {
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: 'c1',
                  name: 'Test Drop',
                  starts_at: '2026-11-01T00:00:00Z',
                  ends_at: '2026-12-30T00:00:00Z',
                  category: { name: 'Arkheron', slug: 'arkheron' },
                  rewards: [{ id: 'r1', name: 'Skin', required_units: 120 }],
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({
            data: [{ id: 'c1', progress_units: 60 }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }) as unknown as typeof fetch;

      const campaigns = await fetchDropsCampaignsAndProgress({
        fetchImpl: mockFetch,
        sessionToken: '999%7Csecret-tok',
        nowMs: Date.parse('2026-11-29T15:00:00Z'),
      });

      expect(seenAuthHeaders[1]).toBe('Bearer 999|secret-tok');
      expect(campaigns).toHaveLength(1);
      expect(campaigns[0]).toMatchObject({
        id: 'c1',
        progressMinutes: 60,
        remainingMinutes: 60,
        status: 'active',
      });
    });

    it('fetchKickAccountAndInventory aggregates user, level, streak, challenges, collectibles, v2/boxed rewards, drops, and followed channels', async () => {
      const seenAuth: string[] = [];
      const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        const headers = new Headers(init?.headers);
        const auth = headers.get('Authorization');
        if (auth) seenAuth.push(auth);

        const jsonRes = (body: unknown, status = 200) =>
          new Response(JSON.stringify(body), {
            status,
            headers: { 'content-type': 'application/json' },
          });

        if (url.includes('/api/v1/user')) {
          return jsonRes({ id: 777, username: 'nanuk007' });
        }
        if (url.includes('/v1/gamification/user/level')) {
          return jsonRes({ data: { level: 32, progress_xp: 500, xp_to_next_level: 1500, total_xp: 22500 } });
        }
        if (url.includes('/v1/gamification/streak')) {
          return jsonRes({
            data: { current_streak: 12, recharge: { balance: 1 }, window: { ends_at: '2026-11-30T01:00:00Z' } },
          });
        }
        if (url.includes('/v1/gamification/challenges')) {
          return jsonRes({
            data: [
              { id: 'daily-1', name: 'Daily Reward', contributes_to_streak: true, status: 'claimable' },
              {
                id: 'watch-1',
                name: 'Sunset Reward Case',
                contributes_to_streak: false,
                status: 'in_progress',
                current_value: 90,
                target_value: 180,
              },
            ],
          });
        }
        if (url.includes('/v1/gamification/collectibles')) {
          return jsonRes({
            data: [
              { id: 'col-1', name: 'Neon Emote', owned: true, rarity: 'rare', type: 'emote' },
              { id: 'col-2', name: 'Locked', owned: false, rarity: 'epic' },
            ],
          });
        }
        if (url.includes('/api/v2/rewards')) {
          return jsonRes({
            data: {
              rewards: [{ id: 'rw-1', name: 'Viewer Badge', rarity: 'epic', reward_type: 'badge' }],
            },
          });
        }
        if (url.includes('/v1/rewards/boxed')) {
          return jsonRes({
            data: {
              rewards: [{ id: 'box-1', name: 'Mystery Sticker', rarity: 'uncommon' }],
            },
          });
        }
        if (url.includes('/api/v2/channels/followed')) {
          return jsonRes([
            { channel_slug: 'xqc', is_live: true, viewer_count: 15000, category: 'Just Chatting' },
          ]);
        }
        if (url.includes('/drops/campaigns')) {
          return jsonRes({
            data: [
              {
                id: 'camp-1',
                name: 'Rust Drops',
                starts_at: '2026-11-01T00:00:00Z',
                ends_at: '2026-12-30T00:00:00Z',
                category: { name: 'Rust', slug: 'rust' },
                rewards: [{ id: 'dr-1', name: 'Garage Door', required_units: 60 }],
              },
            ],
          });
        }
        if (url.includes('/drops/progress')) {
          return jsonRes({
            data: [
              {
                id: 'camp-1',
                progress_units: 60,
                rewards: [{ id: 'dr-1', claimed: true, progress_units: 60 }],
              },
            ],
          });
        }
        return jsonRes({}, 404);
      }) as unknown as typeof fetch;

      const payload = await fetchKickAccountAndInventory({
        fetchImpl: mockFetch,
        sessionToken: '55%7Csync_token',
        currentCycleKey: '2026-11-29',
        nowMs: Date.parse('2026-11-29T16:00:00.000Z'),
      });

      expect(seenAuth.every((a) => a === 'Bearer 55|sync_token')).toBe(true);
      expect(payload.authenticated).toBe(true);
      expect(payload.username).toBe('nanuk007');
      expect(payload.profileProgress).toMatchObject({ level: 32, percentToNextLevel: 25 });
      expect(payload.streakPatch).toMatchObject({
        currentStreakDays: 12,
        freezeCount: 1,
        watchCaseName: 'Sunset Reward Case',
        watchCaseProgressMinutes: 90,
      });
      expect(payload.challenges).toHaveLength(2);
      expect(payload.boxedRewardIds).toEqual(['box-1']);
      expect(payload.inventoryRewards).toHaveLength(4);
      expect(payload.followedChannels[0]).toMatchObject({ slug: 'xqc', isLive: true, isFollowed: true });
      expect(payload.summary.claimableChallengesCount).toBe(1);
    });

    it('claimKickChallengeById, markKickRewardsUnboxed, and claimKickDropReward handle success and 401/403 authBlocked', async () => {
      const calls: Array<{ url: string; method?: string; body?: string }> = [];
      const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        calls.push({ url, method: init?.method, body: typeof init?.body === 'string' ? init.body : undefined });
        if (url.includes('/challenges/auth-fail/claim')) {
          return new Response('{}', { status: 403 });
        }
        if (url.includes('/challenges/daily-1/claim')) {
          return new Response(
            JSON.stringify({
              data: {
                winner: { name: 'Lucky Collectible', rarity: 'legendary', type: 'collectible' },
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }) as unknown as typeof fetch;

      const claimed = await claimKickChallengeById({
        fetchImpl: mockFetch,
        sessionToken: '1%7Ctok',
        challenge: { id: 'daily-1', name: 'Daily Reward', contributesToStreak: true },
        cycleKey: '2026-11-29',
        nowMs: Date.parse('2026-11-29T16:00:00.000Z'),
      });
      expect(claimed.ok).toBe(true);
      expect(claimed.reward).toMatchObject({
        caseType: 'daily',
        itemName: 'Lucky Collectible',
        rarity: 'legendary',
      });

      const blocked = await claimKickChallengeById({
        fetchImpl: mockFetch,
        sessionToken: '1%7Ctok',
        challenge: { id: 'auth-fail', name: 'Daily Reward', contributesToStreak: true },
        cycleKey: '2026-11-29',
      });
      expect(blocked.ok).toBe(false);
      expect(blocked.authBlocked).toBe(true);

      const unboxed = await markKickRewardsUnboxed({
        fetchImpl: mockFetch,
        sessionToken: '1%7Ctok',
        ids: ['b1', 'b2'],
      });
      expect(unboxed.ok).toBe(true);
      expect(calls.find((c) => c.url.includes('/mark-unboxed'))?.body).toBe(
        JSON.stringify({ ids: ['b1', 'b2'] }),
      );

      const dropClaim = await claimKickDropReward({
        fetchImpl: mockFetch,
        sessionToken: '1%7Ctok',
        campaignId: 'camp-1',
        rewardId: 'rew-1',
      });
      expect(dropClaim.ok).toBe(true);
      expect(calls.find((c) => c.url.includes('/drops/claim'))?.body).toBe(
        JSON.stringify({ reward_id: 'rew-1', campaign_id: 'camp-1' }),
      );
    });

    it('isolates subdomain/bad cookie failures, repairs stale httpOnly session_token in partition, and verifies auth via /api/v1/user', async () => {
      const harness = createSessionAndVaultHarness();
      const baseSession = harness.getSession();
      const removedCalls: Array<{ url: string; name: string }> = [];
      const setCalls: Array<{ url: string; name: string; domain?: string; httpOnly?: boolean }> = [];

      const customSession: ResourceFilterSession = {
        ...baseSession,
        cookies: {
          ...baseSession.cookies!,
          remove: async (url, name) => {
            removedCalls.push({ url, name });
          },
          set: async (details) => {
            setCalls.push({
              url: details.url,
              name: details.name,
              domain: details.domain,
              httpOnly: details.httpOnly,
            });
            if (details.name === 'bad_subdomain_cookie') {
              throw new Error('Invalid cookie domain');
            }
            return baseSession.cookies!.set(details);
          },
        },
        fetch: async (url: string) => {
          if (url.includes('/api/v1/user')) {
            return new Response(JSON.stringify({ id: 42, username: 'verified_user' }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          return new Response('{}', { status: 404 });
        },
      };

      const diagnostics: string[] = [];
      const manager = createKickWorkerManager({
        preloadPath: 'kickPreload.cjs',
        initialConfig: createDefaultDesktopConfig(),
        notify: async () => {},
        isAppQuitting: () => false,
        createWindow: harness.createWindow,
        getSession: () => customSession,
        cookieVault: harness.cookieVault,
        logDiagnostic: (line) => diagnostics.push(line),
        retryDelayMs: 0,
      });

      const outcome = await manager.actions.importStructuredKickCookies?.([
        { name: 'bad_subdomain_cookie', value: 'x', domain: '.web.kick.com' },
        { name: 'session_token', value: '999%7Cverified', domain: 'kick.com', httpOnly: true },
        { name: 'cf_clearance', value: 'cf123', domain: '.kick.com', sameSite: 'no_restriction', secure: false },
      ]);

      expect(outcome?.authVerified).toBe(true);
      expect(outcome?.username).toBe('verified_user');
      expect(outcome?.authWarning).toBeUndefined();
      expect(removedCalls).toContainEqual({ url: 'https://kick.com/', name: 'session_token' });
      expect(setCalls.find((c) => c.name === 'session_token')).toMatchObject({
        url: 'https://kick.com/',
        domain: '.kick.com',
        httpOnly: false,
      });
      expect(diagnostics.some((d) => d.includes('cookie-set-failed name=bad_subdomain_cookie'))).toBe(
        true,
      );

      // Even if persist:kick already holds a stale httpOnly=true session_token, restoreSavedCookies repairs it
      harness.storedCookies[0] = {
        name: 'session_token',
        value: '999%7Cverified',
        domain: 'kick.com',
        httpOnly: true,
      };
      harness.setVaultCookies([{ name: 'session_token', value: '999%7Cverified', domain: '.kick.com' }]);
      await manager.actions.restoreSavedCookies?.();
      expect(harness.storedCookies.find((c) => c.name === 'session_token')?.httpOnly).toBe(false);
    });

    it('paginates collectibles + v1/v2 rewards, tries fallback collectibles params, and emits token-free diagnostics', async () => {
      const diagnostics: string[] = [];
      const fetchedUrls: string[] = [];
      const secretToken = '999|SUPER_SECRET_TOKEN_XYZ';

      const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        fetchedUrls.push(url);
        const jsonRes = (body: unknown, status = 200) =>
          new Response(JSON.stringify(body), {
            status,
            headers: { 'content-type': 'application/json' },
          });

        if (url === 'https://kick.com/api/v1/user') {
          return jsonRes({ id: 77, username: 'nanuk007' });
        }
        if (url === 'https://web.kick.com/api/v1/gamification/user/level') {
          return jsonRes({ data: { level: 64, progress_xp: 100, xp_to_next_level: 900 } });
        }
        if (url.startsWith('https://web.kick.com/api/v1/gamification/streak')) {
          return jsonRes({ data: { current_streak: 12, recharge: { balance: 1 } } });
        }
        if (url === 'https://web.kick.com/api/v1/gamification/challenges') {
          return jsonRes({ data: [] });
        }
        if (url === 'https://web.kick.com/api/v1/gamification/collectibles') {
          return jsonRes({ data: [] });
        }
        if (url === 'https://web.kick.com/api/v1/gamification/collectibles?sort=rarity') {
          return jsonRes({
            data: {
              current_page: 1,
              last_page: 2,
              collectibles: [
                {
                  id: 'col-1',
                  name: 'GOLDENK',
                  rarity: 'legendary',
                  type: 'badge',
                  unlocked: true,
                  image_url: 'https://ext.cdn.kick.com/badges/goldenk.png',
                },
              ],
            },
          });
        }
        if (url === 'https://web.kick.com/api/v1/gamification/collectibles?sort=rarity&page=2') {
          return jsonRes({
            data: {
              current_page: 2,
              last_page: 2,
              collectibles: [
                {
                  id: 'col-2',
                  name: 'KICKCROWN',
                  rarity: 'mythic',
                  type: 'badge',
                  unlocked: false,
                  image_url: 'https://ext.cdn.kick.com/badges/crown.png',
                },
              ],
            },
          });
        }
        if (url === 'https://web.kick.com/api/v2/rewards') {
          return jsonRes({ data: [] });
        }
        if (url === 'https://web.kick.com/api/v1/rewards') {
          return jsonRes({
            data: [
              {
                id: 'v1-rw-1',
                name: 'Legacy Emote',
                rarity: 'rare',
                reward_type: 'emote',
                claimed_at: '2026-10-15T10:00:00Z',
              },
            ],
          });
        }
        if (url === 'https://web.kick.com/api/v1/rewards/boxed') {
          return jsonRes({ data: [] });
        }
        if (url.includes('drops/campaigns') || url.includes('drops/progress') || url.includes('followed')) {
          return jsonRes({ data: [] });
        }
        return jsonRes({}, 404);
      }) as unknown as typeof fetch;

      const payload = await fetchKickAccountAndInventory({
        fetchImpl: mockFetch,
        sessionToken: encodeURIComponent(secretToken),
        currentCycleKey: '2026-11-29',
        existingDropsCampaigns: [],
        logDiagnostic: (line) => diagnostics.push(line),
      });

      expect(payload.authenticated).toBe(true);
      expect(payload.summary.collectiblesTotalCount).toBe(2);
      expect(payload.summary.collectiblesOwnedCount).toBe(1);
      expect(payload.summary.rewardsInventoryCount).toBe(1);
      expect(payload.collectiblesCatalog?.map((c) => c.id)).toEqual(['col-1', 'col-2']);
      expect(payload.inventoryRewards.some((r) => r.id === 'kick-reward:v1-rw-1')).toBe(true);
      expect(fetchedUrls).toContain('https://web.kick.com/api/v1/rewards');
      expect(fetchedUrls).toContain(
        'https://web.kick.com/api/v1/gamification/collectibles?sort=rarity&page=2',
      );
      expect(diagnostics.length).toBeGreaterThan(0);
      expect(diagnostics.join('\n')).not.toContain('SUPER_SECRET_TOKEN_XYZ');
      expect(diagnostics.join('\n')).not.toContain('999|');
    });

    it('cross-enriches unnamed Kick collectibles { card_url, id, owned, rarity, type } with rewardsV2 display_label without duplicating backlog records', async () => {
      const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        const jsonRes = (body: unknown, status = 200) =>
          new Response(JSON.stringify(body), {
            status,
            headers: { 'content-type': 'application/json' },
          });

        if (url === 'https://kick.com/api/v1/user') return jsonRes({ id: 77, username: 'nanuk007' });
        if (url.includes('user/level')) return jsonRes({ data: { level: 64, progress_xp: 100, xp_to_next_level: 900 } });
        if (url.includes('/streak')) return jsonRes({ data: { current_streak: 12 } });
        if (url.includes('/challenges')) return jsonRes({ data: [] });
        if (url === 'https://web.kick.com/api/v1/gamification/collectibles') {
          return jsonRes({
            data: [
              {
                id: 'col-uuid-1',
                owned: true,
                rarity: 'legendary',
                type: 'badge',
                card_url: 'https://ext.cdn.kick.com/cards/c1f2.png',
              },
              {
                id: 'col-uuid-2',
                owned: true,
                rarity: 'rare',
                type: 'emote',
                card_url: 'https://ext.cdn.kick.com/cards/old_owned.png',
              },
              {
                id: 'col-uuid-3',
                owned: false,
                rarity: 'mythic',
                type: 'badge',
                card_url: 'https://ext.cdn.kick.com/cards/9f8e7d6c5b4a32109876.png',
              },
            ],
          });
        }
        if (url === 'https://web.kick.com/api/v2/rewards') {
          return jsonRes({
            data: {
              rewards: [
                {
                  id: 'rw-1',
                  reward_id: 'col-uuid-1',
                  display_label: 'GOLDENK',
                  rarity: 'legendary',
                  source: 'daily',
                  source_label: 'Daily Reward',
                  thumbnail_url: 'https://ext.cdn.kick.com/thumbs/goldenk.png',
                  type: 'badge',
                },
              ],
            },
          });
        }
        if (url.includes('/v1/rewards') || url.includes('followed') || url.includes('drops')) {
          return jsonRes({ data: [] });
        }
        return jsonRes({}, 404);
      }) as unknown as typeof fetch;

      const payload = await fetchKickAccountAndInventory({
        fetchImpl: mockFetch,
        sessionToken: '999%7Ctest-token',
        currentCycleKey: '2026-11-29',
        existingDropsCampaigns: [],
      });

      expect(payload.summary.collectiblesTotalCount).toBe(3);
      expect(payload.summary.collectiblesOwnedCount).toBe(2);
      expect(payload.summary.rewardsInventoryCount).toBe(1);
      expect(payload.collectiblesCatalog?.find((c) => c.id === 'col-uuid-1')?.name).toBe('GOLDENK');
      expect(payload.collectiblesCatalog?.find((c) => c.id === 'col-uuid-3')?.name).toBe('Mythic Badge #uid3');
      // col-uuid-1 appears once via rw-1 (no duplicate kick-collectible:col-uuid-1), while col-uuid-2 is backlogged via collectible record
      expect(payload.inventoryRewards.filter((r) => r.collectibleId === 'col-uuid-1')).toHaveLength(1);
      expect(payload.inventoryRewards.some((r) => r.collectibleId === 'col-uuid-2')).toBe(true);
    });

    it('fetchChannelLiveMap and fetchLiveChannelsForDrops scan active and soon-upcoming drop categories & eligible channels', async () => {
      const nowMs = Date.parse('2026-11-29T15:00:00.000Z');
      const requestedUrls: string[] = [];
      const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        requestedUrls.push(url);
        if (url.includes('/api/v2/channels/esl_cs2')) {
          return new Response(
            JSON.stringify({
              slug: 'esl_cs2',
              user: { username: 'ESL_CS2' },
              livestream: {
                id: 901,
                is_live: true,
                session_title: 'Major Finals Drops',
                viewer_count: 15000,
                categories: [{ name: 'Counter-Strike 2', slug: 'counter-strike-2' }],
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (url.includes('subcategory=valorant')) {
          return new Response(
            JSON.stringify({
              data: [
                {
                  slug: 'valostreamer',
                  is_live: true,
                  session_title: 'Ranked Drops',
                  viewer_count: 1200,
                  channel: { slug: 'valostreamer', user: { username: 'ValoStreamer' } },
                  categories: [{ name: 'Valorant', slug: 'valorant' }],
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }) as unknown as typeof fetch;

      const state = createDefaultAppState();
      state.keeperConfig.autoDropsEnabled = true;

      const campaigns = [
        {
          id: 'c-active',
          name: 'CS2 Active',
          organizationName: 'ESL',
          categoryName: 'Counter-Strike 2',
          categorySlug: 'counter-strike-2',
          eligibleChannelSlugs: ['esl_cs2'],
          startsAt: '2026-11-29T12:00:00.000Z',
          endsAt: '2026-11-29T20:00:00.000Z',
          status: 'active' as const,
          progressMinutes: 0,
          maxRequiredMinutes: 60,
          remainingMinutes: 60,
          allClaimed: false,
          hasReadyReward: false,
          rewards: [],
          updatedAt: new Date(nowMs).toISOString(),
        },
        {
          id: 'c-soon',
          name: 'Valo Upcoming',
          organizationName: 'Riot',
          categoryName: 'Valorant',
          categorySlug: 'valorant',
          eligibleChannelSlugs: [],
          startsAt: '2026-11-29T15:30:00.000Z',
          endsAt: '2026-11-29T19:30:00.000Z',
          status: 'upcoming' as const,
          progressMinutes: 0,
          maxRequiredMinutes: 60,
          remainingMinutes: 60,
          allClaimed: false,
          hasReadyReward: false,
          rewards: [],
          updatedAt: new Date(nowMs).toISOString(),
        },
      ];

      const liveFromState = await fetchChannelLiveMap(state, {}, mockFetch, nowMs, campaigns);
      expect(liveFromState.esl_cs2?.isLive).toBe(true);
      expect(liveFromState.valostreamer?.isLive).toBe(true);
      expect(requestedUrls.some((u) => u.includes('subcategory=valorant'))).toBe(true);

      const liveFromDrops = await fetchLiveChannelsForDrops(campaigns, {}, mockFetch, nowMs);
      expect(liveFromDrops.esl_cs2?.isLive).toBe(true);
      expect(liveFromDrops.valostreamer?.isLive).toBe(true);
    });
  });
});
