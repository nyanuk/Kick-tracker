import {
  CURRENT_SCHEMA_VERSION,
  MAX_DEBUG_CAPTURES,
  MAX_HEALTH_LOG_ENTRIES,
  MAX_WATCH_SESSIONS,
  MAX_XP_SAMPLES,
  type AppState,
  type ChannelStats,
  type HealthLogEntry,
  type ProfileProgress,
  type RewardUnpackRecord,
  type StreakState,
  type WatchSession,
  type XpSample,
} from './schema.js';

export type ImportResult =
  | { ok: true; state: AppState }
  | { ok: false; error: string };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function tailSlice<T>(items: readonly T[], cap: number): T[] {
  return items.length > cap ? items.slice(items.length - cap) : [...items];
}

function sanitizeForExport(state: AppState): AppState {
  return {
    ...state,
    xpSamples: tailSlice(state.xpSamples, MAX_XP_SAMPLES),
    watchSessions: tailSlice(state.watchSessions, MAX_WATCH_SESSIONS),
    debugCaptures: tailSlice(state.debugCaptures, MAX_DEBUG_CAPTURES),
    keeperRuntime: {
      ...state.keeperRuntime,
      keeperTabId: null,
      keeperWindowId: null,
      healthLog: tailSlice(state.keeperRuntime.healthLog, MAX_HEALTH_LOG_ENTRIES),
    },
  };
}

function validateAppStateShape(raw: unknown): raw is AppState {
  if (!isPlainObject(raw)) {
    return false;
  }
  if (raw.schemaVersion !== CURRENT_SCHEMA_VERSION) {
    return false;
  }
  if (
    !Array.isArray(raw.xpSamples) ||
    !Array.isArray(raw.rewardUnpacks) ||
    !Array.isArray(raw.watchSessions) ||
    !Array.isArray(raw.debugCaptures)
  ) {
    return false;
  }
  if (
    !isPlainObject(raw.streakState) ||
    !isPlainObject(raw.channelStats) ||
    !isPlainObject(raw.keeperConfig) ||
    !isPlainObject(raw.keeperRuntime) ||
    !isPlainObject(raw.uiPrefs)
  ) {
    return false;
  }
  if (!Array.isArray(raw.keeperRuntime.healthLog)) {
    return false;
  }
  if (raw.profileProgress !== null && !isPlainObject(raw.profileProgress)) {
    return false;
  }
  return true;
}

function parseIsoMs(iso: string | null | undefined): number {
  if (!iso) {
    return -Infinity;
  }
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed) ? -Infinity : parsed;
}

function maxIsoTimestamp(a: string | null, b: string | null): string | null {
  if (!a) return b;
  if (!b) return a;
  return parseIsoMs(b) > parseIsoMs(a) ? b : a;
}

function mergeProfileProgress(
  existing: ProfileProgress | null,
  incoming: ProfileProgress | null,
): ProfileProgress | null {
  if (!existing) return incoming;
  if (!incoming) return existing;
  return parseIsoMs(incoming.updatedAt) >= parseIsoMs(existing.updatedAt) ? incoming : existing;
}

function mergeStreakState(existing: StreakState, incoming: StreakState): StreakState {
  return parseIsoMs(incoming.updatedAt) > parseIsoMs(existing.updatedAt) ? incoming : existing;
}

function deduplicateByKey<T>(
  existing: readonly T[],
  incoming: readonly T[],
  getKey: (item: T) => string,
): T[] {
  const seen = new Set<string>();
  const result: T[] = [];
  for (const item of existing) {
    const key = getKey(item);
    if (!seen.has(key)) {
      seen.add(key);
      result.push(item);
    }
  }
  for (const item of incoming) {
    const key = getKey(item);
    if (!seen.has(key)) {
      seen.add(key);
      result.push(item);
    }
  }
  return result;
}

function mergeChannelStats(
  existing: Record<string, ChannelStats>,
  incoming: Record<string, ChannelStats>,
): Record<string, ChannelStats> {
  const merged: Record<string, ChannelStats> = { ...existing };
  for (const [slug, inc] of Object.entries(incoming)) {
    const cur = merged[slug];
    if (!cur) {
      merged[slug] = { ...inc };
      continue;
    }
    merged[slug] = {
      slug: cur.slug || inc.slug,
      displayName: inc.displayName || cur.displayName,
      totalWatchSeconds: cur.totalWatchSeconds + inc.totalWatchSeconds,
      sessionsCount: cur.sessionsCount + inc.sessionsCount,
      lastWatchedAt: maxIsoTimestamp(cur.lastWatchedAt, inc.lastWatchedAt),
      lastSeenLiveAt: maxIsoTimestamp(cur.lastSeenLiveAt, inc.lastSeenLiveAt),
      isPriority: cur.isPriority || inc.isPriority,
    };
  }
  return merged;
}

/**
 * Serialize AppState to portable JSON with ephemeral browser tab/window IDs cleared.
 */
export function exportStateToJson(state: AppState): string {
  return JSON.stringify(sanitizeForExport(state), null, 2);
}

