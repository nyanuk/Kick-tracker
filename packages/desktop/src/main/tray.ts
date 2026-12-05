import { Menu, Tray, nativeImage, type MenuItemConstructorOptions } from 'electron';
import type { AppState } from '@kick-tracker/core';
import type { DesktopWorkerMode } from '../shared/desktopConfig.js';
import type { DesktopRendererAction, DesktopStateSnapshot } from '../shared/ipc.js';

function normalizeSlug(slug: string | null | undefined): string | null {
  if (typeof slug !== 'string') return null;
  const trimmed = slug.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Format the Windows system tray hover tooltip concisely within Windows' 127-char limit.
 * Examples:
 * - `Kick Tracker • Lvl 63 (75%) • Watching #1 xqc`
 * - `Kick Tracker • Lvl 63 (75%) • Stopped`
 * - `Kick Tracker • Auth Needed`
 * - `Kick Tracker • Account 2 • Lvl 7 (12%) • Watching xqc`
 */
export function buildTrayTooltip(appState: AppState, accountLabel?: string | null): string {
  const parts: string[] = ['Kick Tracker'];
  if (accountLabel) parts.push(accountLabel);

  if (appState.profileProgress) {
    const level = appState.profileProgress.level;
    const pct = appState.profileProgress.percentToNextLevel;
    const pctText =
      typeof pct === 'number' && Number.isFinite(pct) ? ` (${Math.round(pct)}%)` : '';
    parts.push(`Lvl ${level}${pctText}`);
  }

  let statusText: string;
  if (appState.keeperRuntime.playbackState === 'auth_blocked') {
    statusText = 'Auth Needed';
  } else if (!appState.keeperConfig.enabled) {
    statusText = 'Stopped';
  } else if (appState.keeperRuntime.playbackState === 'offline') {
    statusText = 'Offline';
  } else {
    const activeSlug = normalizeSlug(appState.keeperRuntime.activeChannelSlug);
    if (activeSlug) {
      const priorityIndex = appState.keeperConfig.priorityChannels.findIndex(
        (raw) => normalizeSlug(raw) === activeSlug,
      );
      statusText =
        priorityIndex >= 0
          ? `Watching #${priorityIndex + 1} ${appState.keeperRuntime.activeChannelSlug}`
          : `Watching ${appState.keeperRuntime.activeChannelSlug}`;
    } else {
      statusText = 'Idle';
    }
  }

  parts.push(statusText);
  return parts.join(' • ').slice(0, 127);
}

export interface TrayControllerOptions {
  iconPath: string;
  onOpenDashboard: () => void;
  onDispatchAction: (action: DesktopRendererAction) => Promise<unknown>;
  onQuit: () => void;
}

export interface TrayController {
  update(snapshot: DesktopStateSnapshot): void;
  destroy(): void;
}

const WORKER_MODE_OPTIONS: ReadonlyArray<{ mode: DesktopWorkerMode; label: string }> = [
  { mode: 'hidden', label: 'Hidden (Default)' },
  { mode: 'offscreen_1fps', label: 'Offscreen (1 FPS)' },
  { mode: 'micro_window', label: 'Micro Window (180x110)' },
];

/**
 * Create the Windows system tray icon, tooltip updater, and dynamic context menu.
 */
export function createTrayController(options: TrayControllerOptions): TrayController {
  const icon = nativeImage.createFromPath(options.iconPath);
  const tray = new Tray(icon);
  tray.setToolTip('Kick Tracker');

  tray.on('click', () => {
    options.onOpenDashboard();
  });
  tray.on('double-click', () => {
    options.onOpenDashboard();
  });

  // Skip native tooltip/menu rebuilds when nothing user-visible changed; snapshots
  // arrive every poll tick but the menu only depends on a handful of fields.
  let lastTooltip: string | null = null;
  let lastMenuKey: string | null = null;

  function update(snapshot: DesktopStateSnapshot): void {
    const { appState, desktopConfig, status } = snapshot;
    const accounts = snapshot.accounts ?? [];
    const enabledAccounts = accounts.filter((acc) => acc.enabled);
    const multiAccount = enabledAccounts.length > 1;
    const activeAccount = accounts.find((acc) => acc.id === snapshot.accountId);
    const tooltip = buildTrayTooltip(
      appState,
      multiAccount ? (activeAccount?.username ?? activeAccount?.label ?? null) : null,
    );
    if (tooltip !== lastTooltip) {
      lastTooltip = tooltip;
      tray.setToolTip(tooltip);
    }

    const menuKey = [
      appState.keeperConfig.enabled,
      status.isKickWindowVisible,
      status.isPreviewUnmuted,
      desktopConfig.resourceSaverEnabled,
      desktopConfig.workerMode,
      snapshot.accountId ?? '',
      enabledAccounts
        .map((acc) => `${acc.id}:${acc.label}:${acc.farming ? 1 : 0}`)
        .join(','),
    ].join('|');
    if (menuKey === lastMenuKey) {
      return;
    }
    lastMenuKey = menuKey;

    const audioMenuItem: MenuItemConstructorOptions = status.isKickWindowVisible
      ? {
          label: status.isPreviewUnmuted ? 'Mute Preview' : 'Unmute Preview',
          click: () => {
            void options.onDispatchAction({
              type: 'SET_PREVIEW_UNMUTED',
              unmuted: !status.isPreviewUnmuted,
            });
          },
        }
      : {
          label: 'Audio: Muted in Background',
          enabled: false,
        };

    const template: MenuItemConstructorOptions[] = [
      {
        label: appState.keeperConfig.enabled
          ? 'Stop Background Player'
          : 'Start Background Player',
        click: () => {
          void options.onDispatchAction({
            type: appState.keeperConfig.enabled ? 'KEEPER_STOP' : 'KEEPER_START',
          });
        },
      },
      {
        label: 'Open Dashboard',
        click: () => {
          options.onOpenDashboard();
        },
      },
      {
        label: status.isKickWindowVisible ? 'Hide Kick Window' : 'Show Kick Window',
        click: () => {
          void options.onDispatchAction({
            type: 'TOGGLE_KICK_WINDOW',
            visible: !status.isKickWindowVisible,
          });
        },
      },
      { type: 'separator' },
      {
        label: `Resource Saver (${desktopConfig.resourceSaverEnabled ? 'ON' : 'OFF'})`,
        type: 'checkbox',
        checked: desktopConfig.resourceSaverEnabled,
        click: () => {
          void options.onDispatchAction({
            type: 'UPDATE_DESKTOP_CONFIG',
            patch: { resourceSaverEnabled: !desktopConfig.resourceSaverEnabled },
          });
        },
      },
      {
        label: 'Worker Mode',
        submenu: WORKER_MODE_OPTIONS.map((item) => ({
          label: item.label,
          type: 'radio' as const,
          checked: desktopConfig.workerMode === item.mode,
          click: () => {
            void options.onDispatchAction({
              type: 'UPDATE_DESKTOP_CONFIG',
              patch: { workerMode: item.mode },
            });
          },
        })),
      },
      audioMenuItem,
    ];

    if (multiAccount) {
      template.push({ type: 'separator' }, {
        label: 'Accounts',
        submenu: enabledAccounts.flatMap((acc): MenuItemConstructorOptions[] => [
          {
            label: `${acc.username ?? acc.label}${acc.farming ? ' — farming' : ''}`,
            type: 'radio' as const,
            checked: acc.id === snapshot.accountId,
            click: () => {
              void options.onDispatchAction({
                type: 'SET_ACTIVE_KICK_ACCOUNT',
                accountId: acc.id,
              });
            },
          },
          {
            label: acc.farming ? `  Stop ${acc.label}` : `  Start ${acc.label}`,
            click: () => {
              void options.onDispatchAction({
                type: 'FOR_ACCOUNT',
                accountId: acc.id,
                action: { type: acc.farming ? 'KEEPER_STOP' : 'KEEPER_START' },
              });
            },
          },
        ]),
      });
    }

    template.push(
      { type: 'separator' },
      {
        label: 'Quit Kick Tracker',
        click: () => {
          options.onQuit();
        },
      },
    );

    tray.setContextMenu(Menu.buildFromTemplate(template));
  }

  return {
    update,
    destroy(): void {
      tray.destroy();
    },
  };
}
