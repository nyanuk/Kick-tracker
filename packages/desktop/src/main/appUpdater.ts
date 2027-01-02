import fs from 'node:fs/promises';
import path from 'node:path';
import type { DesktopUpdateCheckResult } from '../shared/ipc.js';

export const GITHUB_RELEASES_URL = 'https://github.com/nyanuk/Kick-tracker/releases';
export const GITHUB_LATEST_RELEASE_API =
  'https://api.github.com/repos/nyanuk/Kick-tracker/releases/latest';
export const INSTALLER_ASSET_NAME = 'Kick-Tracker-Setup.exe';
export const PRIVATE_REPO_ERROR =
  'Private repository: add a GitHub token (Contents: Read) or click Open Releases.';

const TRUSTED_DOWNLOAD_HOSTS = new Set(['github.com', 'api.github.com']);

interface GithubReleaseAsset {
  name?: unknown;
  url?: unknown;
  browser_download_url?: unknown;
  digest?: unknown;
}

interface GithubRelease {
  tag_name?: unknown;
  html_url?: unknown;
  assets?: unknown;
}

function parseSemverParts(version: string): [number, number, number] {
  const core = version.trim().replace(/^v/i, '').split(/[-+]/, 1)[0] ?? '';
  const parts = core.split('.').map((part) => {
    const n = Number.parseInt(part, 10);
    return Number.isFinite(n) ? n : 0;
  });
  return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0];
}

/**
 * Compare two `major.minor.patch` versions (leading `v` allowed).
 * Returns a negative number if a < b, positive if a > b, 0 if equal.
 */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemverParts(a);
  const pb = parseSemverParts(b);
  for (let i = 0; i < 3; i += 1) {
    const diff = pa[i] - pb[i];
    if (diff !== 0) return diff < 0 ? -1 : 1;
  }
  return 0;
}

function normalizeToken(token?: string | null): string | null {
  return typeof token === 'string' && token.trim() !== '' ? token.trim() : null;
}

/**
 * The answer from GitHub's ordinary web pages, which is asked first. The API allows
 * 60 requests an hour per internet address, and a shared address uses that up.
 * The checksum is its own small file next to the installer.
 */
async function checkWithoutApi(
  base: DesktopUpdateCheckResult,
  fetchImpl: typeof fetch,
): Promise<DesktopUpdateCheckResult | null> {
  try {
    const headers = { 'User-Agent': 'KickTracker' };
    // "latest" redirects to the page of the newest release, which names its tag.
    const page = await fetchImpl(`${GITHUB_RELEASES_URL}/latest`, { headers, redirect: 'follow' });
    void page.body?.cancel().catch(() => undefined);
    const tag = /\/releases\/tag\/(v?\d+\.\d+\.\d+)$/.exec(page.url)?.[1];
    if (!page.ok || !tag) return null;
    const latestVersion = tag.replace(/^v/i, '');
    const downloadUrl = `${GITHUB_RELEASES_URL}/download/${tag}/${INSTALLER_ASSET_NAME}`;
    const updateAvailable = compareSemver(latestVersion, base.currentVersion) > 0;
    let sha256: string | null = null;
    if (updateAvailable) {
      const sum = await fetchImpl(`${downloadUrl}.sha256`, { headers, redirect: 'follow' });
      if (sum.ok) {
        sha256 = /^([0-9a-f]{64})\b/i.exec((await sum.text()).trim())?.[1]?.toLowerCase() ?? null;
      }
    }
    return { ...base, ok: true, latestVersion, updateAvailable, releaseUrl: page.url, downloadUrl, sha256 };
  } catch {
    return null;
  }
}

/**
 * Query GitHub for the latest release and report whether it is newer than
 * `currentVersion`. Never throws; failures are reported via `ok: false`.
 */
