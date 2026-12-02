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
  applyTwitchPlayerPreferences,
  createBonusClickThrottle,
  findTwitchBonusClaimButton,
  findTwitchMatureAcceptButton,
  getTwitchStorageSafe,
  TWITCH_BONUS_CLICK_COOLDOWN_MS,
  TWITCH_BONUS_SELECTORS,
} from '../src/preload/twitchPreload.js';

interface FakeEl {
  label: string;
  disabled?: boolean;
  attrs?: Record<string, string>;
  closest(selector: string): FakeEl | null;
  getAttribute(name: string): string | null;
}

function el(label: string, opts: { disabled?: boolean; attrs?: Record<string, string> } = {}): FakeEl {
  const self: FakeEl = {
    label,
    disabled: opts.disabled,
    attrs: opts.attrs,
    closest: () => self,
    getAttribute: (name) => opts.attrs?.[name] ?? null,
  };
  return self;
}

function fakeDoc(bySelector: Record<string, FakeEl[]>) {
  return {
    querySelectorAll: (selector: string) => bySelector[selector] ?? [],
  } as unknown as Pick<Document, 'querySelectorAll'>;
}

const SUMMARY_SELECTOR = '[data-test-selector="community-points-summary"] button[aria-label*="Bonus" i]';

describe('findTwitchBonusClaimButton', () => {
  it('also checks the community-points-summary Bonus button', () => {
    expect(TWITCH_BONUS_SELECTORS).toContain(SUMMARY_SELECTOR);
    const chest = el('summary-chest');
    const found = findTwitchBonusClaimButton(fakeDoc({ [SUMMARY_SELECTOR]: [chest] }));
    expect(found).toBe(chest);
  });

  it('skips disabled controls and returns null when nothing is claimable', () => {
    const disabled = el('disabled', { disabled: true });
    const ariaDisabled = el('aria', { attrs: { 'aria-disabled': 'true' } });
    expect(findTwitchBonusClaimButton(fakeDoc({ [SUMMARY_SELECTOR]: [disabled, ariaDisabled] }))).toBeNull();
    expect(findTwitchBonusClaimButton(fakeDoc({}))).toBeNull();
  });

  it('prefers the classic Claim Bonus button when present', () => {
    const classic = el('classic');
    const summary = el('summary');
    const found = findTwitchBonusClaimButton(
      fakeDoc({ '[aria-label="Claim Bonus"]': [classic], [SUMMARY_SELECTOR]: [summary] }),
    );
    expect(found).toBe(classic);
  });
});

describe('createBonusClickThrottle', () => {
  it('allows one click per cooldown window', () => {
    let clock = 1_000_000;
    const throttle = createBonusClickThrottle(TWITCH_BONUS_CLICK_COOLDOWN_MS, () => clock);
    expect(throttle.tryAcquire()).toBe(true);
    expect(throttle.tryAcquire()).toBe(false);
    clock += TWITCH_BONUS_CLICK_COOLDOWN_MS - 1;
    expect(throttle.tryAcquire()).toBe(false);
    clock += 1;
    expect(throttle.tryAcquire()).toBe(true);
  });

  it('never allows a cooldown shorter than 10 seconds', () => {
    let clock = 0;
    const throttle = createBonusClickThrottle(1_000, () => clock);
    expect(TWITCH_BONUS_CLICK_COOLDOWN_MS).toBeGreaterThanOrEqual(10_000);
    expect(throttle.tryAcquire()).toBe(true);
    clock += 9_999;
    expect(throttle.tryAcquire()).toBe(false);
    clock += 1;
    expect(throttle.tryAcquire()).toBe(true);
  });
});

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => {
      data.set(k, v);
    },
    removeItem: (k: string) => {
      data.delete(k);
    },
  };
}

describe('applyTwitchPlayerPreferences', () => {
  it('forces 160p30 while eco mode is on and stores the mute pref', () => {
    const s = memoryStorage();
    applyTwitchPlayerPreferences(s, { muted: true, ecoMode160p: true });
    expect(s.data.get('video-quality')).toBe(JSON.stringify({ default: '160p30' }));
    expect(s.data.get('video-muted')).toBe(JSON.stringify({ default: true }));
  });

  it('removes only its own 160p value when eco mode is turned off', () => {
    const eco = memoryStorage({ 'video-quality': JSON.stringify({ default: '160p30' }) });
    applyTwitchPlayerPreferences(eco, { muted: false, ecoMode160p: false });
    expect(eco.data.has('video-quality')).toBe(false);

    const userChoice = memoryStorage({ 'video-quality': JSON.stringify({ default: 'chunked' }) });
    applyTwitchPlayerPreferences(userChoice, { muted: false, ecoMode160p: false });
    expect(userChoice.data.get('video-quality')).toBe(JSON.stringify({ default: 'chunked' }));
  });

  it('survives storage that throws and missing storage', () => {
    const throwing = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };
    expect(() => applyTwitchPlayerPreferences(throwing, { muted: true, ecoMode160p: true })).not.toThrow();
    expect(() => applyTwitchPlayerPreferences(null, { muted: true, ecoMode160p: true })).not.toThrow();
  });

  it('still writes the quality pref when the mute write fails', () => {
    const s = memoryStorage();
    const flaky = {
      ...s,
      setItem: (k: string, v: string) => {
        if (k === 'video-muted') throw new Error('nope');
        s.setItem(k, v);
      },
    };
    applyTwitchPlayerPreferences(flaky, { muted: true, ecoMode160p: true });
    expect(s.data.get('video-quality')).toBe(JSON.stringify({ default: '160p30' }));
  });
});

describe('getTwitchStorageSafe', () => {
  it('returns null when localStorage access throws', () => {
    const denied = {
      get localStorage(): Storage {
        throw new Error('SecurityError');
      },
    };
    expect(getTwitchStorageSafe(denied)).toBeNull();
    const storage = memoryStorage() as unknown as Storage;
    expect(getTwitchStorageSafe({ localStorage: storage })).toBe(storage);
  });
});

describe('findTwitchMatureAcceptButton', () => {
  it('finds Twitch mature content Start Watching button by data-a-target or label', () => {
    const btn = { disabled: false, getAttribute: () => null, textContent: 'Start Watching', closest: () => null };
    const doc = {
      querySelectorAll: (sel: string) =>
        sel === '[data-a-target="player-overlay-mature-accept"]' ? [btn] : [],
    };
    expect(findTwitchMatureAcceptButton(doc as unknown as Document)).toBe(btn);

    const textDoc = {
      querySelectorAll: (sel: string) => (sel === 'button' ? [btn] : []),
    };
    expect(findTwitchMatureAcceptButton(textDoc as unknown as Document)).toBe(btn);
  });
});
