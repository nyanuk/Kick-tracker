import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  createDefaultAppState,
  createDefaultTwitchState,
} from '@kick-tracker/core';
import { createDefaultDesktopConfig } from '../src/shared/desktopConfig.js';
import { createDefaultRuntimeStatus, type DesktopStateSnapshot } from '../src/shared/ipc.js';
import { DashboardApp } from '../src/renderer/DashboardApp.js';
import {
  CommandPalette,
  filterPaletteCommands,
  type PaletteCommand,
} from '../src/renderer/components/CommandPalette.js';
import { ToastStack } from '../src/renderer/components/ToastStack.js';

import {
  deriveDashboardMetrics,
  deriveWatchTimeRewardCalculations,
} from '../src/renderer/desktopView.js';
import { TwitchTab, normalizeTwitchSlugInput } from '../src/renderer/tabs/TwitchTab.js';

const NOW_MS = Date.parse('2026-11-28T15:00:00.000Z');

function makeCommands(): PaletteCommand[] {
  const noop = (): void => undefined;
  return [
    { id: 'nav-overview', label: 'Go to Overview', group: 'Navigate', run: noop },
    { id: 'nav-drops', label: 'Go to Drops', group: 'Navigate', run: noop },
    { id: 'scan', label: 'Scan Drops Now', group: 'Drops', keywords: 'refresh campaigns', run: noop },
    { id: 'saver', label: 'Turn Resource Saver On', group: 'Worker', keywords: 'cpu eco', run: noop },
  ];
}

function makeSnapshot(): DesktopStateSnapshot {
  return {
    appState: createDefaultAppState('2026-11-28T15:00:00.000Z'),
    desktopConfig: createDefaultDesktopConfig(),
    status: createDefaultRuntimeStatus(),
  };
}

function makeActiveSnapshot(): DesktopStateSnapshot {
  const base = makeSnapshot();
  return {
    ...base,
    appState: {
      ...base.appState,
      profileProgress: {
        username: 'tester',
        level: 8,
        progressXp: 140,
        xpToNextLevel: 400,
        totalXp: 6000,
        percentToNextLevel: 35,
        source: 'api',
        updatedAt: '2026-11-28T15:00:00.000Z',
      },
      keeperConfig: { ...base.appState.keeperConfig, enabled: true },
      keeperRuntime: {
        ...base.appState.keeperRuntime,
        activeChannelSlug: 'xqc',
        playbackState: 'playing',
      },
    },
    status: {
      ...base.status,
      workerMemoryMb: 127.6,
      activeDropCampaignId: 'camp-1',
      dropsCampaigns: [
        {
          id: 'camp-1',
          name: 'Winter Drops',
          organizationName: null,
          categoryName: 'Rust',
          categorySlug: 'rust',
          eligibleChannelSlugs: ['xqc'],
          startsAt: null,
          endsAt: null,
          status: 'active',
          progressMinutes: 30,
          maxRequiredMinutes: 120,
          remainingMinutes: 90,
          allClaimed: false,
          hasReadyReward: false,
          rewards: [
            { id: 'r1', name: 'Snow Hat', requiredMinutes: 60, progressMinutes: 30, claimed: false, readyToClaim: false },
            { id: 'r2', name: 'Ice Pick', requiredMinutes: 120, progressMinutes: 30, claimed: false, readyToClaim: false },
          ],
          updatedAt: '2026-11-28T15:00:00.000Z',
        },
      ],
      activeSession: {
        startedAtIso: new Date(NOW_MS - (3600 + 2 * 60 + 3) * 1000).toISOString(),
        baselineWatchMinutes: 100,
        baselineLevel: 7,
        baselinePercentToNext: 90,
        baselineClaimedDropsCount: 4,
        baselineRewardsCount: 10,
        watchMinutesGained: 62,
        dropsClaimedGained: 2,
        rewardsGained: 3,
        recentGains: ['Drop: Golden Skin', 'Neon Emote'],
      },
    },
  };
}

