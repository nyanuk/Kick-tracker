import type { DomProfileSnapshot, DomRewardsModalSnapshot } from '@kick-tracker/core';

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

const NON_USERNAME_SEGMENTS = new Set([
  'browse',
  'categories',
  'category',
  'dashboard',
  'login',
  'register',
  'signup',
  'auth',
  'settings',
  'account',
  'profile',
  'subscriptions',
  'wallet',
  'transactions',
  'following',
  'followed',
  'clips',
  'search',
  'terms',
  'privacy',
  'help',
  'about',
  'notifications',
  'messages',
  'logout',
]);

const NON_USERNAME_LABELS = new Set([
  'channel',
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
]);

function getNodeText(el: Element | null | undefined): string {
  if (!el) return '';
  const direct = (el.textContent ?? '').trim();
  const children = el.children ? Array.from(el.children) : [];
  if (children.length === 0) {
    return direct;
  }

  const childTexts = children
    .map((child) => getNodeText(child))
    .filter((s) => s.length > 0);
  const childJoined = childTexts.join(' ').trim();

  if (direct.length === 0) {
    return childJoined;
  }
  const childConcat = childTexts.join('');
  if (direct === childConcat && childJoined.length > direct.length) {
    return childJoined;
  }
  return direct;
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

function getLeafTextElements(root: Element): Array<{ el: Element; text: string }> {
  const leaves: Array<{ el: Element; text: string }> = [];
  for (const el of walkElements(root)) {
    const children = el.children ? Array.from(el.children) : [];
    const ownText = (el.textContent ?? '').trim();
    if (children.length === 0 && ownText.length > 0) {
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

function findProfileContainer(progressEl: Element, docBody: Element): Element {
  let current: Element | null = progressEl.parentElement;
  let best = progressEl.parentElement ?? progressEl;

  for (let depth = 0; depth < 6 && current && current !== docBody; depth++) {
    const hint = getAttrHint(current);
    if (
      hint.includes('menu') ||
      hint.includes('dialog') ||
      hint.includes('profile') ||
      hint.includes('popper') ||
      current.hasAttribute('data-radix-popper-content-wrapper')
    ) {
      return current;
    }
    const textLen = getNodeText(current).length;
    if (textLen > 0 && textLen <= 500) {
      best = current;
    }
    current = current.parentElement;
  }

  return best;
}

function extractUsernameFromContainer(
  container: Element,
  progressLine: string | null,
  streakText: string | null,
  freezeText: string | null,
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
      const text = getNodeText(el);
      if (text && !excluded.has(text.toLowerCase())) {
        return text;
      }
    }
  }

  for (const el of all) {
    if (el.tagName.toLowerCase() !== 'a') continue;
    const href = el.getAttribute('href') ?? '';
    const match = /^\/([a-z0-9_-]{2,40})\/?$/i.exec(href.trim());
    if (match && !NON_USERNAME_SEGMENTS.has(match[1].toLowerCase())) {
      const text = getNodeText(el);
      if (text && !NON_USERNAME_LABELS.has(text.toLowerCase())) {
        return text;
      }
      return match[1];
    }
  }

  for (const el of all) {
    const tag = el.tagName.toLowerCase();
    if (tag === 'h1' || tag === 'h2' || tag === 'h3' || tag === 'strong' || tag === 'b') {
      const text = getNodeText(el);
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

/**
 * Scrape Kick profile menu / dropdown DOM fields into a `DomProfileSnapshot`.
 */
export function scrapeDomProfileSnapshot(doc: Document): DomProfileSnapshot | null {
  const root = doc.body ?? doc.documentElement;
  if (!root) return null;

  let progressEl: Element | null = null;
  let progressLine: string | null = null;

  for (const el of walkElements(root)) {
    const children = el.children ? Array.from(el.children) : [];
    const text = getNodeText(el);
    const match = PROGRESS_LINE_RE.exec(text);
    if (!match) continue;
    // Prefer the deepest/shortest element containing the progress line.
    if (children.length === 0 || text.length <= 80) {
      progressEl = el;
      progressLine = match[0].trim();
      if (children.length === 0) break;
    }
  }

  const container = progressEl ? findProfileContainer(progressEl, root) : root;
  const elements = walkElements(container);

  let streakText: string | null = null;
  let freezeText: string | null = null;

  for (const el of elements) {
    const hint = getAttrHint(el);
    const text = getNodeText(el);
    if (!text) continue;

    if (!streakText && hint.includes('streak') && /\bx?\s*\d+\b/i.test(text)) {
      const xMatch = /\bx\s*\d+\b/i.exec(text);
      streakText = xMatch ? xMatch[0].replace(/\s+/g, '') : text;
    }
    if (!freezeText && (hint.includes('freeze') || hint.includes('snowflake')) && /\b\d+\b/.test(text)) {
      const numMatch = /\b\d+\b/.exec(text);
      freezeText = numMatch ? numMatch[0] : text;
    }
  }

  if (progressEl && !streakText) {
    for (const { text } of getLeafTextElements(container)) {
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
    ? extractUsernameFromContainer(container, progressLine, streakText, freezeText)
    : null;

  return {
    username,
    progressLine,
    streakText,
    freezeText,
  };
}

function findRewardsModalRoot(doc: Document): Element | null {
  const root = doc.body ?? doc.documentElement;
  if (!root) return null;

  const candidates = walkElements(root).filter((el) => {
    const role = (el.getAttribute('role') ?? '').toLowerCase();
    const modal = (el.getAttribute('aria-modal') ?? '').toLowerCase();
    const testId = (el.getAttribute('data-testid') ?? '').toLowerCase();
    return (
      role === 'dialog' ||
      modal === 'true' ||
      testId.includes('reward') ||
      testId.includes('case')
    );
  });

  let best: Element | null = null;
  let bestLen = Number.POSITIVE_INFINITY;

  for (const candidate of candidates) {
    const text = getNodeText(candidate);
    if (REWARDS_MODAL_SIGNAL_RE.test(text) && text.length < bestLen) {
      best = candidate;
      bestLen = text.length;
    }
  }

  if (best) return best;

  for (const el of walkElements(root)) {
    const text = getNodeText(el);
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

function extractRarityDots(modalRoot: Element): {
  activeRarityDotIndex: number | null;
  activeRarityColorHint: string | null;
} {
  for (const el of walkElements(modalRoot)) {
    const children = el.children ? Array.from(el.children) : [];
    if (children.length !== 6) continue;

    // Avoid mistaking general layout containers with 6 text-heavy rows for rarity dots.
    const looksLikeDotRow =
      getAttrHint(el).includes('rarity') ||
      children.every((child) => getNodeText(child).length <= 24);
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

    // Fallback: detect single uniquely colored dot among 6 siblings.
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
  maxLen = 180,
): string | null {
  let best: string | null = null;
  for (const el of elements) {
    if (el.tagName.toLowerCase() === 'button') continue;
    const text = getNodeText(el);
    if (!text || text.length > maxLen) continue;
    const match = pattern.exec(text);
    if (!match) continue;
    if (best === null || text.length < best.length) {
      best = text;
    }
  }
  return best;
}

/**
 * Scrape Kick's `Claim Your Rewards` / Watch Case modal into a `DomRewardsModalSnapshot`.
 */
export function scrapeDomRewardsModalSnapshot(doc: Document): DomRewardsModalSnapshot | null {
  const modalRoot = findRewardsModalRoot(doc);
  if (!modalRoot) return null;

  const leaves = getLeafTextElements(modalRoot);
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
    const text = getNodeText(el);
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
  if (!resetFooterText) resetFooterText = findShortestMatchingLine(innerElements, RESET_FOOTER_RE);
  if (!outcomeHeading) outcomeHeading = findShortestMatchingLine(innerElements, OUTCOME_HEADING_RE);
  if (!bonusWatchText) bonusWatchText = findShortestMatchingLine(innerElements, BONUS_WATCH_RE);
  if (!subtitleText) subtitleText = findShortestMatchingLine(innerElements, SUBTITLE_WATCH_RE);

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

  const { activeRarityDotIndex, activeRarityColorHint } = extractRarityDots(modalRoot);

  const claimButtonAvailable = allElements.some((el) => {
    const tag = el.tagName.toLowerCase();
    const role = (el.getAttribute('role') ?? '').toLowerCase();
    if (tag !== 'button' && role !== 'button') return false;
    const isDisabled =
      (el as HTMLButtonElement).disabled === true ||
      el.getAttribute('aria-disabled') === 'true';
    if (isDisabled) return false;
    const label = `${getNodeText(el)} ${el.getAttribute('aria-label') ?? ''}`.trim();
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

    const profile = scrapeDomProfileSnapshot(doc);
    if (profile) {
      const key = JSON.stringify(profile);
      if (key !== lastProfileKey) {
        lastProfileKey = key;
        onProfile(profile);
      }
    }

    const rewards = scrapeDomRewardsModalSnapshot(doc);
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
