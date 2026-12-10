import type { DomProfileSnapshot, DomRewardsModalSnapshot } from '@kick-tracker/core';
import { startAutoChat } from './autoChat.js';
import { startDesktopAuthHandoff } from './desktopAuthHandoff.js';
import { startDomObserver } from './domObserver.js';
import { mountHud } from './hud/mountHud.js';
import { sendRuntimeMessage, startIsolatedBridge } from './isolatedBridge.js';
import { startPlayerMonitor } from './playerMonitor.js';

interface ContentWindow extends Window {
  __kickTrackerContentStarted?: boolean;
}

/**
 * Wire the isolated-world message bridge, DOM mutation observer, and player
 * monitor inside a Kick.com tab once DOM is ready.
 */
export function startContentMain(win: Window, doc: Document): () => void {
  const contentWin = win as ContentWindow;
  if (contentWin.__kickTrackerContentStarted) {
    return () => {};
  }
  contentWin.__kickTrackerContentStarted = true;

  let stopped = false;
  const cleanups: Array<() => void> = [];

  // Attach the postMessage bridge immediately at document_start so early API taps are captured.
  cleanups.push(startIsolatedBridge(win));

  const startDomDependentMonitors = (): void => {
    if (stopped) return;

    const stopDomObserver = startDomObserver(
      doc,
      (snapshot: DomProfileSnapshot) => {
        sendRuntimeMessage({
          type: 'DOM_PROFILE_SNAPSHOT',
          snapshot,
          capturedAt: new Date().toISOString(),
        });
      },
      (snapshot: DomRewardsModalSnapshot) => {
        sendRuntimeMessage({
          type: 'DOM_REWARDS_SNAPSHOT',
          snapshot,
          capturedAt: new Date().toISOString(),
        });
      },
    );

    const stopPlayerMonitor = startPlayerMonitor(doc);
    const unmountHud = mountHud(doc);
    const stopDesktopHandoff = startDesktopAuthHandoff(win, doc);
    const stopAutoChat = startAutoChat(win, doc);
    cleanups.push(
      stopDomObserver,
      stopPlayerMonitor,
      unmountHud,
      stopDesktopHandoff,
      stopAutoChat,
    );
  };

  if (doc.readyState !== 'loading' && doc.body) {
    startDomDependentMonitors();
  } else {
    const onDomReady = (): void => {
      startDomDependentMonitors();
    };
    doc.addEventListener('DOMContentLoaded', onDomReady, { once: true });
    cleanups.push(() => doc.removeEventListener('DOMContentLoaded', onDomReady));
  }

  return () => {
    if (stopped) return;
    stopped = true;
    for (const stop of cleanups) {
      stop();
    }
    contentWin.__kickTrackerContentStarted = false;
  };
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  startContentMain(window, document);
}
