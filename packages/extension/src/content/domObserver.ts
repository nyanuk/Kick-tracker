import type { DomProfileSnapshot, DomRewardsModalSnapshot } from '@kick-tracker/core';
import { NON_CHANNEL_ROOT_SEGMENTS } from './playerMonitor.js';

const THROTTLE_MS = 300;
const MAX_WALK_NODES = 3000;

const PROGRESS_LINE_RE = /(\d+(?:\.\d+)?)\s*%\s*towards\s*(?:Lvl|Level)\s*(\d+)/i;
const RESET_FOOTER_RE =
  /(?:[A-Za-z0-9 ]+\s+)?resets\s+at\s+[A-Za-z]{3,9}\s+\d{1,2},?\s+\d{1,2}:\d{2}\s*(?:AM|PM)\b/i;
const BONUS_WATCH_RE =
  /\+\s*\d+(?:\.\d+)?\s*[mh](?:in(?:utes?)?|ours?|rs?)?\s+watch\s+time(?:\s+to\s+(?:Lvl|Level)\s+\d+)?/i;
const OUTCOME_HEADING_RE =
  /(?:you already have this reward!?|new reward unlocked!?|already owned|reward unlocked)/i;
const SUBTITLE_WATCH_RE = /(?:watch\s+any\s+stream\s+for\s+\d+|to\s+unlock\s+a\b)/i;
const ITEM_TYPE_RE = /^(?:EMOTE|BADGE|COLLECTIBLE|PRIZE|XP)$/i;
const REWARDS_MODAL_SIGNAL_RE =
  /(?:claim your rewards|daily reward|reward case|you already have this reward|new reward unlocked|watch\s+time\s+to\s+(?:lvl|level)|resets\s+at\s+[a-z]{3,9}\s+\d{1,2})/i;

const EXPLICIT_CHANNEL_LINK_LABELS = new Set([
  'channel',
  'view your channel',
  'my channel',
  'view channel',
]);

const NON_USERNAME_LABELS = new Set([
  'channel',
  'view your channel',
  'my channel',
  'view channel',
  'creator dashboard',
  'subscriptions',
  'settings',
  'log out',
  'sign out',
  'dark mode',
  'light mode',
  'rewards',
  'claim your rewards',
  'daily reward',
  'drops',
  'collectibles',
  'achievements',
  'stream',
  'support',
]);

type NodeTextReader = (el: Element | null | undefined) => string;

function createNodeTextReader(): NodeTextReader {
  const cache = new WeakMap<Element, string>();

  const read: NodeTextReader = (el) => {
    if (!el) return '';
    const cached = cache.get(el);
    if (cached !== undefined) return cached;

    const direct = (el.textContent ?? '').trim();
    const children = el.children ? Array.from(el.children) : [];
    let result: string;

    if (children.length === 0) {
      result = direct;
    } else {
      const childTexts = children
        .map((child) => read(child))
        .filter((s) => s.length > 0);
      const childJoined = childTexts.join(' ').trim();

      if (direct.length === 0) {
        result = childJoined;
      } else {
        const childConcat = childTexts.join('');
        result =
          direct === childConcat && childJoined.length > direct.length
            ? childJoined
            : direct;
      }
    }

    cache.set(el, result);
    return result;
  };

  return read;
}

function walkElements(root: Element | null | undefined): Element[] {
  if (!root) return [];
  const out: Element[] = [];
  const stack: Element[] = [root];
  while (stack.length > 0 && out.length < MAX_WALK_NODES) {
    const current = stack.pop()!;
    out.push(current);
    const children = current.children ? Array.from(current.children) : [];
    for (let i = children.length - 1; i >= 0; i--) {
      stack.push(children[i]);
    }
  }
  return out;
}

function getLeafTextElements(
  root: Element,
  readNodeText: NodeTextReader,
): Array<{ el: Element; text: string }> {
  const leaves: Array<{ el: Element; text: string }> = [];
  for (const el of walkElements(root)) {
    const children = el.children ? Array.from(el.children) : [];
    if (children.length > 0) continue;
    const ownText = readNodeText(el);
    if (ownText.length > 0) {
      leaves.push({ el, text: ownText });
    }
  }
  return leaves;
}

