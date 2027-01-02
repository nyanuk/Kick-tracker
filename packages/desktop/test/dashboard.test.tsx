import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  computeRewardAnalytics,
  createDefaultAppState,
  projectMultiLevelEta,
  RARITY_META,
  RARITY_ORDER,
  type AppState,
  type RewardUnpackRecord,
  createDefaultAutoChatState,
} from '@kick-tracker/core';
import { createDefaultDesktopConfig, type DesktopConfig } from '../src/shared/desktopConfig.js';
import { createDefaultRuntimeStatus, type DesktopStateSnapshot } from '../src/shared/ipc.js';
import { KICK_THEME } from '../src/renderer/theme.js';
import { deriveWorkerStatusPill, WORKER_MODE_OPTIONS } from '../src/renderer/desktopView.js';
import { DashboardApp } from '../src/renderer/DashboardApp.js';
import { OverviewTab, buildDailyWatchHistory } from '../src/renderer/tabs/OverviewTab.js';
import {
  RewardsTab,
  filterRewardRecords,
  sanitizeRewardEditPatch,
  validateManualRewardInput,
} from '../src/renderer/tabs/RewardsTab.js';
import {
  ChannelsTab,
  addChannelToList,
  cleanChannelSlug,
  moveChannelInList,
  removeChannelFromList,
} from '../src/renderer/tabs/ChannelsTab.js';
import { SettingsTab } from '../src/renderer/tabs/SettingsTab.js';

const NOW_MS = Date.parse('2026-11-28T15:00:00.000Z');

function makeReward(overrides: Partial<RewardUnpackRecord> & { id: string }): RewardUnpackRecord {
  return {
    dedupeKey: `daily:${overrides.itemName ?? 'emote'}:${overrides.openedAt ?? '2026-11-28T12:00:00.000Z'}`,
    openedAt: '2026-11-28T12:00:00.000Z',
    caseType: 'daily',
    caseName: 'Daily Reward',
    itemName: 'DEFAULT_EMOTE',
    itemCategory: 'emote',
    rarity: 'common',
    isDuplicate: false,
    bonusWatchMinutes: 0,
    source: 'auto_api',
    ...overrides,
  };
}

function createPopulatedAppState(): AppState {
  const base = createDefaultAppState('2026-11-28T15:00:00.000Z');
  return {
    ...base,
    profileProgress: {
      username: 'nanuk007',
      level: 63,
      progressXp: 3600,
      xpToNextLevel: 1200,
      totalXp: 150000,
      percentToNextLevel: 75,
      source: 'api',
      updatedAt: '2026-11-28T15:00:00.000Z',
    },
    xpSamples: [
      {
        timestamp: '2026-11-28T10:00:00.000Z',
        level: 63,
        totalXp: 149400,
        progressXp: 3000,
        xpToNextLevel: 1800,
        percentToNextLevel: 62.5,
        source: 'api',
        isDuplicateBoost: false,
      },
      {
        timestamp: '2026-11-28T11:00:00.000Z',
        level: 63,
        totalXp: 149550,
        progressXp: 3150,
        xpToNextLevel: 1650,
        percentToNextLevel: 65.6,
        source: 'api',
        isDuplicateBoost: false,
      },
      {
        timestamp: '2026-11-28T12:00:00.000Z',
        level: 63,
        totalXp: 149700,
        progressXp: 3300,
        xpToNextLevel: 1500,
        percentToNextLevel: 68.75,
        source: 'api',
        isDuplicateBoost: false,
      },
      {
        timestamp: '2026-11-28T13:00:00.000Z',
        level: 63,
        totalXp: 149850,
        progressXp: 3450,
        xpToNextLevel: 1350,
        percentToNextLevel: 71.88,
        source: 'api',
        isDuplicateBoost: false,
      },
      {
        timestamp: '2026-11-28T14:00:00.000Z',
        level: 63,
        totalXp: 150000,
        progressXp: 3600,
        xpToNextLevel: 1200,
        percentToNextLevel: 75,
        source: 'api',
        isDuplicateBoost: false,
      },
      {
        timestamp: '2026-11-28T15:00:00.000Z',
        level: 63,
        totalXp: 150150,
        progressXp: 3750,
        xpToNextLevel: 1050,
        percentToNextLevel: 78.1,
        source: 'api',
        isDuplicateBoost: false,
      },
    ],
    streakState: {
      ...base.streakState,
      currentStreakDays: 90,
      freezeCount: 2,
      dailyResetAtIso: '2026-11-29T01:00:00.000Z',
      resetHourLocal: 3,
      watchCaseName: 'Sunset Reward Case',
      watchCaseProgressMinutes: 135,
      watchCaseTargetMinutes: 180,
      updatedAt: '2026-11-28T15:00:00.000Z',
    },
    rewardUnpacks: [
      makeReward({
        id: 'r1',
        openedAt: '2026-11-22T12:00:00.000Z',
        caseType: 'daily',
        caseName: 'Daily Reward',
        itemName: 'MYTHIC_CROWN',
        itemCategory: 'collectible',
        rarity: 'mythic',
        isDuplicate: false,
        bonusWatchMinutes: 0,
      }),
      makeReward({
        id: 'r2',
        openedAt: '2026-11-23T12:00:00.000Z',
        caseType: 'watch_event',
        caseName: 'Sunset Reward Case',
        itemName: 'GOLD_BADGE',
        itemCategory: 'badge',
        rarity: 'legendary',
        isDuplicate: true,
        bonusWatchMinutes: 45,
      }),
      makeReward({
        id: 'r3',
        openedAt: '2026-11-24T12:00:00.000Z',
        caseType: 'daily',
        caseName: 'Daily Reward',
        itemName: 'CRIMSON_HYPE',
        rarity: 'epic',
        isDuplicate: false,
        bonusWatchMinutes: 0,
      }),
      makeReward({
        id: 'r4',
        openedAt: '2026-11-25T12:00:00.000Z',
        caseType: 'watch_event',
        caseName: 'Sunset Reward Case',
        itemName: 'BLUE_GG',
        rarity: 'rare',
        isDuplicate: true,
        bonusWatchMinutes: 30,
      }),
      makeReward({
        id: 'r5',
        openedAt: '2026-11-26T12:00:00.000Z',
        caseType: 'daily',
        caseName: 'Daily Reward',
        itemName: 'GREEN_PEPE',
        rarity: 'uncommon',
        isDuplicate: false,
        bonusWatchMinutes: 0,
      }),
      makeReward({
        id: 'r6',
        openedAt: '2026-11-27T12:00:00.000Z',
        caseType: 'daily',
        caseName: 'Daily Reward',
        itemName: 'GREY_HI',
        rarity: 'common',
        isDuplicate: true,
        bonusWatchMinutes: 15,
        source: 'manual',
      }),
    ],
    channelStats: {
      xqc: {
        slug: 'xqc',
        displayName: 'xQc',
        totalWatchSeconds: 18000,
        sessionsCount: 5,
        lastWatchedAt: '2026-11-28T15:00:00.000Z',
        lastSeenLiveAt: '2026-11-28T15:00:00.000Z',
        isPriority: true,
      },
      adinross: {
        slug: 'adinross',
        displayName: 'AdinRoss',
        totalWatchSeconds: 7200,
        sessionsCount: 2,
        lastWatchedAt: '2026-11-27T20:00:00.000Z',
        lastSeenLiveAt: '2026-11-27T20:00:00.000Z',
        isPriority: false,
      },
    },
    watchSessions: [
      {
        id: 'ws_1',
        channelSlug: 'adinross',
        startedAt: '2026-11-27T18:00:00.000Z',
        endedAt: '2026-11-27T20:00:00.000Z',
        activeSeconds: 7200,
        keeperManaged: false,
      },
      {
        id: 'ws_2',
        channelSlug: 'xqc',
        startedAt: '2026-11-28T11:00:00.000Z',
        endedAt: '2026-11-28T14:00:00.000Z',
        activeSeconds: 10800,
        keeperManaged: true,
      },
      {
        id: 'ws_3',
        channelSlug: 'xqc',
        startedAt: '2026-11-28T14:15:00.000Z',
        endedAt: '2026-11-28T15:00:00.000Z',
        activeSeconds: 2700,
        keeperManaged: true,
      },
    ],
    keeperConfig: {
      ...base.keeperConfig,
      enabled: true,
      mode: 'compact_window',
      priorityChannels: ['xqc', 'trainwreckstv', 'summit1g'],
      fallbackMode: 'category',
      fallbackCategory: 'Just Chatting',
      fallbackChannels: ['adinross'],
      ecoMode160p: true,
      tabMute: true,
      autoClaimEnabled: false,
    },
    keeperRuntime: {
      ...base.keeperRuntime,
      activeChannelSlug: 'xqc',
      activeSource: 'priority',
      playbackState: 'playing',
      lastHeartbeatAt: '2026-11-28T15:00:00.000Z',
      healthLog: [
        {
          timestamp: '2026-11-28T11:00:00.000Z',
          event: 'started',
          channelSlug: 'xqc',
          detail: 'Older start entry',
        },
        {
          timestamp: '2026-11-28T14:30:00.000Z',
          event: 'switched_priority',
          channelSlug: 'xqc',
          detail: 'Newest snapback entry',
        },
      ],
    },
    uiPrefs: {
      ...base.uiPrefs,
      dailyWatchGoalHours: 4,
      debugCaptureEnabled: true,
      notifications: {
        streakWarningHoursBeforeReset: 2,
        dailyReady: true,
        watchCaseReady: true,
        priorityLive: true,
        actionNeeded: true,
      },
    },
    debugCaptures: [
      {
        capturedAt: '2026-11-28T14:55:00.000Z',
        channel: 'api',
        endpointOrSelector: '/api/v2/user/progress',
        sanitizedPreview: { level: 63, progress_xp: 3600 },
      },
    ],
  };
}

