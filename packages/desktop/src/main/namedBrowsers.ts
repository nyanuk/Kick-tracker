/**
 * Browsers Kick Tracker can open by name, instead of whatever the user's
 * default is. Edge ships with Windows and has a URL protocol, so it needs no
 * lookup; Brave has to be found on disk before it can be launched.
 */

import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import {
  NAMED_BROWSER_EXTENSIONS_URLS,
  NAMED_BROWSER_NAMES,
} from '../shared/namedBrowsers.js';

export { NAMED_BROWSER_EXTENSIONS_URLS, NAMED_BROWSER_NAMES };

/** Brave registers this on install, per-user first so a user install wins. */
const BRAVE_APP_PATHS_KEYS = [
  'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\brave.exe',
  'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\brave.exe',
];

/** Pull the `(Default)` value out of `reg query <key> /ve` output. */
export function parseRegQueryDefaultValue(stdout: string): string | null {
  const match = /\(Default\)\s+REG_(?:SZ|EXPAND_SZ)\s+(\S.*?)\s*$/im.exec(stdout);
  return match ? match[1] : null;
}

/** Strip the quotes Windows registry paths are sometimes stored with. */
export function unquotePath(value: string | null | undefined): string {
  return (value ?? '').trim().replace(/^"(.*)"$/s, '$1').trim();
}

/** Where Brave installs itself on Windows: per-machine (both bitnesses) and per-user. */
export function braveCandidatePaths(env: NodeJS.ProcessEnv = process.env): string[] {
  const roots = [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA].filter(
    (root): root is string => typeof root === 'string' && root.trim().length > 0,
  );
  return roots.map((root) =>
    path.join(root, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
  );
}

export interface BrowserLookupDeps {
  /** Read a registry key's default value; resolves to null when it is missing. */
  queryRegistryDefault?: (key: string) => Promise<string | null>;
  fileExists?: (filePath: string) => boolean;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  /** Start the browser process; replaced in tests. */
  launch?: (exePath: string, url: string) => void;
}

function regQueryDefault(key: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      'reg',
      ['query', key, '/ve'],
      { windowsHide: true, timeout: 3_000 },
      (err, stdout) => {
        resolve(err ? null : parseRegQueryDefaultValue(String(stdout)));
      },
    );
  });
}

/** Locate brave.exe: App Paths first, then the standard install folders. */
export async function findBraveExecutable(deps: BrowserLookupDeps = {}): Promise<string | null> {
  const platform = deps.platform ?? process.platform;
  if (platform !== 'win32') return null;
  const fileExists = deps.fileExists ?? existsSync;
  const queryRegistryDefault = deps.queryRegistryDefault ?? regQueryDefault;

  for (const key of BRAVE_APP_PATHS_KEYS) {
    const registered = unquotePath(await queryRegistryDefault(key));
    if (registered && fileExists(registered)) return registered;
  }
  for (const candidate of braveCandidatePaths(deps.env)) {
    if (fileExists(candidate)) return candidate;
  }
  return null;
}

/**
 * Open a URL in Brave. Brave has no URL protocol of its own (`brave://` is
 * internal), so the executable is launched directly, detached from this app.
 */
export async function openUrlInBrave(url: string, deps: BrowserLookupDeps = {}): Promise<void> {
  const exePath = await findBraveExecutable(deps);
  if (!exePath) {
    throw new Error(
      'Brave was not found on this PC. Install Brave, or sign in with another browser.',
    );
  }
  const launch =
    deps.launch ??
    ((exe: string, target: string): void => {
      const child = spawn(exe, [target], { detached: true, stdio: 'ignore' });
      child.unref();
    });
  launch(exePath, url);
}
