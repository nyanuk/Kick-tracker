import fs from 'node:fs/promises';
import path from 'node:path';
import {
  createDefaultAppState,
  importStateFromJson,
  type AppState,
} from '@kick-tracker/core';
import {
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

async function atomicWriteJson(targetPath: string, data: unknown): Promise<void> {
  const dir = path.dirname(targetPath);
  await fs.mkdir(dir, { recursive: true });
  const tmpPath = `${targetPath}.tmp`;
  const payload = JSON.stringify(data, null, 2);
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
export function createFileStore(dataDir: string): DesktopFileStore {
  const statePath = path.join(dataDir, 'state.json');
  const configPath = path.join(dataDir, 'desktopConfig.json');
  const enqueueState = createSerialQueue();
  const enqueueConfig = createSerialQueue();

  async function readAppState(): Promise<AppState> {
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
    return imported.state;
  }

  async function readDesktopConfig(): Promise<DesktopConfig> {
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
      return normalizeDesktopConfig(parsed);
    } catch {
      await backupCorruptFile(configPath);
      return createDefaultDesktopConfig();
    }
  }

  return {
    getDataDir(): string {
      return dataDir;
    },

    loadAppState(): Promise<AppState> {
      return enqueueState(() => readAppState());
    },

    updateAppState(mutator: (prev: AppState) => AppState): Promise<AppState> {
      return enqueueState(async () => {
        const current = await readAppState();
        const next = mutator(current);
        await atomicWriteJson(statePath, next);
        return next;
      });
    },

    loadDesktopConfig(): Promise<DesktopConfig> {
      return enqueueConfig(() => readDesktopConfig());
    },

    saveDesktopConfig(config: DesktopConfig): Promise<DesktopConfig> {
      return enqueueConfig(async () => {
        const normalized = normalizeDesktopConfig(config);
        await atomicWriteJson(configPath, normalized);
        return normalized;
      });
    },
  };
}
