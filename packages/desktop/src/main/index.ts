import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Notification,
  powerMonitor,
  protocol,
  safeStorage,
  shell,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
} from 'electron';
import {
  exportChannelsToCsv,
  exportRewardsToCsv,
  exportStateToJson,
  findLiveEligibleChannelsForDrop,
  isDropCampaignCategoryExcluded,
  refreshDropCampaignStatuses,
  type CollectibleCatalogItem,
} from '@kick-tracker/core';
import {
  IPC_CHANNELS,
  isTwitchRendererAction,
  type DesktopActionResult,
  type DesktopDialogResult,
  type DesktopImportDialogResult,
  type DesktopRendererAction,
  type DesktopStateSnapshot,
  type DesktopUpdateCheckResult,
} from '../shared/ipc.js';
import {
  TWITCH_WORKER_IPC_CHANNELS,
  WORKER_IPC_CHANNELS,
  type TwitchDropClaimedPayload,
  type TwitchGqlTapPayload,
  type TwitchHeartbeatPayload,
  type TwitchPointsClaimedPayload,
  type WorkerApiTapPayload,
  type WorkerDomProfilePayload,
  type WorkerDomRewardsPayload,
} from '../shared/workerIpc.js';
import {
  checkForAppUpdate,
  downloadInstallerToTemp,
  GITHUB_RELEASES_URL,
} from './appUpdater.js';
import { createBadgeRadarScanner, type BadgeRadarScanner } from './badgeRadarScanner.js';
import { createBrowserAuthBridge } from './browserAuthBridge.js';
import { detectDefaultBrowser, type DefaultBrowserInfo } from './defaultBrowser.js';
import {
  createCollectiblesCache,
  getMimeTypeForFilename,
  KICK_ASSET_PROTOCOL,
} from './collectiblesCache.js';
import {
  createDesktopKeeperEngine,
  type DesktopAutoClaimResult,
  type DesktopPlaybackHeartbeat,
} from './desktopKeeper.js';
import { createCookieVault } from './cookieVault.js';
import { createFileStore } from './fileStore.js';
import { evaluateSystemIdleAutoStart } from './idleAutoStart.js';
import { createKickWorkerManager } from './kickWorker.js';
import { createDesktopNotifier } from './notifier.js';
import { createTrayController } from './tray.js';
import {
  createTwitchKeeper,
  createTwitchPreservingStore,
  type TwitchKeeper,
} from './twitchKeeper.js';
import { createTwitchWorkerManager } from './twitchWorker.js';

const POLL_INTERVAL_MS = 60_000;
const TWITCH_POLL_INTERVAL_MS = 60_000;
const WATCHDOG_INTERVAL_MS = 60_000;
const DROPS_SCAN_INTERVAL_MS = 5 * 60_000;
const BADGE_SCAN_INTERVAL_MS = 2 * 60 * 60_000;

app.setName('KickTracker');
app.commandLine.appendSwitch('disable-quic');
app.commandLine.appendSwitch('disable-blink-features', 'AutomationControlled');
if (process.platform === 'win32') {
  app.setAppUserModelId('com.kicktracker.desktop');
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: KICK_ASSET_PROTOCOL,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
    },
  },
]);

function resolveAppIconPath(): string {
  const candidates = [
    path.resolve(__dirname, '../../resources/icon.png'),
    path.join(process.resourcesPath ?? '', 'icon.png'),
    path.join(process.resourcesPath ?? '', 'resources', 'icon.png'),
  ];
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) {
      return candidate;
    }
  }
  return resolveTrayIconPath();
}

function resolveTrayIconPath(): string {
  const candidates = [
    path.resolve(__dirname, '../../resources/tray-icon.png'),
    path.join(process.resourcesPath ?? '', 'tray-icon.png'),
    path.join(process.resourcesPath ?? '', 'resources', 'tray-icon.png'),
  ];
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) {
      return candidate;
    }
  }
  return candidates[0];
}

function resolveExtensionDistPath(): string {
  const candidates = [
    path.join(process.resourcesPath ?? '', 'extension'),
    path.resolve(__dirname, '../../../extension/dist'),
  ];
  for (const candidate of candidates) {
    if (candidate && existsSync(path.join(candidate, 'manifest.json'))) {
      return candidate;
    }
  }
  return candidates.find((c) => c && existsSync(c)) ?? candidates[0];
}

