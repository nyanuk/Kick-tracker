import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { announceDesktopPresence, handleDesktopAuthSync } from '../src/background/serviceWorker.js';
import {
  DESKTOP_HANDOFF_STORAGE_KEY,
  resolveAndPersistDesktopHandoff,
  startDesktopAuthHandoff,
} from '../src/content/desktopAuthHandoff.js';
import type { ExtensionRuntimeMessage, ExtensionRuntimeResponse } from '../src/shared/messages.js';

function createFakeStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
  };
}

function createFakeBannerDom() {
  const children: Array<{ id?: string; textContent?: string | null; style: Record<string, string>; remove?: () => void }> = [];
  const makeNode = (tagName: string) => {
    const listeners = new Map<string, Array<() => void>>();
    const node: any = {
      tagName: tagName.toUpperCase(),
      id: '',
      type: '',
      textContent: '',
      style: {} as Record<string, string>,
      children: [] as any[],
      setAttribute: vi.fn(),
      appendChild(child: any) {
        this.children.push(child);
        return child;
      },
      addEventListener(evt: string, fn: () => void) {
        const list = listeners.get(evt) ?? [];
        list.push(fn);
        listeners.set(evt, list);
      },
      click() {
        for (const fn of listeners.get('click') ?? []) fn();
      },
      remove() {
        const idx = children.indexOf(this);
        if (idx >= 0) children.splice(idx, 1);
      },
    };
    return node;
  };
  const body = makeNode('body');
  const doc = {
    body,
    documentElement: body,
    getElementById: (id: string) => body.children.find((c: any) => c.id === id) ?? null,
    createElement: (tag: string) => makeNode(tag),
  } as unknown as Document;
  return { body, doc };
}

describe('handleDesktopAuthSync', () => {
  it('validates port and state token before accessing cookies or network', async () => {
    const invalidPort = await handleDesktopAuthSync(80, 'a'.repeat(32));
    expect(invalidPort.ok).toBe(false);

    const invalidState = await handleDesktopAuthSync(43210, 'not-hex!');
    expect(invalidState.ok).toBe(false);
  });

  it('returns waiting_login when only guest cookies exist', async () => {
    const fetchMock = vi.fn();
    const res = await handleDesktopAuthSync(43210, 'a'.repeat(48), {
      getAllCookies: async () => [
        { name: 'kick_session', value: 'guest-only', domain: '.kick.com' },
      ],
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(res).toEqual({ ok: true, desktopAuthStatus: 'waiting_login' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('forwards authenticated session_token cookies to loopback callback and returns connected with username', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, username: 'nanuk007' }),
    }));
    const validState = 'b'.repeat(48);
    const res = await handleDesktopAuthSync(45678, validState, {
      getAllCookies: async () => [
        { name: 'session_token', value: '123456%7Ctok', domain: '.kick.com', httpOnly: false },
        { name: 'XSRF-TOKEN', value: 'xsrf', domain: '.kick.com', httpOnly: false },
      ],
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(res).toEqual({ ok: true, desktopAuthStatus: 'connected', username: 'nanuk007' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://127.0.0.1:45678/auth/callback');
    const parsedBody = JSON.parse(String(init.body));
    expect(parsedBody.state).toBe(validState);
    expect(parsedBody.cookies.map((c: { name: string }) => c.name)).toEqual([
      'session_token',
      'XSRF-TOKEN',
    ]);
  });

  it('returns processing on HTTP 202 and unreachable without localhost jargon on network failure', async () => {
    const processingFetch = vi.fn(async () => ({
      ok: true,
      status: 202,
      json: async () => ({ ok: true, status: 'processing' }),
    }));
    const procRes = await handleDesktopAuthSync(45678, 'b'.repeat(48), {
      getAllCookies: async () => [
        { name: 'session_token', value: '123456%7Ctok', domain: '.kick.com', httpOnly: false },
      ],
      fetchImpl: processingFetch as unknown as typeof fetch,
    });
    expect(procRes).toEqual({ ok: true, desktopAuthStatus: 'processing' });

    const offlineFetch = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    const offlineRes = await handleDesktopAuthSync(45678, 'b'.repeat(48), {
      getAllCookies: async () => [
        { name: 'session_token', value: '123456%7Ctok', domain: '.kick.com', httpOnly: false },
      ],
      fetchImpl: offlineFetch as unknown as typeof fetch,
    });
    expect(offlineRes.ok).toBe(false);
    expect(offlineRes.desktopAuthStatus).toBe('unreachable');
    expect('error' in offlineRes ? offlineRes.error.toLowerCase() : '').not.toContain('localhost');
  });

  it('returns expired when callback rejects with 403', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: false,
      status: 403,
      json: async () => ({ error: 'Invalid or expired auth state token.' }),
    }));
    const res = await handleDesktopAuthSync(45678, 'c'.repeat(48), {
      getAllCookies: async () => [
        { name: 'session_token', value: '123456%7Ctok', domain: '.kick.com', httpOnly: false },
      ],
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(res.ok).toBe(false);
    expect(res.desktopAuthStatus).toBe('expired');
  });
});

describe('announceDesktopPresence', () => {
  it('pings the desktop /health endpoint once per state without sending cookies', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200 }));
    const announced = new Set<string>();
    const state = 'd'.repeat(48);

    expect(
      await announceDesktopPresence(45678, state, {
        fetchImpl: fetchMock as unknown as typeof fetch,
        announced,
      }),
    ).toBe(true);
    expect(
      await announceDesktopPresence(45678, state, {
        fetchImpl: fetchMock as unknown as typeof fetch,
        announced,
      }),
    ).toBe(false);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`http://127.0.0.1:45678/health?state=${state}`);
    expect(init.method).toBe('GET');
    expect(init.body).toBeUndefined();
  });

  it('rejects invalid port/state and allows a retry after a network failure', async () => {
    const fetchMock = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    const announced = new Set<string>();
    expect(await announceDesktopPresence(80, 'e'.repeat(48), { announced })).toBe(false);
    expect(await announceDesktopPresence(45678, 'nope', { announced })).toBe(false);

    const state = 'e'.repeat(48);
    expect(
      await announceDesktopPresence(45678, state, {
        fetchImpl: fetchMock as unknown as typeof fetch,
        announced,
      }),
    ).toBe(false);
    expect(announced.has(state)).toBe(false);
  });
});

