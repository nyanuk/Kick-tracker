import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { createDefaultAppState } from '@kick-tracker/core';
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
  formatElapsedClock,
  formatGainedMinutes,
} from '../src/renderer/components/ActiveSessionOverlay.js';
import {
  deriveDashboardMetrics,
  deriveWatchTimeRewardCalculations,
} from '../src/renderer/desktopView.js';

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
    expect(html).toContain('title="Drops (Alt+2)"');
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