/** Snapshot with a signed-in Twitch account, one priority channel and two drop campaigns. */
function makeTwitchSnapshot(opts: { kickEnabled: boolean; twitchEnabled: boolean }): DesktopStateSnapshot {
  const base = opts.kickEnabled ? makeActiveSnapshot() : makeSnapshot();
  const twitch = createDefaultTwitchState();
  const campaign = {
    id: 'tw-camp-1',
    name: 'Rust Twitch Drops',
    organizationName: null,
    categoryName: 'Rust',
    categorySlug: 'rust',
    eligibleChannelSlugs: ['shroud'],
    startsAt: '2026-11-27T00:00:00.000Z',
    endsAt: '2026-12-05T00:00:00.000Z',
    status: 'active' as const,
    progressMinutes: 60,
    maxRequiredMinutes: 240,
    remainingMinutes: 180,
    allClaimed: false,
    hasReadyReward: false,
    rewards: [
      { id: 'tw-r1', name: 'Twitch Hoodie', requiredMinutes: 120, progressMinutes: 60, claimed: false, readyToClaim: false },
      { id: 'tw-r2', name: 'Twitch Rifle', requiredMinutes: 240, progressMinutes: 60, claimed: false, readyToClaim: false },
    ],
    updatedAt: '2026-11-28T15:00:00.000Z',
  };
  const skipped = {
    ...campaign,
    id: 'tw-camp-2',
    name: 'Valorant Twitch Drops',
    categoryName: 'Valorant',
    categorySlug: 'valorant',
    rewards: [{ ...campaign.rewards[0], id: 'tw-r3', name: 'Valorant Spray' }],
  };
  twitch.config = {
    ...twitch.config,
    enabled: opts.twitchEnabled,
    autoDropsEnabled: true,
    priorityChannels: ['shroud'],
    dropsPriorityCampaignIds: ['tw-camp-1'],
    dropsExcludedCategories: ['valorant'],
  };
  twitch.runtime = {
    ...twitch.runtime,
    username: 'tw_tester',
    activeChannelSlug: 'shroud',
    playbackState: 'playing',
    channelPointsClaimedCount: 7,
    dropsClaimedCount: 3,
  };
  twitch.dropsCampaigns = [campaign, skipped];
  twitch.dropsLastScannedAt = '2026-11-28T14:55:00.000Z';
  const liveChannels = {
    shroud: { slug: 'shroud', isLive: true, category: 'Rust', categorySlug: 'rust', viewerCount: 12000 },
  };
  return {
    ...base,
    appState: { ...base.appState, twitch },
    status: {
      ...base.status,
      twitch: {
        isWindowVisible: false,
        hasSavedSessionCookie: true,
        inAppLoginPending: false,
        liveChannels,
        dropsCampaigns: twitch.dropsCampaigns,
        activeDropCampaignId: 'tw-camp-1',
        dropsLastScannedAt: twitch.dropsLastScannedAt,
        activeSession: opts.twitchEnabled
          ? {
              startedAtIso: new Date(NOW_MS - (30 * 60 + 15) * 1000).toISOString(),
              baselineWatchMinutes: 0,
              baselineLevel: null,
              baselinePercentToNext: null,
              baselineClaimedDropsCount: 3,
              baselineRewardsCount: 0,
              watchMinutesGained: 30,
              dropsClaimedGained: 1,
              rewardsGained: 0,
              recentGains: ['Channel Points bonus on shroud'],
              uptimeSeconds: 30 * 60 + 15,
              channelPointsGained: 350,
            }
          : null,
      },
    },
  };
}

