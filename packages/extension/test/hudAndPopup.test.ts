import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDefaultAppState, RARITY_ORDER, type AppState } from '@kick-tracker/core';
import {
  cleanChannelSlug,
  computeHudPositionClamped,
  deriveTrackerMetrics,
  getChannelWatchSummary,
  setPrimaryPriorityChannel,
} from '../src/shared/trackerView.js';
import { HudApp } from '../src/content/hud/HudApp.js';
import { mountHud } from '../src/content/hud/mountHud.js';
import { PopupApp, submitManualReward } from '../src/popup/PopupApp.js';

function createPopulatedState(overrides: Partial<AppState> = {}): AppState {
  const base = createDefaultAppState('2026-11-28T15:00:00.000Z');
  return {
    ...base,
    profileProgress: {
      username: 'nanuk007',
      level: 63,
      progressXp: null,
      xpToNextLevel: null,
      totalXp: null,
      percentToNextLevel: 75,
      source: 'dom',
      updatedAt: '2026-11-28T15:00:00.000Z',
    },
    streakState: {
      ...base.streakState,
      currentStreakDays: 90,
      freezeCount: 1,
      dailyResetAtIso: '2026-11-29T01:00:00.000Z',
      watchCaseName: 'Sunset Reward Case',
      watchCaseProgressMinutes: 105,
      watchCaseTargetMinutes: 180,
      updatedAt: '2026-11-28T15:00:00.000Z',
    },
    channelStats: {
      xqc: {
        slug: 'xqc',
        displayName: 'xQc',
        totalWatchSeconds: 11700,
        sessionsCount: 3,
        lastWatchedAt: '2026-11-28T15:00:00.000Z',
        lastSeenLiveAt: '2026-11-28T15:00:00.000Z',
        isPriority: true,
      },
    },
    watchSessions: [
      {
        id: 'ws_1',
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
      priorityChannels: ['xqc'],
      ecoMode160p: true,
      tabMute: true,
    },
    keeperRuntime: {
      ...base.keeperRuntime,
      keeperTabId: 42,
      activeChannelSlug: 'xqc',
      activeSource: 'priority',
      playbackState: 'playing',
      lastHeartbeatAt: '2026-11-28T15:00:00.000Z',
    },
    ...overrides,
  };
}

describe('trackerView metrics & clamping', () => {
  it('derives level ETA, XP/hr, 3h case progress, and all Keeper badge states', () => {
    const nowMs = Date.parse('2026-11-28T15:00:00.000Z');
    const state = createPopulatedState();
    const metrics = deriveTrackerMetrics(state, nowMs);

    expect(metrics.calibration.effectiveXpPerHour).toBe(120);
    expect(metrics.eta.currentLevel).toBe(63);
    expect(metrics.eta.targetLevel).toBe(64);
    expect(metrics.eta.isEstimate).toBe(true);
    expect(metrics.caseProgressLabel).toBe('105m / 180m');
    expect(metrics.keeperBadge.label).toBe('#1 Live');

    expect(
      deriveTrackerMetrics(
        createPopulatedState({
          keeperRuntime: { ...state.keeperRuntime, activeSource: 'fallback' },
        }),
        nowMs,
      ).keeperBadge.label,
    ).toBe('Fallback');

    expect(
      deriveTrackerMetrics(
        createPopulatedState({
          keeperRuntime: { ...state.keeperRuntime, playbackState: 'auth_blocked' },
        }),
        nowMs,
      ).keeperBadge.label,
    ).toBe('Auth Blocked');

    expect(
      deriveTrackerMetrics(
        createPopulatedState({
          keeperRuntime: { ...state.keeperRuntime, playbackState: 'paused' },
        }),
        nowMs,
      ).keeperBadge.label,
    ).toBe('Paused');

    expect(
      deriveTrackerMetrics(
        createPopulatedState({
          keeperConfig: { ...state.keeperConfig, enabled: false },
          keeperRuntime: { ...state.keeperRuntime, playbackState: 'idle' },
        }),
        nowMs,
      ).keeperBadge.label,
    ).toBe('Idle');

    const readyMetrics = deriveTrackerMetrics(
      createPopulatedState({
        streakState: { ...state.streakState, watchCaseProgressMinutes: 180 },
      }),
      nowMs,
    );
    expect(readyMetrics.caseProgressLabel).toBe('Ready!');
  });

  it('clamps HUD drag position within viewport bounds', () => {
    expect(
      computeHudPositionClamped({ x: -50, y: 2000 }, { width: 1280, height: 720 }, { width: 320, height: 180 }),
    ).toEqual({ x: 8, y: 532 });
    expect(
      computeHudPositionClamped({ x: 1500, y: 40 }, { width: 1280, height: 720 }, { width: 320, height: 180 }),
    ).toEqual({ x: 952, y: 40 });
  });

  it('computes session and total watch seconds for active channel and ignores stale sessions', () => {
    const nowMs = Date.parse('2026-11-28T15:00:30.000Z');
    const summary = getChannelWatchSummary(createPopulatedState(), 'xqc', nowMs);
    expect(summary).toEqual({
      slug: 'xqc',
      sessionSeconds: 2700,
      totalSeconds: 11700,
    });

    const daysLaterMs = Date.parse('2026-11-30T15:00:30.000Z');
    const staleSummary = getChannelWatchSummary(createPopulatedState(), 'xqc', daysLaterMs);
    expect(staleSummary).toEqual({
      slug: 'xqc',
      sessionSeconds: 0,
      totalSeconds: 11700,
    });
  });
});

describe('HudApp & mountHud', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders collapsed pill and expanded quick card with Kick theme data, and hides when hudVisible=false', () => {
    const nowMs = Date.parse('2026-11-28T15:00:00.000Z');
    const base = createPopulatedState();

    const collapsedHtml = renderToStaticMarkup(
      createElement(HudApp, {
        initialState: { ...base, uiPrefs: { ...base.uiPrefs, hudCollapsed: true } },
        nowMsOverride: nowMs,
      }),
    );
    expect(collapsedHtml).toContain('Lvl 63 -&gt; 64 (75%)');
    expect(collapsedHtml).toContain('120 XP/hr');
    expect(collapsedHtml).toContain('105m / 180m');
    expect(collapsedHtml).toContain('#1 Live');

    const expandedHtml = renderToStaticMarkup(
      createElement(HudApp, {
        initialState: { ...base, uiPrefs: { ...base.uiPrefs, hudCollapsed: false } },
        nowMsOverride: nowMs,
        currentChannelSlugOverride: 'xqc',
      }),
    );
    expect(expandedHtml).toContain('x90');
    expect(expandedHtml).toContain('resets in');
    expect(expandedHtml).toContain('xqc');
    expect(expandedHtml).toContain('Open Dashboard');
    expect(expandedHtml).toContain('Collapse');
    expect(expandedHtml).toContain('Hide HUD');

    const hiddenHtml = renderToStaticMarkup(
      createElement(HudApp, {
        initialState: { ...base, uiPrefs: { ...base.uiPrefs, hudVisible: false } },
        nowMsOverride: nowMs,
      }),
    );
    expect(hiddenHtml).toBe('');

    const emptyProfileHtml = renderToStaticMarkup(
      createElement(HudApp, {
        initialState: { ...base, profileProgress: null, uiPrefs: { ...base.uiPrefs, hudCollapsed: true } },
        nowMsOverride: nowMs,
      }),
    );
    expect(emptyProfileHtml).toContain('Lvl --');
  });

  it('mountHud attaches open ShadowRoot host with scoped Kick theme styles and unmounts cleanly', () => {
    const appendedToBody: FakeNode[] = [];

    class FakeNode {
      id = '';
      tagName: string;
      textContent = '';
      style: Record<string, string> = {};
      children: FakeNode[] = [];
      shadowRoot: FakeShadowRoot | null = null;
      parentNode: FakeNode | null = null;

      constructor(tagName: string) {
        this.tagName = tagName.toUpperCase();
      }

      appendChild(child: FakeNode): FakeNode {
        child.parentNode = this;
        this.children.push(child);
        if (this === fakeBody) {
          appendedToBody.push(child);
        }
        return child;
      }

      remove(): void {
        const idx = appendedToBody.indexOf(this);
        if (idx >= 0) appendedToBody.splice(idx, 1);
      }

      attachShadow(init: { mode: 'open' | 'closed' }): FakeShadowRoot {
        expect(init.mode).toBe('open');
        const root = new FakeShadowRoot();
        this.shadowRoot = root;
        return root;
      }
    }

    class FakeShadowRoot {
      children: FakeNode[] = [];
      appendChild(child: FakeNode): FakeNode {
        this.children.push(child);
        return child;
      }
    }

    const fakeBody = new FakeNode('body');
    const fakeDoc = {
      body: fakeBody,
      documentElement: fakeBody,
      getElementById: (id: string) => appendedToBody.find((el) => el.id === id) ?? null,
      createElement: (tag: string) => new FakeNode(tag),
    } as unknown as Document;

    const fakeRootUnmount = vi.fn();
    const fakeRootRender = vi.fn();

    const unmount = mountHud(fakeDoc, () => ({
      render: fakeRootRender,
      unmount: fakeRootUnmount,
    }));

    expect(appendedToBody).toHaveLength(1);
    const host = appendedToBody[0];
    expect(host.id).toBe('kick-tracker-hud-root');
    expect(host.style.position).toBe('fixed');
    expect(host.style.zIndex).toBe('2147483640');
    expect(host.shadowRoot).not.toBeNull();

    const styleEl = host.shadowRoot!.children.find((c) => c.tagName === 'STYLE');
    expect(styleEl).toBeDefined();
    expect(styleEl!.textContent).toContain('#0B0E0F');
    expect(styleEl!.textContent).toContain('#14171A');
    expect(styleEl!.textContent).toContain('#24292E');
    expect(styleEl!.textContent).toContain('#53FC18');
    expect(styleEl!.textContent).toContain('#9CA3AF');
    expect(fakeRootRender).toHaveBeenCalledTimes(1);

    unmount();
    expect(fakeRootUnmount).toHaveBeenCalledTimes(1);
    expect(appendedToBody).toHaveLength(0);
  });
});

