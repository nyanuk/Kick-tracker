import { describe, it, expect } from 'vitest';
import {
  CURRENT_SCHEMA_VERSION,
  createDefaultAppState,
  DEFAULT_CATEGORY_247_KEYWORDS,
  appendXpSample,
  appendHealthLog,
  appendDebugCapture,
  appendWatchSession,
  exportStateToJson,
  importStateFromJson,
  exportRewardsToCsv,
  exportChannelsToCsv,
} from '../src/index.js';

describe('schema & portability', () => {
  it('defaults autoClaimEnabled to false and enforces ring buffer caps', () => {
    let state = createDefaultAppState('2026-11-28T10:00:00.000Z');
    expect(state.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(state.keeperConfig.mode).toBe('compact_window');
    expect(state.keeperConfig.autoClaimEnabled).toBe(false);
    expect(state.uiPrefs.debugCaptureEnabled).toBe(false);

    for (let i = 0; i < 510; i++) {
      state = appendXpSample(state, {
        timestamp: `2026-11-28T10:00:${String(i % 60).padStart(2, '0')}.000Z`,
        level: 63, totalXp: 1000 + i, progressXp: i, xpToNextLevel: 5000 - i,
        percentToNextLevel: 75, source: 'api', isDuplicateBoost: false,
      });
    }
    expect(state.xpSamples).toHaveLength(500);
    expect(state.xpSamples[0].totalXp).toBe(1010);

    for (let i = 0; i < 205; i++) {
      state = appendHealthLog(state, { timestamp: '2026-11-28T10:00:00.000Z', event: 'started', channelSlug: 'x', detail: String(i) });
    }
    expect(state.keeperRuntime.healthLog).toHaveLength(200);

    for (let i = 0; i < 35; i++) {
      state = appendDebugCapture(state, { capturedAt: '2026-11-28T10:00:00.000Z', channel: 'api', endpointOrSelector: '/a', sanitizedPreview: i });
    }
    expect(state.debugCaptures).toHaveLength(30);

    for (let i = 0; i < 1005; i++) {
      state = appendWatchSession(state, { id: `s-${i}`, channelSlug: 'kick', startedAt: '2026-11-28T10:00:00.000Z', endedAt: '2026-11-28T10:01:00.000Z', activeSeconds: 60, keeperManaged: true });
    }
    expect(state.watchSessions).toHaveLength(1000);
  });

  it('strips ephemeral tab/window IDs on JSON export and deduplicates on merge import', () => {
    const base = createDefaultAppState('2026-11-28T10:00:00.000Z');
    base.keeperRuntime.keeperTabId = 42;
    base.keeperRuntime.keeperWindowId = 99;
    base.rewardUnpacks.push({
      id: 'r1', dedupeKey: 'dk-1', openedAt: '2026-11-28T09:00:00.000Z',
      caseType: 'daily', caseName: 'Daily Reward', itemName: 'FEELSCOMFYMAN',
      itemCategory: 'emote', rarity: 'common', isDuplicate: true, bonusWatchMinutes: 25, source: 'auto_dom',
    });

    const json = exportStateToJson(base);
    const parsed = JSON.parse(json);
    expect(parsed.keeperRuntime.keeperTabId).toBeNull();
    expect(parsed.keeperRuntime.keeperWindowId).toBeNull();

    const imported = createDefaultAppState('2026-11-28T10:00:00.000Z');
    imported.rewardUnpacks.push(
      { ...base.rewardUnpacks[0], id: 'r1-dup' },
      { id: 'r2', dedupeKey: 'dk-2', openedAt: '2026-11-28T11:00:00.000Z', caseType: 'watch_event', caseName: 'Sunset Reward Case', itemName: 'Badge', itemCategory: 'badge', rarity: 'rare', isDuplicate: false, bonusWatchMinutes: 0, source: 'manual' }
    );

    const res = importStateFromJson(exportStateToJson(imported), base, 'merge');
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.state.rewardUnpacks).toHaveLength(2);
  });

  it('rejects malformed JSON or unsupported schemaVersion and escapes CSV cells', () => {
    const base = createDefaultAppState();
    expect(importStateFromJson('{bad', base, 'replace').ok).toBe(false);
    expect(importStateFromJson(JSON.stringify({ ...base, schemaVersion: 99 }), base, 'replace').ok).toBe(false);

    const csv = exportRewardsToCsv([{
      id: '1', dedupeKey: 'k', openedAt: '2026-11-28T10:00:00.000Z',
      caseType: 'daily', caseName: 'Daily, Reward', itemName: 'Emote "X"',
      itemCategory: 'emote', rarity: 'common', isDuplicate: true, bonusWatchMinutes: 25, source: 'manual',
    }]);
    expect(csv.split('\n')[0]).toBe('openedAt,caseType,caseName,itemName,itemCategory,rarity,isDuplicate,bonusWatchMinutes,source,notes');
    expect(csv).toContain('"Daily, Reward"');
    expect(csv).toContain('"Emote ""X"""');

    const chCsv = exportChannelsToCsv({
      xqc: { slug: 'xqc', displayName: 'xQc', totalWatchSeconds: 3600, sessionsCount: 2, lastWatchedAt: '2026-11-28T10:00:00.000Z', lastSeenLiveAt: null, isPriority: true },
    });
    expect(chCsv.split('\n')[0]).toBe('slug,displayName,totalWatchSeconds,sessionsCount,isPriority,lastWatchedAt');
  });

  it('handles replace mode sanitization, merge channelStats/sessions/profileProgress, and newline CSV escaping', () => {
    const existing = createDefaultAppState('2026-11-28T09:00:00.000Z');
    existing.profileProgress = {
      username: 'alice',
      level: 10,
      progressXp: 100,
      xpToNextLevel: 500,
      totalXp: 1100,
      percentToNextLevel: 20,
      source: 'api',
      updatedAt: '2026-11-28T09:00:00.000Z',
    };
    existing.channelStats.xqc = {
      slug: 'xqc',
      displayName: 'xQc',
      totalWatchSeconds: 120,
      sessionsCount: 1,
      lastWatchedAt: '2026-11-28T09:00:00.000Z',
      lastSeenLiveAt: null,
      isPriority: false,
    };
    existing.watchSessions.push({
      id: 'ws-1',
      channelSlug: 'xqc',
      startedAt: '2026-11-28T08:58:00.000Z',
      endedAt: '2026-11-28T09:00:00.000Z',
      activeSeconds: 120,
      keeperManaged: true,
    });

    const incoming = createDefaultAppState('2026-11-28T10:00:00.000Z');
    incoming.keeperRuntime.keeperTabId = 777;
    incoming.keeperRuntime.keeperWindowId = 888;
    incoming.profileProgress = {
      username: 'alice',
      level: 11,
      progressXp: 50,
      xpToNextLevel: 600,
      totalXp: 1550,
      percentToNextLevel: 8.3,
      source: 'api',
      updatedAt: '2026-11-28T10:00:00.000Z',
    };
    incoming.channelStats.xqc = {
      slug: 'xqc',
      displayName: 'xQc',
      totalWatchSeconds: 300,
      sessionsCount: 2,
      lastWatchedAt: '2026-11-28T10:00:00.000Z',
      lastSeenLiveAt: '2026-11-28T10:00:00.000Z',
      isPriority: true,
    };
    incoming.watchSessions.push(
      { ...existing.watchSessions[0] },
      {
        id: 'ws-2',
        channelSlug: 'xqc',
        startedAt: '2026-11-28T09:55:00.000Z',
        endedAt: '2026-11-28T10:00:00.000Z',
        activeSeconds: 300,
        keeperManaged: true,
      },
    );

    const replaced = importStateFromJson(JSON.stringify(incoming), existing, 'replace');
    expect(replaced.ok).toBe(true);
    if (replaced.ok) {
      expect(replaced.state.keeperRuntime.keeperTabId).toBeNull();
      expect(replaced.state.keeperRuntime.keeperWindowId).toBeNull();
      expect(replaced.state.watchSessions).toHaveLength(2);
    }

    const merged = importStateFromJson(JSON.stringify(incoming), existing, 'merge');
    expect(merged.ok).toBe(true);
    if (merged.ok) {
      expect(merged.state.profileProgress?.level).toBe(11);
      expect(merged.state.watchSessions).toHaveLength(2);
      expect(merged.state.channelStats.xqc.totalWatchSeconds).toBe(300);
      expect(merged.state.channelStats.xqc.sessionsCount).toBe(2);
      expect(merged.state.channelStats.xqc.isPriority).toBe(true);
      expect(merged.state.channelStats.xqc.lastWatchedAt).toBe('2026-11-28T10:00:00.000Z');

      // Re-importing the exact same backup in merge mode must be idempotent (no doubling)
      const reimported = importStateFromJson(JSON.stringify(incoming), merged.state, 'merge');
      expect(reimported.ok).toBe(true);
      if (reimported.ok) {
        expect(reimported.state.channelStats.xqc.totalWatchSeconds).toBe(300);
        expect(reimported.state.channelStats.xqc.sessionsCount).toBe(2);
        expect(reimported.state.watchSessions).toHaveLength(2);
      }
    }

    const csvWithNewline = exportRewardsToCsv([{
      id: '2',
      dedupeKey: 'k2',
      openedAt: '2026-11-28T10:00:00.000Z',
      caseType: 'other',
      caseName: 'Special',
      itemName: 'Badge',
      itemCategory: 'badge',
      rarity: 'mythic',
      isDuplicate: false,
      bonusWatchMinutes: 0,
      source: 'auto_api',
      notes: 'line1\nline2',
    }]);
    expect(csvWithNewline).toContain('"line1\nline2"');
  });

  it('rejects incomplete nested shapes and __proto__/malformed channelStats entries', () => {
    const base = createDefaultAppState('2026-11-28T10:00:00.000Z');

    expect(importStateFromJson(JSON.stringify({ ...base, keeperConfig: {} }), base, 'replace').ok).toBe(false);
    expect(importStateFromJson(JSON.stringify({ ...base, uiPrefs: {} }), base, 'replace').ok).toBe(false);
    expect(importStateFromJson(JSON.stringify({ ...base, streakState: {} }), base, 'replace').ok).toBe(false);
    expect(importStateFromJson(JSON.stringify({ ...base, profileProgress: { username: 'alice' } }), base, 'replace').ok).toBe(false);
    expect(importStateFromJson(JSON.stringify({ ...base, xpSamples: [{ bad: true }] }), base, 'replace').ok).toBe(false);
    expect(importStateFromJson(JSON.stringify({ ...base, channelStats: { bad: null } }), base, 'merge').ok).toBe(false);

    const protoPayload = JSON.stringify(base).replace(
      '"channelStats":{}',
      '"channelStats":{"__proto__":{"slug":"evil","displayName":"Evil","totalWatchSeconds":10,"sessionsCount":1,"lastWatchedAt":null,"lastSeenLiveAt":null,"isPriority":false}}',
    );
    expect(importStateFromJson(protoPayload, base, 'merge').ok).toBe(false);
  });

  it('deduplicates and sorts debugCaptures on merge and keeps existing on tied/invalid timestamps', () => {
    const existing = createDefaultAppState('2026-11-28T10:00:00.000Z');
    existing.profileProgress = {
      username: 'existing-user',
      level: 12,
      progressXp: 200,
      xpToNextLevel: 500,
      totalXp: 2200,
      percentToNextLevel: 40,
      source: 'api',
      updatedAt: '2026-11-28T10:00:00.000Z',
    };
    existing.streakState.currentStreakDays = 5;
    existing.debugCaptures.push(
      { capturedAt: '2026-11-28T10:05:00.000Z', channel: 'api', endpointOrSelector: '/b', sanitizedPreview: 'existing-b' },
    );

    const incoming = createDefaultAppState('2026-11-28T10:00:00.000Z');
    incoming.profileProgress = {
      username: 'tied-user',
      level: 99,
      progressXp: 0,
      xpToNextLevel: 100,
      totalXp: 9999,
      percentToNextLevel: 0,
      source: 'dom',
      updatedAt: '2026-11-28T10:00:00.000Z',
    };
    incoming.streakState.currentStreakDays = 99;
    incoming.debugCaptures.push(
      { capturedAt: '2026-11-28T10:05:00.000Z', channel: 'api', endpointOrSelector: '/b', sanitizedPreview: 'dup-b' },
      { capturedAt: '2026-11-28T10:01:00.000Z', channel: 'dom', endpointOrSelector: '#a', sanitizedPreview: 'older-a' },
    );

    const merged = importStateFromJson(JSON.stringify(incoming), existing, 'merge');
    expect(merged.ok).toBe(true);
    if (merged.ok) {
      expect(merged.state.profileProgress?.username).toBe('existing-user');
      expect(merged.state.streakState.currentStreakDays).toBe(5);
      expect(merged.state.debugCaptures).toHaveLength(2);
      expect(merged.state.debugCaptures.map((d) => d.endpointOrSelector)).toEqual(['#a', '/b']);
      expect(merged.state.debugCaptures[1].sanitizedPreview).toBe('existing-b');
    }

    // Invalid incoming timestamp should also preserve existing profileProgress
    incoming.profileProgress.updatedAt = 'not-a-date';
    const mergedInvalidTs = importStateFromJson(JSON.stringify(incoming), existing, 'merge');
    expect(mergedInvalidTs.ok).toBe(true);
    if (mergedInvalidTs.ok) {
      expect(mergedInvalidTs.state.profileProgress?.username).toBe('existing-user');
    }
  });

  it('imports legacy state.json lacking prefer247InCategory and categoryMatchKeywords and applies safe defaults', () => {
    const base = createDefaultAppState('2026-11-28T10:00:00.000Z');
    const legacyRaw = JSON.parse(exportStateToJson(base)) as Record<string, unknown>;
    const legacyKeeper = { ...(legacyRaw.keeperConfig as Record<string, unknown>) };
    delete legacyKeeper.prefer247InCategory;
    delete legacyKeeper.categoryMatchKeywords;
    delete legacyKeeper.autoClaimCutoffHourLocal;
    legacyRaw.keeperConfig = legacyKeeper;

    const res = importStateFromJson(JSON.stringify(legacyRaw), base, 'replace');
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.state.keeperConfig.prefer247InCategory).toBe(false);
      expect(res.state.keeperConfig.categoryMatchKeywords).toEqual([
        ...DEFAULT_CATEGORY_247_KEYWORDS,
      ]);
      expect(res.state.keeperConfig.autoClaimCutoffHourLocal).toBeNull();
    }
  });
});
