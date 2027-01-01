/**
 * Labels for the browsers Kick Tracker can open by name. Shared so the
 * renderer's buttons and the main process's status messages never drift apart.
 */

import type { NamedBrowserTarget } from './ipc.js';

/** Browsers offered as an explicit sign-in target, in the order they are shown. */
export const NAMED_BROWSER_TARGETS: readonly NamedBrowserTarget[] = ['edge', 'brave'];

/** Whether a value names a browser Kick Tracker can launch by name. */
export function isNamedBrowserTarget(value: unknown): value is NamedBrowserTarget {
  return NAMED_BROWSER_TARGETS.some((target) => target === value);
}

/** Human-readable name of each browser we can launch by name. */
export const NAMED_BROWSER_NAMES: Record<NamedBrowserTarget, string> = {
  edge: 'Microsoft Edge',
  brave: 'Brave',
};

/** Short label for buttons. */
export const NAMED_BROWSER_SHORT_NAMES: Record<NamedBrowserTarget, string> = {
  edge: 'Edge',
  brave: 'Brave',
};

/** Extensions page of each browser we can launch by name, for the setup guide. */
export const NAMED_BROWSER_EXTENSIONS_URLS: Record<NamedBrowserTarget, string> = {
  edge: 'edge://extensions',
  brave: 'brave://extensions',
};
