import { sanitizeDebugPayload } from '@kick-tracker/core';
import type { ExtensionRuntimeMessage, MainWorldTapMessage } from '../shared/messages.js';

const KICK_ORIGIN = 'https://kick.com';

/**
 * Safely forward a typed message to the extension background service worker,
 * swallowing invalidated-context or missing-runtime errors.
 */
export function sendRuntimeMessage(message: ExtensionRuntimeMessage): void {
  try {
    const runtime = globalThis.chrome?.runtime;
    if (!runtime || typeof runtime.sendMessage !== 'function') return;

    const maybePromise = runtime.sendMessage(message) as unknown;
    if (
      maybePromise !== null &&
      typeof maybePromise === 'object' &&
      'catch' in maybePromise &&
      typeof (maybePromise as Promise<unknown>).catch === 'function'
    ) {
      void (maybePromise as Promise<unknown>).catch(() => {});
    }
  } catch {
    // Ignore errors when extension context is unavailable or invalidated.
  }
}

function isValidTapMessage(data: unknown): data is MainWorldTapMessage {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    return false;
  }
  const candidate = data as Partial<MainWorldTapMessage>;
  return (
    candidate.type === 'KICK_TRACKER_TAP' &&
    typeof candidate.endpointPath === 'string' &&
    candidate.endpointPath.length > 0 &&
    typeof candidate.capturedAt === 'string' &&
    candidate.capturedAt.length > 0 &&
    'payload' in candidate &&
    candidate.payload !== undefined
  );
}

/**
 * Listen for sanitized MAIN-world tap messages on `win` and forward them to the
 * background service worker via `chrome.runtime.sendMessage`.
 */
export function startIsolatedBridge(win: Window): () => void {
  let stopped = false;

  const handleMessage = (event: MessageEvent): void => {
    if (stopped) return;
    if (event.source !== win || event.origin !== KICK_ORIGIN) {
      return;
    }
    if (!isValidTapMessage(event.data)) {
      return;
    }

    const msg: ExtensionRuntimeMessage = {
      type: 'TAP_API_PAYLOAD',
      endpointPath: event.data.endpointPath,
      payload: sanitizeDebugPayload(event.data.payload),
      capturedAt: event.data.capturedAt,
    };
    sendRuntimeMessage(msg);
  };

  win.addEventListener('message', handleMessage);

  return () => {
    if (stopped) return;
    stopped = true;
    win.removeEventListener('message', handleMessage);
  };
}
