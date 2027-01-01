import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  createDefaultAppState,
  createDefaultAutoChatState,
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
  ActiveSessionOverlay,
  computeBurnInShift,
  formatElapsedClock,
  formatGainedMinutes,
} from '../src/renderer/components/ActiveSessionOverlay.js';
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

    expect(html).toContain('Twitch Account &amp; Player');
    expect(html).toContain('Connected');
    expect(html).toContain('@tw_tester');
    expect(html).toContain('Sign in with');
    expect(html).toContain('Sign in with Edge');
    expect(html).toContain('Sign in inside app');
    expect(html).toContain('Clear Session');
    expect(html).toContain('<code>auth-token</code>');
    expect(html).toContain('Start Twitch Player');
    expect(html).toContain('Preview Twitch Window');
    expect(html).toContain('Scan Drops Now');
    expect(html).toContain('Claim Ready Drops');
    expect(html).toContain('Auto-Farm Twitch Drops');
    expect(html).toContain('Auto-Claim Completed Drops');
    expect(html).toContain('Auto-Claim Channel Points Chests');
    expect(html).toContain('Eco Mode (160p)');
    expect(html).toContain('Mute Audio');

    expect(html).toContain('Priority Channels');
    expect(html).toContain('>shroud<');
    expect(html).toContain('Live • Rust');
    expect(html).toContain('Remove');

    expect(html).toContain('Twitch Drops Queue');
    expect(html).toContain('kd-subcard kd-disclosure kd-queue-card');
    expect(html).toContain('Rust Twitch Drops');
    expect(html).toContain('Valorant Twitch Drops');
    expect(html).toContain('Priority #1');
    expect(html).toContain('↑');
    expect(html).toContain('↓');
    expect(html).toContain('>Pin<');
    expect(html).toContain('>Skip<');
    expect(html).toContain('Skip Game');
    expect(html).toContain('Include Game');
    expect(html).toContain('>All<');
    expect(html).toContain('>Active<');
    expect(html).toContain('Skipped (1)');
    expect(html).toContain('Excluded Games');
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
    expect(html).toContain('Stop Twitch Player');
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
    expect(html).toContain('Active Campaigns');
    expect(html).toContain('Watch Time Needed');
    expect(html).toContain('Live Channels Found');
    expect(html).toContain('of 1 checked');
    expect(html).toContain('Chests Claimed');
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
    expect(html).toContain('Sign In Again');
    expect(html).toContain('Player: sign-in needed');
  });

  it('ActiveSessionOverlay renders Twitch session stats next to the Kick session', () => {
    const snap = makeTwitchSnapshot({ kickEnabled: true, twitchEnabled: true });
    const html = renderToStaticMarkup(
      createElement(ActiveSessionOverlay, {
        appState: snap.appState,
        status: snap.status,
        nowMsOverride: NOW_MS,
        onShowDashboard: () => undefined,
        onPreviewKickWindow: () => undefined,
        onStopPlayer: () => undefined,
        onPreviewTwitchWindow: () => undefined,
        onStopTwitchPlayer: () => undefined,
      }),
    ).replace(/<!-- -->/g, '');
    // Kick half stays intact.
    expect(html).toContain('LIVE SESSION');
    expect(html).toContain('#xqc');
    expect(html).toContain('01:02:03');
    expect(html).toContain('Preview Kick Window');
    expect(html).toContain('Stop Background Player');
    // Twitch half.
    expect(html).toContain('kd-session-twitch kd-session-twitch-compact');
    expect(html).toContain('TWITCH LIVE');
    expect(html).toContain('#shroud');
    expect(html).toContain('@tw_tester');
    expect(html).toContain('00:30:15');
    expect(html).toContain('+30m');
    expect(html).toContain('Channel Points Chests Claimed');
    expect(html).toContain('>7<');
    expect(html).toContain('+350');
    expect(html).toContain('Twitch Drop Target');
    expect(html).toContain('Next: Twitch Hoodie');
    expect(html).toContain('Channel Points bonus on shroud');
    expect(html).toContain('Preview Twitch Window');
    expect(html).toContain('Stop Twitch Player');
  });

  it('ActiveSessionOverlay lists recent Auto-Chat messages with when they were sent', () => {
    const snap = makeTwitchSnapshot({ kickEnabled: true, twitchEnabled: false });
    const base = createDefaultAutoChatState();
    const appState = {
      ...snap.appState,
      autoChat: {
        config: { ...base.config, enabled: true, messages: ['hello chat', 'second line'] },
        runtime: {
          ...base.runtime,
          log: [
            { at: new Date(NOW_MS - 12 * 60_000).toISOString(), channelSlug: 'xqc', text: 'older line', source: 'scheduled' as const },
            { at: new Date(NOW_MS - 2 * 60_000).toISOString(), channelSlug: 'xqc', text: 'newest line', source: 'scheduled' as const },
          ],
        },
      },
    };
    const html = renderToStaticMarkup(
      createElement(ActiveSessionOverlay, {
        appState,
        status: snap.status,
        nowMsOverride: NOW_MS,
        onShowDashboard: () => undefined,
        onPreviewKickWindow: () => undefined,
        onStopPlayer: () => undefined,
      }),
    ).replace(/<!-- -->/g, '');
    expect(html).toContain('aria-label="Auto-Chat"');
    expect(html).toContain('2 min ago');
    expect(html).toContain('12 min ago');
    expect(html.indexOf('newest line')).toBeLessThan(html.indexOf('older line'));
    expect(html).toContain('Next: ');
    // Hidden when Auto-Chat was never used.
    const plain = renderToStaticMarkup(
      createElement(ActiveSessionOverlay, {
        appState: snap.appState,
        status: snap.status,
        nowMsOverride: NOW_MS,
        onShowDashboard: () => undefined,
        onPreviewKickWindow: () => undefined,
        onStopPlayer: () => undefined,
      }),
    );
    expect(plain).not.toContain('aria-label="Auto-Chat"');
  });

  it('ActiveSessionOverlay shows only the Twitch session when Kick is stopped', () => {
    const snap = makeTwitchSnapshot({ kickEnabled: false, twitchEnabled: true });
    const html = renderToStaticMarkup(
      createElement(ActiveSessionOverlay, {
        appState: snap.appState,
        status: snap.status,
        nowMsOverride: NOW_MS,
        onShowDashboard: () => undefined,
        onPreviewKickWindow: () => undefined,
        onStopPlayer: () => undefined,
        onPreviewTwitchWindow: () => undefined,
        onStopTwitchPlayer: () => undefined,
      }),
    ).replace(/<!-- -->/g, '');
    expect(html).toContain('TWITCH LIVE');
    expect(html).toContain('00:30:15');
    expect(html).toContain('Drops Claimed');
    expect(html).toContain('Stop Twitch Player');
    expect(html).not.toContain('kd-session-twitch-compact');
    expect(html).not.toContain('Preview Kick Window');
    expect(html).not.toContain('Stop Background Player');
    expect(html).not.toContain('Rewards Unpacked');
  });

  it('DashboardApp adds the Twitch tab at Alt+3 and opens Live Focus for a Twitch-only session', () => {
    const tabbed = renderToStaticMarkup(
      createElement(DashboardApp, {
        initialSnapshot: makeTwitchSnapshot({ kickEnabled: false, twitchEnabled: false }),
        initialTab: 'twitch',
        nowMsOverride: NOW_MS,
      }),
    );
    expect(tabbed).toContain('title="Twitch (Alt+3)"');
    expect(tabbed).toContain('Badge Radar');
    expect(tabbed).toContain('Twitch Drops Queue');
    expect(tabbed).not.toContain('kd-live-focus-btn');

    const twitchOnly = makeTwitchSnapshot({ kickEnabled: false, twitchEnabled: true });
    const focus = renderToStaticMarkup(
      createElement(DashboardApp, { initialSnapshot: twitchOnly, nowMsOverride: NOW_MS }),
    );
    expect(focus).toContain('kd-session-overlay');
    expect(focus).toContain('TWITCH LIVE');

    const withTab = renderToStaticMarkup(
      createElement(DashboardApp, { initialSnapshot: twitchOnly, initialTab: 'overview', nowMsOverride: NOW_MS }),
    );
    expect(withTab).not.toContain('kd-session-overlay');
    expect(withTab).toContain('kd-live-focus-btn');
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
    expect(html).toContain('Kick Tracker vdev');
    expect(html).toContain('About &amp; Keyboard Shortcuts');
    expect(html).toContain('Command palette');
    expect(html).toContain('Switch tabs');
  });

  it('formats the session clock and watch-time gains', () => {
    expect(formatElapsedClock(0)).toBe('00:00:00');
    expect(formatElapsedClock(-5_000)).toBe('00:00:00');
    expect(formatElapsedClock((2 * 3600 + 5 * 60 + 9) * 1000)).toBe('02:05:09');
    expect(formatGainedMinutes(0)).toBe('+0m');
    expect(formatGainedMinutes(45)).toBe('+45m');
    expect(formatGainedMinutes(125)).toBe('+2h 5m');
  });

  it('ActiveSessionOverlay renders elapsed time, channel, memory, gains, drop target and controls', () => {
    const snap = makeActiveSnapshot();
    const html = renderToStaticMarkup(
      createElement(ActiveSessionOverlay, {
        appState: snap.appState,
        status: snap.status,
        nowMsOverride: NOW_MS,
        onShowDashboard: () => undefined,
        onPreviewKickWindow: () => undefined,
        onStopPlayer: () => undefined,
      }),
    ).replace(/<!-- -->/g, '');
    expect(html).toContain('class="kd-session-overlay"');
    expect(html).toContain('LIVE SESSION');
    expect(html).toContain('#xqc');
    expect(html).toContain('128 MB');
    expect(html).toContain('01:02:03');
    expect(html).toContain('Watch Time Gained');
    expect(html).toContain('+1h 2m');
    expect(html).toContain('Lvl 8 • 35%');
    expect(html).toContain('+1 lvl');
    expect(html).toContain('kd-bar-track');
    expect(html).toContain('Drops Claimed');
    expect(html).toContain('+2');
    expect(html).toContain('Rewards Unpacked');
    expect(html).toContain('+3');
    expect(html).toContain('Active Drop Target');
    expect(html).toContain('Winter Drops');
    expect(html).toContain('Next: Snow Hat');
    expect(html).toContain('Recent Gains');
    expect(html).toContain('Drop: Golden Skin');
    expect(html).toContain('Show Full Dashboard');
    expect(html).toContain('Preview Kick Window');
    expect(html).toContain('Stop Background Player');
  });

  it('computeBurnInShift drifts within bounds and never sits still', () => {
    expect(computeBurnInShift(0, 18, 12)).toEqual({ x: 0, y: 0 });
    expect(computeBurnInShift(Number.NaN, 18, 12)).toEqual({ x: 0, y: 0 });
    expect(computeBurnInShift(5, 0, -4)).toEqual({ x: 0, y: 0 });

    const key = (p: { x: number; y: number }): string => `${p.x},${p.y}`;
    for (let step = 0; step < 3; step += 1) {
      expect(key(computeBurnInShift(step + 1, 18, 12))).not.toBe(key(computeBurnInShift(step, 18, 12)));
    }

    const seen = new Set<string>();
    for (let step = 0; step < 500; step += 1) {
      for (const [maxX, maxY] of [[18, 12], [42, 14]] as const) {
        const p = computeBurnInShift(step * 1.7, maxX, maxY);
        expect(Math.abs(p.x)).toBeLessThanOrEqual(maxX);
        expect(Math.abs(p.y)).toBeLessThanOrEqual(maxY);
      }
      if (step < 60) seen.add(key(computeBurnInShift(step, 18, 12)));
    }
    expect(seen.size).toBeGreaterThanOrEqual(30);
  });

  it('ActiveSessionOverlay renders the Burn-In Guard toggle and stays static in deterministic renders', () => {
    const snap = makeActiveSnapshot();
    const html = renderToStaticMarkup(
      createElement(ActiveSessionOverlay, {
        appState: snap.appState,
        status: snap.status,
        nowMsOverride: NOW_MS,
        onShowDashboard: () => undefined,
        onPreviewKickWindow: () => undefined,
        onStopPlayer: () => undefined,
      }),
    );
    expect(html).toContain('Burn-In Guard: ON');
    expect(html).toContain('kd-btn kd-btn-burnin kd-btn-burnin-on');
    expect(html).toContain('aria-pressed="true"');
    expect(html).not.toContain('translate3d');
  });

  it('ActiveSessionOverlay hides the drop target and recent gains when there are none', () => {
    const snap = makeActiveSnapshot();
    const html = renderToStaticMarkup(
      createElement(ActiveSessionOverlay, {
        appState: snap.appState,
        status: {
          ...snap.status,
          activeDropCampaignId: null,
          activeSession: { ...snap.status.activeSession!, recentGains: [] },
        },
        nowMsOverride: NOW_MS,
        onShowDashboard: () => undefined,
        onPreviewKickWindow: () => undefined,
        onStopPlayer: () => undefined,
      }),
    );
    expect(html).not.toContain('Active Drop Target');
    expect(html).not.toContain('Recent Gains');
  });

  it('ActiveSessionOverlay renders the update reminder banner only when an update is provided', () => {
    const snap = makeActiveSnapshot();
    const baseProps = {
      appState: snap.appState,
      status: snap.status,
      nowMsOverride: NOW_MS,
      onShowDashboard: () => undefined,
      onPreviewKickWindow: () => undefined,
      onStopPlayer: () => undefined,
    };
    const html = renderToStaticMarkup(
      createElement(ActiveSessionOverlay, {
        ...baseProps,
        availableUpdate: {
          ok: true,
          currentVersion: '0.2.1',
          latestVersion: '0.3.0',
          updateAvailable: true,
          releaseUrl: 'https://example.invalid/releases',
          downloadUrl: 'https://example.invalid/Kick-Tracker-Setup.exe',
        },
        onInstallUpdate: () => undefined,
        onDismissUpdate: () => undefined,
      }),
    ).replace(/<!-- -->/g, '');
    expect(html).toContain('kd-update-banner');
    expect(html).toContain('Update available:');
    expect(html).toContain('v0.3.0');
    expect(html).toContain('(current v0.2.1)');
    expect(html).toContain('Download &amp; Install');
    expect(html).toContain('Later');

    const none = renderToStaticMarkup(
      createElement(ActiveSessionOverlay, { ...baseProps, availableUpdate: null }),
    );
    expect(none).not.toContain('kd-update-banner');
  });

  it('DashboardApp opens into the focus view when active, but keeps the requested tab in tests', () => {
    const snap = makeActiveSnapshot();
    const focus = renderToStaticMarkup(
      createElement(DashboardApp, { initialSnapshot: snap, nowMsOverride: NOW_MS }),
    );
    expect(focus).toContain('kd-session-overlay');
    expect(focus).not.toContain('kd-live-focus-btn');

    const tabbed = renderToStaticMarkup(
      createElement(DashboardApp, { initialSnapshot: snap, initialTab: 'overview', nowMsOverride: NOW_MS }),
    );
    expect(tabbed).not.toContain('kd-session-overlay');
    expect(tabbed).toContain('kd-live-focus-btn');
    expect(tabbed).toContain('Live Focus');

    const idle = renderToStaticMarkup(
      createElement(DashboardApp, { initialSnapshot: makeSnapshot(), nowMsOverride: NOW_MS }),
    );
    expect(idle).not.toContain('kd-session-overlay');
    expect(idle).not.toContain('kd-live-focus-btn');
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
