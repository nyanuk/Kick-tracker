import { computeStreakTimers, type AppState } from '@kick-tracker/core';
import type { StorageAreaLike } from '../shared/storageClient.js';

export const NOTIFIER_STORAGE_KEY = 'kickTrackerNotifiedKeysV1';
const MAX_LEDGER_ENTRIES = 200;
const LEDGER_TTL_MS = 14 * 24 * 60 * 60 * 1000;

export type NotifyDeliveryFn = (key: string, title: string, message: string) => Promise<void>;

export interface NotificationDispatcher {
  notifyOnce(
    key: string,
    title: string,
    message: string,
    nowMs?: number,
    deliveryFn?: NotifyDeliveryFn,
  ): Promise<boolean>;
  hasSent(key: string): Promise<boolean>;
  reset(): Promise<void>;
}

function resolveStorageArea(provided?: StorageAreaLike): StorageAreaLike | null {
  if (provided) return provided;
  const chromeLocal = globalThis.chrome?.storage?.local as StorageAreaLike | undefined;
  return chromeLocal ?? null;
}

function normalizeLedger(raw: unknown, nowMs: number): Record<string, number> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return {};
  }
  const cutoffMs = nowMs - LEDGER_TTL_MS;
  const entries: Array<[string, number]> = [];
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'number' && Number.isFinite(v) && v >= cutoffMs) {
      entries.push([k, v]);
    }
  }
  entries.sort((a, b) => b[1] - a[1]);
  const bounded = entries.slice(0, MAX_LEDGER_ENTRIES);
  return Object.fromEntries(bounded);
}

/**
 * Dispatch a native MV3 browser notification via `chrome.notifications.create`
 * when available in the runtime environment.
 */
export async function sendChromeNotification(
  title: string,
  message: string,
  id?: string,
): Promise<void> {
  const notificationsApi = globalThis.chrome?.notifications;
  if (!notificationsApi || typeof notificationsApi.create !== 'function') {
    return;
  }

  const iconUrl =
    typeof globalThis.chrome?.runtime?.getURL === 'function'
      ? globalThis.chrome.runtime.getURL('icons/icon128.png')
      : 'icons/icon128.png';

  const notificationId = id ?? `kick-tracker:${Date.now()}`;
  try {
    await new Promise<void>((resolve) => {
      const maybePromise = notificationsApi.create(
        notificationId,
        {
          type: 'basic',
          iconUrl,
          title,
          message,
        },
        () => resolve(),
      ) as unknown;
      if (
        maybePromise !== null &&
        typeof maybePromise === 'object' &&
        'then' in maybePromise &&
        typeof (maybePromise as Promise<unknown>).then === 'function'
      ) {
        void (maybePromise as Promise<unknown>).then(
          () => resolve(),
          () => resolve(),
        );
      }
    });
  } catch {
    // Notification delivery errors must never crash background service worker cycles.
  }
}

/**
 * Create a serialized notification dispatcher that deduplicates keys in
 * `chrome.storage.local` (or an in-memory fallback when storage is unavailable).
 */
export function createNotifier(storageArea?: StorageAreaLike): NotificationDispatcher {
  let memoryLedger: Record<string, number> = {};
  let queue: Promise<unknown> = Promise.resolve();

  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const result = queue.then(task, task);
    queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async function readLedger(nowMs: number): Promise<Record<string, number>> {
    const area = resolveStorageArea(storageArea);
    if (!area) {
      memoryLedger = normalizeLedger(memoryLedger, nowMs);
      return { ...memoryLedger };
    }
    const stored = await area.get(NOTIFIER_STORAGE_KEY);
    return normalizeLedger(stored?.[NOTIFIER_STORAGE_KEY], nowMs);
  }

  async function writeLedger(ledger: Record<string, number>, nowMs: number): Promise<void> {
    const normalized = normalizeLedger(ledger, nowMs);
    const area = resolveStorageArea(storageArea);
    if (!area) {
      memoryLedger = normalized;
      return;
    }
    await area.set({ [NOTIFIER_STORAGE_KEY]: normalized });
  }

  return {
    notifyOnce(
      key: string,
      title: string,
      message: string,
      nowMs = Date.now(),
      deliveryFn?: NotifyDeliveryFn,
    ): Promise<boolean> {
      return enqueue(async () => {
        const ledger = await readLedger(nowMs);
        if (key in ledger) {
          return false;
        }
        const deliver =
          deliveryFn ?? ((nKey, nTitle, nMsg) => sendChromeNotification(nTitle, nMsg, nKey));
        await deliver(key, title, message);
        ledger[key] = nowMs;
        await writeLedger(ledger, nowMs);
        return true;
      });
    },

    hasSent(key: string): Promise<boolean> {
      return enqueue(async () => {
        const ledger = await readLedger(Date.now());
        return key in ledger;
      });
    },

    reset(): Promise<void> {
      return enqueue(async () => {
        memoryLedger = {};
        const area = resolveStorageArea(storageArea);
        if (area) {
          await area.set({ [NOTIFIER_STORAGE_KEY]: {} });
        }
      });
    },
  };
}

export const defaultNotifier = createNotifier();

function formatRemainingDuration(ms: number): string {
  const totalMinutes = Math.max(1, Math.ceil(ms / 60_000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours > 0 && minutes > 0) return `${hours}h ${minutes}m`;
  if (hours > 0) return `${hours}h`;
  return `${minutes}m`;
}

/**
 * Evaluate streak warning and 3-hour watch-case readiness for the current reset cycle
 * and fire deduplicated desktop notifications when enabled.
 */
export async function dispatchCycleNotifications(
  state: AppState,
  nowMs: number,
  notifyFn?: NotifyDeliveryFn,
  notifier: NotificationDispatcher = defaultNotifier,
): Promise<void> {
  const prefs = state.uiPrefs.notifications;
  const timers = computeStreakTimers(
    state.streakState,
    prefs.streakWarningHoursBeforeReset,
    nowMs,
  );

  if (prefs.dailyReady && prefs.streakWarningHoursBeforeReset > 0 && timers.streakWarningActive) {
    const key = `streak-saver:${timers.cycleKey}`;
    const remaining = formatRemainingDuration(timers.msUntilReset);
    const streakDays = state.streakState.currentStreakDays;
    await notifier.notifyOnce(
      key,
      'Streak Saver',
      `Daily Reward unclaimed (${streakDays}d streak) — resets in ${remaining}.`,
      nowMs,
      notifyFn,
    );
  }

  if (prefs.watchCaseReady && timers.watchCaseReady) {
    const key = `watch-case-ready:${timers.cycleKey}`;
    const caseLabel = state.streakState.watchCaseName?.trim() || '3-Hour Watch Case';
    const progressMin = Math.floor(timers.watchCaseMinutesInCycle);
    await notifier.notifyOnce(
      key,
      '3-Hour Case Ready',
      `${caseLabel} unlocked (${progressMin}/${timers.watchCaseTargetMinutes}m) — ready to claim.`,
      nowMs,
      notifyFn,
    );
  }
}
