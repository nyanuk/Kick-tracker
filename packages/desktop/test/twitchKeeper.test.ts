import { describe, expect, it, vi } from 'vitest';
import {
  createDefaultAppState,
  createDefaultTwitchState,
  type AppState,
  type BadgeWatchQuest,
} from '@kick-tracker/core';
import { createDefaultDesktopConfig } from '../src/shared/desktopConfig.js';
import { createDefaultRuntimeStatus, isTwitchRendererAction } from '../src/shared/ipc.js';
import type { DesktopFileStore } from '../src/main/fileStore.js';
import {
  createTwitchKeeper,
  createTwitchPreservingStore,
  extractTwitchChannelPointsBalance,
  isTwitchLoggedOutPayload,
  sanitizeTwitchConfigPatch,
  TWITCH_AUTH_BLOCKED_ERROR,
  TWITCH_BONUS_CHEST_POINTS,
  TWITCH_INVENTORY_FALLBACK_MS,
  TWITCH_SCAN_DWELL_MS,
  type TwitchKeeperWorker,
} from '../src/main/twitchKeeper.js';

const NOW = Date.parse('2026-12-02T12:00:00.000Z');

function createMemoryStore(initial: AppState = createDefaultAppState()): DesktopFileStore & { peek(): AppState } {
  let state = structuredClone(initial);
  let desktopConfig = createDefaultDesktopConfig();
  return {
    getDataDir: () => 'mem',
    loadAppState: async () => structuredClone(state),
    updateAppState: async (mutator) => {
      state = mutator(structuredClone(state));
      return structuredClone(state);
    },
    loadDesktopConfig: async () => structuredClone(desktopConfig),
    saveDesktopConfig: async (c) => {
      desktopConfig = c;
      return c;
    },
    peek: () => structuredClone(state),
  };
}

function createFakeWorker() {
  let url: string | null = null;
  let hasCookie = true;
  let inventoryRedirectUrl: string | null = null;
  const calls = {
    navigate: [] as string[],
    stop: 0,
    commands: [] as unknown[],
    prefs: [] as unknown[],
  };
  const worker: TwitchKeeperWorker = {
    getCurrentUrl: () => url,
    isWindowVisible: () => false,
    isLoginPending: () => false,
    hasAuthCookie: async () => hasCookie,
    openInAppLogin: async () => ({}),
    importAuthTokenCookie: async (raw) => (raw ? { ok: true } : { ok: false, error: 'empty' }),
    clearSession: async () => {},
    navigateToChannel: async (slug) => {
      url = `https://www.twitch.tv/${slug}`;
      calls.navigate.push(url);
      return { ok: true };
    },
    navigateToDropsInventory: async () => {
      calls.navigate.push('https://www.twitch.tv/drops/inventory');
      url = inventoryRedirectUrl ?? 'https://www.twitch.tv/drops/inventory';
      return { ok: true };
    },
    navigateToDropsCampaigns: async () => {
      url = 'https://www.twitch.tv/drops/campaigns';
      calls.navigate.push(url);
      return { ok: true };
    },
    navigateToUrl: async (u) => {
      url = u;
      calls.navigate.push(u);
      return { ok: true };
    },
    toggleWindow: async (visible) => ({ visible: Boolean(visible) }),
    syncWorkerPrefs: (p) => {
      calls.prefs.push(p);
    },
    sendCommand: (c) => {
      calls.commands.push(c);
    },
    stop: () => {
      calls.stop += 1;
      url = null;
    },
  };
  return {
    worker,
    calls,
    setUrl: (u: string | null) => (url = u),
    setHasCookie: (v: boolean) => (hasCookie = v),
    setInventoryRedirect: (u: string | null) => (inventoryRedirectUrl = u),
  };
}

interface FakeTimer {
  fn: () => void;
  ms: number;
  cancelled: boolean;
}

