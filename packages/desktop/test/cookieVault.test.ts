import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createCookieVault,
  type CookieVaultCipher,
  type PersistedKickCookie,
} from '../src/main/cookieVault.js';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'kick-cookie-vault-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0, tempDirs.length).map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

function createMockCipher(available = true): CookieVaultCipher {
  const key = 0x5a;
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plainText: string) => {
      const raw = Buffer.from(plainText, 'utf8');
      const enc = Buffer.alloc(raw.length);
      for (let i = 0; i < raw.length; i++) {
        enc[i] = raw[i] ^ key;
      }
      return enc;
    },
    decryptString: (encrypted: Buffer) => {
      const dec = Buffer.alloc(encrypted.length);
      for (let i = 0; i < encrypted.length; i++) {
        dec[i] = encrypted[i] ^ key;
      }
      return dec.toString('utf8');
    },
  };
}

describe('cookieVault', () => {
  it('saves and loads encrypted cookies across separate vault instances without plaintext on disk', async () => {
    const dir = await makeTempDir();
    const cipher = createMockCipher(true);
    const vault1 = createCookieVault(dir, cipher);

    const cookies: PersistedKickCookie[] = [
      {
        name: 'kick_session',
        value: 'super-secret-session-value',
        domain: '.kick.com',
        path: '/',
        secure: true,
        httpOnly: true,
      },
      {
        name: 'XSRF-TOKEN',
        value: 'xsrf-secret-token',
        domain: '.kick.com',
        path: '/',
        secure: true,
      },
    ];

    const saved = await vault1.save(cookies);
    expect(saved).toBe(true);

    const rawOnDisk = await fs.readFile(vault1.getVaultPath(), 'utf8');
    expect(rawOnDisk).not.toContain('super-secret-session-value');
    expect(rawOnDisk).not.toContain('xsrf-secret-token');
    expect(rawOnDisk).not.toContain('kick_session');

    const vault2 = createCookieVault(dir, cipher);
    const loaded = await vault2.load();
    expect(loaded).toEqual(cookies);
  });

  it('upserts cookies by name, preserving existing cookies and ignoring empty values', async () => {
    const dir = await makeTempDir();
    const cipher = createMockCipher(true);
    const vault = createCookieVault(dir, cipher);

    await vault.save([
      { name: 'kick_session', value: 'old-session', domain: '.kick.com', path: '/' },
      { name: 'cf_clearance', value: 'cf-123', domain: '.kick.com', path: '/' },
    ]);

    const ok = await vault.upsert([
      { name: 'kick_session', value: 'new-session', domain: '.kick.com', path: '/' },
      { name: 'XSRF-TOKEN', value: 'xsrf-456', domain: '.kick.com', path: '/' },
      { name: 'empty_cookie', value: '   ', domain: '.kick.com', path: '/' },
    ]);
    expect(ok).toBe(true);

    const loaded = await vault.load();
    expect(loaded).toEqual([
      { name: 'kick_session', value: 'new-session', domain: '.kick.com', path: '/' },
      { name: 'cf_clearance', value: 'cf-123', domain: '.kick.com', path: '/' },
      { name: 'XSRF-TOKEN', value: 'xsrf-456', domain: '.kick.com', path: '/' },
    ]);
  });

  it('clears the vault file cleanly', async () => {
    const dir = await makeTempDir();
    const cipher = createMockCipher(true);
    const vault = createCookieVault(dir, cipher);

    await vault.save([{ name: 'kick_session', value: 'abc' }]);
    await vault.clear();

    const loaded = await vault.load();
    expect(loaded).toEqual([]);
    await expect(fs.stat(vault.getVaultPath())).rejects.toThrow();
  });

  it('returns empty array cleanly on missing or corrupt vault file', async () => {
    const dir = await makeTempDir();
    const cipher = createMockCipher(true);
    const vault = createCookieVault(dir, cipher);

    expect(await vault.load()).toEqual([]);

    await fs.writeFile(vault.getVaultPath(), 'corrupted-garbage-not-valid', 'utf8');
    expect(await vault.load()).toEqual([]);
  });

  it('does not write plaintext and returns false/empty when encryption is unavailable', async () => {
    const dir = await makeTempDir();
    const unavailableCipher = createMockCipher(false);
    const vault = createCookieVault(dir, unavailableCipher);

    expect(await vault.save([{ name: 'kick_session', value: 'secret' }])).toBe(false);
    expect(await vault.upsert([{ name: 'kick_session', value: 'secret' }])).toBe(false);
    expect(await vault.load()).toEqual([]);
    await expect(fs.stat(vault.getVaultPath())).rejects.toThrow();
  });
});
