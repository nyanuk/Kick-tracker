import {
  CURRENT_SCHEMA_VERSION,
  createDefaultAppState,
  importStateFromJson,
  type AppState,
} from '@kick-tracker/core';

export const STORAGE_KEY = 'kickTrackerStateV1';

export interface StorageAreaLike {
  get(
    keys?: string | string[] | Record<string, unknown> | null,
  ): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

export interface StorageClient {
  loadState(): Promise<AppState>;
  updateState(mutator: (prev: AppState) => AppState): Promise<AppState>;
}

function resolveArea(provided?: StorageAreaLike): StorageAreaLike {
  if (provided) {
    return provided;
  }
  const chromeLocal = globalThis.chrome?.storage?.local as StorageAreaLike | undefined;
  if (!chromeLocal) {
    throw new Error('chrome.storage.local is unavailable in this environment');
  }
  return chromeLocal;
}

function parseStoredState(raw: unknown): AppState {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return createDefaultAppState();
  }

  let serialized: string;
  try {
    serialized = JSON.stringify(raw);
  } catch {
    return createDefaultAppState();
  }

  const fallback = createDefaultAppState();
  const imported = importStateFromJson(serialized, fallback, 'replace');
  if (!imported.ok) {
    return fallback;
  }

  // importStateFromJson strips volatile tab/window IDs for export portability;
  // restore them for live extension storage persistence.
  const rawRuntime = (raw as Partial<AppState>).keeperRuntime;
  return {
    ...imported.state,
    schemaVersion: CURRENT_SCHEMA_VERSION,
    keeperRuntime: {
      ...imported.state.keeperRuntime,
      keeperTabId: rawRuntime?.keeperTabId ?? null,
      keeperWindowId: rawRuntime?.keeperWindowId ?? null,
    },
  };
}

/**
 * Create a promise-serialized storage client backed by chrome.storage.local (or a test mock).
 */
export function createStorageClient(storageArea?: StorageAreaLike): StorageClient {
  let queue: Promise<unknown> = Promise.resolve();

  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const result = queue.then(task, task);
    queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async function readRawState(): Promise<AppState> {
    const area = resolveArea(storageArea);
    const result = await area.get(STORAGE_KEY);
    return parseStoredState(result?.[STORAGE_KEY]);
  }

  return {
    loadState(): Promise<AppState> {
      return enqueue(() => readRawState());
    },

    updateState(mutator: (prev: AppState) => AppState): Promise<AppState> {
      return enqueue(async () => {
        const area = resolveArea(storageArea);
        const current = await readRawState();
        const next = mutator(current);
        await area.set({ [STORAGE_KEY]: next });
        return next;
      });
    },
  };
}

export const storageClient = createStorageClient();
