import { BrowserWindow, screen } from 'electron';

/**
 * A custom alert that is hard to miss: a small window in the bottom-right corner
 * that stays above every app (full-screen games and players included), pulses
 * slowly and plays a short chime. Windows banners can be hidden by Do Not Disturb;
 * this can't.
 */
export interface AlertPopupButton {
  id: string;
  label: string;
  primary?: boolean;
}

export interface AlertPopupOptions {
  title: string;
  message: string;
  buttons: AlertPopupButton[];
  /** Close by itself after this long (ms). */
  autoCloseMs?: number;
  onButton(id: string): void;
}

const POPUP_WIDTH = 444;
const POPUP_HEIGHT = 190;
/** Room around the card for its glow. */
const GLOW_SPACE = 22;
const MAX_POPUP_HEIGHT = 420;
const MARGIN = 16;
/** Buttons navigate here; the navigation is cancelled and handled by the main process. */
const BUTTON_ORIGIN = 'https://kt-alert.invalid/';

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** The popup page. Buttons are links to {@link BUTTON_ORIGIN}<id>, caught by the main process. */
export function buildAlertPopupHtml(title: string, message: string, buttons: AlertPopupButton[]): string {
  const buttonHtml = buttons
    .map(
      (b) =>
        `<a class="btn${b.primary ? ' primary' : ''}" href="${BUTTON_ORIGIN}${encodeURIComponent(b.id)}">${escapeHtml(b.label)}</a>`,
    )
    .join('');
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<style>
  html, body { margin: 0; height: 100%; background: transparent; overflow: hidden;
    font-family: "Segoe UI", system-ui, sans-serif; user-select: none; }
  .card { position: absolute; top: ${GLOW_SPACE}px; left: ${GLOW_SPACE}px; right: ${GLOW_SPACE}px;
    box-sizing: border-box; padding: 16px 18px;
    border-radius: 14px; background: #12161b; color: #e8edf2;
    border: 2px solid #53fc18; animation: pulse 2.4s ease-in-out infinite; }
  @keyframes pulse {
    0%, 100% { box-shadow: 0 0 4px 1px rgba(83,252,24,.35); border-color: rgba(83,252,24,.55); }
    50% { box-shadow: 0 0 22px 6px rgba(83,252,24,.75); border-color: rgba(83,252,24,1); }
  }
  .dot { display: inline-block; width: 10px; height: 10px; border-radius: 50%; background: #53fc18;
    margin-right: 8px; animation: dot 1.2s ease-in-out infinite; vertical-align: middle; }
  @keyframes dot { 0%, 100% { opacity: .35; transform: scale(.8); } 50% { opacity: 1; transform: scale(1.15); } }
  h1 { margin: 0 0 6px; font-size: 16px; font-weight: 700; }
  p { margin: 0 0 14px; font-size: 13px; line-height: 1.4; color: #b8c2cc; }
  .row { display: flex; gap: 8px; }
  .btn { flex: 1; text-align: center; padding: 8px 6px; border-radius: 8px; font-size: 13px; font-weight: 600;
    text-decoration: none; color: #e8edf2; background: #232a32; border: 1px solid #333c46; cursor: pointer; }
  .btn:hover { background: #2c353f; }
  .btn.primary { background: #53fc18; color: #0b0e11; border-color: #53fc18; }
  .btn.primary:hover { background: #6bff38; }
  .close { position: absolute; top: 8px; right: 12px; color: #7d8894; text-decoration: none; font-size: 16px; }
</style></head>
<body><div class="card">
  <a class="close" href="${BUTTON_ORIGIN}dismiss" title="Dismiss">&#x2715;</a>
  <h1><span class="dot"></span>${escapeHtml(title)}</h1>
  <p>${escapeHtml(message)}</p>
  <div class="row">${buttonHtml}</div>
</div>
<script>
  try {
    const ctx = new AudioContext();
    const chime = (at, freq) => {
      const osc = ctx.createOscillator(); const gain = ctx.createGain();
      osc.type = 'sine'; osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, ctx.currentTime + at);
      gain.gain.exponentialRampToValueAtTime(0.25, ctx.currentTime + at + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + at + 0.6);
      osc.connect(gain).connect(ctx.destination); osc.start(ctx.currentTime + at); osc.stop(ctx.currentTime + at + 0.65);
    };
    chime(0, 880); chime(0.18, 1320);
  } catch (e) {}
</script>
</body></html>`;
}

let current: BrowserWindow | null = null;

export function closeAlertPopup(): void {
  const win = current;
  current = null;
  if (win && !win.isDestroyed()) win.destroy();
}

export function showAlertPopup(options: AlertPopupOptions): void {
  closeAlertPopup();
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const win = new BrowserWindow({
    width: POPUP_WIDTH,
    height: POPUP_HEIGHT,
    x: area.x + area.width - POPUP_WIDTH - MARGIN,
    y: area.y + area.height - POPUP_HEIGHT - MARGIN,
    frame: false,
    transparent: true,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      autoplayPolicy: 'no-user-gesture-required',
    },
  });
  current = win;
  // Above full-screen apps too.
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, url) => {
    event.preventDefault();
    if (!url.startsWith(BUTTON_ORIGIN)) return;
    const id = decodeURIComponent(url.slice(BUTTON_ORIGIN.length).replace(/\/$/, ''));
    closeAlertPopup();
    if (id !== 'dismiss') options.onButton(id);
  });
  const timer = options.autoCloseMs
    ? setTimeout(() => {
        if (current === win) closeAlertPopup();
      }, options.autoCloseMs)
    : null;
  win.on('closed', () => {
    if (timer) clearTimeout(timer);
    if (current === win) current = null;
  });
  win.once('ready-to-show', async () => {
    if (win.isDestroyed()) return;
    // Fit the window to the card, so a long message never gets cut off.
    const cardHeight = await win.webContents
      .executeJavaScript('Math.ceil(document.querySelector(".card").getBoundingClientRect().height)', false)
      .catch(() => null);
    if (win.isDestroyed()) return;
    if (typeof cardHeight === 'number' && cardHeight > 0) {
      const height = Math.min(MAX_POPUP_HEIGHT, cardHeight + GLOW_SPACE * 2);
      win.setBounds({
        x: area.x + area.width - POPUP_WIDTH - MARGIN,
        y: area.y + area.height - height - MARGIN,
        width: POPUP_WIDTH,
        height,
      });
    }
    // Show without taking focus away from a game or player.
    win.showInactive();
    win.flashFrame(true);
  });
  void win.loadURL(
    `data:text/html;charset=utf-8,${encodeURIComponent(buildAlertPopupHtml(options.title, options.message, options.buttons))}`,
  );
}
