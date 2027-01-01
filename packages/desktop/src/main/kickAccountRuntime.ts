import { existsSync } from 'node:fs';
import { clipboard, safeStorage, shell } from 'electron';
import {
  findLiveEligibleChannelsForDrop,
  isDropCampaignCategoryExcluded,
  refreshDropCampaignStatuses,
  type CollectibleCatalogItem,
} from '@kick-tracker/core';
import type { DesktopConfig } from '../shared/desktopConfig.js';
import type { DefaultBrowserInfo, DesktopStateSnapshot } from '../shared/ipc.js';
import {
  cookieVaultFileNameForAccount,
  kickPartitionForAccount,
  stateFileNameForAccount,
  type KickAccountId,
} from '../shared/kickAccounts.js';
import { createBrowserAuthBridge, type BrowserAuthBridge } from './browserAuthBridge.js';
import { NAMED_BROWSER_EXTENSIONS_URLS } from './namedBrowsers.js';
import { openUrlInNamedBrowser } from './openInBrowser.js';
import type { CollectiblesCache } from './collectiblesCache.js';
import { createCookieVault, type KickCookieVault } from './cookieVault.js';
import { createDesktopKeeperEngine, type DesktopKeeperEngine } from './desktopKeeper.js';
import { createFileStore, type DesktopFileStore } from './fileStore.js';
import { createKickWorkerManager, type KickWorkerManager } from './kickWorker.js';
import type { DesktopNotifier } from './notifier.js';

export interface KickAccountRuntimeOptions {
  accountId: KickAccountId;
  dataDir: string;
  preloadPath: string;
  initialConfig: DesktopConfig;
  notifier: DesktopNotifier;
  /** Collectible images are identical across accounts, so the cache is shared. */
  collectiblesCache: CollectiblesCache;
  appendWorkerLog: (line: string) => void;
  /**
   * Shared store for desktopConfig.json. Every account reads and writes the
   * same file, so they must also share one cache — two caches over one file
   * go stale the moment either account saves.
   */
  configStore: DesktopFileStore;
  /**
   * Name to put in front of this account's notifications, or null while only
   * one account runs and the prefix would just be noise.
   */
  notifyPrefix?: () => string | null;
  isAppQuitting: () => boolean;
  resolveExtensionDistPath: () => string;
  getBrowserInfo: () => DefaultBrowserInfo | undefined;
  openDashboard: () => void;
  publishSnapshot: (accountId: KickAccountId, snapshot: DesktopStateSnapshot) => void;
  /**
   * Wrap the store the engine writes through. The primary account uses this to
   * keep the Twitch block safe from Kick-side writes; other accounts don't.
   */
  wrapEngineStore?: (store: DesktopFileStore) => DesktopFileStore;
}

export interface KickAccountRuntime {
  readonly accountId: KickAccountId;
  readonly store: DesktopFileStore;
  readonly engineStore: DesktopFileStore;
  readonly engine: DesktopKeeperEngine;
  readonly worker: KickWorkerManager;
  readonly cookieVault: KickCookieVault;
  readonly authBridge: BrowserAuthBridge;
  runPollTick(): Promise<void>;
  runAccountSyncTick(options?: { skipAutoPoll?: boolean }): Promise<void>;
  runDropsScanTick(): Promise<void>;
  syncCollectiblesCacheInBackground(
    catalog: readonly CollectibleCatalogItem[] | undefined,
  ): Promise<void>;
  maybeSwitchForNewDrop(snapshot: DesktopStateSnapshot): void;
  /** Forget the cached "signed in" flag after the session is cleared. */
  forgetSavedSessionCookie(): void;
  destroy(): void;
}

/**
 * Everything one Kick account owns: its own Electron session partition, state
 * file, cookie vault, background player, keeper engine, sign-in bridge and
 * poll/sync ticks. Two runtimes farm in parallel without sharing anything but
 * the collectible image cache and the OS notifier.
 */
