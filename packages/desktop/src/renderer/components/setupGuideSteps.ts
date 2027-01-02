import type { DesktopConfig } from '../../shared/desktopConfig.js';
import type { DesktopStateSnapshot } from '../../shared/ipc.js';

/** Steps of the first-run setup guide, in the order they are shown. */
export type SetupStepId =
  | 'welcome'
  | 'role'
  | 'account'
  | 'extension'
  | 'channels'
  | 'drops'
  | 'rewards'
  | 'auto-chat'
  | 'background'
  | 'done';

/**
 * How much a step matters:
 * - `required` — the app does nothing useful until it is set up.
 * - `recommended` — the app works without it, but not the way it is meant to.
 * - `optional` — a nice extra.
 * - `none` — the welcome and finish pages, which have nothing to configure.
 */
export type SetupStepRequirement = 'required' | 'recommended' | 'optional' | 'none';

export interface SetupStep {
  id: SetupStepId;
  /** Title shown in the step rail and above the step body. */
  title: string;
  /** One line under the title saying what the step is for. */
  blurb: string;
  requirement: SetupStepRequirement;
  /** True when this piece is already set up, so the step can be skipped. */
  done: boolean;
  /** Short status pill text, e.g. "Signed in" or "No channels yet". */
  statusLabel: string;
  /** What is configured right now, for the step body. */
  detail: string;
}

export const SETUP_STEP_IDS: readonly SetupStepId[] = [
  'welcome',
  'role',
  'account',
  'extension',
  'channels',
  'drops',
  'rewards',
  'auto-chat',
  'background',
  'done',
];

/**
 * Whether the guide should pop up by itself. Only ever true once per profile:
 * closing the guide stores the flag, and a config file from before the guide
 * existed is upgraded to "seen" when it is read.
 */
export function shouldOpenSetupGuideOnLaunch(config: DesktopConfig): boolean {
  return !config.setupGuideCompleted;
}

/** A step the user still has to act on for the app to work as intended. */
function blocksSetup(step: SetupStep): boolean {
  return !step.done && (step.requirement === 'required' || step.requirement === 'recommended');
}

/** How many required/recommended steps are still not set up. */
export function countSetupStepsRemaining(steps: readonly SetupStep[]): number {
  return steps.filter(blocksSetup).length;
}

/**
 * Where to open the guide: the first step that still needs attention, so a
 * part-way-set-up user is not walked through what already works. Falls back to
 * the welcome page when nothing is outstanding.
 */
