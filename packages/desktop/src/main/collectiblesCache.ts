import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { CollectibleCatalogItem } from '@kick-tracker/core';

export const KICK_ASSET_PROTOCOL = 'kick-asset';
export const SAFE_ASSET_FILENAME_RE = /^[a-zA-Z0-9_-]{1,120}\.(png|webp|gif|jpg|jpeg|svg)$/;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const DEFAULT_CONCURRENCY = 6;

interface ManifestEntry {
  filename: string;
  sourceUrl: string;
}

type ManifestMap = Record<string, ManifestEntry>;

export interface CollectiblesCacheSyncResult {
  cachedMap: Record<string, string>;
  totalWithImages: number;
  cachedCount: number;
  downloadedNow: number;
}

export interface CollectiblesCache {
  getCacheDir(): string;
  resolveAssetFilePath(filename: string): string | null;
  loadCachedMap(): Promise<Record<string, string>>;
  syncCatalogImages(
    catalog: readonly CollectibleCatalogItem[],
    fetchFn?: typeof fetch,
  ): Promise<CollectiblesCacheSyncResult>;
}

function isValidHttpsUrl(raw: string | null | undefined): raw is string {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function inferImageExtension(sourceUrl: string, contentType?: string | null): string {
  const mime = (contentType ?? '').split(';')[0].trim().toLowerCase();
  if (mime === 'image/webp') return 'webp';
  if (mime === 'image/gif') return 'gif';
  if (mime === 'image/jpeg' || mime === 'image/jpg') return 'jpg';
  if (mime === 'image/svg+xml') return 'svg';
  if (mime === 'image/png') return 'png';

  try {
    const ext = path.extname(new URL(sourceUrl).pathname).toLowerCase().replace('.', '');
    if (ext === 'webp' || ext === 'gif' || ext === 'jpg' || ext === 'jpeg' || ext === 'svg') {
      return ext;
    }
  } catch {
    // Ignore malformed pathname
  }
  return 'png';
}

/**
 * Build a deterministic, path-traversal-safe local image filename for a collectible item.
 */
export function buildSafeCacheFilename(
  id: string,
  sourceUrl: string,
  contentType?: string | null,
): string {
  const cleanId = id
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40) || 'item';
  const digest = crypto.createHash('sha256').update(sourceUrl).digest('hex').slice(0, 12);
  const ext = inferImageExtension(sourceUrl, contentType);
  return `${cleanId}-${digest}.${ext}`;
}

export function toKickAssetUrl(filename: string): string {
  return `${KICK_ASSET_PROTOCOL}://collectibles/${filename}`;
}

export function getMimeTypeForFilename(filename: string): string {
  const ext = path.extname(filename).toLowerCase();
  switch (ext) {
    case '.webp':
      return 'image/webp';
    case '.gif':
      return 'image/gif';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.svg':
      return 'image/svg+xml';
    case '.png':
    default:
      return 'image/png';
  }
}

async function fileExists(targetPath: string): Promise<boolean> {
  try {
    const stat = await fs.stat(targetPath);
    return stat.isFile() && stat.size > 0;
  } catch {
    return false;
  }
}

