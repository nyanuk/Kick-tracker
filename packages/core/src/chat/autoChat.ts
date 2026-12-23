import type {
  AutoChatConfig,
  AutoChatCopycatConfig,
  AutoChatLogEntry,
  AutoChatRuntime,
  AutoChatSession,
  AutoChatSource,
  AutoChatState,
} from '../storage/schema.js';
import {
  checkAutoChatSchedule,
  createDefaultAutoChatSchedule,
  formatAutoChatMoment,
  normalizeAutoChatSchedule,
} from './autoChatSchedule.js';
import {
  MAX_AUTO_CHAT_MENTIONS,
  markAutoChatMentionsAnswered,
  normalizeAutoChatMention,
} from './autoChatMentions.js';
import type { AutoChatMention } from '../storage/schema.js';

const MAX_AUTO_CHAT_LOG_ENTRIES = 50;
const MAX_AUTO_CHAT_MESSAGE_LENGTH = 200;
const MAX_AUTO_CHAT_MESSAGES = 30;
const MIN_AUTO_CHAT_GAP_SECONDS = 20;
const MIN_AUTO_CHAT_INTERVAL_MINUTES = 1;

/**
 * Substrings that are never copied from chat. Copying links, invites, mentions
 * or moderation bait is the fastest way to get the account timed out.
 */
const DEFAULT_COPYCAT_BLOCKLIST = [
  'http',
  'www.',
  '.com',
  '.gg',
  'discord',
  'giveaway',
  'free',
  'drop code',
  'sub to',
  'follow me',
];

export function createDefaultAutoChatConfig(): AutoChatConfig {
  return {
    enabled: false,
    channels: [],
    messages: [],
    order: 'in_order',
    intervalMinutes: 10,
    jitterSeconds: 45,
    maxPerSession: 5,
    minGapSeconds: 45,
    startDelaySeconds: 60,
    liveOnly: true,
    schedule: createDefaultAutoChatSchedule(),
    pausedUntilIso: null,
    copycat: {
      enabled: false,
      minDistinctSenders: 4,
      windowSeconds: 45,
      delaySeconds: 12,
      maxLength: 40,
      maxPerSession: 2,
      blocklist: [...DEFAULT_COPYCAT_BLOCKLIST],
    },
  };
}

export function createDefaultAutoChatRuntime(): AutoChatRuntime {
  return {
    sessions: {},
    lastSentAtIso: null,
    lastSentText: null,
    nextRotationIndex: 0,
    log: [],
    mentions: [],
  };
}

export function createDefaultAutoChatState(): AutoChatState {
  return {
    config: createDefaultAutoChatConfig(),
    runtime: createDefaultAutoChatRuntime(),
  };
}