function getAttrHint(el: Element): string {
  return [
    el.getAttribute('data-testid') ?? '',
    el.getAttribute('aria-label') ?? '',
    el.getAttribute('title') ?? '',
    el.getAttribute('class') ?? '',
    el.getAttribute('role') ?? '',
  ]
    .join(' ')
    .toLowerCase();
}

function findProfileContainer(
  progressEl: Element,
  docBody: Element,
  readNodeText: NodeTextReader,
): Element {
  let current: Element | null = progressEl.parentElement;
  let best = progressEl.parentElement ?? progressEl;

  for (let depth = 0; depth < 6 && current && current !== docBody; depth++) {
    const hint = getAttrHint(current);
    if (
      hint.includes('menu') ||
      hint.includes('dialog') ||
      hint.includes('profile') ||
      hint.includes('popper') ||
      current.getAttribute('data-radix-popper-content-wrapper') !== null
    ) {
      return current;
    }
    const textLen = readNodeText(current).length;
    if (textLen > 0 && textLen <= 500) {
      best = current;
    }
    current = current.parentElement;
  }

  return best;
}

function findExplicitProfileContainer(
  doc: Document,
  root: Element,
  readNodeText: NodeTextReader,
): Element | null {
  try {
    const candidates = Array.from(
      doc.querySelectorAll?.(
        '[data-testid*="profile-menu"], [data-testid*="user-menu"], [data-testid*="profile-dropdown"], [role="menu"], [data-radix-popper-content-wrapper]',
      ) ?? [],
    );

    for (const candidate of candidates) {
      if (candidate === root) continue;
      const hint = getAttrHint(candidate);
      const isExplicitProfileHint =
        hint.includes('profile-menu') ||
        hint.includes('user-menu') ||
        hint.includes('profile-dropdown') ||
        hint.includes('profile');

      if (isExplicitProfileHint) {
        return candidate;
      }

      const text = readNodeText(candidate);
      if (
        text.length > 0 &&
        text.length <= 600 &&
        (PROGRESS_LINE_RE.test(text) || /\bx\s*\d+\b/i.test(text))
      ) {
        return candidate;
      }
    }
  } catch {
    return null;
  }
  return null;
}

function extractUsernameFromContainer(
  container: Element,
  progressLine: string | null,
  streakText: string | null,
  freezeText: string | null,
  readNodeText: NodeTextReader,
): string | null {
  const excluded = new Set(
    [progressLine, streakText, freezeText]
      .filter((v): v is string => typeof v === 'string' && v.length > 0)
      .map((v) => v.toLowerCase()),
  );

  const all = walkElements(container);

  for (const el of all) {
    const hint = getAttrHint(el);
    if (hint.includes('username') || hint.includes('user-name')) {
      const text = readNodeText(el);
      if (text && !excluded.has(text.toLowerCase())) {
        return text;
      }
    }
  }

  for (const el of all) {
    if (el.tagName.toLowerCase() !== 'a') continue;
    const href = el.getAttribute('href') ?? '';
    const match = /^\/([a-z0-9_-]{2,40})\/?$/i.exec(href.trim());
    if (!match || NON_CHANNEL_ROOT_SEGMENTS.has(match[1].toLowerCase())) {
      continue;
    }

    const text = readNodeText(el);
    const lower = text.toLowerCase();
    if (text && !NON_USERNAME_LABELS.has(lower)) {
      return text;
    }
    if (EXPLICIT_CHANNEL_LINK_LABELS.has(lower)) {
      return match[1];
    }
  }

  for (const el of all) {
    const tag = el.tagName.toLowerCase();
    if (tag === 'h1' || tag === 'h2' || tag === 'h3' || tag === 'strong' || tag === 'b') {
      const text = readNodeText(el);
      const lower = text.toLowerCase();
      if (
        text &&
        text.length <= 40 &&
        !excluded.has(lower) &&
        !NON_USERNAME_LABELS.has(lower) &&
        !PROGRESS_LINE_RE.test(text)
      ) {
        return text;
      }
    }
  }

  return null;
}