async function atomicWriteBuffer(targetPath: string, data: Buffer | string): Promise<void> {
  await fs.mkdir(path.dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  try {
    await fs.writeFile(tmpPath, data);
    await fs.rename(tmpPath, targetPath);
  } catch (err) {
    await fs.rm(tmpPath, { force: true }).catch(() => undefined);
    throw err;
  }
}

/**
 * Create a disk-backed local image cache for Kick collectibles and case rewards.
 */
export function createCollectiblesCache(dataDir: string): CollectiblesCache {
  const cacheDir = path.join(dataDir, 'collectibles-cache');
  const manifestPath = path.join(cacheDir, 'index.json');
  let queue: Promise<unknown> = Promise.resolve();

  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = queue.then(task, task);
    queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  function resolveAssetFilePath(filename: string): string | null {
    if (!filename || path.basename(filename) !== filename) {
      return null;
    }
    if (!SAFE_ASSET_FILENAME_RE.test(filename)) {
      return null;
    }
    return path.join(cacheDir, filename);
  }

  async function readManifest(): Promise<ManifestMap> {
    try {
      const raw = await fs.readFile(manifestPath, 'utf8');
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return {};
      }
      const out: ManifestMap = {};
      for (const [key, val] of Object.entries(parsed as Record<string, unknown>)) {
        if (!val || typeof val !== 'object' || Array.isArray(val)) continue;
        const filename = (val as { filename?: unknown }).filename;
        const sourceUrl = (val as { sourceUrl?: unknown }).sourceUrl;
        if (
          typeof filename === 'string' &&
          SAFE_ASSET_FILENAME_RE.test(filename) &&
          typeof sourceUrl === 'string' &&
          isValidHttpsUrl(sourceUrl)
        ) {
          out[key] = { filename, sourceUrl };
        }
      }
      return out;
    } catch {
      return {};
    }
  }

  async function buildValidatedCachedMap(manifest: ManifestMap): Promise<Record<string, string>> {
    const map: Record<string, string> = {};
    for (const [id, entry] of Object.entries(manifest)) {
      const filePath = resolveAssetFilePath(entry.filename);
      if (!filePath) continue;
      if (await fileExists(filePath)) {
        map[id] = toKickAssetUrl(entry.filename);
      }
    }
    return map;
  }

  return {
    getCacheDir(): string {
      return cacheDir;
    },

    resolveAssetFilePath,

    loadCachedMap(): Promise<Record<string, string>> {
      return enqueue(async () => {
        const manifest = await readManifest();
        return buildValidatedCachedMap(manifest);
      });
    },

    syncCatalogImages(
      catalog: readonly CollectibleCatalogItem[],
      fetchFn: typeof fetch = globalThis.fetch,
    ): Promise<CollectiblesCacheSyncResult> {
      return enqueue(async () => {
        const manifest = await readManifest();
        const withImages: Array<{ id: string; imageUrl: string }> = [];
        const seenIds = new Set<string>();
        for (const item of catalog) {
          if (!item?.id || seenIds.has(item.id)) continue;
          seenIds.add(item.id);
          if (isValidHttpsUrl(item.imageUrl)) {
            withImages.push({ id: item.id, imageUrl: item.imageUrl });
          }
        }

        const pending: Array<{ id: string; imageUrl: string }> = [];
        for (const item of withImages) {
          const existing = manifest[item.id];
          if (existing && existing.sourceUrl === item.imageUrl) {
            const existingPath = resolveAssetFilePath(existing.filename);
            if (existingPath && (await fileExists(existingPath))) {
              continue;
            }
          }
          pending.push(item);
        }

        let downloadedNow = 0;
        let nextIndex = 0;

        if (pending.length > 0 && typeof fetchFn === 'function') {
          await fs.mkdir(cacheDir, { recursive: true });
          const workerCount = Math.min(DEFAULT_CONCURRENCY, pending.length);

          const workers = Array.from({ length: workerCount }, async () => {
            while (nextIndex < pending.length) {
              const current = pending[nextIndex];
              nextIndex += 1;
              if (!current) continue;
              try {
                const res = await fetchFn(current.imageUrl, {
                  method: 'GET',
                  credentials: 'omit',
                });
                if (!res.ok) continue;
                const contentType = res.headers?.get?.('content-type') ?? '';
                if (contentType && !contentType.toLowerCase().startsWith('image/')) {
                  continue;
                }
                const arrBuf = await res.arrayBuffer();
                if (arrBuf.byteLength === 0 || arrBuf.byteLength > MAX_IMAGE_BYTES) {
                  continue;
                }
                const filename = buildSafeCacheFilename(
                  current.id,
                  current.imageUrl,
                  contentType,
                );
                const destPath = resolveAssetFilePath(filename);
                if (!destPath) continue;
                await atomicWriteBuffer(destPath, Buffer.from(arrBuf));
                manifest[current.id] = { filename, sourceUrl: current.imageUrl };
                downloadedNow += 1;
              } catch {
                // Skip individual artwork failures gracefully without failing sync.
              }
            }
          });

          await Promise.all(workers);
        }

        if (downloadedNow > 0) {
          await atomicWriteBuffer(manifestPath, JSON.stringify(manifest, null, 2));
        }

        const cachedMap = await buildValidatedCachedMap(manifest);
        const cachedCount = withImages.reduce(
          (acc, entry) => (cachedMap[entry.id] ? acc + 1 : acc),
          0,
        );
        return {
          cachedMap,
          totalWithImages: withImages.length,
          cachedCount,
          downloadedNow,
        };
      });
    },
  };
}
