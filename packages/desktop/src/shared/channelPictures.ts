/** What the channel list needs to show a channel's face and its live picture. */
export interface ChannelPicture {
  displayName: string | null;
  avatarUrl: string | null;
  /** Numeric channel id; the live picture is addressed by it. */
  channelId: number | null;
}

/** Slugs asked for in one go; anything past this waits for the next request. */
export const MAX_PICTURE_BATCH = 40;

/**
 * Kick redraws the picture once a minute. The minute goes after a # so the image
 * reloads without reaching Kick, which refuses any extra parameter.
 */
const LIVE_PICTURE_MS = 60_000;

export function livePictureUrl(channelId: number, nowMs: number): string {
  const minute = Math.floor(nowMs / LIVE_PICTURE_MS);
  return `https://web.kick.com/api/v1/channels/${channelId}/thumbnail.jpeg?height=360#${minute}`;
}

/** Only Kick's own picture hosts are ever put in an <img>. */
export function safeKickImageUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    const kick = url.hostname === 'kick.com' || url.hostname.endsWith('.kick.com');
    return url.protocol === 'https:' && kick ? url.href : null;
  } catch {
    return null;
  }
}

export function parseChannelPicture(payload: unknown): ChannelPicture | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const channel = payload as { id?: unknown; user?: unknown };
  const user = (typeof channel.user === 'object' && channel.user !== null ? channel.user : {}) as {
    username?: unknown;
    profile_pic?: unknown;
    profilepic?: unknown;
  };
  return {
    displayName: typeof user.username === 'string' ? user.username : null,
    avatarUrl: safeKickImageUrl(user.profile_pic ?? user.profilepic),
    channelId:
      typeof channel.id === 'number' && Number.isSafeInteger(channel.id) && channel.id > 0
        ? channel.id
        : null,
  };
}