function setup(initial?: AppState, badgeWatchQuests: readonly BadgeWatchQuest[] = []) {
  const store = createMemoryStore(initial);
  const fake = createFakeWorker();
  let clock = NOW;
  const notify = vi.fn(async () => {});
  const timers: FakeTimer[] = [];
  const keeper = createTwitchKeeper({
    store,
    worker: fake.worker,
    now: () => clock,
    badgeWatchQuests,
    notify,
    // Timers are captured, never auto-fired; tests run them explicitly.
    setTimer: (fn, ms) => {
      const timer: FakeTimer = { fn, ms, cancelled: false };
      timers.push(timer);
      return timer;
    },
    clearTimer: (handle) => {
      if (handle) (handle as FakeTimer).cancelled = true;
    },
  });
  return {
    store,
    keeper,
    notify,
    timers,
    /** Fire every pending (uncancelled) timer scheduled for exactly `ms`. */
    fireTimers: (ms: number) => {
      for (const timer of timers.filter((t) => !t.cancelled && t.ms === ms)) {
        timer.cancelled = true;
        timer.fn();
      }
    },
    ...fake,
    advance: (ms: number) => {
      clock += ms;
    },
    nowIso: () => new Date(clock).toISOString(),
  };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
}

function liveUserPayload(login: string, isLive: boolean) {
  return {
    data: {
      user: {
        login,
        displayName: login.toUpperCase(),
        stream: isLive
          ? { id: 's1', title: 'Live!', viewersCount: 42, game: { displayName: 'Rust', slug: 'rust' } }
          : null,
      },
    },
  };
}

const CAMPAIGN_PAYLOAD = {
  data: {
    currentUser: {
      login: 'viewer_one',
      inventory: {
        dropCampaignsInProgress: [
          {
            id: 'camp-1',
            name: 'Rust Drops',
            status: 'ACTIVE',
            startAt: '2026-12-01T00:00:00Z',
            endAt: '2026-12-10T00:00:00Z',
            game: { displayName: 'Rust', slug: 'rust' },
            allow: { isEnabled: true, channels: [{ login: 'alpha' }] },
            timeBasedDrops: [
              {
                id: 'drop-1',
                name: 'Hat',
                requiredMinutesWatched: 60,
                benefitEdges: [{ benefit: { name: 'Rust Hat' } }],
                self: { currentMinutesWatched: 10, isClaimed: false },
              },
            ],
          },
        ],
      },
    },
  },
};

describe('sanitizeTwitchConfigPatch', () => {
  it('keeps valid fields and normalizes lists', () => {
    expect(
      sanitizeTwitchConfigPatch({
        enabled: true,
        priorityChannels: [' Alpha ', 'alpha', 'bad slug', 42, 'beta_2'],
        dropsExcludedCampaignIds: [' a ', '', 'a'],
        dropsPinnedCampaignId: '  ',
        pollIntervalSeconds: 5,
        tabMute: 'yes',
        unknown: 1,
      }),
    ).toEqual({
      enabled: true,
      priorityChannels: ['alpha', 'beta_2'],
      dropsExcludedCampaignIds: ['a'],
      dropsPinnedCampaignId: null,
      pollIntervalSeconds: 30,
    });
    expect(sanitizeTwitchConfigPatch(null)).toEqual({});
  });
});

describe('extractTwitchChannelPointsBalance', () => {
  it('finds communityPoints.balance anywhere in a GQL payload', () => {
    expect(
      extractTwitchChannelPointsBalance([{ data: { community: { channel: { self: { communityPoints: { balance: 1234 } } } } } }]),
    ).toBe(1234);
    expect(extractTwitchChannelPointsBalance({ data: {} })).toBeNull();
  });
});

describe('isTwitchRendererAction', () => {
  it('distinguishes Twitch actions from Kick actions', () => {
    expect(isTwitchRendererAction({ type: 'TWITCH_START' })).toBe(true);
    expect(isTwitchRendererAction({ type: 'TWITCH_IMPORT_COOKIE', cookieValue: 'x' })).toBe(true);
    expect(isTwitchRendererAction({ type: 'KEEPER_START' })).toBe(false);
  });
});

