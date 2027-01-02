import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChatModRequest, ChatModResult } from '../../shared/chatMod.js';
import type { ChannelReward } from '../../shared/chatRewards.js';

const REFRESH_MS = 2 * 60_000;

export interface Rewards {
  rewards: readonly ChannelReward[];
  /** Null when signed out, or when Kick did not say. */
  points: number | null;
  refresh: () => Promise<void>;
}

/** A channel's rewards and this account's points there. */
export function useRewards(
  slug: string | null,
  ask: ((request: ChatModRequest) => Promise<ChatModResult>) | undefined,
  accountId: string,
): Rewards {
  const [state, setState] = useState<{ rewards: ChannelReward[]; points: number | null }>({
    rewards: [],
    points: null,
  });
  /** Goes up when the channel or account changes, so late answers are dropped. */
  const turn = useRef(0);

  const refresh = useCallback(async (): Promise<void> => {
    if (!slug || !ask) return;
    const mine = turn.current;
    const res = await ask({ type: 'rewards' });
    if (mine !== turn.current || !res.ok || !res.rewards) return;
    setState({ rewards: res.rewards, points: res.points ?? null });
  }, [slug, ask]);

  useEffect(() => {
    turn.current += 1;
    setState({ rewards: [], points: null });
    void refresh();
    const timer = setInterval(() => {
      if (!document.hidden) void refresh();
    }, REFRESH_MS);
    return () => {
      turn.current += 1;
      clearInterval(timer);
    };
  }, [refresh, accountId]);

  return { ...state, refresh };
}
