import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { createDefaultAppState, createDefaultAutoChatState } from '@kick-tracker/core';
import {
  configPredatesSetupGuide,
  createDefaultDesktopConfig,
  normalizeDesktopConfig,
} from '../src/shared/desktopConfig.js';
import { createDefaultRuntimeStatus, type DesktopStateSnapshot } from '../src/shared/ipc.js';
import { SetupGuide } from '../src/renderer/components/SetupGuide.js';
import { SettingsTab } from '../src/renderer/tabs/SettingsTab.js';
import {
  SETUP_STEP_IDS,
  countSetupStepsRemaining,
  deriveSetupSteps,
  firstUnfinishedSetupStepIndex,
  shouldOpenSetupGuideOnLaunch,
  type SetupStep,
  type SetupStepId,
} from '../src/renderer/components/setupGuideSteps.js';

const NOW_ISO = '2026-11-28T15:00:00.000Z';

/** A brand-new profile: nothing signed in, nothing configured. */
function freshSnapshot(): DesktopStateSnapshot {
  return {
    appState: createDefaultAppState(NOW_ISO),
    desktopConfig: { ...createDefaultDesktopConfig(), autoStartOnIdleEnabled: false },
    status: createDefaultRuntimeStatus(),
  };
}

function stepById(steps: SetupStep[], id: SetupStepId): SetupStep {
  const step = steps.find((s) => s.id === id);
  if (!step) throw new Error(`no step ${id}`);
  return step;
}

function noop(): void {
  return undefined;
}

async function okDispatch(): Promise<{ ok: true; snapshot: DesktopStateSnapshot }> {
  return { ok: true, snapshot: freshSnapshot() };
}

