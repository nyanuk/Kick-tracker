import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { AppUpdateStatus, DesktopUpdateCheckResult } from '../shared/ipc.js';
import { INSTALLER_ASSET_NAME } from './appUpdater.js';

const CHECK_INTERVAL_MS = 15 * 60_000;
const RETRY_INTERVAL_MS = 5 * 60_000;
/** Opening the window checks as well, unless that was just done. */
const RECHECK_AFTER_MS = 2 * 60_000;
const TICK_MS = 60_000;
const FIRST_CHECK_DELAY_MS = 20_000;
/** Often enough for the bar to look smooth, without flooding the window. */
const PROGRESS_INTERVAL_MS = 250;
/** An update that did not take twice is left for the user to install by hand. */
const MAX_ATTEMPTS = 2;

interface UpdateRecord {
  version: string;
  attempts: number;
  /** The window was closed to the tray, so leave it there after the restart. */
  reopenHidden: boolean;
}

export interface AutoUpdaterOptions {
  currentVersion: string;
  /** Where the installer and the attempt record are kept. */
  dir: string;
  check: () => Promise<DesktopUpdateCheckResult>;
  /** Downloads into `dir` and returns the file path. */
  download: (
    downloadUrl: string,
    dir: string,
    onProgress: (received: number, total: number) => void,
  ) => Promise<string>;
  isEnabled: () => boolean;
  /** Nothing is farming or playing, and nobody is using the computer. */
  isIdle: () => boolean;
  isWindowHidden: () => boolean;
  quit: () => void;
  onStatus: () => void;
  log: (line: string) => void;
  launch?: (installerPath: string, args: string[]) => void;
  now?: () => number;
}

export interface AutoUpdater {
  start: () => void;
  stop: () => void;
  tick: () => Promise<void>;
  /** Ask GitHub now and show what it says; any download carries on afterwards. */
  checkNow: () => Promise<DesktopUpdateCheckResult>;
  /** The window was opened or came to the front. */
  handleWindowActive: () => void;
  getStatus: () => AppUpdateStatus;
  /** Restart into the new version now. False when only the setup window can do it. */
  installNow: () => Promise<boolean>;
  /** The setup window takes over, so do not install as well on the way out. */
  standDown: () => void;
  /** Call from the app's `quit` event. */
  handleQuit: () => void;
}

/** Runs the installer without its window, and lets it outlive the app. */
function launchInstaller(installerPath: string, args: string[]): void {
  const child = spawn(installerPath, args, { detached: true, stdio: 'ignore' });
  child.on('error', () => undefined);
  child.unref();
}

function readRecord(dir: string): UpdateRecord | null {
  try {
    const raw = JSON.parse(readFileSync(path.join(dir, 'update.json'), 'utf8')) as UpdateRecord;
    if (typeof raw.version !== 'string' || typeof raw.attempts !== 'number') return null;
    return { version: raw.version, attempts: raw.attempts, reopenHidden: raw.reopenHidden === true };
  } catch {
    return null;
  }
}

/** True when this launch follows an update that began with the window in the tray. */
export function shouldStayHiddenAfterUpdate(dir: string, argv: readonly string[]): boolean {
  return argv.includes('--updated') && readRecord(dir)?.reopenHidden === true;
}

