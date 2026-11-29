import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CollectibleCatalogItem } from '@kick-tracker/core';
import { createCollectiblesCache } from '../src/main/collectiblesCache.js';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'kick-collectibles-cache-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0, tempDirs.length).map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

describe('createCollectiblesCache', () => {
  it('downloads valid HTTPS image/* assets, reuses cached files cleanly, and guards against path traversal', async () => {
    const dir = await makeTempDir();
    const cache = createCollectiblesCache(dir);

    const catalog: CollectibleCatalogItem[] = [
      {
        id: 'col-1',
        name: 'Golden Claps',
        itemCategory: 'emote',
        rarity: 'epic',
        unlocked: true,
        unlockedAt: '2026-11-29T12:00:00.000Z',
        imageUrl: 'https://files.kick.com/collectibles/col-1.png',
      },
      {
        id: 'col-bad-proto',
        name: 'Unsafe Script',
        itemCategory: 'other',
        rarity: 'common',
        unlocked: false,
        unlockedAt: null,
        imageUrl: 'http://insecure.example.com/bad.png',
      },
      {
        id: 'col-html',
        name: 'Non-image response',
        itemCategory: 'badge',
        rarity: 'rare',
        unlocked: false,
        unlockedAt: null,
        imageUrl: 'https://files.kick.com/collectibles/not-image',
      },
    ];

    const pngBytes = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('not-image')) {
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'text/html' }),
          arrayBuffer: async () => new TextEncoder().encode('<html></html>').buffer,
        } as unknown as Response;
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'image/png' }),
        arrayBuffer: async () => pngBytes.buffer.slice(0),
      } as unknown as Response;
    });

    const first = await cache.syncCatalogImages(catalog, fetchMock as unknown as typeof fetch);
    expect(first.totalWithImages).toBe(2);
    expect(first.cachedCount).toBe(1);
    expect(first.downloadedNow).toBe(1);
    expect(first.cachedMap['col-1']).toMatch(/^kick-asset:\/\/collectibles\/col-1-[a-f0-9]{12}\.png$/);
    expect(first.cachedMap['col-bad-proto']).toBeUndefined();
    expect(first.cachedMap['col-html']).toBeUndefined();

    // Subsequent sync reuses cached file without re-fetching col-1
    fetchMock.mockClear();
    const second = await cache.syncCatalogImages([catalog[0]], fetchMock as unknown as typeof fetch);
    expect(second.downloadedNow).toBe(0);
    expect(second.cachedCount).toBe(1);
    expect(fetchMock).not.toHaveBeenCalled();

    const loaded = await cache.loadCachedMap();
    expect(loaded['col-1']).toBe(first.cachedMap['col-1']);

    // Path traversal / non-matching filenames are rejected strictly
    expect(cache.resolveAssetFilePath('../secret.png')).toBeNull();
    expect(cache.resolveAssetFilePath('sub/col-1.png')).toBeNull();
    expect(cache.resolveAssetFilePath('index.json')).toBeNull();
    const safeFilename = first.cachedMap['col-1'].replace('kick-asset://collectibles/', '');
    expect(cache.resolveAssetFilePath(safeFilename)).toBe(path.join(cache.getCacheDir(), safeFilename));
  });
});