describe('setup guide steps', () => {
  it('lists every step once, in order, with the welcome and finish pages at the ends', () => {
    const steps = deriveSetupSteps(freshSnapshot());
    expect(steps.map((s) => s.id)).toEqual([...SETUP_STEP_IDS]);
    expect(new Set(steps.map((s) => s.id)).size).toBe(steps.length);
    expect(steps[0].id).toBe('welcome');
    expect(steps[steps.length - 1].id).toBe('done');
    // The two framing pages have nothing to configure, so they never count as work.
    expect(steps.filter((s) => s.requirement === 'none').map((s) => s.id)).toEqual([
      'welcome',
      'done',
    ]);
    for (const step of steps) {
      expect(step.title.length).toBeGreaterThan(0);
      expect(step.detail.length).toBeGreaterThan(0);
    }
  });

  it('covers the pieces that actually have to be set up', () => {
    const ids = deriveSetupSteps(freshSnapshot()).map((s) => s.id);
    expect(ids).toContain('account');
    expect(ids).toContain('extension');
    expect(ids).toContain('channels');
    expect(ids).toContain('drops');
    expect(ids).toContain('auto-chat');
    // Kick sign-in and a watch target are the two things nothing works without.
    const steps = deriveSetupSteps(freshSnapshot());
    expect(steps.filter((s) => s.requirement === 'required').map((s) => s.id)).toEqual([
      'account',
      'channels',
    ]);
  });

  it('marks everything undone on a brand-new profile', () => {
    const steps = deriveSetupSteps(freshSnapshot());
    expect(steps.filter((s) => s.requirement !== 'none').every((s) => !s.done)).toBe(true);
    // welcome + done are always "done"; the other 8 are outstanding, of which
    // auto-chat and the unattended step are optional and do not block.
    expect(countSetupStepsRemaining(steps)).toBe(6);
    expect(firstUnfinishedSetupStepIndex(steps)).toBe(
      steps.findIndex((s) => s.id === 'role'),
    );
  });

  it('counts a saved Kick cookie as signed in, even before the profile syncs', () => {
    const snap = freshSnapshot();
    snap.status.hasSavedSessionCookie = true;
    const step = stepById(deriveSetupSteps(snap), 'account');
    expect(step.done).toBe(true);
    expect(step.statusLabel).toBe('Signed in');
  });

  it('names the signed-in account once the profile has synced', () => {
    const snap = freshSnapshot();
    snap.appState.profileProgress = {
      username: 'tester',
      level: 8,
      progressXp: 140,
      xpToNextLevel: 400,
      totalXp: 6000,
      percentToNextLevel: 35,
      source: 'api',
      updatedAt: NOW_ISO,
    };
    const step = stepById(deriveSetupSteps(snap), 'account');
    expect(step.done).toBe(true);
    expect(step.detail).toContain('tester');
  });

  it('only calls the extension done once it has checked in', () => {
    const snap = freshSnapshot();
    expect(stepById(deriveSetupSteps(snap), 'extension').done).toBe(false);
    snap.status.browserAuth = { phase: 'connected', extensionDetected: true };
    const step = stepById(deriveSetupSteps(snap), 'extension');
    expect(step.done).toBe(true);
    expect(step.statusLabel).toBe('Connected');
  });

  it('accepts priority channels, a fallback category or a backup list as a watch target', () => {
    const withPriority = freshSnapshot();
    withPriority.appState.keeperConfig.priorityChannels = ['xqc', 'trainwreckstv'];
    const priorityStep = stepById(deriveSetupSteps(withPriority), 'channels');
    expect(priorityStep.done).toBe(true);
    expect(priorityStep.statusLabel).toBe('2 priority channels');
    expect(priorityStep.detail).toContain('#xqc');

    const withCategory = freshSnapshot();
    withCategory.appState.keeperConfig.fallbackMode = 'category';
    withCategory.appState.keeperConfig.fallbackCategory = 'Rust';
    expect(stepById(deriveSetupSteps(withCategory), 'channels').done).toBe(true);

    const withBackups = freshSnapshot();
    withBackups.appState.keeperConfig.fallbackChannels = ['someone'];
    expect(stepById(deriveSetupSteps(withBackups), 'channels').done).toBe(true);

    // "Follow list" is the default and picks nothing in particular, so it is not a choice.
    const followedOnly = freshSnapshot();
    expect(followedOnly.appState.keeperConfig.fallbackMode).toBe('followed');
    expect(stepById(deriveSetupSteps(followedOnly), 'channels').done).toBe(false);

    // A category fallback with a blank name is not configured either.
    const blankCategory = freshSnapshot();
    blankCategory.appState.keeperConfig.fallbackMode = 'category';
    blankCategory.appState.keeperConfig.fallbackCategory = '   ';
    expect(stepById(deriveSetupSteps(blankCategory), 'channels').done).toBe(false);
  });

  it('tracks Auto-Drops and both reward auto-claims', () => {
    const snap = freshSnapshot();
    snap.appState.keeperConfig.autoDropsEnabled = true;
    expect(stepById(deriveSetupSteps(snap), 'drops').done).toBe(true);
    expect(stepById(deriveSetupSteps(snap), 'drops').statusLabel).toBe('On');

    snap.appState.keeperConfig.autoClaimEnabled = true;
    const partly = stepById(deriveSetupSteps(snap), 'rewards');
    expect(partly.done).toBe(false);
    expect(partly.statusLabel).toBe('Partly on');

    snap.appState.keeperConfig.autoClaimDropsEnabled = true;
    expect(stepById(deriveSetupSteps(snap), 'rewards').done).toBe(true);
  });

  it('needs Auto-Chat both switched on and given a message', () => {
    const snap = freshSnapshot();
    expect(stepById(deriveSetupSteps(snap), 'auto-chat').statusLabel).toBe('Not set up');

    const autoChat = createDefaultAutoChatState();
    autoChat.config.messages = ['gg'];
    autoChat.config.enabled = false;
    snap.appState.autoChat = autoChat;
    const savedButOff = stepById(deriveSetupSteps(snap), 'auto-chat');
    expect(savedButOff.done).toBe(false);
    expect(savedButOff.statusLabel).toBe('Messages saved, off');

    autoChat.config.enabled = true;
    const on = stepById(deriveSetupSteps(snap), 'auto-chat');
    expect(on.done).toBe(true);
    expect(on.statusLabel).toBe('1 message');
  });

  it('treats idle auto-start or tray launch as running unattended', () => {
    const idle = freshSnapshot();
    idle.desktopConfig.autoStartOnIdleEnabled = true;
    const idleStep = stepById(deriveSetupSteps(idle), 'background');
    expect(idleStep.done).toBe(true);
    expect(idleStep.detail).toContain(String(idle.desktopConfig.autoStartOnIdleMinutes));

    const tray = freshSnapshot();
    tray.desktopConfig.startMinimizedToTray = true;
    expect(stepById(deriveSetupSteps(tray), 'background').done).toBe(true);
  });

  it('opens at the first outstanding step so a part-way setup is not re-walked', () => {
    const snap = freshSnapshot();
    snap.desktopConfig.roles = ['watch'];
    snap.status.hasSavedSessionCookie = true;
    snap.status.browserAuth = { phase: 'connected', extensionDetected: true };
    snap.appState.keeperConfig.priorityChannels = ['xqc'];
    const steps = deriveSetupSteps(snap);
    expect(steps[firstUnfinishedSetupStepIndex(steps)].id).toBe('drops');

    // Fully set up: back to the welcome page, with nothing outstanding.
    snap.appState.keeperConfig.autoDropsEnabled = true;
    snap.appState.keeperConfig.autoClaimEnabled = true;
    snap.appState.keeperConfig.autoClaimDropsEnabled = true;
    const allDone = deriveSetupSteps(snap);
    expect(countSetupStepsRemaining(allDone)).toBe(0);
    expect(firstUnfinishedSetupStepIndex(allDone)).toBe(0);
  });
});

