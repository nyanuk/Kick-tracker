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
} from '@kick-tracker/core';
import { KICK_THEME } from '../src/shared/theme.js';
import { DashboardApp } from '../src/dashboard/DashboardApp.js';
import { OverviewTab, buildDailyWatchHistory } from '../src/dashboard/tabs/OverviewTab.js';
import {
  RewardsTab,
  filterRewardRecords,
  saveRewardEdit,
  removeRewardById,
} from '../src/dashboard/tabs/RewardsTab.js';
import {
  ChannelsTab,
  moveChannelInList,
  addChannelToList,
  removeChannelFromList,
} from '../src/dashboard/tabs/ChannelsTab.js';
import { SettingsTab, importJsonBackup } from '../src/dashboard/tabs/SettingsTab.js';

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

function createPopulatedDashboardState(): AppState {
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
      keeperTabId: 42,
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

describe('Dashboard 4-tab UI & analytics integration', () => {
  it('renders DashboardApp shell with all 4 navigation tabs and theme tokens', () => {
    const state = createPopulatedDashboardState();
    const html = renderToStaticMarkup(
      createElement(DashboardApp, {
        initialState: state,
        initialLiveChannels: {
          xqc: { slug: 'xqc', isLive: true, viewerCount: 51000 },
        },
        initialTab: 'overview',
        nowMsOverride: NOW_MS,
      }),
    );

    expect(html).toContain('Overview');
    expect(html).toContain('Rewards');
    expect(html).toContain('Channels');
    expect(html).toContain('Settings');
    expect(html).toContain(KICK_THEME.bg);
    expect(html).toContain(KICK_THEME.card);
    expect(html).toContain(KICK_THEME.accent);
    expect(html).toContain('nanuk007');
  });

  it('OverviewTab renders live level card, calibrated XP/hr, Multi-Level Target Calculator, and 14-day watch history', () => {
    const state = createPopulatedDashboardState();
    const history = buildDailyWatchHistory(state.watchSessions, NOW_MS, 14);
    expect(history).toHaveLength(14);
    expect(history[12]).toMatchObject({ dateKey: '2026-11-27', totalSeconds: 7200 });
    expect(history[13]).toMatchObject({ dateKey: '2026-11-28', totalSeconds: 13500 });

    const html = renderToStaticMarkup(
      createElement(OverviewTab, {
        state,
        nowMs: NOW_MS,
        onUpdateUiPrefs: async () => {},
      }),
    );

    expect(html).toContain('nanuk007');
    expect(html).toContain('Lvl 63');
    expect(html).toContain('75%');
    expect(html).toContain('150 XP/hr');
    expect(html).toContain('calibrated');
    expect(html).toContain('Multi-Level Target Calculator');
    expect(html).toContain('Pure Watch ETA');
    expect(html).toContain('Effective ETA');
    expect(html).toContain('min/day');
    expect(html).toContain('Daily Watch-Time History');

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

  it('RewardsTab renders filter bar, 6-tier rarity bars with 95% Wilson CI, KPIs, dry streaks, and CRUD history', () => {
    const state = createPopulatedDashboardState();
    const analytics = computeRewardAnalytics(state.rewardUnpacks, { scope: 'all' });

    const html = renderToStaticMarkup(
      createElement(RewardsTab, {
        state,
        onLogReward: async () => ({ ok: true as const }),
        onUpdateReward: async () => ({ ok: true as const }),
        onDeleteReward: async () => ({ ok: true as const }),
      }),
    );

    expect(html).toContain('All Cases');
    expect(html).toContain('Daily Reward');
    expect(html).toContain('Watch / Event Cases');
    expect(html).toContain('Sunset Reward Case');
    expect(html).toContain('Total Cases');
    expect(html).toContain('90m');
    expect(html).toContain('1.5h');
    expect(html).toContain('Rare+');
    expect(html).toContain('Epic+');
    expect(html).toContain('Legendary+');
    expect(html).toContain('+ Add Reward');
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
    expect(filterRewardRecords(state.rewardUnpacks, { scope: 'case_name', caseName: 'Sunset Reward Case' }, '')).toHaveLength(2);
  });

  it('RewardsTab CRUD helpers validate responses and propagate ok:true / ok:false errors', async () => {
    const errUpdate = await saveRewardEdit(
      'r1',
      { itemName: '   ', rarity: 'epic' },
      async () => ({ ok: true }),
    );
    expect(errUpdate).toEqual({ ok: false, error: 'Item name is required.' });

    const okUpdate = await saveRewardEdit(
      'r1',
      { itemName: 'UPDATED_CROWN', rarity: 'mythic', isDuplicate: true, bonusWatchMinutes: 60 },
      async () => ({ ok: true }),
    );
    expect(okUpdate).toEqual({ ok: true, state: undefined });

    let capturedUpdatePayload: unknown = null;
    const clearedNoteUpdate = await saveRewardEdit(
      'r1',
      { itemName: 'UPDATED_CROWN', notes: '   ' },
      async (msg) => {
        capturedUpdatePayload = JSON.parse(JSON.stringify(msg));
        return { ok: true };
      },
    );
    expect(clearedNoteUpdate).toEqual({ ok: true, state: undefined });
    expect(capturedUpdatePayload).toEqual({
      type: 'UPDATE_REWARD',
      id: 'r1',
      patch: { itemName: 'UPDATED_CROWN', notes: '' },
    });

    const errDelete = await removeRewardById('missing', async () => ({
      ok: false,
      error: 'Reward record "missing" not found',
    }));
    expect(errDelete).toEqual({ ok: false, error: 'Reward record "missing" not found' });
  });

  it('ChannelsTab renders priority list (#1..#3), fallback selector, channel leaderboard, and newest-first health log', () => {
    const state = createPopulatedDashboardState();

    const html = renderToStaticMarkup(
      createElement(ChannelsTab, {
        state,
        liveChannels: {
          xqc: { slug: 'xqc', isLive: true, viewerCount: 51000 },
        },
        onUpdateKeeperConfig: async () => ({ ok: true as const }),
      }),
    );

    expect(html).toContain('#1');
    expect(html).toContain('#2');
    expect(html).toContain('#3');
    expect(html).toContain('xqc');
    expect(html).toContain('trainwreckstv');
    expect(html).toContain('summit1g');
    expect(html).toContain('LIVE');
    expect(html).toContain('Just Chatting');
    expect(html).toContain('Export Channels CSV');
    expect(html).toContain('5h 0m');
    expect(html).toContain('AdinRoss');

    const newestIdx = html.indexOf('Newest snapback entry');
    const olderIdx = html.indexOf('Older start entry');
    expect(newestIdx).toBeGreaterThan(-1);
    expect(olderIdx).toBeGreaterThan(-1);
    expect(newestIdx).toBeLessThan(olderIdx);

    expect(addChannelToList(['xqc'], 'https://kick.com/@Shroud')).toEqual(['xqc', 'shroud']);
    expect(moveChannelInList(['xqc', 'shroud', 'summit1g'], 1, -1)).toEqual([
      'shroud',
      'xqc',
      'summit1g',
    ]);
    expect(removeChannelFromList(['xqc', 'shroud'], 'xqc')).toEqual(['shroud']);
  });

  it('SettingsTab renders notification toggles, resetHourLocal, HUD toggle, default-off auto-claim warning, debug inspector, and portability', async () => {
    const state = createPopulatedDashboardState();

    const html = renderToStaticMarkup(
      createElement(SettingsTab, {
        state,
        onUpdateUiPrefs: async () => ({ ok: true as const }),
        onUpdateStreakResetHour: async () => ({ ok: true as const }),
        onUpdateKeeperConfig: async () => ({ ok: true as const }),
        onUpdateAutoChatConfig: async () => ({ ok: true as const }),
        onClearAutoChatLog: async () => ({ ok: true as const }),
        onImportState: async () => ({ ok: true as const }),
      }),
    );

    expect(html).toContain('Auto-Chat');
    expect(html).toContain('Daily Reward Ready');
    expect(html).toContain('3-Hour Case Ready');
    expect(html).toContain('Priority #1 Live');
    expect(html).toContain('Action Needed');
    expect(html).toContain('Show Kick.com On-Page HUD');
    expect(html).toContain('Reset Hour');
    expect(html).toContain('Auto-Claim');
    expect(html).toContain('Enable Opt-In Auto-Claim (OFF)');
    expect(html).toContain('Cloudflare');
    expect(html).toContain('CAPTCHA');
    expect(html).toContain('Debug Payload Inspector');
    expect(html).toContain('/api/v2/user/progress');
    expect(html).toContain('Export Full JSON');
    expect(html).toContain('Export Rewards CSV');
    expect(html).toContain('Export Channels CSV');
    expect(html).toContain('Merge');
    expect(html).toContain('Replace');

    const invalidImport = await importJsonBackup('{bad json', 'merge', async () => ({
      ok: false,
      error: 'Invalid JSON',
    }));
    expect(invalidImport).toEqual({ ok: false, error: 'Invalid JSON' });

    const validImport = await importJsonBackup(JSON.stringify(state), 'replace', async () => ({
      ok: true,
      state,
    }));
    expect(validImport).toEqual({ ok: true, state });
  });

  it('renders auth_blocked alert banner and handles empty default AppState gracefully across all 4 tabs', () => {
    const empty = createDefaultAppState('2026-11-28T15:00:00.000Z');
    empty.keeperRuntime.playbackState = 'auth_blocked';

    for (const tab of ['overview', 'rewards', 'channels', 'settings'] as const) {
      const html = renderToStaticMarkup(
        createElement(DashboardApp, {
          initialState: empty,
          initialTab: tab,
          nowMsOverride: NOW_MS,
        }),
      );
      expect(html).toContain('Auth Blocked');
      expect(html).toContain('verification');
    }

    const domState = createPopulatedDashboardState();
    domState.profileProgress = {
      ...domState.profileProgress!,
      xpToNextLevel: null,
      progressXp: null,
      totalXp: null,
      source: 'dom',
    };
    const domOverviewHtml = renderToStaticMarkup(
      createElement(OverviewTab, {
        state: domState,
        nowMs: NOW_MS,
        onUpdateUiPrefs: async () => {},
      }),
    );
    expect(domOverviewHtml).toContain('~');

    domState.keeperConfig.fallbackMode = 'backup_list';
    const backupHtml = renderToStaticMarkup(
      createElement(ChannelsTab, {
        state: domState,
        liveChannels: {},
        onUpdateKeeperConfig: async () => ({ ok: true as const }),
      }),
    );
    expect(backupHtml).toContain('Backup Channel Slugs');
    expect(backupHtml).toContain('adinross');
  });
});
