import { describe, expect, it, vi } from 'vitest';
import {
  createDefaultDesktopConfig,
  type DesktopConfig,
} from '../src/shared/desktopConfig.js';
import {
  CHAT_SUPPRESSION_CSS,
  installResourceFilter,
  shouldBlockWorkerRequest,
} from '../src/main/resourceFilter.js';

function makeResourceSaverConfig(overrides: Partial<DesktopConfig> = {}): DesktopConfig {
  return {
    ...createDefaultDesktopConfig(),
    resourceSaverEnabled: true,
    ...overrides,
  };
}

describe('CHAT_SUPPRESSION_CSS', () => {
  it('collapses chat, sidebar, and recommended panels without hiding <video> or player controls', () => {
    expect(typeof CHAT_SUPPRESSION_CSS).toBe('string');
    expect(CHAT_SUPPRESSION_CSS.trim().length).toBeGreaterThan(0);
    expect(CHAT_SUPPRESSION_CSS).toContain('display: none');
    expect(CHAT_SUPPRESSION_CSS).toMatch(/chat/i);
    expect(CHAT_SUPPRESSION_CSS).toMatch(/sidebar/i);
    expect(CHAT_SUPPRESSION_CSS).toMatch(/recommended/i);

    // Must never target <video> or player controls directly
    expect(CHAT_SUPPRESSION_CSS).not.toMatch(/(?:^|[,\s{])video(?:[\s,{.#\[]|$)/im);
    expect(CHAT_SUPPRESSION_CSS).not.toMatch(/player-controls/i);
  });
});

describe('shouldBlockWorkerRequest', () => {
  const saverConfig = makeResourceSaverConfig();

  describe('when Kick window is hidden and resourceSaverEnabled is true', () => {
    it('blocks image and font resourceTypes', () => {
      expect(
        shouldBlockWorkerRequest('https://kick.com/assets/avatar', 'image', saverConfig, false),
      ).toBe(true);
      expect(
        shouldBlockWorkerRequest('https://files.kick.com/avatar', 'image', saverConfig, false),
      ).toBe(true);
      expect(
        shouldBlockWorkerRequest('https://kick.com/assets/inter', 'font', saverConfig, false),
      ).toBe(true);
      expect(
        shouldBlockWorkerRequest('https://fonts.gstatic.com/s/inter/v12/file', 'font', saverConfig, false),
      ).toBe(true);
    });

    it('blocks cosmetic asset extensions (.png, .gif, .webp, .jpg, .svg, .ico, .woff, .woff2, .ttf)', () => {
      const cosmeticUrls = [
        'https://kick.com/images/badge.png',
        'https://kick.com/images/emote.gif?size=3',
        'https://files.kick.com/images/banner.webp',
        'https://files.kick.com/images/thumb.jpg',
        'https://kick.com/assets/logo.svg',
        'https://kick.com/favicon.ico',
        'https://kick.com/fonts/font.woff',
        'https://kick.com/fonts/font.woff2',
        'https://kick.com/fonts/font.ttf',
      ];

      for (const url of cosmeticUrls) {
        expect(shouldBlockWorkerRequest(url, 'other', saverConfig, false), url).toBe(true);
      }
    });

    it('blocks third-party emote, analytics, and ad CDNs', () => {
      const blockedCdnUrls: Array<[string, string]> = [
        ['https://cdn.7tv.app/emote/01F6/4x.webp', 'image'],
        ['https://7tv.app/v3/gql', 'xhr'],
        ['https://cdn.betterttv.net/emote/5f1b01/3x', 'image'],
        ['https://api.betterttv.net/3/cached/users/kick/123', 'xhr'],
        ['https://cdn.frankerfacez.com/emote/123/4', 'image'],
        ['https://www.google-analytics.com/analytics.js', 'script'],
        ['https://www.googletagmanager.com/gtag/js?id=G-TEST', 'script'],
        ['https://o12345.ingest.sentry.io/api/1/envelope/', 'xhr'],
        ['https://stats.g.doubleclick.net/r/collect', 'xhr'],
        ['https://sb.scorecardresearch.com/b?c1=2', 'image'],
      ];

      for (const [url, resourceType] of blockedCdnUrls) {
        expect(shouldBlockWorkerRequest(url, resourceType, saverConfig, false), url).toBe(true);
      }
    });

    it('strictly ALLOWS Kick core HTML, JS, CSS, API, and WebSocket requests', () => {
      const allowedCoreRequests: Array<[string, string]> = [
        ['https://kick.com/', 'mainFrame'],
        ['https://kick.com/xqc', 'mainFrame'],
        ['https://kick.com/api/v2/channels/xqc', 'xhr'],
        ['https://kick.com/api/v1/user', 'fetch'],
        ['https://kick.com/assets/app.js', 'script'],
        ['https://kick.com/assets/app.css', 'stylesheet'],
        ['wss://ws-us2.pusher.com/app/eb1d5f283081a78b932c?protocol=7', 'webSocket'],
        ['ws://ws-us2.pusher.com/app/test', 'webSocket'],
      ];

      for (const [url, resourceType] of allowedCoreRequests) {
        expect(shouldBlockWorkerRequest(url, resourceType, saverConfig, false), url).toBe(false);
      }
    });

    it('strictly ALLOWS HLS video manifests, segments, and playback CDNs', () => {
      const allowedMediaRequests: Array<[string, string]> = [
        ['https://stream.live-video.net/live/index.m3u8', 'xhr'],
        ['https://stream.live-video.net/live/index.m3u8?token=abc', 'fetch'],
        ['https://playback.live-video.net/seg-1.ts', 'xhr'],
        ['https://cdn.example.net/stream/segment-42.m4s', 'xhr'],
        ['https://cdn.example.net/stream/init.mp4', 'media'],
        ['https://cdn.example.net/stream/audio.aac', 'xhr'],
        ['https://cdn.example.net/stream/captions.vtt', 'xhr'],
        ['https://edge.ivs.rocks/v1/channel/media.m3u8', 'xhr'],
        ['https://playback.live-video.net/api/telemetry', 'xhr'],
      ];

      for (const [url, resourceType] of allowedMediaRequests) {
        expect(shouldBlockWorkerRequest(url, resourceType, saverConfig, false), url).toBe(false);
      }
    });

    it('strictly ALLOWS Cloudflare, hCaptcha, and reCAPTCHA assets even when resourceType is image or URL ends in .png', () => {
      const authChallengeRequests: Array<[string, string]> = [
        ['https://challenges.cloudflare.com/turnstile/v0/api.js', 'script'],
        ['https://challenges.cloudflare.com/cdn-cgi/challenge-platform/logo.png', 'image'],
        ['https://kick.com/cdn-cgi/challenge-platform/h/b/pixel.png', 'image'],
        ['https://hcaptcha.com/1/api.js', 'script'],
        ['https://imgs.hcaptcha.com/challenge/tile.png', 'image'],
        ['https://www.google.com/recaptcha/api.js', 'script'],
        ['https://www.google.com/recaptcha/api2/payload?c=abc', 'image'],
        ['https://www.gstatic.com/recaptcha/releases/123/recaptcha__en.js', 'script'],
        ['https://www.gstatic.com/recaptcha/api2/logo_48.png', 'image'],
      ];

      for (const [url, resourceType] of authChallengeRequests) {
        expect(shouldBlockWorkerRequest(url, resourceType, saverConfig, false), url).toBe(false);
      }
    });

    it('does not treat spoofed auth subdomains on untrusted hosts as allowlisted', () => {
      expect(
        shouldBlockWorkerRequest(
          'https://challenges.cloudflare.com.evil.example/tracker.png',
          'image',
          saverConfig,
          false,
        ),
      ).toBe(true);
    });
  });

  describe('when Kick window is visible OR resourceSaverEnabled is false', () => {
    const sampleUrls: Array<[string, string]> = [
      ['https://cdn.7tv.app/emote/01F6/4x.webp', 'image'],
      ['https://www.google-analytics.com/analytics.js', 'script'],
      ['https://kick.com/images/badge.png', 'image'],
      ['https://kick.com/fonts/font.woff2', 'font'],
      ['https://o123.ingest.sentry.io/api/1/envelope/', 'xhr'],
    ];

    it('bypasses ALL blocking when isKickWindowVisible is true', () => {
      for (const [url, resourceType] of sampleUrls) {
        expect(shouldBlockWorkerRequest(url, resourceType, saverConfig, true), url).toBe(false);
      }
    });

    it('bypasses ALL blocking when config.resourceSaverEnabled is false', () => {
      const disabledConfig = makeResourceSaverConfig({ resourceSaverEnabled: false });
      for (const [url, resourceType] of sampleUrls) {
        expect(shouldBlockWorkerRequest(url, resourceType, disabledConfig, false), url).toBe(false);
      }
    });
  });

  describe('invalid or malformed URLs', () => {
    it('fails open (returns false and never throws)', () => {
      const malformed = ['', 'not-a-valid-url', '://missing-scheme', 'http://[invalid'];
      for (const url of malformed) {
        expect(() => shouldBlockWorkerRequest(url, 'image', saverConfig, false)).not.toThrow();
        expect(shouldBlockWorkerRequest(url, 'image', saverConfig, false)).toBe(false);
      }
    });
  });
});

describe('installResourceFilter', () => {
  it('registers onBeforeRequest and invokes callback({ cancel: true/false }) dynamically from getState()', () => {
    let registeredListener:
      | ((
          details: { url: string; resourceType: string },
          callback: (response: { cancel?: boolean }) => void,
        ) => void)
      | null = null;

    const mockSession = {
      webRequest: {
        onBeforeRequest: vi.fn((listener) => {
          registeredListener = listener;
        }),
      },
    };

    let state = {
      config: makeResourceSaverConfig({ resourceSaverEnabled: true }),
      isKickWindowVisible: false,
    };

    installResourceFilter(mockSession, () => state);

    expect(mockSession.webRequest.onBeforeRequest).toHaveBeenCalledTimes(1);
    expect(registeredListener).not.toBeNull();

    const cbBlocked = vi.fn();
    registeredListener!(
      { url: 'https://cdn.7tv.app/emote/1/4x.webp', resourceType: 'image' },
      cbBlocked,
    );
    expect(cbBlocked).toHaveBeenCalledWith({ cancel: true });

    const cbAllowed = vi.fn();
    registeredListener!(
      { url: 'https://stream.live-video.net/live/index.m3u8', resourceType: 'xhr' },
      cbAllowed,
    );
    expect(cbAllowed).toHaveBeenCalledWith({ cancel: false });

    // Flipping visibility to true dynamically pauses blocking without re-installing
    state = { ...state, isKickWindowVisible: true };
    const cbVisible = vi.fn();
    registeredListener!(
      { url: 'https://cdn.7tv.app/emote/1/4x.webp', resourceType: 'image' },
      cbVisible,
    );
    expect(cbVisible).toHaveBeenCalledWith({ cancel: false });
  });

  it('fails open with cancel: false if getState throws unexpectedly', () => {
    let registeredListener:
      | ((
          details: { url: string; resourceType: string },
          callback: (response: { cancel?: boolean }) => void,
        ) => void)
      | null = null;

    const mockSession = {
      webRequest: {
        onBeforeRequest: vi.fn((listener) => {
          registeredListener = listener;
        }),
      },
    };

    installResourceFilter(mockSession, () => {
      throw new Error('state unavailable');
    });

    const cb = vi.fn();
    registeredListener!(
      { url: 'https://cdn.7tv.app/emote/1/4x.webp', resourceType: 'image' },
      cb,
    );
    expect(cb).toHaveBeenCalledWith({ cancel: false });
  });
});