function findProgressElement(
  searchRoot: Element,
  readNodeText: NodeTextReader,
): { el: Element; line: string } | null {
  let found: { el: Element; line: string } | null = null;
  for (const el of walkElements(searchRoot)) {
    const children = el.children ? Array.from(el.children) : [];
    const rawLen = (el.textContent ?? '').length;
    if (children.length > 0 && rawLen > 160) continue;

    const text = readNodeText(el);
    if (text.length > 160) continue;
    const match = PROGRESS_LINE_RE.exec(text);
    if (!match) continue;

    found = { el, line: match[0].trim() };
    if (children.length === 0) return found;
  }
  return found;
}

/**
 * Scrape Kick profile menu / dropdown DOM fields into a `DomProfileSnapshot`.
 */
export function scrapeDomProfileSnapshot(
  doc: Document,
  readNodeText: NodeTextReader = createNodeTextReader(),
): DomProfileSnapshot | null {
  const root = doc.body ?? doc.documentElement;
  if (!root) return null;

  const rootTextLower = (root.textContent ?? '').toLowerCase();
  const hasTowardsLvlSignal =
    rootTextLower.length === 0 || /towards\s*l(?:vl|evel)?/i.test(rootTextLower);
  const hasAnyProfileSignal =
    hasTowardsLvlSignal ||
    rootTextLower.includes('streak') ||
    rootTextLower.includes('freeze') ||
    /\bx\s*\d+\b/i.test(rootTextLower);
  if (!hasAnyProfileSignal) {
    return null;
  }

  const explicitContainer = findExplicitProfileContainer(doc, root, readNodeText);

  let progressMatch =
    hasTowardsLvlSignal && explicitContainer
      ? findProgressElement(explicitContainer, readNodeText)
      : null;
  if (!progressMatch && hasTowardsLvlSignal) {
    progressMatch = findProgressElement(root, readNodeText);
  }

  const progressEl = progressMatch?.el ?? null;
  const progressLine = progressMatch?.line ?? null;

  const container = progressEl
    ? findProfileContainer(progressEl, root, readNodeText)
    : explicitContainer;
  if (!container) {
    return null;
  }

  const elements = walkElements(container);
  let streakText: string | null = null;
  let freezeText: string | null = null;

  for (const el of elements) {
    const hint = getAttrHint(el);
    const hasStreakHint = hint.includes('streak');
    const hasFreezeHint = hint.includes('freeze') || hint.includes('snowflake');
    if (!hasStreakHint && !hasFreezeHint) continue;

    const text = readNodeText(el);
    if (!text) continue;

    if (!streakText && hasStreakHint && /\bx?\s*\d+\b/i.test(text)) {
      const xMatch = /\bx\s*\d+\b/i.exec(text);
      streakText = xMatch ? xMatch[0].replace(/\s+/g, '') : text;
    }
    if (!freezeText && hasFreezeHint && /\b\d+\b/.test(text)) {
      const numMatch = /\b\d+\b/.exec(text);
      freezeText = numMatch ? numMatch[0] : text;
    }
  }

  if (progressEl && !streakText) {
    for (const { text } of getLeafTextElements(container, readNodeText)) {
      if (/^x\s*\d+$/i.test(text)) {
        streakText = text.replace(/\s+/g, '');
        break;
      }
    }
  }

  if (!progressLine && !streakText && !freezeText) {
    return null;
  }

  const username = progressEl
    ? extractUsernameFromContainer(container, progressLine, streakText, freezeText, readNodeText)
    : null;

  return {
    username,
    progressLine,
    streakText,
    freezeText,
  };
}

