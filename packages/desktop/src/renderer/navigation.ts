import type { TwitchSection } from './tabs/TwitchTab.js';

export type DashboardTabId =
  | 'watch'
  | 'overview'
  | 'drops'
  | 'twitch'
  | 'rewards'
  | 'collectibles'
  | 'channels'
  | 'auto-chat'
  | 'settings'
  | 'badges'
  | 'kick-settings';

export type NavGroupId = 'watch' | 'drops' | 'levels' | 'channels' | 'twitch' | 'settings';

/** One page: a tab, plus which Twitch page when the tab is Twitch. */
export interface NavPage {
  tab: DashboardTabId;
  twitchSection?: TwitchSection;
  label: string;
}

export interface NavGroup {
  id: NavGroupId;
  label: string;
  /** Keyboard shortcut of the group's first page. */
  shortcut: string;
  pages: NavPage[];
}

/** The top menu, with the pages sorted under each entry. */
export const NAV_GROUPS: readonly NavGroup[] = [
  { id: 'watch', label: 'Watch', shortcut: 'Alt+1', pages: [{ tab: 'watch', label: 'Watch' }] },
  {
    id: 'drops',
    label: 'Drops',
    shortcut: 'Alt+3',
    pages: [
      { tab: 'drops', label: 'Kick Drops' },
      { tab: 'twitch', twitchSection: 'drops', label: 'Twitch Drops' },
      { tab: 'badges', label: 'Badge Radar' },
    ],
  },
  {
    id: 'levels',
    label: 'Levels',
    shortcut: 'Alt+2',
    pages: [
      { tab: 'overview', label: 'Overview' },
      { tab: 'rewards', label: 'Rewards' },
      { tab: 'collectibles', label: 'Collectibles' },
    ],
  },
  {
    id: 'channels',
    label: 'Channels',
    shortcut: 'Alt+7',
    pages: [
      { tab: 'channels', label: 'Channels' },
      { tab: 'twitch', twitchSection: 'channels', label: 'Twitch Channels' },
      { tab: 'auto-chat', label: 'Auto-Chat' },
    ],
  },
  {
    id: 'twitch',
    label: 'Twitch',
    shortcut: 'Alt+4',
    pages: [{ tab: 'twitch', twitchSection: 'overview', label: 'Overview' }],
  },
  {
    id: 'settings',
    label: 'Settings',
    shortcut: 'Alt+8',
    pages: [
      { tab: 'settings', label: 'App' },
      { tab: 'kick-settings', label: 'Kick' },
      { tab: 'twitch', twitchSection: 'settings', label: 'Twitch' },
    ],
  },
];

export function isNavPageActive(
  page: NavPage,
  tab: DashboardTabId,
  twitchSection: TwitchSection,
): boolean {
  return page.tab === tab && (tab !== 'twitch' || page.twitchSection === twitchSection);
}

/** The menu entry a page lives under. */
export function navGroupOf(tab: DashboardTabId, twitchSection: TwitchSection): NavGroup {
  return (
    NAV_GROUPS.find((group) =>
      group.pages.some((page) => isNavPageActive(page, tab, twitchSection)),
    ) ?? NAV_GROUPS[0]
  );
}
