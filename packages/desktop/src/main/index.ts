import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  net,
  Notification,
  powerMonitor,
  protocol,
  shell,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
} from 'electron';
import {
  exportChannelsToCsv,
  exportRewardsToCsv,
  exportStateToJson,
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
  type KickAccountSummary,
} from '../shared/ipc.js';
import type { DesktopConfig } from '../shared/desktopConfig.js';
import {
  isKickAccountId,
  KICK_ACCOUNT_IDS,
  PRIMARY_KICK_ACCOUNT_ID,
  type KickAccountId,
} from '../shared/kickAccounts.js';
import { fetchChatChannel } from './kickChat.js';
import {
  createStreamAllyAlerts,
  HARDCORE_CLAIM_LIST_PATH,
  STREAMALLY_DELAYS,
  STREAMALLY_PAGE_TEXT_INTERVAL,
  STREAMALLY_BADGE_PAGE,
  STREAMALLY_ORIGIN,
  type StreamAllyAlerts,
} from './streamAllyBadges.js';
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
import {
  createAutoUpdater,
  shouldStayHiddenAfterUpdate,
  type AutoUpdater,
} from './autoUpdater.js';
import { createBadgeRadarScanner, type BadgeRadarScanner } from './badgeRadarScanner.js';
import { createBrowserAuthBridge, type BrowserAuthBridge } from './browserAuthBridge.js';
import {
  createPhoneLink,
  createPhoneLinkConfig,
  toPhonePing,
  type PhoneLink,
  type PhonePing,
  type PhoneToPcMessage,
} from './phoneLink.js';
import { fetchChannelInfo } from './channelInfo.js';
import { createChannelPictures } from './channelPictures.js';
import { createLiveChat } from './liveChat.js';
import { normalizeModRequest, type ChatModResult } from '../shared/chatMod.js';
import { detectDefaultBrowser, type DefaultBrowserInfo } from './defaultBrowser.js';
import {
  isNamedBrowserTarget,
  NAMED_BROWSER_SHORT_NAMES,
  NAMED_BROWSER_TARGETS,
} from '../shared/namedBrowsers.js';
import { openUrlInNamedBrowser, openUrlInTarget } from './openInBrowser.js';
import {
  createCollectiblesCache,
  getMimeTypeForFilename,
  KICK_ASSET_PROTOCOL,
} from './collectiblesCache.js';
import type {
  DesktopAutoClaimResult,
  DesktopPlaybackHeartbeat,
} from './desktopKeeper.js';
import { createFileStore } from './fileStore.js';
import { evaluateSystemIdleAutoStart } from './idleAutoStart.js';
import {
  createKickAccountRuntime,
  type KickAccountRuntime,
} from './kickAccountRuntime.js';
import { createDesktopNotifier } from './notifier.js';
import { closeAlertPopup, showAlertPopup } from './alertPopup.js';
import { createTrayController } from './tray.js';
import {
  createTwitchKeeper,
  createTwitchPreservingStore,
  type TwitchKeeper,
} from './twitchKeeper.js';
import {
  createTwitchWorkerManager,
  twitchPartitionForAccount,
  type TwitchWorkerManager,
} from './twitchWorker.js';

const POLL_INTERVAL_MS = 60_000;
const TWITCH_POLL_INTERVAL_MS = 60_000;
const WATCHDOG_INTERVAL_MS = 60_000;
const AUTO_CHAT_INTERVAL_MS = 15_000;
const DROPS_SCAN_INTERVAL_MS = 5 * 60_000;
const BADGE_SCAN_INTERVAL_MS = 2 * 60 * 60_000;

