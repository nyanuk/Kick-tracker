import type {
  BadgeCostKind,
  BadgePlatform,
  ObtainableBadgeRecord,
} from '../storage/schema.js';

export interface BadgeCostClassification {
  costKind: BadgeCostKind;
  estimatedCost: string | null;
  howToGet: string;
}

export const BADGE_HOW_TO_GET_MAX_LENGTH = 220;
export const BADGE_NEW_WINDOW_MS = 24 * 60 * 60 * 1000;
const DISCORD_ACTIVE_FALLBACK_MS = 14 * 24 * 60 * 60 * 1000;

const BADGE_CDN_RE = /(?:https?:)?\/\/static-cdn\.jtvnw\.net\/badges\/v1\/[A-Za-z0-9-]+(?:\/\d+)?/g;
const GREEN_DOT_RE = /\bbg-emerald-500\b/;

// ---------------------------------------------------------------------------
// Text helpers
// ---------------------------------------------------------------------------

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  euro: '€',
  pound: '£',
  auml: 'ä',
  ouml: 'ö',
  uuml: 'ü',
  Auml: 'Ä',
  Ouml: 'Ö',
  Uuml: 'Ü',
  szlig: 'ß',
};

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, body: string) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    return NAMED_ENTITIES[body] ?? match;
  });
}

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** Strips HTML tags (and Discord `<@id>`/`<:emoji:id>` tokens), decodes entities, collapses whitespace. */
function stripHtml(html: string): string {
  const withoutBlocks = html
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(?:br|\/p|\/div|\/li|\/h\d)\b[^>]*>/gi, ' ');
  return collapseWhitespace(decodeEntities(withoutBlocks.replace(/<\/?[A-Za-z!@#:][^<>]*>/g, ' ')));
}

function stripMarkdown(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\((?:[^)]+)\)/g, '$1')
    .replace(/(\*\*|__|~~|\|\|)/g, '')
    .replace(/`+/g, '')
    .replace(/^\s{0,3}(?:#{1,6}|>|[-*•])\s+/gm, '');
}

function removeUrls(text: string): string {
  return text.replace(/\bhttps?:\/\/\S+/gi, ' ');
}

function cleanText(text: string): string {
  return collapseWhitespace(removeUrls(stripHtml(stripMarkdown(text))));
}

function truncate(text: string, max: number): string {
  if (text.length <= max) {
    return text;
  }
  const slice = text.slice(0, max - 1);
  const lastSpace = slice.lastIndexOf(' ');
  const cut = lastSpace > max * 0.6 ? slice.slice(0, lastSpace) : slice;
  return `${cut.replace(/[\s,;:.–-]+$/, '')}…`;
}

function summarizeText(text: string): string {
  return truncate(cleanText(text), BADGE_HOW_TO_GET_MAX_LENGTH);
}

function asString(value: unknown): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readAttr(tag: string, name: string): string | null {
  const match = new RegExp(`(?:^|[\\s<"'])${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag);
  if (!match) {
    return null;
  }
  const value = decodeEntities(match[1] ?? match[2] ?? match[3] ?? '').trim();
  return value.length > 0 ? value : null;
}

function resolveUrl(href: string | null, base: string): string | null {
  if (!href) {
    return null;
  }
  const trimmed = href.trim();
  if (trimmed === '' || trimmed.startsWith('#') || /^(?:javascript|mailto):/i.test(trimmed)) {
    return null;
  }
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  if (trimmed.startsWith('//')) {
    return `https:${trimmed}`;
  }
  const origin = /^(https?:\/\/[^/]+)/i.exec(base)?.[1] ?? base.replace(/\/+$/, '');
  if (trimmed.startsWith('/')) {
    return `${origin}${trimmed}`;
  }
  const dir = base.endsWith('/') ? base : base.replace(/[^/]*$/, '');
  return `${dir.length > origin.length ? dir : `${origin}/`}${trimmed.replace(/^\.\//, '')}`;
}

// ---------------------------------------------------------------------------
// Cost classification
// ---------------------------------------------------------------------------

const PAID_NEGATIONS_RE =
  /\b(?:no\s+(?:purchase|payment|subscription)s?\s+(?:is\s+)?(?:necessary|needed|required)|without\s+(?:buying|purchas\w*|paying|a\s+sub\w*)|kein(?:e|en)?\s+(?:kauf|abo)\s+(?:nötig|notwendig|erforderlich))\b/gi;
const PAID_SIGNAL_RE =
  /\b(?:sub|subs|subscribe[ds]?|subscriptions?|subscribers?|gift[\s-]*subs?|gifted|gifting|bits|cheer(?:s|ing)?|donate[ds]?|donations?|charity|tickets?|merch|purchase[ds]?|purchasing|buy|buying|kicks|abo|abos|verschenke\w*)\b|[$€£]/i;
const FREE_SIGNAL_RE =
  /\b(?:watch(?:ing|ed)?|watch[\s-]*time|drops?|free|for\s+free|gratis|kostenlos|clips?|chat(?:ting)?|follow(?:ing|s)?|quests?|milestones?|recap)\b/i;

function normalizeNumber(raw: string): string {
  return raw.replace(/[^\d]/g, '');
}

function normalizeAmount(raw: string): string {
  const unified = raw.replace(',', '.');
  return /^\d+\.\d$/.test(unified) ? `${unified}0` : unified;
}

const CURRENCY_CODES: Record<string, string> = { usd: '$', eur: '€', gbp: '£' };

function extractCurrencyAmounts(text: string): string[] {
  const found: Array<{ index: number; value: string }> = [];
  for (const match of text.matchAll(/([$€£])\s?(\d{1,5}(?:[.,]\d{1,2})?)/g)) {
    found.push({ index: match.index ?? 0, value: `${match[1]}${normalizeAmount(match[2] ?? '')}` });
  }
  for (const match of text.matchAll(/(\d{1,5}(?:[.,]\d{1,2})?)\s?([€$£]|\b(?:usd|eur|gbp)\b)/gi)) {
    const symbolRaw = match[2] ?? '';
    const symbol = CURRENCY_CODES[symbolRaw.toLowerCase()] ?? symbolRaw;
    found.push({ index: match.index ?? 0, value: `${symbol}${normalizeAmount(match[1] ?? '')}` });
  }
  found.sort((a, b) => a.index - b.index);
  return [...new Set(found.map((entry) => entry.value))];
}

function extractGiftSubs(text: string): number | null {
  const numbered =
    /(\d{1,4})\s*(?:x\s*)?(?:gift(?:ed)?[\s-]*subs?\b|sub[\s-]*gifts?\b|geschenk-?abos?\b|abos?\s+(?:zu\s+)?verschenk\w*)/i.exec(text) ??
    /\b(?:gift(?:ing)?|verschenke\w*)\s+(\d{1,4})\s*(?:x\s*)?(?:subs?|abos?)\b/i.exec(text);
  if (numbered) {
    const count = Number(numbered[1]);
    return count > 0 ? count : null;
  }
  if (/\bgift(?:ed)?[\s-]*(?:a\s+|one\s+)?sub\b|\bverschenke\w*\s+(?:ein(?:en)?\s+)?abo\b|\bgifted\b/i.test(text)) {
    return 1;
  }
  return null;
}

function extractBits(text: string): string | null {
  const match =
    /(\d[\d.,]*)\s*bits\b/i.exec(text) ?? /\bcheer(?:ing)?\s+(?:with\s+)?(\d[\d.,]*)/i.exec(text);
  if (!match) {
    return null;
  }
  const amount = normalizeNumber(match[1] ?? '');
  return amount ? `${amount} Bits` : null;
}

function extractKicks(text: string): string | null {
  const match = /(\d[\d.,]*)\s*kicks\b/i.exec(text);
  const amount = match ? normalizeNumber(match[1] ?? '') : '';
  return amount ? `${amount} Kicks` : null;
}

function extractEstimatedCost(text: string): string | null {
  const specific: string[] = [...extractCurrencyAmounts(text).slice(0, 2)];
  const giftSubs = extractGiftSubs(text);
  if (giftSubs !== null) {
    specific.push(giftSubs === 1 ? '1 Gift Sub' : `${giftSubs} Gift Subs`);
  }
  const bits = extractBits(text);
  if (bits) {
    specific.push(bits);
  }
  const kicks = extractKicks(text);
  if (kicks) {
    specific.push(kicks);
  }
  if (specific.length > 0) {
    return specific.slice(0, 3).join(' / ');
  }
  if (/\b(?:sub|subs|subscribe[ds]?|subscriptions?|subscribers?|abo|abos)\b/i.test(text)) {
    return '1 Sub';
  }
  if (/\b(?:tickets?|merch)\b/i.test(text)) {
    return 'Ticket / Merch';
  }
  if (/\b(?:donate[ds]?|donations?|charity)\b/i.test(text)) {
    return 'Donation';
  }
  if (/\b(?:purchase[ds]?|purchasing|buy|buying)\b/i.test(text)) {
    return 'Purchase';
  }
  return null;
}

export function classifyBadgeCost(text: string): BadgeCostClassification {
  const cleaned = cleanText(text ?? '');
  const signalText = cleaned.replace(PAID_NEGATIONS_RE, ' ');
  const howToGet = truncate(cleaned, BADGE_HOW_TO_GET_MAX_LENGTH);

  if (PAID_SIGNAL_RE.test(signalText)) {
    return { costKind: 'paid', estimatedCost: extractEstimatedCost(signalText), howToGet };
  }
  if (FREE_SIGNAL_RE.test(signalText) || signalText.length < cleaned.length) {
    return { costKind: 'free', estimatedCost: null, howToGet };
  }
  return { costKind: 'unknown', estimatedCost: null, howToGet };
}

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

function toIso(value: string | null | undefined): string | null {
  if (!value) {
    return null;
  }
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function normalizeTime(time: string | null): string | null {
  if (!time) {
    return null;
  }
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?\s*(Z|[+-]\d{2}:?\d{2})?$/i.exec(time.trim());
  if (!match) {
    return null;
  }
  const hh = (match[1] ?? '0').padStart(2, '0');
  const offset = match[4] ? (match[4].toUpperCase() === 'Z' ? 'Z' : match[4]) : 'Z';
  return `${hh}:${match[2]}:${match[3] ?? '00'}${offset}`;
}

/** Combines separate date/time fields (UTC unless an offset is given). End dates without a time end at 23:59:59. */
function combineDateTime(date: string | null, time: string | null, isEnd: boolean): string | null {
  if (!date) {
    return null;
  }
  if (/T\d/.test(date)) {
    return toIso(date);
  }
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date.trim());
  if (!dateMatch) {
    return toIso(time ? `${date} ${time}` : date);
  }
  const normalizedTime = normalizeTime(time) ?? (isEnd ? '23:59:59Z' : '00:00:00Z');
  return toIso(`${date.trim()}T${normalizedTime}`);
}

const MONTH_PATTERN =
  '(jan(?:uary|uar)?|feb(?:ruary|ruar)?|m(?:ar(?:ch)?|ärz|aerz)|apr(?:il)?|ma[iy]|jun[ei]?|jul[iy]?|aug(?:ust)?|sep(?:t(?:ember)?)?|o[ck]t(?:ober)?|nov(?:ember)?|de[cz](?:ember)?)';
const TIME_SUFFIX = '(?:,?\\s*(?:at|um|ab|@)?\\s*(\\d{1,2}):(\\d{2})\\s*(am|pm|uhr)?)?';

function monthIndex(raw: string): number {
  const key = raw.toLowerCase();
  const prefixes: Array<[string[], number]> = [
    [['jan'], 0],
    [['feb'], 1],
    [['mar', 'mär', 'mae'], 2],
    [['apr'], 3],
    [['may', 'mai'], 4],
    [['jun'], 5],
    [['jul'], 6],
    [['aug'], 7],
    [['sep'], 8],
    [['oct', 'okt'], 9],
    [['nov'], 10],
    [['dec', 'dez'], 11],
  ];
  for (const [list, index] of prefixes) {
    if (list.some((prefix) => key.startsWith(prefix))) {
      return index;
    }
  }
  return -1;
}

interface LooseDate {
  index: number;
  length: number;
  year: number;
  month: number;
  day: number;
  hour: number | null;
  minute: number | null;
  isoWithZone: string | null;
}

function applyMeridiem(hour: number, meridiem: string | undefined): number {
  const mer = meridiem?.toLowerCase();
  if (mer === 'pm' && hour < 12) {
    return hour + 12;
  }
  if (mer === 'am' && hour === 12) {
    return 0;
  }
  return hour;
}

function findLooseDates(text: string): LooseDate[] {
  const found: LooseDate[] = [];
  const push = (
    match: RegExpExecArray | RegExpMatchArray,
    year: number,
    month: number,
    day: number,
    hourRaw: string | undefined,
    minuteRaw: string | undefined,
    meridiem: string | undefined,
    isoWithZone: string | null = null,
  ) => {
    if (
      !Number.isFinite(year + month + day) ||
      month < 0 ||
      month > 11 ||
      day < 1 ||
      day > 31 ||
      year < 2000 ||
      year > 2100
    ) {
      return;
    }
    const hour = hourRaw !== undefined ? applyMeridiem(Number(hourRaw), meridiem) : null;
    found.push({
      index: match.index ?? 0,
      length: match[0].length,
      year,
      month,
      day,
      hour: hour !== null && hour <= 23 ? hour : null,
      minute: minuteRaw !== undefined ? Number(minuteRaw) : null,
      isoWithZone,
    });
  };

  for (const m of text.matchAll(
    /\b(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{1,2}):(\d{2})(?::\d{2})?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?)?/g,
  )) {
    push(m, Number(m[1]), Number(m[2]) - 1, Number(m[3]), m[4], m[5], undefined, m[6] ? m[0] : null);
  }
  for (const m of text.matchAll(/\b(\d{1,2})\.(\d{1,2})\.(\d{4})(?:,?\s*(?:um\s*)?(\d{1,2}):(\d{2})(?:\s*uhr)?)?/gi)) {
    push(m, Number(m[3]), Number(m[2]) - 1, Number(m[1]), m[4], m[5], undefined);
  }
  for (const m of text.matchAll(
    new RegExp(`\\b${MONTH_PATTERN}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})${TIME_SUFFIX}`, 'gi'),
  )) {
    push(m, Number(m[3]), monthIndex(m[1] ?? ''), Number(m[2]), m[4], m[5], m[6]);
  }
  for (const m of text.matchAll(
    new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th|\\.)?\\s+${MONTH_PATTERN}\\.?,?\\s+(\\d{4})${TIME_SUFFIX}`, 'gi'),
  )) {
    push(m, Number(m[3]), monthIndex(m[2] ?? ''), Number(m[1]), m[4], m[5], m[6]);
  }

  found.sort((a, b) => a.index - b.index || b.length - a.length);
  const result: LooseDate[] = [];
  let lastEnd = -1;
  for (const entry of found) {
    if (entry.index >= lastEnd) {
      result.push(entry);
      lastEnd = entry.index + entry.length;
    }
  }
  return result;
}

function looseDateToIso(entry: LooseDate, isEnd: boolean): string | null {
  if (entry.isoWithZone) {
    return toIso(entry.isoWithZone);
  }
  const hasTime = entry.hour !== null && entry.minute !== null;
  const ms = Date.UTC(
    entry.year,
    entry.month,
    entry.day,
    hasTime ? (entry.hour ?? 0) : isEnd ? 23 : 0,
    hasTime ? (entry.minute ?? 0) : isEnd ? 59 : 0,
    hasTime ? 0 : isEnd ? 59 : 0,
  );
  const date = new Date(ms);
  // Reject roll-overs such as 31.02.
  if (date.getUTCDate() !== entry.day) {
    return null;
  }
  return date.toISOString();
}

function extractDateRange(text: string): { startsAt: string | null; endsAt: string | null } {
  const dates = findLooseDates(text);
  if (dates.length === 0) {
    return { startsAt: null, endsAt: null };
  }
  const [first, second] = dates;
  if (first && second) {
    return { startsAt: looseDateToIso(first, false), endsAt: looseDateToIso(second, true) };
  }
  if (!first) {
    return { startsAt: null, endsAt: null };
  }
  const before = text.slice(Math.max(0, first.index - 30), first.index);
  if (/\b(?:until|till|bis|ends?|ending|endet|expires?|through|thru|deadline)\b\s*(?:on|am|zum)?\s*:?\s*$/i.test(before)) {
    return { startsAt: null, endsAt: looseDateToIso(first, true) };
  }
  return { startsAt: looseDateToIso(first, false), endsAt: null };
}

function computeIsActive(
  startsAt: string | null,
  endsAt: string | null,
  nowIso: string,
  fallback: boolean,
): boolean {
  const now = Date.parse(nowIso);
  const start = startsAt ? Date.parse(startsAt) : NaN;
  const end = endsAt ? Date.parse(endsAt) : NaN;
  if (!Number.isFinite(start) && !Number.isFinite(end)) {
    return fallback;
  }
  if (Number.isFinite(start) && start > now) {
    return false;
  }
  if (Number.isFinite(end) && end <= now) {
    return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Record helpers
// ---------------------------------------------------------------------------

const TITLE_STOPWORDS = new Set(['badge', 'badges', 'global', 'abzeichen', 'the', 'chat']);

/** Lower-cased, accent-free title with filler words ("badge", "global", …) removed; used as the dedupe key. */
export function normalizeBadgeTitle(title: string): string {
  const base = title
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  const words = base.split(' ').filter((word) => word && !TITLE_STOPWORDS.has(word));
  return words.length > 0 ? words.join(' ') : base;
}

function badgeKey(platform: BadgePlatform, title: string): string {
  return `${platform}:${normalizeBadgeTitle(title).replace(/ /g, '-')}`;
}

function detectPlatform(text: string, fallback: BadgePlatform): BadgePlatform {
  if (/twitch|jtvnw\.net/i.test(text)) {
    return 'twitch';
  }
  if (/\bkick(?:\.com)?\b/i.test(text)) {
    return 'kick';
  }
  return fallback;
}

interface RecordInput {
  title: string;
  platform: BadgePlatform;
  costText: string;
  howToGetText?: string | null;
  startsAt: string | null;
  endsAt: string | null;
  isActive: boolean;
  imageUrl: string | null;
  sourceUrl: string | null;
  source: string;
  nowIso: string;
}

function buildRecord(input: RecordInput): ObtainableBadgeRecord {
  const title = collapseWhitespace(input.title);
  const cost = classifyBadgeCost(input.costText);
  const howToGet = input.howToGetText ? summarizeText(input.howToGetText) : '';
  return {
    id: badgeKey(input.platform, title),
    title,
    platform: input.platform,
    costKind: cost.costKind,
    estimatedCost: cost.estimatedCost,
    howToGet: howToGet || cost.howToGet || title,
    startsAt: input.startsAt,
    endsAt: input.endsAt,
    isActive: input.isActive,
    imageUrl: input.imageUrl,
    sourceUrl: input.sourceUrl,
    sources: [input.source],
    firstSeenAt: input.nowIso,
  };
}

function badgeImageScore(url: string | null): number {
  if (!url) {
    return 0;
  }
  let score = 1;
  if (/static-cdn\.jtvnw\.net\/badges\/v1\//i.test(url)) {
    score += 10;
    const size = /\/(\d+)$/.exec(url);
    score += size ? Number(size[1]) : 0;
  }
  const scale = /(?:image_url_|[_-]|@)(\d)x\b/i.exec(url);
  if (scale) {
    score += Number(scale[1]);
  }
  return score;
}

function pickBadgeImage(urls: Iterable<string>): string | null {
  let best: string | null = null;
  for (const raw of urls) {
    const url = raw.startsWith('//') ? `https:${raw}` : raw;
    if (badgeImageScore(url) > badgeImageScore(best)) {
      best = url;
    }
  }
  return best;
}

function sourceUrlScore(url: string | null): number {
  if (!url) {
    return 0;
  }
  if (/discord(?:app)?\.com/i.test(url)) {
    return 1;
  }
  if (/(?:twitch\.tv|kick\.com)/i.test(url)) {
    return 3;
  }
  return 2;
}

function costScore(cost: string | null): number {
  if (!cost) {
    return 0;
  }
  return (/\d/.test(cost) ? 10 : 1) + cost.length / 100;
}

function mergePair(
  existing: ObtainableBadgeRecord,
  incoming: ObtainableBadgeRecord,
  nowIso: string,
): ObtainableBadgeRecord {
  const sources = [...new Set([...existing.sources, ...incoming.sources])];
  const firstSeenAt =
    Date.parse(incoming.firstSeenAt) < Date.parse(existing.firstSeenAt) ? incoming.firstSeenAt : existing.firstSeenAt;
  const costKind: BadgeCostKind =
    existing.costKind === 'paid' || incoming.costKind === 'paid'
      ? 'paid'
      : existing.costKind === 'free' || incoming.costKind === 'free'
        ? 'free'
        : 'unknown';
  const estimatedCost =
    costScore(incoming.estimatedCost) > costScore(existing.estimatedCost) ? incoming.estimatedCost : existing.estimatedCost;
  const existingHow = existing.howToGet === existing.title ? '' : existing.howToGet;
  const incomingHow = incoming.howToGet === incoming.title ? '' : incoming.howToGet;
  const howToGet = (incomingHow.length > existingHow.length ? incomingHow : existingHow) || existing.howToGet;
  const startsAt = incoming.startsAt ?? existing.startsAt;
  const endsAt = incoming.endsAt ?? existing.endsAt;
  const imageUrl = badgeImageScore(incoming.imageUrl) > badgeImageScore(existing.imageUrl) ? incoming.imageUrl : existing.imageUrl;
  const sourceUrl =
    sourceUrlScore(incoming.sourceUrl) > sourceUrlScore(existing.sourceUrl) ? incoming.sourceUrl : existing.sourceUrl;
  const isActive =
    computeIsActive(startsAt, endsAt, nowIso, true) &&
    (incoming.isActive || existing.isActive || computeIsActive(startsAt, endsAt, nowIso, false));
  const merged: ObtainableBadgeRecord = {
    ...existing,
    costKind,
    estimatedCost: costKind === 'paid' ? estimatedCost : null,
    howToGet,
    startsAt,
    endsAt,
    isActive,
    imageUrl,
    sourceUrl,
    sources,
    firstSeenAt,
  };
  return merged;
}

function dedupeRecords(records: ObtainableBadgeRecord[], nowIso: string): ObtainableBadgeRecord[] {
  const byKey = new Map<string, ObtainableBadgeRecord>();
  for (const record of records) {
    const key = badgeKey(record.platform, record.title);
    const current = byKey.get(key);
    byKey.set(key, current ? mergePair(current, record, nowIso) : record);
  }
  return [...byKey.values()];
}

// ---------------------------------------------------------------------------
// StreamDatabase (__NEXT_DATA__)
// ---------------------------------------------------------------------------

function extractNextData(html: string): unknown {
  const match = /<script\b[^>]*\bid\s*=\s*["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i.exec(html);
  if (!match?.[1]) {
    return null;
  }
  try {
    return JSON.parse(match[1].trim());
  } catch {
    return null;
  }
}

function asArray(value: unknown): unknown[] {
  if (Array.isArray(value)) {
    return value;
  }
  const record = asRecord(value);
  if (!record) {
    return [];
  }
  for (const key of ['data', 'events', 'items', 'results']) {
    if (Array.isArray(record[key])) {
      return record[key] as unknown[];
    }
  }
  return [];
}

export function parseStreamDatabaseEventsHtml(html: string, nowIso: string): ObtainableBadgeRecord[] {
  const nextData = asRecord(extractNextData(html));
  const pageProps = asRecord(asRecord(nextData?.props)?.pageProps);
  const events = asArray(pageProps?.initialEvents);
  const records: ObtainableBadgeRecord[] = [];

  for (const rawEvent of events) {
    const event = asRecord(rawEvent);
    if (!event) {
      continue;
    }
    const eventTitle = asString(event.title) ?? asString(event.name);
    const content = asString(event.content) ?? asString(event.description) ?? '';
    const startsAt = combineDateTime(asString(event.start_at_date), asString(event.start_at_time), false);
    const endsAt = combineDateTime(asString(event.end_at_date), asString(event.end_at_time), true);
    const isActive = computeIsActive(startsAt, endsAt, nowIso, false);
    const eventUrl = asString(event.url) ?? asString(event.link) ?? asString(event.source_url);

    const rawBadges = event.twitch_global_badges;
    const badges = Array.isArray(rawBadges) ? rawBadges : rawBadges ? [rawBadges] : [];
    let emitted = 0;

    for (const rawBadge of badges) {
      const badge = asRecord(rawBadge);
      const current = asRecord(badge?.current) ?? badge;
      const version = asRecord(current?.version);
      if (!current || !version) {
        continue;
      }
      const setId = asString(current.set_id);
      const versionTitle = asString(version.title);
      const title = versionTitle ?? eventTitle ?? setId;
      if (!title) {
        continue;
      }
      const description = asString(version.description) ?? versionTitle ?? '';
      const imageUrl =
        asString(version.image_url_4x) ?? asString(version.image_url_2x) ?? asString(version.image_url_1x);
      records.push(
        buildRecord({
          title,
          platform: 'twitch',
          costText: `${description} ${content}`,
          howToGetText: description && description !== title ? description : content || description,
          startsAt,
          endsAt,
          isActive,
          imageUrl,
          sourceUrl: asString(version.click_url) ?? eventUrl,
          source: 'streamdatabase',
          nowIso,
        }),
      );
      emitted += 1;
    }

    if (emitted === 0 && eventTitle && /\bbadges?\b/i.test(`${eventTitle} ${content}`)) {
      records.push(
        buildRecord({
          title: eventTitle,
          platform: detectPlatform(`${eventTitle} ${content}`, 'twitch'),
          costText: content || eventTitle,
          howToGetText: content,
          startsAt,
          endsAt,
          isActive,
          imageUrl: null,
          sourceUrl: eventUrl,
          source: 'streamdatabase',
          nowIso,
        }),
      );
    }
  }

  return dedupeRecords(records, nowIso);
}

// ---------------------------------------------------------------------------
// BadgeBase HTML cards (badgebase.de / badgebase.co)
// ---------------------------------------------------------------------------

interface HtmlCard {
  html: string;
  href: string | null;
}

function containsBadgeImage(html: string): boolean {
  BADGE_CDN_RE.lastIndex = 0;
  return BADGE_CDN_RE.test(html);
}

function collectBadgeImages(html: string): string[] {
  return [...html.matchAll(BADGE_CDN_RE)].map((match) => match[0]);
}

function firstAnchorHref(html: string): string | null {
  const anchors = [...html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)];
  const titled = anchors.find((anchor) => /<h[1-4]\b/i.test(anchor[2] ?? '') || containsBadgeImage(anchor[2] ?? ''));
  const chosen = titled ?? anchors[0];
  return chosen ? readAttr(`<a ${chosen[1] ?? ''}>`, 'href') : null;
}

function extractCards(html: string): HtmlCard[] {
  const cards: HtmlCard[] = [];
  let remaining = html;

  remaining = remaining.replace(/<article\b[^>]*>[\s\S]*?<\/article>/gi, (block) => {
    if (containsBadgeImage(block)) {
      const openTag = /^<article\b[^>]*>/i.exec(block)?.[0] ?? '';
      cards.push({ html: block, href: readAttr(openTag, 'data-href') ?? firstAnchorHref(block) });
    }
    return ' ';
  });

  for (const match of remaining.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const inner = match[2] ?? '';
    if (containsBadgeImage(inner)) {
      cards.push({ html: match[0], href: readAttr(`<a ${match[1] ?? ''}>`, 'href') });
    }
  }

  if (cards.length > 0) {
    return cards;
  }

  // Fallback: no wrapping anchors/articles – segment the page between consecutive badge images.
  const imageTags = [...html.matchAll(/<img\b[^>]*>/gi)].filter((tag) => containsBadgeImage(tag[0]));
  imageTags.forEach((tag, index) => {
    const start = tag.index ?? 0;
    const next = imageTags[index + 1];
    const end = next?.index ?? Math.min(html.length, start + 4000);
    const segment = html.slice(start, end);
    cards.push({ html: segment, href: firstAnchorHref(segment) });
  });
  return cards;
}

function extractCardTitle(cardHtml: string): string | null {
  const heading = /<h[1-4]\b[^>]*>([\s\S]*?)<\/h[1-4]>/i.exec(cardHtml);
  const headingText = heading ? stripHtml(heading[1] ?? '') : '';
  if (headingText) {
    return headingText;
  }
  const titled = /<(\w+)\b[^>]*class\s*=\s*["'][^"']*title[^"']*["'][^>]*>([\s\S]*?)<\/\1>/i.exec(cardHtml);
  const titledText = titled ? stripHtml(titled[2] ?? '') : '';
  if (titledText) {
    return titledText;
  }
  const imgTag = [...cardHtml.matchAll(/<img\b[^>]*>/gi)].find((tag) => containsBadgeImage(tag[0]));
  const alt = imgTag ? readAttr(imgTag[0], 'alt') : null;
  if (alt) {
    return alt.replace(/\s*(?:badge|abzeichen)\s*(?:icon|image|bild)?\s*$/i, '').trim() || alt;
  }
  const anchorTag = /^<a\b[^>]*>/i.exec(cardHtml)?.[0];
  return anchorTag ? readAttr(anchorTag, 'title') : null;
}

function isDateOnly(text: string): boolean {
  let rest = text;
  for (const entry of findLooseDates(text).reverse()) {
    rest = rest.slice(0, entry.index) + rest.slice(entry.index + entry.length);
  }
  return rest.replace(/[^\p{L}\p{N}]+/gu, '').replace(/^(?:bis|until|to|from|von|ab)+$/i, '').length < 3;
}

function extractCardDescription(cardHtml: string, title: string): string {
  const paragraphs = [...cardHtml.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)]
    .map((match) => stripHtml(match[1] ?? ''))
    .filter((text) => text && text !== title && !isDateOnly(text));
  if (paragraphs.length > 0) {
    return paragraphs.join(' ');
  }
  const datetimeFree = stripHtml(cardHtml.replace(/<time\b[\s\S]*?<\/time>/gi, ' '));
  return collapseWhitespace(datetimeFree.replace(title, ' '));
}

function extractCardDates(cardHtml: string, text: string): { startsAt: string | null; endsAt: string | null } {
  const datetimes = [...cardHtml.matchAll(/<time\b[^>]*>/gi)]
    .map((tag) => readAttr(tag[0], 'datetime'))
    .filter((value): value is string => Boolean(value));
  if (datetimes.length > 0) {
    const [first, second] = datetimes;
    return {
      startsAt: first ? combineDateTime(first, null, false) : null,
      endsAt: second ? combineDateTime(second, null, true) : null,
    };
  }
  return extractDateRange(text);
}

const INACTIVE_WORDS_RE =
  /\b(?:expired|ended|no longer available|unavailable|abgelaufen|beendet|nicht mehr verfügbar|vorbei)\b/i;
const ACTIVE_WORDS_RE = /\b(?:available now|active|live now|verfügbar|aktiv|jetzt erhältlich)\b/i;

function parseBadgeCards(
  html: string,
  nowIso: string,
  source: string,
  baseUrl: string,
): ObtainableBadgeRecord[] {
  const records: ObtainableBadgeRecord[] = [];
  for (const card of extractCards(html)) {
    const title = extractCardTitle(card.html);
    if (!title) {
      continue;
    }
    const text = stripHtml(card.html);
    const { startsAt, endsAt } = extractCardDates(card.html, text);
    let isActive: boolean;
    if (GREEN_DOT_RE.test(card.html)) {
      isActive = true;
    } else if (INACTIVE_WORDS_RE.test(text)) {
      isActive = false;
    } else if (ACTIVE_WORDS_RE.test(text)) {
      isActive = computeIsActive(startsAt, endsAt, nowIso, true);
    } else {
      isActive = computeIsActive(startsAt, endsAt, nowIso, false);
    }
    const description = extractCardDescription(card.html, title);
    records.push(
      buildRecord({
        title,
        platform: 'twitch',
        costText: `${title} ${description}`,
        howToGetText: description,
        startsAt,
        endsAt,
        isActive,
        imageUrl: pickBadgeImage(collectBadgeImages(card.html)),
        sourceUrl: resolveUrl(card.href, baseUrl),
        source,
        nowIso,
      }),
    );
  }
  return dedupeRecords(records, nowIso);
}

export function parseBadgeBaseDeHtml(html: string, nowIso: string): ObtainableBadgeRecord[] {
  return parseBadgeCards(html, nowIso, 'badgebase.de', 'https://badgebase.de/');
}

function stripHeroBadges(html: string): string {
  return html
    .replace(
      /<(\w+)\b[^>]*class\s*=\s*["'][^"']*\bhome-hero__badge[\w-]*\b[^"']*["'][^>]*>[\s\S]*?<\/\1>/gi,
      ' ',
    )
    .replace(/<img\b[^>]*class\s*=\s*["'][^"']*\bhome-hero__badge[\w-]*\b[^"']*["'][^>]*>/gi, ' ');
}

export function parseBadgeBaseCoHtml(html: string, nowIso: string): ObtainableBadgeRecord[] {
  return parseBadgeCards(stripHeroBadges(html), nowIso, 'badgebase.co', 'https://badgebase.co/');
}

// ---------------------------------------------------------------------------
// Discord REST messages
// ---------------------------------------------------------------------------

function replaceDiscordTimestamps(text: string): string {
  return text.replace(/<t:(\d{9,11})(?::[a-zA-Z])?>/g, (_match, seconds: string) =>
    new Date(Number(seconds) * 1000).toISOString(),
  );
}

function firstMarkdownTitle(content: string): string | null {
  const bold = /\*\*([^*\n]{3,120})\*\*/.exec(content);
  if (bold?.[1]) {
    return cleanText(bold[1]);
  }
  const heading = /^\s{0,3}#{1,3}\s+(.{3,120})$/m.exec(content);
  if (heading?.[1]) {
    return cleanText(heading[1]);
  }
  const firstLine = content.split(/\r?\n/).map((line) => cleanText(line)).find((line) => line.length >= 3);
  return firstLine ? truncate(firstLine, 100) : null;
}

const BADGE_HINT_RE = /\bbadges?\b|\babzeichen\b/i;

export function parseDiscordBadgeMessages(messages: unknown[], nowIso: string): ObtainableBadgeRecord[] {
  const records: ObtainableBadgeRecord[] = [];
  const now = Date.parse(nowIso);

  for (const rawMessage of Array.isArray(messages) ? messages : []) {
    const message = asRecord(rawMessage);
    if (!message) {
      continue;
    }
    const content = replaceDiscordTimestamps(asString(message.content) ?? '');
    const timestampMs = Date.parse(asString(message.timestamp) ?? '');
    const recentFallback = Number.isFinite(timestampMs) && now - timestampMs <= DISCORD_ACTIVE_FALLBACK_MS;
    const messageUrls = [...content.matchAll(/https?:\/\/[^\s<>)\]]+/gi)].map((match) => match[0]);
    const contentBadgeUrl = pickBadgeImage(collectBadgeImages(content));
    const embeds = (Array.isArray(message.embeds) ? message.embeds : [])
      .map((embed) => asRecord(embed))
      .filter((embed): embed is Record<string, unknown> => embed !== null);

    const candidates: Array<{
      title: string;
      body: string;
      url: string | null;
      image: string | null;
    }> = [];

    for (const embed of embeds) {
      const title = asString(embed.title);
      if (!title) {
        continue;
      }
      const description = replaceDiscordTimestamps(asString(embed.description) ?? '');
      const fields = (Array.isArray(embed.fields) ? embed.fields : [])
        .map((field) => asRecord(field))
        .map((field) => `${asString(field?.name) ?? ''}: ${asString(field?.value) ?? ''}`)
        .join('\n');
      const imageCandidates = [
        asString(asRecord(embed.thumbnail)?.url),
        asString(asRecord(embed.image)?.url),
        contentBadgeUrl,
      ].filter((url): url is string => Boolean(url));
      candidates.push({
        title: cleanText(title),
        body: [description, replaceDiscordTimestamps(fields), embeds.length === 1 ? content : ''].filter(Boolean).join('\n'),
        url: asString(embed.url),
        image: pickBadgeImage(imageCandidates),
      });
    }

    if (candidates.length === 0 && content) {
      const title = firstMarkdownTitle(content);
      if (title) {
        candidates.push({ title, body: content, url: null, image: contentBadgeUrl });
      }
    }

    for (const candidate of candidates) {
      const fullText = `${candidate.title}\n${candidate.body}`;
      if (!BADGE_HINT_RE.test(fullText) && !containsBadgeImage(`${fullText} ${candidate.image ?? ''}`)) {
        continue;
      }
      const bodyText = cleanText(candidate.body.replace(candidate.title, ' '));
      const { startsAt, endsAt } = extractDateRange(cleanText(candidate.body));
      const sourceUrl =
        candidate.url ??
        messageUrls.find((url) => !/static-cdn\.jtvnw\.net|cdn\.discordapp\.com|media\.discordapp\.net/i.test(url)) ??
        null;
      records.push(
        buildRecord({
          title: candidate.title.replace(/^[^\p{L}\p{N}]+/u, '').trim() || candidate.title,
          platform: detectPlatform(`${fullText} ${candidate.image ?? ''} ${sourceUrl ?? ''}`, 'other'),
          costText: fullText,
          howToGetText: bodyText,
          startsAt,
          endsAt,
          isActive: computeIsActive(startsAt, endsAt, nowIso, recentFallback),
          imageUrl: candidate.image,
          sourceUrl,
          source: 'discord',
          nowIso,
        }),
      );
    }
  }

  return dedupeRecords(records, nowIso);
}

// ---------------------------------------------------------------------------
// Merge
// ---------------------------------------------------------------------------

export function mergeBadgeRadarRecords(
  existing: ObtainableBadgeRecord[],
  incoming: ObtainableBadgeRecord[],
  nowIso: string,
): ObtainableBadgeRecord[] {
  const now = Date.parse(nowIso);
  const byKey = new Map<string, { record: ObtainableBadgeRecord; isExisting: boolean }>();

  for (const record of existing) {
    const key = badgeKey(record.platform, record.title);
    const current = byKey.get(key);
    byKey.set(key, {
      record: current ? mergePair(current.record, record, nowIso) : { ...record, sources: [...record.sources] },
      isExisting: true,
    });
  }

  for (const record of incoming) {
    const key = badgeKey(record.platform, record.title);
    const current = byKey.get(key);
    if (current) {
      byKey.set(key, { record: mergePair(current.record, record, nowIso), isExisting: current.isExisting });
    } else {
      byKey.set(key, {
        record: {
          ...record,
          id: record.id || key,
          sources: [...new Set(record.sources)],
          firstSeenAt: record.firstSeenAt || nowIso,
        },
        isExisting: false,
      });
    }
  }

  const merged = [...byKey.values()].map(({ record, isExisting }) => {
    const firstSeenMs = Date.parse(record.firstSeenAt);
    const seenRecently = Number.isFinite(firstSeenMs) && now - firstSeenMs < BADGE_NEW_WINDOW_MS;
    const endMs = record.endsAt ? Date.parse(record.endsAt) : NaN;
    const expired = Number.isFinite(endMs) && endMs <= now;
    return {
      ...record,
      isActive: expired ? false : record.isActive,
      isNew: !isExisting || seenRecently,
    };
  });

  merged.sort((a, b) => {
    if (a.isActive !== b.isActive) {
      return a.isActive ? -1 : 1;
    }
    const seenDiff = Date.parse(b.firstSeenAt) - Date.parse(a.firstSeenAt);
    if (Number.isFinite(seenDiff) && seenDiff !== 0) {
      return seenDiff;
    }
    return a.title.localeCompare(b.title);
  });
  return merged;
}
