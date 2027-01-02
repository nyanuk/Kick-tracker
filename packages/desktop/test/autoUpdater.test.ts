import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createAutoUpdater,
  shouldStayHiddenAfterUpdate,
  type AutoUpdaterOptions,
} from '../src/main/autoUpdater.js';

const FILE = Buffer.from('new installer');
const SHA = createHash('sha256').update(FILE).digest('hex');
const ASSET = 'Kick-Tracker-Setup.exe';
let dir: string;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'kicker-auto-update-'));
});
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

function setup(overrides: Partial<AutoUpdaterOptions> = {}) {
  const launch = vi.fn();
  const quit = vi.fn();
  const download = vi.fn(async (_url: string, to: string) => {
    await fs.writeFile(path.join(to, ASSET), FILE);
    return path.join(to, ASSET);
  });
  const check = vi.fn(async () => ({
    ok: true,
    currentVersion: '1.0.0',
    latestVersion: '1.1.0',
    updateAvailable: true,
    releaseUrl: 'https://github.com/x',
    downloadUrl: 'https://github.com/x/file',
    sha256: SHA as string | null,
  }));
  const updater = createAutoUpdater({
    currentVersion: '1.0.0',
    dir,
    check,
    download,
    isEnabled: () => true,
    isIdle: () => false,
    isWindowHidden: () => false,
    quit,
    onStatus: () => undefined,
    log: () => undefined,
    launch,
    ...overrides,
  });
  return { updater, launch, quit, download, check };
}