export async function checkForAppUpdate(
  currentVersion: string,
  token?: string | null,
  fetchImpl: typeof fetch = fetch,
): Promise<DesktopUpdateCheckResult> {
  const authToken = normalizeToken(token);
  const base: DesktopUpdateCheckResult = {
    ok: false,
    currentVersion,
    latestVersion: null,
    updateAvailable: false,
    releaseUrl: GITHUB_RELEASES_URL,
    downloadUrl: null,
  };

  // A token means a private repository, which has no public pages.
  const fromWeb = authToken ? null : await checkWithoutApi(base, fetchImpl);
  if (fromWeb && (!fromWeb.updateAvailable || fromWeb.sha256)) return fromWeb;

  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'KickTracker',
  };
  if (authToken) {
    headers.Authorization = `Bearer ${authToken}`;
  }

  let res: Response;
  try {
    res = await fetchImpl(GITHUB_LATEST_RELEASE_API, { headers });
  } catch (err) {
    if (fromWeb) return fromWeb;
    return {
      ...base,
      error: err instanceof Error ? err.message : 'Network error while checking for updates.',
    };
  }

  if (!res.ok) {
    if (fromWeb) return fromWeb;
    if ((res.status === 401 || res.status === 404) && !authToken) {
      return { ...base, error: PRIVATE_REPO_ERROR };
    }
    return {
      ...base,
      error: `GitHub returned HTTP ${res.status} while checking for updates.`,
    };
  }

  let release: GithubRelease;
  try {
    release = (await res.json()) as GithubRelease;
  } catch {
    return { ...base, error: 'Invalid response from GitHub.' };
  }

  const tag = typeof release.tag_name === 'string' ? release.tag_name : null;
  if (!tag) {
    return { ...base, error: 'Latest release has no version tag.' };
  }
  const latestVersion = tag.replace(/^v/i, '');
  const releaseUrl =
    typeof release.html_url === 'string' && release.html_url ? release.html_url : GITHUB_RELEASES_URL;

  const assets = Array.isArray(release.assets) ? (release.assets as GithubReleaseAsset[]) : [];
  const installer = assets.find((asset) => asset?.name === INSTALLER_ASSET_NAME);
  let downloadUrl: string | null = null;
  let sha256: string | null = null;
  if (installer) {
    const digest = typeof installer.digest === 'string' ? installer.digest : '';
    sha256 = /^sha256:([0-9a-f]{64})$/i.exec(digest)?.[1]?.toLowerCase() ?? null;
    const apiUrl = typeof installer.url === 'string' ? installer.url : null;
    const browserUrl =
      typeof installer.browser_download_url === 'string' ? installer.browser_download_url : null;
    downloadUrl = authToken ? (apiUrl ?? browserUrl) : (browserUrl ?? apiUrl);
  }

  return {
    ok: true,
    currentVersion,
    latestVersion,
    updateAvailable: compareSemver(latestVersion, currentVersion) > 0,
    releaseUrl,
    downloadUrl,
    sha256,
  };
}

/**
 * Download the installer to `<tempDir>/Kick-Tracker-Setup.exe` and return its path.
 * Only GitHub URLs are accepted; the token is only sent to the GitHub API.
 */
export async function downloadInstallerToTemp(
  downloadUrl: string,
  tempDir: string,
  token?: string | null,
  fetchImpl: typeof fetch = fetch,
  onProgress?: (received: number, total: number) => void,
): Promise<string> {
  let parsed: URL;
  try {
    parsed = new URL(downloadUrl);
  } catch {
    throw new Error('Invalid update download URL.');
  }
  if (parsed.protocol !== 'https:' || !TRUSTED_DOWNLOAD_HOSTS.has(parsed.hostname)) {
    throw new Error('Update download URL must point to GitHub.');
  }

  const authToken = normalizeToken(token);
  const headers: Record<string, string> = { 'User-Agent': 'KickTracker' };
  if (authToken && downloadUrl.startsWith('https://api.github.com/')) {
    headers.Authorization = `Bearer ${authToken}`;
    headers.Accept = 'application/octet-stream';
  }

  const res = await fetchImpl(downloadUrl, { headers, redirect: 'follow' });
  if (!res.ok) {
    throw new Error(`Installer download failed (HTTP ${res.status}).`);
  }
  const total = Number(res.headers.get('content-length')) || 0;
  const chunks: Uint8Array[] = [];
  let received = 0;
  const reader = res.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.length;
    onProgress?.(received, total);
  }
  const data = Buffer.concat(chunks);
  if (data.length === 0) {
    throw new Error('Downloaded installer is empty.');
  }

  await fs.mkdir(tempDir, { recursive: true });
  const installerPath = path.join(tempDir, INSTALLER_ASSET_NAME);
  await fs.writeFile(installerPath, data);
  return installerPath;
}
