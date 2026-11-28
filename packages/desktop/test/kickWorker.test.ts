import { describe, expect, it, vi } from 'vitest';
import { createDefaultAppState, type AppState } from '@kick-tracker/core';
import { createDefaultDesktopConfig, type DesktopConfig } from '../src/shared/desktopConfig.js';
import { WORKER_IPC_CHANNELS } from '../src/shared/workerIpc.js';
import { shouldBlockWorkerRequest } from '../src/main/resourceFilter.js';
import {
  buildKickWorkerWindowOptions,
  createKickWorkerManager,
  enforceWorkerAudioAndFilterState,
  isAllowedKickNavigationUrl,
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

describe('isAllowedKickNavigationUrl', () => {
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

    expect(buildTrayTooltip(state)).toBe('Kick Tracker • Lvl 63 (75%) • Watching #1 xqc');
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
    expect(buildTrayTooltip(stoppedState)).toBe('Kick Tracker • Lvl 63 (75%) • Stopped');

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
    expect(buildTrayTooltip(authBlockedState)).toBe('Kick Tracker • Auth Needed');
  });
});

describe('createKickWorkerManager', () => {
  function createFakeWindowHarness() {
    const createdWindows: Array<{
      win: WorkerManagedWindow;
      loadedUrls: string[];
      muteCalls: boolean[];
      showCount: number;
      hideCount: number;
      destroyCount: number;
      setUrl: (url: string) => void;
    }> = [];

    const createWindow = () => {
      let currentLoadedUrl = 'about:blank';
      let destroyed = false;
      const loadedUrls: string[] = [];
      const muteCalls: boolean[] = [];

      const entry = {
        loadedUrls,
        muteCalls,
        showCount: 0,
        hideCount: 0,
        destroyCount: 0,
        setUrl(url: string) {
          currentLoadedUrl = url;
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
        },
        loadURL: async (url: string) => {
          currentLoadedUrl = url;
          loadedUrls.push(url);
        },
        on: () => win,
        webContents: {
          id: createdWindows.length + 10,
          isDestroyed: () => destroyed,
          getURL: () => currentLoadedUrl,
          getOSProcessId: () => 1234,
          reload: () => {},
          setAudioMuted: (muted: boolean) => {
            muteCalls.push(muted);
          },
          send: () => {},
          setFrameRate: () => {},
          setWindowOpenHandler: () => {},
          on: () => win.webContents,
        },
      };

      entry.win = win;
      createdWindows.push(entry);
      return win;
    };

    const fakeSession: ResourceFilterSession = {
      webRequest: {
        onBeforeRequest: () => {},
      },
    };

    return { createdWindows, createWindow, getSession: () => fakeSession };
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
});
