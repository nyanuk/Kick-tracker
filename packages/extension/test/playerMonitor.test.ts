import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  parseDomProfileSnapshot,
  parseDomRewardsModalSnapshot,
} from '@kick-tracker/core';
import {
  applyEcoLowestQuality,
  detectAuthOrChallengePage,
  extractChannelSlugFromUrl,
  readVideoHeartbeat,
  runAutoClaimAttempt,
  startPlayerMonitor,
} from '../src/content/playerMonitor.js';
import {
  scrapeDomProfileSnapshot,
  scrapeDomRewardsModalSnapshot,
  startDomObserver,
} from '../src/content/domObserver.js';
import { startIsolatedBridge } from '../src/content/isolatedBridge.js';
import { installMainWorldTap } from '../src/content/mainWorldTap.js';

interface MockElementOptions {
  tagName?: string;
  textContent?: string;
  attributes?: Record<string, string>;
  style?: Record<string, string>;
  disabled?: boolean;
  children?: MockElement[];
  paused?: boolean;
  currentTime?: number;
  readyState?: number;
  play?: () => Promise<void> | void;
  onClick?: () => void;
}

class MockElement {
  readonly tagName: string;
  textContent: string;
  readonly attributes: Record<string, string>;
  readonly style: Record<string, string>;
  disabled: boolean;
  children: MockElement[];
  parentElement: MockElement | null = null;
  paused?: boolean;
  currentTime?: number;
  readyState?: number;
  play?: () => Promise<void> | void;
  clickCount = 0;
  private readonly onClick?: () => void;

  constructor(opts: MockElementOptions = {}) {
    this.tagName = (opts.tagName ?? 'div').toUpperCase();
    this.attributes = { ...(opts.attributes ?? {}) };
    this.style = { ...(opts.style ?? {}) };
    this.disabled = opts.disabled ?? false;
    this.children = [];
    this.paused = opts.paused;
    this.currentTime = opts.currentTime;
    this.readyState = opts.readyState;
    this.play = opts.play;
    this.onClick = opts.onClick;
    this.textContent = opts.textContent ?? '';

    if (opts.children) {
      for (const child of opts.children) {
        this.appendChild(child);
      }
    }
  }

  get className(): string {
    return this.attributes.class ?? '';
  }