describe('PopupApp', () => {
  it('renders level ring, ETA, streak/case strip, Keeper controls, and 6-rarity Log Reward modal', () => {
    const nowMs = Date.parse('2026-11-28T15:00:00.000Z');
    const state = createPopulatedState();

    const html = renderToStaticMarkup(
      createElement(PopupApp, {
        initialState: state,
        initialLiveChannels: {
          xqc: { slug: 'xqc', isLive: true, viewerCount: 42000 },
        },
        nowMsOverride: nowMs,
        initialLogModalOpen: true,
      }),
    );

    expect(html).toContain('nanuk007');
    expect(html).toContain('63');
    expect(html).toContain('75%');
    expect(html).toContain('120 XP/hr');
    expect(html).toContain('x90');
    expect(html).toContain('Sunset Reward Case');
    expect(html).toContain('105m / 180m');
    expect(html).toContain('Stop Keeper');
    expect(html).toContain('Compact Window');
    expect(html).toContain('Pinned Tab');
    expect(html).toContain('Eco 160p');
    expect(html).toContain('Tab Mute');
    expect(html).toContain('Open Full Dashboard');
    expect(html).toContain('+ Log Reward');
    expect(html).toContain('LIVE');

    for (const tier of RARITY_ORDER) {
      expect(html.toLowerCase()).toContain(tier);
    }
  });

  it('submitManualReward returns error on null or ok:false responses and succeeds when ok:true', async () => {
    const baseInput = {
      caseType: 'daily' as const,
      caseName: 'Daily Reward',
      itemName: 'FEELSCOMFYMAN',
      itemCategory: 'emote' as const,
      rarity: 'rare' as const,
      isDuplicate: true,
      bonusWatchMinutes: '25',
    };

    const nullRes = await submitManualReward(baseInput, async () => null);
    expect(nullRes).toEqual({ ok: false, error: 'Failed to save reward.' });

    const errRes = await submitManualReward(baseInput, async () => ({
      ok: false,
      error: 'Storage write rejected',
    }));
    expect(errRes).toEqual({ ok: false, error: 'Storage write rejected' });

    const nextState = createPopulatedState();
    const okRes = await submitManualReward(baseInput, async () => ({
      ok: true,
      state: nextState,
    }));
    expect(okRes).toEqual({ ok: true, state: nextState });
  });

  it('normalizes pasted Kick URLs and @handles for Popup #1 Priority Channel saving', () => {
    expect(cleanChannelSlug('https://kick.com/xqc')).toBe('xqc');
    expect(cleanChannelSlug('https://www.kick.com/Trainwreckstv/videos?sort=top')).toBe('trainwreckstv');
    expect(cleanChannelSlug('http://kick.com/@AdinRoss#chat')).toBe('adinross');
    expect(cleanChannelSlug('kick.com/xqc')).toBe('xqc');
    expect(cleanChannelSlug('  @XQC  ')).toBe('xqc');
    expect(cleanChannelSlug('https://kick.com/')).toBe('');

    expect(setPrimaryPriorityChannel(['xqc', 'summit1g'], 'https://kick.com/xqc')).toEqual({
      cleaned: 'xqc',
      priorityChannels: ['xqc', 'summit1g'],
    });
    expect(setPrimaryPriorityChannel(['summit1g', 'xqc'], 'https://kick.com/xqc')).toEqual({
      cleaned: 'xqc',
      priorityChannels: ['xqc'],
    });
    expect(setPrimaryPriorityChannel(['summit1g', 'trainwreckstv'], 'https://kick.com/xqc')).toEqual({
      cleaned: 'xqc',
      priorityChannels: ['xqc', 'trainwreckstv'],
    });
  });
});
