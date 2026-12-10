import type { ChatObservation } from '@kick-tracker/core';
import { readChatLines, type ChatLine } from './chatDom.js';

const MAX_OBSERVATIONS = 1000;

export interface ChatWatcher {
  /** Chat lines seen so far, oldest first. */
  getObservations(): ChatObservation[];
  /** Pick up lines rendered since the last poll. */
  poll(nowMs: number): void;
  /** Forget everything (the tab moved to another channel). */
  reset(): void;
}

/**
 * Keep a rolling window of chat. Polled rather than observed: Kick virtualizes
 * the list, so rows are constantly remounted without being new messages.
 */
export function createChatWatcher(
  doc: Document,
  readLines: (doc: Document) => ChatLine[] = readChatLines,
): ChatWatcher {
  let seen = new Map<string, ChatObservation>();

  return {
    getObservations: () => [...seen.values()],
    poll: (nowMs) => {
      for (const { key, sender, text } of readLines(doc)) {
        if (!seen.has(key)) seen.set(key, { at: nowMs, sender, text });
      }
      // Map iteration is insertion order, so the oldest lines come first.
      for (const key of seen.keys()) {
        if (seen.size <= MAX_OBSERVATIONS) break;
        seen.delete(key);
      }
    },
    reset: () => {
      seen = new Map();
    },
  };
}
