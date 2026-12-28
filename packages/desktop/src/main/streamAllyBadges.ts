import type { StreamAllyAccountStatus, StreamAllyStatus } from '../shared/ipc.js';
import type { KickAccountId } from '../shared/kickAccounts.js';

/**
 * StreamAlly's Hardcore Challenge (Haiset's Minecraft series). When the streamer
 * finishes a goal, its badge opens for about 15 minutes; anyone signed in to
 * StreamAlly can claim it in that window. This watcher spots open claims and
 * claims them for every Kick account that has a StreamAlly sign-in.
 */
export const STREAMALLY_ORIGIN = 'https://www.streamally.gg';
export const STREAMALLY_API = `${STREAMALLY_ORIGIN}/api`;
export const STREAMALLY_SIGN_IN_URL = `${STREAMALLY_API}/auth/user/kick`;
export const STREAMALLY_BADGE_PAGE = `${STREAMALLY_ORIGIN}/hardcore/odznaky`;
export const HARDCORE_EVENT_ID = 'af28d395-d114-49fd-9ad5-b7f8b70eca5b';
export const HARDCORE_STREAMER_SLUG = 'haiset';

/** How long to wait before the next check. */
export const STREAMALLY_DELAYS = {
  off: 60_000,
  offline: 10 * 60_000,
  live: 2 * 60_000,
  /** A badge is open and some account still has to claim it. */
  claimOpen: 20_000,
} as const;

/** Re-check who is signed in at most this often (a claim checks right away). */
const ACCOUNT_RECHECK_MS = 30 * 60_000;
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_LOG_ENTRIES = 30;

export interface StreamAllyAccountHandle {
  accountId: KickAccountId;
  label: string;
  /** Fetch through this account's own StreamAlly session (its cookies). */
  fetch: typeof fetch;
}

export interface StreamAllyWatcherDeps {
  /** Plain fetch for the public endpoints. */
  publicFetch: typeof fetch;
  /** Whether the streamer is live on Kick, or null when that could not be read. */
  isStreamerLive(slug: string): Promise<boolean | null>;
  accounts(): StreamAllyAccountHandle[];
  notify(key: string, title: string, message: string): Promise<void> | void;
  onChange(): void;
  now?: () => number;
}

export interface OpenClaim {
  id: string;
  badgeName: string;
  closesAt: string;
}

export interface StreamAllyWatcher {
  /** One check; returns how long to wait before the next one. */
  tick(enabled: boolean): Promise<number>;
  /** Re-read which accounts are signed in to StreamAlly. */
  refreshAccounts(): Promise<void>;
  getStatus(): StreamAllyStatus;
}

type JsonRecord = Record<string, unknown>;

function asRecord(value: unknown): JsonRecord | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as JsonRecord)
    : null;
}

/** StreamAlly wraps answers in `{ result }`; errors may sit in `result.error` or `error`. */
function unwrap(data: unknown): unknown {
  const record = asRecord(data);
  return record && 'result' in record ? record.result : data;
}

