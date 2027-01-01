import { useEffect, useState } from 'react';
import { applyChatUpdate, createChatState, type ChatState } from '../../shared/chat.js';
import { getKickDesktopApi } from '../desktopView.js';

/** Follow a channel's chat for as long as the caller stays mounted. */
export function useLiveChat(slug: string | null): ChatState {
  const [state, setState] = useState<ChatState>(() => createChatState(slug));

  useEffect(() => {
    setState(createChatState(slug));
    const api = getKickDesktopApi();
    if (!slug || !api) return undefined;
    // Listen first, so nothing sent right after opening is missed.
    const unsubscribe = api.subscribeChat((update) =>
      setState((current) => applyChatUpdate(current, update)),
    );
    void api.openChat(slug);
    return () => {
      unsubscribe();
      void api.openChat(null);
    };
  }, [slug]);

  return state;
}
