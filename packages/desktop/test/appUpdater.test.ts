import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  GITHUB_LATEST_RELEASE_API,
  GITHUB_RELEASES_URL,
  PRIVATE_REPO_ERROR,
  checkForAppUpdate,
  compareSemver,
  downloadInstallerToTemp,
} from '../src/main/appUpdater.js';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'kick-desktop-updater-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0, tempDirs.length).map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const INSTALLER_API_URL = 'https://api.github.com/repos/nyanuk/Kick-tracker/releases/assets/2';
const INSTALLER_BROWSER_URL =
  'https://github.com/nyanuk/Kick-tracker/releases/download/v0.3.0/Kick-Tracker-Setup.exe';
const RELEASE_HTML_URL = 'https://github.com/nyanuk/Kick-tracker/releases/tag/v0.3.0';

const RELEASE_BODY = {
  tag_name: 'v0.3.0',
  html_url: RELEASE_HTML_URL,
  assets: [
    {
      name: 'latest.yml',
      url: 'https://api.github.com/repos/nyanuk/Kick-tracker/releases/assets/1',
      browser_download_url: 'https://github.com/nyanuk/Kick-tracker/releases/download/v0.3.0/latest.yml',
    },
    {
      name: 'Kick-Tracker-Setup.exe',
      url: INSTALLER_API_URL,
      browser_download_url: INSTALLER_BROWSER_URL,
    },
  ],
};

function mockFetch(impl: () => Response | Promise<Response>) {
  return vi.fn(async (_input: string | URL | Request, _init?: RequestInit) => impl());
}

type FetchMock = ReturnType<typeof mockFetch>;

function asFetch(fetchMock: FetchMock): typeof fetch {
  return fetchMock as unknown as typeof fetch;
}

function headersOf(fetchMock: FetchMock, call = 0): Record<string, string> {
  const init = fetchMock.mock.calls[call]?.[1];
  return (init?.headers ?? {}) as Record<string, string>;
}

describe('compareSemver', () => {
  it('compares numeric major.minor.patch and strips a leading v', () => {
    expect(compareSemver('0.2.0', '0.2.0')).toBe(0);
    expect(compareSemver('v0.2.0', '0.2.0')).toBe(0);
    expect(compareSemver('0.3.0', '0.2.9')).toBeGreaterThan(0);
    expect(compareSemver('0.2.10', '0.2.9')).toBeGreaterThan(0);
    expect(compareSemver('1.0.0', 'v2.0.0')).toBeLessThan(0);
    expect(compareSemver('1.2', '1.2.0')).toBe(0);
  });
});

describe('checkForAppUpdate', () => {
  it('reports an available update with the public browser download URL when no token is set', async () => {
    const fetchMock = mockFetch(() => jsonResponse(RELEASE_BODY));
    const result = await checkForAppUpdate('0.2.0', null, asFetch(fetchMock));

    // The web page comes first; here it does not help, so the API is asked.
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1]?.[0]).toBe(GITHUB_LATEST_RELEASE_API);
    const headers = headersOf(fetchMock, 1);
    expect(headers.Accept).toBe('application/vnd.github+json');
    expect(headers['User-Agent']).toBe('KickTracker');
    expect(headers.Authorization).toBeUndefined();

    expect(result).toEqual({
      ok: true,
      currentVersion: '0.2.0',
      latestVersion: '0.3.0',
      updateAvailable: true,
      releaseUrl: RELEASE_HTML_URL,
      downloadUrl: INSTALLER_BROWSER_URL,
      sha256: null,
    });
  });

  it('sends the token and prefers the API asset URL when a token is set', async () => {
    const fetchMock = mockFetch(() => jsonResponse(RELEASE_BODY));
    const result = await checkForAppUpdate('0.2.0', ' ghp_test ', asFetch(fetchMock));

    expect(headersOf(fetchMock).Authorization).toBe('Bearer ghp_test');
    expect(result.ok).toBe(true);
    expect(result.downloadUrl).toBe(INSTALLER_API_URL);
  });

  it('reports up to date when the latest release is not newer', async () => {
    const fetchMock = mockFetch(() => jsonResponse(RELEASE_BODY));
    const result = await checkForAppUpdate('0.3.0', null, asFetch(fetchMock));
    expect(result.ok).toBe(true);
    expect(result.updateAvailable).toBe(false);
  });

  it('returns null downloadUrl when the installer asset is missing', async () => {
    const fetchMock = mockFetch(() => jsonResponse({ ...RELEASE_BODY, assets: [] }));
    const result = await checkForAppUpdate('0.2.0', null, asFetch(fetchMock));
    expect(result.ok).toBe(true);
    expect(result.updateAvailable).toBe(true);
    expect(result.downloadUrl).toBeNull();
  });

  it.each([401, 404])('explains private repos on HTTP %i without a token', async (status) => {
    const fetchMock = mockFetch(() => jsonResponse({ message: 'Not Found' }, status));
    const result = await checkForAppUpdate('0.2.0', null, asFetch(fetchMock));
    expect(result).toEqual({
      ok: false,
      currentVersion: '0.2.0',
      latestVersion: null,
      updateAvailable: false,
      releaseUrl: GITHUB_RELEASES_URL,
      downloadUrl: null,
      error: PRIVATE_REPO_ERROR,
    });
  });

  it('returns a generic HTTP error on 404 when a token is set', async () => {
    const fetchMock = mockFetch(() => jsonResponse({ message: 'Not Found' }, 404));
    const result = await checkForAppUpdate('0.2.0', 'ghp_test', asFetch(fetchMock));
    expect(result.ok).toBe(false);
    expect(result.error).not.toBe(PRIVATE_REPO_ERROR);
    expect(result.error).toContain('404');
  });

  it('returns ok: false on network errors', async () => {
    const fetchMock = mockFetch(() => {
      throw new Error('offline');
    });
    const result = await checkForAppUpdate('0.2.0', null, asFetch(fetchMock));
    expect(result.ok).toBe(false);
    expect(result.error).toBe('offline');
  });
});