/**
 * Parse and validate an exported JSON AppState payload, applying either 'replace' or 'merge'.
 */
export function importStateFromJson(
  rawJson: string,
  existingState: AppState,
  mode: 'replace' | 'merge',
): ImportResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown JSON parse error';
    return { ok: false, error: `Invalid JSON: ${message}` };
  }

  if (!isPlainObject(parsed)) {
    return { ok: false, error: 'Imported JSON must be an object' };
  }

  if (parsed.schemaVersion !== CURRENT_SCHEMA_VERSION) {
    return {
      ok: false,
      error: `Unsupported schemaVersion: ${String(parsed.schemaVersion)}`,
    };
  }

  if (!validateAppStateShape(parsed)) {
    return { ok: false, error: 'Malformed AppState payload' };
  }

  const incoming = sanitizeForExport(parsed);

  if (mode === 'replace') {
    return { ok: true, state: incoming };
  }

  const mergedXpSamples = tailSlice(
    deduplicateByKey<XpSample>(
      existingState.xpSamples,
      incoming.xpSamples,
      (s) => `${s.timestamp}|${s.source}|${String(s.totalXp)}`,
    ).sort((a, b) => parseIsoMs(a.timestamp) - parseIsoMs(b.timestamp)),
    MAX_XP_SAMPLES,
  );

  const mergedSessions = tailSlice(
    deduplicateByKey<WatchSession>(
      existingState.watchSessions,
      incoming.watchSessions,
      (s) => s.id,
    ).sort((a, b) => parseIsoMs(a.startedAt) - parseIsoMs(b.startedAt)),
    MAX_WATCH_SESSIONS,
  );

  const mergedHealthLog = tailSlice(
    deduplicateByKey<HealthLogEntry>(
      existingState.keeperRuntime.healthLog,
      incoming.keeperRuntime.healthLog,
      (h) => `${h.timestamp}|${h.event}|${String(h.channelSlug)}|${h.detail}`,
    ).sort((a, b) => parseIsoMs(a.timestamp) - parseIsoMs(b.timestamp)),
    MAX_HEALTH_LOG_ENTRIES,
  );

  const mergedDebugCaptures = tailSlice(
    [...existingState.debugCaptures, ...incoming.debugCaptures],
    MAX_DEBUG_CAPTURES,
  );

  return {
    ok: true,
    state: {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      profileProgress: mergeProfileProgress(existingState.profileProgress, incoming.profileProgress),
      xpSamples: mergedXpSamples,
      streakState: mergeStreakState(existingState.streakState, incoming.streakState),
      rewardUnpacks: deduplicateByKey<RewardUnpackRecord>(
        existingState.rewardUnpacks,
        incoming.rewardUnpacks,
        (r) => r.dedupeKey,
      ),
      channelStats: mergeChannelStats(existingState.channelStats, incoming.channelStats),
      watchSessions: mergedSessions,
      keeperConfig: existingState.keeperConfig,
      keeperRuntime: {
        ...existingState.keeperRuntime,
        healthLog: mergedHealthLog,
      },
      uiPrefs: existingState.uiPrefs,
      debugCaptures: mergedDebugCaptures,
    },
  };
}

function escapeCsvCell(value: string | number | boolean | null | undefined): string {
  const str = value === null || value === undefined ? '' : String(value);
  if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function formatCsv(
  headers: readonly string[],
  rows: readonly (readonly (string | number | boolean | null | undefined)[])[],
): string {
  const lines = [
    headers.map(escapeCsvCell).join(','),
    ...rows.map((row) => row.map(escapeCsvCell).join(',')),
  ];
  return lines.join('\n');
}

/**
 * Export reward unpack history to RFC-4180 CSV.
 */
export function exportRewardsToCsv(records: RewardUnpackRecord[]): string {
  const headers = [
    'openedAt',
    'caseType',
    'caseName',
    'itemName',
    'itemCategory',
    'rarity',
    'isDuplicate',
    'bonusWatchMinutes',
    'source',
    'notes',
  ] as const;

  const rows = records.map((r) => [
    r.openedAt,
    r.caseType,
    r.caseName,
    r.itemName,
    r.itemCategory,
    r.rarity,
    r.isDuplicate,
    r.bonusWatchMinutes,
    r.source,
    r.notes ?? '',
  ]);

  return formatCsv(headers, rows);
}

/**
 * Export per-channel watch statistics to RFC-4180 CSV.
 */
export function exportChannelsToCsv(stats: Record<string, ChannelStats>): string {
  const headers = [
    'slug',
    'displayName',
    'totalWatchSeconds',
    'sessionsCount',
    'isPriority',
    'lastWatchedAt',
  ] as const;

  const rows = Object.values(stats)
    .sort((a, b) => b.totalWatchSeconds - a.totalWatchSeconds || a.slug.localeCompare(b.slug))
    .map((ch) => [
      ch.slug,
      ch.displayName,
      ch.totalWatchSeconds,
      ch.sessionsCount,
      ch.isPriority,
      ch.lastWatchedAt ?? '',
    ]);

  return formatCsv(headers, rows);
}