describe('Twitch tab & Twitch Live Focus', () => {
  it('normalizes pasted Twitch channel names and URLs', () => {
    expect(normalizeTwitchSlugInput('  @Shroud ')).toBe('shroud');
    expect(normalizeTwitchSlugInput('https://www.twitch.tv/Some_User/videos')).toBe('some_user');
    expect(normalizeTwitchSlugInput('bad slug')).toBeNull();
  });

  it('TwitchTab renders account, player controls, toggles, priority channels and the drops queue', () => {
    const snap = makeTwitchSnapshot({ kickEnabled: false, twitchEnabled: false });
    const html = renderToStaticMarkup(
      createElement(TwitchTab, {
        snapshot: snap,
        nowMs: NOW_MS,
        onDispatch: async () => ({ ok: true as const }),
      }),
    ).replace(/<!-- -->/g, '');

    expect(html).toContain('Twitch account &amp; player');
    expect(html).toContain('Connected');
    expect(html).toContain('@tw_tester');
    expect(html).toContain('Sign in with');
    expect(html).toContain('Sign in with Edge');
    expect(html).toContain('Sign in inside app');
    expect(html).toContain('clear session');
    expect(html).toContain('<code>auth-token</code>');
    expect(html).toContain('Start Twitch player');
    expect(html).toContain('Preview Twitch window');
    expect(html).toContain('Scan drops now');
    expect(html).toContain('Claim ready drops');
    expect(html).toContain('Auto-farm Twitch drops');
    expect(html).toContain('Auto-claim completed drops');
    expect(html).toContain('Auto-claim channel points chests');
    expect(html).toContain('Eco mode (160p)');
    expect(html).toContain('Mute audio');

    expect(html).toContain('Priority channels');
    expect(html).toContain('>shroud<');
    expect(html).toContain('Live • Rust');
    expect(html).toContain('Remove');

    expect(html).toContain('Twitch drops queue');
    expect(html).toContain('kd-subcard kd-disclosure kd-queue-card');
    expect(html).toContain('Rust Twitch Drops');
    expect(html).toContain('Valorant Twitch Drops');
    expect(html).toContain('Priority #1');
    expect(html).toContain('aria-label="Add to priority list"');
    expect(html).toMatch(/aria-label="(Move down in priority|Remove from priority list)"/);
    expect(html).toContain('>Pin<');
    expect(html).toContain('>Skip<');
    expect(html).toContain('Skip game');
    expect(html).toContain('Include game');
    expect(html).toContain('>All<');
    expect(html).toContain('>Active<');
    expect(html).toContain('Skipped (1)');
    expect(html).toContain('Excluded games');
    expect(html).toContain('kd-game-pill');
  });

  it('TwitchTab shows Not signed in and Stop Twitch Player depending on state', () => {
    const snap = makeTwitchSnapshot({ kickEnabled: false, twitchEnabled: true });
    const signedOut = {
      ...snap,
      status: { ...snap.status, twitch: { ...snap.status.twitch!, hasSavedSessionCookie: false } },
    };
    const html = renderToStaticMarkup(
      createElement(TwitchTab, {
        snapshot: signedOut,
        nowMs: NOW_MS,
        onDispatch: async () => ({ ok: true as const }),
      }),
    );
    expect(html).toContain('Not signed in');
    expect(html).not.toContain('@tw_tester');
    expect(html).toContain('Stop Twitch player');
  });

  it('TwitchTab shows the drops queue summary strip', () => {
    const snap = makeTwitchSnapshot({ kickEnabled: false, twitchEnabled: true });
    const html = renderToStaticMarkup(
      createElement(TwitchTab, {
        snapshot: snap,
        nowMs: NOW_MS,
        onDispatch: async () => ({ ok: true as const }),
      }),
    ).replace(/<!-- -->/g, '');
    expect(html).toContain('aria-label="Twitch drops summary"');
    expect(html).toContain('Active campaigns');
    expect(html).toContain('Watch time needed');
    expect(html).toContain('Live channels found');
    expect(html).toContain('of 1 checked');
    expect(html).toContain('Chests claimed');
    expect(html).toContain('>7<');
    expect(html).toContain('+350 pts this session');
    expect(html).not.toContain('Twitch sign-in needed.');
  });

  it('TwitchTab shows a sign-in alert when the Twitch session expired', () => {
    const snap = makeTwitchSnapshot({ kickEnabled: false, twitchEnabled: true });
    const twitch = snap.appState.twitch!;
    const blocked = {
      ...snap,
      appState: {
        ...snap.appState,
        twitch: { ...twitch, runtime: { ...twitch.runtime, playbackState: 'auth_blocked' as const } },
      },
    };
    const html = renderToStaticMarkup(
      createElement(TwitchTab, {
        snapshot: blocked,
        nowMs: NOW_MS,
        onDispatch: async () => ({ ok: true as const }),
      }),
    );
    expect(html).toContain('class="kd-alert kd-row" role="alert"');
    expect(html).toContain('Twitch sign-in needed.');
    expect(html).toContain('Sign in again');
    expect(html).toContain('Player: sign-in needed');
  });

});