describe('desktopAuthHandoff content script helper', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('captures query params, cleans URL with replaceState, and persists across OAuth reload', () => {
    const storage = createFakeStorage();
    const replaceState = vi.fn();
    const state = 'd'.repeat(48);

    const winLanding = {
      location: { href: `https://kick.com/?kt_desktop_port=51234&kt_desktop_state=${state}&foo=1` },
      history: { replaceState },
      sessionStorage: storage,
    } as unknown as Window;

    const handoff = resolveAndPersistDesktopHandoff(winLanding, 1_000_000);
    expect(handoff).toEqual({ port: 51234, state, startedAt: 1_000_000 });
    expect(replaceState).toHaveBeenCalledWith(null, '', '/?foo=1');

    // Simulate returning from Google OAuth redirect with clean URL
    const winAfterOAuth = {
      location: { href: 'https://kick.com/' },
      history: { replaceState: vi.fn() },
      sessionStorage: storage,
    } as unknown as Window;

    const restored = resolveAndPersistDesktopHandoff(winAfterOAuth, 1_030_000);
    expect(restored).toEqual({ port: 51234, state, startedAt: 1_000_000 });
  });

  it('polls background worker until connected, clears storage, and stops timer', async () => {
    const storage = createFakeStorage();
    const { body, doc } = createFakeBannerDom();
    const state = 'e'.repeat(48);
    const win = {
      location: { href: `https://kick.com/?kt_desktop_port=51235&kt_desktop_state=${state}` },
      history: { replaceState: vi.fn() },
      sessionStorage: storage,
    } as unknown as Window;

    let callCount = 0;
    const sent: ExtensionRuntimeMessage[] = [];
    const sendMessage = vi.fn(async (msg: ExtensionRuntimeMessage): Promise<ExtensionRuntimeResponse> => {
      sent.push(msg);
      callCount += 1;
      if (callCount < 2) {
        return { ok: true, desktopAuthStatus: 'waiting_login' };
      }
      return { ok: true, desktopAuthStatus: 'connected' };
    });

    const stop = startDesktopAuthHandoff(win, doc, {
      sendMessage,
      nowMs: () => 5_000,
      pollIntervalMs: 1_000,
    });

    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(storage.getItem(DESKTOP_HANDOFF_STORAGE_KEY)).not.toBeNull();

    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    expect(storage.getItem(DESKTOP_HANDOFF_STORAGE_KEY)).toBeNull();

    const bannerText = body.children[0].children[1].textContent;
    expect(bannerText).toContain('Connected to Kick Tracker Desktop');

    // No further polling after connected
    await vi.advanceTimersByTimeAsync(5_000);
    expect(sent).toHaveLength(2);
    stop();
  });

  it('displays connected username and clears stale handoff after two unreachable responses', async () => {
    const storage = createFakeStorage();
    const { body, doc } = createFakeBannerDom();
    const state = 'f'.repeat(48);
    const win = {
      location: { href: `https://kick.com/?kt_desktop_port=51236&kt_desktop_state=${state}` },
      history: { replaceState: vi.fn() },
      sessionStorage: storage,
    } as unknown as Window;

    let step = 0;
    const sendMessage = vi.fn(async (): Promise<ExtensionRuntimeResponse> => {
      step += 1;
      if (step === 1) {
        return { ok: true, desktopAuthStatus: 'processing' };
      }
      return { ok: true, desktopAuthStatus: 'connected', username: 'nanuk007' };
    });

    const stop = startDesktopAuthHandoff(win, doc, {
      sendMessage,
      nowMs: () => 5_000,
      pollIntervalMs: 1_000,
    });

    await vi.waitFor(() => expect(step).toBe(1));
    expect(body.children[0].children[1].textContent).toContain('Step 2 of 2');

    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => expect(step).toBe(2));
    expect(body.children[0].children[1].textContent).toContain('@nanuk007');
    stop();

    // Unreachable recovery test
    const storage2 = createFakeStorage();
    const { body: body2, doc: doc2 } = createFakeBannerDom();
    const win2 = {
      location: { href: `https://kick.com/?kt_desktop_port=51237&kt_desktop_state=${state}` },
      history: { replaceState: vi.fn() },
      sessionStorage: storage2,
    } as unknown as Window;

    const sendOffline = vi.fn(async (): Promise<ExtensionRuntimeResponse> => ({
      ok: false,
      desktopAuthStatus: 'unreachable',
      error: 'Kick Tracker Desktop is not waiting for sign-in right now.',
    }));

    const stop2 = startDesktopAuthHandoff(win2, doc2, {
      sendMessage: sendOffline,
      nowMs: () => 5_000,
      pollIntervalMs: 1_000,
    });

    await vi.waitFor(() => expect(sendOffline).toHaveBeenCalledTimes(1));
    expect(body2.children[0].children[1].textContent).toContain('Reconnecting to Kick Tracker Desktop');
    expect(storage2.getItem(DESKTOP_HANDOFF_STORAGE_KEY)).not.toBeNull();

    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => expect(sendOffline).toHaveBeenCalledTimes(2));
    expect(storage2.getItem(DESKTOP_HANDOFF_STORAGE_KEY)).toBeNull();
    const endedText = body2.children[0].children[1].textContent ?? '';
    expect(endedText).toContain('This sign-in link has ended');
    expect(endedText.toLowerCase()).not.toContain('localhost');
    expect(body2.children[0].children[2].children[0].style.display).toBe('none');

    await vi.advanceTimersByTimeAsync(4_000);
    expect(sendOffline).toHaveBeenCalledTimes(2);
    stop2();
  });
});