export function createKickAccountRuntime(
  options: KickAccountRuntimeOptions,
): KickAccountRuntime {
  const { accountId, collectiblesCache, notifier } = options;

  const accountStore = createFileStore(options.dataDir, stateFileNameForAccount(accountId));
  const store: DesktopFileStore = {
    getDataDir: accountStore.getDataDir,
    loadAppState: accountStore.loadAppState,
    updateAppState: accountStore.updateAppState,
    loadDesktopConfig: options.configStore.loadDesktopConfig,
    saveDesktopConfig: options.configStore.saveDesktopConfig,
  };
  const cookieVault = createCookieVault(
    options.dataDir,
    safeStorage,
    cookieVaultFileNameForAccount(accountId),
  );

  const tag = (line: string): void => options.appendWorkerLog(`[${accountId}] ${line}`);
  const publish = (snapshot: DesktopStateSnapshot): void =>
    options.publishSnapshot(accountId, snapshot);

  let engine: DesktopKeeperEngine | null = null;
  let lastKnownHasSessionCookie = false;
  let autoSyncFromLoginInFlight = false;
  let collectiblesCacheSyncInFlight = false;

  const worker = createKickWorkerManager({
    preloadPath: options.preloadPath,
    initialConfig: options.initialConfig,
    partition: kickPartitionForAccount(accountId),
    cookieVault,
    logDiagnostic: tag,
    onCookiesChanged: (summary) => {
      if (!engine) return;
      const activeEngine = engine;
      const wasInAppLogin = activeEngine.getRuntimeStatus().inAppLoginPending;
      const newlySignedIn =
        summary.hasSavedSessionCookie && (!lastKnownHasSessionCookie || wasInAppLogin);
      lastKnownHasSessionCookie = summary.hasSavedSessionCookie;

      void activeEngine
        .updateSavedCookieSummary(summary)
        .then(async (snap) => {
          publish(snap);
          if (newlySignedIn && !autoSyncFromLoginInFlight) {
            autoSyncFromLoginInFlight = true;
            try {
              options.openDashboard();
              await runAccountSyncTick();
              if (snap.appState.keeperConfig.enabled) {
                await runPollTick();
              }
            } finally {
              autoSyncFromLoginInFlight = false;
            }
          }
        })
        .catch(() => {});
    },
    notify: async (key, title, message) => {
      const prefix = options.notifyPrefix?.();
      await notifier.notifyOnce(
        `${accountId}:${key}`,
        prefix ? `${prefix} • ${title}` : title,
        message,
      );
    },
    onUserClosedPreview: () => {
      if (!engine) return;
      void engine
        .setKickWindowVisible(false)
        .then((snap) => publish(snap))
        .catch(() => {});
    },
    isAppQuitting: options.isAppQuitting,
  });

  const authBridge = createBrowserAuthBridge({
    openExternalUrl: (targetUrl) => shell.openExternal(targetUrl),
    openInBrowser: (browser, targetUrl) => openUrlInNamedBrowser(browser, targetUrl),
    getBrowserInfo: options.getBrowserInfo,
    onCookiesReceived: async (cookies) => {
      if (!engine) {
        return { ok: false, error: 'Engine not initialized yet.' };
      }
      const res = await engine.handleBrowserAuthCookies(cookies);
      publish(res.snapshot);
      options.openDashboard();
      if (res.ok) {
        const syncThenDrops = async (): Promise<void> => {
          await runAccountSyncTick();
          if (res.snapshot.appState.keeperConfig.enabled) {
            await runPollTick();
          }
        };
        void syncThenDrops().catch(() => {});
      }
      return res.ok
        ? { ok: true, ...(res.username ? { username: res.username } : {}) }
        : { ok: false, error: res.error };
    },
    onStatusChanged: (status) => {
      if (!engine) return;
      void engine
        .updateBrowserAuthStatus(status)
        .then((snap) => publish(snap))
        .catch(() => {});
    },
  });

  const engineStore = options.wrapEngineStore ? options.wrapEngineStore(store) : store;

  engine = createDesktopKeeperEngine({
    store: engineStore,
    actions: {
      ...worker.actions,
      startBrowserLogin: (opts) => authBridge.startLoginFlow(opts),
      copySignInHelp: async (what, browser) => {
        if (what === 'extension_folder') {
          const extPath = options.resolveExtensionDistPath();
          if (!existsSync(extPath)) {
            return { ok: false, error: `Extension folder not found at ${extPath}.` };
          }
          clipboard.writeText(extPath);
          return { ok: true, copied: extPath };
        }
        // A browser picked by name wins; otherwise use the default browser's own
        // page, falling back to Edge for one that can't run the extension (Firefox).
        if (browser && browser !== 'default') {
          const named = NAMED_BROWSER_EXTENSIONS_URLS[browser];
          clipboard.writeText(named);
          return { ok: true, copied: named };
        }
        const browserInfo = options.getBrowserInfo();
        const url =
          browserInfo?.supportsExtension === false || authBridge.getStatus().launchedVia === 'edge'
            ? 'edge://extensions'
            : (browserInfo?.extensionsUrl ?? 'chrome://extensions');
        clipboard.writeText(url);
        return { ok: true, copied: url };
      },
      cancelBrowserLogin: () => authBridge.cancelLoginFlow(),
      openExtensionFolder: async () => {
        const extPath = options.resolveExtensionDistPath();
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
          worker.getSessionFetch() ?? globalThis.fetch,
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
  const activeEngine = engine;

  function maybeSwitchForNewDrop(snapshot: DesktopStateSnapshot): void {
    if (
      !snapshot.appState.keeperConfig.enabled ||
      !snapshot.appState.keeperConfig.autoDropsEnabled ||
      snapshot.appState.keeperRuntime.playbackState === 'auth_blocked'
    ) {
      return;
    }
    const activeId = snapshot.status.activeDropCampaignId;
    const activeCamp = activeId
      ? snapshot.status.dropsCampaigns.find(
          (c) => c.id === activeId && c.status === 'active' && c.remainingMinutes > 0,
        )
      : undefined;
    if (!activeCamp) return;
    const currentSlug =
      snapshot.appState.keeperRuntime.activeChannelSlug?.trim().toLowerCase() ?? null;
    const eligibleNow = findLiveEligibleChannelsForDrop(
      activeCamp,
      snapshot.status.liveChannels,
      snapshot.appState.keeperConfig,
    );
    if (!currentSlug || !eligibleNow.some((ch) => ch.slug === currentSlug)) {
      void runPollTick().catch(() => {});
    }
  }

  async function runDropsScanTick(): Promise<void> {
    if (!worker.actions.fetchDropsCampaigns) return;
    const campaigns = await worker.actions.fetchDropsCampaigns();
    const snapshot = await activeEngine.updateDropsCampaigns(campaigns);
    publish(snapshot);
    maybeSwitchForNewDrop(snapshot);
  }

  async function syncCollectiblesCacheInBackground(
    catalog: readonly CollectibleCatalogItem[] | undefined,
  ): Promise<void> {
    if (collectiblesCacheSyncInFlight || !catalog || catalog.length === 0) return;
    collectiblesCacheSyncInFlight = true;
    try {
      const res = await collectiblesCache.syncCatalogImages(
        catalog,
        worker.getSessionFetch() ?? globalThis.fetch,
      );
      const snap = await activeEngine.updateCollectiblesCacheResult({
        cachedMap: res.cachedMap,
        totalWithImages: res.totalWithImages,
        cachedCount: res.cachedCount,
      });
      publish(snap);
    } catch {
      // Non-fatal background image cache error
    } finally {
      collectiblesCacheSyncInFlight = false;
    }
  }

  async function runAccountSyncTick(options?: { skipAutoPoll?: boolean }): Promise<void> {
    if (worker.actions.syncAccountAndInventory) {
      const snapshot = await activeEngine.syncAccountAndInventory();
      publish(snapshot);
      void syncCollectiblesCacheInBackground(snapshot.appState.collectiblesCatalog);
      if (!options?.skipAutoPoll) {
        maybeSwitchForNewDrop(snapshot);
      }
      if (snapshot.status.accountSync?.authenticated) {
        return;
      }
    }
    await runDropsScanTick();
  }

  async function runPollTick(): Promise<void> {
    const nowMs = Date.now();
    const state = await store.loadAppState();
    const runtime = activeEngine.getRuntimeStatus();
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
        ? await worker.fetchChannelLiveMapForState(state, runtime.liveChannels, targetDrops)
        : {};
    const snapshot = await activeEngine.runPollCycle(liveMap, nowMs);
    publish(snapshot);
  }

  return {
    accountId,
    store,
    engineStore,
    engine: activeEngine,
    worker,
    cookieVault,
    authBridge,
    runPollTick,
    runAccountSyncTick,
    runDropsScanTick,
    syncCollectiblesCacheInBackground,
    maybeSwitchForNewDrop,
    forgetSavedSessionCookie(): void {
      lastKnownHasSessionCookie = false;
    },
    destroy(): void {
      authBridge.destroy();
      worker.destroy();
    },
  };
}
