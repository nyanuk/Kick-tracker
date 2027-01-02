import type {
  ChatModes,
  ChatModRequest,
  ChatModResult,
  ChatUserInfo,
} from '../shared/chatMod.js';

import { parseRewards } from '../shared/chatRewards.js';

/**
 * Chat moderation and rewards as the signed-in account, with the same requests kick.com's
 * own chat makes. Kick decides what the account may do; a refusal comes back
 * as an error to show.
 */
const KICK_API = 'https://kick.com/api/v2';
const WEB_API = 'https://web.kick.com/api/v1';
const TIMEOUT_MS = 8_000;

type Json = Record<string, unknown>;

function asRecord(value: unknown): Json | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Json)
    : null;
}

const text = (value: unknown): string | null =>
  typeof value === 'string' && value !== '' ? value : null;

/** Read chat modes from Kick's settings payload. */
export function parseChatModes(raw: unknown): ChatModes | null {
  const data = asRecord(raw);
  const slow = asRecord(data?.slow_mode);
  const followers = asRecord(data?.followers_only_mode);
  if (!data || !slow || !followers) return null;
  const seconds = (mode: Json): number =>
    typeof mode.duration_seconds === 'number' ? mode.duration_seconds : 0;
  return {
    slowSeconds: slow.enabled === true ? seconds(slow) : null,
    followersMinutes: followers.enabled === true ? Math.floor(seconds(followers) / 60) : null,
    subscribersOnly: asRecord(data.subscribers_only_mode)?.enabled === true,
    emotesOnly: asRecord(data.emotes_only_mode)?.enabled === true,
  };
}

function modesBody(patch: Partial<ChatModes>): Json {
  return {
    ...(patch.slowSeconds === undefined
      ? {}
      : {
          slow_mode:
            patch.slowSeconds === null
              ? { enabled: false }
              : { enabled: true, duration_seconds: patch.slowSeconds },
        }),
    ...(patch.followersMinutes === undefined
      ? {}
      : {
          followers_only_mode:
            patch.followersMinutes === null
              ? { enabled: false }
              : // Kick's own chat sends 1 second for "any follower".
                { enabled: true, duration_seconds: patch.followersMinutes * 60 || 1 },
        }),
    ...(patch.subscribersOnly === undefined
      ? {}
      : { subscribers_only_mode: { enabled: patch.subscribersOnly } }),
    ...(patch.emotesOnly === undefined ? {} : { emotes_only_mode: { enabled: patch.emotesOnly } }),
  };
}

function parseUser(data: Json): ChatUserInfo | null {
  const username = text(data.username);
  if (!username) return null;
  const ban = asRecord(data.banned);
  const avatar = text(data.profile_pic);
  return {
    id: typeof data.id === 'number' ? data.id : null,
    username,
    avatarUrl:
      avatar && /^https:\/\/([a-z0-9-]+\.)*kick\.com\//i.test(avatar) ? avatar : null,
    createdAt: text(data.created_at),
    followingSince: text(data.following_since),
    subscribedMonths: typeof data.subscribed_for === 'number' ? data.subscribed_for : 0,
    isModerator: data.is_moderator === true,
    isOwner: data.is_channel_owner === true,
    ban: ban ? { permanent: ban.permanent === true, expiresAt: text(ban.expires_at) } : null,
  };
}