function findRewardsModalRoot(
  doc: Document,
  readNodeText: NodeTextReader,
): Element | null {
  const root = doc.body ?? doc.documentElement;
  if (!root) return null;

  const rootTextLower = (root.textContent ?? '').toLowerCase();
  if (
    rootTextLower.length > 0 &&
    !rootTextLower.includes('reward') &&
    !rootTextLower.includes('case') &&
    !rootTextLower.includes('resets at') &&
    !rootTextLower.includes('watch time')
  ) {
    return null;
  }

  let best: Element | null = null;
  let bestLen = Number.POSITIVE_INFINITY;
  const all = walkElements(root);

  for (const el of all) {
    const role = (el.getAttribute('role') ?? '').toLowerCase();
    const modal = (el.getAttribute('aria-modal') ?? '').toLowerCase();
    const testId = (el.getAttribute('data-testid') ?? '').toLowerCase();
    const isModalAttr =
      role === 'dialog' ||
      modal === 'true' ||
      testId.includes('reward') ||
      testId.includes('case');
    if (!isModalAttr) continue;

    const text = readNodeText(el);
    if (REWARDS_MODAL_SIGNAL_RE.test(text) && text.length < bestLen) {
      best = el;
      bestLen = text.length;
    }
  }

  if (best) return best;
  if (rootTextLower.length > 0 && !rootTextLower.includes('claim your rewards')) {
    return null;
  }

  for (const el of all) {
    const rawLen = (el.textContent ?? '').length;
    if (rawLen > 2000) continue;
    const text = readNodeText(el);
    if (
      text.length > 0 &&
      text.length < 2000 &&
      /claim your rewards/i.test(text) &&
      (RESET_FOOTER_RE.test(text) || /daily reward|reward case/i.test(text)) &&
      text.length < bestLen
    ) {
      best = el;
      bestLen = text.length;
    }
  }

  return best;
}

function extractRarityDots(
  modalRoot: Element,
  readNodeText: NodeTextReader,
): {
  activeRarityDotIndex: number | null;
  activeRarityColorHint: string | null;
} {
  for (const el of walkElements(modalRoot)) {
    const children = el.children ? Array.from(el.children) : [];
    if (children.length !== 6) continue;

    const looksLikeDotRow =
      getAttrHint(el).includes('rarity') ||
      children.every((child) => readNodeText(child).length <= 24);
    if (!looksLikeDotRow) continue;

    for (let i = 0; i < children.length; i++) {
      const dot = children[i];
      const hint = getAttrHint(dot);
      const isMarkedActive =
        dot.getAttribute('data-active') === 'true' ||
        dot.getAttribute('aria-current') === 'true' ||
        dot.getAttribute('aria-selected') === 'true' ||
        dot.getAttribute('data-selected') === 'true' ||
        /\b(?:active|selected|current|highlight)\b/i.test(hint);

      if (isMarkedActive) {
        const inlineStyle = (dot as unknown as { style?: Record<string, string> }).style;
        const colorHint =
          dot.getAttribute('data-rarity-color') ??
          dot.getAttribute('data-color') ??
          (inlineStyle?.backgroundColor || inlineStyle?.background || inlineStyle?.color || null);
        return {
          activeRarityDotIndex: i,
          activeRarityColorHint: colorHint && colorHint.length > 0 ? colorHint : null,
        };
      }
    }

    const bgColors = children.map((dot) => {
      const inlineStyle = (dot as unknown as { style?: Record<string, string> }).style;
      return (
        dot.getAttribute('data-rarity-color') ??
        inlineStyle?.backgroundColor ??
        inlineStyle?.background ??
        ''
      ).trim();
    });
    const counts = new Map<string, number>();
    for (const c of bgColors) {
      if (c) counts.set(c, (counts.get(c) ?? 0) + 1);
    }
    const uniqueIdx = bgColors.findIndex((c) => c.length > 0 && counts.get(c) === 1);
    if (uniqueIdx >= 0) {
      return {
        activeRarityDotIndex: uniqueIdx,
        activeRarityColorHint: bgColors[uniqueIdx],
      };
    }
  }

  return { activeRarityDotIndex: null, activeRarityColorHint: null };
}

