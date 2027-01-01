import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createDefaultAppState } from '@kick-tracker/core';
import { createDefaultDesktopConfig } from '../src/shared/desktopConfig.js';
import { WatchTab } from '../src/renderer/tabs/WatchTab.js';
import { createDefaultRuntimeStatus } from '../src/shared/ipc.js';
import type { DesktopStateSnapshot } from '../src/shared/ipc.js';

function snapshotWithLiveChannels(): DesktopStateSnapshot {
  return {
    appState: createDefaultAppState('2026-11-28T15:00:00.000Z'),
    desktopConfig: createDefaultDesktopConfig(),
    status: {
      ...createDefaultRuntimeStatus(),
      liveChannels: {
        razzgo: { slug: 'razzgo', isLive: true, viewers: 1210, category: 'IRL' },
        haiset: { slug: 'haiset', isLive: true, viewers: 980, category: 'Just Chatting' },
        otherone: { slug: 'otherone', isLive: true, viewers: 12, category: 'Just Chatting' },
      },
    },
  } as DesktopStateSnapshot;
}

describe('Watch tab channel browser', () => {
  it('opens on the channel list and shows every live channel under its category', () => {
    const html = renderToStaticMarkup(
      createElement(WatchTab, {
        snapshot: snapshotWithLiveChannels(),
        busy: false,
        onWatch: async () => ({ ok: true }) as const,
        onRefresh: async () => ({ ok: true }) as const,
      }),
    );

    // The categories themselves.
    expect(html).toContain('IRL');
    expect(html).toContain('Just Chatting');
    // Every channel is reachable straight away: no accordion to open first.
    expect(html).toContain('razzgo');
    expect(html).toContain('haiset');
    expect(html).toContain('otherone');
    // The category header is a label, not a toggle.
    expect(html).not.toContain('aria-expanded');
  });
});
