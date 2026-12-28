import { describe, expect, it, vi } from 'vitest';
import {
  createStreamAllyWatcher,
  HARDCORE_EVENT_ID,
  parseOpenClaims,
  parseStreamAllyUser,
  STREAMALLY_API,
  STREAMALLY_DELAYS,
  type StreamAllyAccountHandle,
} from '../src/main/streamAllyBadges.js';

const NOW = Date.parse('2026-12-28T20:00:00Z');
const CLAIMS_URL = `${STREAMALLY_API}/public/event/${HARDCORE_EVENT_ID}/claim`;

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status });

const openClaim = (id: string, name: string, minutes = 10) => ({
  id,
  name: `claim-${id}`,
  closesAt: new Date(NOW + minutes * 60_000).toISOString(),
  badge: { id: `b-${id}`, name, description: '', assets: null },
  variant: null,
});

/** An account whose StreamAlly session answers like the real site. */
function account(
  accountId: 'a1' | 'a2',
  options: { signedIn: boolean; claim?: (id: string) => Response },
) {
  const fetchFn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const href = String(url);
    if (href.endsWith('/user/me')) {
      return options.signedIn
        ? json(200, { result: { name: `user-${accountId}`, access_token: `tok-${accountId}` } })
        : json(401, { error: 'unauthorized' });
    }
    if (href.includes('/badge/claim/') && init?.method === 'POST') {
      const id = href.split('/').pop() ?? '';
      return options.claim ? options.claim(id) : json(200, { result: { badgeId: 'x', variantId: null, alreadyOwned: false } });
    }
    return json(404, {});
  });
  const handle: StreamAllyAccountHandle = {
    accountId,
    label: accountId === 'a1' ? 'terezkaonly' : 'nanuk007',
    fetch: fetchFn as unknown as typeof fetch,
  };
  return { handle, fetchFn };
}

function setup(claims: unknown[], accounts: StreamAllyAccountHandle[], live: boolean | null = true) {
  const env = { claims, now: NOW };
  const publicFetch = vi.fn(async (url: string | URL | Request) =>
    String(url) === CLAIMS_URL ? json(200, { result: env.claims }) : json(404, {}),
  );
  const notify = vi.fn();
  const onChange = vi.fn();
  const watcher = createStreamAllyWatcher({
    publicFetch: publicFetch as unknown as typeof fetch,
    isStreamerLive: async () => live,
    accounts: () => accounts,
    notify,
    onChange,
    now: () => env.now,
  });
  return { env, watcher, notify, onChange, publicFetch };
}

describe('StreamAlly answers', () => {
  it('keeps only claims that are still open and names them after the badge', () => {
    expect(
      parseOpenClaims(
        { result: [openClaim('c1', 'Architect'), openClaim('c2', 'Old', -1), { id: 'bad' }] },
        NOW,
      ),
    ).toEqual([{ id: 'c1', badgeName: 'Architect', closesAt: new Date(NOW + 600_000).toISOString() }]);
    expect(parseOpenClaims({ result: [] }, NOW)).toEqual([]);
    expect(parseOpenClaims(null, NOW)).toEqual([]);
  });

  it('reads the signed-in user and token', () => {
    expect(
      parseStreamAllyUser({
        result: { name: 'nanuk007', access_token: 't', currentEnvironment: { slug: 'cz' } },
      }),
    ).toEqual({ name: 'nanuk007', token: 't', environment: 'cz' });
    expect(parseStreamAllyUser({ result: null })).toBeNull();
  });
});

