/**
 * Moderation types and pure helpers, shared by the main process (which talks
 * to Kick) and the renderer (buttons, slash commands and the mod log).
 */

import { MAX_REWARD_TEXT, type ChannelReward } from './chatRewards.js';

/** What someone uses the app for; picked in the setup guide. */
export type UserRole = 'watch' | 'mod' | 'stream';
export const USER_ROLES: readonly UserRole[] = ['watch', 'mod', 'stream'];

/** Kick's longest timeout is 7 days. */
export const MAX_TIMEOUT_MINUTES = 10_080;
export const DEFAULT_TIMEOUT_MINUTES: readonly number[] = [1, 10, 60, 1440];
const MAX_TIMEOUT_BUTTONS = 6;

export function normalizeUserRoles(raw: unknown): UserRole[] {
  return Array.isArray(raw) ? USER_ROLES.filter((role) => raw.includes(role)) : [];
}

export function normalizeTimeoutMinutes(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [...DEFAULT_TIMEOUT_MINUTES];
  const valid = raw.filter(
    (n): n is number => Number.isInteger(n) && n >= 1 && n <= MAX_TIMEOUT_MINUTES,
  );
  const unique = [...new Set(valid)].sort((a, b) => a - b).slice(0, MAX_TIMEOUT_BUTTONS);
  return unique.length > 0 ? unique : [...DEFAULT_TIMEOUT_MINUTES];
}

/** Mod tools also cover a streamer's own channel. */
export function wantsModTools(roles: readonly UserRole[]): boolean {
  return roles.includes('mod') || roles.includes('stream');
}

export interface ChatModes {
  /** Seconds between messages, or null when off. */
  slowSeconds: number | null;
  /** Minutes someone has to have followed, or null when off. */
  followersMinutes: number | null;
  subscribersOnly: boolean;
  emotesOnly: boolean;
}

export interface ChatUserInfo {
  id: number | null;
  username: string;
  avatarUrl: string | null;
  createdAt: string | null;
  followingSince: string | null;
  subscribedMonths: number;
  isModerator: boolean;
  isOwner: boolean;
  ban: { permanent: boolean; expiresAt: string | null } | null;
}

export type ChatModRequest =
  | { type: 'access' }
  | { type: 'user'; username: string }
  | { type: 'userMessages'; userId: number }
  | { type: 'ban'; username: string; reason?: string }
  | { type: 'timeout'; username: string; minutes: number; reason?: string }
  | { type: 'unban'; username: string }
  | { type: 'delete'; messageId: string }
  | { type: 'clear' }
  | { type: 'modes'; patch: Partial<ChatModes> }
  /** The channel's rewards and the points this account has there. */
  | { type: 'rewards' }
  | { type: 'claimReward'; rewardId: string; claimId: string; message?: string };

export interface ChatModResult {
  ok: boolean;
  error?: string;
  /** Answer to `access`. */
  canModerate?: boolean;
  user?: ChatUserInfo;
  messages?: Array<{ id: string; at: number; text: string }>;
  rewards?: ChannelReward[];
  /** Null when signed out. */
  points?: number | null;
}

const USERNAME = /^[A-Za-z0-9_-]{1,40}$/;

function cleanReason(value: unknown): { reason?: string } {
  const reason = typeof value === 'string' ? value.trim().slice(0, 100) : '';
  return reason ? { reason } : {};
}

function isWhole(value: unknown, min: number, max: number): value is number {
  return Number.isInteger(value) && (value as number) >= min && (value as number) <= max;
}

