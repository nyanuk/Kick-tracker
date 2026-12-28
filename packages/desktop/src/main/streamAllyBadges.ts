import type { StreamAllyStatus } from '../shared/ipc.js';

/**
 * StreamAlly's Hardcore Challenge (Haiset's Minecraft series). When the streamer
 * finishes a goal, its badge opens for about 15 minutes. StreamAlly blocks
 * automated clients, so the app never calls its API and never claims anything:
 * while Haiset is live it keeps the public badge page open in a normal browser
 * window, reads the badge list that page loads for itself, and alerts you so
 * you can claim it yourself.
 */
export const STREAMALLY_ORIGIN = 'https://www.streamally.gg';
export const STREAMALLY_BADGE_PAGE = `${STREAMALLY_ORIGIN}/hardcore/odznaky`;
export const HARDCORE_EVENT_ID = 'af28d395-d114-49fd-9ad5-b7f8b70eca5b';
export const HARDCORE_STREAMER_SLUG = 'haiset';
/** The badge list the page itself loads. */
export const HARDCORE_CLAIM_LIST_PATH = `/api/public/event/${HARDCORE_EVENT_ID}/claim`;

/** How long to wait before the next check. */
export const STREAMALLY_DELAYS = {
  off: 60_000,
  /** Haiset offline: only Kick's channel info is read. */
  offline: 10 * 60_000,
  /** Haiset live: the badge page is reloaded this often (a badge stays open ~15 min). */
  live: 5 * 60_000,
  /** Haiset live but StreamAlly's badge list keeps failing (usually overloaded right when a badge opens). */
  failing: 60_000,
} as const;

/** At most one "StreamAlly is failing" alert in this window. */
export const STREAMALLY_FAILING_ALERT_COOLDOWN = 30 * 60_000;

const MAX_LOG_ENTRIES = 30;

/** How often the open badge page's text is read (no extra requests: the page updates itself). */
export const STREAMALLY_PAGE_TEXT_INTERVAL = 30_000;
/** The claim button the page shows in its bottom-left corner while a badge is open. */
const CLAIM_BUTTON_TEXT = /VYZVEDNOUT\s+ODZNAK/i;
const TIMER_LINE = /^(\d{1,2}):(\d{2})$/;

/**
 * The open badge from the page's visible text: the corner card reads
 * "<BADGE NAME> / mm:ss / … / VYZVEDNOUT ODZNAK". Null when no badge is open.
 */
export function parsePageClaim(text: string, nowMs: number): { badgeName: string; closesAt: string } | null {
  if (!CLAIM_BUTTON_TEXT.test(text)) return null;
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== '');
  const buttonAt = lines.findIndex((line) => CLAIM_BUTTON_TEXT.test(line));
  let badgeName = 'Badge';
  let closesAt = new Date(nowMs + 15 * 60_000).toISOString();
  for (let i = buttonAt - 1; i >= 0 && i >= buttonAt - 6; i -= 1) {
    const timer = TIMER_LINE.exec(lines[i]!);
    if (!timer) continue;
    closesAt = new Date(nowMs + (Number(timer[1]) * 60 + Number(timer[2])) * 1000).toISOString();
    if (i > 0) badgeName = lines[i - 1]!;
    break;
  }
  return { badgeName, closesAt };
}

export interface OpenClaim {
  id: string;
  badgeName: string;
  closesAt: string;
}

/** The badge page window, driven by the main process. */
export interface StreamAllyPage {
  /** Load the page, or reload it when it is already open. */
  refresh(): Promise<void>;
  close(): void;
}

export interface StreamAllyAlertsDeps {
  /** Whether the streamer is live on Kick, or null when that could not be read. */
  isStreamerLive(slug: string): Promise<boolean | null>;
  page: StreamAllyPage;
  notify(key: string, title: string, message: string): Promise<void> | void;
  onChange(): void;
  now?: () => number;
}

export interface StreamAllyAlerts {
  /** One check; returns how long to wait before the next one. */
  tick(enabled: boolean): Promise<number>;
  /** The badge page loaded its badge list (the JSON body of {@link HARDCORE_CLAIM_LIST_PATH}). */
  handleClaimList(data: unknown): Promise<void>;
  /** The badge page's request for its badge list failed with this HTTP status (5xx, 429). */
  handleClaimListError(httpStatus: number): Promise<void>;
  /** True while the badge list keeps failing; checks then run every {@link STREAMALLY_DELAYS.failing}. */
  isListFailing(): boolean;
  /** The open badge page's visible text, read every {@link STREAMALLY_PAGE_TEXT_INTERVAL}. */
  handlePageText(text: string): Promise<void>;
  getStatus(): StreamAllyStatus;
}

type JsonRecord = Record<string, unknown>;

function asRecord(value: unknown): JsonRecord | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as JsonRecord)
    : null;
}

