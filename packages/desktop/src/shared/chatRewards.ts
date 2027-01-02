/** Channel point rewards: what a viewer can claim with the points they earned. */

export interface ChannelReward {
  id: string;
  title: string;
  description: string;
  cost: number;
  /** The colour the streamer gave it, `#rrggbb`. */
  color: string | null;
  /** Shown, but the streamer is not taking it right now. */
  paused: boolean;
  /** It needs a message, such as who to time out. */
  needsText: boolean;
  /** What to write, in the streamer's words. */
  prompt: string;
}

export const MAX_REWARD_TEXT = 500;

type Json = Record<string, unknown>;
const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

export function hexColor(value: unknown): string | null {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value : null;
}

/** Read Kick's reward list, cheapest first, without the switched-off ones. */
export function parseRewards(payload: unknown): ChannelReward[] {
  const list = (payload as { data?: unknown } | null)?.data;
  if (!Array.isArray(list)) return [];
  return list
    .filter((item): item is Json => typeof item === 'object' && item !== null)
    .flatMap((raw) =>
      raw.is_enabled === true &&
      typeof raw.id === 'string' &&
      typeof raw.cost === 'number' &&
      text(raw.title)
        ? [
            {
              id: raw.id,
              title: text(raw.title),
              description: text(raw.description),
              cost: raw.cost,
              color: hexColor(raw.background_color),
              paused: raw.is_paused === true,
              needsText: raw.is_user_input_required === true,
              prompt: text(raw.prompt),
            },
          ]
        : [],
    )
    .sort((a, b) => a.cost - b.cost);
}

const ULID_CHARS = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/**
 * Kick wants a ULID with every claim. Asking again with the same one cannot
 * spend the points twice.
 */
export function newClaimId(nowMs: number = Date.now()): string {
  let time = '';
  for (let i = 0, left = nowMs; i < 10; i += 1) {
    time = ULID_CHARS[left % 32] + time;
    left = Math.floor(left / 32);
  }
  const random = crypto.getRandomValues(new Uint8Array(16));
  return time + [...random].map((byte) => ULID_CHARS[byte % 32]).join('');
}