export function createAutoUpdater(options: AutoUpdaterOptions): AutoUpdater {
  const { dir, log } = options;
  const now = options.now ?? Date.now;
  const launch = options.launch ?? launchInstaller;
  const installerPath = path.join(dir, INSTALLER_ASSET_NAME);

  let status: AppUpdateStatus = { phase: 'none', version: null, downloadUrl: null };
  let release: DesktopUpdateCheckResult | null = null;
  let nextCheckAt = 0;
  let lastCheckAt = -Infinity;
  let checking: Promise<DesktopUpdateCheckResult> | null = null;
  let preparing: Promise<boolean> | null = null;
  let restartRequested = false;
  let stoodDown = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  let firstCheck: ReturnType<typeof setTimeout> | null = null;

  const setPhase = (phase: AppUpdateStatus['phase']): void => {
    status = {
      phase,
      version: release?.latestVersion ?? null,
      downloadUrl: release?.downloadUrl ?? null,
    };
    options.onStatus();
  };

  const attemptsFor = (version: string | null): number => {
    const record = readRecord(dir);
    return record && record.version === version ? record.attempts : 0;
  };

  /** The file on disk is exactly the one GitHub lists for this release. */
  const isVerified = (): boolean => {
    if (!release?.sha256) return false;
    try {
      return createHash('sha256').update(readFileSync(installerPath)).digest('hex') === release.sha256;
    } catch {
      return false;
    }
  };

  const removeInstaller = (): void => {
    try {
      rmSync(installerPath, { force: true });
    } catch {
      // Still in use by the installer that just ran; the next check removes it.
    }
  };

  const runCheck = async (): Promise<DesktopUpdateCheckResult> => {
    lastCheckAt = now();
    nextCheckAt = now() + CHECK_INTERVAL_MS;
    const result = await options.check();
    if (!result.ok) {
      nextCheckAt = now() + RETRY_INTERVAL_MS;
      log(`[update] check failed: ${result.error ?? 'unknown error'}`);
      return result;
    }
    // A download is under way; anything newer than it is picked up by the next check.
    if (preparing) return result;
    if (!result.updateAvailable || !result.downloadUrl) {
      release = null;
      removeInstaller();
      if (status.phase !== 'none') setPhase('none');
      return result;
    }
    if (status.phase === 'ready' && result.sha256 === release?.sha256) return result;
    release = result;
    setPhase('available');
    return result;
  };

  const check = (): Promise<DesktopUpdateCheckResult> => {
    checking ??= runCheck().finally(() => {
      checking = null;
    });
    return checking;
  };

  const prepare = (): Promise<boolean> => {
    if (status.phase === 'ready') return Promise.resolve(true);
    preparing ??= (async () => {
      const target = release;
      if (!target?.downloadUrl || !target.sha256) return false;
      if (attemptsFor(target.latestVersion) >= MAX_ATTEMPTS) return false;
      try {
        if (!isVerified()) {
          setPhase('downloading');
          let lastShownAt = -Infinity;
          await options.download(target.downloadUrl, dir, (received, total) => {
            const at = now();
            if (at - lastShownAt < PROGRESS_INTERVAL_MS && received !== total) return;
            lastShownAt = at;
            status = { ...status, received, total };
            options.onStatus();
          });
        }
        if (!isVerified()) {
          removeInstaller();
          throw new Error('The download does not match the file on GitHub.');
        }
        log(`[update] v${target.latestVersion} is ready`);
        setPhase('ready');
        return true;
      } catch (err) {
        nextCheckAt = Math.min(nextCheckAt, now() + RETRY_INTERVAL_MS);
        log(`[update] download failed: ${err instanceof Error ? err.message : String(err)}`);
        setPhase('available');
        return false;
      }
    })().finally(() => {
      preparing = null;
    });
    return preparing;
  };

  const restart = (): void => {
    restartRequested = true;
    options.quit();
  };

  let ticking = false;
  const tick = async (): Promise<void> => {
    if (ticking || restartRequested || stoodDown) return;
    ticking = true;
    try {
      if (now() >= nextCheckAt) {
        await check();
        if (status.phase === 'available' && options.isEnabled()) await prepare();
      }
      if (status.phase === 'ready' && options.isEnabled() && options.isIdle()) restart();
    } catch (err) {
      log(`[update] ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      ticking = false;
    }
  };

  const stop = (): void => {
    if (timer) clearInterval(timer);
    if (firstCheck) clearTimeout(firstCheck);
    timer = null;
    firstCheck = null;
  };

  return {
    start: () => {
      if (timer) return;
      firstCheck = setTimeout(() => void tick(), FIRST_CHECK_DELAY_MS);
      timer = setInterval(() => void tick(), TICK_MS);
      firstCheck.unref?.();
      timer.unref?.();
    },
    stop,
    tick,
    checkNow: async () => {
      const result = await check();
      if (status.phase === 'available' && options.isEnabled() && !stoodDown) void prepare();
      return result;
    },
    handleWindowActive: () => {
      if (!timer || now() - lastCheckAt < RECHECK_AFTER_MS) return;
      nextCheckAt = 0;
      void tick();
    },
    getStatus: () => status,
    installNow: async () => {
      if (!release) await check();
      if (!(await prepare())) return false;
      restart();
      return true;
    },
    standDown: () => {
      stoodDown = true;
      stop();
    },
    handleQuit: () => {
      stop();
      if (stoodDown || status.phase !== 'ready' || !release?.latestVersion) return;
      if (!restartRequested && !options.isEnabled()) return;
      // Checked again right before it runs: the file has been sitting on disk.
      if (!isVerified()) return;
      try {
        mkdirSync(dir, { recursive: true });
        const record: UpdateRecord = {
          version: release.latestVersion,
          attempts: attemptsFor(release.latestVersion) + 1,
          reopenHidden: options.isWindowHidden(),
        };
        writeFileSync(path.join(dir, 'update.json'), JSON.stringify(record));
        launch(installerPath, ['/S', '--updated', ...(restartRequested ? ['--force-run'] : [])]);
      } catch (err) {
        log(`[update] install failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
  };
}
