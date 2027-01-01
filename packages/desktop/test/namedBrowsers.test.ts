import { describe, expect, it } from 'vitest';
import {
  braveCandidatePaths,
  findBraveExecutable,
  NAMED_BROWSER_EXTENSIONS_URLS,
  openUrlInBrave,
  parseRegQueryDefaultValue,
  unquotePath,
} from '../src/main/namedBrowsers.js';

const WIN_ENV = {
  ProgramFiles: 'C:\\Program Files',
  'ProgramFiles(x86)': 'C:\\Program Files (x86)',
  LOCALAPPDATA: 'C:\\Users\\Someone\\AppData\\Local',
} as NodeJS.ProcessEnv;

describe('named browsers', () => {
  it('parses the default value out of reg query output', () => {
    const stdout = [
      '',
      'HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\brave.exe',
      '    (Default)    REG_SZ    C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
      '',
    ].join('\r\n');
    expect(parseRegQueryDefaultValue(stdout)).toBe(
      'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
    );
    expect(parseRegQueryDefaultValue('ERROR: The system was unable to find')).toBeNull();
  });

  it('strips quotes around registry paths', () => {
    expect(unquotePath('"C:\\Program Files\\x\\brave.exe"')).toBe('C:\\Program Files\\x\\brave.exe');
    expect(unquotePath(null)).toBe('');
  });

  it('lists the per-machine and per-user Brave install paths', () => {
    expect(braveCandidatePaths(WIN_ENV)).toEqual([
      'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
      'C:\\Program Files (x86)\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
      'C:\\Users\\Someone\\AppData\\Local\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
    ]);
  });

  it('prefers the App Paths registry entry over the standard folders', async () => {
    const registered = 'D:\\Portable\\Brave\\brave.exe';
    const queried: string[] = [];
    const found = await findBraveExecutable({
      platform: 'win32',
      env: WIN_ENV,
      queryRegistryDefault: async (key) => {
        queried.push(key);
        return key.startsWith('HKCU') ? null : `"${registered}"`;
      },
      fileExists: (filePath) => filePath === registered,
    });

    expect(found).toBe(registered);
    expect(queried[0]).toContain('HKCU');
  });

  it('falls back to the standard install folders', async () => {
    const expected = 'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe';
    const found = await findBraveExecutable({
      platform: 'win32',
      env: WIN_ENV,
      queryRegistryDefault: async () => null,
      fileExists: (filePath) => filePath === expected,
    });
    expect(found).toBe(expected);
  });

  it('reports no Brave when it is not installed, and never looks outside Windows', async () => {
    expect(
      await findBraveExecutable({
        platform: 'win32',
        env: WIN_ENV,
        queryRegistryDefault: async () => null,
        fileExists: () => false,
      }),
    ).toBeNull();

    expect(
      await findBraveExecutable({
        platform: 'darwin',
        env: WIN_ENV,
        queryRegistryDefault: async () => {
          throw new Error('should not be queried');
        },
        fileExists: () => true,
      }),
    ).toBeNull();
  });

  it('launches Brave with the handoff url, and explains itself when Brave is missing', async () => {
    const exe = 'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe';
    const launched: Array<[string, string]> = [];
    await openUrlInBrave('https://kick.com/?kt_desktop_port=1', {
      platform: 'win32',
      env: WIN_ENV,
      queryRegistryDefault: async () => exe,
      fileExists: (filePath) => filePath === exe,
      launch: (exePath, url) => launched.push([exePath, url]),
    });
    expect(launched).toEqual([[exe, 'https://kick.com/?kt_desktop_port=1']]);

    await expect(
      openUrlInBrave('https://kick.com/', {
        platform: 'win32',
        env: WIN_ENV,
        queryRegistryDefault: async () => null,
        fileExists: () => false,
        launch: () => {
          throw new Error('should not launch');
        },
      }),
    ).rejects.toThrow(/Brave was not found/);
  });

  it('knows each named browser logs its extensions page', () => {
    expect(NAMED_BROWSER_EXTENSIONS_URLS.brave).toBe('brave://extensions');
    expect(NAMED_BROWSER_EXTENSIONS_URLS.edge).toBe('edge://extensions');
  });
});
