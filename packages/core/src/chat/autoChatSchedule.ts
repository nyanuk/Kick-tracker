import type { AutoChatSchedule, AutoChatTimeWindow } from '../storage/schema.js';

/** Monday first, as the week is shown in the app. Values are `Date#getDay()`. */
export const AUTO_CHAT_WEEK_DAYS = [1, 2, 3, 4, 5, 6, 0] as const;
export const AUTO_CHAT_DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

const MAX_WINDOWS = 20;
const MINUTES_PER_DAY = 24 * 60;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function createDefaultAutoChatSchedule(): AutoChatSchedule {
  return { windows: [], blackouts: [], startDate: null, endDate: null };
}

function normalizeMinute(raw: unknown, fallback: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  return Math.min(MINUTES_PER_DAY - 1, Math.max(0, Math.round(raw)));
}

function normalizeWindows(raw: unknown): AutoChatTimeWindow[] {
  if (!Array.isArray(raw)) return [];
  const out: AutoChatTimeWindow[] = [];
  for (const item of raw.slice(0, MAX_WINDOWS)) {
    if (typeof item !== 'object' || item === null) continue;
    const value = item as Partial<AutoChatTimeWindow>;
    const days = Array.isArray(value.days)
      ? [...new Set(value.days.filter((d): d is number => Number.isInteger(d) && d >= 0 && d <= 6))]
      : [];
    out.push({
      days: AUTO_CHAT_WEEK_DAYS.filter((d) => days.includes(d)),
      startMinute: normalizeMinute(value.startMinute, 18 * 60),
      endMinute: normalizeMinute(value.endMinute, 23 * 60),
    });
  }
  return out;
}

function normalizeDate(raw: unknown): string | null {
  return typeof raw === 'string' && DATE_RE.test(raw) && !Number.isNaN(Date.parse(raw))
    ? raw
    : null;
}

export function normalizeAutoChatSchedule(raw: unknown): AutoChatSchedule {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return createDefaultAutoChatSchedule();
  }
  const value = raw as Partial<AutoChatSchedule>;
  return {
    windows: normalizeWindows(value.windows),
    blackouts: normalizeWindows(value.blackouts),
    startDate: normalizeDate(value.startDate),
    endDate: normalizeDate(value.endDate),
  };
}

/** "18:30" for 1110. */
export function formatMinuteOfDay(minute: number): string {
  const h = Math.floor(minute / 60);
  const m = minute % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** 1110 for "18:30", or null for anything else. */
export function parseMinuteOfDay(text: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(text.trim());
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  return h < 24 && m < 60 ? h * 60 + m : null;
}

/**
 * Whether a weekly window covers this moment. A window whose end is not after
 * its start runs past midnight into the next day (00:00–00:00 is all day).
 */
export function isInTimeWindow(window: AutoChatTimeWindow, day: number, minute: number): boolean {
  const { startMinute: start, endMinute: end, days } = window;
  if (start < end) {
    return days.includes(day) && minute >= start && minute < end;
  }
  return (days.includes(day) && minute >= start) || (days.includes((day + 6) % 7) && minute < end);
}

/** Weekly part of the schedule only: "never" times win over "only at" times. */
export function isWeeklyTimeAllowed(
  schedule: AutoChatSchedule,
  day: number,
  minute: number,
): boolean {
  if (schedule.blackouts.some((w) => isInTimeWindow(w, day, minute))) return false;
  return schedule.windows.length === 0 || schedule.windows.some((w) => isInTimeWindow(w, day, minute));
}

function localDateKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

function isAllowedAt(schedule: AutoChatSchedule, ms: number): boolean {
  const date = new Date(ms);
  const key = localDateKey(date);
  if (schedule.startDate && key < schedule.startDate) return false;
  if (schedule.endDate && key > schedule.endDate) return false;
  return isWeeklyTimeAllowed(schedule, date.getDay(), date.getHours() * 60 + date.getMinutes());
}

/** First moment after `nowMs` when sending is allowed, looking up to 8 days past the start date. */
function findNextOpening(schedule: AutoChatSchedule, nowMs: number): number | null {
  const now = new Date(nowMs);
  let from = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (schedule.startDate && schedule.startDate > localDateKey(now)) {
    const [y, m, d] = schedule.startDate.split('-').map(Number);
    from = new Date(y, m - 1, d);
  }
  const boundaries = new Set<number>([0]);
  for (const w of [...schedule.windows, ...schedule.blackouts]) {
    boundaries.add(w.startMinute);
    boundaries.add(w.endMinute);
  }
  const sorted = [...boundaries].sort((a, b) => a - b);
  for (let offset = 0; offset <= 8; offset += 1) {
    for (const minute of sorted) {
      const at = new Date(from.getFullYear(), from.getMonth(), from.getDate() + offset, 0, minute).getTime();
      if (at > nowMs && isAllowedAt(schedule, at)) return at;
    }
  }
  return null;
}

export type AutoChatScheduleCheck =
  | { open: true }
  | { open: false; reason: string; opensAtMs: number | null };

/** Whether the schedule lets a message go out right now, and if not, why and when it may. */
export function checkAutoChatSchedule(
  schedule: AutoChatSchedule,
  nowMs: number,
): AutoChatScheduleCheck {
  if (isAllowedAt(schedule, nowMs)) return { open: true };
  const now = new Date(nowMs);
  const today = localDateKey(now);
  if (schedule.endDate && today > schedule.endDate) {
    return { open: false, reason: 'the end date has passed', opensAtMs: null };
  }
  const opensAtMs = findNextOpening(schedule, nowMs);
  if (schedule.startDate && today < schedule.startDate) {
    return { open: false, reason: 'the start date has not come yet', opensAtMs };
  }
  const minute = now.getHours() * 60 + now.getMinutes();
  const blocked = schedule.blackouts.some((w) => isInTimeWindow(w, now.getDay(), minute));
  return {
    open: false,
    reason: blocked ? 'inside a "never send" time' : 'outside your send times',
    opensAtMs,
  };
}

/** "18:00", "tomorrow 18:00", "Fri 18:00" or "24 Dec 18:00", relative to now. */
export function formatAutoChatMoment(ms: number, nowMs: number): string {
  const at = new Date(ms);
  const now = new Date(nowMs);
  const time = formatMinuteOfDay(at.getHours() * 60 + at.getMinutes());
  const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((dayStart(at) - dayStart(now)) / (MINUTES_PER_DAY * 60_000));
  if (days === 0) return time;
  if (days === 1) return `tomorrow ${time}`;
  if (days > 1 && days < 7) return `${AUTO_CHAT_DAY_NAMES[at.getDay()]} ${time}`;
  const month = at.toLocaleString('en-GB', { month: 'short' });
  return `${at.getDate()} ${month} ${time}`;
}