describe('automatic updates', () => {
  it('downloads in the background and waits while the app is busy', async () => {
    const { updater, quit, launch } = setup();
    await updater.tick();
    expect(updater.getStatus()).toMatchObject({ phase: 'ready', version: '1.1.0' });
    expect(quit).not.toHaveBeenCalled();
    expect(launch).not.toHaveBeenCalled();
  });

  it('reports how far the download is, without flooding the window', async () => {
    const seen: number[] = [];
    let clock = 0;
    const { updater } = setup({
      now: () => clock,
      onStatus: () => {
        const received = updater.getStatus().received;
        if (received !== undefined) seen.push(received);
      },
      download: async (_url, to, onProgress) => {
        for (let received = 10; received <= 100; received += 10) {
          clock += 100;
          onProgress(received, 100);
        }
        await fs.writeFile(path.join(to, ASSET), FILE);
        return path.join(to, ASSET);
      },
    });
    await updater.tick();
    expect(seen).toEqual([10, 40, 70, 100]);
    expect(updater.getStatus().received).toBeUndefined();
  });

  it('restarts into the new version once idle', async () => {
    let idle = false;
    const { updater, quit, launch } = setup({ isIdle: () => idle });
    await updater.tick();
    idle = true;
    await updater.tick();
    expect(quit).toHaveBeenCalledOnce();
    updater.handleQuit();
    expect(launch).toHaveBeenCalledWith(path.join(dir, ASSET), ['/S', '--updated', '--force-run']);
  });

  it('installs on quit without opening the app again', async () => {
    const { updater, launch } = setup();
    await updater.tick();
    updater.handleQuit();
    expect(launch).toHaveBeenCalledWith(path.join(dir, ASSET), ['/S', '--updated']);
  });

  it('refuses a download that does not match GitHub', async () => {
    const { updater, launch } = setup({
      download: async (_url, to) => {
        await fs.writeFile(path.join(to, ASSET), 'something else');
        return path.join(to, ASSET);
      },
      isIdle: () => true,
    });
    await updater.tick();
    expect(updater.getStatus().phase).toBe('available');
    updater.handleQuit();
    expect(launch).not.toHaveBeenCalled();
    await expect(fs.access(path.join(dir, ASSET))).rejects.toThrow();
  });

  it('does not run a file that changed after it was downloaded', async () => {
    const { updater, launch } = setup();
    await updater.tick();
    await fs.writeFile(path.join(dir, ASSET), 'swapped');
    updater.handleQuit();
    expect(launch).not.toHaveBeenCalled();
  });

  it('only tells about the update when GitHub gives no checksum', async () => {
    const { updater, download } = setup({
      check: async () => ({
        ok: true,
        currentVersion: '1.0.0',
        latestVersion: '1.1.0',
        updateAvailable: true,
        releaseUrl: '',
        downloadUrl: 'https://github.com/x/file',
        sha256: null,
      }),
    });
    await updater.tick();
    expect(updater.getStatus().phase).toBe('available');
    expect(download).not.toHaveBeenCalled();
    expect(await updater.installNow()).toBe(false);
  });

  it('does nothing by itself when switched off, but still installs on request', async () => {
    const { updater, download, launch, quit } = setup({ isEnabled: () => false, isIdle: () => true });
    await updater.tick();
    expect(updater.getStatus().phase).toBe('available');
    expect(download).not.toHaveBeenCalled();
    updater.handleQuit();
    expect(launch).not.toHaveBeenCalled();
    expect(await updater.installNow()).toBe(true);
    expect(quit).toHaveBeenCalledOnce();
  });

  it('gives up on a version that failed to install twice', async () => {
    for (let i = 0; i < 2; i += 1) {
      const run = setup();
      await run.updater.tick();
      run.updater.handleQuit();
      expect(run.launch).toHaveBeenCalledOnce();
    }
    const third = setup({ isIdle: () => true });
    await third.updater.tick();
    expect(third.updater.getStatus().phase).toBe('available');
    expect(third.quit).not.toHaveBeenCalled();
  });

  it('leaves the install to the setup window after standing down', async () => {
    const { updater, launch } = setup();
    await updater.tick();
    updater.standDown();
    updater.handleQuit();
    expect(launch).not.toHaveBeenCalled();
  });

  it('finds a version published while the app is open within 15 minutes', async () => {
    let clock = 0;
    let latest = '1.0.0';
    const check = vi.fn(async () => ({
      ok: true,
      currentVersion: '1.0.0',
      latestVersion: latest,
      updateAvailable: latest !== '1.0.0',
      releaseUrl: '',
      downloadUrl: 'https://github.com/x/file',
      sha256: SHA,
    }));
    const { updater } = setup({ check, now: () => clock });
    await updater.tick();
    expect(updater.getStatus().phase).toBe('none');
    latest = '1.1.0';
    clock = 16 * 60_000;
    await updater.tick();
    expect(updater.getStatus()).toMatchObject({ phase: 'ready', version: '1.1.0' });
  });

  it('shows what a check by hand finds, without disturbing a running download', async () => {
    let finish = (): void => undefined;
    const download = vi.fn(async (_url: string, to: string) => {
      await new Promise<void>((resolve) => (finish = resolve));
      await fs.writeFile(path.join(to, ASSET), FILE);
      return path.join(to, ASSET);
    });
    const { updater } = setup({ download });
    expect((await updater.checkNow()).updateAvailable).toBe(true);
    expect(updater.getStatus().phase).toBe('downloading');
    await updater.checkNow();
    expect(updater.getStatus().phase).toBe('downloading');
    expect(download).toHaveBeenCalledTimes(1);
    finish();
    await vi.waitFor(() => expect(updater.getStatus().phase).toBe('ready'));
  });

  it('checks when the window is opened, but not over and over', async () => {
    let clock = 0;
    const { updater, check } = setup({ now: () => clock });
    updater.handleWindowActive();
    expect(check).not.toHaveBeenCalled();
    updater.start();
    updater.handleWindowActive();
    updater.handleWindowActive();
    expect(check).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(updater.getStatus().phase).toBe('ready'));
    clock = 3 * 60_000;
    updater.handleWindowActive();
    expect(check).toHaveBeenCalledTimes(2);
    updater.stop();
  });

  it('asks GitHub again after five minutes when a check fails', async () => {
    let clock = 0;
    const check = vi.fn(async () => ({
      ok: false,
      currentVersion: '1.0.0',
      latestVersion: null,
      updateAvailable: false,
      releaseUrl: '',
      downloadUrl: null,
      error: 'HTTP 403',
    }));
    const { updater } = setup({ check, now: () => clock });
    await updater.tick();
    clock = 4 * 60_000;
    await updater.tick();
    expect(check).toHaveBeenCalledTimes(1);
    clock = 6 * 60_000;
    await updater.tick();
    expect(check).toHaveBeenCalledTimes(2);
  });

  it('stays in the tray after an update that began there', async () => {
    const { updater } = setup({ isWindowHidden: () => true });
    await updater.tick();
    updater.handleQuit();
    expect(shouldStayHiddenAfterUpdate(dir, ['Kicker.exe', '--updated'])).toBe(true);
    expect(shouldStayHiddenAfterUpdate(dir, ['Kicker.exe'])).toBe(false);
  });
});