describe('createTwitchPreservingStore', () => {
  it('keeps the Twitch block when the engine persists stale state', async () => {
    const base = createMemoryStore();
    const engineStore = createTwitchPreservingStore(base);
    const stale = await engineStore.loadAppState();

    const twitch = createDefaultTwitchState();
    twitch.config.enabled = true;
    await base.updateAppState((prev) => ({ ...prev, twitch }));

    await engineStore.updateAppState(() => ({ ...stale, xpSamples: [] }));
    expect(base.peek().twitch?.config.enabled).toBe(true);
  });

  it('lets state imports replace the Twitch block', async () => {
    const base = createMemoryStore();
    const engineStore = createTwitchPreservingStore(base);
    const imported = createDefaultTwitchState();
    imported.config.priorityChannels = ['imported'];
    await engineStore.withTwitchWrites(() =>
      engineStore.updateAppState((prev) => ({ ...prev, twitch: imported })),
    );
    expect(base.peek().twitch?.config.priorityChannels).toEqual(['imported']);

    // Outside an import, a stale engine write with a different block is ignored.
    await engineStore.updateAppState((prev) => ({ ...prev, twitch: createDefaultTwitchState() }));
    expect(base.peek().twitch?.config.priorityChannels).toEqual(['imported']);
  });

  it('does not add a Twitch block that was never created', async () => {
    const base = createMemoryStore();
    const engineStore = createTwitchPreservingStore(base);
    await engineStore.updateAppState((prev) => ({ ...prev, twitch: createDefaultTwitchState() }));
    expect(base.peek().twitch).toBeUndefined();
  });
});