function findShortestMatchingLine(
  elements: readonly Element[],
  pattern: RegExp,
  readNodeText: NodeTextReader,
  maxLen = 180,
): string | null {
  let best: string | null = null;
  for (const el of elements) {
    if (el.tagName.toLowerCase() === 'button') continue;
    const text = readNodeText(el);
    if (!text || text.length > maxLen) continue;
    if (!pattern.test(text)) continue;
    if (best === null || text.length < best.length) {
      best = text;
    }
  }
  return best;
}

/**
 * Scrape Kick's `Claim Your Rewards` / Watch Case modal into a `DomRewardsModalSnapshot`.
 */
export function scrapeDomRewardsModalSnapshot(
  doc: Document,
  readNodeText: NodeTextReader = createNodeTextReader(),
): DomRewardsModalSnapshot | null {
  const modalRoot = findRewardsModalRoot(doc, readNodeText);
  if (!modalRoot) return null;

  const leaves = getLeafTextElements(modalRoot, readNodeText);
  const allElements = walkElements(modalRoot);

  let resetFooterText: string | null = null;
  let caseTitle: string | null = null;
  let subtitleText: string | null = null;
  let outcomeHeading: string | null = null;
  let bonusWatchText: string | null = null;
  let itemTypeText: string | null = null;
  let itemTypeLeafIdx = -1;
  let itemNameText: string | null = null;

  for (const el of allElements) {
    const testId = (el.getAttribute('data-testid') ?? '').toLowerCase();
    if (!testId) continue;
    const text = readNodeText(el);
    if (!text) continue;
    if (!caseTitle && testId.includes('case-title')) caseTitle = text;
    if (!subtitleText && testId.includes('subtitle')) subtitleText = text;
    if (!outcomeHeading && testId.includes('outcome')) outcomeHeading = text;
    if (!bonusWatchText && testId.includes('bonus')) bonusWatchText = text;
    if (!itemTypeText && testId.includes('item-type')) itemTypeText = text;
    if (!itemNameText && (testId.includes('item-name') || testId.includes('reward-name'))) {
      itemNameText = text;
    }
  }

  for (let i = 0; i < leaves.length; i++) {
    const { el, text } = leaves[i];
    const tag = el.tagName.toLowerCase();
    if (tag === 'button') continue;

    if (!resetFooterText && RESET_FOOTER_RE.test(text)) {
      resetFooterText = text;
      continue;
    }
    if (!outcomeHeading && OUTCOME_HEADING_RE.test(text)) {
      outcomeHeading = text;
      continue;
    }
    if (!bonusWatchText && BONUS_WATCH_RE.test(text)) {
      bonusWatchText = text;
      continue;
    }
    if (!subtitleText && SUBTITLE_WATCH_RE.test(text)) {
      subtitleText = text;
      continue;
    }
    if (!itemTypeText && ITEM_TYPE_RE.test(text)) {
      itemTypeText = text;
      itemTypeLeafIdx = i;
      continue;
    }
    if (
      !caseTitle &&
      !/^claim your rewards$/i.test(text) &&
      !RESET_FOOTER_RE.test(text) &&
      (/^(?:daily reward|.+?\breward case\b)$/i.test(text) || tag === 'h2')
    ) {
      caseTitle = text;
    }
  }

  const innerElements = allElements.slice(1);
  if (!resetFooterText) {
    resetFooterText = findShortestMatchingLine(innerElements, RESET_FOOTER_RE, readNodeText);
  }
  if (!outcomeHeading) {
    outcomeHeading = findShortestMatchingLine(innerElements, OUTCOME_HEADING_RE, readNodeText);
  }
  if (!bonusWatchText) {
    bonusWatchText = findShortestMatchingLine(innerElements, BONUS_WATCH_RE, readNodeText);
  }
  if (!subtitleText) {
    subtitleText = findShortestMatchingLine(innerElements, SUBTITLE_WATCH_RE, readNodeText);
  }

  if (!itemNameText && itemTypeLeafIdx >= 0) {
    for (let j = itemTypeLeafIdx + 1; j < leaves.length; j++) {
      const candidate = leaves[j];
      const tag = candidate.el.tagName.toLowerCase();
      if (tag === 'button' || candidate.el.getAttribute('role') === 'button') continue;
      if (
        RESET_FOOTER_RE.test(candidate.text) ||
        OUTCOME_HEADING_RE.test(candidate.text) ||
        BONUS_WATCH_RE.test(candidate.text) ||
        SUBTITLE_WATCH_RE.test(candidate.text) ||
        /^claim your rewards$/i.test(candidate.text) ||
        candidate.text === caseTitle
      ) {
        continue;
      }
      itemNameText = candidate.text;
      break;
    }
  }

  const { activeRarityDotIndex, activeRarityColorHint } = extractRarityDots(
    modalRoot,
    readNodeText,
  );

  const claimButtonAvailable = allElements.some((el) => {
    const tag = el.tagName.toLowerCase();
    const role = (el.getAttribute('role') ?? '').toLowerCase();
    if (tag !== 'button' && role !== 'button') return false;
    const isDisabled =
      (el as HTMLButtonElement).disabled === true ||
      el.getAttribute('aria-disabled') === 'true';
    if (isDisabled) return false;
    const label = `${readNodeText(el)} ${el.getAttribute('aria-label') ?? ''}`.trim();
    return (
      /\b(?:claim(?:\s+(?:reward|case|daily|now))?|open\s+(?:case|reward|daily))\b/i.test(label) &&
      !/^claim your rewards$/i.test(label)
    );
  });

  if (
    !caseTitle &&
    !itemNameText &&
    !resetFooterText &&
    !outcomeHeading &&
    !subtitleText &&
    !claimButtonAvailable
  ) {
    return null;
  }

  return {
    caseTitle,
    subtitleText,
    outcomeHeading,
    bonusWatchText,
    itemTypeText,
    itemNameText,
    activeRarityDotIndex,
    activeRarityColorHint,
    resetFooterText,
    claimButtonAvailable,
  };
}