describe('downloadInstallerToTemp', () => {
  it('downloads a public asset without auth headers', async () => {
    const dir = await makeTempDir();
    const fetchMock = mockFetch(() => new Response(new Uint8Array([1, 2, 3])));

    const installerPath = await downloadInstallerToTemp(
      INSTALLER_BROWSER_URL,
      dir,
      null,
      asFetch(fetchMock),
    );

    expect(installerPath).toBe(path.join(dir, 'Kick-Tracker-Setup.exe'));
    expect(fetchMock.mock.calls[0]?.[0]).toBe(INSTALLER_BROWSER_URL);
    expect(headersOf(fetchMock).Authorization).toBeUndefined();
    expect([...(await fs.readFile(installerPath))]).toEqual([1, 2, 3]);
  });

  it('sends token and octet-stream Accept for GitHub API asset URLs', async () => {
    const dir = await makeTempDir();
    const fetchMock = mockFetch(() => new Response(new Uint8Array([9])));

    await downloadInstallerToTemp(INSTALLER_API_URL, dir, 'ghp_test', asFetch(fetchMock));

    const headers = headersOf(fetchMock);
    expect(headers.Authorization).toBe('Bearer ghp_test');
    expect(headers.Accept).toBe('application/octet-stream');
  });

  it('does not send the token to non-API URLs', async () => {
    const dir = await makeTempDir();
    const fetchMock = mockFetch(() => new Response(new Uint8Array([9])));

    await downloadInstallerToTemp(INSTALLER_BROWSER_URL, dir, 'ghp_test', asFetch(fetchMock));

    expect(headersOf(fetchMock).Authorization).toBeUndefined();
  });

  it('rejects non-GitHub URLs and failed downloads', async () => {
    const dir = await makeTempDir();
    const fetchMock = mockFetch(() => new Response('nope', { status: 403 }));

    await expect(
      downloadInstallerToTemp('https://evil.example/setup.exe', dir, null, asFetch(fetchMock)),
    ).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();

    await expect(
      downloadInstallerToTemp(INSTALLER_BROWSER_URL, dir, null, asFetch(fetchMock)),
    ).rejects.toThrow('403');
  });
});

describe('reading the release pages', () => {
  const SHA = 'a'.repeat(64);
  const limited = (sum: Response) =>
    vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.startsWith('https://api.github.com/')) return jsonResponse({}, 403);
      if (url.endsWith('.sha256')) return sum;
      const page = new Response('<html>');
      Object.defineProperty(page, 'url', {
        value: 'https://github.com/nyanuk/kicker/releases/tag/v0.3.0',
      });
      return page;
    }) as unknown as typeof fetch;

  it('reads the version and checksum from the release pages', async () => {
    const result = await checkForAppUpdate('0.2.0', null, limited(new Response(`${SHA}  Kick-Tracker-Setup.exe\n`)));
    expect(result).toMatchObject({
      ok: true,
      latestVersion: '0.3.0',
      updateAvailable: true,
      downloadUrl: INSTALLER_BROWSER_URL,
      sha256: SHA,
    });
  });

  it('leaves the API alone when the pages have the answer', async () => {
    const fetchImpl = limited(new Response(SHA));
    await checkForAppUpdate('0.2.0', null, fetchImpl);
    await checkForAppUpdate('0.3.0', null, fetchImpl);
    const asked = vi.mocked(fetchImpl).mock.calls.map(([url]) => String(url));
    expect(asked).toHaveLength(3);
    expect(asked.some((url) => url.includes('api.github.com'))).toBe(false);
  });

  it('still tells about the update when there is no checksum file', async () => {
    const result = await checkForAppUpdate('0.2.0', null, limited(new Response('', { status: 404 })));
    expect(result).toMatchObject({ ok: true, updateAvailable: true, sha256: null });
  });
});

it('reports download progress up to the full size', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'kicker-progress-'));
  tempDirs.push(dir);
  const progress = vi.fn();
  const body = new Response(new Uint8Array([1, 2, 3]), { headers: { 'Content-Length': '3' } });
  await downloadInstallerToTemp(INSTALLER_BROWSER_URL, dir, null, mockFetch(() => body), progress);
  expect(progress).toHaveBeenLastCalledWith(3, 3);
});
