import { execFile } from 'node:child_process';
import type { DefaultBrowserInfo } from '../shared/ipc.js';

export type { DefaultBrowserInfo };

const USER_CHOICE_KEY =
  'HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice';

interface BrowserRule {
  test: RegExp;
  id: DefaultBrowserInfo['id'];
  name: string;
  extensionsUrl: string | null;
  supportsExtension: boolean;
}

// Windows "ProgId" of the https handler -> browser. Every Chromium-based browser
// can run the companion extension; Firefox cannot (it is a Chrome MV3 extension).
const RULES: BrowserRule[] = [
  { test: /^MSEdge/i, id: 'edge', name: 'Microsoft Edge', extensionsUrl: 'edge://extensions', supportsExtension: true },
  { test: /^OperaGX/i, id: 'opera-gx', name: 'Opera GX', extensionsUrl: 'opera://extensions', supportsExtension: true },
  { test: /^Opera/i, id: 'opera', name: 'Opera', extensionsUrl: 'opera://extensions', supportsExtension: true },
  { test: /^Brave/i, id: 'brave', name: 'Brave', extensionsUrl: 'brave://extensions', supportsExtension: true },
  { test: /^Vivaldi/i, id: 'vivaldi', name: 'Vivaldi', extensionsUrl: 'vivaldi://extensions', supportsExtension: true },
  { test: /^Chromium/i, id: 'chromium', name: 'Chromium', extensionsUrl: 'chrome://extensions', supportsExtension: true },
  { test: /^Chrome/i, id: 'chrome', name: 'Google Chrome', extensionsUrl: 'chrome://extensions', supportsExtension: true },
  { test: /^Firefox/i, id: 'firefox', name: 'Firefox', extensionsUrl: null, supportsExtension: false },
];

/** Map a Windows https-handler ProgId (e.g. `ChromeHTML`) to browser details. */
export function classifyBrowserProgId(progId: string | null | undefined): DefaultBrowserInfo {
  const clean = (progId ?? '').trim();
  for (const rule of RULES) {
    if (rule.test.test(clean)) {
      return {
        id: rule.id,
        name: rule.name,
        extensionsUrl: rule.extensionsUrl,
        supportsExtension: rule.supportsExtension,
      };
    }
  }
  // Unknown browser: most Windows browsers are Chromium-based, so offer the
  // Chrome-style setup but don't promise it will work.
  return {
    id: 'unknown',
    name: 'your browser',
    extensionsUrl: 'chrome://extensions',
    supportsExtension: true,
  };
}

/** Pull the ProgId value out of `reg query ... /v ProgId` output. */
export function parseRegQueryProgId(stdout: string): string | null {
  const match = /ProgId\s+REG_SZ\s+(\S.*?)\s*$/im.exec(stdout);
  return match ? match[1] : null;
}

/** Detect the user's default browser (Windows); resolves to `unknown` elsewhere or on failure. */
export function detectDefaultBrowser(
  platform: NodeJS.Platform = process.platform,
): Promise<DefaultBrowserInfo> {
  if (platform !== 'win32') {
    return Promise.resolve(classifyBrowserProgId(null));
  }
  return new Promise((resolve) => {
    execFile(
      'reg',
      ['query', USER_CHOICE_KEY, '/v', 'ProgId'],
      { windowsHide: true, timeout: 3_000 },
      (err, stdout) => {
        resolve(classifyBrowserProgId(err ? null : parseRegQueryProgId(String(stdout))));
      },
    );
  });
}