/**
 * Attach a 300ms-throttled MutationObserver on `doc.body` (plus immediate initial scan)
 * that emits deduplicated profile and rewards-modal DOM snapshots on change.
 */
export function startDomObserver(
  doc: Document,
  onProfile: (snapshot: DomProfileSnapshot) => void,
  onRewards: (snapshot: DomRewardsModalSnapshot) => void,
): () => void {
  let stopped = false;
  let lastProfileKey: string | null = null;
  let lastRewardsKey: string | null = null;
  let lastScanAt = 0;
  let pendingTimer: ReturnType<typeof setTimeout> | null = null;

  const runScan = (): void => {
    if (stopped) return;
    lastScanAt = Date.now();
    const readNodeText = createNodeTextReader();

    const profile = scrapeDomProfileSnapshot(doc, readNodeText);
    if (profile) {
      const key = JSON.stringify(profile);
      if (key !== lastProfileKey) {
        lastProfileKey = key;
        onProfile(profile);
      }
    }

    const rewards = scrapeDomRewardsModalSnapshot(doc, readNodeText);
    if (rewards) {
      const key = JSON.stringify(rewards);
      if (key !== lastRewardsKey) {
        lastRewardsKey = key;
        onRewards(rewards);
      }
    }
  };

  const scheduleScan = (): void => {
    if (stopped || pendingTimer !== null) return;
    const elapsed = Date.now() - lastScanAt;
    const waitMs = Math.max(0, THROTTLE_MS - elapsed);
    pendingTimer = setTimeout(() => {
      pendingTimer = null;
      runScan();
    }, waitMs);
  };

  runScan();

  const observeTarget = doc.body ?? doc.documentElement;
  const ObserverCtor = doc.defaultView?.MutationObserver ?? globalThis.MutationObserver;
  let observer: MutationObserver | null = null;

  if (typeof ObserverCtor === 'function' && observeTarget) {
    observer = new ObserverCtor(() => {
      scheduleScan();
    });
    observer.observe(observeTarget, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
    });
  }

  return () => {
    if (stopped) return;
    stopped = true;
    if (pendingTimer !== null) {
      clearTimeout(pendingTimer);
      pendingTimer = null;
    }
    observer?.disconnect();
    observer = null;
  };
}