/** Rebuild a request from untrusted input, or null when any part is off. */
export function normalizeModRequest(raw: unknown): ChatModRequest | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const input = raw as Record<string, unknown>;
  const username =
    typeof input.username === 'string' && USERNAME.test(input.username) ? input.username : null;
  switch (input.type) {
    case 'access':
    case 'clear':
    case 'rewards':
      return { type: input.type };
    case 'claimReward': {
      const id = /^[0-9A-Za-z-]{1,64}$/;
      if (typeof input.rewardId !== 'string' || !id.test(input.rewardId)) return null;
      if (typeof input.claimId !== 'string' || !/^[0-9A-Z]{26}$/.test(input.claimId)) return null;
      const message =
        typeof input.message === 'string' ? input.message.trim().slice(0, MAX_REWARD_TEXT) : '';
      return {
        type: 'claimReward',
        rewardId: input.rewardId,
        claimId: input.claimId,
        ...(message ? { message } : {}),
      };
    }
    case 'user':
    case 'unban':
      return username ? { type: input.type, username } : null;
    case 'ban':
      return username ? { type: 'ban', username, ...cleanReason(input.reason) } : null;
    case 'timeout':
      return username && isWhole(input.minutes, 1, MAX_TIMEOUT_MINUTES)
        ? { type: 'timeout', username, minutes: input.minutes, ...cleanReason(input.reason) }
        : null;
    case 'userMessages':
      return isWhole(input.userId, 1, Number.MAX_SAFE_INTEGER)
        ? { type: 'userMessages', userId: input.userId }
        : null;
    case 'delete':
      return typeof input.messageId === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(input.messageId)
        ? { type: 'delete', messageId: input.messageId }
        : null;
    case 'modes': {
      if (typeof input.patch !== 'object' || input.patch === null) return null;
      const from = input.patch as Record<string, unknown>;
      const patch: Partial<ChatModes> = {};
      if (from.slowSeconds === null || isWhole(from.slowSeconds, 1, 3600)) {
        patch.slowSeconds = from.slowSeconds;
      }
      if (from.followersMinutes === null || isWhole(from.followersMinutes, 0, 525_600)) {
        patch.followersMinutes = from.followersMinutes;
      }
      if (typeof from.subscribersOnly === 'boolean') patch.subscribersOnly = from.subscribersOnly;
      if (typeof from.emotesOnly === 'boolean') patch.emotesOnly = from.emotesOnly;
      return Object.keys(patch).length > 0 ? { type: 'modes', patch } : null;
    }
    default:
      return null;
  }
}

// ---- Durations ----------------------------------------------------------

/** 90 → "1h 30m", 10080 → "7d". */
export function formatMinutes(minutes: number): string {
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const rest = minutes % 60;
  return (
    [days && `${days}d`, hours && `${hours}h`, rest && `${rest}m`].filter(Boolean).join(' ') || '0m'
  );
}

/** "10" and "10m" → 10, "2h" → 120, "1d" → 1440; null for anything else. */
export function parseMinutes(text: string): number | null {
  const match = /^(\d{1,6})([mhd]?)$/i.exec(text.trim());
  if (!match) return null;
  const unit = { m: 1, h: 60, d: 1440 }[match[2].toLowerCase() || 'm'] ?? 1;
  return Number(match[1]) * unit;
}

// ---- Slash commands -----------------------------------------------------

export type ParsedCommand =
  | { kind: 'request'; request: ChatModRequest }
  | { kind: 'user'; username: string }
  | { kind: 'error'; error: string };

export const CHAT_COMMANDS: ReadonlyArray<{ usage: string; does: string }> = [
  { usage: '/timeout name 10m reason', does: 'Time someone out' },
  { usage: '/ban name reason', does: 'Ban someone' },
  { usage: '/unban name', does: 'Lift a ban or timeout' },
  { usage: '/user name', does: 'Open their card' },
  { usage: '/slow 10', does: 'Slow mode, in seconds' },
  { usage: '/followers 10m', does: 'Followers only' },
  { usage: '/subs', does: 'Subscribers only' },
  { usage: '/emotes', does: 'Emotes only' },
  { usage: '/clear', does: 'Clear the chat' },
];

const modes = (patch: Partial<ChatModes>): ParsedCommand => ({
  kind: 'request',
  request: { type: 'modes', patch },
});

