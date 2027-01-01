import fs from 'node:fs/promises';
import path from 'node:path';
import {
  createDefaultAppState,
  importStateFromJson,
  type AppState,
} from '@kick-tracker/core';
import {
  configPredatesSetupGuide,
  createDefaultDesktopConfig,
  normalizeDesktopConfig,
  type DesktopConfig,
} from '../shared/desktopConfig.js';

export interface DesktopFileStore {
  getDataDir(): string;
  loadAppState(): Promise<AppState>;
  updateAppState(mutator: (prev: AppState) => AppState): Promise<AppState>;
  loadDesktopConfig(): Promise<DesktopConfig>;
  saveDesktopConfig(config: DesktopConfig): Promise<DesktopConfig>;
}

function createSerialQueue(): <T>(task: () => Promise<T>) => Promise<T> {
  let queue: Promise<unknown> = Promise.resolve();
  return <T>(task: () => Promise<T>): Promise<T> => {
    const result = queue.then(task, task);
    queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };
}

function isEnoent(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: string }).code === 'ENOENT'
  );
}

async function atomicWriteText(targetPath: string, payload: string): Promise<void> {
  const dir = path.dirname(targetPath);
  await fs.mkdir(dir, { recursive: true });
  const tmpPath = `${targetPath}.tmp`;
  try {
    await fs.writeFile(tmpPath, payload, 'utf8');
    await fs.rename(tmpPath, targetPath);
  } catch (err) {
    await fs.rm(tmpPath, { force: true }).catch(() => undefined);
    throw err;
  }
}

async function backupCorruptFile(filePath: string): Promise<void> {
  const corruptPath = `${filePath}.corrupt.${Date.now()}`;
  await fs.rename(filePath, corruptPath).catch(() => undefined);
}

/**
 * Create a promise-serialized, atomic JSON file store for Desktop AppState and DesktopConfig.
 */
export function createFileStore(dataDir: string, stateFileName = 'state.json'): DesktopFileStore {
  const statePath = path.join(dataDir, stateFileName);
  const configPath = path.join(dataDir, 'desktopConfig.json');
  const enqueueState = createSerialQueue();
  const enqueueConfig = createSerialQueue();

  // In-memory caches so poll ticks don't re-read and re-parse JSON from disk.
  // The cache owns its objects; callers always receive clones.
  let cachedAppState: AppState | null = null;
  let lastWrittenStateJson: string | null = null;
  let cachedDesktopConfig: DesktopConfig | null = null;

  async function readAppStateFromDisk(): Promise<AppState> {
    let raw: string;
    try {
      raw = await fs.readFile(statePath, 'utf8');
    } catch (err) {
      if (isEnoent(err)) {
        return createDefaultAppState();
      }
      throw err;
    }

    const imported = importStateFromJson(raw, createDefaultAppState(), 'replace');
    if (!imported.ok) {
      await backupCorruptFile(statePath);
      return createDefaultAppState();
    }
    // Raw on-disk text (possibly pretty-printed) — the first real update rewrites it compactly.
    lastWrittenStateJson = raw;
    return imported.state;
  }

  async function getCachedAppState(): Promise<AppState> {
    if (cachedAppState === null) {
      cachedAppState = await readAppStateFromDisk();
    }
    return cachedAppState;
  }

  async function readDesktopConfigFromDisk(): Promise<DesktopConfig> {
    let raw: string;
    try {
      raw = await fs.readFile(configPath, 'utf8');
    } catch (err) {
      if (isEnoent(err)) {
        return createDefaultDesktopConfig();
      }
      throw err;
    }

    try {
      const parsed: unknown = JSON.parse(raw);
      const normalized = normalizeDesktopConfig(parsed);
      // An existing install has already been set up by hand: don't greet its
      // owner with the first-run guide just because the app was updated.
      return configPredatesSetupGuide(parsed)
        ? { ...normalized, setupGuideCompleted: true }
        : normalized;
    } catch {
      await backupCorruptFile(configPath);
      return createDefaultDesktopConfig();
    }
  }

  async function getCachedDesktopConfig(): Promise<DesktopConfig> {
    if (cachedDesktopConfig === null) {
      cachedDesktopConfig = await readDesktopConfigFromDisk();
    }
    return cachedDesktopConfig;
  }

  return {
    getDataDir(): string {
      return dataDir;
    },

    loadAppState(): Promise<AppState> {
      return enqueueState(async () => structuredClone(await getCachedAppState()));
    },

    updateAppState(mutator: (prev: AppState) => AppState): Promise<AppState> {
      return enqueueState(async () => {
        const current = structuredClone(await getCachedAppState());
        const next = mutator(current);
        const payload = JSON.stringify(next);
        if (payload !== lastWrittenStateJson) {
          await atomicWriteText(statePath, payload);
          lastWrittenStateJson = payload;
        }
        cachedAppState = next;
        return structuredClone(next);
      });
    },

    loadDesktopConfig(): Promise<DesktopConfig> {
      return enqueueConfig(async () => structuredClone(await getCachedDesktopConfig()));
    },

    saveDesktopConfig(config: DesktopConfig): Promise<DesktopConfig> {
      return enqueueConfig(async () => {
        const normalized = normalizeDesktopConfig(config);
        await atomicWriteText(configPath, JSON.stringify(normalized, null, 2));
        cachedDesktopConfig = normalized;
        return structuredClone(normalized);
      });
    },
  };
}