describe('createTwitchKeeper', () => {
  it('initializes a default Twitch state without persisting it', async () => {
    const t = setup();
    await t.keeper.init();
    expect(t.keeper.isEnabled()).toBe(false);
    expect(t.store.peek().twitch).toBeUndefined();
    const status = t.keeper.getRuntimeStatus();
    expect(status).toMatchObject({
      hasSavedSessionCookie: true,
      inAppLoginPending: false,
      isWindowVisible: false,
      activeSession: null,
      dropsCampaigns: [],
      activeDropCampaignId: null,
      dropsLastScannedAt: null,
    });
    expect(t.calls.prefs).toHaveLength(1);
  });

  it('starts, switches to a live priority channel and credits heartbeats', async () => {
    const t = setup();
    await t.keeper.init();
    await t.keeper.handleGqlTap({ payload: liveUserPayload('alpha', true), capturedAt: t.nowIso() });
    expect(t.keeper.getRuntimeStatus().liveChannels.alpha?.isLive).toBe(true);

    await t.keeper.handleAction({ type: 'TWITCH_UPDATE_CONFIG', patch: { priorityChannels: ['Alpha'] } });
    const res = await t.keeper.handleAction({ type: 'TWITCH_START' });
    expect(res.ok).toBe(true);
    await settle();

    expect(t.calls.navigate).toEqual(['https://www.twitch.tv/alpha']);
    let saved = t.store.peek().twitch!;
    expect(saved.config.enabled).toBe(true);
    expect(saved.runtime.activeChannelSlug).toBe('alpha');
    expect(saved.runtime.healthLog.map((e) => e.event)).toEqual(['started', 'switched_priority']);

    const hb = (at: number, isPlaying = true) => ({
      url: 'https://www.twitch.tv/alpha',
      isPlaying,
      isPaused: !isPlaying,
      isMuted: true,
      at: new Date(at).toISOString(),
    });
    await t.keeper.handleHeartbeat(hb(NOW));
    await t.keeper.handleHeartbeat(hb(NOW + 15_000));
    await t.keeper.handleHeartbeat(hb(NOW + 75_000)); // gap capped at 30s
    await t.keeper.handleHeartbeat(hb(NOW + 90_000, false));

    saved = t.store.peek().twitch!;
    expect(saved.channelStats.alpha.totalWatchSeconds).toBe(45);
    expect(saved.channelStats.alpha.sessionsCount).toBe(1);
    expect(saved.runtime.playbackState).toBe('paused');

    t.advance(120_000);
    const session = t.keeper.getRuntimeStatus().activeSession!;
    expect(session.startedAtIso).toBe(new Date(NOW).toISOString());
    expect(session.uptimeSeconds).toBe(120);
    expect(session.watchMinutesGained).toBe(0);
  });

  it('does not credit heartbeats from a different channel or while stopped', async () => {
    const t = setup();
    await t.keeper.init();
    const hb = { url: 'https://www.twitch.tv/alpha', isPlaying: true, isPaused: false, isMuted: true };
    await t.keeper.handleHeartbeat({ ...hb, at: new Date(NOW).toISOString() });
    await t.keeper.handleHeartbeat({ ...hb, at: new Date(NOW + 15_000).toISOString() });
    expect(t.store.peek().twitch).toBeUndefined();
  });

  it('ingests drops campaigns from the inventory page', async () => {
    const t = setup();
    await t.keeper.init();
    t.setUrl('https://www.twitch.tv/drops/inventory');
    await t.keeper.handleGqlTap({ payload: CAMPAIGN_PAYLOAD, capturedAt: t.nowIso() });

    const status = t.keeper.getRuntimeStatus();
    expect(status.dropsCampaigns).toHaveLength(1);
    expect(status.dropsCampaigns[0]).toMatchObject({ id: 'camp-1', categorySlug: 'rust', progressMinutes: 10 });
    expect(status.dropsLastScannedAt).toBe(t.nowIso());
    expect(t.store.peek().twitch?.runtime.username).toBe('viewer_one');

    // A later partial capture without per-drop progress keeps the known progress.
    t.setUrl('https://www.twitch.tv/alpha');
    const partial = structuredClone(CAMPAIGN_PAYLOAD);
    delete (partial.data.currentUser.inventory.dropCampaignsInProgress[0].timeBasedDrops[0] as { self?: unknown }).self;
    await t.keeper.handleGqlTap({ payload: partial, capturedAt: t.nowIso() });
    expect(t.keeper.getRuntimeStatus().dropsCampaigns[0].progressMinutes).toBe(10);
  });

  it('targets a live eligible channel for the active drop campaign', async () => {
    const t = setup();
    await t.keeper.init();
    t.setUrl('https://www.twitch.tv/drops/inventory');
    await t.keeper.handleGqlTap({ payload: CAMPAIGN_PAYLOAD, capturedAt: t.nowIso() });
    await t.keeper.handleGqlTap({ payload: liveUserPayload('alpha', true), capturedAt: t.nowIso() });
    await t.keeper.handleAction({ type: 'TWITCH_UPDATE_CONFIG', patch: { autoDropsEnabled: true } });
    await t.keeper.handleAction({ type: 'TWITCH_START' });
    await settle();

    expect(t.calls.navigate.at(-1)).toBe('https://www.twitch.tv/alpha');
    expect(t.keeper.getRuntimeStatus().activeDropCampaignId).toBe('camp-1');
    expect(t.store.peek().twitch?.runtime.healthLog.at(-1)?.event).toBe('switched_drop_campaign');
  });

  it('scans the drops inventory when auto drops is on and no scan happened yet', async () => {
    const t = setup();
    await t.keeper.init();
    await t.keeper.handleAction({ type: 'TWITCH_UPDATE_CONFIG', patch: { autoDropsEnabled: true } });
    await t.keeper.handleAction({ type: 'TWITCH_START' });
    await settle();
    expect(t.calls.navigate).toEqual(['https://www.twitch.tv/drops/inventory']);
    expect(t.store.peek().twitch?.dropsLastScannedAt).toBe(t.nowIso());
  });

  it('counts Channel Points bonus claims and claimed drops', async () => {
    const t = setup();
    await t.keeper.init();
    await t.keeper.handleAction({ type: 'TWITCH_START' });
    await settle();

    await t.keeper.handlePointsClaimed({ channelSlug: 'alpha', at: t.nowIso() });
    await t.keeper.handleDropClaimed({ rewardName: 'Rust Hat', at: t.nowIso() });

    const saved = t.store.peek().twitch!;
    expect(saved.runtime.channelPointsClaimedCount).toBe(1);
    expect(saved.runtime.dropsClaimedCount).toBe(1);
    const session = t.keeper.getRuntimeStatus().activeSession!;
    expect(session.channelPointsGained).toBe(TWITCH_BONUS_CHEST_POINTS);
    expect(session.dropsClaimedGained).toBe(1);
    expect(session.recentGains[0]).toContain('Rust Hat');
    expect(t.notify).toHaveBeenCalledTimes(1);
  });

  it('tracks Channel Points balance growth on the current channel', async () => {
    const t = setup();
    await t.keeper.init();
    await t.keeper.handleAction({ type: 'TWITCH_START' });
    t.setUrl('https://www.twitch.tv/alpha');
    const balance = (n: number) => ({ data: { community: { channel: { self: { communityPoints: { balance: n } } } } } });
    await t.keeper.handleGqlTap({ payload: balance(1000), capturedAt: t.nowIso() });
    await t.keeper.handleGqlTap({ payload: balance(1010), capturedAt: t.nowIso() });
    expect(t.keeper.getRuntimeStatus().activeSession?.channelPointsGained).toBe(10);
  });

  it('stops the worker and session on TWITCH_STOP', async () => {
    const t = setup();
    await t.keeper.init();
    await t.keeper.handleAction({ type: 'TWITCH_START' });
    await t.keeper.handleAction({ type: 'TWITCH_STOP' });
    expect(t.calls.stop).toBe(1);
    expect(t.keeper.isEnabled()).toBe(false);
    expect(t.keeper.getRuntimeStatus().activeSession).toBeNull();
    expect(t.store.peek().twitch?.runtime.healthLog.at(-1)?.event).toBe('stopped');
  });

  it('routes cookie import errors back to the caller', async () => {
    const t = setup();
    await t.keeper.init();
    await expect(t.keeper.handleAction({ type: 'TWITCH_IMPORT_COOKIE', cookieValue: '' })).resolves.toEqual({
      ok: false,
      error: 'empty',
    });
  });

  it('attaches authoritative Twitch state and status to engine snapshots', async () => {
    const t = setup();
    await t.keeper.init();
    await t.keeper.handleAction({ type: 'TWITCH_UPDATE_CONFIG', patch: { priorityChannels: ['alpha'] } });
    const staleAppState = createDefaultAppState();
    staleAppState.twitch = createDefaultTwitchState();
    const snap = t.keeper.attachStatus({
      appState: staleAppState,
      desktopConfig: createDefaultDesktopConfig(),
      status: createDefaultRuntimeStatus(),
    });
    expect(snap.appState.twitch?.config.priorityChannels).toEqual(['alpha']);
    expect(snap.status.twitch).toBeDefined();
    expect(snap.status.twitch?.hasSavedSessionCookie).toBe(true);
  });
});