function formatDateStamp(): string {
  return new Date().toISOString().slice(0, 10);
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  let isQuitting = false;
  let dashboardWindow: BrowserWindow | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let watchdogTimer: ReturnType<typeof setInterval> | null = null;
  let dropsTimer: ReturnType<typeof setInterval> | null = null;
  let twitchPollTimer: ReturnType<typeof setInterval> | null = null;
  let idleAutoStartTimer: ReturnType<typeof setInterval> | null = null;

  app.on('window-all-closed', () => {
    // Keep background Kick worker and tray alive until user chooses Quit from the tray.
    if (isQuitting) {
      app.quit();
    }
  });

  void app.whenReady().then(async () => {
    const dataDir = app.getPath('userData');
    const workerLogPath = path.join(dataDir, 'worker-net.log');
    // Keep worker-net.log bounded: above 512 KB, keep only the last ~64 KB.
    const WORKER_LOG_MAX_BYTES = 512 * 1024;
    const WORKER_LOG_KEEP_BYTES = 64 * 1024;
    const workerLogReady = (async () => {
      try {
        const { size } = await fs.stat(workerLogPath);
        if (size <= WORKER_LOG_MAX_BYTES) return;
        const handle = await fs.open(workerLogPath, 'r');
        let tail: string;
        try {
          const buf = Buffer.alloc(WORKER_LOG_KEEP_BYTES);
          const { bytesRead } = await handle.read(buf, 0, WORKER_LOG_KEEP_BYTES, size - WORKER_LOG_KEEP_BYTES);
          tail = buf.subarray(0, bytesRead).toString('utf8');
        } finally {
          await handle.close();
        }
        const firstNewline = tail.indexOf('\n');
        if (firstNewline >= 0) tail = tail.slice(firstNewline + 1);
        await fs.writeFile(workerLogPath, tail, 'utf8');
      } catch {
        // Missing or unreadable log: nothing to trim.
      }
    })();
    const appendWorkerLog = (line: string): void => {
      const entry = `[${new Date().toISOString()}] ${line}\n`;
      void workerLogReady
        .then(() => fs.appendFile(workerLogPath, entry, 'utf8'))
        .catch(() => {});
    };
    app.on('child-process-gone', (_e, details) => {
      appendWorkerLog(
        `child-process-gone: type=${details.type} reason=${details.reason} exitCode=${details.exitCode}`,
      );
    });
    const store = createFileStore(dataDir);
    const cookieVault = createCookieVault(dataDir, safeStorage);
    const collectiblesCache = createCollectiblesCache(dataDir);
    const initialConfig = await store.loadDesktopConfig();

    protocol.handle(KICK_ASSET_PROTOCOL, async (request) => {
      try {
        const reqUrl = new URL(request.url);
        if (reqUrl.hostname !== 'collectibles') {
          return new Response('Not found', { status: 404 });
        }
        const filename = reqUrl.pathname.replace(/^\/+/, '');
        const resolved = collectiblesCache.resolveAssetFilePath(filename);
        if (!resolved) {
          return new Response('Not found', { status: 404 });
        }
        const fileData = await fs.readFile(resolved);
        return new Response(fileData, {
          status: 200,
          headers: {
            'Content-Type': getMimeTypeForFilename(filename),
            'Cache-Control': 'public, max-age=31536000, immutable',
          },
        });
      } catch {
        return new Response('Not found', { status: 404 });
      }
    });

    const notifier = createDesktopNotifier(dataDir, (title, body) => {
      if (Notification.isSupported()) {
        new Notification({ title, body }).show();
      }
    });

    const kickPreloadPath = path.resolve(__dirname, '../preload/kickPreload.cjs');
    const dashboardPreloadPath = path.resolve(__dirname, '../preload/dashboardPreload.cjs');
    const twitchPreloadPath = path.resolve(__dirname, '../preload/twitchPreload.cjs');
    const rendererHtmlPath = path.resolve(__dirname, '../renderer/index.html');
    const trayIconPath = resolveTrayIconPath();
    const appIconPath = resolveAppIconPath();

    let engineRef: ReturnType<typeof createDesktopKeeperEngine> | null = null;
    let trayRef: ReturnType<typeof createTrayController> | null = null;
    let openDashboardRef: (() => void) | null = null;
    let runPollTickRef: (() => Promise<void>) | null = null;
    let runAccountSyncTickRef: (() => Promise<void>) | null = null;
    let twitchKeeperRef: TwitchKeeper | null = null;
    let badgeRadarRef: BadgeRadarScanner | null = null;
    let lastEngineSnapshot: DesktopStateSnapshot | null = null;
    let lastKnownHasSessionCookie = false;
    let autoSyncFromLoginInFlight = false;

    // Snapshot fan-out is coalesced: bursts of engine updates within one window
    // (poll tick + watchdog + cookie events) collapse into a single tray refresh
    // and a single IPC push. While the dashboard is hidden/minimized we hold the
    // latest snapshot and deliver it the moment the window becomes visible, so a
    // backgrounded renderer never re-renders for frames nobody can see.
    const SNAPSHOT_COALESCE_MS = 60;
    let pendingSnapshot: DesktopStateSnapshot | null = null;
    let pendingDashboardSnapshot: DesktopStateSnapshot | null = null;
    let snapshotFlushTimer: ReturnType<typeof setTimeout> | null = null;

    const isDashboardVisible = (): boolean =>
      dashboardWindow !== null &&
      !dashboardWindow.isDestroyed() &&
      dashboardWindow.isVisible() &&
      !dashboardWindow.isMinimized();

    const flushDashboardSnapshot = (): void => {
      if (!pendingDashboardSnapshot || !isDashboardVisible() || !dashboardWindow) return;
      const snap = pendingDashboardSnapshot;
      pendingDashboardSnapshot = null;
      dashboardWindow.webContents.send(IPC_CHANNELS.SNAPSHOT_UPDATED, snap);
    };

    const attachAllStatus = (snapshot: DesktopStateSnapshot): DesktopStateSnapshot => {
      const withTwitch = twitchKeeperRef ? twitchKeeperRef.attachStatus(snapshot) : snapshot;
      if (!badgeRadarRef) return withTwitch;
      return {
        ...withTwitch,
        status: {
          ...withTwitch.status,
          badgeRadar: badgeRadarRef.getStatus(),
        },
      };
    };

    const flushSnapshot = (): void => {
      snapshotFlushTimer = null;
      const pending = pendingSnapshot;
      pendingSnapshot = null;
      if (!pending) return;
      // Attach the freshest Twitch + Badge Radar status/state at send time.
      const snap = attachAllStatus(pending);
      trayRef?.update(snap);
      if (dashboardWindow && !dashboardWindow.isDestroyed()) {
        pendingDashboardSnapshot = snap;
        flushDashboardSnapshot();
      }
    };

    const publishSnapshot = (snapshot: DesktopStateSnapshot): void => {
      lastEngineSnapshot = snapshot;
      pendingSnapshot = snapshot;
      if (snapshotFlushTimer === null) {
        snapshotFlushTimer = setTimeout(flushSnapshot, SNAPSHOT_COALESCE_MS);
      }
    };

    // Twitch-only changes re-publish the last engine snapshot with fresh Twitch data.
    const publishTwitchChange = (): void => {
      if (lastEngineSnapshot) publishSnapshot(lastEngineSnapshot);
    };

    const kickWorker = createKickWorkerManager({
      preloadPath: kickPreloadPath,
      initialConfig,
      cookieVault,
      logDiagnostic: appendWorkerLog,
      onCookiesChanged: (summary) => {
        if (!engineRef) return;
        const wasInAppLogin = engineRef.getRuntimeStatus().inAppLoginPending;
        const newlySignedIn =
          summary.hasSavedSessionCookie && (!lastKnownHasSessionCookie || wasInAppLogin);
        lastKnownHasSessionCookie = summary.hasSavedSessionCookie;

        void engineRef
          .updateSavedCookieSummary(summary)
          .then(async (snap) => {
            publishSnapshot(snap);
            if (newlySignedIn && !autoSyncFromLoginInFlight) {
              autoSyncFromLoginInFlight = true;
              try {
                openDashboardRef?.();
                await (runAccountSyncTickRef?.() ?? runDropsScanTick());
                if (snap.appState.keeperConfig.enabled) {
                  await runPollTickRef?.();
                }
              } finally {
                autoSyncFromLoginInFlight = false;
              }
            }
          })
          .catch(() => {});
      },
      notify: async (key, title, message) => {
        await notifier.notifyOnce(key, title, message);
      },
      onUserClosedPreview: () => {
        if (!engineRef) return;
        void engineRef
          .setKickWindowVisible(false)
          .then((snap) => publishSnapshot(snap))
          .catch(() => {});
      },
      isAppQuitting: () => isQuitting,
    });

    const twitchWorker = createTwitchWorkerManager({
      preloadPath: twitchPreloadPath,
      initialConfig,
      logDiagnostic: appendWorkerLog,
      isAppQuitting: () => isQuitting,
      onLoginDetected: () => {
        openDashboardRef?.();
        void twitchKeeperRef?.handleLoginDetected().catch(() => {});
      },
      onAuthCookieChanged: (hasAuthCookie) => {
        twitchKeeperRef?.handleAuthCookieChanged(hasAuthCookie);
      },
      onUserClosedWindow: () => {
        twitchKeeperRef?.handleWindowClosedByUser();
      },
      onLoginWindowClosed: publishTwitchChange,
    });

    const twitchKeeper = createTwitchKeeper({
      store,
      worker: twitchWorker,
      onChange: publishTwitchChange,
      notify: async (key, title, message) => {
        await notifier.notifyOnce(key, title, message);
      },
      logDiagnostic: appendWorkerLog,
    });
    twitchKeeperRef = twitchKeeper;

    // The Kick engine writes AppState it loaded earlier; never let that clobber
    // the Twitch block, except for deliberate state imports.
    const engineStore = createTwitchPreservingStore(store);

    let defaultBrowserInfo: DefaultBrowserInfo | undefined;
    const browserAuthBridge = createBrowserAuthBridge({
      openExternalUrl: (targetUrl) => shell.openExternal(targetUrl),
      // Edge ships with every Windows 10/11 install and registers this protocol,
      // so it is a reliable fallback when the default browser can't run the extension.
      openInEdge: (targetUrl) => shell.openExternal(`microsoft-edge:${targetUrl}`),
      getBrowserInfo: () => defaultBrowserInfo,
      onCookiesReceived: async (cookies) => {
        if (!engineRef) {
          return { ok: false, error: 'Engine not initialized yet.' };
        }
        const res = await engineRef.handleBrowserAuthCookies(cookies);
        publishSnapshot(res.snapshot);
        openDashboardRef?.();
        if (res.ok) {
          const syncThenDrops = async (): Promise<void> => {
            await (runAccountSyncTickRef?.() ?? runDropsScanTick());
            if (res.snapshot.appState.keeperConfig.enabled) {
              await runPollTickRef?.();
            }
          };
          void syncThenDrops().catch(() => {});
        }
        return res.ok
          ? { ok: true, ...(res.username ? { username: res.username } : {}) }
          : { ok: false, error: res.error };
      },
      onStatusChanged: (status) => {
        if (!engineRef) return;
        void engineRef
          .updateBrowserAuthStatus(status)
          .then((snap) => publishSnapshot(snap))
          .catch(() => {});
      },
    });

    const engine = createDesktopKeeperEngine({
      store: engineStore,
      actions: {
        ...kickWorker.actions,
        startBrowserLogin: (opts) => browserAuthBridge.startLoginFlow(opts),
        copySignInHelp: async (what) => {
          if (what === 'extension_folder') {
            const extPath = resolveExtensionDistPath();
            if (!existsSync(extPath)) {
              return { ok: false, error: `Extension folder not found at ${extPath}.` };
            }
            clipboard.writeText(extPath);
            return { ok: true, copied: extPath };
          }
          // Browsers that can't run the extension (Firefox) are set up in Edge instead.
          const url =
            defaultBrowserInfo?.supportsExtension === false
              ? 'edge://extensions'
              : (defaultBrowserInfo?.extensionsUrl ?? 'chrome://extensions');
          clipboard.writeText(url);
          return { ok: true, copied: url };
        },
        cancelBrowserLogin: () => browserAuthBridge.cancelLoginFlow(),
        openExtensionFolder: async () => {
          const extPath = resolveExtensionDistPath();
          if (!existsSync(extPath)) {
            return { ok: false, error: `Extension folder not found at ${extPath}.` };
          }
          const openErr = await shell.openPath(extPath);
          return openErr ? { ok: false, error: openErr } : { ok: true };
        },
        loadCollectiblesCache: () => collectiblesCache.loadCachedMap(),
        syncCollectiblesCache: async (catalog: readonly CollectibleCatalogItem[]) => {
          const res = await collectiblesCache.syncCatalogImages(
            catalog,
            kickWorker.getSessionFetch() ?? globalThis.fetch,
          );
          return {
            cachedMap: res.cachedMap,
            totalWithImages: res.totalWithImages,
            cachedCount: res.cachedCount,
          };
        },
      },
      notifier,
    });
    engineRef = engine;

    // Detect the default browser once at startup so sign-in UI can name it
    // ("Sign in with Google Chrome") and show the right extensions page.
    void detectDefaultBrowser()
      .then(async (info) => {
        defaultBrowserInfo = info;
        const current = engine.getRuntimeStatus().browserAuth;
        publishSnapshot(await engine.updateBrowserAuthStatus({ ...current, browser: info }));
      })
      .catch(() => {});

    const openOrFocusDashboard = (): void => {
      if (dashboardWindow && !dashboardWindow.isDestroyed()) {
        if (dashboardWindow.isMinimized()) {
          dashboardWindow.restore();
        }
        dashboardWindow.show();
        dashboardWindow.focus();
        flushDashboardSnapshot();
        return;
      }

      const win = new BrowserWindow({
        width: 1180,
        height: 780,
        minWidth: 900,
        minHeight: 620,
        title: 'Kick Tracker',
        backgroundColor: '#0B0E0F',
        icon: appIconPath,
        autoHideMenuBar: true,
        // Paint off-screen first, then reveal once React's first frame is ready:
        // avoids the blank flash and layout jump on open.
        show: false,
        webPreferences: {
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          preload: dashboardPreloadPath,
          // Startup: reuse V8's compiled-code cache for the renderer bundle on every
          // launch (not only after it gets "hot"), and skip loading spell-check
          // dictionaries the dashboard never uses.
          v8CacheOptions: 'bypassHeatCheck',
          spellcheck: false,
        },
      });
      dashboardWindow = win;

      win.webContents.setWindowOpenHandler((details) => {
        if (/^https?:\/\//i.test(details.url)) {
          void shell.openExternal(details.url);
        }
        return { action: 'deny' };
      });
      win.webContents.on('will-navigate', (event, targetUrl) => {
        if (!targetUrl.startsWith('file://')) {
          event.preventDefault();
          if (/^https?:\/\//i.test(targetUrl)) {
            void shell.openExternal(targetUrl);
          }
        }
      });

      let revealed = false;
      const reveal = (): void => {
        if (revealed || win.isDestroyed()) return;
        revealed = true;
        win.show();
        win.focus();
      };
      win.once('ready-to-show', reveal);
      // Safety net: never leave the window invisible if ready-to-show is delayed.
      setTimeout(reveal, 2_500);

      // Deliver any snapshot held back while the window was hidden/minimized.
      win.on('show', flushDashboardSnapshot);
      win.on('restore', flushDashboardSnapshot);

      win.on('closed', () => {
        if (dashboardWindow === win) {
          dashboardWindow = null;
          pendingDashboardSnapshot = null;
        }
      });

      void win.loadFile(rendererHtmlPath);
    };
    openDashboardRef = openOrFocusDashboard;

    /** Run a state import so it may replace the Twitch block, then reload the keeper. */
    const importStateWithTwitch = async (
      action: Extract<DesktopRendererAction, { type: 'IMPORT_STATE' }>,
    ): Promise<Awaited<ReturnType<typeof engine.dispatchAction>>> => {
      const res = await engineStore.withTwitchWrites(() => engine.dispatchAction(action));
      if (res.ok) {
        await twitchKeeper.reloadFromStore();
      }
      return res;
    };

    const badgeRadarScanner = createBadgeRadarScanner(dataDir, {
      onChange: publishTwitchChange,
    });
    badgeRadarRef = badgeRadarScanner;
    await badgeRadarScanner.load();

    const dispatchAndPublish = async (
      action: DesktopRendererAction,
    ): Promise<DesktopActionResult> => {
      if (action.type === 'SCAN_BADGE_RADAR') {
        const engineSnapshot = await engine.getSnapshot();
        await badgeRadarScanner.scanNow(engineSnapshot.desktopConfig);
        const full = attachAllStatus(engineSnapshot);
        publishSnapshot(engineSnapshot);
        return { ok: true, snapshot: full };
      }

      if (isTwitchRendererAction(action)) {
        const twitchResult = await twitchKeeper.handleAction(action);
        const engineSnapshot = await engine.getSnapshot();
        publishSnapshot(engineSnapshot);
        const snapshot = attachAllStatus(engineSnapshot);
        return twitchResult.ok
          ? { ok: true, snapshot }
          : { ok: false, error: twitchResult.error ?? 'Twitch action failed' };
      }

      const result =
        action.type === 'IMPORT_STATE'
          ? await importStateWithTwitch(action)
          : await engine.dispatchAction(action);
      if (action.type === 'UPDATE_DESKTOP_CONFIG') {
        await kickWorker.syncDesktopConfig(result.snapshot.desktopConfig);
        await twitchWorker.syncDesktopConfig(result.snapshot.desktopConfig);
      } else if (action.type === 'SET_PREVIEW_UNMUTED') {
        kickWorker.syncPreviewUnmuted(result.snapshot.status.isPreviewUnmuted);
      } else if (action.type === 'CLEAR_KICK_SESSION') {
        lastKnownHasSessionCookie = false;
      } else if (action.type === 'KEEPER_START' && result.ok) {
        void runPollTick().catch(() => {});
      } else if (action.type === 'SCAN_DROPS_NOW' && result.ok && result.snapshot.appState.keeperConfig.enabled) {
        void runPollTick().catch(() => {});
      } else if (
        action.type === 'IMPORT_KICK_COOKIE' &&
        result.ok
      ) {
        void runAccountSyncTick()
          .then(() => (result.snapshot.appState.keeperConfig.enabled ? runPollTick() : undefined))
          .catch(() => {});
      } else if (action.type === 'SYNC_ACCOUNT_NOW' && result.ok) {
        void syncCollectiblesCacheInBackground(result.snapshot.appState.collectiblesCatalog);
      } else if (action.type === 'CLAIM_READY_NOW' && result.ok) {
        const t = setTimeout(() => {
          void runAccountSyncTick().catch(() => {});
        }, 1_500);
        t.unref?.();
      } else if (
        action.type === 'KEEPER_UPDATE_CONFIG' &&
        result.ok &&
        (action.patch.autoClaimEnabled === true ||
          action.patch.autoClaimDropsEnabled === true ||
          action.patch.autoClaimCutoffHourLocal !== undefined)
      ) {
        void runAccountSyncTick().catch(() => {});
        if (result.snapshot.appState.keeperConfig.enabled) {
          void runPollTick().catch(() => {});
        }
      } else if (
        action.type === 'KEEPER_UPDATE_CONFIG' &&
        result.ok &&
        result.snapshot.appState.keeperConfig.enabled &&
        (action.patch.fallbackMode !== undefined ||
          action.patch.fallbackCategory !== undefined ||
          action.patch.prefer247InCategory !== undefined ||
          action.patch.categoryMatchKeywords !== undefined ||
          action.patch.autoDropsEnabled !== undefined ||
          action.patch.dropsPinnedCampaignId !== undefined ||
          action.patch.dropsExcludedCampaignIds !== undefined ||
          action.patch.dropsPriorityCampaignIds !== undefined ||
          action.patch.dropsExcludedCategories !== undefined)
      ) {
        void runPollTick().catch(() => {});
      }
      publishSnapshot(result.snapshot);
      return result.ok
        ? { ok: true, snapshot: twitchKeeper.attachStatus(result.snapshot) }
        : { ok: false, error: result.error ?? 'Action failed' };
    };

    const tray = createTrayController({
      iconPath: trayIconPath,
      onOpenDashboard: openOrFocusDashboard,
      onDispatchAction: dispatchAndPublish,
      onQuit: () => {
        isQuitting = true;
        app.quit();
      },
    });
    trayRef = tray;

    const maybeSwitchForNewDrop = (snapshot: DesktopStateSnapshot): void => {
      if (
        !snapshot.appState.keeperConfig.enabled ||
        !snapshot.appState.keeperConfig.autoDropsEnabled ||
        snapshot.appState.keeperRuntime.playbackState === 'auth_blocked'
      ) {
        return;
      }
      const activeId = snapshot.status.activeDropCampaignId;
      const activeCamp = activeId
        ? snapshot.status.dropsCampaigns.find((c) => c.id === activeId && c.status === 'active' && c.remainingMinutes > 0)
        : undefined;
      if (!activeCamp) return;
      const currentSlug = snapshot.appState.keeperRuntime.activeChannelSlug?.trim().toLowerCase() ?? null;
      const eligibleNow = findLiveEligibleChannelsForDrop(
        activeCamp,
        snapshot.status.liveChannels,
        snapshot.appState.keeperConfig,
      );
      if (!currentSlug || !eligibleNow.some((ch) => ch.slug === currentSlug)) {
        void runPollTick().catch(() => {});
      }
    };

    const runDropsScanTick = async (): Promise<void> => {
      if (!kickWorker.actions.fetchDropsCampaigns) return;
      const campaigns = await kickWorker.actions.fetchDropsCampaigns();
      const snapshot = await engine.updateDropsCampaigns(campaigns);
      publishSnapshot(snapshot);
      maybeSwitchForNewDrop(snapshot);
    };

    let collectiblesCacheSyncInFlight = false;
    const syncCollectiblesCacheInBackground = async (
      catalog: readonly CollectibleCatalogItem[] | undefined,
    ): Promise<void> => {
      if (collectiblesCacheSyncInFlight || !catalog || catalog.length === 0) return;
      collectiblesCacheSyncInFlight = true;
      try {
        const res = await collectiblesCache.syncCatalogImages(
          catalog,
          kickWorker.getSessionFetch() ?? globalThis.fetch,
        );
        const snap = await engine.updateCollectiblesCacheResult({
          cachedMap: res.cachedMap,
          totalWithImages: res.totalWithImages,
          cachedCount: res.cachedCount,
        });
        publishSnapshot(snap);
      } catch {
        // Non-fatal background image cache error
      } finally {
        collectiblesCacheSyncInFlight = false;
      }
    };

    const runAccountSyncTick = async (options?: { skipAutoPoll?: boolean }): Promise<void> => {
      if (kickWorker.actions.syncAccountAndInventory) {
        const snapshot = await engine.syncAccountAndInventory();
        publishSnapshot(snapshot);
        void syncCollectiblesCacheInBackground(snapshot.appState.collectiblesCatalog);
        if (!options?.skipAutoPoll) {
          maybeSwitchForNewDrop(snapshot);
        }
        if (snapshot.status.accountSync?.authenticated) {
          return;
        }
      }
      await runDropsScanTick();
    };
    runAccountSyncTickRef = runAccountSyncTick;

    const runPollTick = async (): Promise<void> => {
      const nowMs = Date.now();
      const state = await store.loadAppState();
      const runtime = engine.getRuntimeStatus();
      const refreshedDrops = refreshDropCampaignStatuses(runtime.dropsCampaigns, nowMs).campaigns;
      const excluded = new Set(
        (state.keeperConfig.dropsExcludedCampaignIds ?? []).map((id) => id.trim()).filter(Boolean),
      );
      const targetDrops = state.keeperConfig.autoDropsEnabled
        ? refreshedDrops.filter((c) => {
            if (excluded.has(c.id)) return false;
            if (isDropCampaignCategoryExcluded(c, state.keeperConfig.dropsExcludedCategories)) {
              return false;
            }
            if (c.status === 'active') return c.remainingMinutes > 0;
            if (c.status === 'upcoming' && c.startsAt) {
              const startMs = Date.parse(c.startsAt);
              return Number.isFinite(startMs) && startMs - nowMs <= 120 * 60_000;
            }
            return false;
          })
        : [];
      const liveMap =
        state.keeperConfig.enabled && state.keeperRuntime.playbackState !== 'auth_blocked'
          ? await kickWorker.fetchChannelLiveMapForState(state, runtime.liveChannels, targetDrops)
          : {};
      const snapshot = await engine.runPollCycle(liveMap, nowMs);
      publishSnapshot(snapshot);
    };
    runPollTickRef = runPollTick;

    app.on('second-instance', () => {
      openOrFocusDashboard();
    });

    app.on('before-quit', () => {
      isQuitting = true;
      if (pollTimer !== null) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      if (watchdogTimer !== null) {
        clearInterval(watchdogTimer);
        watchdogTimer = null;
      }
      if (dropsTimer !== null) {
        clearInterval(dropsTimer);
        dropsTimer = null;
      }
      if (twitchPollTimer !== null) {
        clearInterval(twitchPollTimer);
        twitchPollTimer = null;
      }
      if (idleAutoStartTimer !== null) {
        clearInterval(idleAutoStartTimer);
        idleAutoStartTimer = null;
      }
      browserAuthBridge.destroy();
      twitchKeeper.destroy();
      twitchWorker.destroy();
      kickWorker.destroy();
      tray.destroy();
    });

    // Dashboard IPC handlers (strictly verified against dashboard webContents id)
    const assertFromDashboard = (event: IpcMainInvokeEvent): void => {
      if (
        !dashboardWindow ||
        dashboardWindow.isDestroyed() ||
        event.sender.id !== dashboardWindow.webContents.id
      ) {
        throw new Error('Unauthorized IPC sender');
      }
    };

    ipcMain.handle(
      IPC_CHANNELS.GET_SNAPSHOT,
      async (event): Promise<DesktopStateSnapshot> => {
        assertFromDashboard(event);
        return attachAllStatus(await engine.getSnapshot());
      },
    );

    ipcMain.handle(
      IPC_CHANNELS.DISPATCH_ACTION,
      async (event, action: DesktopRendererAction): Promise<DesktopActionResult> => {
        assertFromDashboard(event);
        return dispatchAndPublish(action);
      },
    );

    ipcMain.handle(
      IPC_CHANNELS.EXPORT_JSON_DIALOG,
      async (event): Promise<DesktopDialogResult> => {
        assertFromDashboard(event);
        try {
          const state = await store.loadAppState();
          const opts: Electron.SaveDialogOptions = {
            title: 'Export Kick Tracker Backup (JSON)',
            defaultPath: `kick-tracker-backup-${formatDateStamp()}.json`,
            filters: [{ name: 'JSON Backup', extensions: ['json'] }],
          };
          const saveResult =
            dashboardWindow && !dashboardWindow.isDestroyed()
              ? await dialog.showSaveDialog(dashboardWindow, opts)
              : await dialog.showSaveDialog(opts);
          if (saveResult.canceled || !saveResult.filePath) {
            return { ok: true, canceled: true };
          }
          await fs.writeFile(saveResult.filePath, exportStateToJson(state), 'utf8');
          return { ok: true, filePath: saveResult.filePath };
        } catch (err) {
          return {
            ok: false,
            error: err instanceof Error ? err.message : 'Failed to export JSON backup.',
          };
        }
      },
    );

    ipcMain.handle(
      IPC_CHANNELS.IMPORT_JSON_DIALOG,
      async (event, mode: 'replace' | 'merge'): Promise<DesktopImportDialogResult> => {
        assertFromDashboard(event);
        try {
          if (mode !== 'replace' && mode !== 'merge') {
            return { ok: false, error: 'Invalid import mode.' };
          }
          const opts: Electron.OpenDialogOptions = {
            title: 'Import Kick Tracker Backup (JSON)',
            properties: ['openFile'],
            filters: [{ name: 'JSON Backup', extensions: ['json'] }],
          };
          const openResult =
            dashboardWindow && !dashboardWindow.isDestroyed()
              ? await dialog.showOpenDialog(dashboardWindow, opts)
              : await dialog.showOpenDialog(opts);
          if (openResult.canceled || openResult.filePaths.length === 0) {
            return { ok: true, canceled: true };
          }
          const filePath = openResult.filePaths[0];
          const rawJson = await fs.readFile(filePath, 'utf8');
          const res = await importStateWithTwitch({ type: 'IMPORT_STATE', rawJson, mode });
          publishSnapshot(res.snapshot);
          if (!res.ok) {
            return { ok: false, filePath, error: res.error ?? 'Import failed.' };
          }
          return { ok: true, filePath, snapshot: twitchKeeper.attachStatus(res.snapshot) };
        } catch (err) {
          return {
            ok: false,
            error: err instanceof Error ? err.message : 'Failed to import JSON backup.',
          };
        }
      },
    );

    ipcMain.handle(
      IPC_CHANNELS.EXPORT_CSV_DIALOG,
      async (event, kind: 'rewards' | 'channels'): Promise<DesktopDialogResult> => {
        assertFromDashboard(event);
        try {
          if (kind !== 'rewards' && kind !== 'channels') {
            return { ok: false, error: 'Invalid CSV export kind.' };
          }
          const state = await store.loadAppState();
          const opts: Electron.SaveDialogOptions = {
            title: `Export Kick Tracker ${kind === 'rewards' ? 'Rewards' : 'Channels'} (CSV)`,
            defaultPath: `kick-tracker-${kind}-${formatDateStamp()}.csv`,
            filters: [{ name: 'CSV Files', extensions: ['csv'] }],
          };
          const saveResult =
            dashboardWindow && !dashboardWindow.isDestroyed()
              ? await dialog.showSaveDialog(dashboardWindow, opts)
              : await dialog.showSaveDialog(opts);
          if (saveResult.canceled || !saveResult.filePath) {
            return { ok: true, canceled: true };
          }
          const csv =
            kind === 'rewards'
              ? exportRewardsToCsv(state.rewardUnpacks)
              : exportChannelsToCsv(state.channelStats);
          await fs.writeFile(saveResult.filePath, csv, 'utf8');
          return { ok: true, filePath: saveResult.filePath };
        } catch (err) {
          return {
            ok: false,
            error: err instanceof Error ? err.message : 'Failed to export CSV.',
          };
        }
      },
    );

    ipcMain.handle(
      IPC_CHANNELS.CHECK_FOR_UPDATES,
      async (event): Promise<DesktopUpdateCheckResult> => {
        assertFromDashboard(event);
        const desktopConfig = await store.loadDesktopConfig();
        return checkForAppUpdate(app.getVersion(), desktopConfig.githubUpdateToken);
      },
    );

    ipcMain.handle(
      IPC_CHANNELS.INSTALL_UPDATE,
      async (event, downloadUrl: string): Promise<DesktopDialogResult> => {
        assertFromDashboard(event);
        try {
          if (typeof downloadUrl !== 'string' || !downloadUrl) {
            return { ok: false, error: 'Missing update download URL.' };
          }
          const desktopConfig = await store.loadDesktopConfig();
          const tempDir = await fs.mkdtemp(path.join(app.getPath('temp'), 'kick-tracker-update-'));
          const installerPath = await downloadInstallerToTemp(
            downloadUrl,
            tempDir,
            desktopConfig.githubUpdateToken,
          );
          const openErr = await shell.openPath(installerPath);
          if (openErr) {
            return { ok: false, filePath: installerPath, error: openErr };
          }
          setTimeout(() => {
            isQuitting = true;
            app.quit();
          }, 250);
          return { ok: true, filePath: installerPath };
        } catch (err) {
          return {
            ok: false,
            error: err instanceof Error ? err.message : 'Failed to download the update.',
          };
        }
      },
    );

    ipcMain.handle(IPC_CHANNELS.OPEN_RELEASES_PAGE, async (event): Promise<void> => {
      assertFromDashboard(event);
      await shell.openExternal(GITHUB_RELEASES_URL);
    });

    // Kick Worker preload IPC listeners (strictly verified against worker webContents id)
    const isFromKickWorker = (event: IpcMainEvent): boolean => {
      const workerId = kickWorker.getWebContentsId();
      return workerId !== null && event.sender.id === workerId;
    };

    ipcMain.on(
      WORKER_IPC_CHANNELS.HEARTBEAT,
      (event: IpcMainEvent, heartbeat: DesktopPlaybackHeartbeat) => {
        if (!isFromKickWorker(event)) return;
        void engine
          .handleHeartbeat(heartbeat)
          .then((snap) => publishSnapshot(snap))
          .catch(() => {});
      },
    );

    ipcMain.on(
      WORKER_IPC_CHANNELS.API_TAP,
      (event: IpcMainEvent, data: WorkerApiTapPayload) => {
        if (!isFromKickWorker(event) || !data) return;
        void engine
          .handleApiTap(data.endpointPath, data.payload, data.capturedAt)
          .then((snap) => publishSnapshot(snap))
          .catch(() => {});
      },
    );

    ipcMain.on(
      WORKER_IPC_CHANNELS.DOM_PROFILE,
      (event: IpcMainEvent, data: WorkerDomProfilePayload) => {
        if (!isFromKickWorker(event) || !data) return;
        void engine
          .handleDomProfile(data.snapshot, data.capturedAt)
          .then((snap) => publishSnapshot(snap))
          .catch(() => {});
      },
    );

    ipcMain.on(
      WORKER_IPC_CHANNELS.DOM_REWARDS,
      (event: IpcMainEvent, data: WorkerDomRewardsPayload) => {
        if (!isFromKickWorker(event) || !data) return;
        void engine
          .handleDomRewards(data.snapshot, data.capturedAt)
          .then((snap) => publishSnapshot(snap))
          .catch(() => {});
      },
    );

    ipcMain.on(
      WORKER_IPC_CHANNELS.AUTO_CLAIM_RESULT,
      (event: IpcMainEvent, result: DesktopAutoClaimResult) => {
        if (!isFromKickWorker(event) || !result) return;
        void engine
          .handleAutoClaimResult(result)
          .then((snap) => {
            publishSnapshot(snap);
            if (result.attempted) {
              const t = setTimeout(() => {
                void runAccountSyncTick().catch(() => {});
              }, 1_500);
              t.unref?.();
            }
          })
          .catch(() => {});
      },
    );

    // Twitch Worker preload IPC listeners (strictly verified against Twitch worker webContents id)
    const isFromTwitchWorker = (event: IpcMainEvent): boolean => {
      const workerId = twitchWorker.getWebContentsId();
      return workerId !== null && event.sender.id === workerId;
    };

    ipcMain.on(TWITCH_WORKER_IPC_CHANNELS.GQL_TAP, (event: IpcMainEvent, data: TwitchGqlTapPayload) => {
      if (!isFromTwitchWorker(event) || !data) return;
      void twitchKeeper.handleGqlTap(data).catch(() => {});
    });

    ipcMain.on(
      TWITCH_WORKER_IPC_CHANNELS.HEARTBEAT,
      (event: IpcMainEvent, heartbeat: TwitchHeartbeatPayload) => {
        if (!isFromTwitchWorker(event) || !heartbeat) return;
        void twitchKeeper.handleHeartbeat(heartbeat).catch(() => {});
      },
    );

    ipcMain.on(
      TWITCH_WORKER_IPC_CHANNELS.POINTS_CLAIMED,
      (event: IpcMainEvent, data: TwitchPointsClaimedPayload) => {
        if (!isFromTwitchWorker(event) || !data) return;
        void twitchKeeper.handlePointsClaimed(data).catch(() => {});
      },
    );

    ipcMain.on(
      TWITCH_WORKER_IPC_CHANNELS.DROP_CLAIMED,
      (event: IpcMainEvent, data: TwitchDropClaimedPayload) => {
        if (!isFromTwitchWorker(event) || !data) return;
        void twitchKeeper.handleDropClaimed(data).catch(() => {});
      },
    );

    await twitchKeeper.init().catch((err: unknown) => {
      appendWorkerLog(`twitch-keeper-init-failed: ${err instanceof Error ? err.message : String(err)}`);
    });

    // Reconcile startup state, mute worker, update tray, and start background timers
    const startupSnapshot = await engine.reconcileStartup();
    lastKnownHasSessionCookie = startupSnapshot.status.hasSavedSessionCookie;
    publishSnapshot(startupSnapshot);

    if (!startupSnapshot.desktopConfig.startMinimizedToTray) {
      openOrFocusDashboard();
    }

    if (
      startupSnapshot.appState.keeperConfig.enabled &&
      startupSnapshot.appState.keeperRuntime.playbackState !== 'auth_blocked'
    ) {
      void runAccountSyncTick({ skipAutoPoll: true })
        .then(() => runPollTick())
        .catch(() => {});
    } else {
      void runAccountSyncTick({ skipAutoPoll: true }).catch(() => {});
    }

    pollTimer = setInterval(() => {
      void runPollTick().catch(() => {});
    }, POLL_INTERVAL_MS);

    watchdogTimer = setInterval(() => {
      void engine
        .checkWatchdog()
        .then((snap) => publishSnapshot(snap))
        .catch(() => {});
    }, WATCHDOG_INTERVAL_MS);

    dropsTimer = setInterval(() => {
      void runAccountSyncTick().catch(() => {});
    }, DROPS_SCAN_INTERVAL_MS);

    if (twitchKeeper.isEnabled()) {
      void twitchKeeper.runPollTick().catch(() => {});
    }
    twitchPollTimer = setInterval(() => {
      if (twitchKeeper.isEnabled()) {
        void twitchKeeper.runPollTick().catch(() => {});
      }
    }, TWITCH_POLL_INTERVAL_MS);

    void badgeRadarScanner.scanNow(startupSnapshot.desktopConfig).catch(() => {});
    const badgeTimer = setInterval(() => {
      void engine
        .getSnapshot()
        .then((snap) => badgeRadarScanner.scanNow(snap.desktopConfig))
        .catch(() => {});
    }, BADGE_SCAN_INTERVAL_MS);
    badgeTimer.unref?.();

    let idleTriggeredThisPeriod = false;
    let idleCheckInFlight = false;
    const IDLE_CHECK_INTERVAL_MS = 60_000;
    const runIdleAutoStartCheck = async (): Promise<void> => {
      if (idleCheckInFlight || isQuitting) return;
      idleCheckInFlight = true;
      try {
        const engineSnap = await engine.getSnapshot();
        const fullSnap = attachAllStatus(engineSnap);
        const idleSeconds = powerMonitor.getSystemIdleTime();
        const decision = evaluateSystemIdleAutoStart({
          idleSeconds,
          enabled: fullSnap.desktopConfig.autoStartOnIdleEnabled,
          thresholdMinutes: fullSnap.desktopConfig.autoStartOnIdleMinutes,
          wasTriggeredThisIdlePeriod: idleTriggeredThisPeriod,
          kick: {
            enabled: fullSnap.appState.keeperConfig.enabled,
            canAutoStart:
              (fullSnap.status.hasSavedSessionCookie || Boolean(fullSnap.appState.profileProgress)) &&
              fullSnap.appState.keeperRuntime.playbackState !== 'auth_blocked',
          },
          twitch: {
            enabled: Boolean(fullSnap.appState.twitch?.config.enabled),
            canAutoStart:
              Boolean(
                fullSnap.status.twitch?.hasSavedSessionCookie ||
                  fullSnap.appState.twitch?.runtime.username,
              ) && fullSnap.appState.twitch?.runtime.playbackState !== 'auth_blocked',
          },
        });
        idleTriggeredThisPeriod = decision.nextTriggered;
        if (decision.startKick) {
          appendWorkerLog(
            `[idle] PC idle >= ${fullSnap.desktopConfig.autoStartOnIdleMinutes}m; auto-starting Kick background farming`,
          );
          await dispatchAndPublish({ type: 'KEEPER_START' });
        }
        if (decision.startTwitch) {
          appendWorkerLog(
            `[idle] PC idle >= ${fullSnap.desktopConfig.autoStartOnIdleMinutes}m; auto-starting Twitch background farming`,
          );
          await dispatchAndPublish({ type: 'TWITCH_START' });
        }
      } catch {
        // Best-effort idle monitor; retry next minute.
      } finally {
        idleCheckInFlight = false;
      }
    };
    idleAutoStartTimer = setInterval(() => {
      void runIdleAutoStartCheck().catch(() => {});
    }, IDLE_CHECK_INTERVAL_MS);
    idleAutoStartTimer.unref?.();
  });
}