export async function moderateKickChat(options: {
  slug: string;
  request: ChatModRequest;
  sessionToken: string | null;
  fetchFn: typeof fetch;
}): Promise<ChatModResult> {
  const { slug, request, sessionToken, fetchFn } = options;
  const channel = `${KICK_API}/channels/${encodeURIComponent(slug)}`;

  const call = async (
    method: string,
    url: string,
    body?: unknown,
  ): Promise<{ status: number; data: Json | null }> => {
    try {
      const res = await fetchFn(url, {
        method,
        credentials: 'include',
        headers: {
          Accept: 'application/json',
          'x-app-platform': 'web',
          ...(sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {}),
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      return { status: res.status, data: asRecord(await res.json().catch(() => null)) };
    } catch {
      return { status: 0, data: null };
    }
  };

  const outcome = ({ status, data }: { status: number; data: Json | null }): ChatModResult => {
    const refused = asRecord(data?.status);
    if (status >= 200 && status < 300 && refused?.error !== true) return { ok: true };
    if (status === 0) return { ok: false, error: 'Kick did not answer, try again' };
    if (status === 401) return { ok: false, error: 'Your Kick sign-in has expired, sign in again' };
    if (status === 403) return { ok: false, error: 'Kick says you are not allowed to do that here' };
    if (status === 404) return { ok: false, error: 'Kick could not find that user or message' };
    if (status === 429) return { ok: false, error: 'Too many actions at once, wait a moment' };
    const message = text(refused?.message) ?? text(data?.message) ?? 'Kick refused';
    return { ok: false, error: `${message} (HTTP ${status})` };
  };

  const channelIds = async (): Promise<{ id: number; chatroomId: number | null } | null> => {
    const { data } = await call('GET', channel);
    const chatroomId = asRecord(data?.chatroom)?.id;
    return typeof data?.id === 'number'
      ? { id: data.id, chatroomId: typeof chatroomId === 'number' ? chatroomId : null }
      : null;
  };
  const noChannel: ChatModResult = { ok: false, error: 'Could not load the channel, try again' };

  // A user card is public; everything else needs the account.
  if (request.type === 'user') {
    const answer = await call('GET', `${channel}/users/${encodeURIComponent(request.username)}`);
    const user = answer.data ? parseUser(answer.data) : null;
    if (user) return { ok: true, user };
    const failed = outcome(answer);
    return failed.ok ? { ok: false, error: 'Kick sent no details for that user' } : failed;
  }
  if (request.type === 'rewards') {
    const [list, balance] = await Promise.all([
      call('GET', `${channel}/rewards`),
      sessionToken ? call('GET', `${channel}/points`) : null,
    ]);
    const result = outcome(list);
    if (!result.ok) return result;
    const points = asRecord(balance?.data?.data)?.points;
    return {
      ok: true,
      rewards: parseRewards(list.data),
      points: typeof points === 'number' ? points : null,
    };
  }
  if (!sessionToken) {
    return request.type === 'access'
      ? { ok: true, canModerate: false }
      : { ok: false, error: 'Sign in to Kick in the app first' };
  }

  switch (request.type) {
    case 'access': {
      const answer = await call('GET', `${channel}/me`);
      const result = outcome(answer);
      if (!result.ok) return result;
      const me = answer.data;
      return {
        ok: true,
        canModerate:
          me?.is_moderator === true || me?.is_broadcaster === true || me?.is_super_admin === true,
      };
    }
    case 'userMessages': {
      const ids = await channelIds();
      if (!ids) return noChannel;
      const answer = await call(
        'GET',
        `${KICK_API}/channels/${ids.id}/users/${request.userId}/messages`,
      );
      const result = outcome(answer);
      if (!result.ok) return result;
      const list = asRecord(answer.data?.data)?.messages;
      return {
        ok: true,
        messages: (Array.isArray(list) ? list : []).flatMap((item) => {
          const message = asRecord(item);
          const at = Date.parse(text(message?.created_at) ?? '');
          return message && typeof message.id === 'string' && Number.isFinite(at)
            ? [{ id: message.id, at, text: text(message.content) ?? '' }]
            : [];
        }),
      };
    }
    case 'ban':
    case 'timeout':
      return outcome(
        await call('POST', `${channel}/bans`, {
          banned_username: request.username,
          permanent: request.type === 'ban',
          ...(request.type === 'timeout' ? { duration: request.minutes } : {}),
          ...(request.reason ? { reason: request.reason } : {}),
        }),
      );
    case 'unban':
      return outcome(
        await call('DELETE', `${channel}/bans/${encodeURIComponent(request.username)}`),
      );
    case 'claimReward': {
      const answer = await call(
        'POST',
        `${channel}/rewards/${encodeURIComponent(request.rewardId)}/redeem`,
        {
          transaction_id: request.claimId,
          ...(request.message ? { message: request.message } : {}),
        },
      );
      // Kick gives no reason with this one.
      if (answer.status === 400) {
        return {
          ok: false,
          error: 'Kick refused this claim. Check your points, or try again when it is available',
        };
      }
      if (answer.status === 404) return { ok: false, error: 'This reward is gone' };
      return outcome(answer);
    }
    case 'clear':
      return outcome(await call('POST', `${channel}/chat-commands`, { command: 'clear' }));
    case 'delete': {
      const ids = await channelIds();
      if (!ids) return noChannel;
      const message = encodeURIComponent(request.messageId);
      const answer = await call('DELETE', `${WEB_API}/channels/${ids.id}/chat/messages/${message}`);
      // kick.com is still moving to the address above and uses both.
      if ((answer.status === 404 || answer.status === 405) && ids.chatroomId !== null) {
        return outcome(
          await call('DELETE', `${KICK_API}/chatrooms/${ids.chatroomId}/messages/${message}`),
        );
      }
      return outcome(answer);
    }
    case 'modes': {
      const ids = await channelIds();
      if (!ids) return noChannel;
      return outcome(
        await call(
          'PATCH',
          `${WEB_API}/channels/${ids.id}/chat/settings`,
          modesBody(request.patch),
        ),
      );
    }
  }
}
