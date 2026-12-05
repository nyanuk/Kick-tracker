import fs from 'node:fs/promises';
import path from 'node:path';

export interface PersistedKickCookie {
  name: string;
  value: string;
  domain?: string;
  path?: string;
  secure?: boolean;
  httpOnly?: boolean;
  sameSite?: 'unspecified' | 'no_restriction' | 'lax' | 'strict';
  expirationDate?: number;
}

export interface CookieVaultCipher {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

export interface KickCookieVault {
  getVaultPath(): string;
  load(): Promise<PersistedKickCookie[]>;
  save(cookies: readonly PersistedKickCookie[]): Promise<boolean>;
  upsert(cookies: readonly PersistedKickCookie[]): Promise<boolean>;
  clear(): Promise<void>;
}

interface CookieVaultEnvelope {
  version: 1;
  updatedAt: string;
  cookies: PersistedKickCookie[];
}

function createSerialQueue(): <T>(task: () => Promise<T>) => Promise<T> {
  let queue: Promise<unknown> = Promise.resolve();
  return <T>(task: () => Promise<T>): Promise<T> => {
    const result = queue.then(task, task);
    queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };
}

function sanitizeCookies(cookies: readonly PersistedKickCookie[]): PersistedKickCookie[] {
  const byName = new Map<string, PersistedKickCookie>();
  for (const cookie of cookies) {
    if (!cookie || typeof cookie.name !== 'string' || typeof cookie.value !== 'string') {
      continue;
    }
    const name = cookie.name.trim();
    const value = cookie.value.trim();
    if (!name || !value) {
      continue;
    }
    const clean: PersistedKickCookie = {
      name,
      value,
      ...(typeof cookie.domain === 'string' && cookie.domain.trim()
        ? { domain: cookie.domain.trim() }
        : {}),
      ...(typeof cookie.path === 'string' && cookie.path.trim()
        ? { path: cookie.path.trim() }
        : {}),
      ...(typeof cookie.secure === 'boolean' ? { secure: cookie.secure } : {}),
      ...(typeof cookie.httpOnly === 'boolean' ? { httpOnly: cookie.httpOnly } : {}),
      ...(cookie.sameSite ? { sameSite: cookie.sameSite } : {}),
      ...(typeof cookie.expirationDate === 'number' && Number.isFinite(cookie.expirationDate)
        ? { expirationDate: cookie.expirationDate }
        : {}),
    };
    byName.set(name, clean);
  }
  return Array.from(byName.values());
}

async function atomicWriteBuffer(targetPath: string, data: Buffer): Promise<void> {
  const dir = path.dirname(targetPath);
  await fs.mkdir(dir, { recursive: true });
  const tmpPath = `${targetPath}.tmp`;
  try {
    await fs.writeFile(tmpPath, data);
    await fs.rename(tmpPath, targetPath);
  } catch (err) {
    await fs.rm(tmpPath, { force: true }).catch(() => undefined);
    throw err;
  }
}

/**
 * Create an OS-encrypted, serialized vault for Kick session cookies so cookies
 * survive Electron partition flush timing issues or portable executable updates.
 */
export function createCookieVault(
  dataDir: string,
  cipher?: CookieVaultCipher,
  fileName = 'kick-cookies.vault',
): KickCookieVault {
  const vaultPath = path.join(dataDir, fileName);
  const enqueue = createSerialQueue();

  const canEncrypt = (): boolean =>
    Boolean(
      cipher &&
        typeof cipher.isEncryptionAvailable === 'function' &&
        cipher.isEncryptionAvailable(),
    );

  const readVaultInternal = async (): Promise<PersistedKickCookie[]> => {
    if (!canEncrypt() || !cipher) {
      return [];
    }
    let encrypted: Buffer;
    try {
      encrypted = await fs.readFile(vaultPath);
    } catch {
      return [];
    }
    if (encrypted.length === 0) {
      return [];
    }
    try {
      const plain = cipher.decryptString(encrypted);
      const parsed = JSON.parse(plain) as Partial<CookieVaultEnvelope>;
      if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.cookies)) {
        return [];
      }
      return sanitizeCookies(parsed.cookies);
    } catch {
      return [];
    }
  };

  const writeVaultInternal = async (cookies: readonly PersistedKickCookie[]): Promise<boolean> => {
    if (!canEncrypt() || !cipher) {
      return false;
    }
    const clean = sanitizeCookies(cookies);
    const envelope: CookieVaultEnvelope = {
      version: 1,
      updatedAt: new Date().toISOString(),
      cookies: clean,
    };
    const encrypted = cipher.encryptString(JSON.stringify(envelope));
    await atomicWriteBuffer(vaultPath, encrypted);
    return true;
  };

  return {
    getVaultPath(): string {
      return vaultPath;
    },

    load(): Promise<PersistedKickCookie[]> {
      return enqueue(() => readVaultInternal());
    },

    save(cookies: readonly PersistedKickCookie[]): Promise<boolean> {
      return enqueue(() => writeVaultInternal(cookies));
    },

    upsert(cookies: readonly PersistedKickCookie[]): Promise<boolean> {
      return enqueue(async () => {
        if (!canEncrypt()) {
          return false;
        }
        const existing = await readVaultInternal();
        const merged = sanitizeCookies([...existing, ...cookies]);
        return writeVaultInternal(merged);
      });
    },

    clear(): Promise<void> {
      return enqueue(async () => {
        await fs.rm(vaultPath, { force: true });
      });
    },
  };
}