describe('Twitch keeper daily badge watch', () => {
  const QUEST: BadgeWatchQuest = {
    id: 'pokemon',
    name: 'Pokémon badges',
    startsAt: '2026-12-01T00:00:00.000Z',
    endsAt: '2026-12-31T00:00:00.000Z',
    dailyMinutes: 20,
    categories: ['Just Chatting', 'Pokémon GO'],
  };
  const chatting = (login: string, viewers: number) => ({
    data: {
      user: {
        login,
        displayName: login,
        stream: {
          id: login,
          title: 'hi',
          viewersCount: viewers,
          game: { displayName: 'Just Chatting', slug: 'just-chatting' },
        },
      },
    },
  });
  const hb = (slug: string, at: number) => ({
    url: `https://www.twitch.tv/${slug}`,
    isPlaying: true,
    isPaused: false,
    isMuted: true,
    at: new Date(at).toISOString(),
  });

  it('finds a Just Chatting stream, watches it 30 minutes, then returns to drops', async () => {
    const t = setup(undefined, [QUEST]);
    await t.keeper.init();
    t.setUrl('https://www.twitch.tv/drops/inventory');
    await t.keeper.handleGqlTap({ payload: CAMPAIGN_PAYLOAD, capturedAt: t.nowIso() });
    await t.keeper.handleGqlTap({ payload: liveUserPayload('alpha', true), capturedAt: t.nowIso() });
    await t.keeper.handleAction({ type: 'TWITCH_UPDATE_CONFIG', patch: { autoDropsEnabled: true } });
    await t.keeper.handleAction({ type: 'TWITCH_START' });
    await settle();
    // No badge-category stream known yet: open the Just Chatting directory.
    expect(t.calls.navigate.at(-1)).toBe('https://www.twitch.tv/directory/category/just-chatting');

    await t.keeper.handleGqlTap({ payload: chatting('small', 5), capturedAt: t.nowIso() });
    await t.keeper.handleGqlTap({ payload: chatting('big', 900), capturedAt: t.nowIso() });
    t.fireTimers(TWITCH_SCAN_DWELL_MS);
    await settle();
    expect(t.calls.navigate.at(-1)).toBe('https://www.twitch.tv/big');
    expect(t.keeper.getRuntimeStatus().badgeWatch).toMatchObject({
      enabled: true,
      secondsToday: 0,
      targetSeconds: 1800,
    });

    let at = NOW;
    for (let i = 0; i <= 61; i++) {
      await t.keeper.handleHeartbeat(hb('big', at));
      at += 30_000;
    }
    t.advance(31 * 60_000);
    expect(t.store.peek().twitch?.badgeWatch?.seconds).toBeGreaterThanOrEqual(1800);
    expect(t.keeper.getRuntimeStatus().badgeWatch?.secondsToday).toBeGreaterThanOrEqual(1800);

    // Done for today: after the regular drops rescan, back to the drop campaign channel.
    await t.keeper.runPollTick();
    expect(t.calls.navigate.at(-1)).toBe('https://www.twitch.tv/drops/inventory');
    await t.keeper.handleGqlTap({ payload: CAMPAIGN_PAYLOAD, capturedAt: t.nowIso() });
    t.fireTimers(TWITCH_SCAN_DWELL_MS);
    await settle();
    expect(t.calls.navigate.at(-1)).toBe('https://www.twitch.tv/alpha');
  });

  it('does not count other categories and can be turned off', async () => {
    const t = setup(undefined, [QUEST]);
    await t.keeper.init();
    await t.keeper.handleGqlTap({ payload: liveUserPayload('alpha', true), capturedAt: t.nowIso() });
    await t.keeper.handleAction({
      type: 'TWITCH_UPDATE_CONFIG',
      patch: { priorityChannels: ['alpha'], badgeWatchEnabled: false },
    });
    await t.keeper.handleAction({ type: 'TWITCH_START' });
    await settle();
    expect(t.calls.navigate.at(-1)).toBe('https://www.twitch.tv/alpha');
    await t.keeper.handleHeartbeat(hb('alpha', NOW));
    await t.keeper.handleHeartbeat(hb('alpha', NOW + 30_000));
    expect(t.store.peek().twitch?.badgeWatch ?? null).toBeNull();
    expect(t.keeper.getRuntimeStatus().badgeWatch?.enabled).toBe(false);
  });
});

