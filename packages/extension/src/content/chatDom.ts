import type { ChatObservation } from '@kick-tracker/core';

/**
 * Everything that depends on Kick's chat markup lives here. Checked against
 * kick.com on 2026-12-11: the composer is a Lexical contenteditable, and each
 * rendered line is a virtualized `[data-index]` row.
 */
const CHAT_INPUT = '[data-testid="chat-input"][contenteditable="true"]';
const SEND_BUTTON = '#send-message-button';
const LOGIN_BUTTON = '[data-testid="login"]';
const CHAT_ROWS = '#chatroom-messages [data-index]';
const ROW_SENDER = 'button[title]';
const ROW_CONTENT = 'span.font-normal';

function findChatInput(doc: Document): HTMLElement | null {
  return doc.querySelector<HTMLElement>(CHAT_INPUT);
}

/** Emotes may render as images, so text alone does not prove the box is empty. */
function isComposerEmpty(input: HTMLElement): boolean {
  return (input.textContent ?? '').trim() === '' && input.querySelector('img') === null;
}

/**
 * True when a line could be typed right now. The composer is rendered for
 * signed-out visitors too, and a non-empty one holds the user's own draft,
 * which must never be overwritten or sent.
 */
export function isChatReady(doc: Document): boolean {
  const input = findChatInput(doc);
  return input !== null && doc.querySelector(LOGIN_BUTTON) === null && isComposerEmpty(input);
}

export interface SendChatResult {
  ok: boolean;
  error?: string;
}

type Sleep = (ms: number) => Promise<void>;

const defaultSleep: Sleep = (ms) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

async function clearComposer(doc: Document, input: HTMLElement, sleep: Sleep): Promise<void> {
  input.focus();
  doc.execCommand('selectAll');
  await sleep(100); // Lexical picks the selection up asynchronously
  input.dispatchEvent(
    new InputEvent('beforeinput', {
      bubbles: true,
      cancelable: true,
      inputType: 'deleteContentBackward',
    }),
  );
}

/**
 * Type `text` into Kick's chat box and press send. Fails, and empties the box
 * again, when Kick keeps the text (slow mode, subscribers-only, timeout, ban).
 */
export async function sendChatMessage(
  doc: Document,
  text: string,
  sleep: Sleep = defaultSleep,
): Promise<SendChatResult> {
  const input = findChatInput(doc);
  if (!input || !isChatReady(doc)) {
    return { ok: false, error: 'Chat box is not available.' };
  }

  const previousFocus = doc.activeElement as HTMLElement | null;
  try {
    input.focus();
    doc.execCommand('insertText', false, text);
    await sleep(250); // Lexical commits the text asynchronously
    if (isComposerEmpty(input)) {
      return { ok: false, error: 'Could not type into the chat box.' };
    }

    const button = doc.querySelector<HTMLButtonElement>(SEND_BUTTON);
    if (!button || button.disabled) {
      await clearComposer(doc, input, sleep);
      return { ok: false, error: 'The chat send button is not available.' };
    }
    button.click();

    for (let waited = 0; waited < 3000; waited += 250) {
      await sleep(250);
      if (isComposerEmpty(input)) {
        return { ok: true };
      }
    }
    await clearComposer(doc, input, sleep);
    return { ok: false, error: 'Kick did not accept the message.' };
  } finally {
    if (previousFocus && previousFocus !== input && previousFocus !== doc.body) {
      previousFocus.focus?.();
    } else {
      input.blur();
    }
  }
}

/** Flatten a rendered line back to what was typed, emotes as `[emote:id:name]`. */
function readLineText(node: Node): string {
  if (node.nodeType === 3) {
    return node.textContent ?? '';
  }
  const el = node as Element;
  const emoteId = el.getAttribute?.('data-emote-id');
  if (emoteId) {
    return ` [emote:${emoteId}:${el.getAttribute('data-emote-name') ?? ''}] `;
  }
  return Array.from(node.childNodes).map(readLineText).join('');
}

export interface ChatLine extends Omit<ChatObservation, 'at'> {
  key: string; // stable while the row is rendered, unique per message
}

/** Read the chat lines currently rendered, oldest first. */
export function readChatLines(doc: Document): ChatLine[] {
  const lines: ChatLine[] = [];
  for (const row of Array.from(doc.querySelectorAll(CHAT_ROWS))) {
    const sender = row.querySelector(ROW_SENDER)?.getAttribute('title')?.trim() ?? '';
    const content = row.querySelector(ROW_CONTENT);
    const text = content ? readLineText(content).replace(/\s+/g, ' ').trim() : '';
    if (!sender || !text) continue;
    lines.push({ key: `${row.getAttribute('data-index')}|${sender}|${text}`, sender, text });
  }
  return lines;
}