/** Per-channel, per-local-day key; auto-chat caps are scoped to it. */
export function autoChatSessionKey(channelSlug: string | null, nowMs: number): string | null {
  if (!channelSlug) {
    return null;
  }
  const now = new Date(nowMs);
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${channelSlug.toLowerCase()}|${year}-${month}-${day}`;
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, Math.round(value)));
}

function cleanLine(raw: unknown): string {
  if (typeof raw !== 'string') {
    return '';
  }
  return raw.replace(/\s+/g, ' ').trim().slice(0, MAX_AUTO_CHAT_MESSAGE_LENGTH);
}

function normalizeSlugList(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const slug = item.trim().toLowerCase();
    if (slug) seen.add(slug);
  }
  return [...seen];
}

function normalizeMessages(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const lines = raw.map(cleanLine).filter((line) => line !== '');
  return [...new Set(lines)].slice(0, MAX_AUTO_CHAT_MESSAGES);
}

/** Split the settings textarea into messages, one per line. */
export function parseAutoChatLines(rawText: string): string[] {
  return normalizeMessages(rawText.split(/\r?\n/));
}

function normalizeCopycat(raw: unknown): AutoChatCopycatConfig {
  const defaults = createDefaultAutoChatConfig().copycat;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return defaults;
  }
  const value = raw as Partial<AutoChatCopycatConfig>;
  const blocklist = Array.isArray(value.blocklist)
    ? value.blocklist
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim().toLowerCase())
        .filter((item) => item !== '')
        .slice(0, 50)
    : defaults.blocklist;
  return {
    enabled: value.enabled === true,
    minDistinctSenders: clampInt(value.minDistinctSenders, 2, 50, defaults.minDistinctSenders),
    windowSeconds: clampInt(value.windowSeconds, 5, 600, defaults.windowSeconds),
    delaySeconds: clampInt(value.delaySeconds, 0, 600, defaults.delaySeconds),
    maxLength: clampInt(value.maxLength, 1, MAX_AUTO_CHAT_MESSAGE_LENGTH, defaults.maxLength),
    maxPerSession: clampInt(value.maxPerSession, 0, 50, defaults.maxPerSession),
    blocklist,
  };
}

/** Coerce an untrusted auto-chat config block; every knob is clamped. */
export function normalizeAutoChatConfig(raw: unknown): AutoChatConfig {
  const defaults = createDefaultAutoChatConfig();
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return defaults;
  }
  const value = raw as Partial<AutoChatConfig>;
  return {
    enabled: value.enabled === true,
    channels: normalizeSlugList(value.channels),
    messages: normalizeMessages(value.messages),
    order: value.order === 'shuffle' ? 'shuffle' : 'in_order',
    intervalMinutes: clampInt(
      value.intervalMinutes,
      MIN_AUTO_CHAT_INTERVAL_MINUTES,
      720,
      defaults.intervalMinutes,
    ),
    jitterSeconds: clampInt(value.jitterSeconds, 0, 600, defaults.jitterSeconds),
    maxPerSession: clampInt(value.maxPerSession, 0, 100, defaults.maxPerSession),
    minGapSeconds: clampInt(
      value.minGapSeconds,
      MIN_AUTO_CHAT_GAP_SECONDS,
      3600,
      defaults.minGapSeconds,
    ),
    startDelaySeconds: clampInt(value.startDelaySeconds, 0, 3600, defaults.startDelaySeconds),
    liveOnly: value.liveOnly !== false,
    schedule: normalizeAutoChatSchedule(value.schedule),
    pausedUntilIso:
      typeof value.pausedUntilIso === 'string' && !Number.isNaN(Date.parse(value.pausedUntilIso))
        ? value.pausedUntilIso
        : null,
    copycat: normalizeCopycat(value.copycat),
  };
}

function normalizeLogEntry(raw: unknown): AutoChatLogEntry | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null;
  }
  const value = raw as Partial<AutoChatLogEntry>;
  const text = cleanLine(value.text);
  if (typeof value.at !== 'string' || value.at.trim() === '' || !text) {
    return null;
  }
  return {
    at: value.at,
    channelSlug: typeof value.channelSlug === 'string' ? value.channelSlug : null,
    text,
    source: value.source === 'copycat' || value.source === 'reply' ? value.source : 'scheduled',
  };
}

const SESSION_KEY_RE = /^[a-z0-9_-]{1,64}\|\d{4}-\d{2}-\d{2}$/;

function normalizeSessions(raw: unknown): Record<string, AutoChatSession> {
  const out: Record<string, AutoChatSession> = {};
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return out;
  }
  for (const [key, item] of Object.entries(raw)) {
    if (!SESSION_KEY_RE.test(key) || typeof item !== 'object' || item === null) continue;
    const value = item as Partial<AutoChatSession>;
    if (typeof value.lastSentAtIso !== 'string') continue;
    out[key] = {
      sent: clampInt(value.sent, 0, 10_000, 0),
      copied: clampInt(value.copied, 0, 10_000, 0),
      lastSentAtIso: value.lastSentAtIso,
    };
  }
  return out;
}

/** Coerce an untrusted auto-chat runtime block; counters floor at 0. */
export function normalizeAutoChatRuntime(raw: unknown): AutoChatRuntime {
  const defaults = createDefaultAutoChatRuntime();
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return defaults;
  }
  const value = raw as Partial<AutoChatRuntime>;
  const log = Array.isArray(value.log)
    ? value.log
        .map(normalizeLogEntry)
        .filter((item): item is AutoChatLogEntry => item !== null)
        .slice(-MAX_AUTO_CHAT_LOG_ENTRIES)
    : [];
  return {
    sessions: normalizeSessions(value.sessions),
    lastSentAtIso:
      typeof value.lastSentAtIso === 'string' && value.lastSentAtIso.trim() !== ''
        ? value.lastSentAtIso
        : null,
    lastSentText: cleanLine(value.lastSentText) || null,
    nextRotationIndex: clampInt(value.nextRotationIndex, 0, 10_000, 0),
    log,
    mentions: Array.isArray(value.mentions)
      ? value.mentions
          .map(normalizeAutoChatMention)
          .filter((item): item is AutoChatMention => item !== null)
          .slice(-MAX_AUTO_CHAT_MENTIONS)
      : [],
  };
}

export function normalizeAutoChatState(raw: unknown): AutoChatState {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return createDefaultAutoChatState();
  }
  const value = raw as Partial<AutoChatState>;
  return {
    config: normalizeAutoChatConfig(value.config),
    runtime: normalizeAutoChatRuntime(value.runtime),
  };
}

/** Stable 32-bit string hash, used for deterministic jitter. */
function hashString(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** One observed chat line. */
export interface ChatObservation {
  at: number;
  sender: string;
  text: string;
}

const EMOTE_TOKEN_RE = /\[emote:\d+:([^\]\s]*)\]/g;

/** Replace Kick's `[emote:123:KEKW]` tokens with the emote name a viewer sees. */
function visibleChatText(text: string): string {
  return text.replace(EMOTE_TOKEN_RE, ' $1 ').replace(/\s+/g, ' ').trim();
}

/**
 * Fold a chat line down to a comparison key: case, punctuation, stretched
 * letters and back-to-back repeats are ignored, so "LETSGOOOO!!" matches
 * "letsgooo" and a row of three KEKW emotes matches a single one.
 */
export function normalizeChatText(text: string): string {
  const words = visibleChatText(text)
    .toLowerCase()
    .replace(/(.)\1{2,}/g, '$1$1')
    .replace(/[!?.,;:~*_"'()]+/g, '')
    .split(/\s+/)
    .filter((word) => word !== '');
  return words.filter((word, i) => word !== words[i - 1]).join(' ');
}

/** Reject lines that must never be echoed back into chat. */
export function isCopyableChatText(text: string, copycat: AutoChatCopycatConfig): boolean {
  const visible = visibleChatText(text);
  if (
    visible === '' ||
    visible.length > copycat.maxLength ||
    text.trim().length > MAX_AUTO_CHAT_MESSAGE_LENGTH
  ) {
    return false;
  }
  if (/^[!/.]/.test(visible)) {
    return false; // chat command or bot trigger
  }
  if (/[@#]|https?:\/\//i.test(visible)) {
    return false; // mentions, channel refs, links
  }
  const lowered = visible.toLowerCase();
  return !copycat.blocklist.some((needle) => needle !== '' && lowered.includes(needle));
}

export interface RepeatedChatMessage {
  text: string;
  normalized: string;
  senders: number;
  occurrences: number;
}

/**
 * Find the line that the most distinct users repeated inside the copycat
 * window, ignoring anything posted more recently than `delaySeconds` so the
 * echo lands after the train rather than inside it.
 */
export function findRepeatedChatMessage(
  observations: ChatObservation[],
  nowMs: number,
  copycat: AutoChatCopycatConfig,
): RepeatedChatMessage | null {
  const newestAllowed = nowMs - copycat.delaySeconds * 1000;
  const oldestAllowed = newestAllowed - copycat.windowSeconds * 1000;

  const groups = new Map<
    string,
    { senders: Set<string>; occurrences: number; text: string; textCount: Map<string, number> }
  >();

  for (const observation of observations) {
    if (observation.at > newestAllowed || observation.at < oldestAllowed) continue;
    const text = observation.text.replace(/\s+/g, ' ').trim();
    if (!isCopyableChatText(text, copycat)) continue;
    const normalized = normalizeChatText(text);
    if (normalized === '') continue;

    const group = groups.get(normalized) ?? {
      senders: new Set<string>(),
      occurrences: 0,
      text,
      textCount: new Map<string, number>(),
    };
    const sender = observation.sender.trim().toLowerCase();
    if (sender !== '') group.senders.add(sender);
    group.occurrences += 1;
    group.textCount.set(text, (group.textCount.get(text) ?? 0) + 1);
    groups.set(normalized, group);
  }

  let best: RepeatedChatMessage | null = null;
  for (const [normalized, group] of groups) {
    if (group.senders.size < copycat.minDistinctSenders) continue;
    let popularText = group.text;
    let popularCount = -1;
    for (const [text, count] of group.textCount) {
      if (count > popularCount || (count === popularCount && text.length < popularText.length)) {
        popularText = text;
        popularCount = count;
      }
    }
    const candidate: RepeatedChatMessage = {
      text: popularText,
      normalized,
      senders: group.senders.size,
      occurrences: group.occurrences,
    };
    if (
      !best ||
      candidate.senders > best.senders ||
      (candidate.senders === best.senders && candidate.occurrences > best.occurrences)
    ) {
      best = candidate;
    }
  }
  return best;
}

export interface AutoChatPlanInput {
  config: AutoChatConfig;
  runtime: AutoChatRuntime;
  nowMs: number;
  channelSlug: string | null;
  sessionKey: string | null;
  /** When auto-chat started on this channel, used for the read-first delay. */
  sessionStartedAtMs: number;
  observations: ChatObservation[];
  /** Lines Kick refused to post (normalized), skipped instead of retried. */
  refusedLines?: ReadonlySet<string>;
}

export type AutoChatPlan =
  | { action: 'idle'; reason: string }
  | { action: 'send'; source: 'scheduled' | 'copycat'; text: string; reason: string };

function recentlySentNormalized(runtime: AutoChatRuntime, nowMs: number, lookbackMs: number): Set<string> {
  const out = new Set<string>();
  for (const entry of runtime.log) {
    const at = Date.parse(entry.at);
    if (Number.isNaN(at) || nowMs - at > lookbackMs) continue;
    out.add(normalizeChatText(entry.text));
  }
  if (runtime.lastSentText) {
    out.add(normalizeChatText(runtime.lastSentText));
  }
  return out;
}

/**
 * Decide whether to post a chat line right now. Pure: the caller supplies the
 * clock, the observed chat and the persisted runtime, and reports back with
 * `recordAutoChatSend` once a line actually went through.
 */
export function planAutoChatSend(input: AutoChatPlanInput): AutoChatPlan {
  const { config, nowMs, sessionKey, channelSlug } = input;

  if (!config.enabled) {
    return { action: 'idle', reason: 'Auto-chat is off.' };
  }
  if (!sessionKey || !channelSlug) {
    return { action: 'idle', reason: 'no channel.' };
  }
  if (config.channels.length > 0 && !config.channels.includes(channelSlug.toLowerCase())) {
    return { action: 'idle', reason: 'not in the channel list.' };
  }

  const pausedUntilMs = config.pausedUntilIso ? Date.parse(config.pausedUntilIso) : Number.NaN;
  if (nowMs < pausedUntilMs) {
    return { action: 'idle', reason: `paused until ${formatAutoChatMoment(pausedUntilMs, nowMs)}.` };
  }
  const schedule = checkAutoChatSchedule(config.schedule, nowMs);
  if (!schedule.open) {
    const next = schedule.opensAtMs ? `, next ${formatAutoChatMoment(schedule.opensAtMs, nowMs)}` : '';
    return { action: 'idle', reason: `${schedule.reason}${next}.` };
  }

  const { runtime } = input;
  const session = runtime.sessions[sessionKey];
  const firstAtMs = input.sessionStartedAtMs + config.startDelaySeconds * 1000;
  if (nowMs < firstAtMs) {
    return { action: 'idle', reason: `starting ${inMinutes(firstAtMs - nowMs)}.` };
  }

  const lastSentAtMs = runtime.lastSentAtIso ? Date.parse(runtime.lastSentAtIso) : Number.NaN;
  const hasLastSent = !Number.isNaN(lastSentAtMs);
  if (hasLastSent && nowMs - lastSentAtMs < config.minGapSeconds * 1000) {
    return { action: 'idle', reason: 'short pause after the last message.' };
  }

  if (config.copycat.enabled && (session?.copied ?? 0) < config.copycat.maxPerSession) {
    const alreadySent = recentlySentNormalized(runtime, nowMs, 30 * 60 * 1000);
    const repeated = findRepeatedChatMessage(input.observations, nowMs, config.copycat);
    if (
      repeated &&
      !alreadySent.has(repeated.normalized) &&
      !input.refusedLines?.has(repeated.normalized)
    ) {
      return {
        action: 'send',
        source: 'copycat',
        text: repeated.text,
        reason: `${repeated.senders} chatters repeated this line.`,
      };
    }
  }

  const pool = config.messages;
  if (pool.length === 0) {
    return { action: 'idle', reason: 'no scheduled messages written.' };
  }
  const sent = session?.sent ?? 0;
  if (sent >= config.maxPerSession) {
    return { action: 'idle', reason: 'daily limit reached.' };
  }

  // The interval is per channel; only the minimum gap above is global.
  const lastHereMs = session ? Date.parse(session.lastSentAtIso) : Number.NaN;
  if (!Number.isNaN(lastHereMs)) {
    const jitterMs =
      config.jitterSeconds > 0
        ? hashString(`${sessionKey}:${sent}`) % (config.jitterSeconds * 1000)
        : 0;
    const dueAtMs = lastHereMs + config.intervalMinutes * 60_000 + jitterMs;
    if (nowMs < dueAtMs) {
      return { action: 'idle', reason: `next message ${inMinutes(dueAtMs - nowMs)}.` };
    }
  }

  const next = nextScheduledLine({ config, runtime }, input.refusedLines);
  return next
    ? { action: 'send', source: 'scheduled', text: next, reason: 'scheduled message is due.' }
    : { action: 'idle', reason: 'no scheduled messages written.' };
}

function inMinutes(ms: number): string {
  return `in about ${Math.max(1, Math.ceil(ms / 60_000))} min`;
}

/**
 * The next line in the rotation (or a random one when shuffled), or null when
 * none is written. Skips a line identical to the previous send, because chats
 * often reject duplicates, and any line Kick already refused.
 */
export function nextScheduledLine(
  { config, runtime }: AutoChatState,
  refusedLines?: ReadonlySet<string>,
): string | null {
  const pool = refusedLines?.size
    ? config.messages.filter((line) => !refusedLines.has(normalizeChatText(line)))
    : config.messages;
  if (pool.length === 0) return null;
  const lastText = runtime.lastSentText ? normalizeChatText(runtime.lastSentText) : null;
  if (config.order === 'shuffle') {
    const fresh = pool.filter((line) => normalizeChatText(line) !== lastText);
    const choices = fresh.length > 0 ? fresh : pool;
    return choices[hashString(`${runtime.lastSentAtIso}|${runtime.log.length}`) % choices.length];
  }
  // The rotation index points into the full list; start at the first allowed line from there.
  const all = config.messages;
  const from = all.length > 0 ? runtime.nextRotationIndex % all.length : 0;
  const rotated = [...all.slice(from), ...all.slice(0, from)];
  const ordered = rotated.filter((line) => pool.includes(line));
  return ordered.find((line) => normalizeChatText(line) !== lastText) ?? ordered[0];
}

export interface AutoChatSendRecord {
  atIso: string;
  channelSlug: string | null;
  sessionKey: string;
  text: string;
  source: AutoChatSource;
}

/**
 * Fold a completed send into the persisted runtime: bump that channel's
 * counters, advance the rotation past the sent line, and append to the log.
 */
export function recordAutoChatSend(state: AutoChatState, record: AutoChatSendRecord): AutoChatState {
  const text = cleanLine(record.text);
  if (!text || !SESSION_KEY_RE.test(record.sessionKey)) {
    return state;
  }
  const { runtime } = state;
  if (record.source === 'reply') {
    throw new Error('Use recordAutoChatReply for replies.');
  }
  const scheduled = record.source === 'scheduled';
  const previous = runtime.sessions[record.sessionKey];
  const pool = state.config.messages;
  const sentIndex = scheduled ? pool.indexOf(text) : -1;

  // Counters only matter for the current day, so older keys are dropped here.
  const day = record.sessionKey.slice(record.sessionKey.indexOf('|'));
  const sessions = Object.fromEntries(
    Object.entries(runtime.sessions).filter(([key]) => key.endsWith(day)),
  );
  sessions[record.sessionKey] = {
    sent: (previous?.sent ?? 0) + (scheduled ? 1 : 0),
    copied: (previous?.copied ?? 0) + (scheduled ? 0 : 1),
    lastSentAtIso: record.atIso,
  };

  return {
    ...state,
    runtime: {
      sessions,
      lastSentAtIso: record.atIso,
      lastSentText: text,
      nextRotationIndex:
        sentIndex >= 0 ? (sentIndex + 1) % pool.length : runtime.nextRotationIndex,
      mentions: runtime.mentions,
      log: [
        ...runtime.log,
        { at: record.atIso, channelSlug: record.channelSlug, text, source: record.source },
      ].slice(-MAX_AUTO_CHAT_LOG_ENTRIES),
    },
  };
}

/**
 * Log a line the user wrote themselves (in the app or from the phone). It does
 * not count toward the daily caps, but it does restart the minimum gap, and it
 * marks the ping it answers.
 */
export function recordAutoChatReply(
  state: AutoChatState,
  record: { atIso: string; channelSlug: string; text: string; mentionId: string | null },
): AutoChatState {
  const text = cleanLine(record.text);
  if (!text) return state;
  const answered = record.mentionId
    ? markAutoChatMentionsAnswered(state, record.mentionId, record.atIso)
    : state;
  return {
    ...answered,
    runtime: {
      ...answered.runtime,
      lastSentAtIso: record.atIso,
      lastSentText: text,
      log: [
        ...answered.runtime.log,
        { at: record.atIso, channelSlug: record.channelSlug, text, source: 'reply' as const },
      ].slice(-MAX_AUTO_CHAT_LOG_ENTRIES),
    },
  };
}