// Names the user data folder (%APPDATA%\KickTracker): changing it loses user data.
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
  let autoChatTimer: ReturnType<typeof setInterval> | null = null;
  let streamAllyStopRef: (() => void) | null = null;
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
    const updatesDir = path.join(dataDir, 'updates');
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
    // desktopConfig.json is shared by every account; AppState is per account.
    const configStore = createFileStore(dataDir);
    const collectiblesCache = createCollectiblesCache(dataDir);
    const initialConfig = await configStore.loadDesktopConfig();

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

    let trayRef: ReturnType<typeof createTrayController> | null = null;
    let openDashboardRef: (() => void) | null = null;
    // One Twitch session, player and keeper per Kick account slot, like Kick.
    interface TwitchAccount {
      accountId: KickAccountId;
      worker: TwitchWorkerManager;
      keeper: TwitchKeeper;
      authBridge: BrowserAuthBridge;
    }
    const twitchAccounts = new Map<KickAccountId, TwitchAccount>();
    const twitchFor = (accountId: KickAccountId): TwitchAccount | null =>
      twitchAccounts.get(accountId) ?? twitchAccounts.get(PRIMARY_KICK_ACCOUNT_ID) ?? null;
    let badgeRadarRef: BadgeRadarScanner | null = null;
    let phoneLinkRef: PhoneLink | null = null;
    let streamAllyRef: StreamAllyAlerts | null = null;
    let lastEngineSnapshot: DesktopStateSnapshot | null = null;

    // One runtime per account slot: its own partition, state file, vault,
    // background player, keeper engine and sign-in bridge.
    const runtimes = new Map<KickAccountId, KickAccountRuntime>();
    const lastSnapshotByAccount = new Map<KickAccountId, DesktopStateSnapshot>();
    let activeAccountId: KickAccountId = initialConfig.activeKickAccountId;
    // Latest desktopConfig, kept in sync so sync callers (tray, notifications)
    // don't have to await a store read.
    let currentConfig: DesktopConfig = initialConfig;
    const runtimeFor = (accountId: KickAccountId): KickAccountRuntime | null =>
      runtimes.get(accountId) ?? null;
    const activeRuntime = (): KickAccountRuntime => {
      const found = runtimes.get(activeAccountId);
      if (found) return found;
      const primary = runtimes.get(PRIMARY_KICK_ACCOUNT_ID);
      if (!primary) throw new Error('Primary Kick account runtime is missing.');
      activeAccountId = PRIMARY_KICK_ACCOUNT_ID;
      return primary;
    };
    const enabledRuntimes = (): KickAccountRuntime[] => [...runtimes.values()];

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

    /** One switcher line per account slot, built from each runtime's last snapshot. */
    const buildAccountSummaries = (): KickAccountSummary[] =>
      currentConfig.kickAccounts.map((acc) => {
        const snap = lastSnapshotByAccount.get(acc.id);
        const state = snap?.appState;
        return {
          id: acc.id,
          label: acc.label,
          enabled: acc.enabled,
          username: state?.profileProgress?.username ?? null,
          signedIn: Boolean(snap?.status.hasSavedSessionCookie || state?.profileProgress),
          farming: Boolean(state?.keeperConfig.enabled),
          playbackState: state?.keeperRuntime.playbackState ?? null,
          activeChannelSlug: state?.keeperRuntime.activeChannelSlug ?? null,
          level: state?.profileProgress?.level ?? null,
        };
      });

    let autoUpdaterRef: AutoUpdater | null = null;

    const attachAllStatus = (snapshot: DesktopStateSnapshot): DesktopStateSnapshot => {
      const activeTwitch = twitchFor(activeAccountId);
      const withTwitch = activeTwitch ? activeTwitch.keeper.attachStatus(snapshot) : snapshot;
      // A tick that started before an account slot changed still carries the
      // config it loaded back then. Publishing that would roll the switcher
      // back, so the account view always comes from the live config.
      const withAccounts: DesktopStateSnapshot = {
        ...withTwitch,
        desktopConfig: currentConfig,
        accountId: activeAccountId,
        accounts: buildAccountSummaries(),
      };
      return {
        ...withAccounts,
        status: {
          ...withAccounts.status,
          ...(badgeRadarRef ? { badgeRadar: badgeRadarRef.getStatus() } : {}),
          ...(phoneLinkRef ? { phoneLink: phoneLinkRef.getStatus() } : {}),
          ...(autoUpdaterRef ? { appUpdate: autoUpdaterRef.getStatus() } : {}),
          ...(streamAllyRef ? { streamAlly: streamAllyRef.getStatus() } : {}),
          ...(activeTwitch ? { twitchBrowserAuth: activeTwitch.authBridge.getStatus() } : {}),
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

    const scheduleFlush = (): void => {
      if (snapshotFlushTimer === null) {
        snapshotFlushTimer = setTimeout(flushSnapshot, SNAPSHOT_COALESCE_MS);
      }
    };

    /**
     * Every account publishes here. Only the account the dashboard is showing
     * drives the renderer; a background account just refreshes the switcher
     * strip by re-sending the active account's latest snapshot.
     */
    const publishAccountSnapshot = (
      accountId: KickAccountId,
      snapshot: DesktopStateSnapshot,
    ): void => {
      lastSnapshotByAccount.set(accountId, snapshot);
      if (accountId !== activeAccountId) {
        if (lastEngineSnapshot) {
          pendingSnapshot = lastEngineSnapshot;
          scheduleFlush();
        }
        return;
      }
      lastEngineSnapshot = snapshot;
      pendingSnapshot = snapshot;
      scheduleFlush();
    };

    /** Publish for the account the dashboard is showing. */
    const publishSnapshot = (snapshot: DesktopStateSnapshot): void => {
      publishAccountSnapshot(activeAccountId, snapshot);
    };

    // Twitch-only changes re-publish the last engine snapshot with fresh Twitch data.
    const publishTwitchChange = (): void => {
      if (lastEngineSnapshot) publishSnapshot(lastEngineSnapshot);
    };

    let defaultBrowserInfo: DefaultBrowserInfo | undefined;

    // Each account's engine writes the AppState that also holds that account's
    // Twitch block; wrap its store so Kick writes can never clobber Twitch.
    const twitchPreservingStores = new Map<
      KickAccountId,
      ReturnType<typeof createTwitchPreservingStore>
    >();

    const createRuntimeFor = (accountId: KickAccountId): KickAccountRuntime =>
      createKickAccountRuntime({
        accountId,
        dataDir,
        preloadPath: kickPreloadPath,
        initialConfig,
        notifier,
        collectiblesCache,
        appendWorkerLog,
        configStore,
        notifyPrefix: () => {
          if (runtimes.size < 2) return null;
          const slot = currentConfig.kickAccounts.find((acc) => acc.id === accountId);
          return slot?.label ?? accountId;
        },
        isAppQuitting: () => isQuitting,
        resolveExtensionDistPath,
        getBrowserInfo: () => defaultBrowserInfo,
        openDashboard: () => openDashboardRef?.(),
        publishSnapshot: publishAccountSnapshot,
        wrapEngineStore: (inner) => {
          const wrapped = createTwitchPreservingStore(inner);
          twitchPreservingStores.set(accountId, wrapped);
          return wrapped;
        },
      });

    for (const accountId of KICK_ACCOUNT_IDS) {
      const slot = initialConfig.kickAccounts.find((acc) => acc.id === accountId);
      if (accountId !== PRIMARY_KICK_ACCOUNT_ID && !slot?.enabled) continue;
      runtimes.set(accountId, createRuntimeFor(accountId));
    }

    const primaryRuntime = runtimes.get(PRIMARY_KICK_ACCOUNT_ID);
    if (!primaryRuntime) throw new Error('Failed to create the primary Kick account runtime.');
    if (!runtimes.has(activeAccountId)) activeAccountId = PRIMARY_KICK_ACCOUNT_ID;

    const createTwitchFor = (accountId: KickAccountId, runtime: KickAccountRuntime): TwitchAccount => {
      const isPrimary = accountId === PRIMARY_KICK_ACCOUNT_ID;
      let keeperRef: TwitchKeeper | null = null;
      const worker = createTwitchWorkerManager({
        preloadPath: twitchPreloadPath,
        initialConfig: currentConfig,
        partition: twitchPartitionForAccount(accountId),
        logDiagnostic: (line) => appendWorkerLog(isPrimary ? line : `[${accountId}] ${line}`),
        isAppQuitting: () => isQuitting,
        onLoginDetected: () => {
          openDashboardRef?.();
          void keeperRef?.handleLoginDetected().catch(() => {});
        },
        onAuthCookieChanged: (hasAuthCookie) => {
          keeperRef?.handleAuthCookieChanged(hasAuthCookie);
        },
        onUserClosedWindow: () => {
          keeperRef?.handleWindowClosedByUser();
        },
        onLoginWindowClosed: publishTwitchChange,
      });
      const keeper = createTwitchKeeper({
        store: runtime.store,
        worker,
        onChange: publishTwitchChange,
        notify: async (key, title, message) => {
          const slot = currentConfig.kickAccounts.find((acc) => acc.id === accountId);
          const prefix = twitchAccounts.size < 2 ? null : (slot?.label ?? accountId);
          await notifier.notifyOnce(
            isPrimary ? key : `${accountId}:${key}`,
            prefix ? `${prefix} • ${title}` : title,
            message,
          );
        },
        logDiagnostic: (line) => appendWorkerLog(isPrimary ? line : `[${accountId}] ${line}`),
      });
      keeperRef = keeper;
      // Twitch sign-in through the companion extension, like Kick's: the browser
      // you are signed in to Twitch with hands over its auth-token cookie.
      const authBridge = createBrowserAuthBridge({
        platform: 'twitch',
        openExternalUrl: (targetUrl) => shell.openExternal(targetUrl),
        openInBrowser: (browser, targetUrl) => openUrlInNamedBrowser(browser, targetUrl),
        getBrowserInfo: () => defaultBrowserInfo,
        onCookiesReceived: async (cookies) => {
          const token = cookies.find((c) => c.name === 'auth-token')?.value ?? '';
          const res = await keeper.handleAction({ type: 'TWITCH_IMPORT_COOKIE', cookieValue: token });
          publishTwitchChange();
          if (res.ok) openDashboardRef?.();
          return res.ok ? { ok: true } : { ok: false, error: res.error ?? 'Twitch sign-in failed.' };
        },
        onStatusChanged: publishTwitchChange,
      });
      return { accountId, worker, keeper, authBridge };
    };
    for (const runtime of runtimes.values()) {
      twitchAccounts.set(runtime.accountId, createTwitchFor(runtime.accountId, runtime));
    }
    const destroyTwitch = (accountId: KickAccountId): void => {
      const twitch = twitchAccounts.get(accountId);
      if (!twitch) return;
      twitchAccounts.delete(accountId);
      twitch.authBridge.destroy();
      twitch.keeper.destroy();
      twitch.worker.destroy();
    };

    // Detect the default browser once at startup so sign-in UI can name it
    // ("Sign in with Google Chrome") and show the right extensions page.
    void detectDefaultBrowser()
      .then(async (info) => {
        defaultBrowserInfo = info;
        for (const runtime of enabledRuntimes()) {
          const current = runtime.engine.getRuntimeStatus().browserAuth;
          publishAccountSnapshot(
            runtime.accountId,
            await runtime.engine.updateBrowserAuthStatus({ ...current, browser: info }),
          );
        }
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
        title: 'Kicker',
        backgroundColor: '#101112',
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
      if (process.platform === 'win32' && app.isPackaged) {
        // Otherwise the taskbar takes its icon from any shortcut with our app id,
        // and one left from before a rename shows up as a blank page.
        win.setAppDetails({
          appId: 'com.kicktracker.desktop',
          appIconPath: process.execPath,
          appIconIndex: 0,
          relaunchCommand: `"${process.execPath}"`,
          relaunchDisplayName: 'Kicker',
        });
      }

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
      win.on('focus', () => autoUpdaterRef?.handleWindowActive());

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
      runtime: KickAccountRuntime = primaryRuntime,
    ): Promise<{ ok: boolean; error?: string; snapshot: DesktopStateSnapshot }> => {
      const preserving = twitchPreservingStores.get(runtime.accountId);
      const twitch = twitchAccounts.get(runtime.accountId);
      if (!preserving || !twitch) return runtime.engine.dispatchAction(action);
      const res = await preserving.withTwitchWrites(() => runtime.engine.dispatchAction(action));
      if (res.ok) {
        await twitch.keeper.reloadFromStore();
      }
      return res;
    };

    const badgeRadarScanner = createBadgeRadarScanner(dataDir, {
      onChange: publishTwitchChange,
    });
    badgeRadarRef = badgeRadarScanner;
    await badgeRadarScanner.load();

    // ---- Phone app link -------------------------------------------------
    /** Recent pings of every account, oldest first, for a phone that (re)connects. */
    const recentPhonePings = (): PhonePing[] =>
      enabledRuntimes()
        .flatMap((runtime) =>
          (lastSnapshotByAccount.get(runtime.accountId)?.appState.autoChat?.runtime.mentions ?? [])
            .slice(-20)
            .map((m) => toPhonePing(runtime.accountId, m)),
        )
        .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
        .slice(-30);

    const handlePhoneMessage = async (message: PhoneToPcMessage): Promise<void> => {
      if (!phoneLinkRef) return;
      if (message.t === 'hello' || message.t === 'sync') {
        if (message.t === 'hello') await phoneLinkRef.send({ t: 'hello', test: false });
        await phoneLinkRef.sendPings(recentPhonePings());
        return;
      }
      const accountId =
        isKickAccountId(message.account) && runtimes.has(message.account)
          ? message.account
          : PRIMARY_KICK_ACCOUNT_ID;
      const result = await dispatchAndPublish(
        {
          type: 'AUTO_CHAT_REPLY',
          channelSlug: message.channel,
          text: message.text,
          mentionId: message.mentionId,
        },
        accountId,
      ).catch((err: unknown) => ({
        ok: false as const,
        error: err instanceof Error ? err.message : 'Could not send.',
      }));
      await phoneLinkRef.send({
        t: 'result',
        req: message.req,
        ok: result.ok,
        ...(result.ok ? {} : { error: result.error }),
      });
    };

    const phoneLink = createPhoneLink({
      fetchFn: (input, init) => fetch(input, init),
      onStatus: publishTwitchChange,
      onMessage: (message) => {
        void handlePhoneMessage(message).catch(() => {});
      },
    });
    phoneLinkRef = phoneLink;
    phoneLink.configure(initialConfig.phoneLink);

    /** Pair, unpair or test the phone; these are app-wide, not per account. */
    const handlePhoneLinkAction = async (
      action: Extract<
        DesktopRendererAction,
        { type: 'PHONE_LINK_PAIR' | 'PHONE_LINK_UNPAIR' | 'PHONE_LINK_TEST' }
      >,
    ): Promise<DesktopActionResult> => {
      const snapshotNow = async (): Promise<DesktopStateSnapshot> =>
        attachAllStatus(await activeRuntime().engine.getSnapshot());
      if (action.type === 'PHONE_LINK_TEST') {
        const error = await phoneLink.send({ t: 'hello', test: true });
        return error ? { ok: false, error } : { ok: true, snapshot: await snapshotNow() };
      }
      const current = await configStore.loadDesktopConfig();
      const saved = await configStore.saveDesktopConfig({
        ...current,
        phoneLink: action.type === 'PHONE_LINK_PAIR' ? createPhoneLinkConfig() : null,
      });
      currentConfig = saved;
      phoneLink.configure(saved.phoneLink);
      const snapshot = await snapshotNow();
      publishSnapshot(snapshot);
      return { ok: true, snapshot };
    };

    // ---- StreamAlly Hardcore Challenge badges ---------------------------
    // StreamAlly blocks automated clients, so nothing here calls its API or
    // claims anything. While Haiset is live, the public badge page stays open in
    // a normal (hidden) browser window; the badge list that page loads for
    // itself is read from its network traffic, and an open badge raises an alert.
    let streamAllyPageWin: BrowserWindow | null = null;
    let streamAllyAlertsRef: ReturnType<typeof createStreamAllyAlerts> | null = null;
    /** Pull the next check forward to one minute (the badge list is failing). */
    let streamAllyRetrySoon: (() => void) | null = null;
    let showStreamAllyPopupRef: ((title: string, message: string) => void) | null = null;
    const closeStreamAllyPage = (): void => {
      const win = streamAllyPageWin;
      streamAllyPageWin = null;
      if (win && !win.isDestroyed()) win.destroy();
    };
    const openStreamAllyPage = async (): Promise<void> => {
      if (streamAllyPageWin && !streamAllyPageWin.isDestroyed()) {
        streamAllyPageWin.webContents.reload();
        return;
      }
      const win = new BrowserWindow({
        show: false,
        width: 1100,
        height: 800,
        title: 'StreamAlly badge page',
        webPreferences: {
          partition: 'persist:streamally-watch',
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          // The page updates itself live; keep its timers running while hidden.
          backgroundThrottling: false,
        },
      });
      // Backup check: read the corner card ("VYZVEDNOUT ODZNAK") from the page's own text.
      const pageTextTimer = setInterval(() => {
        if (win.isDestroyed()) return;
        win.webContents
          .executeJavaScript('document.body ? document.body.innerText : ""', false)
          .then((text: unknown) => {
            if (typeof text === 'string') return streamAllyAlertsRef?.handlePageText(text);
            return undefined;
          })
          .catch(() => {});
      }, STREAMALLY_PAGE_TEXT_INTERVAL);
      win.on('closed', () => clearInterval(pageTextTimer));
      streamAllyPageWin = win;
      win.webContents.setAudioMuted(true);
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      const listRequests = new Set<string>();
      try {
        win.webContents.debugger.attach('1.3');
      } catch (err) {
        appendWorkerLog(`[streamally] could not watch the page: ${err instanceof Error ? err.message : String(err)}`);
        closeStreamAllyPage();
        throw err;
      }
      // The badge list is requested by the page's script, well after this resolves.
      win.webContents.debugger
        .sendCommand('Network.enable')
        .catch((err: unknown) =>
          appendWorkerLog(`[streamally] network watch failed: ${err instanceof Error ? err.message : String(err)}`),
        );
      win.webContents.debugger.on('message', (_event, method, params) => {
        const p = params as { requestId?: string; response?: { url?: string; status?: number } };
        if (method === 'Network.responseReceived') {
          const url = p.response?.url ?? '';
          if (url.includes('/api/')) {
            appendWorkerLog(`[streamally] page loaded ${p.response?.status ?? '?'} ${url.replace(STREAMALLY_ORIGIN, '')}`);
          }
          const httpStatus = p.response?.status ?? 0;
          if (p.requestId && httpStatus === 200 && url.includes(HARDCORE_CLAIM_LIST_PATH)) {
            listRequests.add(p.requestId);
          } else if (url.includes(HARDCORE_CLAIM_LIST_PATH) && (httpStatus >= 500 || httpStatus === 429)) {
            void streamAllyAlertsRef
              ?.handleClaimListError(httpStatus)
              .then(() => streamAllyRetrySoon?.())
              .catch(() => {});
          }
          return;
        }
        if (method === 'Network.loadingFinished' && p.requestId && listRequests.delete(p.requestId)) {
          void win.webContents.debugger
            .sendCommand('Network.getResponseBody', { requestId: p.requestId })
            .then((res: { body?: string; base64Encoded?: boolean }) => {
              const text = res.base64Encoded
                ? Buffer.from(res.body ?? '', 'base64').toString('utf8')
                : (res.body ?? '');
              const data: unknown = JSON.parse(text);
              const list = (data as { result?: unknown } | null)?.result;
              appendWorkerLog(`[streamally] badge page loaded its badge list (${Array.isArray(list) ? list.length : 0} open)`);
              return streamAllyAlertsRef?.handleClaimList(data);
            })
            .catch(() => {});
        }
      });
      win.on('closed', () => {
        if (streamAllyPageWin === win) streamAllyPageWin = null;
      });
      appendWorkerLog('[streamally] opening the badge page');
      // The page keeps loading for a long time (canvas + live data): don't wait for it.
      win.loadURL(STREAMALLY_BADGE_PAGE).then(
        () => appendWorkerLog('[streamally] badge page finished loading'),
        (err: unknown) =>
          appendWorkerLog(`[streamally] badge page failed: ${err instanceof Error ? err.message : String(err)}`),
      );
    };
    /** The pulsing on-top popup (Windows banners can be hidden by Do Not Disturb). */
    const showStreamAllyPopup = (title: string, message: string): void => {
      const browserName = defaultBrowserInfo?.name ?? 'browser';
      showAlertPopup({
        title,
        message,
        autoCloseMs: 15 * 60_000,
        buttons: [
          { id: 'default', label: `Open in ${browserName}`, primary: true },
          ...NAMED_BROWSER_TARGETS.filter((target) => target !== defaultBrowserInfo?.id).map(
            (target) => ({ id: target, label: `Open in ${NAMED_BROWSER_SHORT_NAMES[target]}` }),
          ),
        ],
        onButton: (id) => {
          void openUrlInTarget(
            isNamedBrowserTarget(id) ? id : undefined,
            STREAMALLY_BADGE_PAGE,
          );
        },
      });
    };
    showStreamAllyPopupRef = showStreamAllyPopup;
    const streamAlly = createStreamAllyAlerts({
      isStreamerLive: async (slug) => {
        const live = (await fetchChatChannel(slug, fetch).catch(() => null))?.isLive ?? null;
        appendWorkerLog(`[streamally] ${slug} live=${String(live)}`);
        return live;
      },
      page: { refresh: openStreamAllyPage, close: closeStreamAllyPage },
      notify: async (key, title, message) => {
        const sent = await notifier.notifyOnce(key, title, message);
        appendWorkerLog(`[streamally] alert ${sent ? 'sent' : 'already sent'}: ${title}`);
        if (sent) showStreamAllyPopup(title, message);
      },
      onChange: publishTwitchChange,
    });
    streamAllyAlertsRef = streamAlly;
    streamAllyRef = streamAlly;
    let streamAllyTimer: ReturnType<typeof setTimeout> | null = null;
    let streamAllyRunning = false;
    const runStreamAlly = async (): Promise<void> => {
      if (streamAllyTimer !== null) clearTimeout(streamAllyTimer);
      streamAllyTimer = null;
      if (streamAllyRunning) return;
      streamAllyRunning = true;
      let delay = 60_000;
      try {
        delay = await streamAlly.tick(currentConfig.streamAllyBadgesEnabled);
      } catch {
        // Try again on the next round.
      } finally {
        streamAllyRunning = false;
      }
      if (!isQuitting) streamAllyTimer = setTimeout(() => void runStreamAlly(), delay);
    };
    streamAllyRetrySoon = () => {
      if (isQuitting || streamAllyRunning || streamAllyTimer === null) return;
      clearTimeout(streamAllyTimer);
      streamAllyTimer = setTimeout(() => void runStreamAlly(), STREAMALLY_DELAYS.failing);
    };
    streamAllyStopRef = () => {
      if (streamAllyTimer !== null) clearTimeout(streamAllyTimer);
      streamAllyTimer = null;
      closeStreamAllyPage();
      closeAlertPopup();
    };

    /** Create or tear down a runtime so it matches the slot's enabled flag. */
    const syncRuntimeForSlot = (accountId: KickAccountId, enabled: boolean): void => {
      const existing = runtimes.get(accountId);
      if (enabled && !existing) {
        const created = createRuntimeFor(accountId);
        runtimes.set(accountId, created);
        const twitch = createTwitchFor(accountId, created);
        twitchAccounts.set(accountId, twitch);
        void twitch.keeper.init().catch(() => {});
        return;
      }
      if (!enabled && existing && accountId !== PRIMARY_KICK_ACCOUNT_ID) {
        destroyTwitch(accountId);
        existing.destroy();
        runtimes.delete(accountId);
        lastSnapshotByAccount.delete(accountId);
        if (activeAccountId === accountId) activeAccountId = PRIMARY_KICK_ACCOUNT_ID;
      }
    };

    /** Switch, enable/disable or rename an account slot, then re-publish. */
    const handleAccountSlotAction = async (
      action: Extract<
        DesktopRendererAction,
        {
          type:
            | 'SET_ACTIVE_KICK_ACCOUNT'
            | 'SET_KICK_ACCOUNT_ENABLED'
            | 'RENAME_KICK_ACCOUNT';
        }
      >,
    ): Promise<DesktopActionResult> => {
      const current = await configStore.loadDesktopConfig();
      let next: DesktopConfig = current;

      if (action.type === 'SET_KICK_ACCOUNT_ENABLED') {
        if (action.accountId === PRIMARY_KICK_ACCOUNT_ID && !action.enabled) {
          return { ok: false, error: 'The first account cannot be switched off.' };
        }
        next = {
          ...current,
          kickAccounts: current.kickAccounts.map((acc) =>
            acc.id === action.accountId ? { ...acc, enabled: action.enabled } : acc,
          ),
        };
      } else if (action.type === 'RENAME_KICK_ACCOUNT') {
        const label = action.label.trim().slice(0, 40);
        if (!label) return { ok: false, error: 'Account name cannot be empty.' };
        next = {
          ...current,
          kickAccounts: current.kickAccounts.map((acc) =>
            acc.id === action.accountId ? { ...acc, label } : acc,
          ),
        };
      } else {
        const slot = current.kickAccounts.find((acc) => acc.id === action.accountId);
        if (!slot?.enabled) {
          return { ok: false, error: 'That account is not set up yet.' };
        }
        next = { ...current, activeKickAccountId: action.accountId };
      }

      const saved = await configStore.saveDesktopConfig(next);
      currentConfig = saved;
      for (const slot of saved.kickAccounts) {
        syncRuntimeForSlot(slot.id, slot.enabled);
      }
      activeAccountId = runtimes.has(saved.activeKickAccountId)
        ? saved.activeKickAccountId
        : PRIMARY_KICK_ACCOUNT_ID;

      const runtime = activeRuntime();
      const snapshot = await runtime.engine.getSnapshot();
      publishAccountSnapshot(runtime.accountId, snapshot);
      if (action.type === 'SET_KICK_ACCOUNT_ENABLED' && action.enabled) {
        // A freshly enabled account has no snapshot yet: reconcile it now.
        const fresh = runtimeFor(action.accountId);
        if (fresh) {
          void fresh.engine
            .reconcileStartup()
            .then((snap) => publishAccountSnapshot(fresh.accountId, snap))
            .catch(() => {});
        }
      }
      return { ok: true, snapshot: attachAllStatus(snapshot) };
    };

    const dispatchAndPublish = async (
      action: DesktopRendererAction,
      accountId: KickAccountId = activeAccountId,
    ): Promise<DesktopActionResult> => {
      if (action.type === 'FOR_ACCOUNT') {
        return dispatchAndPublish(action.action, action.accountId);
      }

      if (
        action.type === 'SET_ACTIVE_KICK_ACCOUNT' ||
        action.type === 'SET_KICK_ACCOUNT_ENABLED' ||
        action.type === 'RENAME_KICK_ACCOUNT'
      ) {
        return handleAccountSlotAction(action);
      }

      if (
        action.type === 'PHONE_LINK_PAIR' ||
        action.type === 'PHONE_LINK_UNPAIR' ||
        action.type === 'PHONE_LINK_TEST'
      ) {
        return handlePhoneLinkAction(action);
      }

      if (action.type === 'TWITCH_BROWSER_LOGIN' || action.type === 'TWITCH_BROWSER_LOGIN_CANCEL') {
        const twitch = twitchFor(runtimeFor(accountId) ? accountId : activeAccountId);
        if (!twitch) return { ok: false, error: 'Twitch is not ready yet.' };
        if (action.type === 'TWITCH_BROWSER_LOGIN') {
          await twitch.authBridge.startLoginFlow(action.browser ? { browser: action.browser } : {});
        } else {
          twitch.authBridge.cancelLoginFlow();
        }
        return { ok: true, snapshot: attachAllStatus(await activeRuntime().engine.getSnapshot()) };
      }

      if (
        action.type === 'STREAMALLY_OPEN_PAGE' ||
        action.type === 'STREAMALLY_CHECK_NOW' ||
        action.type === 'STREAMALLY_TEST_ALERT'
      ) {
        if (action.type === 'STREAMALLY_TEST_ALERT') {
          showStreamAllyPopupRef?.(
            'StreamAlly badge is open now (test)',
            'This is how a badge alert looks. It stays on top of every app until you close it.',
          );
        } else if (action.type === 'STREAMALLY_OPEN_PAGE') {
          await openUrlInTarget(action.browser, STREAMALLY_BADGE_PAGE);
        } else {
          await runStreamAlly();
        }
        const snapshot = attachAllStatus(await activeRuntime().engine.getSnapshot());
        return { ok: true, snapshot };
      }

      const runtime = runtimeFor(accountId) ?? activeRuntime();
      const engine = runtime.engine;
      const publish = (snap: DesktopStateSnapshot): void =>
        publishAccountSnapshot(runtime.accountId, snap);

      if (action.type === 'SCAN_BADGE_RADAR') {
        const engineSnapshot = await engine.getSnapshot();
        await badgeRadarScanner.scanNow(engineSnapshot.desktopConfig);
        const full = attachAllStatus(engineSnapshot);
        publish(engineSnapshot);
        return { ok: true, snapshot: full };
      }

      if (isTwitchRendererAction(action)) {
        const twitch = twitchFor(runtime.accountId);
        if (!twitch) return { ok: false, error: 'Twitch is not ready yet.' };
        const twitchResult = await twitch.keeper.handleAction(action);
        const engineSnapshot = await runtime.engine.getSnapshot();
        publishAccountSnapshot(runtime.accountId, engineSnapshot);
        const snapshot = attachAllStatus(engineSnapshot);
        return twitchResult.ok
          ? { ok: true, snapshot }
          : { ok: false, error: twitchResult.error ?? 'Twitch action failed' };
      }

      const result =
        action.type === 'IMPORT_STATE'
          ? await importStateWithTwitch(action, runtime)
          : await engine.dispatchAction(action);
      if (action.type === 'UPDATE_DESKTOP_CONFIG') {
        const streamAllyWasOn = currentConfig.streamAllyBadgesEnabled;
        currentConfig = result.snapshot.desktopConfig;
        phoneLink.configure(currentConfig.phoneLink);
        if (currentConfig.streamAllyBadgesEnabled !== streamAllyWasOn) void runStreamAlly();
        for (const other of enabledRuntimes()) {
          await other.worker.syncDesktopConfig(result.snapshot.desktopConfig);
        }
        for (const twitch of twitchAccounts.values()) {
          await twitch.worker.syncDesktopConfig(result.snapshot.desktopConfig);
        }
      } else if (action.type === 'SET_PREVIEW_UNMUTED') {
        runtime.worker.syncPreviewUnmuted(result.snapshot.status.isPreviewUnmuted);
      } else if (action.type === 'CLEAR_KICK_SESSION') {
        runtime.forgetSavedSessionCookie();
      } else if (action.type === 'KEEPER_START' && result.ok) {
        void runtime.runPollTick().catch(() => {});
      } else if (action.type === 'SCAN_DROPS_NOW' && result.ok && result.snapshot.appState.keeperConfig.enabled) {
        void runtime.runPollTick().catch(() => {});
      } else if (
        action.type === 'IMPORT_KICK_COOKIE' &&
        result.ok
      ) {
        void runtime
          .runAccountSyncTick()
          .then(() =>
            result.snapshot.appState.keeperConfig.enabled ? runtime.runPollTick() : undefined,
          )
          .catch(() => {});
      } else if (action.type === 'SYNC_ACCOUNT_NOW' && result.ok) {
        void runtime.syncCollectiblesCacheInBackground(
          result.snapshot.appState.collectiblesCatalog,
        );
      } else if (action.type === 'CLAIM_READY_NOW' && result.ok) {
        const t = setTimeout(() => {
          void runtime.runAccountSyncTick().catch(() => {});
        }, 1_500);
        t.unref?.();
      } else if (
        action.type === 'KEEPER_UPDATE_CONFIG' &&
        result.ok &&
        (action.patch.autoClaimEnabled === true ||
          action.patch.autoClaimDropsEnabled === true ||
          action.patch.autoClaimCutoffHourLocal !== undefined)
      ) {
        void runtime.runAccountSyncTick().catch(() => {});
        if (result.snapshot.appState.keeperConfig.enabled) {
          void runtime.runPollTick().catch(() => {});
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
        void runtime.runPollTick().catch(() => {});
      }
      publish(result.snapshot);
      return result.ok
        ? { ok: true, snapshot: attachAllStatus(result.snapshot) }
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

    /**
     * Fan a tick out to every account, staggered so two accounts never hit
     * Kick's API in the same instant and trip its rate limiter.
     */
    const ACCOUNT_TICK_STAGGER_MS = 4_000;
    const forEachRuntime = async (
      run: (runtime: KickAccountRuntime) => Promise<void>,
    ): Promise<void> => {
      const all = enabledRuntimes();
      for (let i = 0; i < all.length; i += 1) {
        if (i > 0) {
          await new Promise<void>((resolve) => {
            const t = setTimeout(resolve, ACCOUNT_TICK_STAGGER_MS);
            t.unref?.();
          });
        }
        await run(all[i]).catch(() => {});
      }
    };

    const runPollTickAll = (): Promise<void> => forEachRuntime((r) => r.runPollTick());
    const runAccountSyncTickAll = (options?: { skipAutoPoll?: boolean }): Promise<void> =>
      forEachRuntime((r) => r.runAccountSyncTick(options));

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
      if (autoChatTimer !== null) {
        clearInterval(autoChatTimer);
        autoChatTimer = null;
      }
      streamAllyStopRef?.();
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
      for (const accountId of [...twitchAccounts.keys()]) destroyTwitch(accountId);
      phoneLink.stop();
      for (const runtime of enabledRuntimes()) {
        runtime.destroy();
      }
      tray.destroy();
    });

    /** Updates never cut off farming, a stream, a sign-in or someone at the computer. */
    const UPDATE_IDLE_SECONDS = 5 * 60;
    const isIdleForUpdate = (): boolean => {
      if (powerMonitor.getSystemIdleTime() < UPDATE_IDLE_SECONDS) return false;
      for (const runtime of enabledRuntimes()) {
        const snap = lastSnapshotByAccount.get(runtime.accountId);
        if (!snap) return false;
        if (snap.appState.keeperConfig.enabled || snap.status.watch.slug) return false;
        if (snap.status.inAppLoginPending || snap.status.browserAuth.phase === 'waiting') return false;
      }
      return [...twitchAccounts.values()].every(
        (twitch) =>
          !twitch.keeper.getState().config.enabled &&
          !twitch.keeper.getRuntimeStatus().inAppLoginPending &&
          twitch.authBridge.getStatus().phase !== 'waiting',
      );
    };
    const autoUpdater = createAutoUpdater({
      currentVersion: app.getVersion(),
      dir: updatesDir,
      check: () => checkForAppUpdate(app.getVersion(), currentConfig.githubUpdateToken),
      download: (url, dir, onProgress) =>
        downloadInstallerToTemp(url, dir, currentConfig.githubUpdateToken, fetch, onProgress),
      isEnabled: () => currentConfig.autoUpdateEnabled,
      isIdle: isIdleForUpdate,
      isWindowHidden: () => !dashboardOpenAtQuit,
      quit: () => {
        isQuitting = true;
        app.quit();
      },
      onStatus: () => {
        const snap = lastSnapshotByAccount.get(activeAccountId);
        if (snap && !isQuitting) publishAccountSnapshot(activeAccountId, snap);
      },
      log: appendWorkerLog,
    });
    autoUpdaterRef = autoUpdater;
    // By the quit event the window is gone, so note it on the way there.
    let dashboardOpenAtQuit = true;
    app.on('before-quit', () => {
      dashboardOpenAtQuit = Boolean(
        dashboardWindow && !dashboardWindow.isDestroyed() && dashboardWindow.isVisible(),
      );
    });
    app.on('quit', () => autoUpdater.handleQuit());
    // A development copy has no installer to replace it with.
    if (app.isPackaged && process.platform === 'win32') autoUpdater.start();

    // Chat is pushed on its own channel: it is far too chatty for snapshots.
    const liveChat = createLiveChat({
      fetchFn: net.fetch as typeof fetch,
      log: appendWorkerLog,
      emit: (update) => {
        if (!dashboardWindow || dashboardWindow.isDestroyed()) liveChat.close();
        else dashboardWindow.webContents.send(IPC_CHANNELS.CHAT_UPDATE, update);
      },
    });
    app.on('before-quit', () => liveChat.close());
    const channelPictures = createChannelPictures({ fetchFn: net.fetch as typeof fetch });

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
        return attachAllStatus(await activeRuntime().engine.getSnapshot());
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
          const state = await activeRuntime().store.loadAppState();
          const opts: Electron.SaveDialogOptions = {
            title: 'Export Kicker Backup (JSON)',
            defaultPath: `kicker-backup-${formatDateStamp()}.json`,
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
            title: 'Import Kicker Backup (JSON)',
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
          return { ok: true, filePath, snapshot: attachAllStatus(res.snapshot) };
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
          const state = await activeRuntime().store.loadAppState();
          const opts: Electron.SaveDialogOptions = {
            title: `Export Kicker ${kind === 'rewards' ? 'Rewards' : 'Channels'} (CSV)`,
            defaultPath: `kicker-${kind}-${formatDateStamp()}.csv`,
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
        // Through the updater, so what it finds also shows at the top of the app.
        if (app.isPackaged && process.platform === 'win32') return autoUpdater.checkNow();
        const desktopConfig = await configStore.loadDesktopConfig();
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
          if (app.isPackaged && (await autoUpdater.installNow())) return { ok: true };
          autoUpdater.standDown();
          const desktopConfig = await configStore.loadDesktopConfig();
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

    ipcMain.handle(IPC_CHANNELS.OPEN_CHAT, (event, slug: unknown): void => {
      assertFromDashboard(event);
      liveChat.open(typeof slug === 'string' ? slug : null);
    });

    ipcMain.handle(IPC_CHANNELS.CHANNEL_PICTURES, async (event, slugs: unknown) => {
      assertFromDashboard(event);
      return channelPictures.get(Array.isArray(slugs) ? slugs : []);
    });

    ipcMain.handle(IPC_CHANNELS.CHANNEL_INFO, async (event, slug: unknown) => {
      assertFromDashboard(event);
      return fetchChannelInfo(slug, net.fetch as typeof fetch);
    });

    ipcMain.handle(
      IPC_CHANNELS.MODERATE_CHAT,
      async (event, slug: unknown, raw: unknown): Promise<ChatModResult> => {
        assertFromDashboard(event);
        const request = normalizeModRequest(raw);
        if (!request || typeof slug !== 'string' || !/^[a-z0-9_-]{1,64}$/i.test(slug)) {
          return { ok: false, error: 'That is not a valid request' };
        }
        return activeRuntime().worker.moderateChat(slug.toLowerCase(), request);
      },
    );

    ipcMain.handle(IPC_CHANNELS.OPEN_RELEASES_PAGE, async (event): Promise<void> => {
      assertFromDashboard(event);
      await shell.openExternal(GITHUB_RELEASES_URL);
    });

    // Kick Worker preload IPC listeners (strictly verified against worker webContents id)
    const runtimeForSender = (event: IpcMainEvent): KickAccountRuntime | null => {
      for (const runtime of enabledRuntimes()) {
        const workerId = runtime.worker.getWebContentsId();
        if (workerId !== null && event.sender.id === workerId) return runtime;
      }
      return null;
    };

    ipcMain.on(
      WORKER_IPC_CHANNELS.HEARTBEAT,
      (event: IpcMainEvent, heartbeat: DesktopPlaybackHeartbeat) => {
        const runtime = runtimeForSender(event);
        if (!runtime) return;
        void runtime.engine
          .handleHeartbeat(heartbeat)
          .then((snap) => publishAccountSnapshot(runtime.accountId, snap))
          .catch(() => {});
      },
    );

    ipcMain.on(
      WORKER_IPC_CHANNELS.API_TAP,
      (event: IpcMainEvent, data: WorkerApiTapPayload) => {
        const runtime = runtimeForSender(event);
        if (!runtime || !data) return;
        void runtime.engine
          .handleApiTap(data.endpointPath, data.payload, data.capturedAt)
          .then((snap) => publishAccountSnapshot(runtime.accountId, snap))
          .catch(() => {});
      },
    );

    ipcMain.on(
      WORKER_IPC_CHANNELS.DOM_PROFILE,
      (event: IpcMainEvent, data: WorkerDomProfilePayload) => {
        const runtime = runtimeForSender(event);
        if (!runtime || !data) return;
        void runtime.engine
          .handleDomProfile(data.snapshot, data.capturedAt)
          .then((snap) => publishAccountSnapshot(runtime.accountId, snap))
          .catch(() => {});
      },
    );

    ipcMain.on(
      WORKER_IPC_CHANNELS.DOM_REWARDS,
      (event: IpcMainEvent, data: WorkerDomRewardsPayload) => {
        const runtime = runtimeForSender(event);
        if (!runtime || !data) return;
        void runtime.engine
          .handleDomRewards(data.snapshot, data.capturedAt)
          .then((snap) => publishAccountSnapshot(runtime.accountId, snap))
          .catch(() => {});
      },
    );

    ipcMain.on(
      WORKER_IPC_CHANNELS.AUTO_CLAIM_RESULT,
      (event: IpcMainEvent, result: DesktopAutoClaimResult) => {
        const runtime = runtimeForSender(event);
        if (!runtime || !result) return;
        void runtime.engine
          .handleAutoClaimResult(result)
          .then((snap) => {
            publishAccountSnapshot(runtime.accountId, snap);
            if (result.attempted) {
              const t = setTimeout(() => {
                void runtime.runAccountSyncTick().catch(() => {});
              }, 1_500);
              t.unref?.();
            }
          })
          .catch(() => {});
      },
    );

    // Twitch Worker preload IPC listeners (strictly verified against Twitch worker webContents id)
    const twitchFromEvent = (event: IpcMainEvent): TwitchKeeper | null => {
      for (const twitch of twitchAccounts.values()) {
        const workerId = twitch.worker.getWebContentsId();
        if (workerId !== null && event.sender.id === workerId) return twitch.keeper;
      }
      return null;
    };

    ipcMain.on(TWITCH_WORKER_IPC_CHANNELS.GQL_TAP, (event: IpcMainEvent, data: TwitchGqlTapPayload) => {
      const keeper = twitchFromEvent(event);
      if (!keeper || !data) return;
      void keeper.handleGqlTap(data).catch(() => {});
    });

    ipcMain.on(
      TWITCH_WORKER_IPC_CHANNELS.HEARTBEAT,
      (event: IpcMainEvent, heartbeat: TwitchHeartbeatPayload) => {
        const keeper = twitchFromEvent(event);
        if (!keeper || !heartbeat) return;
        void keeper.handleHeartbeat(heartbeat).catch(() => {});
      },
    );

    ipcMain.on(
      TWITCH_WORKER_IPC_CHANNELS.POINTS_CLAIMED,
      (event: IpcMainEvent, data: TwitchPointsClaimedPayload) => {
        const keeper = twitchFromEvent(event);
        if (!keeper || !data) return;
        void keeper.handlePointsClaimed(data).catch(() => {});
      },
    );

    ipcMain.on(
      TWITCH_WORKER_IPC_CHANNELS.DROP_CLAIMED,
      (event: IpcMainEvent, data: TwitchDropClaimedPayload) => {
        const keeper = twitchFromEvent(event);
        if (!keeper || !data) return;
        void keeper.handleDropClaimed(data).catch(() => {});
      },
    );

    for (const twitch of twitchAccounts.values()) {
      await twitch.keeper.init().catch((err: unknown) => {
        appendWorkerLog(
          `twitch-keeper-init-failed[${twitch.accountId}]: ${err instanceof Error ? err.message : String(err)}`,
        );
      });
    }

    // Reconcile startup state for every account, mute workers, update tray,
    // and start background timers.
    for (const runtime of enabledRuntimes()) {
      const snap = await runtime.engine.reconcileStartup();
      publishAccountSnapshot(runtime.accountId, snap);
    }
    const startupSnapshot =
      lastSnapshotByAccount.get(activeAccountId) ??
      (await activeRuntime().engine.getSnapshot());
    publishAccountSnapshot(activeAccountId, startupSnapshot);

    if (
      !startupSnapshot.desktopConfig.startMinimizedToTray &&
      !shouldStayHiddenAfterUpdate(updatesDir, process.argv)
    ) {
      openOrFocusDashboard();
    }

    void forEachRuntime(async (runtime) => {
      const snap = lastSnapshotByAccount.get(runtime.accountId);
      const shouldPoll = Boolean(
        snap?.appState.keeperConfig.enabled &&
          snap.appState.keeperRuntime.playbackState !== 'auth_blocked',
      );
      await runtime.runAccountSyncTick({ skipAutoPoll: true });
      if (shouldPoll) await runtime.runPollTick();
    }).catch(() => {});

    pollTimer = setInterval(() => {
      void runPollTickAll().catch(() => {});
    }, POLL_INTERVAL_MS);

    watchdogTimer = setInterval(() => {
      void forEachRuntime(async (runtime) => {
        const snap = await runtime.engine.checkWatchdog();
        publishAccountSnapshot(runtime.accountId, snap);
      }).catch(() => {});
    }, WATCHDOG_INTERVAL_MS);

    autoChatTimer = setInterval(() => {
      void forEachRuntime(async (runtime) => {
        const snap = await runtime.engine.runAutoChat();
        if (snap) publishAccountSnapshot(runtime.accountId, snap);
        for (const mention of runtime.engine.takeAutoChatMentions()) {
          await phoneLink.send({ t: 'ping', ping: toPhonePing(runtime.accountId, mention) });
        }
      }).catch(() => {});
    }, AUTO_CHAT_INTERVAL_MS);

    // First StreamAlly check shortly after start, then it schedules itself.
    setTimeout(() => void runStreamAlly(), 20_000);

    dropsTimer = setInterval(() => {
      void runAccountSyncTickAll().catch(() => {});
    }, DROPS_SCAN_INTERVAL_MS);

    const runTwitchPollAll = (): void => {
      for (const twitch of twitchAccounts.values()) {
        if (twitch.keeper.isEnabled()) void twitch.keeper.runPollTick().catch(() => {});
      }
    };
    runTwitchPollAll();
    twitchPollTimer = setInterval(runTwitchPollAll, TWITCH_POLL_INTERVAL_MS);

    void badgeRadarScanner.scanNow(startupSnapshot.desktopConfig).catch(() => {});
    const badgeTimer = setInterval(() => {
      void configStore
        .loadDesktopConfig()
        .then((cfg) => badgeRadarScanner.scanNow(cfg))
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
        const engineSnap = await activeRuntime().engine.getSnapshot();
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
          // Every signed-in account starts, not only the one on screen.
          for (const runtime of enabledRuntimes()) {
            const snap = lastSnapshotByAccount.get(runtime.accountId);
            const canStart =
              Boolean(snap?.status.hasSavedSessionCookie || snap?.appState.profileProgress) &&
              snap?.appState.keeperRuntime.playbackState !== 'auth_blocked' &&
              !snap?.appState.keeperConfig.enabled;
            if (!canStart) continue;
            await dispatchAndPublish({ type: 'KEEPER_START' }, runtime.accountId);
          }
        }
        if (decision.startTwitch) {
          appendWorkerLog(
            `[idle] PC idle >= ${fullSnap.desktopConfig.autoStartOnIdleMinutes}m; auto-starting Twitch background farming`,
          );
          // Every account signed in to Twitch starts, not only the one on screen.
          for (const twitch of [...twitchAccounts.values()]) {
            const tState = twitch.keeper.getState();
            const canStart =
              Boolean(twitch.keeper.getRuntimeStatus().hasSavedSessionCookie || tState.runtime.username) &&
              tState.runtime.playbackState !== 'auth_blocked' &&
              !tState.config.enabled;
            if (canStart) await dispatchAndPublish({ type: 'TWITCH_START' }, twitch.accountId);
          }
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