describe('isTwitchLoggedOutPayload', () => {
  it('flags an explicit top-level currentUser: null in an error-free response', () => {
    expect(isTwitchLoggedOutPayload({ data: { currentUser: null } })).toBe(true);
    expect(isTwitchLoggedOutPayload([{ data: { user: {} } }, { data: { currentUser: null } }])).toBe(true);
  });

  it('ignores signed-in, errored, nested or unrelated responses', () => {
    expect(isTwitchLoggedOutPayload({ data: { currentUser: { login: 'me' } } })).toBe(false);
    expect(
      isTwitchLoggedOutPayload({ errors: [{ message: 'failed integrity check' }], data: { currentUser: null } }),
    ).toBe(false);
    expect(isTwitchLoggedOutPayload({ data: { channel: { currentUser: null } } })).toBe(false);
    expect(isTwitchLoggedOutPayload({ data: {} })).toBe(false);
    expect(isTwitchLoggedOutPayload(null)).toBe(false);
  });
});

describe('Twitch keeper auth expiry', () => {
  const hb = (at: number) => ({
    url: 'https://www.twitch.tv/alpha',
    isPlaying: true,
    isPaused: false,
    isMuted: true,
    at: new Date(at).toISOString(),
  });

  async function startWatchingAlpha(t: ReturnType<typeof setup>): Promise<void> {
    await t.keeper.init();
    await t.keeper.handleGqlTap({ payload: liveUserPayload('alpha', true), capturedAt: t.nowIso() });
    await t.keeper.handleAction({ type: 'TWITCH_UPDATE_CONFIG', patch: { priorityChannels: ['alpha'] } });
    await t.keeper.handleAction({ type: 'TWITCH_START' });
    await settle();
  }

  it('marks auth_blocked when a drops scan finds no session cookie, then recovers on sign-in', async () => {
    const t = setup();
    await t.keeper.init();
    await t.keeper.handleAction({ type: 'TWITCH_START' });
    await settle();
    t.setHasCookie(false);

    const res = await t.keeper.handleAction({ type: 'TWITCH_SCAN_DROPS_NOW' });
    expect(res).toEqual({ ok: false, error: TWITCH_AUTH_BLOCKED_ERROR });
    let saved = t.store.peek().twitch!;
    expect(saved.runtime.playbackState).toBe('auth_blocked');
    expect(saved.runtime.healthLog.at(-1)?.event).toBe('auth_blocked');
    expect(t.keeper.getRuntimeStatus().hasSavedSessionCookie).toBe(false);
    expect(t.notify).toHaveBeenCalledWith(expect.stringContaining('twitch-auth-blocked'), 'Twitch sign-in needed', expect.any(String));
    // No campaigns-directory fallback while signed out.
    expect(t.timers.some((tm) => tm.ms === TWITCH_INVENTORY_FALLBACK_MS)).toBe(false);

    // While blocked, poll ticks don't navigate anywhere.
    const navCount = t.calls.navigate.length;
    t.advance(TWITCH_SCAN_DWELL_MS + 1);
    await t.keeper.runPollTick();
    expect(t.calls.navigate).toHaveLength(navCount);

    t.setHasCookie(true);
    await t.keeper.handleLoginDetected();
    await settle();
    saved = t.store.peek().twitch!;
    expect(saved.runtime.playbackState).not.toBe('auth_blocked');
    expect(saved.runtime.healthLog.map((e) => e.event)).toContain('account_synced');
    expect(t.keeper.getRuntimeStatus().hasSavedSessionCookie).toBe(true);
  });

  it('marks auth_blocked when the inventory bounces to the login page', async () => {
    const t = setup();
    await t.keeper.init();
    t.setInventoryRedirect('https://www.twitch.tv/login?redirect=drops');
    const res = await t.keeper.handleAction({ type: 'TWITCH_SCAN_DROPS_NOW' });
    expect(res.ok).toBe(false);
    expect(t.store.peek().twitch?.runtime.playbackState).toBe('auth_blocked');
  });

  it('blocks on a GQL currentUser: null while holding a cookie and clears on a viewer login', async () => {
    const t = setup();
    await startWatchingAlpha(t);
    await t.keeper.handleGqlTap({ payload: { data: { currentUser: null } }, capturedAt: t.nowIso() });
    expect(t.store.peek().twitch?.runtime.playbackState).toBe('auth_blocked');

    // Heartbeats while blocked are neither credited nor allowed to overwrite the state.
    await t.keeper.handleHeartbeat(hb(NOW));
    await t.keeper.handleHeartbeat(hb(NOW + 15_000));
    let saved = t.store.peek().twitch!;
    expect(saved.channelStats.alpha?.totalWatchSeconds ?? 0).toBe(0);
    expect(saved.runtime.playbackState).toBe('auth_blocked');

    await t.keeper.handleGqlTap({ payload: { data: { currentUser: { login: 'viewer_one' } } }, capturedAt: t.nowIso() });
    saved = t.store.peek().twitch!;
    expect(saved.runtime.playbackState).toBe('idle');
    expect(saved.runtime.healthLog.at(-1)?.event).toBe('account_synced');
  });

  it('ignores currentUser: null when the user never signed in', async () => {
    const t = setup();
    t.setHasCookie(false);
    await startWatchingAlpha(t);
    await t.keeper.handleGqlTap({ payload: { data: { currentUser: null } }, capturedAt: t.nowIso() });
    expect(t.store.peek().twitch?.runtime.playbackState).not.toBe('auth_blocked');
  });

  it('blocks when the auth cookie disappears and clears when it returns', async () => {
    const t = setup();
    await startWatchingAlpha(t);
    t.keeper.handleAuthCookieChanged(false);
    await settle();
    expect(t.store.peek().twitch?.runtime.playbackState).toBe('auth_blocked');

    t.keeper.handleAuthCookieChanged(true);
    await settle();
    expect(t.store.peek().twitch?.runtime.playbackState).toBe('idle');
  });

  it('does not raise the sign-in prompt for a deliberate Clear Session', async () => {
    const t = setup();
    await startWatchingAlpha(t);
    t.worker.clearSession = async () => {
      t.keeper.handleAuthCookieChanged(false);
    };
    await t.keeper.handleAction({ type: 'TWITCH_CLEAR_SESSION' });
    await settle();
    const saved = t.store.peek().twitch!;
    expect(saved.runtime.playbackState).not.toBe('auth_blocked');
    expect(saved.runtime.username).toBeNull();
    expect(t.keeper.getRuntimeStatus().hasSavedSessionCookie).toBe(false);
  });

  it('keeps auth_blocked across TWITCH_STOP and refuses Claim Ready while blocked', async () => {
    const t = setup();
    await startWatchingAlpha(t);
    t.keeper.handleAuthCookieChanged(false);
    await settle();
    await expect(t.keeper.handleAction({ type: 'TWITCH_CLAIM_READY_NOW' })).resolves.toEqual({
      ok: false,
      error: TWITCH_AUTH_BLOCKED_ERROR,
    });
    await t.keeper.handleAction({ type: 'TWITCH_STOP' });
    expect(t.store.peek().twitch?.runtime.playbackState).toBe('auth_blocked');
  });

  it('detects a session that expired while the app was closed', async () => {
    const initial = createDefaultAppState();
    const twitch = createDefaultTwitchState();
    twitch.config.enabled = true;
    twitch.runtime.username = 'viewer_one';
    initial.twitch = twitch;
    const t = setup(initial);
    t.setHasCookie(false);
    await t.keeper.init();
    expect(t.store.peek().twitch?.runtime.playbackState).toBe('auth_blocked');
  });

  it('clears a persisted auth_blocked at startup when a cookie is present', async () => {
    const initial = createDefaultAppState();
    const twitch = createDefaultTwitchState();
    twitch.runtime.playbackState = 'auth_blocked';
    initial.twitch = twitch;
    const t = setup(initial);
    await t.keeper.init();
    expect(t.store.peek().twitch?.runtime.playbackState).toBe('idle');
  });

  it('uses a stable 6-hour key for Twitch sign-in notifications and suppresses them while login is pending', async () => {
    const t = setup();
    await startWatchingAlpha(t);

    t.keeper.handleAuthCookieChanged(false);
    await settle();
    t.keeper.handleAuthCookieChanged(true);
    await settle();
    t.keeper.handleAuthCookieChanged(false);
    await settle();

    expect(t.notify).toHaveBeenCalledTimes(2);
    const notifyCalls = t.notify.mock.calls as unknown as Array<[string, string, string]>;
    expect(notifyCalls[0]?.[0]).toBe(notifyCalls[1]?.[0]);

    // While the in-app login window is open, auth-cookie removal does not block or notify.
    t.keeper.handleAuthCookieChanged(true);
    await settle();
    t.notify.mockClear();
    t.worker.isLoginPending = () => true;
    t.keeper.handleAuthCookieChanged(false);
    await settle();
    expect(t.notify).not.toHaveBeenCalled();
  });
});