/** Read a slash command, or null when the text is an ordinary message. */
export function parseChatCommand(text: string): ParsedCommand | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith('/')) return null;
  const [head, ...args] = trimmed.slice(1).split(/\s+/);
  const command = head.toLowerCase();
  const name = (args[0] ?? '').replace(/^@/, '');
  const isOff = args[0]?.toLowerCase() === 'off';
  const needsName = (run: () => ParsedCommand): ParsedCommand =>
    USERNAME.test(name) ? run() : { kind: 'error', error: `Add a name: /${command} name` };

  switch (command) {
    case 'ban':
      return needsName(() => ({
        kind: 'request',
        request: { type: 'ban', username: name, ...cleanReason(args.slice(1).join(' ')) },
      }));
    case 'timeout': {
      return needsName(() => {
        const given = args[1] === undefined ? 10 : parseMinutes(args[1]);
        if (given === null || given < 1 || given > MAX_TIMEOUT_MINUTES) {
          return { kind: 'error', error: 'Use a length from 1m to 7d, like /timeout name 10m' };
        }
        return {
          kind: 'request',
          request: {
            type: 'timeout',
            username: name,
            minutes: given,
            ...cleanReason(args.slice(2).join(' ')),
          },
        };
      });
    }
    case 'unban':
    case 'untimeout':
      return needsName(() => ({ kind: 'request', request: { type: 'unban', username: name } }));
    case 'user':
      return needsName(() => ({ kind: 'user', username: name }));
    case 'clear':
      return { kind: 'request', request: { type: 'clear' } };
    case 'slowoff':
      return modes({ slowSeconds: null });
    case 'slow': {
      if (isOff) return modes({ slowSeconds: null });
      const seconds = args[0] === undefined ? 10 : Number(args[0].replace(/s$/i, ''));
      return isWhole(seconds, 1, 3600)
        ? modes({ slowSeconds: seconds })
        : { kind: 'error', error: 'Use seconds from 1 to 3600, like /slow 10' };
    }
    case 'followersoff':
      return modes({ followersMinutes: null });
    case 'followers': {
      if (isOff) return modes({ followersMinutes: null });
      const minutes = args[0] === undefined ? 0 : parseMinutes(args[0]);
      return isWhole(minutes, 0, 525_600)
        ? modes({ followersMinutes: minutes })
        : { kind: 'error', error: 'Use a length like /followers 10m' };
    }
    case 'subs':
    case 'subscribers':
      return modes({ subscribersOnly: !isOff });
    case 'subsoff':
    case 'subscribersoff':
      return modes({ subscribersOnly: false });
    case 'emotes':
    case 'emoteonly':
      return modes({ emotesOnly: !isOff });
    case 'emotesoff':
    case 'emoteonlyoff':
      return modes({ emotesOnly: false });
    default:
      return { kind: 'error', error: `Unknown command /${command}` };
  }
}

// ---- Mod log ------------------------------------------------------------

export interface ModLogEntry {
  id: string;
  at: number;
  action: 'ban' | 'timeout' | 'unban' | 'delete' | 'clear' | 'mode';
  /** Who did it; null when Kick does not say. */
  by: string | null;
  target?: string;
  /** Timeout length, the deleted text, or the mode that changed. */
  detail?: string;
}

/** Mod log lines for a change of chat modes. */
export function describeModeChanges(before: ChatModes, after: ChatModes): string[] {
  const changes: string[] = [];
  if (before.slowSeconds !== after.slowSeconds) {
    changes.push(
      after.slowSeconds === null ? 'Slow mode off' : `Slow mode on, ${after.slowSeconds}s`,
    );
  }
  if (before.followersMinutes !== after.followersMinutes) {
    changes.push(
      after.followersMinutes === null
        ? 'Followers only off'
        : after.followersMinutes > 0
          ? `Followers only on, ${formatMinutes(after.followersMinutes)}`
          : 'Followers only on',
    );
  }
  if (before.subscribersOnly !== after.subscribersOnly) {
    changes.push(`Subscribers only ${after.subscribersOnly ? 'on' : 'off'}`);
  }
  if (before.emotesOnly !== after.emotesOnly) {
    changes.push(`Emotes only ${after.emotesOnly ? 'on' : 'off'}`);
  }
  return changes;
}
