import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  ipcRenderer: {
    send: vi.fn(),
    on: vi.fn(),
  },
  webFrame: {
    executeJavaScript: vi.fn().mockResolvedValue(undefined),
  },
}));

import {
  extractVisibleElementText,
  readVideoHeartbeat,
} from '../src/preload/kickPreload.js';

interface MockPreloadElement {
  tagName: string;
  textContent: string;
  innerText?: string;
  children: MockPreloadElement[];
  childNodes?: Array<{
    nodeType: number;
    nodeValue?: string | null;
    tagName?: string;
    childNodes?: unknown[];
  }>;
  parentElement: MockPreloadElement | null;
  getAttribute(name: string): string | null;
}

function makeEl(
  tagName: string,
  opts: {
    textContent?: string;
    innerText?: string;
    children?: MockPreloadElement[];
    childNodes?: MockPreloadElement['childNodes'];
  } = {},
): MockPreloadElement {
  const children = opts.children ?? [];
  const el: MockPreloadElement = {
    tagName: tagName.toUpperCase(),
    textContent: opts.textContent ?? '',
    ...(opts.innerText !== undefined ? { innerText: opts.innerText } : {}),
    children,
    ...(opts.childNodes !== undefined ? { childNodes: opts.childNodes } : {}),
    parentElement: null,
    getAttribute: () => null,
  };
  for (const child of children) {
    child.parentElement = el;
  }
  return el;
}

function makeDoc(
  body: MockPreloadElement,
  url = 'https://kick.com/drophouse',
  title = 'DropHouse Live Stream - Watch Live on KICK',
): Document {
  return {
    title,
    location: { href: url },
    body,
    documentElement: body,
    querySelector: () => null,
    querySelectorAll: () => [],
  } as unknown as Document;
}

describe('kickPreload auth/challenge visible-text filtering', () => {
  it('excludes <script>, <style>, <noscript>, and <template> children in fallback DOM traversal', () => {
    const body = makeEl('body', {
      children: [
        makeEl('div', { textContent: 'DropHouse Live Stream' }),
        makeEl('script', {
          textContent: 'window.__N={"auth":"Two-factor authentication","cf":"Cloudflare"}',
        }),
        makeEl('style', { textContent: '.cf-turnstile { display: none; }' }),
        makeEl('noscript', { textContent: 'Enable JavaScript and cookies to continue' }),
        makeEl('template', { textContent: 'Verify you are human' }),
      ],
    });

    const visible = extractVisibleElementText(body as unknown as Element);
    expect(visible).toContain('DropHouse Live Stream');
    expect(visible).not.toContain('Two-factor authentication');
    expect(visible).not.toContain('Cloudflare');
    expect(visible).not.toContain('Enable JavaScript and cookies to continue');
    expect(visible).not.toContain('Verify you are human');

    const hb = readVideoHeartbeat(makeDoc(body), 'https://kick.com/drophouse');
    expect(hb.isAuthOrChallengePage).toBe(false);
  });

  it('prefers innerText when provided and excludes inline script payloads', () => {
    const body = makeEl('body', {
      innerText: 'DropHouse\nLive\nFollow',
      textContent:
        'DropHouse Live Follow self.__next_f.push([1,"Two-factor authentication"])',
    });

    const hb = readVideoHeartbeat(makeDoc(body), 'https://kick.com/drophouse');
    expect(hb.isAuthOrChallengePage).toBe(false);
  });

  it('ignores <script> nodes in childNodes DOM trees while keeping visible text nodes', () => {
    const body = makeEl('body', {
      childNodes: [
        {
          nodeType: 1,
          tagName: 'DIV',
          childNodes: [{ nodeType: 3, nodeValue: 'DropHouse Stream' }],
        },
        {
          nodeType: 1,
          tagName: 'SCRIPT',
          childNodes: [{ nodeType: 3, nodeValue: 'Two-factor authentication Cloudflare' }],
        },
      ],
    });

    const visible = extractVisibleElementText(body as unknown as Element);
    expect(visible).toBe('DropHouse Stream');
    expect(readVideoHeartbeat(makeDoc(body), 'https://kick.com/drophouse').isAuthOrChallengePage).toBe(
      false,
    );
  });

  it('still flags visible login walls and human verification challenges', () => {
    const visibleChallengeBody = makeEl('body', {
      children: [makeEl('div', { textContent: 'Verify you are human before continuing' })],
    });
    expect(
      readVideoHeartbeat(makeDoc(visibleChallengeBody), 'https://kick.com/drophouse')
        .isAuthOrChallengePage,
    ).toBe(true);

    const visibleTwoFactorBody = makeEl('body', {
      innerText: 'Sign in\nTwo-factor authentication\nEnter your verification code',
    });
    expect(
      readVideoHeartbeat(makeDoc(visibleTwoFactorBody), 'https://kick.com/drophouse')
        .isAuthOrChallengePage,
    ).toBe(true);
  });

  it('ignores chat login prompts while video is hydrating and ignores dismissible login dialogs while video is mounted', () => {
    const chatBox: MockPreloadElement = {
      tagName: 'DIV',
      textContent: 'Log in to your Kick account to chat Sign in to continue',
      children: [],
      parentElement: null,
      getAttribute: (attr) => (attr === 'data-testid' ? 'chatroom' : null),
    };
    const hydratingBody = makeEl('body', {
      children: [makeEl('div', { textContent: 'SXB Live Stream' }), chatBox],
    });
    expect(
      readVideoHeartbeat(makeDoc(hydratingBody, 'https://kick.com/sxb'), 'https://kick.com/sxb')
        .isAuthOrChallengePage,
    ).toBe(false);

    const hiddenTurnstile = {
      getAttribute: (attr: string) =>
        attr === 'src' ? 'https://challenges.cloudflare.com/turnstile' : null,
      hasAttribute: () => true,
    };
    const loginDialog = makeEl('div', { textContent: 'Log in to your Kick account' });
    const mockDoc = {
      title: 'SXB Live Stream - Watch Live on KICK',
      location: { href: 'https://kick.com/sxb' },
      body: makeEl('body', { children: [loginDialog] }),
      documentElement: makeEl('html'),
      querySelector: (sel: string) =>
        sel === 'video' ? { paused: false, currentTime: 10, readyState: 4 } : null,
      querySelectorAll: (sel: string) => {
        if (sel.includes('turnstile')) return [hiddenTurnstile];
        if (sel.includes('dialog')) return [loginDialog];
        return [];
      },
    } as unknown as Document;

    expect(readVideoHeartbeat(mockDoc, 'https://kick.com/sxb').isAuthOrChallengePage).toBe(false);
  });
});