  appendChild(child: MockElement): MockElement {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  getAttribute(name: string): string | null {
    return name in this.attributes ? this.attributes[name] : null;
  }

  hasAttribute(name: string): boolean {
    return name in this.attributes;
  }

  setAttribute(name: string, value: string): void {
    this.attributes[name] = value;
  }

  click(): void {
    if (this.disabled) return;
    this.clickCount += 1;
    this.onClick?.();
  }

  getCombinedText(): string {
    if (this.children.length === 0) {
      return this.textContent;
    }
    const parts = [this.textContent, ...this.children.map((c) => c.getCombinedText())].filter(
      (s) => s.length > 0,
    );
    return parts.join(' ');
  }

  matchesSingleSelector(selector: string): boolean {
    const sel = selector.trim();
    if (!sel) return false;

    const tagMatch = /^([a-z0-9]+)/i.exec(sel);
    if (tagMatch && this.tagName !== tagMatch[1].toUpperCase()) {
      return false;
    }

    const classMatches = [...sel.matchAll(/\.([a-z0-9_-]+)/gi)];
    const classes = (this.attributes.class ?? '').split(/\s+/).filter(Boolean);
    for (const cm of classMatches) {
      if (!classes.includes(cm[1])) return false;
    }

    const attrMatches = [
      ...sel.matchAll(/\[([a-z0-9_-]+)(?:(\*?=)"([^"]*)"(?:\s+i)?)?\]/gi),
    ];
    for (const am of attrMatches) {
      const attrName = am[1];
      const op = am[2];
      const expected = am[3];
      const actual = this.getAttribute(attrName);
      if (actual === null) return false;
      if (op === '=') {
        if (actual.toLowerCase() !== expected.toLowerCase()) return false;
      } else if (op === '*=') {
        if (!actual.toLowerCase().includes(expected.toLowerCase())) return false;
      }
    }

    return tagMatch !== null || classMatches.length > 0 || attrMatches.length > 0;
  }

  matches(selectorList: string): boolean {
    return selectorList
      .split(',')
      .map((s) => s.trim())
      .some((single) => {
        if (single.includes('>')) {
          const [parentSel, childSel] = single.split('>').map((s) => s.trim());
          return (
            Boolean(this.parentElement?.matchesSingleSelector(parentSel)) &&
            (childSel === '*' || this.matchesSingleSelector(childSel))
          );
        }
        return this.matchesSingleSelector(single);
      });
  }

  querySelector(selectorList: string): MockElement | null {
    return this.querySelectorAll(selectorList)[0] ?? null;
  }

  querySelectorAll(selectorList: string): MockElement[] {
    const out: MockElement[] = [];
    const visit = (node: MockElement) => {
      for (const child of node.children) {
        if (child.matches(selectorList)) {
          out.push(child);
        }
        visit(child);
      }
    };
    visit(this);
    return out;
  }
}

function createMockDocument(opts: {
  url?: string;
  title?: string;
  bodyText?: string;
  children?: MockElement[];
}): Document {
  const body = new MockElement({
    tagName: 'body',
    textContent: opts.bodyText ?? '',
    children: opts.children ?? [],
  });

  // Expose combined text through textContent getter when children exist.
  Object.defineProperty(body, 'textContent', {
    configurable: true,
    get() {
      const childText = body.children.map((c) => c.getCombinedText()).filter(Boolean).join(' ');
      const own = opts.bodyText ?? '';
      return [own, childText].filter(Boolean).join(' ');
    },
  });

  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();

  const doc = {
    title: opts.title ?? 'Kick',
    location: { href: opts.url ?? 'https://kick.com/xqc' },
    readyState: 'complete',
    body,
    documentElement: body,
    querySelector: (sel: string) => body.querySelector(sel),
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
    addEventListener: (event: string, fn: (...args: unknown[]) => void) => {
      const set = listeners.get(event) ?? new Set();
      set.add(fn);
      listeners.set(event, set);
    },
    removeEventListener: (event: string, fn: (...args: unknown[]) => void) => {
      listeners.get(event)?.delete(fn);
    },
  };

  return doc as unknown as Document;
}

describe('extractChannelSlugFromUrl', () => {
  it('extracts valid Kick channel slugs from channel and sub-tab URLs', () => {
    expect(extractChannelSlugFromUrl('https://kick.com/xqc')).toBe('xqc');
    expect(extractChannelSlugFromUrl('https://kick.com/xqc/videos')).toBe('xqc');
    expect(extractChannelSlugFromUrl('https://kick.com/Trainwreckstv/clips?sort=top')).toBe(
      'trainwreckstv',
    );
  });

  it('returns null for root, browse, categories, dashboard, auth, and non-Kick URLs', () => {
    expect(extractChannelSlugFromUrl('https://kick.com/')).toBeNull();
    expect(extractChannelSlugFromUrl('https://kick.com/categories/just-chatting')).toBeNull();
    expect(extractChannelSlugFromUrl('https://kick.com/browse')).toBeNull();
    expect(extractChannelSlugFromUrl('https://kick.com/dashboard/stream')).toBeNull();
    expect(extractChannelSlugFromUrl('https://kick.com/login')).toBeNull();
    expect(extractChannelSlugFromUrl('https://kick.com/auth/callback')).toBeNull();
    expect(extractChannelSlugFromUrl('https://example.com/xqc')).toBeNull();
    expect(extractChannelSlugFromUrl('not-a-valid-url')).toBeNull();
  });
});

describe('detectAuthOrChallengePage', () => {
  it('returns true for Turnstile/Cloudflare challenges, verification prompts, and login routes', () => {
    expect(
      detectAuthOrChallengePage(
        'https://kick.com/xqc',
        'xQc - Kick',
        'Watching stream',
        true,
      ),
    ).toBe(true);

    expect(
      detectAuthOrChallengePage(
        'https://kick.com/xqc',
        'Just a moment...',
        'Checking your browser before accessing kick.com',
        false,
      ),
    ).toBe(true);

    expect(
      detectAuthOrChallengePage(
        'https://kick.com/xqc',
        'Kick',
        'Verify you are human by completing the action below',
        false,
      ),
    ).toBe(true);

    expect(
      detectAuthOrChallengePage(
        'https://kick.com/xqc',
        'Attention Required! | Cloudflare',
        'Cloudflare Ray ID: 12345',
        false,
      ),
    ).toBe(true);

    expect(
      detectAuthOrChallengePage('https://kick.com/login', 'Log In | Kick', 'Sign in', false),
    ).toBe(true);

    expect(
      detectAuthOrChallengePage('https://kick.com/auth/login', 'Auth | Kick', 'Continue', false),
    ).toBe(true);
  });

  it('returns false for normal Kick channel stream pages', () => {
    expect(
      detectAuthOrChallengePage(
        'https://kick.com/xqc',
        'xQc - Kick',
        'Just Chatting LIVE 42,100 viewers Follow Subscribe',
        false,
      ),
    ).toBe(false);
  });
});

describe('readVideoHeartbeat', () => {
  it('reads video playback metrics, channel slug, and live indicator from mocked Document', () => {
    const doc = createMockDocument({
      url: 'https://kick.com/xqc',
      title: 'xQc - Kick',
      children: [
        new MockElement({
          tagName: 'video',
          paused: false,
          currentTime: 124.5,
          readyState: 4,
        }),
        new MockElement({
          tagName: 'span',
          attributes: { 'data-testid': 'live-indicator' },
          textContent: 'LIVE',
        }),
      ],
    });

    const hb = readVideoHeartbeat(doc, 'https://kick.com/xqc');

    expect(hb).toEqual({
      channelSlug: 'xqc',
      videoExists: true,
      paused: false,
      currentTime: 124.5,
      readyState: 4,
      isLive: true,
      isAuthOrChallengePage: false,
    });
  });

  it('handles missing <video> element and challenge frames cleanly', () => {
    const offlineDoc = createMockDocument({
      url: 'https://kick.com/xqc',
      title: 'xQc - Kick',
      bodyText: 'xQc is currently offline',
    });

    expect(readVideoHeartbeat(offlineDoc, 'https://kick.com/xqc')).toEqual({
      channelSlug: 'xqc',
      videoExists: false,
      paused: true,
      currentTime: 0,
      readyState: 0,
      isLive: false,
      isAuthOrChallengePage: false,
    });

    const challengedDoc = createMockDocument({
      url: 'https://kick.com/xqc',
      title: 'Kick',
      children: [
        new MockElement({
          tagName: 'iframe',
          attributes: { src: 'https://challenges.cloudflare.com/turnstile/v0/api.js' },
        }),
      ],
    });

    expect(readVideoHeartbeat(challengedDoc, 'https://kick.com/xqc').isAuthOrChallengePage).toBe(
      true,
    );
  });

  it('ignores Next.js inline <script> i18n payloads containing auth/challenge keywords before <video> mounts', () => {
    const docWithScripts = createMockDocument({
      url: 'https://kick.com/drophouse',
      title: 'DropHouse Live Stream - Watch Live on KICK',
      children: [
        new MockElement({
          tagName: 'div',
          textContent: 'DropHouse Just Chatting',
        }),
        new MockElement({
          tagName: 'script',
          textContent:
            'self.__next_f.push([1,"twoFactor":"Two-factor authentication","cf":"Cloudflare"])',
        }),
      ],
    });

    expect(readVideoHeartbeat(docWithScripts, 'https://kick.com/drophouse').isAuthOrChallengePage).toBe(
      false,
    );

    const visibleAuthWallDoc = createMockDocument({
      url: 'https://kick.com/drophouse',
      title: 'DropHouse Live Stream - Watch Live on KICK',
      children: [
        new MockElement({
          tagName: 'div',
          textContent: 'Verify you are human or enter Two-factor authentication code',
        }),
      ],
    });

    expect(
      readVideoHeartbeat(visibleAuthWallDoc, 'https://kick.com/drophouse').isAuthOrChallengePage,
    ).toBe(true);
  });
});

describe('runAutoClaimAttempt', () => {
  it('aborts immediately without clicking when page is an auth or challenge wall', async () => {
    const claimBtn = new MockElement({
      tagName: 'button',
      attributes: { 'data-testid': 'claim-reward-button' },
      textContent: 'Claim Reward',
    });
    const doc = createMockDocument({
      url: 'https://kick.com/login',
      title: 'Just a moment...',
      bodyText: 'Verify you are human',
      children: [claimBtn],
    });

    const res = await runAutoClaimAttempt(doc, 0);

    expect(res.attempted).toBe(false);
    expect(res.abortedReason).toBeTruthy();
    expect(claimBtn.clickCount).toBe(0);
  });

  it('aborts immediately without clicking when an unexpected CAPTCHA/verification dialog is present', async () => {
    const claimBtn = new MockElement({
      tagName: 'button',
      attributes: { 'data-testid': 'claim-reward-button' },
      textContent: 'Claim Reward',
    });
    const verificationDialog = new MockElement({
      tagName: 'div',
      attributes: { role: 'dialog', 'aria-modal': 'true' },
      textContent: 'Security verification required: complete CAPTCHA to continue',
    });
    const doc = createMockDocument({
      url: 'https://kick.com/xqc',
      title: 'xQc - Kick',
      children: [verificationDialog, claimBtn],
    });

    const res = await runAutoClaimAttempt(doc, 0);

    expect(res.attempted).toBe(false);
    expect(res.abortedReason).toBeTruthy();
    expect(claimBtn.clickCount).toBe(0);
  });

  it('clicks a clean ready claim button at most once and returns attempted: true', async () => {
    const claimBtn = new MockElement({
      tagName: 'button',
      attributes: { 'data-testid': 'claim-reward-button' },
      textContent: 'Claim Reward',
    });
    const rewardsDialog = new MockElement({
      tagName: 'div',
      attributes: { role: 'dialog', 'aria-modal': 'true' },
      children: [
        new MockElement({ tagName: 'h2', textContent: 'Daily Reward' }),
        claimBtn,
      ],
    });
    const doc = createMockDocument({
      url: 'https://kick.com/xqc',
      title: 'xQc - Kick',
      children: [rewardsDialog],
    });

    const res = await runAutoClaimAttempt(doc, 0);

    expect(res).toEqual({ attempted: true });
    expect(claimBtn.clickCount).toBe(1);
  });

  it('claims multiple ready cases across carousel slides (e.g. Sunset Reward Case and Daily Reward)', async () => {
    let currentSlide = 0;
    const sunsetClaimBtn = new MockElement({
      tagName: 'button',
      attributes: { 'data-testid': 'claim-reward-button' },
      textContent: 'Claim',
    });
    const dailyClaimBtn = new MockElement({
      tagName: 'button',
      attributes: { 'data-testid': 'claim-reward-button' },
      textContent: 'Claim',
    });
    const nextArrowBtn = new MockElement({
      tagName: 'button',
      attributes: { 'aria-label': 'Next slide' },
      textContent: '>',
      onClick: () => {
        currentSlide = 1;
        rewardsDialog.children = [dailyClaimBtn, nextArrowBtn];
      },
    });

    const rewardsDialog = new MockElement({
      tagName: 'div',
      attributes: { role: 'dialog', 'aria-modal': 'true' },
      textContent: 'Claim Your Rewards',
      children: [sunsetClaimBtn, nextArrowBtn],
    });

    const doc = createMockDocument({
      url: 'https://kick.com/xqc',
      title: 'xQc - Kick',
      children: [rewardsDialog],
    });

    const res = await runAutoClaimAttempt(doc, 0);

    expect(res).toEqual({ attempted: true });
    expect(currentSlide).toBe(1);
    expect(sunsetClaimBtn.clickCount).toBe(1);
    expect(nextArrowBtn.clickCount).toBe(1);
    expect(dailyClaimBtn.clickCount).toBe(1);
  });

  it('does not click unrelated Open Chat buttons or disabled claim controls', async () => {
    const openChatBtn = new MockElement({ tagName: 'button', textContent: 'Open Chat' });
    const disabledClaimBtn = new MockElement({
      tagName: 'button',
      attributes: { 'data-testid': 'claim-reward-button' },
      textContent: 'Claim Reward',
      disabled: true,
    });
    const doc = createMockDocument({
      url: 'https://kick.com/xqc',
      title: 'xQc - Kick',
      children: [openChatBtn, disabledClaimBtn],
    });

    const res = await runAutoClaimAttempt(doc, 0);

    expect(res.attempted).toBe(false);
    expect(res.abortedReason).toBe('claim_button_not_found');
    expect(openChatBtn.clickCount).toBe(0);
    expect(disabledClaimBtn.clickCount).toBe(0);
  });
});

describe('applyEcoLowestQuality', () => {
  it('opens quality menu and selects the lowest numeric preset (160p)', async () => {
    const opt1080 = new MockElement({ tagName: 'button', attributes: { role: 'menuitemradio' }, textContent: '1080p60' });
    const opt720 = new MockElement({ tagName: 'button', attributes: { role: 'menuitemradio' }, textContent: '720p' });
    const opt160 = new MockElement({ tagName: 'button', attributes: { role: 'menuitemradio' }, textContent: '160p' });
    const optAuto = new MockElement({ tagName: 'button', attributes: { role: 'menuitemradio' }, textContent: 'Auto' });

    const menuContainer = new MockElement({ tagName: 'div' });
    const qualityBtn = new MockElement({
      tagName: 'button',
      attributes: { 'aria-label': 'Video Quality Settings' },
      textContent: 'Settings',
      onClick: () => {
        menuContainer.appendChild(optAuto);
        menuContainer.appendChild(opt1080);
        menuContainer.appendChild(opt720);
        menuContainer.appendChild(opt160);
      },
    });

    const doc = createMockDocument({
      url: 'https://kick.com/xqc',
      children: [qualityBtn, menuContainer],
    });

    const applied = await applyEcoLowestQuality(doc, 0);

    expect(applied).toBe(true);
    expect(qualityBtn.clickCount).toBe(1);
    expect(opt160.clickCount).toBe(1);
    expect(opt1080.clickCount).toBe(0);
    expect(opt720.clickCount).toBe(0);
    expect(optAuto.clickCount).toBe(0);
  });

  it('returns false without throwing after lazy retries when quality controls do not mount', async () => {
    const doc = createMockDocument({ url: 'https://kick.com/xqc', children: [] });
    await expect(applyEcoLowestQuality(doc, 0)).resolves.toBe(false);
  });
});

describe('startDomObserver', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('scrapes profile dropdown and Claim Your Rewards modal on initial scan and deduplicates unchanged snapshots', () => {
    const profileMenu = new MockElement({
      tagName: 'div',
      attributes: { role: 'menu' },
      children: [
        new MockElement({
          tagName: 'div',
          attributes: { 'data-testid': 'profile-username' },
          textContent: 'nanuk007',
        }),
        new MockElement({ tagName: 'span', textContent: '75% towards Lvl 64' }),
        new MockElement({
          tagName: 'span',
          attributes: { 'data-testid': 'streak-count' },
          textContent: 'x90',
        }),
        new MockElement({
          tagName: 'span',
          attributes: { 'data-testid': 'freeze-count' },
          textContent: '1',
        }),
      ],
    });

    const dots = Array.from({ length: 6 }, (_, index) =>
      new MockElement({
        tagName: 'span',
        attributes: index === 2 ? { 'data-active': 'true' } : {},
        style: index === 2 ? { backgroundColor: '#3B82F6' } : { backgroundColor: '#374151' },
      }),
    );

    const rewardsModal = new MockElement({
      tagName: 'div',
      attributes: { role: 'dialog', 'aria-modal': 'true' },
      children: [
        new MockElement({ tagName: 'h1', textContent: 'Claim Your Rewards' }),
        new MockElement({ tagName: 'h2', textContent: 'Daily Reward' }),
        new MockElement({ tagName: 'h3', textContent: 'You Already Have This Reward!' }),
        new MockElement({
          tagName: 'p',
          children: [
            new MockElement({ tagName: 'span', textContent: '+25m' }),
            new MockElement({ tagName: 'span', textContent: 'watch time to Level 64' }),
          ],
        }),
        new MockElement({ tagName: 'span', textContent: 'EMOTE' }),
        new MockElement({ tagName: 'div', textContent: 'FEELSCOMFYMAN' }),
        new MockElement({
          tagName: 'div',
          attributes: { 'data-testid': 'rarity-dots' },
          children: dots,
        }),
        new MockElement({ tagName: 'p', textContent: 'Daily Reward resets at Nov 29, 01:00 AM' }),
      ],
    });

    const doc = createMockDocument({
      url: 'https://kick.com/xqc',
      children: [profileMenu, rewardsModal],
    });

    const profileSnapshots: unknown[] = [];
    const rewardSnapshots: unknown[] = [];

    const observerCallbacks: Array<() => void> = [];
    const originalMutationObserver = globalThis.MutationObserver;
    globalThis.MutationObserver = class MockMutationObserver {
      constructor(cb: () => void) {
        observerCallbacks.push(cb);
      }
      observe(): void {}
      disconnect(): void {}
    } as unknown as typeof MutationObserver;

    try {
      const stop = startDomObserver(
        doc,
        (snap) => profileSnapshots.push(snap),
        (snap) => rewardSnapshots.push(snap),
      );

      expect(profileSnapshots).toHaveLength(1);
      const parsedProfile = parseDomProfileSnapshot(
        profileSnapshots[0] as Parameters<typeof parseDomProfileSnapshot>[0],
        '2026-11-28T15:00:00.000Z',
      );
      expect(parsedProfile.progress).toMatchObject({
        username: 'nanuk007',
        level: 63,
        percentToNextLevel: 75,
      });
      expect(parsedProfile.streak).toMatchObject({
        currentStreakDays: 90,
        freezeCount: 1,
      });

      expect(rewardSnapshots).toHaveLength(1);
      const parsedReward = parseDomRewardsModalSnapshot(
        rewardSnapshots[0] as Parameters<typeof parseDomRewardsModalSnapshot>[0],
        '2026-11-28T15:00:00.000Z',
      );
      expect(parsedReward.reward).toMatchObject({
        caseType: 'daily',
        caseName: 'Daily Reward',
        itemName: 'FEELSCOMFYMAN',
        itemCategory: 'emote',
        rarity: 'rare',
        isDuplicate: true,
        bonusWatchMinutes: 25,
      });
      expect(parsedReward.streak?.dailyResetAtIso).toBe('2026-11-29T01:00:00.000Z');

      // Repeated mutation without changes stays deduplicated after 300ms throttle window.
      observerCallbacks[0]?.();
      vi.advanceTimersByTime(300);
      expect(profileSnapshots).toHaveLength(1);
      expect(rewardSnapshots).toHaveLength(1);

      // Update modal to Sunset Reward Case and verify throttled update emits once changed.
      rewardsModal.children = [
        new MockElement({ tagName: 'h1', textContent: 'Claim Your Rewards' }),
        new MockElement({ tagName: 'h2', textContent: 'Sunset Reward Case' }),
        new MockElement({
          tagName: 'p',
          textContent: 'Watch any stream for 3 hours to unlock a Sunset Reward Case',
        }),
        new MockElement({
          tagName: 'p',
          textContent: 'Sunset Reward Case resets at Nov 29, 01:00 AM',
        }),
      ];
      observerCallbacks[0]?.();
      vi.advanceTimersByTime(299);
      expect(rewardSnapshots).toHaveLength(1);
      vi.advanceTimersByTime(1);
      expect(rewardSnapshots).toHaveLength(2);

      const parsedSunset = parseDomRewardsModalSnapshot(
        rewardSnapshots[1] as Parameters<typeof parseDomRewardsModalSnapshot>[0],
        '2026-11-28T15:00:00.000Z',
      );
      expect(parsedSunset.reward).toBeUndefined();
      expect(parsedSunset.streak).toMatchObject({
        watchCaseName: 'Sunset Reward Case',
        watchCaseTargetMinutes: 180,
      });

      stop();
    } finally {
      globalThis.MutationObserver = originalMutationObserver;
    }
  });
});

describe('mainWorldTap & isolatedBridge & startPlayerMonitor', () => {
  const originalChrome = (globalThis as { chrome?: unknown }).chrome;

  afterEach(() => {
    vi.useRealTimers();
    (globalThis as { chrome?: unknown }).chrome = originalChrome;
  });

  it('installMainWorldTap strips sensitive keys, leaves Response untouched, and posts KICK_TRACKER_TAP', async () => {
    const rawPayload = {
      authorization: 'Bearer secret-jwt',
      headers: { cookie: 'sid=secret', 'X-CSRF-Token': 'csrf-123' },
      user: {
        username: 'nanuk007',
        email: 'secret@example.com',
        passwordHash: 'pw-hash',
        accessToken: 'tok-999',
        paymentMethods: [{ cardNumber: '4111', billing: 'home' }],
        level: 36,
        progress_xp: 1250,
        xp_to_next_level: 3571,
      },
    };

    const rawResponse = new Response(JSON.stringify(rawPayload), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });

    const fetchMock = vi.fn().mockResolvedValue(rawResponse);
    const postMessageMock = vi.fn();

    const fakeWin = {
      location: { origin: 'https://kick.com', href: 'https://kick.com/xqc' },
      fetch: fetchMock,
      postMessage: postMessageMock,
    } as unknown as Window;

    installMainWorldTap(fakeWin);
    installMainWorldTap(fakeWin); // idempotent second call

    const returned = await fakeWin.fetch('/api/v2/user/progress?token=querysecret');
    expect(returned).toBe(rawResponse);

    await vi.waitFor(() => {
      expect(postMessageMock).toHaveBeenCalledTimes(1);
    });

    const [postedMsg, targetOrigin] = postMessageMock.mock.calls[0];
    expect(targetOrigin).toBe('https://kick.com');
    expect(postedMsg.type).toBe('KICK_TRACKER_TAP');
    expect(postedMsg.kind).toBe('progression');
    expect(postedMsg.endpointPath).toBe('/api/v2/user/progress');

    const serialized = JSON.stringify(postedMsg.payload);
    expect(serialized).not.toContain('secret-jwt');
    expect(serialized).not.toContain('sid=secret');
    expect(serialized).not.toContain('csrf-123');
    expect(serialized).not.toContain('secret@example.com');
    expect(serialized).not.toContain('pw-hash');
    expect(serialized).not.toContain('tok-999');
    expect(serialized).not.toContain('4111');
    expect(serialized).toContain('nanuk007');
    expect(serialized).toContain('1250');

    // Unrelated, non-JSON, and cross-origin payloads must NOT emit postMessage
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ chat_message: 'PogChamp' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    await fakeWin.fetch('/api/v2/chat/messages');

    fetchMock.mockResolvedValueOnce(
      new Response('<html>ok</html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      }),
    );
    await fakeWin.fetch('/api/v2/channels/xqc');

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ level: 10, total_xp: 999 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    await fakeWin.fetch('https://other-origin.example/api/v2/user/progress');

    // Followed channels list -> forwarded as kind: 'channels'
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          channels: [{ slug: 'xqc', livestream: { is_live: true, viewer_count: 5000 } }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    await fakeWin.fetch('/api/v2/channels/followed');

    await vi.waitFor(() => {
      expect(postMessageMock).toHaveBeenCalledTimes(2);
    });
    expect(postMessageMock.mock.calls[1][0].kind).toBe('channels');
    expect(postMessageMock.mock.calls[1][0].endpointPath).toBe('/api/v2/channels/followed');
  });

  it('startIsolatedBridge validates origin/source and forwards TAP_API_PAYLOAD via chrome.runtime.sendMessage', () => {
    const sendMessageMock = vi.fn().mockResolvedValue(undefined);
    (globalThis as { chrome?: unknown }).chrome = {
      runtime: { sendMessage: sendMessageMock },
    };

    const listeners = new Set<(ev: MessageEvent) => void>();
    const fakeWin = {
      addEventListener: (_type: string, fn: (ev: MessageEvent) => void) => listeners.add(fn),
      removeEventListener: (_type: string, fn: (ev: MessageEvent) => void) => listeners.delete(fn),
    } as unknown as Window;

    const stop = startIsolatedBridge(fakeWin);
    const dispatch = (ev: Partial<MessageEvent>) => {
      for (const fn of listeners) fn(ev as MessageEvent);
    };

    // Wrong origin -> ignored
    dispatch({
      source: fakeWin,
      origin: 'https://evil.example',
      data: {
        type: 'KICK_TRACKER_TAP',
        kind: 'progression',
        endpointPath: '/api/v2/me',
        payload: { level: 36, total_xp: 4000 },
        capturedAt: '2026-11-28T15:00:00.000Z',
      },
    });
    expect(sendMessageMock).not.toHaveBeenCalled();

    // Valid source & origin -> forwarded
    dispatch({
      source: fakeWin,
      origin: 'https://kick.com',
      data: {
        type: 'KICK_TRACKER_TAP',
        kind: 'progression',
        endpointPath: '/api/v2/me',
        payload: { level: 36, total_xp: 4000 },
        capturedAt: '2026-11-28T15:00:00.000Z',
      },
    });
    expect(sendMessageMock).toHaveBeenCalledWith({
      type: 'TAP_API_PAYLOAD',
      endpointPath: '/api/v2/me',
      payload: { level: 36, total_xp: 4000 },
      capturedAt: '2026-11-28T15:00:00.000Z',
    });

    stop();
  });

  it('startPlayerMonitor emits 15s heartbeats and handles SOFT_PLAY_RECOVER and TRIGGER_AUTO_CLAIM', async () => {
    vi.useFakeTimers();

    const sentMessages: unknown[] = [];
    const runtimeListeners = new Set<
      (msg: unknown, sender: unknown, sendResponse: (res?: unknown) => void) => void
    >();

    (globalThis as { chrome?: unknown }).chrome = {
      runtime: {
        sendMessage: vi.fn((msg: unknown) => {
          sentMessages.push(msg);
          return Promise.resolve();
        }),
        onMessage: {
          addListener: (fn: (msg: unknown, sender: unknown, sendResponse: (res?: unknown) => void) => void) =>
            runtimeListeners.add(fn),
          removeListener: (fn: (msg: unknown, sender: unknown, sendResponse: (res?: unknown) => void) => void) =>
            runtimeListeners.delete(fn),
        },
      },
    };

    const playMock = vi.fn().mockResolvedValue(undefined);
    const claimBtn = new MockElement({
      tagName: 'button',
      attributes: { 'data-testid': 'claim-reward-button' },
      textContent: 'Claim Reward',
    });

    const doc = createMockDocument({
      url: 'https://kick.com/xqc',
      title: 'xQc - Kick',
      children: [
        new MockElement({
          tagName: 'video',
          paused: true,
          currentTime: 25,
          readyState: 4,
          play: playMock,
        }),
        new MockElement({
          tagName: 'span',
          attributes: { 'data-testid': 'live-indicator' },
          textContent: 'LIVE',
        }),
        new MockElement({
          tagName: 'div',
          attributes: { role: 'dialog', 'aria-modal': 'true' },
          children: [claimBtn],
        }),
      ],
    });

    const stop = startPlayerMonitor(doc);

    // Initial heartbeat + 15s interval heartbeat
    expect(sentMessages.some((m) => (m as { type: string }).type === 'PLAYBACK_HEARTBEAT')).toBe(
      true,
    );
    const countBefore = sentMessages.length;
    await vi.advanceTimersByTimeAsync(15_000);
    expect(sentMessages.length).toBeGreaterThan(countBefore);

    // SOFT_PLAY_RECOVER invokes video.play()
    for (const fn of runtimeListeners) {
      fn({ type: 'SOFT_PLAY_RECOVER' }, {}, vi.fn());
    }
    expect(playMock).toHaveBeenCalledTimes(1);

    // TRIGGER_AUTO_CLAIM waits 15_000-45_000ms, clicks once, and reports AUTO_CLAIM_RESULT
    for (const fn of runtimeListeners) {
      fn({ type: 'TRIGGER_AUTO_CLAIM', cycleKey: '2026-11-28' }, {}, vi.fn());
    }
    expect(claimBtn.clickCount).toBe(0);
    await vi.advanceTimersByTimeAsync(45_000);

    expect(claimBtn.clickCount).toBe(1);
    expect(sentMessages).toContainEqual({
      type: 'AUTO_CLAIM_RESULT',
      attempted: true,
      cycleKey: '2026-11-28',
    });

    stop();
  });

  it('aborts in-flight TRIGGER_AUTO_CLAIM sleep when startPlayerMonitor cleanup runs', async () => {
    vi.useFakeTimers();

    const sentMessages: unknown[] = [];
    const runtimeListeners = new Set<
      (msg: unknown, sender: unknown, sendResponse: (res?: unknown) => void) => void
    >();

    (globalThis as { chrome?: unknown }).chrome = {
      runtime: {
        sendMessage: vi.fn((msg: unknown) => {
          sentMessages.push(msg);
          return Promise.resolve();
        }),
        onMessage: {
          addListener: (fn: (msg: unknown, sender: unknown, sendResponse: (res?: unknown) => void) => void) =>
            runtimeListeners.add(fn),
          removeListener: (fn: (msg: unknown, sender: unknown, sendResponse: (res?: unknown) => void) => void) =>
            runtimeListeners.delete(fn),
        },
      },
    };

    const claimBtn = new MockElement({
      tagName: 'button',
      attributes: { 'data-testid': 'claim-reward-button' },
      textContent: 'Claim Reward',
    });

    const doc = createMockDocument({
      url: 'https://kick.com/xqc',
      title: 'xQc - Kick',
      children: [
        new MockElement({
          tagName: 'div',
          attributes: { role: 'dialog', 'aria-modal': 'true' },
          children: [claimBtn],
        }),
      ],
    });

    const stop = startPlayerMonitor(doc);
    for (const fn of runtimeListeners) {
      fn({ type: 'TRIGGER_AUTO_CLAIM', cycleKey: '2026-11-28' }, {}, vi.fn());
    }
    stop();

    await vi.advanceTimersByTimeAsync(45_000);
    expect(claimBtn.clickCount).toBe(0);
    expect(
      sentMessages.some((m) => (m as { type: string }).type === 'AUTO_CLAIM_RESULT'),
    ).toBe(false);
  });
});

describe('Task 7 hardening regressions (Important 1-5 & Minors)', () => {
  const originalChrome = (globalThis as { chrome?: unknown }).chrome;

  afterEach(() => {
    (globalThis as { chrome?: unknown }).chrome = originalChrome;
  });

  it('Important 1: ignores non-username links (/rewards, /creator-dashboard, etc.) and extracts explicit channel link slug', () => {
    const docWithNavLinks = createMockDocument({
      url: 'https://kick.com/xqc',
      children: [
        new MockElement({
          tagName: 'div',
          attributes: { role: 'menu' },
          children: [
            new MockElement({ tagName: 'a', attributes: { href: '/rewards' }, textContent: 'Rewards' }),
            new MockElement({
              tagName: 'a',
              attributes: { href: '/creator-dashboard' },
              textContent: 'Creator Dashboard',
            }),
            new MockElement({ tagName: 'a', attributes: { href: '/drops' }, textContent: 'Drops' }),
            new MockElement({
              tagName: 'a',
              attributes: { href: '/nanuk007' },
              textContent: 'View Your Channel',
            }),
            new MockElement({ tagName: 'span', textContent: '75% towards Lvl 64' }),
          ],
        }),
      ],
    });

    const snapshot = scrapeDomProfileSnapshot(docWithNavLinks);
    expect(snapshot).toMatchObject({
      username: 'nanuk007',
      progressLine: '75% towards Lvl 64',
    });

    const docWithOnlyNonUsernameLinks = createMockDocument({
      url: 'https://kick.com/xqc',
      children: [
        new MockElement({
          tagName: 'div',
          attributes: { role: 'menu' },
          children: [
            new MockElement({ tagName: 'a', attributes: { href: '/rewards' }, textContent: 'Rewards' }),
            new MockElement({
              tagName: 'a',
              attributes: { href: '/nanuk007' },
              textContent: 'Creator Dashboard',
            }),
            new MockElement({ tagName: 'span', textContent: '75% towards Lvl 64' }),
          ],
        }),
      ],
    });

    expect(scrapeDomProfileSnapshot(docWithOnlyNonUsernameLinks)?.username).toBeNull();
  });

  it('Important 2: does not fall back to doc.body when profile menu is closed', () => {
    const doc = createMockDocument({
      url: 'https://kick.com/xqc',
      children: [
        new MockElement({
          tagName: 'div',
          attributes: { 'data-testid': 'streak-banner' },
          textContent: '99 streak goal',
        }),
        new MockElement({
          tagName: 'div',
          attributes: { 'data-testid': 'freeze-overlay' },
          textContent: '5',
        }),
      ],
    });

    expect(scrapeDomProfileSnapshot(doc)).toBeNull();
  });

  it('Important 3: skips subtree walks via root text gate on unrelated DOM and avoids quadratic child text reads', () => {
    let chatChildReads = 0;
    const chatMessages = Array.from({ length: 500 }, (_, i) => {
      const node = new MockElement({ tagName: 'div', textContent: `chat message ${i}` });
      const rawChildren = node.children;
      Object.defineProperty(node, 'children', {
        get() {
          chatChildReads += 1;
          return rawChildren;
        },
      });
      return node;
    });
    const emptyDoc = createMockDocument({
      url: 'https://kick.com/xqc',
      bodyText: 'chat message 0 chat message 1',
      children: chatMessages,
    });
    // Override body.textContent to avoid triggering child reads in the mock getter itself
    Object.defineProperty(emptyDoc.body, 'textContent', {
      configurable: true,
      get: () => 'Just Chatting active stream without modals',
    });

    expect(scrapeDomProfileSnapshot(emptyDoc)).toBeNull();
    expect(scrapeDomRewardsModalSnapshot(emptyDoc)).toBeNull();
    expect(chatChildReads).toBe(0);

    // Even when a profile signal IS present alongside deep nested wrappers, WeakMap memoization bounds reads linearly.
    let nestedLeafReads = 0;
    const leafSpan = new MockElement({ tagName: 'span', textContent: 'chat text' });
    Object.defineProperty(leafSpan, 'textContent', {
      configurable: true,
      get() {
        nestedLeafReads += 1;
        return 'chat text';
      },
    });
    let nestedNode = leafSpan;
    for (let depth = 0; depth < 25; depth++) {
      nestedNode = new MockElement({ tagName: 'div', children: [nestedNode] });
    }
    const activeDoc = createMockDocument({
      url: 'https://kick.com/xqc',
      children: [
        nestedNode,
        new MockElement({
          tagName: 'div',
          attributes: { role: 'menu' },
          children: [new MockElement({ tagName: 'span', textContent: '75% towards Lvl 64' })],
        }),
      ],
    });

    const profileSnap = scrapeDomProfileSnapshot(activeDoc);
    expect(profileSnap?.progressLine).toBe('75% towards Lvl 64');
    // Pre-gate reads body.textContent once + linear scan reads leaf at most a small constant number of times (<= 3, never 25+).
    expect(nestedLeafReads).toBeLessThanOrEqual(4);
  });

  it('Important 4: scopes Settings trigger to player container and aborts applyEcoLowestQuality on auth/challenge pages', async () => {
    const headerSettingsBtn = new MockElement({
      tagName: 'button',
      attributes: { 'aria-label': 'Settings' },
      textContent: 'Settings',
    });
    const header = new MockElement({ tagName: 'header', children: [headerSettingsBtn] });

    const opt480 = new MockElement({ tagName: 'button', attributes: { role: 'menuitemradio' }, textContent: '480p' });
    const opt160 = new MockElement({ tagName: 'button', attributes: { role: 'menuitemradio' }, textContent: '160p' });
    const playerContainer = new MockElement({
      tagName: 'div',
      attributes: { 'data-testid': 'video-player' },
      children: [new MockElement({ tagName: 'video', paused: false, currentTime: 10, readyState: 4 })],
    });
    const playerSettingsBtn = new MockElement({
      tagName: 'button',
      attributes: { 'aria-label': 'Settings' },
      textContent: 'Settings',
      onClick: () => {
        playerContainer.appendChild(opt480);
        playerContainer.appendChild(opt160);
      },
    });
    playerContainer.appendChild(playerSettingsBtn);

    const doc = createMockDocument({
      url: 'https://kick.com/xqc',
      children: [header, playerContainer],
    });

    const applied = await applyEcoLowestQuality(doc, 0);
    expect(applied).toBe(true);
    expect(headerSettingsBtn.clickCount).toBe(0);
    expect(playerSettingsBtn.clickCount).toBe(1);
    expect(opt160.clickCount).toBe(1);

    const challengedPlayerBtn = new MockElement({
      tagName: 'button',
      attributes: { 'aria-label': 'Video Quality' },
      textContent: 'Quality',
    });
    const challengedDoc = createMockDocument({
      url: 'https://kick.com/login',
      title: 'Just a moment...',
      bodyText: 'Verify you are human',
      children: [challengedPlayerBtn],
    });

    await expect(applyEcoLowestQuality(challengedDoc, 0)).resolves.toBe(false);
    expect(challengedPlayerBtn.clickCount).toBe(0);
  });

  it('Important 5 & Minor 3: ignores live-chat testid and VOD/clip URLs for isLive, and ignores chat challenge keywords when video is mounted', () => {
    const chatContainer = new MockElement({
      tagName: 'div',
      attributes: { 'data-testid': 'live-chat' },
      children: [
        new MockElement({
          tagName: 'span',
          textContent: 'cloudflare just a moment verify you are human',
        }),
      ],
    });

    const vodDoc = createMockDocument({
      url: 'https://kick.com/xqc/videos/12345',
      title: 'xQc VOD - Kick',
      children: [
        new MockElement({ tagName: 'video', paused: false, currentTime: 50, readyState: 4 }),
        new MockElement({
          tagName: 'span',
          attributes: { 'data-testid': 'live-indicator' },
          textContent: 'LIVE',
        }),
        chatContainer,
      ],
    });

    const vodHb = readVideoHeartbeat(vodDoc, 'https://kick.com/xqc/videos/12345');
    expect(vodHb.isLive).toBe(false);
    expect(vodHb.isAuthOrChallengePage).toBe(false);

    const offlineWithLiveChat = createMockDocument({
      url: 'https://kick.com/xqc',
      title: 'xQc - Kick',
      children: [chatContainer],
    });
    expect(readVideoHeartbeat(offlineWithLiveChat, 'https://kick.com/xqc').isLive).toBe(false);

    const liveWithChatChallengeWords = createMockDocument({
      url: 'https://kick.com/xqc',
      title: 'xQc - Kick',
      children: [
        new MockElement({ tagName: 'video', paused: false, currentTime: 120, readyState: 4 }),
        new MockElement({
          tagName: 'span',
          attributes: { 'data-testid': 'live-indicator' },
          textContent: 'LIVE',
        }),
        chatContainer,
      ],
    });
    const liveHb = readVideoHeartbeat(liveWithChatChallengeWords, 'https://kick.com/xqc');
    expect(liveHb.isLive).toBe(true);
    expect(liveHb.isAuthOrChallengePage).toBe(false);
  });

  it('Minor 1: preserves chrome.runtime this-binding, sanitizes bridge payload, and strips __proto__/constructor keys in mainWorldTap', async () => {
    const runtimeObj = {
      marker: 'ok',
      recordedThisMarker: '' as string,
      recordedPayload: null as unknown,
      sendMessage(this: { marker: string; recordedThisMarker: string; recordedPayload: unknown }, msg: unknown) {
        this.recordedThisMarker = this.marker;
        this.recordedPayload = msg;
        return Promise.resolve();
      },
    };
    (globalThis as { chrome?: unknown }).chrome = { runtime: runtimeObj };

    const listeners = new Set<(ev: MessageEvent) => void>();
    const fakeBridgeWin = {
      addEventListener: (_type: string, fn: (ev: MessageEvent) => void) => listeners.add(fn),
      removeEventListener: (_type: string, fn: (ev: MessageEvent) => void) => listeners.delete(fn),
    } as unknown as Window;

    const stopBridge = startIsolatedBridge(fakeBridgeWin);
    for (const fn of listeners) {
      fn({
        source: fakeBridgeWin,
        origin: 'https://kick.com',
        data: {
          type: 'KICK_TRACKER_TAP',
          kind: 'progression',
          endpointPath: '/api/v2/me',
          payload: { level: 36, total_xp: 4000, nestedSecret: 'Bearer abc', email: 'leak@example.com' },
          capturedAt: '2026-11-28T15:00:00.000Z',
        },
      } as unknown as MessageEvent);
    }
    stopBridge();

    expect(runtimeObj.recordedThisMarker).toBe('ok');
    const forwarded = runtimeObj.recordedPayload as { payload: Record<string, unknown> };
    expect(forwarded.payload.email).toBe('[REDACTED]');
    expect(forwarded.payload.nestedSecret).toBe('[REDACTED]');

    // mainWorldTap prototype-pollution key guarding
    const payloadWithProto = JSON.parse(
      '{"level":10,"total_xp":500,"__proto__":{"polluted":true},"constructor":{"bad":1},"prototype":{"bad":2}}',
    );
    const postMessageMock = vi.fn();
    const tapWin = {
      location: { origin: 'https://kick.com', href: 'https://kick.com/xqc' },
      fetch: vi.fn().mockResolvedValue(
        new Response(JSON.stringify(payloadWithProto), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      ),
      postMessage: postMessageMock,
    } as unknown as Window;

    installMainWorldTap(tapWin);
    await tapWin.fetch('/api/v2/user/progress');

    await vi.waitFor(() => {
      expect(postMessageMock).toHaveBeenCalledTimes(1);
    });
    const sanitized = postMessageMock.mock.calls[0][0].payload as Record<string, unknown>;
    expect(Object.prototype.hasOwnProperty.call(sanitized, '__proto__')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(sanitized, 'constructor')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(sanitized, 'prototype')).toBe(false);
  });

  it('Pre-Merge Minor: scrapes space-free concatenated progress spans like <span>75% towards</span><span>Lvl 64</span>', () => {
    const progressWrapper = new MockElement({
      tagName: 'div',
      children: [
        new MockElement({ tagName: 'span', textContent: '75% towards' }),
        new MockElement({ tagName: 'span', textContent: 'Lvl 64' }),
      ],
    });
    Object.defineProperty(progressWrapper, 'textContent', {
      configurable: true,
      get: () => progressWrapper.children.map((c) => c.textContent).join(''),
    });

    const menu = new MockElement({
      tagName: 'div',
      attributes: { role: 'menu' },
      children: [
        new MockElement({ tagName: 'a', attributes: { href: '/nanuk007' }, textContent: 'nanuk007' }),
        progressWrapper,
      ],
    });
    Object.defineProperty(menu, 'textContent', {
      configurable: true,
      get: () => menu.children.map((c) => c.textContent).join(''),
    });

    const doc = createMockDocument({
      url: 'https://kick.com/xqc',
      children: [menu],
    });
    Object.defineProperty(doc.body, 'textContent', {
      configurable: true,
      get: () => menu.textContent,
    });

    expect(doc.body.textContent).toBe('nanuk00775% towardsLvl 64');
    const snap = scrapeDomProfileSnapshot(doc);
    expect(snap).toMatchObject({
      username: 'nanuk007',
      progressLine: '75% towards Lvl 64',
    });
    const parsed = parseDomProfileSnapshot(snap!, '2026-11-28T15:00:00.000Z');
    expect(parsed.progress).toMatchObject({
      username: 'nanuk007',
      level: 63,
      percentToNextLevel: 75,
    });
  });

  it('does not falsely flag auth_blocked for chat login boxes, hidden turnstile frames, or optional login prompts while video is mounted', () => {
    const chatBox = new MockElement({
      tagName: 'div',
      attributes: { 'data-testid': 'chatroom' },
      textContent: 'Log in to your Kick account Sign in to continue',
    });
    const hydratingDoc = createMockDocument({
      url: 'https://kick.com/mikeses',
      title: 'Mikeses Live Stream - Watch Live on KICK',
      children: [
        new MockElement({ tagName: 'div', textContent: 'Mikeses Live' }),
        chatBox,
      ],
    });
    expect(readVideoHeartbeat(hydratingDoc, 'https://kick.com/mikeses').isAuthOrChallengePage).toBe(
      false,
    );

    const video = new MockElement({
      tagName: 'video',
      paused: false,
      currentTime: 25,
      readyState: 4,
    });
    const hiddenChallenge = new MockElement({
      tagName: 'iframe',
      attributes: {
        src: 'https://challenges.cloudflare.com/turnstile/v0/api.js',
        hidden: 'true',
      },
    });
    const loginOverlay = new MockElement({
      tagName: 'div',
      attributes: { role: 'dialog' },
      textContent: 'Log in to your Kick account',
    });
    const mountedDoc = createMockDocument({
      url: 'https://kick.com/mikeses',
      title: 'Mikeses Live Stream - Watch Live on KICK',
      children: [video, hiddenChallenge, loginOverlay],
    });
    expect(readVideoHeartbeat(mountedDoc, 'https://kick.com/mikeses').isAuthOrChallengePage).toBe(
      false,
    );
  });
});
