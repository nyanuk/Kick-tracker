import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CURRENT_SCHEMA_VERSION,
  createDefaultAppState,
  exportStateToJson,
  importStateFromJson,
  type AppState,
  type RewardUnpackRecord,
} from '@kick-tracker/core';
import {
  createDefaultDesktopConfig,
  normalizeDesktopConfig,
  createDefaultKickAccounts,
} from '../src/shared/desktopConfig.js';
import { createFileStore } from '../src/main/fileStore.js';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'kick-desktop-filestore-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0, tempDirs.length).map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

describe('desktopConfig', () => {
  it('returns the exact default DesktopConfig values', () => {
    expect(createDefaultDesktopConfig()).toEqual({
      workerMode: 'hidden',
      resourceSaverEnabled: true,
      startMinimizedToTray: false,
      xpStagnationThresholdMinutes: 25,
      autoStartOnIdleEnabled: true,
      autoStartOnIdleMinutes: 30,
      workerRecycleHours: 6,
      githubUpdateToken: null,
      phoneLink: null,
      streamAllyBadgesEnabled: true,
      autoUpdateEnabled: true,
      setupGuideCompleted: false,
      roles: [],
      modTimeoutMinutes: [1, 10, 60, 1440],
      discordBotToken: null,
      discordChannelId: null,
      kickAccounts: createDefaultKickAccounts(),
      activeKickAccountId: 'a1',
    });
  });

  it('clamps and falls back safely on malformed values in normalizeDesktopConfig', () => {
    expect(normalizeDesktopConfig(null)).toEqual(createDefaultDesktopConfig());
    expect(normalizeDesktopConfig('bad')).toEqual(createDefaultDesktopConfig());
    expect(normalizeDesktopConfig([])).toEqual(createDefaultDesktopConfig());

    expect(
      normalizeDesktopConfig({
        workerMode: 'invalid_mode',
        resourceSaverEnabled: 'yes',
        startMinimizedToTray: 1,
        xpStagnationThresholdMinutes: Number.NaN,
      }),
    ).toEqual(createDefaultDesktopConfig());

    expect(
      normalizeDesktopConfig({
        workerMode: 'offscreen_1fps',
        resourceSaverEnabled: false,
        startMinimizedToTray: true,
        xpStagnationThresholdMinutes: -15,
      }),
    ).toEqual({
      workerMode: 'offscreen_1fps',
      resourceSaverEnabled: false,
      startMinimizedToTray: true,
      xpStagnationThresholdMinutes: 1,
      autoStartOnIdleEnabled: true,
      autoStartOnIdleMinutes: 30,
      workerRecycleHours: 6,
      githubUpdateToken: null,
      phoneLink: null,
      streamAllyBadgesEnabled: true,
      autoUpdateEnabled: true,
      setupGuideCompleted: false,
      roles: [],
      modTimeoutMinutes: [1, 10, 60, 1440],
      discordBotToken: null,
      discordChannelId: null,
      kickAccounts: createDefaultKickAccounts(),
      activeKickAccountId: 'a1',
    });

    expect(
      normalizeDesktopConfig({
        workerMode: 'micro_window',
        resourceSaverEnabled: true,
        startMinimizedToTray: false,
        xpStagnationThresholdMinutes: 9999,
      }),
    ).toEqual({
      workerMode: 'micro_window',
      resourceSaverEnabled: true,
      startMinimizedToTray: false,
      xpStagnationThresholdMinutes: 240,
      autoStartOnIdleEnabled: true,
      autoStartOnIdleMinutes: 30,
      workerRecycleHours: 6,
      githubUpdateToken: null,
      phoneLink: null,
      streamAllyBadgesEnabled: true,
      autoUpdateEnabled: true,
      setupGuideCompleted: false,
      roles: [],
      modTimeoutMinutes: [1, 10, 60, 1440],
      discordBotToken: null,
      discordChannelId: null,
      kickAccounts: createDefaultKickAccounts(),
      activeKickAccountId: 'a1',
    });
  });

  it('normalizes githubUpdateToken to a trimmed string or null', () => {
    expect(normalizeDesktopConfig({ githubUpdateToken: '  ghp_abc  ' }).githubUpdateToken).toBe(
      'ghp_abc',
    );
    expect(normalizeDesktopConfig({ githubUpdateToken: '   ' }).githubUpdateToken).toBeNull();
    expect(normalizeDesktopConfig({ githubUpdateToken: 42 }).githubUpdateToken).toBeNull();
    expect(normalizeDesktopConfig({ githubUpdateToken: null }).githubUpdateToken).toBeNull();
  });
});

