import fs from 'node:fs/promises';
import path from 'node:path';
import {
  mergeBadgeRadarRecords,
  parseBadgeBaseCoHtml,
  parseBadgeBaseDeHtml,
  parseDiscordBadgeMessages,
  parseStreamDatabaseEventsHtml,
  type ObtainableBadgeRecord,
} from '@kick-tracker/core';
import type { DesktopConfig } from '../shared/desktopConfig.js';
import type { BadgeRadarStatus } from '../shared/ipc.js';

export const BADGE_SOURCE_URLS = {
  streamdatabase: 'https://www.streamdatabase.com/events',
  badgebaseCo: 'https://badgebase.co',
  badgebaseDe: 'https://badgebase.de/de/',
} as const;

const FETCH_TIMEOUT_MS = 12_000;
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

interface PersistedBadgeCache {
  lastScannedAt: string | null;
  badges: ObtainableBadgeRecord[];
  sourceCounts: Record<string, number>;
}

export interface BadgeRadarScanner {
  load(): Promise<void>;
  getStatus(): BadgeRadarStatus;
  scanNow(config: DesktopConfig): Promise<BadgeRadarStatus>;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    return await fetchImpl(url, {
      ...init,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

export function createBadgeRadarScanner(
  dataDir: string,
  options?: {
    fetchImpl?: typeof fetch;
    onChange?: () => void;
    now?: () => Date;
  },
): BadgeRadarScanner {
  const cachePath = path.join(dataDir, 'badgeRadar.json');
  const fetchImpl = options?.fetchImpl ?? fetch;
  const nowFn = options?.now ?? (() => new Date());
  let scanning = false;
  let lastScannedAt: string | null = null;
  let lastError: string | null = null;
  let badges: ObtainableBadgeRecord[] = [];
  let sourceCounts: Record<string, number> = {};
  let activeScan: Promise<BadgeRadarStatus> | null = null;

  const getStatus = (): BadgeRadarStatus => ({
    scanning,
    lastScannedAt,
    lastError,
    badges,
    sourceCounts,
  });

  const saveCache = async (): Promise<void> => {
    const payload: PersistedBadgeCache = {
      lastScannedAt,
      badges,
      sourceCounts,
    };
    const tmpPath = `${cachePath}.tmp`;
    await fs.mkdir(dataDir, { recursive: true });
    await fs.writeFile(tmpPath, JSON.stringify(payload), 'utf8');
    await fs.rename(tmpPath, cachePath);
  };

  return {
    async load(): Promise<void> {
      try {
        const raw = await fs.readFile(cachePath, 'utf8');
        const parsed = JSON.parse(raw) as Partial<PersistedBadgeCache>;
        if (Array.isArray(parsed.badges)) {
          badges = parsed.badges;
        }
        if (typeof parsed.lastScannedAt === 'string') {
          lastScannedAt = parsed.lastScannedAt;
        }
        if (parsed.sourceCounts && typeof parsed.sourceCounts === 'object') {
          sourceCounts = parsed.sourceCounts;
        }
      } catch {
        // Fresh cache on first run or unreadable cache.
      }
    },

    getStatus,

    async scanNow(config: DesktopConfig): Promise<BadgeRadarStatus> {
      if (activeScan) {
        return activeScan;
      }

      activeScan = (async () => {
        scanning = true;
        lastError = null;
        options?.onChange?.();

        const nowIso = nowFn().toISOString();
        const incoming: ObtainableBadgeRecord[] = [];
        const nextCounts: Record<string, number> = {};
        const errors: string[] = [];

        const webTasks: Array<{
          key: string;
          url: string;
          parse: (html: string, iso: string) => ObtainableBadgeRecord[];
        }> = [
          {
            key: 'streamdatabase',
            url: BADGE_SOURCE_URLS.streamdatabase,
            parse: parseStreamDatabaseEventsHtml,
          },
          {
            key: 'badgebase.de',
            url: BADGE_SOURCE_URLS.badgebaseDe,
            parse: parseBadgeBaseDeHtml,
          },
          {
            key: 'badgebase.co',
            url: BADGE_SOURCE_URLS.badgebaseCo,
            parse: parseBadgeBaseCoHtml,
          },
        ];

        const webResults = await Promise.allSettled(
          webTasks.map(async (task) => {
            const res = await fetchWithTimeout(
              task.url,
              { headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml' } },
              fetchImpl,
            );
            if (!res.ok) {
              throw new Error(`${task.key}: HTTP ${res.status}`);
            }
            const html = await res.text();
            return { key: task.key, items: task.parse(html, nowIso) };
          }),
        );

        for (const result of webResults) {
          if (result.status === 'fulfilled') {
            nextCounts[result.value.key] = result.value.items.length;
            incoming.push(...result.value.items);
          } else {
            const msg = result.reason instanceof Error ? result.reason.message : String(result.reason);
            errors.push(msg);
          }
        }

        const botToken = config.discordBotToken?.trim();
        const channelId = config.discordChannelId?.trim();
        if (botToken && channelId) {
          try {
            const discordUrl = `https://discord.com/api/v10/channels/${encodeURIComponent(channelId)}/messages?limit=30`;
            const res = await fetchWithTimeout(
              discordUrl,
              {
                headers: {
                  Authorization: `Bot ${botToken}`,
                  'User-Agent': 'KickTracker/1.0',
                  Accept: 'application/json',
                },
              },
              fetchImpl,
            );
            if (!res.ok) {
              throw new Error(`discord: HTTP ${res.status}`);
            }
            const data = (await res.json()) as unknown;
            const discordItems = Array.isArray(data)
              ? parseDiscordBadgeMessages(data, nowIso)
              : [];
            nextCounts.discord = discordItems.length;
            incoming.push(...discordItems);
          } catch (err) {
            errors.push(err instanceof Error ? err.message : String(err));
          }
        }

        if (incoming.length > 0) {
          badges = mergeBadgeRadarRecords(badges, incoming, nowIso);
          lastScannedAt = nowIso;
          sourceCounts = nextCounts;
          await saveCache().catch(() => {});
        } else if (errors.length > 0) {
          lastError = errors.join(' | ');
        } else {
          lastScannedAt = nowIso;
          sourceCounts = nextCounts;
        }

        if (errors.length > 0 && incoming.length > 0) {
          lastError = `Partial scan: ${errors.join(' | ')}`;
        }

        scanning = false;
        activeScan = null;
        options?.onChange?.();
        return getStatus();
      })();

      return activeScan;
    },
  };
}