describe('Twitch keeper drops campaigns fallback', () => {
  it('falls back to /drops/campaigns when the inventory shows no active campaign', async () => {
    const t = setup();
    await t.keeper.init();
    const res = await t.keeper.handleAction({ type: 'TWITCH_SCAN_DROPS_NOW' });
    expect(res.ok).toBe(true);
    expect(t.calls.navigate).toEqual(['https://www.twitch.tv/drops/inventory']);

    t.fireTimers(TWITCH_INVENTORY_FALLBACK_MS);
    await settle();
    expect(t.calls.navigate).toEqual([
      'https://www.twitch.tv/drops/inventory',
      'https://www.twitch.tv/drops/campaigns',
    ]);

    // Campaigns captured on the directory page are ingested and stamp the scan.
    t.advance(5_000);
    await t.keeper.handleGqlTap({ payload: CAMPAIGN_PAYLOAD, capturedAt: t.nowIso() });
    expect(t.keeper.getRuntimeStatus().dropsCampaigns.map((c) => c.id)).toEqual(['camp-1']);
    expect(t.keeper.getRuntimeStatus().dropsLastScannedAt).toBe(t.nowIso());
  });

  it('stays on the inventory when it already lists an active campaign', async () => {
    const t = setup();
    await t.keeper.init();
    await t.keeper.handleAction({ type: 'TWITCH_SCAN_DROPS_NOW' });
    await t.keeper.handleGqlTap({ payload: CAMPAIGN_PAYLOAD, capturedAt: t.nowIso() });

    t.fireTimers(TWITCH_INVENTORY_FALLBACK_MS);
    await settle();
    expect(t.calls.navigate).toEqual(['https://www.twitch.tv/drops/inventory']);
  });

  it('skips the fallback once the worker has left the drops pages', async () => {
    const t = setup();
    await t.keeper.init();
    await t.keeper.handleAction({ type: 'TWITCH_SCAN_DROPS_NOW' });
    t.setUrl('https://www.twitch.tv/alpha');
    t.fireTimers(TWITCH_INVENTORY_FALLBACK_MS);
    await settle();
    expect(t.calls.navigate).not.toContain('https://www.twitch.tv/drops/campaigns');
  });
});