describe('handleDesktopAuthSync for Twitch', () => {
  it('reads twitch.tv cookies and waits until auth-token exists', async () => {
    const fetchMock = vi.fn();
    const domains: string[] = [];
    const waiting = await handleDesktopAuthSync(
      43210,
      'c'.repeat(48),
      {
        getAllCookies: async (filter) => {
          domains.push(filter.domain);
          return [{ name: 'unique_id', value: 'guest', domain: '.twitch.tv' }];
        },
        fetchImpl: fetchMock as unknown as typeof fetch,
      },
      'twitch',
    );
    expect(domains).toEqual(['twitch.tv']);
    expect(waiting).toEqual({ ok: true, desktopAuthStatus: 'waiting_login' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('forwards the auth-token with platform twitch', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) }));
    const res = await handleDesktopAuthSync(
      43210,
      'd'.repeat(48),
      {
        getAllCookies: async () => [
          { name: 'unique_id', value: 'guest', domain: '.twitch.tv' },
          { name: 'auth-token', value: 'tw-token', domain: '.twitch.tv' },
        ],
        fetchImpl: fetchMock as unknown as typeof fetch,
      },
      'twitch',
    );
    expect(res).toEqual({ ok: true, desktopAuthStatus: 'connected' });
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.platform).toBe('twitch');
    expect(body.cookies[0].name).toBe('auth-token');
  });
});