describe('StreamAlly badge watcher', () => {
  it('waits quietly when nothing is open: 2 min while live, 10 min offline, 1 min when off', async () => {
    const a1 = account('a1', { signedIn: true });
    const live = setup([], [a1.handle], true);
    expect(await live.watcher.tick(true)).toBe(STREAMALLY_DELAYS.live);
    expect(live.watcher.getStatus()).toMatchObject({ enabled: true, streamerLive: true, openClaims: [] });
    expect(live.watcher.getStatus().accounts[0]).toMatchObject({ signedIn: true, userName: 'user-a1' });

    const offline = setup([], [a1.handle], false);
    expect(await offline.watcher.tick(true)).toBe(STREAMALLY_DELAYS.offline);

    const off = setup([openClaim('c1', 'Architect')], [a1.handle]);
    expect(await off.watcher.tick(false)).toBe(STREAMALLY_DELAYS.off);
    expect(off.publicFetch).not.toHaveBeenCalled();
  });

  it('claims an open badge once for every signed-in account, with its token', async () => {
    const a1 = account('a1', { signedIn: true });
    const a2 = account('a2', { signedIn: true });
    const { watcher, notify } = setup([openClaim('c1', 'Architect')], [a1.handle, a2.handle]);

    expect(await watcher.tick(true)).toBe(STREAMALLY_DELAYS.live);
    const posts = (f: typeof a1.fetchFn) => f.mock.calls.filter(([, init]) => init?.method === 'POST');
    expect(posts(a1.fetchFn)).toHaveLength(1);
    expect(posts(a2.fetchFn)).toHaveLength(1);
    const [url, init] = posts(a1.fetchFn)[0];
    expect(String(url)).toBe(`${STREAMALLY_API}/badge/claim/c1`);
    expect(init?.headers).toMatchObject({ Authorization: 'Bearer tok-a1' });
    expect(notify).toHaveBeenCalledWith('streamally:c1:a1', 'StreamAlly badge claimed', 'terezkaonly: Architect');
    expect(watcher.getStatus().log.map((e) => [e.accountId, e.result])).toEqual([
      ['a1', 'claimed'],
      ['a2', 'claimed'],
    ]);

    // Still open on the next check: nothing is claimed twice.
    await watcher.tick(true);
    expect(posts(a1.fetchFn)).toHaveLength(1);
  });

  it('warns an account without a StreamAlly sign-in and checks again soon', async () => {
    const a1 = account('a1', { signedIn: false });
    const { watcher, notify } = setup([openClaim('c1', 'Architect', 12)], [a1.handle]);
    expect(await watcher.tick(true)).toBe(STREAMALLY_DELAYS.claimOpen);
    expect(notify).toHaveBeenCalledWith(
      'streamally:c1:a1:login',
      'StreamAlly badge is open now',
      expect.stringContaining('Architect closes in 12 min'),
    );
    expect(watcher.getStatus().accounts[0]).toMatchObject({ signedIn: false });
  });

  it('records already-owned and closed claims, and a claim that closed unclaimed as missed', async () => {
    const a1 = account('a1', {
      signedIn: true,
      claim: () => json(200, { result: { badgeId: 'x', variantId: null, alreadyOwned: true } }),
    });
    const a2 = account('a2', { signedIn: true, claim: () => json(500, { error: 'boom' }) });
    const { env, watcher } = setup([openClaim('c1', 'Architect')], [a1.handle, a2.handle]);

    expect(await watcher.tick(true)).toBe(STREAMALLY_DELAYS.claimOpen);
    expect(watcher.getStatus().accounts[1].lastResult).toContain('boom');

    env.claims = [];
    env.now += 20_000;
    await watcher.tick(true);
    expect(watcher.getStatus().log.map((e) => [e.accountId, e.result])).toEqual([
      ['a1', 'already'],
      ['a2', 'missed'],
    ]);
  });

  it('treats a 409 as a closed claim and stops retrying it', async () => {
    const a1 = account('a1', { signedIn: true, claim: () => json(409, { error: 'closed' }) });
    const { watcher } = setup([openClaim('c1', 'Architect')], [a1.handle]);
    expect(await watcher.tick(true)).toBe(STREAMALLY_DELAYS.live);
    expect(watcher.getStatus().log[0]).toMatchObject({ result: 'closed' });
  });
});