async function requestJson(
  fetchFn: typeof fetch,
  url: string,
  init: RequestInit,
): Promise<{ status: number; data: unknown }> {
  try {
    const res = await fetchFn(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    return { status: res.status, data: await res.json().catch(() => null) };
  } catch {
    return { status: 0, data: null };
  }
}

function errorText(data: unknown, status: number): string {
  const record = asRecord(data);
  const result = asRecord(record?.result);
  const message = [result?.error, record?.error, record?.message].find(
    (item) => typeof item === 'string' && item.trim() !== '',
  );
  if (typeof message === 'string') return message;
  return status === 0 ? 'StreamAlly did not answer' : `HTTP ${status}`;
}

/** Open claims from `GET /public/event/{id}/claim`. */
export function parseOpenClaims(data: unknown, nowMs: number): OpenClaim[] {
  const list = unwrap(data);
  if (!Array.isArray(list)) return [];
  const out: OpenClaim[] = [];
  for (const raw of list) {
    const item = asRecord(raw);
    const id = item?.id;
    const closesAt = item?.closesAt;
    if (typeof id !== 'string' || typeof closesAt !== 'string') continue;
    const closesMs = Date.parse(closesAt);
    if (!Number.isFinite(closesMs) || closesMs <= nowMs) continue;
    const badge = asRecord(item?.badge);
    const variant = asRecord(item?.variant);
    const badgeName = [badge?.name, variant?.name, item?.name].find(
      (name) => typeof name === 'string' && name.trim() !== '',
    );
    out.push({ id, closesAt, badgeName: typeof badgeName === 'string' ? badgeName : 'Badge' });
  }
  return out;
}

interface StreamAllyUser {
  name: string | null;
  token: string | null;
  environment: string | null;
}

/** The signed-in user from `GET /user/me`, or null when signed out. */
export function parseStreamAllyUser(data: unknown): StreamAllyUser | null {
  const user = asRecord(unwrap(data));
  if (!user) return null;
  const name = [user.name, user.visibleId].find((v) => typeof v === 'string' && v !== '');
  const token = typeof user.access_token === 'string' && user.access_token ? user.access_token : null;
  const environment = asRecord(user.currentEnvironment)?.slug;
  if (!name && !token) return null;
  return {
    name: typeof name === 'string' ? name : null,
    token,
    environment: typeof environment === 'string' && environment ? environment : null,
  };
}

type ClaimResult = 'claimed' | 'already' | 'closed' | 'login' | 'error';

interface AccountMemory {
  status: StreamAllyAccountStatus;
  checkedAtMs: number;
  /** Claim ids this account is done with (claimed, owned or closed). */
  done: Set<string>;
}

function inMinutes(ms: number): string {
  return `${Math.max(1, Math.ceil(ms / 60_000))} min`;
}

export function createStreamAllyWatcher(deps: StreamAllyWatcherDeps): StreamAllyWatcher {
  const now = deps.now ?? Date.now;
  const memory = new Map<KickAccountId, AccountMemory>();
  /** Claims still open, kept so a claim that just closed can be reported as missed. */
  const notifiedOpen = new Set<string>();
  let status: StreamAllyStatus = {
    enabled: false,
    streamerSlug: HARDCORE_STREAMER_SLUG,
    streamerLive: null,
    lastCheckAt: null,
    lastError: null,
    openClaims: [],
    accounts: [],
    log: [],
  };

  function memoryFor(account: StreamAllyAccountHandle): AccountMemory {
    let entry = memory.get(account.accountId);
    if (!entry) {
      entry = {
        status: { accountId: account.accountId, label: account.label, signedIn: null, userName: null, lastResult: null },
        checkedAtMs: 0,
        done: new Set(),
      };
      memory.set(account.accountId, entry);
    }
    entry.status = { ...entry.status, label: account.label };
    return entry;
  }

  function publishAccounts(): void {
    const handles = deps.accounts();
    status = {
      ...status,
      accounts: handles.map((account) => memoryFor(account).status),
    };
  }

  function addLog(entry: StreamAllyStatus['log'][number]): void {
    status = { ...status, log: [...status.log, entry].slice(-MAX_LOG_ENTRIES) };
  }

  async function readUser(account: StreamAllyAccountHandle): Promise<StreamAllyUser | null | 'error'> {
    const res = await requestJson(account.fetch, `${STREAMALLY_API}/user/me`, {
      method: 'GET',
      credentials: 'include',
      headers: { Accept: 'application/json' },
    });
    if (res.status === 401 || res.status === 403) return null;
    if (res.status < 200 || res.status >= 300) return 'error';
    return parseStreamAllyUser(res.data);
  }

  async function checkAccount(account: StreamAllyAccountHandle): Promise<StreamAllyUser | null> {
    const entry = memoryFor(account);
    const user = await readUser(account);
    entry.checkedAtMs = now();
    if (user === 'error') return null;
    entry.status = {
      ...entry.status,
      signedIn: user !== null,
      userName: user?.name ?? null,
    };
    return user;
  }

  async function claimFor(account: StreamAllyAccountHandle, claim: OpenClaim): Promise<ClaimResult> {
    const user = await checkAccount(account);
    if (!user) return 'login';
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    };
    if (user.token) headers.Authorization = `Bearer ${user.token}`;
    if (user.environment) headers['x-environment'] = user.environment;
    const res = await requestJson(
      account.fetch,
      `${STREAMALLY_API}/badge/claim/${encodeURIComponent(claim.id)}`,
      { method: 'POST', credentials: 'include', headers },
    );
    if (res.status >= 200 && res.status < 300) {
      return asRecord(unwrap(res.data))?.alreadyOwned === true ? 'already' : 'claimed';
    }
    if (res.status === 401) {
      memoryFor(account).status = { ...memoryFor(account).status, signedIn: false, userName: null };
      return 'login';
    }
    if (res.status === 409) return 'closed';
    memoryFor(account).status = {
      ...memoryFor(account).status,
      lastResult: `${claim.badgeName}: ${errorText(res.data, res.status)}`,
    };
    return 'error';
  }

  async function handleClaim(claim: OpenClaim, accounts: StreamAllyAccountHandle[]): Promise<boolean> {
    let pending = false;
    for (const account of accounts) {
      const entry = memoryFor(account);
      if (entry.done.has(claim.id)) continue;
      const result = await claimFor(account, claim);
      const at = new Date(now()).toISOString();
      const left = inMinutes(Date.parse(claim.closesAt) - now());
      if (result === 'claimed' || result === 'already' || result === 'closed') {
        entry.done.add(claim.id);
        const text =
          result === 'claimed'
            ? `claimed ${claim.badgeName}`
            : result === 'already'
              ? `already had ${claim.badgeName}`
              : `${claim.badgeName} closed`;
        entry.status = { ...entry.status, lastResult: text };
        addLog({ at, accountId: account.accountId, badgeName: claim.badgeName, result });
        if (result === 'claimed') {
          await deps.notify(
            `streamally:${claim.id}:${account.accountId}`,
            'StreamAlly badge claimed',
            `${account.label}: ${claim.badgeName}`,
          );
        }
        continue;
      }
      pending = true;
      if (result === 'login') {
        entry.status = { ...entry.status, lastResult: `sign in to StreamAlly to claim ${claim.badgeName}` };
        await deps.notify(
          `streamally:${claim.id}:${account.accountId}:login`,
          'StreamAlly badge is open now',
          `${claim.badgeName} closes in ${left}. ${account.label} is not signed in to StreamAlly: Badge Radar → StreamAlly → Sign in.`,
        );
      }
    }
    return pending;
  }

  return {
    async refreshAccounts() {
      for (const account of deps.accounts()) {
        await checkAccount(account);
      }
      publishAccounts();
      deps.onChange();
    },

    async tick(enabled) {
      const nowMs = now();
      status = { ...status, enabled };
      if (!enabled) {
        publishAccounts();
        return STREAMALLY_DELAYS.off;
      }

      const accounts = deps.accounts();
      for (const account of accounts) {
        const entry = memoryFor(account);
        if (nowMs - entry.checkedAtMs >= ACCOUNT_RECHECK_MS) await checkAccount(account);
      }

      const live = await deps.isStreamerLive(HARDCORE_STREAMER_SLUG);
      const res = await requestJson(
        deps.publicFetch,
        `${STREAMALLY_API}/public/event/${HARDCORE_EVENT_ID}/claim`,
        { method: 'GET', headers: { Accept: 'application/json' } },
      );
      const ok = res.status >= 200 && res.status < 300;
      const claims = ok ? parseOpenClaims(res.data, nowMs) : status.openClaims;

      let pending = false;
      for (const claim of claims) {
        if (!notifiedOpen.has(claim.id)) notifiedOpen.add(claim.id);
        if (await handleClaim(claim, accounts)) pending = true;
      }
      // A claim that closed while an account still had not taken it was missed.
      if (ok) {
        const openIds = new Set(claims.map((c) => c.id));
        for (const id of [...notifiedOpen]) {
          if (openIds.has(id)) continue;
          notifiedOpen.delete(id);
          const name = status.openClaims.find((c) => c.id === id)?.badgeName ?? 'Badge';
          for (const account of accounts) {
            const entry = memoryFor(account);
            if (entry.done.has(id)) continue;
            entry.done.add(id);
            entry.status = { ...entry.status, lastResult: `missed ${name}` };
            addLog({ at: new Date(nowMs).toISOString(), accountId: account.accountId, badgeName: name, result: 'missed' });
          }
        }
      }

      status = {
        ...status,
        streamerLive: live,
        lastCheckAt: new Date(nowMs).toISOString(),
        lastError: ok ? null : `Could not read StreamAlly (${errorText(res.data, res.status)}).`,
        openClaims: claims,
      };
      publishAccounts();
      deps.onChange();
      if (pending) return STREAMALLY_DELAYS.claimOpen;
      return live ? STREAMALLY_DELAYS.live : STREAMALLY_DELAYS.offline;
    },

    getStatus() {
      return status;
    },
  };
}
