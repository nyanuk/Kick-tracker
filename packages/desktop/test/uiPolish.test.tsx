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
