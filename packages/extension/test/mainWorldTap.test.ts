import { describe, expect, it, vi } from 'vitest';
import { classifyTapPayload, installMainWorldTap } from '../src/content/mainWorldTap.js';

describe('mainWorldTap', () => {
  it('recognizes web.kick.com gamification and rewards endpoints', () => {
    expect(classifyTapPayload({ data: { level: 10 } }, '/v1/gamification/user/level')).toBe(
      'progression',
    );
    expect(classifyTapPayload({ data: [] }, '/v1/gamification/challenges')).toBe('rewards');
    expect(classifyTapPayload({ data: { rewards: [] } }, '/v2/rewards')).toBe('rewards');
    expect(classifyTapPayload([], '/api/v1/gamification/collectibles')).toBe('rewards');
    expect(classifyTapPayload({ data: [] }, '/api/v1/rewards')).toBe('rewards');
  });

  it('forwards web.kick.com JSON responses while stripping sensitive keys', async () => {
    const posted: unknown[] = [];
    const fakeResponse = {
      ok: true,
      url: 'https://web.kick.com/api/v1/gamification/user/level',
      headers: {
        get: (name: string) => (name.toLowerCase() === 'content-type' ? 'application/json' : null),
      },
      clone: () => ({
        json: async () => ({
          data: {
            level: 22,
            progress_xp: 400,
            xp_to_next_level: 600,
            session_token: 'secret-token',
          },
        }),
      }),
    } as unknown as Response;

    const fakeWin = {
      location: { origin: 'https://kick.com', href: 'https://kick.com/x' },
      fetch: vi.fn(async () => fakeResponse),
      postMessage: (msg: unknown) => {
        posted.push(msg);
      },
    } as unknown as Window;

    installMainWorldTap(fakeWin);
    await fakeWin.fetch('https://web.kick.com/api/v1/gamification/user/level');
    await new Promise((r) => setTimeout(r, 10));

    expect(posted).toHaveLength(1);
    const payload = (posted[0] as { payload: { data: Record<string, unknown> } }).payload;
    expect(payload.data.level).toBe(22);
    expect(payload.data.session_token).toBeUndefined();
  });
});