export function firstUnfinishedSetupStepIndex(steps: readonly SetupStep[]): number {
  const index = steps.findIndex(blocksSetup);
  return index === -1 ? 0 : index;
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/**
 * Read the live snapshot and work out, for every setup step, whether that piece
 * of the app is already configured. Pure so the guide and its tests agree on
 * what "already done" means.
 */
export function deriveSetupSteps(snapshot: DesktopStateSnapshot): SetupStep[] {
  const { appState, desktopConfig, status } = snapshot;
  const keeper = appState.keeperConfig;
  const autoChat = appState.autoChat?.config;

  const signedIn = status.hasSavedSessionCookie || appState.profileProgress !== null;
  const username = appState.profileProgress?.username ?? null;

  // The companion extension only ever checks in during a browser sign-in, so
  // that is the one moment the app can prove it is installed.
  const extensionSeen = status.browserAuth?.extensionDetected === true;

  const priorityCount = keeper.priorityChannels.length;
  const fallbackCount = keeper.fallbackChannels.length;
  const hasFallbackCategory =
    keeper.fallbackMode === 'category' && (keeper.fallbackCategory ?? '').trim() !== '';
  const hasWatchTarget = priorityCount > 0 || fallbackCount > 0 || hasFallbackCategory;

  const autoClaimCount = [keeper.autoClaimEnabled, keeper.autoClaimDropsEnabled].filter(
    Boolean,
  ).length;

  const autoChatMessages = autoChat?.messages.length ?? 0;
  const autoChatReady = Boolean(autoChat?.enabled) && autoChatMessages > 0;

  const unattendedOn = desktopConfig.autoStartOnIdleEnabled || desktopConfig.startMinimizedToTray;

  return [
    {
      id: 'welcome',
      title: 'Welcome',
      blurb: 'What Kicker does, and what it needs from you.',
      requirement: 'none',
      done: true,
      statusLabel: '',
      detail:
        'Kicker farms Kick watch time in the background, claims your daily and 3-hour rewards, and tracks drops, badges and emotes. Setting it up takes a couple of minutes.',
    },
    {
      id: 'role',
      title: 'What you do on Kick',
      blurb: 'Pick one or more, and the app shows the tools for it.',
      requirement: 'recommended',
      done: desktopConfig.roles.length > 0,
      statusLabel:
        desktopConfig.roles.length > 0
          ? desktopConfig.roles.map((role) => role[0].toUpperCase() + role.slice(1)).join(', ')
          : 'Not picked yet',
      detail: 'You can change this later in Settings, under Watch, Mod & Stream.',
    },
    {
      id: 'account',
      title: 'Your Kick account',
      blurb: 'Sign in so the app can read your level, rewards and drops.',
      requirement: 'required',
      done: signedIn,
      statusLabel: signedIn ? 'Signed in' : 'Not signed in',
      detail: signedIn
        ? username
          ? `Signed in as ${username}. Your session is saved and renewed automatically.`
          : 'A Kick session is saved. Your profile syncs on the next background player run.'
        : 'Nothing works until the app has a Kick session. Email and password signs you in right here; Google or Apple accounts go through your browser.',
    },
    {
      id: 'extension',
      title: 'Browser extension',
      blurb: 'Needed for Google/Apple sign-in and browser watch-time crediting.',
      requirement: 'recommended',
      done: extensionSeen,
      statusLabel: extensionSeen ? 'Connected' : 'Not connected yet',
      detail: extensionSeen
        ? 'The companion extension has checked in from your browser, so browser sign-in works in one click.'
        : 'Chrome blocks apps from reading its cookies, so signing in with Google or Apple needs the companion extension loaded once. Skip this if you signed in with email and password.',
    },
    {
      id: 'channels',
      title: 'Channels to farm',
      blurb: 'Which streams the background player should sit on.',
      requirement: 'required',
      done: hasWatchTarget,
      statusLabel: hasWatchTarget
        ? priorityCount > 0
          ? plural(priorityCount, 'priority channel', 'priority channels')
          : 'Fallback set'
        : 'No channels yet',
      detail: hasWatchTarget
        ? [
            priorityCount > 0
              ? `Priority: ${keeper.priorityChannels.map((slug) => `#${slug}`).join(', ')}.`
              : null,
            hasFallbackCategory ? `Fallback category: ${keeper.fallbackCategory}.` : null,
            fallbackCount > 0
              ? `${plural(fallbackCount, 'fallback channel', 'fallback channels')} configured.`
              : null,
          ]
            .filter(Boolean)
            .join(' ')
        : 'The background player picks your priority channels first and falls back to a category or your follows when they are offline. Add at least one channel.',
    },
    {
      id: 'drops',
      title: 'Auto-Drops',
      blurb: 'Let the app chase drop campaigns on its own.',
      requirement: 'recommended',
      done: keeper.autoDropsEnabled,
      statusLabel: keeper.autoDropsEnabled ? 'On' : 'Off',
      detail: keeper.autoDropsEnabled
        ? 'The planner picks the campaign that is closest to finishing and parks the background player on an eligible channel.'
        : 'With Auto-Drops on, the app scans Kick drop campaigns, orders them by deadline, and moves the background player to an eligible channel by itself.',
    },
    {
      id: 'rewards',
      title: 'Claiming rewards',
      blurb: 'Open the daily case and drop rewards without you watching.',
      requirement: 'recommended',
      done: autoClaimCount === 2,
      statusLabel:
        autoClaimCount === 2 ? 'On' : autoClaimCount === 1 ? 'Partly on' : 'Off',
      detail:
        autoClaimCount === 2
          ? 'Daily/3-hour cases and finished drops are claimed automatically once they are ready.'
          : 'Both auto-claims start off on purpose. Turn them on to have the daily and 3-hour cases opened, and finished drops claimed, while you are away.',
    },
    {
      id: 'auto-chat',
      title: 'Auto-Chat',
      blurb: 'Send your own lines in chat on a schedule.',
      requirement: 'optional',
      done: autoChatReady,
      statusLabel: autoChatReady
        ? plural(autoChatMessages, 'message', 'messages')
        : autoChatMessages > 0
          ? 'Messages saved, off'
          : 'Not set up',
      detail: autoChatReady
        ? `Auto-Chat is on with ${plural(autoChatMessages, 'message', 'messages')} in rotation.`
        : 'Optional. Auto-Chat posts your own lines at a spread-out interval, optionally only while a stream is live. Leave it off if you would rather chat yourself.',
    },
    {
      id: 'background',
      title: 'Running unattended',
      blurb: 'Start farming on its own and stay out of the way.',
      requirement: 'optional',
      done: unattendedOn,
      statusLabel: unattendedOn ? 'On' : 'Off',
      detail: unattendedOn
        ? [
            desktopConfig.autoStartOnIdleEnabled
              ? `Farming starts after ${desktopConfig.autoStartOnIdleMinutes} minutes of PC inactivity.`
              : null,
            desktopConfig.startMinimizedToTray ? 'The app launches into the system tray.' : null,
          ]
            .filter(Boolean)
            .join(' ')
        : 'Kicker can start farming by itself once your PC goes idle, and launch straight into the system tray so it never steals focus.',
    },
    {
      id: 'done',
      title: 'All set',
      blurb: 'Start the background player and watch the minutes go up.',
      requirement: 'none',
      done: true,
      statusLabel: '',
      detail:
        'You can change any of this later in Settings, and reopen this guide from Settings → About whenever you want.',
    },
  ];
}