/** Open claims from the badge list `{ result: [{ id, closesAt, badge: { name } }] }`. */
export function parseOpenClaims(data: unknown, nowMs: number): OpenClaim[] {
  const record = asRecord(data);
  const list = record && 'result' in record ? record.result : data;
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

function clockTime(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function createStreamAllyAlerts(deps: StreamAllyAlertsDeps): StreamAllyAlerts {
  const now = deps.now ?? Date.now;
  const alerted = new Set<string>();
  let listFailing = false;
  let lastFailingAlertAt: number | null = null;
  /** Badge name → when the page-text alert for it was sent. */
  const pageAlerted = new Map<string, number>();
  let status: StreamAllyStatus = {
    enabled: false,
    streamerSlug: HARDCORE_STREAMER_SLUG,
    streamerLive: null,
    lastCheckAt: null,
    lastError: null,
    openClaims: [],
    log: [],
  };

  return {
    async tick(enabled) {
      status = { ...status, enabled };
      if (!enabled) {
        deps.page.close();
        status = { ...status, openClaims: [] };
        deps.onChange();
        return STREAMALLY_DELAYS.off;
      }
      const live = await deps.isStreamerLive(HARDCORE_STREAMER_SLUG);
      status = { ...status, streamerLive: live, lastCheckAt: new Date(now()).toISOString() };
      if (live === true) {
        try {
          await deps.page.refresh();
          status = { ...status, lastError: null };
        } catch (err) {
          status = {
            ...status,
            lastError: `Could not open the badge page (${err instanceof Error ? err.message : String(err)}).`,
          };
        }
      } else {
        deps.page.close();
        status = { ...status, openClaims: status.openClaims.filter((c) => Date.parse(c.closesAt) > now()) };
      }
      if (live !== true) listFailing = false;
      deps.onChange();
      if (live !== true) return STREAMALLY_DELAYS.offline;
      return listFailing ? STREAMALLY_DELAYS.failing : STREAMALLY_DELAYS.live;
    },

    async handleClaimList(data) {
      const nowMs = now();
      const claims = parseOpenClaims(data, nowMs);
      listFailing = false;
      status = { ...status, openClaims: claims, lastError: null, lastCheckAt: new Date(nowMs).toISOString() };
      for (const claim of claims) {
        if (alerted.has(claim.id)) continue;
        alerted.add(claim.id);
        status = {
          ...status,
          log: [...status.log, { at: new Date(nowMs).toISOString(), badgeName: claim.badgeName, closesAt: claim.closesAt }].slice(
            -MAX_LOG_ENTRIES,
          ),
        };
        const minutes = Math.max(1, Math.ceil((Date.parse(claim.closesAt) - nowMs) / 60_000));
        await deps.notify(
          `streamally:${claim.id}`,
          'StreamAlly badge is open now',
          `${claim.badgeName}: claim it until ${clockTime(claim.closesAt)} (about ${minutes} min). Open the badge page in Opera and in Edge.`,
        );
      }
      deps.onChange();
    },

    async handleClaimListError(httpStatus) {
      const nowMs = now();
      listFailing = true;
      status = {
        ...status,
        lastCheckAt: new Date(nowMs).toISOString(),
        lastError: `StreamAlly is failing (error ${httpStatus}), retrying every minute. A badge may be open.`,
      };
      if (
        status.streamerLive === true &&
        (lastFailingAlertAt === null || nowMs - lastFailingAlertAt >= STREAMALLY_FAILING_ALERT_COOLDOWN)
      ) {
        lastFailingAlertAt = nowMs;
        await deps.notify(
          `streamally:failing:${nowMs}`,
          'StreamAlly is struggling, a badge may be open',
          `The badge list did not load (error ${httpStatus}). This usually happens right when a badge opens. Check the badge page in Opera and in Edge now.`,
        );
      }
      deps.onChange();
    },

    async handlePageText(text) {
      const nowMs = now();
      const claim = parsePageClaim(text, nowMs);
      if (!claim) return;
      const key = claim.badgeName.toLowerCase();
      const sentAt = pageAlerted.get(key);
      if (sentAt !== undefined && nowMs - sentAt < 30 * 60_000) return;
      // Already alerted from the badge list.
      if (status.openClaims.some((c) => c.badgeName.toLowerCase() === key)) {
        pageAlerted.set(key, nowMs);
        return;
      }
      pageAlerted.set(key, nowMs);
      status = {
        ...status,
        log: [...status.log, { at: new Date(nowMs).toISOString(), badgeName: claim.badgeName, closesAt: claim.closesAt }].slice(
          -MAX_LOG_ENTRIES,
        ),
      };
      const minutes = Math.max(1, Math.ceil((Date.parse(claim.closesAt) - nowMs) / 60_000));
      await deps.notify(
        `streamally:page:${key}:${nowMs}`,
        'StreamAlly badge is open now',
        `${claim.badgeName}: claim it until ${clockTime(claim.closesAt)} (about ${minutes} min). Open the badge page in Opera and in Edge.`,
      );
      deps.onChange();
    },

    isListFailing() {
      return listFailing;
    },

    getStatus() {
      return status;
    },
  };
}