describe('setup guide first-run flag', () => {
  it('defaults to "not seen" on a brand-new profile', () => {
    expect(createDefaultDesktopConfig().setupGuideCompleted).toBe(false);
    expect(normalizeDesktopConfig(null).setupGuideCompleted).toBe(false);
  });

  it('round-trips the stored flag', () => {
    expect(normalizeDesktopConfig({ setupGuideCompleted: true }).setupGuideCompleted).toBe(true);
    expect(normalizeDesktopConfig({ setupGuideCompleted: 'yes' }).setupGuideCompleted).toBe(false);
  });

  it('only pops the guide up by itself while the flag is unset', () => {
    const fresh = createDefaultDesktopConfig();
    expect(shouldOpenSetupGuideOnLaunch(fresh)).toBe(true);
    expect(shouldOpenSetupGuideOnLaunch({ ...fresh, setupGuideCompleted: true })).toBe(false);
  });

  it('recognizes a config file written before the guide existed', () => {
    expect(configPredatesSetupGuide({ workerMode: 'hidden' })).toBe(true);
    expect(configPredatesSetupGuide({ setupGuideCompleted: false })).toBe(false);
    expect(configPredatesSetupGuide(null)).toBe(false);
    expect(configPredatesSetupGuide('nonsense')).toBe(false);
  });
});

describe('setup guide rendering', () => {
  it('renders the step rail, the current step and the first outstanding step', () => {
    const snap = freshSnapshot();
    snap.desktopConfig.roles = ['watch'];
    snap.status.hasSavedSessionCookie = true;
    snap.status.browserAuth = { phase: 'connected', extensionDetected: true };
    const html = renderToStaticMarkup(
      createElement(SetupGuide, {
        snapshot: snap,
        onDispatch: okDispatch,
        onNavigateTab: noop,
        onClose: noop,
      }),
    );
    // Opens on the first thing still to do, not on the welcome page.
    expect(html).toContain('Channels to farm');
    expect(html).toContain('Required');
    expect(html).toContain('No channels yet');
    // Every step is reachable from the rail.
    for (const step of deriveSetupSteps(snap)) {
      expect(html).toContain(step.title);
    }
    expect(html).toContain('Skip setup');
  });

  it('offers the guide again from Settings, so it is not a one-time-only screen', async () => {
    const snap = freshSnapshot();
    const dialog = async (): Promise<{ ok: true }> => ({ ok: true });
    const html = renderToStaticMarkup(
      createElement(SettingsTab, {
        state: snap.appState,
        desktopConfig: snap.desktopConfig,
        status: snap.status,
        initialSection: 'app',
        onUpdateUiPrefs: okDispatch,
        onUpdateStreakResetHour: okDispatch,
        onUpdateKeeperConfig: okDispatch,
        onUpdateDesktopConfig: okDispatch,
        onExportJsonDialog: dialog,
        onImportJsonDialog: dialog,
        onExportCsvDialog: dialog,
        onOpenSetupGuide: noop,
      }),
    );
    expect(html).toContain('Open setup guide');
  });

  it('renders every step body, each with the action that finishes it', () => {
    const snap = freshSnapshot();
    const render = (): string =>
      renderToStaticMarkup(
        createElement(SetupGuide, {
          snapshot: structuredClone(snap),
          onDispatch: okDispatch,
          onNavigateTab: noop,
          onClose: noop,
        }),
      );

    // The guide always lands on the next outstanding step, so completing them
    // one at a time walks the whole flow.
    expect(render()).toContain('I moderate');

    snap.desktopConfig.roles = ['watch', 'mod'];
    expect(render()).toContain('Sign in with email &amp; password');

    snap.status.hasSavedSessionCookie = true;
    expect(render()).toContain('Load unpacked');

    snap.status.browserAuth = { phase: 'connected', extensionDetected: true };
    expect(render()).toContain('Pick channels');

    snap.appState.keeperConfig.priorityChannels = ['xqc'];
    expect(render()).toContain('Automatic drop farming');

    snap.appState.keeperConfig.autoDropsEnabled = true;
    expect(render()).toContain('Auto-claim finished drops');

    // Optional steps never block, so the guide now opens on the welcome page;
    // the rail still reaches them.
    snap.appState.keeperConfig.autoClaimEnabled = true;
    snap.appState.keeperConfig.autoClaimDropsEnabled = true;
    const finished = render();
    expect(finished).toContain('Welcome');
    expect(finished).toContain('Auto-Chat');
    expect(finished).toContain('Running unattended');
    expect(finished).toContain('All set');
  });

  it('shows a finished step as done rather than asking for it again', () => {
    const snap = freshSnapshot();
    snap.desktopConfig.roles = ['watch'];
    snap.appState.keeperConfig.priorityChannels = ['xqc'];
    snap.appState.keeperConfig.autoDropsEnabled = true;
    snap.appState.keeperConfig.autoClaimEnabled = true;
    snap.appState.keeperConfig.autoClaimDropsEnabled = true;
    snap.status.hasSavedSessionCookie = true;
    snap.status.browserAuth = { phase: 'connected', extensionDetected: true };
    const html = renderToStaticMarkup(
      createElement(SetupGuide, {
        snapshot: snap,
        onDispatch: okDispatch,
        onNavigateTab: noop,
        onClose: noop,
      }),
    );
    // Nothing outstanding, so it opens on the welcome page and says so.
    expect(html).toContain('Welcome');
    expect(html).toContain('already set up');
    expect(html).toContain('kd-onboard-rail-item-done');
  });
});