function createPopulatedSnapshot(overrides?: {
  appState?: Partial<AppState>;
  desktopConfig?: Partial<DesktopConfig>;
  status?: Partial<DesktopStateSnapshot['status']>;
}): DesktopStateSnapshot {
  const baseApp = createPopulatedAppState();
  const baseConfig = createDefaultDesktopConfig();
  const baseStatus = createDefaultRuntimeStatus();
  return {
    appState: {
      ...baseApp,
      ...overrides?.appState,
    },
    desktopConfig: {
      ...baseConfig,
      ...overrides?.desktopConfig,
    },
    status: {
      ...baseStatus,
      workerMemoryMb: 142,
      liveChannels: {
        xqc: { slug: 'xqc', isLive: true, viewerCount: 51000 },
      },
      ...overrides?.status,
    },
  };
}

describe('Desktop Dashboard 4-tab UI & analytics integration', () => {
  it('renders Top Background Worker bar with active channel, muted indicator, memory MB, Show Kick Window, and alert banners', () => {
    const playingSnapshot = createPopulatedSnapshot();
    const htmlPlaying = renderToStaticMarkup(
      createElement(DashboardApp, {
        initialSnapshot: playingSnapshot,
        initialTab: 'overview',
        nowMsOverride: NOW_MS,
      }),
    );

    expect(htmlPlaying).toContain('Overview');
    expect(htmlPlaying).toContain('Rewards');
    expect(htmlPlaying).toContain('Channels');
    expect(htmlPlaying).toContain('Settings');
    expect(htmlPlaying).toContain(KICK_THEME.bg);
    expect(htmlPlaying).toContain(KICK_THEME.accent);
    expect(htmlPlaying).toContain('Playing #1 xqc');
    expect(htmlPlaying).toContain('Hidden (lowest CPU)');
    expect(htmlPlaying).toContain('Resource saver: On');
    expect(htmlPlaying).toContain('Audio: Muted (background)');
    expect(htmlPlaying).toContain('142 MB');
    expect(htmlPlaying).toContain('Show Kick window');
    expect(htmlPlaying).toContain('Stop background player');
    expect(htmlPlaying).not.toContain('Unmute preview');

    const visibleSnapshot = createPopulatedSnapshot({
      status: {
        isKickWindowVisible: true,
        isPreviewUnmuted: false,
      },
    });
    const htmlVisible = renderToStaticMarkup(
      createElement(DashboardApp, {
        initialSnapshot: visibleSnapshot,
        initialTab: 'overview',
        nowMsOverride: NOW_MS,
      }),
    );
    expect(htmlVisible).toContain('Hide Kick window');
    expect(htmlVisible).toContain('Unmute preview');

    const stagnantSnapshot = createPopulatedSnapshot({
      desktopConfig: { xpStagnationThresholdMinutes: 25 },
      status: { xpStagnationWarning: true },
    });
    const htmlStagnant = renderToStaticMarkup(
      createElement(DashboardApp, {
        initialSnapshot: stagnantSnapshot,
        initialTab: 'overview',
        nowMsOverride: NOW_MS,
      }),
    );
    expect(htmlStagnant).toContain('XP is not going up');
    expect(htmlStagnant).toContain('25 minutes');
    expect(htmlStagnant).toContain('offscreen 1-FPS');
    expect(htmlStagnant).toContain('micro-window');

    const authBlockedSnapshot = createPopulatedSnapshot({
      appState: {
        ...createPopulatedAppState(),
        keeperRuntime: {
          ...createPopulatedAppState().keeperRuntime,
          playbackState: 'auth_blocked',
        },
      },
    });
    const htmlAuthBlocked = renderToStaticMarkup(
      createElement(DashboardApp, {
        initialSnapshot: authBlockedSnapshot,
        initialTab: 'overview',
        nowMsOverride: NOW_MS,
      }),
    );
    expect(htmlAuthBlocked).toContain('Sign-in needed');
    expect(htmlAuthBlocked).toContain('Farming and claiming are paused');
    expect(htmlAuthBlocked).toContain('Cloudflare');
    expect(htmlAuthBlocked).toContain('Show Kick window');
  });

  it('OverviewTab renders calibrated XP/hr, Multi-Level Planner (projectMultiLevelEta), and 14-day watch bar chart', () => {
    const state = createPopulatedAppState();
    const history = buildDailyWatchHistory(state.watchSessions, NOW_MS, 14);
    expect(history).toHaveLength(14);
    expect(history[12]).toMatchObject({ dateKey: '2026-11-27', totalSeconds: 7200 });
    expect(history[13]).toMatchObject({ dateKey: '2026-11-28', totalSeconds: 13500 });

    const html = renderToStaticMarkup(
      createElement(OverviewTab, {
        state,
        nowMs: NOW_MS,
        onUpdateUiPrefs: async () => ({ ok: true as const }),
      }),
    );

    expect(html).toContain('nanuk007');
    expect(html).toContain('Lvl 63');
    expect(html).toContain('75%');
    expect(html).toContain('150 XP/hr');
    expect(html).toContain('calibrated');
    expect(html).toContain('Level calculator');
    expect(html).toContain('ETA from watching only');
    expect(html).toContain('ETA with duplicate bonuses');
    expect(html).toContain('min/day');
    expect(html).toContain('Daily watch-time history');
    expect(html).toContain('14-day daily watch time bar chart');

    const projection = projectMultiLevelEta(
      state.profileProgress,
      68,
      { effectiveXpPerHour: 150, confidence: 'calibrated', validIntervalCount: 5 },
      state.rewardUnpacks,
      4,
      NOW_MS,
    );
    expect(projection).not.toBeNull();
    expect(html).toContain(`${projection!.avgDailyBonusMinutes.toFixed(1)} min/day`);
  });

  it('RewardsTab renders all 6 rarity tiers with 95% Wilson CI, dry streaks, and Add/Edit/Delete controls', () => {
    const state = createPopulatedAppState();
    const analytics = computeRewardAnalytics(state.rewardUnpacks, { scope: 'all' });

    const html = renderToStaticMarkup(
      createElement(RewardsTab, {
        state,
        onLogReward: async () => ({ ok: true as const }),
        onUpdateReward: async () => ({ ok: true as const }),
        onDeleteReward: async () => ({ ok: true as const }),
      }),
    );

    expect(html).toContain('All cases');
    expect(html).toContain('Daily reward');
    expect(html).toContain('Watch / event cases');
    expect(html).toContain('Sunset Reward Case');
    expect(html).toContain('Total cases');
    expect(html).toContain('90m');
    expect(html).toContain('1.5h');
    expect(html).toContain('Rare+');
    expect(html).toContain('Epic+');
    expect(html).toContain('Legendary+');
    expect(html).toContain('Add reward');
    expect(html).toContain('MYTHIC_CROWN');
    expect(html).toContain('GREY_HI');
    expect(html).toContain('Edit');
    expect(html).toContain('Delete');

    for (const tier of RARITY_ORDER) {
      expect(html).toContain(RARITY_META[tier].label);
      expect(html).toContain(KICK_THEME.rarityColors[tier]);
    }

    const commonStat = analytics.byRarity.find((r) => r.tier === 'common')!;
    expect(html).toContain(
      `${commonStat.ci95LowPercent.toFixed(1)}%–${commonStat.ci95HighPercent.toFixed(1)}%`,
    );

    expect(filterRewardRecords(state.rewardUnpacks, { scope: 'daily' }, 'crimson')).toHaveLength(1);
    expect(
      filterRewardRecords(state.rewardUnpacks, { scope: 'case_name', caseName: 'Sunset Reward Case' }, ''),
    ).toHaveLength(2);

    expect(
      validateManualRewardInput({
        caseType: 'daily',
        caseName: 'Daily Reward',
        itemName: '   ',
        itemCategory: 'emote',
        rarity: 'common',
        isDuplicate: false,
        bonusWatchMinutes: 0,
      }),
    ).toEqual({ ok: false, error: 'Item name is required.' });

    expect(
      sanitizeRewardEditPatch({
        itemName: ' UPDATED_CROWN ',
        notes: '  note text  ',
        bonusWatchMinutes: 45.4,
      }),
    ).toEqual({
      ok: true,
      patch: {
        itemName: 'UPDATED_CROWN',
        notes: 'note text',
        bonusWatchMinutes: 45,
      },
    });
  });

  it('ChannelsTab renders Priority list, Worker Mode selector, Resource Saver toggle, and newest-first Health Log', () => {
    const snapshot = createPopulatedSnapshot();

    const html = renderToStaticMarkup(
      createElement(ChannelsTab, {
        state: snapshot.appState,
        desktopConfig: snapshot.desktopConfig,
        liveChannels: snapshot.status.liveChannels,
        onUpdateKeeperConfig: async () => ({ ok: true as const }),
        onUpdateDesktopConfig: async () => ({ ok: true as const }),
        onExportChannelsCsv: async () => ({ ok: true }),
      }),
    );

    expect(html).toContain('#1');
    expect(html).toContain('#2');
    expect(html).toContain('#3');
    expect(html).toContain('xqc');
    expect(html).toContain('trainwreckstv');
    expect(html).toContain('summit1g');
    expect(html).toContain('Live');
    expect(html).toContain('Just Chatting');
    expect(html).toContain('Player mode');
    expect(html).toContain('hidden');
    expect(html).toContain('offscreen_1fps');
    expect(html).toContain('micro_window');
    expect(html).toContain('Resource saver');

    const microOption = WORKER_MODE_OPTIONS.find((opt) => opt.value === 'micro_window');
    expect(microOption?.description).toContain('180x110');
    expect(microOption?.description).not.toContain('320x180');

    const microHtml = renderToStaticMarkup(
      createElement(ChannelsTab, {
        state: snapshot.appState,
        desktopConfig: { ...snapshot.desktopConfig, workerMode: 'micro_window' },
        liveChannels: snapshot.status.liveChannels,
        onUpdateKeeperConfig: async () => ({ ok: true as const }),
        onUpdateDesktopConfig: async () => ({ ok: true as const }),
        onExportChannelsCsv: async () => ({ ok: true }),
      }),
    );
    expect(microHtml).toContain('180x110');
    expect(microHtml).not.toContain('320x180');
    expect(html).toContain('Eco 160p');
    expect(html).toContain('Export channels CSV');
    expect(html).toContain('5h 0m');
    expect(html).toContain('AdinRoss');

    const newestIdx = html.indexOf('Newest snapback entry');
    const olderIdx = html.indexOf('Older start entry');
    expect(newestIdx).toBeGreaterThan(-1);
    expect(olderIdx).toBeGreaterThan(-1);
    expect(newestIdx).toBeLessThan(olderIdx);

    expect(cleanChannelSlug('https://kick.com/@Shroud?tab=about')).toBe('shroud');
    expect(addChannelToList(['xqc'], 'https://kick.com/@Shroud')).toEqual(['xqc', 'shroud']);
    expect(moveChannelInList(['xqc', 'shroud', 'summit1g'], 1, -1)).toEqual([
      'shroud',
      'xqc',
      'summit1g',
    ]);
    expect(removeChannelFromList(['xqc', 'shroud'], 'xqc')).toEqual(['shroud']);
  });

  it('SettingsTab renders default-off Auto-Claim warning, startMinimizedToTray, xpStagnationThresholdMinutes, Debug Inspector, and JSON/CSV Sync', () => {
    const snapshot = createPopulatedSnapshot();

    const html = renderToStaticMarkup(
      createElement(SettingsTab, {
        state: snapshot.appState,
        desktopConfig: snapshot.desktopConfig,
        onUpdateUiPrefs: async () => ({ ok: true as const }),
        onUpdateStreakResetHour: async () => ({ ok: true as const }),
        onUpdateKeeperConfig: async () => ({ ok: true as const }),
        onUpdateDesktopConfig: async () => ({ ok: true as const }),
        onExportJsonDialog: async () => ({ ok: true }),
        onImportJsonDialog: async () => ({ ok: true }),
        onExportCsvDialog: async () => ({ ok: true }),
      }),
    );

    expect(html).toContain('Daily reward ready');
    expect(html).toContain('3-hour case ready');
    expect(html).toContain('First priority channel live');
    expect(html).toContain('Action needed');
    expect(html).toContain('Start minimized to system tray');
    expect(html).toContain('Warn when XP stops for');
    expect(html).toContain('Off by default');
    expect(html).toContain('Enable opt-in auto-claim (Off)');
    expect(html).toContain('Auto-Claim Cutoff Hour');
    expect(html).toContain('Cloudflare');
    expect(html).toContain('CAPTCHA');
    expect(html).toContain('Debug captures');
    expect(html).toContain('/api/v2/user/progress');
    expect(html).toContain('Export full JSON');
    expect(html).toContain('Export rewards CSV');
    expect(html).toContain('Export channels CSV');
    expect(html).toContain('Merge');
    expect(html).toContain('Replace');
    expect(html).toContain('Import JSON');
    expect(html).toContain('Kick account');
    expect(html).toContain('@nanuk007');
    expect(html).toContain('Sign in with browser');
    expect(html).toContain('Open Kick window');
    expect(html).toContain('Log out');
    expect(html).toContain('Sign in with browser (recommended)');
    expect(html).toContain('First-time browser extension setup (');
    expect(html).toContain('Chrome / Edge / Opera GX');
    expect(html).toContain('Open extension folder');
    expect(html).toContain('Import a cookie by hand');
    expect(html).toContain('Import cookie');
  });

  it('SettingsTab shows Not Logged In when profileProgress is null', () => {
    const emptyApp = createDefaultAppState('2026-11-28T15:00:00.000Z');
    const html = renderToStaticMarkup(
      createElement(SettingsTab, {
        state: emptyApp,
        desktopConfig: createDefaultDesktopConfig(),
        onUpdateUiPrefs: async () => ({ ok: true as const }),
        onUpdateStreakResetHour: async () => ({ ok: true as const }),
        onUpdateKeeperConfig: async () => ({ ok: true as const }),
        onUpdateDesktopConfig: async () => ({ ok: true as const }),
        onExportJsonDialog: async () => ({ ok: true }),
        onImportJsonDialog: async () => ({ ok: true }),
        onExportCsvDialog: async () => ({ ok: true }),
      }),
    );

    expect(html).toContain('Kick account');
    expect(html).toContain('Not logged in');
    expect(html).toContain('Sign in with browser');
    expect(html).toContain('Open Kick window');
  });

  it('renders the Auto-Chat page with its schedule and today counts', () => {
    const base = createDefaultAutoChatState();
    const day = new Date(NOW_MS);
    const key = `streamer|${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
    const snapshot = createPopulatedSnapshot({
      appState: {
        ...createPopulatedAppState(),
        autoChat: {
          config: {
            ...base.config,
            enabled: true,
            messages: ['hello chat'],
            channels: ['streamer'],
            pausedUntilIso: new Date(NOW_MS + 30 * 60_000).toISOString(),
            schedule: {
              ...base.config.schedule,
              windows: [{ days: [1, 2, 3, 4, 5], startMinute: 18 * 60, endMinute: 2 * 60 }],
              startDate: '2026-12-01',
            },
          },
          runtime: {
            ...base.runtime,
            sessions: { [key]: { sent: 2, copied: 1, lastSentAtIso: new Date(NOW_MS).toISOString() } },
          },
        },
      },
    });
    const html = renderToStaticMarkup(
      createElement(DashboardApp, { initialSnapshot: snapshot, initialTab: 'auto-chat', nowMsOverride: NOW_MS }),
    );
    expect(html).toContain('Auto-Chat · ON');
    expect(html).toContain('Paused until');
    expect(html).toContain('Resume');
    expect(html).toContain('streamer 2/5 +1 copied');
    expect(html).toContain('Next up: hello chat');
    expect(html).toContain('Only send at these times');
    expect(html).toContain('runs past midnight');
    expect(html).toContain('value="2026-12-01"');
    // Mon-Fri 18:00-24:00 plus the next morning to 02:00, and one legend swatch.
    expect(html.match(/kd-week-cell is-on/g)?.length).toBe(5 * 16 + 1);
    // Each part is a row that says its current value and opens its own page.
    expect(html.match(/class="kd-drill-row"/g)?.length).toBe(7);
    expect(html).toContain('Pings');
    expect(html).toContain('none yet');
    expect(html).toContain('Pair phone');
    expect(html).toContain('Not paired');
    expect(html).toContain('1 message · top to bottom');
    expect(html).toContain('1 time range · event dates');
    expect(html).toContain('3 today');
  });

  it('shows recent Auto-Chat messages with their send time on the main page', () => {
    const base = createDefaultAutoChatState();
    const snapshot = createPopulatedSnapshot({
      appState: {
        ...createPopulatedAppState(),
        autoChat: {
          config: { ...base.config, enabled: true, messages: ['hello chat', 'second line'] },
          runtime: {
            ...base.runtime,
            log: [
              { at: new Date(NOW_MS - 5 * 60_000).toISOString(), channelSlug: 'streamer', text: 'earlier line', source: 'scheduled' },
              { at: new Date(NOW_MS - 60_000).toISOString(), channelSlug: 'streamer', text: 'KEKW', source: 'copycat' },
            ],
          },
        },
      },
    });
    const html = renderToStaticMarkup(
      createElement(DashboardApp, { initialSnapshot: snapshot, initialTab: 'auto-chat', nowMsOverride: NOW_MS }),
    );
    expect(html).toContain('Recent messages');
    expect(html).toContain('1 min ago');
    expect(html).toContain('5 min ago');
    expect(html).toContain('streamer · copied');
    // Newest first.
    expect(html.indexOf('KEKW')).toBeLessThan(html.indexOf('earlier line'));
    // The message editor is one row per message.
    expect(html).toContain('aria-label="Message 2"');
  });

  it('handles empty default AppState and Fallback status gracefully across all 4 tabs', () => {
    const emptySnapshot: DesktopStateSnapshot = {
      appState: createDefaultAppState('2026-11-28T15:00:00.000Z'),
      desktopConfig: createDefaultDesktopConfig(),
      status: createDefaultRuntimeStatus(),
    };

    for (const tab of ['overview', 'rewards', 'channels', 'auto-chat', 'settings'] as const) {
      const html = renderToStaticMarkup(
        createElement(DashboardApp, {
          initialSnapshot: emptySnapshot,
          initialTab: tab,
          nowMsOverride: NOW_MS,
        }),
      );
      expect(html).toContain('Stopped');
      expect(html).toContain('-- MB');
    }

    const fallbackSnapshot = createPopulatedSnapshot({
      appState: {
        ...createPopulatedAppState(),
        keeperRuntime: {
          ...createPopulatedAppState().keeperRuntime,
          activeChannelSlug: 'adinross',
          activeSource: 'fallback',
          playbackState: 'playing',
        },
      },
    });
    const fallbackHtml = renderToStaticMarkup(
      createElement(DashboardApp, {
        initialSnapshot: fallbackSnapshot,
        initialTab: 'overview',
        nowMsOverride: NOW_MS,
      }),
    );
    expect(fallbackHtml).toContain('Fallback adinross');

    // Stalled / offline / paused fallback streams show playback issue warning instead of Fallback
    const stalledFallbackSnapshot = createPopulatedSnapshot({
      appState: {
        ...createPopulatedAppState(),
        keeperRuntime: {
          ...createPopulatedAppState().keeperRuntime,
          activeChannelSlug: 'adinross',
          activeSource: 'fallback',
          playbackState: 'stalled',
        },
      },
    });
    expect(deriveWorkerStatusPill(stalledFallbackSnapshot)).toEqual({
      label: 'Stalled adinross',
      tone: 'warning',
    });

    const offlineFallbackSnapshot = createPopulatedSnapshot({
      appState: {
        ...createPopulatedAppState(),
        keeperRuntime: {
          ...createPopulatedAppState().keeperRuntime,
          activeChannelSlug: 'adinross',
          activeSource: 'fallback',
          playbackState: 'offline',
        },
      },
    });
    expect(deriveWorkerStatusPill(offlineFallbackSnapshot)).toEqual({
      label: 'Offline adinross',
      tone: 'warning',
    });

    const pausedFallbackSnapshot = createPopulatedSnapshot({
      appState: {
        ...createPopulatedAppState(),
        keeperRuntime: {
          ...createPopulatedAppState().keeperRuntime,
          activeChannelSlug: 'adinross',
          activeSource: 'fallback',
          playbackState: 'paused',
        },
      },
    });
    expect(deriveWorkerStatusPill(pausedFallbackSnapshot)).toEqual({
      label: 'Paused adinross',
      tone: 'warning',
    });

    // Priority #2 channel resolves actual 1-based rank instead of hardcoding #1
    const priority2Snapshot = createPopulatedSnapshot({
      appState: {
        ...createPopulatedAppState(),
        keeperRuntime: {
          ...createPopulatedAppState().keeperRuntime,
          activeChannelSlug: 'trainwreckstv',
          activeSource: 'priority',
          playbackState: 'playing',
        },
      },
    });
    expect(deriveWorkerStatusPill(priority2Snapshot)).toEqual({
      label: 'Playing #2 trainwreckstv',
      tone: 'accent',
    });
    const priority2Html = renderToStaticMarkup(
      createElement(DashboardApp, {
        initialSnapshot: priority2Snapshot,
        initialTab: 'overview',
        nowMsOverride: NOW_MS,
      }),
    );
    expect(priority2Html).toContain('Playing #2 trainwreckstv');
  });

  it('renders Session Saved badge and Remembered session active notice in Settings when cookies are saved even before profile sync', () => {
    const baseStatus = createDefaultRuntimeStatus();
    const savedCookieSnapshot = createPopulatedSnapshot({
      appState: {
        ...createPopulatedAppState(),
        profileProgress: null,
      },
      status: {
        ...baseStatus,
        hasSavedSessionCookie: true,
        savedCookieCount: 2,
        savedCookieNames: ['kick_session', 'XSRF-TOKEN'],
      },
    });

    // Kick account settings live in the Kick workspace's "Kick Settings" subfolder.
    const settingsHtml = renderToStaticMarkup(
      createElement(DashboardApp, {
        initialSnapshot: savedCookieSnapshot,
        initialTab: 'kick-settings',
        nowMsOverride: NOW_MS,
      }),
    );

    expect(settingsHtml).toContain('Session saved');
    expect(settingsHtml).toContain('Remembered session active');
    expect(settingsHtml).toContain('kick_session');
    expect(settingsHtml).toContain('XSRF-TOKEN');
    expect(settingsHtml).not.toContain('Not logged in');
  });

  it('renders Category 24/7 Auto-Scan toggle, Scan Now, editable keywords, and matched stream preview when fallbackMode is category', () => {
    const baseApp = createPopulatedAppState();
    const categorySnapshot = createPopulatedSnapshot({
      appState: {
        ...baseApp,
        keeperConfig: {
          ...baseApp.keeperConfig,
          fallbackMode: 'category',
          fallbackCategory: 'Just Chatting',
          prefer247InCategory: true,
          categoryMatchKeywords: ['24/7', 'subathon', 'marathon'],
        },
      },
      status: {
        ...createDefaultRuntimeStatus(),
        liveChannels: {
          regularjc: {
            slug: 'regularjc',
            isLive: true,
            category: 'Just Chatting',
            categorySlug: 'just-chatting',
            streamTitle: 'Regular Stream',
            viewerCount: 9000,
          },
          lofi247: {
            slug: 'lofi247',
            displayName: 'Lofi247',
            isLive: true,
            category: 'Just Chatting',
            categorySlug: 'just-chatting',
            streamTitle: '24/7 Chill Vibes & Subathon',
            viewerCount: 450,
          },
        },
      },
    });

    const channelsHtml = renderToStaticMarkup(
      createElement(DashboardApp, {
        initialSnapshot: categorySnapshot,
        initialTab: 'channels',
        nowMsOverride: NOW_MS,
      }),
    );

    expect(channelsHtml).toContain('Look for 24/7 streams in the category');
    expect(channelsHtml).toContain('Scan now');
    expect(channelsHtml).toContain('24/7 keywords');
    expect(channelsHtml).toContain('24/7 match');
    expect(channelsHtml).toContain('#lofi247');
    expect(channelsHtml).toContain('24/7 Chill Vibes &amp; Subathon');
  });

  it('renders Autonomous Drop Farming & Stream Hopping card with campaign progress pills', () => {
    const baseApp = createPopulatedAppState();
    const dropsSnap = createPopulatedSnapshot({
      appState: {
        ...baseApp,
        keeperConfig: {
          ...baseApp.keeperConfig,
          autoDropsEnabled: true,
          hopOnCategoryMismatch: true,
          hopOnStreamRefresh: true,
        },
      },
      status: {
        ...createDefaultRuntimeStatus(),
        activeDropCampaignId: 'drop-ark',
        dropsLastScannedAt: '2026-11-29T15:00:00.000Z',
        dropsCampaigns: [
          {
            id: 'drop-ark',
            name: 'Arkheron Launch',
            organizationName: 'ArkStudios',
            categoryName: 'Arkheron',
            categorySlug: 'arkheron',
            eligibleChannelSlugs: [],
            startsAt: '2026-11-27T15:00:00.000Z',
            endsAt: '2026-11-30T15:00:00.000Z',
            status: 'active',
            progressMinutes: 60,
            maxRequiredMinutes: 240,
            remainingMinutes: 180,
            allClaimed: false,
            hasReadyReward: false,
            rewards: [
              {
                id: 'r1',
                name: 'Mask Icon',
                requiredMinutes: 30,
                progressMinutes: 30,
                claimed: true,
                readyToClaim: false,
              },
              {
                id: 'r2',
                name: 'Skin',
                requiredMinutes: 240,
                progressMinutes: 60,
                claimed: false,
                readyToClaim: false,
              },
            ],
            updatedAt: '2026-11-29T15:00:00.000Z',
          },
        ],
      },
    });

    const html = renderToStaticMarkup(
      createElement(DashboardApp, {
        initialSnapshot: dropsSnap,
        initialTab: 'channels',
        nowMsOverride: NOW_MS,
      }),
    );

    expect(html).toContain('Automatic drop farming');
    expect(html).toContain('Auto drops: Arkheron (1h / 4h)');
    expect(html).toContain('Arkheron Launch');
    expect(html).toContain('Active target');
    expect(html).toContain('1h / 4h (25%)');
    expect(html).toContain('Mask Icon (30m');
    expect(html).toContain('Skin (4h');

    // Multi-day drop campaign formatting (10922m = 7d 14h 2m, 15000m = 10d 10h)
    const longDropsSnap = createPopulatedSnapshot({
      appState: baseApp,
      status: {
        ...createDefaultRuntimeStatus(),
        dropsCampaigns: [
          {
            id: 'drop-sunset',
            name: 'Sunset Drop',
            organizationName: 'Kick',
            categoryName: 'Grand Theft Auto VI (GTA)',
            categorySlug: 'gta-vi',
            eligibleChannelSlugs: [],
            startsAt: null,
            endsAt: null,
            status: 'active',
            progressMinutes: 10922,
            maxRequiredMinutes: 15000,
            remainingMinutes: 4078,
            allClaimed: false,
            hasReadyReward: false,
            rewards: [
              {
                id: 'r-sunset',
                name: 'SunsetK Badge',
                requiredMinutes: 15000,
                progressMinutes: 10922,
                claimed: false,
                readyToClaim: false,
              },
            ],
            updatedAt: '2026-11-29T15:00:00.000Z',
          },
        ],
      },
    });
    const longHtml = renderToStaticMarkup(
      createElement(DashboardApp, {
        initialSnapshot: longDropsSnap,
        initialTab: 'channels',
        nowMsOverride: NOW_MS,
      }),
    );
    expect(longHtml).toContain('7d 14h 2m / 10d 10h (73%)');
    expect(longHtml).toContain('SunsetK Badge (10d 10h');
  });

  it('renders RewardsTab Auto-Open Cases When Available, timing selector, and live inventory/claim controls', () => {
    const baseApp = createPopulatedAppState();
    const rewardsSnap = createPopulatedSnapshot({
      appState: {
        ...baseApp,
        keeperConfig: {
          ...baseApp.keeperConfig,
          autoClaimEnabled: true,
          autoClaimDropsEnabled: true,
          autoClaimCutoffHourLocal: null,
        },
      },
      status: {
        ...createDefaultRuntimeStatus(),
        kickChallenges: [
          {
            id: 'c1',
            name: 'Daily Reward',
            description: null,
            recurrence: 'daily',
            contributesToStreak: true,
            status: 'claimable',
            progressMinutes: null,
            targetMinutes: null,
            resetsAtIso: null,
            eventEndsAtIso: null,
          },
        ],
        boxedRewardIds: ['bx1'],
        accountSync: {
          syncedAt: '2026-11-29T15:00:00.000Z',
          authenticated: true,
          username: 'nanuk007',
          levelSynced: true,
          streakSynced: true,
          challengesCount: 1,
          claimableChallengesCount: 1,
          boxedRewardsCount: 1,
          collectiblesOwnedCount: 5,
          rewardsInventoryCount: 3,
          claimedDropsCount: 2,
          followedChannelsCount: 10,
          newlyImportedRewardsCount: 2,
        },
      },
    });

    const html = renderToStaticMarkup(
      createElement(DashboardApp, {
        initialSnapshot: rewardsSnap,
        initialTab: 'rewards',
        nowMsOverride: NOW_MS,
      }),
    );

    expect(html).toContain('Auto-open cases &amp; inventory sync');
    expect(html).toContain('Auto-open cases when available (On)');
    expect(html).toContain('Auto-claim completed drops (On)');
    expect(html).toContain('Open immediately when ready');
    expect(html).toContain('Scan inventory &amp; sync all');
    expect(html).toContain('Claim ready now (2)');
    expect(html).toContain('Daily Reward: claimable');
    expect(html).toContain('5 collectibles • 3 rewards • 2 drops claimed');
  });

  it('renders Connect Your Kick Account onboarding banner when logged out and shows waiting status', () => {
    const baseApp = createPopulatedAppState();
    const loggedOutSnap = createPopulatedSnapshot({
      appState: {
        ...baseApp,
        profileProgress: null,
      },
      status: {
        ...createDefaultRuntimeStatus(),
        hasSavedSessionCookie: false,
      },
    });

    const loggedOutHtml = renderToStaticMarkup(
      createElement(DashboardApp, {
        initialSnapshot: loggedOutSnap,
        initialTab: 'overview',
        nowMsOverride: NOW_MS,
      }),
    );

    expect(loggedOutHtml).toContain('Connect your Kick account');
    expect(loggedOutHtml).toContain('Sign in inside app');
    expect(loggedOutHtml).toContain('Sign in with Browser');
    expect(loggedOutHtml).toContain('setup guide');
    expect(loggedOutHtml).toContain('Account sync');
    expect(loggedOutHtml).toContain('Sync all data');

    const inAppWaitingSnap = createPopulatedSnapshot({
      ...loggedOutSnap,
      status: {
        ...loggedOutSnap.status,
        inAppLoginPending: true,
      },
    });
    const inAppHtml = renderToStaticMarkup(
      createElement(DashboardApp, {
        initialSnapshot: inAppWaitingSnap,
        initialTab: 'overview',
        nowMsOverride: NOW_MS,
      }),
    );
    expect(inAppHtml).toContain('Kick sign-in window is open');
    expect(inAppHtml).toContain('Focus login window');

    const waitingSnap = createPopulatedSnapshot({
      ...loggedOutSnap,
      status: {
        ...loggedOutSnap.status,
        browserAuth: { phase: 'waiting', message: 'Waiting for Kick login in Opera GX / Chrome...' },
      },
    });
    const waitingHtml = renderToStaticMarkup(
      createElement(DashboardApp, {
        initialSnapshot: waitingSnap,
        initialTab: 'overview',
        nowMsOverride: NOW_MS,
      }),
    );

    expect(waitingHtml).toContain('Browser opened');
    expect(waitingHtml).toContain('Open Browser again');
    expect(waitingHtml).toContain('Extension setup help');
  });

  it('ChannelsTab renders Quick Kick Channel Lookup and shows lastChannelLookup result', () => {
    const baseApp = createPopulatedAppState();
    const lookupSnap = createPopulatedSnapshot({
      appState: baseApp,
      status: {
        ...createDefaultRuntimeStatus(),
        lastChannelLookup: {
          slug: 'drophouse',
          displayName: 'DropHouse',
          isLive: true,
          category: 'Grand Theft Auto V',
          streamTitle: '24/7 Drops Online',
          viewerCount: 1850,
        },
      },
    });

    const html = renderToStaticMarkup(
      createElement(DashboardApp, {
        initialSnapshot: lookupSnap,
        initialTab: 'channels',
        nowMsOverride: NOW_MS,
      }),
    );

    expect(html).toContain('Look up a Kick channel');
    expect(html).toContain('Look up');
    expect(html).toContain('DropHouse');
    expect(html).toContain('Grand Theft Auto V');
    expect(html).toContain('24/7 Drops Online');
    expect(html).toContain('Add to priority');
  });

  it('RewardsTab renders Kick-style Collectibles Library with rarity groups, locked/unlocked counts, local assets, and unpack thumbnails', () => {
    const baseApp = createPopulatedAppState();
    const librarySnap = createPopulatedSnapshot({
      appState: {
        ...baseApp,
        rewardUnpacks: [
          makeReward({
            id: 'r-img',
            caseName: 'Daily Reward',
            itemName: 'Golden K',
            rarity: 'legendary',
            itemCategory: 'badge',
            collectibleId: 'col-leg',
            imageUrl: 'https://files.kick.com/collectibles/col-leg.png',
          }),
        ],
        collectiblesCatalog: [
          {
            id: 'col-myth',
            name: 'Immortal Crown',
            itemCategory: 'badge',
            rarity: 'mythic',
            unlocked: false,
            unlockedAt: null,
            imageUrl: 'https://files.kick.com/collectibles/col-myth.png',
          },
          {
            id: 'col-leg',
            name: 'Golden K',
            itemCategory: 'badge',
            rarity: 'legendary',
            unlocked: true,
            unlockedAt: '2026-11-28T12:00:00.000Z',
            imageUrl: 'https://files.kick.com/collectibles/col-leg.png',
          },
          {
            id: 'col-epic',
            name: 'Golden W',
            itemCategory: 'emote',
            rarity: 'epic',
            unlocked: false,
            unlockedAt: null,
            imageUrl: 'https://files.kick.com/collectibles/col-epic.png',
          },
          {
            id: 'drop-fn-1',
            name: 'Fortnite Boogie',
            itemCategory: 'emote',
            rarity: 'rare',
            unlocked: true,
            unlockedAt: '2026-11-27T12:00:00.000Z',
            imageUrl: 'https://content.kick.com/public/rewards/thumbnails/fn-boogie.png',
            catalogSource: 'drops',
            sourceLabel: 'Fortnite',
          },
        ],
      },
      status: {
        ...createDefaultRuntimeStatus(),
        collectiblesAssetMap: {
          'col-leg': 'kick-asset://collectibles/col-leg-abc123.png',
        },
        collectiblesCacheStats: {
          totalWithImages: 3,
          cachedCount: 1,
          syncing: false,
        },
      },
    });

    const html = renderToStaticMarkup(
      createElement(DashboardApp, {
        initialSnapshot: librarySnap,
        initialTab: 'rewards',
        nowMsOverride: NOW_MS,
      }),
    );

    expect(html).toContain('Collectibles');
    expect(html).toContain('1 of 3 unlocked');
    expect(html).toContain('Download library');
    expect(html).toContain('1/3 cached locally');
    expect(html).toContain('0 of 1 unlocked');
    expect(html).toContain('1 of 1 unlocked');
    expect(html).toContain('Immortal Crown');
    expect(html).toContain('Golden K');
    expect(html).toContain('kick-asset://collectibles/col-leg-abc123.png');
    expect(html).toContain('aria-label="Locked"');
    expect(html).toContain('View');

    const collectiblesTabHtml = renderToStaticMarkup(
      createElement(DashboardApp, {
        initialSnapshot: librarySnap,
        initialTab: 'collectibles',
        nowMsOverride: NOW_MS,
      }),
    );
    expect(collectiblesTabHtml).toContain('Inventory');
    expect(collectiblesTabHtml).toContain('1 of 3 unlocked');
    expect(collectiblesTabHtml).toContain('2 missing');
    expect(collectiblesTabHtml).toContain('Missing (2)');
    expect(collectiblesTabHtml).toContain('Daily collectibles (1/3)');
    expect(collectiblesTabHtml).toContain('Drops &amp; event rewards (1)');
    expect(collectiblesTabHtml).toContain('aria-label="Include drops in daily view"');
    // Drops are excluded from Daily Collectibles default view
    expect(collectiblesTabHtml).not.toContain('Fortnite Boogie');
    expect(collectiblesTabHtml).toContain('Badges (1/2');
    expect(collectiblesTabHtml).toContain('Emotes (0/1');
    expect(collectiblesTabHtml).toContain('Sort by:');
    expect(collectiblesTabHtml).toContain('kd-collectible-card-art');
    expect(collectiblesTabHtml).toContain('Mythic');
    expect(collectiblesTabHtml).toContain('Legendary');
    expect(collectiblesTabHtml).toContain('Epic');
    expect(collectiblesTabHtml).toContain('1 missing');
  });

  it('RewardsTab displays watch-time rewards in minutes (<60m), hours (60m+), and days (24h+)', () => {
    const baseApp = createPopulatedAppState();
    const watchSnap = createPopulatedSnapshot({
      appState: {
        ...baseApp,
        rewardUnpacks: [
          makeReward({
            id: 'r-6h',
            caseType: 'watch_event',
            caseName: 'Sunset Reward Case',
            itemName: '+360m Watch Time XP',
            itemCategory: 'xp',
            bonusWatchMinutes: 360,
          }),
          makeReward({
            id: 'r-1d',
            caseType: 'watch_event',
            caseName: 'Sunset Reward Case',
            itemName: '+1140m Watch Time',
            itemCategory: 'xp',
            isDuplicate: true,
            bonusWatchMinutes: 1140,
            notes: 'Duplicate consolation (+1140m)',
          }),
          makeReward({
            id: 'r-25m',
            caseType: 'daily',
            caseName: 'Daily Reward',
            itemName: '+25m Watch Time',
            itemCategory: 'other',
            isDuplicate: true,
            bonusWatchMinutes: 25,
            notes: 'Duplicate consolation (+25m)',
          }),
        ],
      },
    });

    const html = renderToStaticMarkup(
      createElement(DashboardApp, {
        initialSnapshot: watchSnap,
        initialTab: 'rewards',
        nowMsOverride: NOW_MS,
      }),
    );

    expect(html).toContain('+6h Watch Time XP');
    expect(html).toContain('+19h Watch Time');
    expect(html).toContain('Duplicate (+19h)');
    expect(html).toContain('+25m Watch Time');
    expect(html).toContain('Duplicate (+25m)');
    // Total: 360 + 1140 + 25 = 1525m = 1d 1h 25m
    expect(html).toContain('1d 1h 25m');
  });

  it('DropsTab renders EDF schedule, short-window flash drop calculations, Waiting for Live, Badge/Emote ETAs, and Upcoming Drops countdowns', () => {
    const baseApp = createPopulatedAppState();
    const dropsSnap = createPopulatedSnapshot({
      appState: {
        ...baseApp,
        keeperConfig: {
          ...baseApp.keeperConfig,
          autoDropsEnabled: true,
        },
      },
      status: {
        ...createDefaultRuntimeStatus(),
        activeDropCampaignId: 'drop-valo',
        dropsLastScannedAt: new Date(NOW_MS).toISOString(),
        liveChannels: {
          valopro: {
            slug: 'valopro',
            isLive: true,
            category: 'Valorant',
            categorySlug: 'valorant',
            viewerCount: 900,
          },
        },
        dropsCampaigns: [
          {
            id: 'drop-flash-offline',
            name: 'Flash Arkheron',
            organizationName: 'Ark',
            categoryName: 'Arkheron',
            categorySlug: 'arkheron',
            eligibleChannelSlugs: [],
            startsAt: new Date(NOW_MS - 3_600_000).toISOString(),
            endsAt: new Date(NOW_MS + 3 * 3_600_000).toISOString(), // 3h left
            status: 'active',
            progressMinutes: 0,
            maxRequiredMinutes: 90,
            remainingMinutes: 90,
            allClaimed: false,
            hasReadyReward: false,
            rewards: [
              {
                id: 'r-ark-badge',
                name: 'Ark Flash Badge',
                requiredMinutes: 90,
                progressMinutes: 0,
                claimed: false,
                readyToClaim: false,
                itemCategory: 'badge',
              },
            ],
            updatedAt: new Date(NOW_MS).toISOString(),
          },
          {
            id: 'drop-valo',
            name: 'Valorant Launch',
            organizationName: 'Riot',
            categoryName: 'Valorant',
            categorySlug: 'valorant',
            eligibleChannelSlugs: [],
            startsAt: new Date(NOW_MS - 12 * 3_600_000).toISOString(),
            endsAt: new Date(NOW_MS + 10 * 86_400_000).toISOString(),
            status: 'active',
            progressMinutes: 30,
            maxRequiredMinutes: 120,
            remainingMinutes: 90,
            allClaimed: false,
            hasReadyReward: false,
            rewards: [
              {
                id: 'r-valo-emote',
                name: 'Valo Pog Emote',
                requiredMinutes: 120,
                progressMinutes: 30,
                claimed: false,
                readyToClaim: false,
                itemCategory: 'emote',
              },
            ],
            updatedAt: new Date(NOW_MS).toISOString(),
          },
          {
            id: 'drop-upcoming',
            name: 'Upcoming CS2 Major',
            organizationName: 'ESL',
            categoryName: 'Counter-Strike 2',
            categorySlug: 'counter-strike-2',
            eligibleChannelSlugs: [],
            startsAt: new Date(NOW_MS + 2 * 3_600_000).toISOString(),
            endsAt: new Date(NOW_MS + 6 * 3_600_000).toISOString(),
            status: 'upcoming',
            progressMinutes: 0,
            maxRequiredMinutes: 120,
            remainingMinutes: 120,
            allClaimed: false,
            hasReadyReward: false,
            rewards: [
              {
                id: 'r-cs-badge',
                name: 'Major Badge',
                requiredMinutes: 120,
                progressMinutes: 0,
                claimed: false,
                readyToClaim: false,
                itemCategory: 'badge',
              },
            ],
            updatedAt: new Date(NOW_MS).toISOString(),
          },
        ],
      },
    });

    const dropsHtml = renderToStaticMarkup(
      createElement(DashboardApp, {
        initialSnapshot: dropsSnap,
        initialTab: 'drops',
        nowMsOverride: NOW_MS,
      }),
    );

    expect(dropsHtml).toContain('drops (3)');
    expect(dropsHtml).toContain('Drops plan');
    expect(dropsHtml).toContain('#2 Farming now');
    expect(dropsHtml).toContain('Valorant Launch');
    expect(dropsHtml).toContain('1 live (top: #valopro)');
    expect(dropsHtml).toContain('Waiting for live');
    expect(dropsHtml).toContain('Flash Arkheron');
    expect(dropsHtml).toContain('Flash window');
    expect(dropsHtml).toContain('[Badge] Ark Flash Badge');
    expect(dropsHtml).toContain('[Emote] Valo Pog Emote');
    expect(dropsHtml).toContain('1 badges • 1 emotes');
    expect(dropsHtml).toContain('Upcoming drops (1)');
    expect(dropsHtml).toContain('Upcoming CS2 Major');
    expect(dropsHtml).toContain('Starts in 2h');
    expect(dropsHtml).toContain('Flash event');
    expect(dropsHtml).toContain('kd-menu-popover');
    expect(dropsHtml).toContain('Menu <svg');

    // OverviewTab renders Watch-Time & Badges/Emotes Calculations + Event Drops Radar + CollapsibleSections
    const overviewHtml = renderToStaticMarkup(
      createElement(DashboardApp, {
        initialSnapshot: dropsSnap,
        initialTab: 'overview',
        nowMsOverride: NOW_MS,
      }),
    );
    expect(overviewHtml).toContain('Badges &amp; emotes watch-time');
    expect(overviewHtml).toContain('1 badges • 1 emotes active');
    expect(overviewHtml).toContain('Event drops');
    expect(overviewHtml).toContain('Open drops plan');
    // Extra sections are click-through rows that open their own page.
    expect(overviewHtml).toContain('kd-drill-row');
  });
});