describe('Command palette, toasts & render performance helpers', () => {
  it('filters palette commands by every term across label, group and keywords, label-prefix first', () => {
    const cmds = makeCommands();
    expect(filterPaletteCommands(cmds, '')).toHaveLength(4);
    expect(filterPaletteCommands(cmds, 'drops').map((c) => c.id)).toEqual(['nav-drops', 'scan']);
    expect(filterPaletteCommands(cmds, 'scan').map((c) => c.id)).toEqual(['scan']);
    expect(filterPaletteCommands(cmds, 'refresh').map((c) => c.id)).toEqual(['scan']);
    expect(filterPaletteCommands(cmds, 'worker cpu').map((c) => c.id)).toEqual(['saver']);
    expect(filterPaletteCommands(cmds, 'go drops').map((c) => c.id)).toEqual(['nav-drops']);
    expect(filterPaletteCommands(cmds, 'zzz')).toHaveLength(0);
    // 1-edit typo fallback matches real words without matching gibberish
    expect(filterPaletteCommands(cmds, 'drosp').map((c) => c.id)).toEqual(['nav-drops', 'scan']);
    expect(filterPaletteCommands(cmds, 'overveiw').map((c) => c.id)).toEqual(['nav-overview']);

    const withSearchOnly: PaletteCommand[] = [
      ...cmds,
      { id: 'emote-peepo', label: 'Emote: PEEPOHAPPY', group: 'Collectibles', searchOnly: true, run: () => undefined },
    ];
    expect(filterPaletteCommands(withSearchOnly, '')).toHaveLength(4);
    expect(filterPaletteCommands(withSearchOnly, 'peepo').map((c) => c.id)).toEqual(['emote-peepo']);
  });

  it('renders nothing when closed and a grouped, keyboard-hinted list when open', () => {
    const closed = renderToStaticMarkup(
      createElement(CommandPalette, { open: false, commands: makeCommands(), onClose: () => undefined }),
    );
    expect(closed).toBe('');

    const open = renderToStaticMarkup(
      createElement(CommandPalette, { open: true, commands: makeCommands(), onClose: () => undefined }),
    );
    expect(open).toContain('role="dialog"');
    expect(open).toContain('class="kd-palette-group">Navigate<');
    expect(open).toContain('class="kd-palette-group">Worker<');
    expect(open).toContain('kd-palette-item kd-palette-item-active');
    expect(open).toContain('Go to Overview');
    expect(open).toContain('1-8');
  });

  it('renders toast tones and nothing for an empty queue', () => {
    expect(renderToStaticMarkup(createElement(ToastStack, { toasts: [], onDismiss: () => undefined }))).toBe('');
    const html = renderToStaticMarkup(
      createElement(ToastStack, {
        toasts: [
          { id: 1, tone: 'success', message: 'Drops scan complete' },
          { id: 2, tone: 'error', message: 'Rate limited', leaving: true },
        ],
        onDismiss: () => undefined,
      }),
    );
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('kd-toast kd-toast-success');
    expect(html).toContain('kd-toast kd-toast-error kd-toast-leaving');
    expect(html).toContain('Drops scan complete');
  });

  it('DashboardApp exposes the Ctrl+K search trigger, tab shortcut hints and animated tab panel', () => {
    const html = renderToStaticMarkup(
      createElement(DashboardApp, {
        initialSnapshot: makeSnapshot(),
        initialTab: 'overview',
        nowMsOverride: NOW_MS,
      }),
    );
    expect(html).toContain('kd-palette-trigger');
    expect(html).toContain('Ctrl K');
    expect(html).toContain('title="Watch (Alt+1)"');
    expect(html).toContain('title="Drops (Alt+3)"');
    expect(html).toContain('<main class="kd-tab-panel">');
    expect(html).toContain('kd-live-dot kd-live-dot-idle');
  });

  it('shows the app version in the Menu footer and an About & Keyboard Shortcuts section in Settings', () => {
    const html = renderToStaticMarkup(
      createElement(DashboardApp, {
        initialSnapshot: makeSnapshot(),
        initialTab: 'settings',
        nowMsOverride: NOW_MS,
      }),
    ).replace(/<!-- -->/g, '');
    // No build-time define under vitest -> 'dev' fallback
    expect(html).toContain('Kicker vdev');
    expect(html).toContain('About &amp; keyboard shortcuts');
    expect(html).toContain('Command palette');
    expect(html).toContain('Switch tabs');
  });

  it('memoizes heavy derivations per state/status/timestamp identity', () => {
    const snap = makeSnapshot();
    const a = deriveDashboardMetrics(snap.appState, NOW_MS);
    const b = deriveDashboardMetrics(snap.appState, NOW_MS);
    expect(a).toBe(b);
    expect(deriveDashboardMetrics(snap.appState, NOW_MS + 60_000)).not.toBe(a);
    expect(deriveDashboardMetrics({ ...snap.appState }, NOW_MS)).not.toBe(a);

    const c1 = deriveWatchTimeRewardCalculations(snap.appState, snap.status, NOW_MS);
    const c2 = deriveWatchTimeRewardCalculations(snap.appState, snap.status, NOW_MS);
    expect(c1).toBe(c2);
    expect(deriveWatchTimeRewardCalculations(snap.appState, { ...snap.status }, NOW_MS)).not.toBe(c1);
  });
});
