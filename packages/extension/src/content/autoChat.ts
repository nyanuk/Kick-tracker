import {
  autoChatSessionKey,
  planAutoChatSend,
  recordAutoChatSend,
  type AutoChatPlan,
  type AutoChatState,
} from '@kick-tracker/core';
import { sendRuntimeRequest } from '../shared/trackerView.js';
import { isChatReady, sendChatMessage, type SendChatResult } from './chatDom.js';
import { createChatWatcher, type ChatWatcher } from './chatWatcher.js';
import { readVideoHeartbeat } from './playerMonitor.js';

export const AUTO_CHAT_TICK_MS = 2000;
export const AUTO_CHAT_STATE_REFRESH_MS = 15_000;
/** Wait this long after Kick refuses a message before trying again. */
export const AUTO_CHAT_FAILURE_BACKOFF_MS = 2 * 60_000;
const SEND_LOCK = 'kick-tracker-auto-chat';

export interface AutoChatPage {
  channelSlug: string | null;
  playing: boolean;
  chatReady: boolean;
  blocked: boolean; // login wall or human-verification page
}

export interface AutoChatSent {
  channelSlug: string;
  sessionKey: string;
  text: string;
  source: 'scheduled' | 'copycat';
}

export interface AutoChatDeps {
  now: () => number;
  loadState: () => Promise<AutoChatState | null>;
  readPage: () => AutoChatPage;
  send: (text: string) => Promise<SendChatResult>;
  reportSent: (sent: AutoChatSent) => Promise<void>;
  /** Run `task` unless another kick.com tab is sending right now. */
  withSendLock: (task: () => Promise<void>) => Promise<void>;
  watcher: ChatWatcher;
}

/**
 * Build the auto-chat step function. Whether to send is decided by
 * `planAutoChatSend` in core; this supplies the clock and page facts, does the
 * typing, and reports each send so the daily caps survive reloads.
 */
export function createAutoChatTick(deps: AutoChatDeps): () => Promise<void> {
  let state: AutoChatState | null = null;
  let lastLoadMs = -Infinity;
  let retryAfterMs = -Infinity;
  let currentSlug: string | null = null;
  let sessionStartedAtMs = 0;
  let busy = false;

  const plan = (nowMs: number, page: AutoChatPage): AutoChatPlan => {
    if (!state || page.blocked || nowMs < retryAfterMs) {
      return { action: 'idle', reason: 'Not ready.' };
    }
    return planAutoChatSend({
      config: state.config,
      runtime: state.runtime,
      nowMs,
      channelSlug: page.channelSlug,
      sessionKey: autoChatSessionKey(page.channelSlug, nowMs),
      playing: page.playing,
      chatReady: page.chatReady,
      sessionStartedAtMs,
      observations: deps.watcher.getObservations(),
    });
  };

  const load = async (): Promise<void> => {
    lastLoadMs = deps.now();
    state = await deps.loadState();
  };

  const sendIfStillDue = async (): Promise<void> => {
    // Another tab may have sent since our last load, so decide on fresh state.
    await load();
    const nowMs = deps.now();
    const page = deps.readPage();
    if (page.channelSlug !== currentSlug) return;
    const decision = plan(nowMs, page);
    const sessionKey = autoChatSessionKey(page.channelSlug, nowMs);
    if (decision.action !== 'send' || !state || !page.channelSlug || !sessionKey) return;

    const result = await deps.send(decision.text);
    if (!result.ok) {
      retryAfterMs = deps.now() + AUTO_CHAT_FAILURE_BACKOFF_MS;
      console.info(`[Kick Tracker] Auto-chat: ${result.error ?? 'send failed'}`);
      return;
    }
    const sent: AutoChatSent = {
      channelSlug: page.channelSlug,
      sessionKey,
      text: decision.text,
      source: decision.source,
    };
    state = recordAutoChatSend(state, { ...sent, atIso: new Date(deps.now()).toISOString() });
    await deps.reportSent(sent);
  };

  return async () => {
    if (busy) return;
    busy = true;
    try {
      const nowMs = deps.now();
      if (nowMs - lastLoadMs >= AUTO_CHAT_STATE_REFRESH_MS) await load();
      if (!state?.config.enabled) {
        currentSlug = null; // the read-first delay restarts when switched back on
        return;
      }

      const page = deps.readPage();
      if (page.channelSlug !== currentSlug) {
        currentSlug = page.channelSlug;
        sessionStartedAtMs = nowMs;
        deps.watcher.reset();
      }
      if (state.config.copycat.enabled) deps.watcher.poll(nowMs);

      if (plan(nowMs, page).action === 'send') {
        await deps.withSendLock(sendIfStillDue);
      }
    } finally {
      busy = false;
    }
  };
}

/** Run auto-chat on a kick.com tab until the returned function is called. */
export function startAutoChat(win: Window, doc: Document): () => void {
  const tick = createAutoChatTick({
    now: () => Date.now(),
    loadState: async () => {
      const res = await sendRuntimeRequest({ type: 'GET_STATE' });
      return res?.ok ? (res.state?.autoChat ?? null) : null;
    },
    readPage: () => {
      const beat = readVideoHeartbeat(doc, win.location.href);
      return {
        channelSlug: beat.channelSlug,
        playing: beat.isLive && !beat.paused && beat.readyState >= 2,
        chatReady: isChatReady(doc),
        blocked: beat.isAuthOrChallengePage,
      };
    },
    send: (text) => sendChatMessage(doc, text),
    reportSent: async (sent) => {
      await sendRuntimeRequest({ type: 'AUTO_CHAT_SENT', ...sent });
    },
    withSendLock: async (task) => {
      await win.navigator.locks.request(SEND_LOCK, { ifAvailable: true }, async (lock) => {
        if (lock) await task();
      });
    },
    watcher: createChatWatcher(doc),
  });

  const timer = setInterval(() => {
    void tick().catch(() => {
      // Extension reloaded or page tearing down; the next tick retries.
    });
  }, AUTO_CHAT_TICK_MS);
  return () => clearInterval(timer);
}