describe('desktop fileStore', () => {
  it('returns defaults for an empty dataDir and exposes getDataDir()', async () => {
    const dir = await makeTempDir();
    const store = createFileStore(dir);

    expect(store.getDataDir()).toBe(dir);

    const appState = await store.loadAppState();
    expect(appState.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(appState.keeperConfig.autoClaimEnabled).toBe(false);

    const desktopConfig = await store.loadDesktopConfig();
    expect(desktopConfig).toEqual(createDefaultDesktopConfig());
    // A brand-new profile has not seen the first-run setup guide yet.
    expect(desktopConfig.setupGuideCompleted).toBe(false);
  });

  it('treats a desktopConfig.json written before the setup guide as already set up', async () => {
    const dir = await makeTempDir();
    await fs.writeFile(
      path.join(dir, 'desktopConfig.json'),
      JSON.stringify({ workerMode: 'micro_window', resourceSaverEnabled: false }),
      'utf8',
    );

    const upgraded = await createFileStore(dir).loadDesktopConfig();
    expect(upgraded.setupGuideCompleted).toBe(true);
    expect(upgraded.workerMode).toBe('micro_window');

    // A config that does carry the flag is taken at its word.
    const dir2 = await makeTempDir();
    await fs.writeFile(
      path.join(dir2, 'desktopConfig.json'),
      JSON.stringify({ workerMode: 'micro_window', setupGuideCompleted: false }),
      'utf8',
    );
    expect((await createFileStore(dir2).loadDesktopConfig()).setupGuideCompleted).toBe(false);
  });

  it('serializes 10 concurrent updateAppState calls cleanly and leaves zero .tmp files', async () => {
    const dir = await makeTempDir();
    const store = createFileStore(dir);

    const updates = Array.from({ length: 10 }, (_, idx) =>
      store.updateAppState((prev) => ({
        ...prev,
        keeperConfig: {
          ...prev.keeperConfig,
          priorityChannels: [...prev.keeperConfig.priorityChannels, `streamer-${idx}`],
        },
        xpSamples: [
          ...prev.xpSamples,
          {
            timestamp: `2026-11-28T18:00:0${idx}.000Z`,
            level: 12,
            totalXp: 5000 + idx,
            progressXp: 200 + idx,
            xpToNextLevel: 800,
            percentToNextLevel: 25,
            source: 'api',
            isDuplicateBoost: false,
          },
        ],
      })),
    );

    const results = await Promise.all(updates);
    const loaded = await store.loadAppState();

    expect(loaded.keeperConfig.priorityChannels).toHaveLength(10);
    expect(new Set(loaded.keeperConfig.priorityChannels)).toEqual(
      new Set(Array.from({ length: 10 }, (_, idx) => `streamer-${idx}`)),
    );
    expect(loaded.xpSamples).toHaveLength(10);
    expect(results[9]).toEqual(loaded);

    const files = await fs.readdir(dir);
    expect(files.some((name) => name.endsWith('.tmp'))).toBe(false);
    expect(files).toContain('state.json');
  });

  it('serves cached reads and skips writing state.json when nothing changed', async () => {
    const dir = await makeTempDir();
    const statePath = path.join(dir, 'state.json');
    // Pretty-printed state on disk must still load on startup.
    await fs.writeFile(
      statePath,
      JSON.stringify(createDefaultAppState('2026-11-28T10:00:00.000Z'), null, 2),
      'utf8',
    );

    const store = createFileStore(dir);
    const first = await store.loadAppState();
    expect(first.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);

    // Returned objects are clones: mutating them must not leak into the cache.
    first.keeperConfig.priorityChannels.push('leaked');

    // Overwrite the file externally; cached store must not re-read it.
    await fs.writeFile(statePath, '{ garbage', 'utf8');
    const second = await store.loadAppState();
    expect(second.keeperConfig.priorityChannels).not.toContain('leaked');
    expect(second).not.toBe(first);

    // First real change writes compact JSON.
    await store.updateAppState((prev) => ({
      ...prev,
      keeperConfig: { ...prev.keeperConfig, priorityChannels: ['xqc'] },
    }));
    const written = await fs.readFile(statePath, 'utf8');
    expect(written).not.toContain('\n');
    expect(JSON.parse(written).keeperConfig.priorityChannels).toEqual(['xqc']);

    // A no-op update must not touch the file.
    await fs.writeFile(statePath, 'sentinel', 'utf8');
    const unchanged = await store.updateAppState((prev) => prev);
    expect(unchanged.keeperConfig.priorityChannels).toEqual(['xqc']);
    expect(await fs.readFile(statePath, 'utf8')).toBe('sentinel');
  });

  it('continues processing subsequent updates if a mutator throws', async () => {
    const dir = await makeTempDir();
    const store = createFileStore(dir);

    const failing = store.updateAppState(() => {
      throw new Error('mutator boom');
    });
    const succeeding = store.updateAppState((prev) => ({
      ...prev,
      keeperConfig: {
        ...prev.keeperConfig,
        priorityChannels: ['recovered-channel'],
      },
    }));

    await expect(failing).rejects.toThrow('mutator boom');
    const nextState = await succeeding;
    expect(nextState.keeperConfig.priorityChannels).toEqual(['recovered-channel']);
  });

  it('backs up corrupted state.json to state.json.corrupt.<ts> and recovers to default AppState', async () => {
    const dir = await makeTempDir();
    const statePath = path.join(dir, 'state.json');
    await fs.writeFile(statePath, '{ this is malformed json !!!', 'utf8');

    const store = createFileStore(dir);
    const recovered = await store.loadAppState();

    expect(recovered.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(recovered.keeperConfig.autoClaimEnabled).toBe(false);
    expect(recovered.xpSamples).toEqual([]);

    const files = await fs.readdir(dir);
    const corruptBackups = files.filter((name) => /^state\.json\.corrupt\.\d+$/.test(name));
    expect(corruptBackups).toHaveLength(1);

    const backupContent = await fs.readFile(path.join(dir, corruptBackups[0]), 'utf8');
    expect(backupContent).toBe('{ this is malformed json !!!');
  });

  it('backs up invalid-schema state.json to state.json.corrupt.<ts> and recovers', async () => {
    const dir = await makeTempDir();
    const statePath = path.join(dir, 'state.json');
    await fs.writeFile(
      statePath,
      JSON.stringify({ schemaVersion: 999, broken: true }),
      'utf8',
    );

    const store = createFileStore(dir);
    const recovered = await store.loadAppState();

    expect(recovered.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    const files = await fs.readdir(dir);
    expect(files.some((name) => /^state\.json\.corrupt\.\d+$/.test(name))).toBe(true);
  });

  it('merges a Chrome extension schemaVersion: 1 export cleanly without doubling channel totals or altering desktopConfig.json', async () => {
    const dir = await makeTempDir();
    const store = createFileStore(dir);

    const savedConfig = await store.saveDesktopConfig({
      workerMode: 'offscreen_1fps',
      resourceSaverEnabled: false,
      startMinimizedToTray: true,
      xpStagnationThresholdMinutes: 40,
      autoStartOnIdleEnabled: true,
      autoStartOnIdleMinutes: 30,
      workerRecycleHours: 6,
      githubUpdateToken: null,
      phoneLink: null,
      streamAllyBadgesEnabled: true,
      autoUpdateEnabled: true,
      setupGuideCompleted: false,
      roles: [],
      modTimeoutMinutes: [1, 10, 60, 1440],
      discordBotToken: null,
      discordChannelId: null,
      kickAccounts: createDefaultKickAccounts(),
      activeKickAccountId: 'a1',
    });

    const rewardA: RewardUnpackRecord = {
      id: 'rew-1',
      dedupeKey: 'watch_event|2026-11-28T10:00:00Z|Golden Chest|Rare Emote',
      openedAt: '2026-11-28T10:00:00.000Z',
      caseType: 'watch_event',
      caseName: 'Golden Chest',
      itemName: 'Rare Emote',
      itemCategory: 'emote',
      rarity: 'rare',
      isDuplicate: false,
      bonusWatchMinutes: 0,
      source: 'auto_api',
    };

    const rewardB: RewardUnpackRecord = {
      id: 'rew-2',
      dedupeKey: 'daily|2026-11-28T12:00:00Z|Daily Case|XP Boost',
      openedAt: '2026-11-28T12:00:00.000Z',
      caseType: 'daily',
      caseName: 'Daily Case',
      itemName: 'XP Boost',
      itemCategory: 'xp',
      rarity: 'uncommon',
      isDuplicate: true,
      bonusWatchMinutes: 15,
      source: 'auto_dom',
    };

    await store.updateAppState((prev): AppState => ({
      ...prev,
      streakState: {
        ...prev.streakState,
        currentStreakDays: 4,
        watchCaseProgressMinutes: 120,
        watchCaseCycleKey: '2026-11-27',
        updatedAt: '2026-11-28T11:00:00.000Z',
      },
      rewardUnpacks: [rewardA],
      channelStats: {
        xqc: {
          slug: 'xqc',
          displayName: 'xQc',
          totalWatchSeconds: 3600,
          sessionsCount: 2,
          lastWatchedAt: '2026-11-28T11:00:00.000Z',
          lastSeenLiveAt: '2026-11-28T11:00:00.000Z',
          isPriority: true,
        },
      },
    }));

    const extensionExportState = createDefaultAppState('2026-11-28T13:00:00.000Z');
    extensionExportState.streakState = {
      ...extensionExportState.streakState,
      currentStreakDays: 5,
      watchCaseProgressMinutes: 30,
      watchCaseCycleKey: '2026-11-28',
      updatedAt: '2026-11-28T13:00:00.000Z',
    };
    extensionExportState.rewardUnpacks = [
      { ...rewardA, id: 'ext-rew-1-duplicate-id' },
      rewardB,
    ];
    extensionExportState.channelStats = {
      xqc: {
        slug: 'xqc',
        displayName: 'xQc',
        totalWatchSeconds: 3600,
        sessionsCount: 2,
        lastWatchedAt: '2026-11-28T12:30:00.000Z',
        lastSeenLiveAt: '2026-11-28T12:30:00.000Z',
        isPriority: true,
      },
      trainwreckstv: {
        slug: 'trainwreckstv',
        displayName: 'Trainwreckstv',
        totalWatchSeconds: 1800,
        sessionsCount: 1,
        lastWatchedAt: '2026-11-28T12:00:00.000Z',
        lastSeenLiveAt: '2026-11-28T12:00:00.000Z',
        isPriority: false,
      },
    };
    const rawBackupJson = exportStateToJson(extensionExportState);

    const merged = await store.updateAppState((prev) => {
      const res = importStateFromJson(rawBackupJson, prev, 'merge');
      if (!res.ok) {
        throw new Error(res.error);
      }
      return res.state;
    });

    // Re-importing the exact same backup again in merge mode remains idempotent.
    const mergedAgain = await store.updateAppState((prev) => {
      const res = importStateFromJson(rawBackupJson, prev, 'merge');
      if (!res.ok) {
        throw new Error(res.error);
      }
      return res.state;
    });

    expect(merged.rewardUnpacks).toHaveLength(2);
    expect(mergedAgain.rewardUnpacks).toHaveLength(2);
    expect(mergedAgain.rewardUnpacks.map((r) => r.dedupeKey)).toEqual([
      rewardA.dedupeKey,
      rewardB.dedupeKey,
    ]);

    expect(mergedAgain.channelStats.xqc.totalWatchSeconds).toBe(3600);
    expect(mergedAgain.channelStats.xqc.sessionsCount).toBe(2);
    expect(mergedAgain.channelStats.trainwreckstv.totalWatchSeconds).toBe(1800);

    expect(mergedAgain.streakState.watchCaseCycleKey).toBe('2026-11-28');
    expect(mergedAgain.streakState.watchCaseProgressMinutes).toBe(30);
    expect(mergedAgain.streakState.currentStreakDays).toBe(5);

    const loadedConfig = await store.loadDesktopConfig();
    expect(loadedConfig).toEqual(savedConfig);
  });
});
