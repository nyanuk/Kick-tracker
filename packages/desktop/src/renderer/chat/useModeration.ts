import { useCallback, useEffect, useState } from 'react';
import type { ChatModRequest, ChatModResult } from '../../shared/chatMod.js';
import { getKickDesktopApi } from '../desktopView.js';

export interface Moderation {
  /** Kick says this account may moderate the channel. */
  canModerate: boolean;
  ask: (request: ChatModRequest) => Promise<ChatModResult>;
}

/** Moderation of one channel, as the account the dashboard is showing. */
export function useModeration(slug: string | null, wanted: boolean, accountId: string): Moderation {
  const [canModerate, setCanModerate] = useState(false);

  const ask = useCallback(
    async (request: ChatModRequest): Promise<ChatModResult> => {
      const api = getKickDesktopApi();
      if (!slug || !api) return { ok: false, error: 'Chat is not available' };
      try {
        return await api.moderateChat(slug, request);
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'That did not work' };
      }
    },
    [slug],
  );

  useEffect(() => {
    setCanModerate(false);
    if (!slug || !wanted) return undefined;
    let gone = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const check = async (): Promise<void> => {
      const res = await ask({ type: 'access' });
      if (gone) return;
      if (res.ok) setCanModerate(res.canModerate === true);
      // No answer is not a no: ask again rather than hiding the tools for good.
      else timer = setTimeout(() => void check(), 30_000);
    };
    void check();
    return () => {
      gone = true;
      if (timer) clearTimeout(timer);
    };
  }, [slug, wanted, accountId, ask]);

  return { canModerate, ask };
}
