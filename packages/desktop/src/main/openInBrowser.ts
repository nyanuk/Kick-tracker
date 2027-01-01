import { shell } from 'electron';
import type { BrowserLoginTarget, NamedBrowserTarget } from '../shared/ipc.js';
import { openUrlInBrave } from './namedBrowsers.js';

/**
 * Open a URL in a browser the user picked by name. Edge registers the
 * `microsoft-edge:` protocol on every Windows install; Brave registers no
 * protocol of its own, so it is launched from its executable.
 */
export async function openUrlInNamedBrowser(
  browser: NamedBrowserTarget,
  url: string,
): Promise<void> {
  if (browser === 'edge') {
    await shell.openExternal(`microsoft-edge:${url}`);
    return;
  }
  await openUrlInBrave(url);
}

/** Open a URL in the picked browser, or in the user's default one. */
export async function openUrlInTarget(
  browser: BrowserLoginTarget | undefined,
  url: string,
): Promise<void> {
  if (browser && browser !== 'default') {
    await openUrlInNamedBrowser(browser, url);
    return;
  }
  await shell.openExternal(url);
}
