import { describe, expect, it } from 'vitest';
import { detectDefaultBrowser } from '../src/main/defaultBrowser.js';

function registry(latest: string | null, legacy: string | null) {
  return async (key: string): Promise<string | null> =>
    key.endsWith('\\https\\UserChoiceLatest\\ProgId')
      ? latest
      : key.endsWith('\\https\\UserChoice')
        ? legacy
        : null;
}

describe('detectDefaultBrowser', () => {
  it('reads the newer Windows 11 key when the old one is empty or stale', async () => {
    expect((await detectDefaultBrowser('win32', registry('BraveHTML', null))).id).toBe('brave');
    expect((await detectDefaultBrowser('win32', registry('BraveHTML', 'Opera GXStable'))).id).toBe(
      'brave',
    );
  });

  it('falls back to the old key, then to unknown', async () => {
    expect((await detectDefaultBrowser('win32', registry(null, 'MSEdgeHTM'))).id).toBe('edge');
    expect((await detectDefaultBrowser('win32', registry(null, null))).id).toBe('unknown');
    expect((await detectDefaultBrowser('linux', registry('BraveHTML', null))).id).toBe('unknown');
  });
});
