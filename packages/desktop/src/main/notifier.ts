import fs from 'node:fs/promises';
import path from 'node:path';
import {
  computeStreakTimers,
  formatWatchMinutes,
  isAutoClaimCutoffReached,
  type AppState,
} from '@kick-tracker/core';

export const MAX_NOTIFICATION_LEDGER_ENTRIES = 200;
export const NOTIFICATION_LEDGER_TTL_MS = 14 * 24 * 60 * 60 * 1000;

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export interface DesktopNotifier {
  notifyOnce(key: string, title: string, message: string, nowMs?: number): Promise<boolean>;
  dispatchCycleNotifications(appState: AppState, nowMs?: number): Promise<void>;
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

function normalizeLedger(raw: unknown, nowMs: number): Record<string, number> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return {};
  }
  const cutoffMs = nowMs - NOTIFICATION_LEDGER_TTL_MS;
  const entries: Array<[string, number]> = [];
  for (const [key, value] of Object.entries(raw)) {
    if (
      !FORBIDDEN_KEYS.has(key) &&
      typeof value === 'number' &&
      Number.isFinite(value) &&
      value >= cutoffMs
    ) {
      entries.push([key, value]);
    }
  }
  entries.sort((a, b) => b[1] - a[1]);
  return Object.fromEntries(entries.slice(0, MAX_NOTIFICATION_LEDGER_ENTRIES));
}

function formatRemainingDuration(ms: number): string {
  const totalMinutes = Math.max(1, Math.ceil(ms / 60_000));
  return formatWatchMinutes(totalMinutes);
}

function hasCaseOpenedInCurrentCycle(
  appState: AppState,
  caseType: 'daily' | 'watch_event',
  nextResetAtIso: string,
): boolean {
  const nextResetMs = Date.parse(nextResetAtIso);
  if (!Number.isFinite(nextResetMs)) return false;
  const cycleStartMs = nextResetMs - 24 * 3_600_000;
  return appState.rewardUnpacks.some((record) => {
    if (record.caseType !== caseType) return false;
    if (record.id.startsWith('kick-drop:')) return false;
    const openedMs = Date.parse(record.openedAt);
    return Number.isFinite(openedMs) && openedMs >= cycleStartMs && openedMs < nextResetMs;
  });
}

/**
 * Create an atomic, persisted Windows notification deduplicator backed by
 * `notifications.json` with a 200-entry cap and 14-day TTL.
 */
export function createDesktopNotifier(
  dataDir: string,
  sendNative: (title: string, body: string) => void,
): DesktopNotifier {
  const ledgerPath = path.join(dataDir, 'notifications.json');
  const enqueue = createSerialQueue();

  async function readLedger(nowMs: number): Promise<Record<string, number>> {
    let raw: string;
    try {
      raw = await fs.readFile(ledgerPath, 'utf8');
    } catch (err) {
      if (isEnoent(err)) {
        return {};
      }
      throw err;
    }

    try {
      const parsed: unknown = JSON.parse(raw);
      return normalizeLedger(parsed, nowMs);
    } catch {
      const corruptPath = `${ledgerPath}.corrupt.${Date.now()}`;
      await fs.rename(ledgerPath, corruptPath).catch(() => undefined);
      return {};
    }
  }

  async function writeLedger(ledger: Record<string, number>, nowMs: number): Promise<void> {
    const normalized = normalizeLedger(ledger, nowMs);
    await atomicWriteJson(ledgerPath, normalized);
  }

  async function notifyOnce(
    key: string,
    title: string,
    message: string,
    nowMs = Date.now(),
  ): Promise<boolean> {
    return enqueue(async () => {
      if (FORBIDDEN_KEYS.has(key)) {
        return false;
      }
      const ledger = await readLedger(nowMs);
      if (Object.hasOwn(ledger, key)) {
        return false;
      }

      try {
        await Promise.resolve(sendNative(title, message));
      } catch {
        // Native notification delivery errors must never crash background Keeper loops.
      }

      ledger[key] = nowMs;
      await writeLedger(ledger, nowMs);
      return true;
    });
  }

  async function dispatchCycleNotifications(
    appState: AppState,
    nowMs = Date.now(),
  ): Promise<void> {
    const prefs = appState.uiPrefs.notifications;
    const timers = computeStreakTimers(
      appState.streakState,
      prefs.streakWarningHoursBeforeReset,
      nowMs,
    );

    const autoClaimHandlingActive =
      appState.keeperConfig.autoClaimEnabled === true &&
      appState.keeperRuntime.playbackState !== 'auth_blocked' &&
      isAutoClaimCutoffReached(
        appState.keeperConfig.autoClaimCutoffHourLocal,
        appState.streakState.resetHourLocal,
        nowMs,
      );

    const dailyAlreadyOpened =
      timers.dailyClaimedInCurrentCycle ||
      hasCaseOpenedInCurrentCycle(appState, 'daily', timers.nextResetAtIso);
    const watchCaseAlreadyOpened =
      appState.streakState.watchCaseClaimedForCycleKey === timers.cycleKey ||
      hasCaseOpenedInCurrentCycle(appState, 'watch_event', timers.nextResetAtIso);

    if (
      prefs.dailyReady &&
      prefs.streakWarningHoursBeforeReset > 0 &&
      timers.streakWarningActive &&
      !dailyAlreadyOpened &&
      !autoClaimHandlingActive
    ) {
      const key = `streak-saver:${timers.cycleKey}`;
      const remaining = formatRemainingDuration(timers.msUntilReset);
      const streakDays = appState.streakState.currentStreakDays;
      await notifyOnce(
        key,
        'Streak Saver',
        `Daily Reward unclaimed (${streakDays}d streak) — resets in ${remaining}.`,
        nowMs,
      );
    }

    if (
      prefs.watchCaseReady &&
      timers.watchCaseReady &&
      !watchCaseAlreadyOpened &&
      !autoClaimHandlingActive
    ) {
      const key = `watch-case-ready:${timers.cycleKey}`;
      const caseLabel = appState.streakState.watchCaseName?.trim() || '3-Hour Watch Case';
      const progressMin = Math.floor(timers.watchCaseMinutesInCycle);
      await notifyOnce(
        key,
        '3-Hour Case Ready',
        `${caseLabel} unlocked (${formatWatchMinutes(progressMin)} / ${formatWatchMinutes(timers.watchCaseTargetMinutes)}) — ready to claim.`,
        nowMs,
      );
    }
  }

  return {
    notifyOnce,
    dispatchCycleNotifications,
  };
}
