import { describe, expect, it } from 'vitest';
import { CURRENT_SCHEMA_VERSION, createDefaultAppState, type AppState } from '@kick-tracker/core';
import {
  STORAGE_KEY,
  createStorageClient,
  type StorageAreaLike,
} from '../src/shared/storageClient.js';

interface MockStorageResult {
  area: StorageAreaLike;
  backingStore: Record<string, unknown>;
  getMaxInFlight: () => number;
  getOperationLog: () => string[];
}

function createAsyncMockStorage(initial: Record<string, unknown> = {}): MockStorageResult {
  const backingStore: Record<string, unknown> = { ...initial };
  let inFlight = 0;
  let maxInFlight = 0;
  const operationLog: string[] = [];

  const jitterDelay = (step: number): Promise<void> =>
    new Promise((resolve) => setTimeout(resolve, (step % 5) * 4 + 2));

  let callCounter = 0;

  const area: StorageAreaLike = {
    async get(keys?: string | string[] | Record<string, unknown> | null) {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      const id = ++callCounter;
      operationLog.push(`get:start:${id}`);
      await jitterDelay(id);
      operationLog.push(`get:end:${id}`);
      inFlight -= 1;

      if (typeof keys === 'string') {
        return keys in backingStore ? { [keys]: structuredClone(backingStore[keys]) } : {};
      }
      if (Array.isArray(keys)) {
        const out: Record<string, unknown> = {};
        for (const k of keys) {
          if (k in backingStore) {
            out[k] = structuredClone(backingStore[k]);
          }
        }
        return out;
      }
      return structuredClone(backingStore);
    },

    async set(items: Record<string, unknown>) {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      const id = ++callCounter;
      operationLog.push(`set:start:${id}`);
      await jitterDelay(id + 2);
      for (const [key, value] of Object.entries(items)) {
        backingStore[key] = structuredClone(value);
      }
      operationLog.push(`set:end:${id}`);
      inFlight -= 1;
    },
  };

  return {
    area,
    backingStore,
    getMaxInFlight: () => maxInFlight,
    getOperationLog: () => operationLog,
  };
}

describe('storageClient', () => {
  it('returns valid default AppState when storage is initially empty', async () => {
    const mock = createAsyncMockStorage();
    const client = createStorageClient(mock.area);

    const state = await client.loadState();

    expect(state.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(state.keeperConfig.autoClaimEnabled).toBe(false);
    expect(state.xpSamples).toEqual([]);
    expect(state.rewardUnpacks).toEqual([]);
  });

  it('returns valid default AppState when storage contains malformed data', async () => {
    const malformedCases: unknown[] = [
      'not-an-object',
      123,
      { schemaVersion: 999 },
      { schemaVersion: CURRENT_SCHEMA_VERSION, keeperConfig: 'broken' },
    ];

    for (const badPayload of malformedCases) {
      const mock = createAsyncMockStorage({ [STORAGE_KEY]: badPayload });
      const client = createStorageClient(mock.area);

      const state = await client.loadState();
      expect(state.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
      expect(state.keeperConfig.autoClaimEnabled).toBe(false);
      expect(Array.isArray(state.xpSamples)).toBe(true);
    }
  });

  it('executes 10 concurrent updateState calls strictly sequentially without losing mutations', async () => {
    const mock = createAsyncMockStorage();
    const client = createStorageClient(mock.area);

    const updates = Array.from({ length: 10 }, (_, idx) =>
      client.updateState((prev) => ({
        ...prev,
        keeperConfig: {
          ...prev.keeperConfig,
          priorityChannels: [...prev.keeperConfig.priorityChannels, `streamer-${idx}`],
        },
        xpSamples: [
          ...prev.xpSamples,
          {
            timestamp: `2026-11-28T16:00:0${idx}.000Z`,
            level: 10,
            totalXp: 1000 + idx,
            progressXp: 100 + idx,
            xpToNextLevel: 500,
            percentToNextLevel: 20,
            source: 'api',
            isDuplicateBoost: false,
          },
        ],
      })),
    );

    const results = await Promise.all(updates);
    const finalState = await client.loadState();

    expect(mock.getMaxInFlight()).toBe(1);
    expect(finalState.keeperConfig.priorityChannels).toEqual(
      Array.from({ length: 10 }, (_, idx) => `streamer-${idx}`),
    );
    expect(finalState.xpSamples).toHaveLength(10);
    expect(results[9]).toEqual(finalState);
  });

  it('continues processing subsequent updates if a mutator throws', async () => {
    const mock = createAsyncMockStorage();
    const client = createStorageClient(mock.area);

    const failing = client.updateState(() => {
      throw new Error('mutator boom');
    });
    const succeeding = client.updateState((prev) => ({
      ...prev,
      keeperConfig: {
        ...prev.keeperConfig,
        priorityChannels: ['after-error'],
      },
    }));

    await expect(failing).rejects.toThrow('mutator boom');
    const nextState = await succeeding;
    expect(nextState.keeperConfig.priorityChannels).toEqual(['after-error']);
  });

  it('preserves keeperRuntime tab and window IDs across loadState', async () => {
    const seeded: AppState = createDefaultAppState('2026-11-28T16:00:00.000Z');
    seeded.keeperRuntime.keeperTabId = 42;
    seeded.keeperRuntime.keeperWindowId = 7;

    const mock = createAsyncMockStorage({ [STORAGE_KEY]: seeded });
    const client = createStorageClient(mock.area);

    const loaded = await client.loadState();
    expect(loaded.keeperRuntime.keeperTabId).toBe(42);
    expect(loaded.keeperRuntime.keeperWindowId).toBe(7);
  });
});
