import { describe, expect, it, vi } from 'vitest';
import {
  createStreamAllyAlerts,
  parseOpenClaims,
  STREAMALLY_DELAYS,
} from '../src/main/streamAllyBadges.js';

const NOW = Date.parse('2026-12-28T18:00:00Z');

function claimList(closesAt: string) {
  return {
    result: [{ id: 'c1', name: 'Goal', closesAt, badge: { id: 'b1', name: 'Diamond' }, variant: null }],
  };
}

function setup(live: boolean | null) {
  const page = { refresh: vi.fn(async () => {}), close: vi.fn() };
  const notify = vi.fn(async (_key: string, _title: string, _message: string) => {});
  const alerts = createStreamAllyAlerts({
    isStreamerLive: async () => live,
    page,
    notify,
    onChange: () => {},
    now: () => NOW,
  });
  return { alerts, page, notify };
}

describe('parseOpenClaims', () => {
  it('keeps claims that are still open and names them by badge', () => {
    const open = parseOpenClaims(claimList('2026-12-28T18:10:00Z'), NOW);
    expect(open).toEqual([{ id: 'c1', badgeName: 'Diamond', closesAt: '2026-12-28T18:10:00Z' }]);
    expect(parseOpenClaims(claimList('2026-12-28T17:59:00Z'), NOW)).toEqual([]);
    expect(parseOpenClaims({ result: [] }, NOW)).toEqual([]);
    expect(parseOpenClaims(null, NOW)).toEqual([]);
  });
});

describe('createStreamAllyAlerts', () => {
  it('opens the badge page only while Haiset is live', async () => {
    const offline = setup(false);
    expect(await offline.alerts.tick(true)).toBe(STREAMALLY_DELAYS.offline);
    expect(offline.page.refresh).not.toHaveBeenCalled();
    expect(offline.page.close).toHaveBeenCalled();

    const live = setup(true);
    expect(await live.alerts.tick(true)).toBe(STREAMALLY_DELAYS.live);
    expect(live.page.refresh).toHaveBeenCalledTimes(1);

    const off = setup(true);
    expect(await off.alerts.tick(false)).toBe(STREAMALLY_DELAYS.off);
    expect(off.page.refresh).not.toHaveBeenCalled();
  });

  it('alerts once per open badge and never claims', async () => {
    const { alerts, notify } = setup(true);
    await alerts.handleClaimList(claimList('2026-12-28T18:12:00Z'));
    await alerts.handleClaimList(claimList('2026-12-28T18:12:00Z'));
    expect(notify).toHaveBeenCalledTimes(1);
    const [, title, message] = notify.mock.calls[0]!;
    expect(title).toBe('StreamAlly badge is open now');
    expect(message).toContain('Diamond');
    expect(message).toContain('about 12 min');
    const status = alerts.getStatus();
    expect(status.openClaims).toHaveLength(1);
    expect(status.log).toHaveLength(1);
  });

  it('clears the open list when the page shows no open badge', async () => {
    const { alerts, notify } = setup(true);
    await alerts.handleClaimList({ result: [] });
    expect(notify).not.toHaveBeenCalled();
    expect(alerts.getStatus().openClaims).toEqual([]);
  });
});
