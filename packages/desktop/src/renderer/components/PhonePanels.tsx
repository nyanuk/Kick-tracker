import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import type { AutoChatMention } from '@kick-tracker/core';
import type { PhoneLinkConfig } from '../../shared/desktopConfig.js';
import type { DesktopRendererAction, PhoneLinkStatus } from '../../shared/ipc.js';
import {
  EXTERNAL_LINK_REL,
  formatDateTimeCompact,
  type DesktopActionOutcome,
} from '../desktopView.js';

/** Where the phone app's installer is published. */
export const PHONE_APP_DOWNLOAD_URL =
  'https://github.com/nyanuk/kick-tracker-remote/releases/latest';

type Dispatch = (action: DesktopRendererAction) => Promise<DesktopActionOutcome>;

/** What the pairing QR code holds; must match the phone app's parser. */
export function phonePairingUri(config: PhoneLinkConfig): string {
  const params = new URLSearchParams({ r: config.relayUrl, t: config.topic, k: config.key });
  return `kicktracker://pair?${params.toString()}`;
}

function QrCode({ text }: { text: string }) {
  const [svg, setSvg] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    QRCode.toString(text, { type: 'svg', margin: 2, errorCorrectionLevel: 'M' })
      .then((markup) => {
        if (!cancelled) setSvg(markup);
      })
      .catch(() => {
        if (!cancelled) setSvg(null);
      });
    return () => {
      cancelled = true;
    };
  }, [text]);
  return (
    <div
      className="kd-qr"
      role="img"
      aria-label="Pairing code for the phone app"
      // The SVG comes from the qrcode library, built from our own pairing link.
      dangerouslySetInnerHTML={svg ? { __html: svg } : undefined}
    />
  );
}

function PingRow({ ping, onDispatch }: { ping: AutoChatMention; onDispatch: Dispatch }) {
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const send = async (): Promise<void> => {
    if (!draft?.trim()) return;
    setBusy(true);
    setError(null);
    const res = await onDispatch({
      type: 'AUTO_CHAT_REPLY',
      channelSlug: ping.channelSlug,
      text: draft,
      mentionId: ping.id,
    });
    setBusy(false);
    if (res.ok) setDraft(null);
    else setError(res.error);
  };

  return (
    <div className="kd-ping">
      <div className="kd-row" style={{ justifyContent: 'flex-start', gap: '8px', flexWrap: 'wrap' }}>
        <strong>{ping.sender}</strong>
        <span className="kd-meta-sm">
          {ping.kind === 'reply' ? 'replied to you' : 'mentioned you'} in {ping.channelSlug} ·{' '}
          {formatDateTimeCompact(ping.at)}
        </span>
        {ping.answeredAt ? (
          <span className="kd-badge kd-pill-muted">answered</span>
        ) : (
          <span className="kd-badge kd-pill-live">new</span>
        )}
        {draft === null && (
          <button
            type="button"
            className="kd-btn kd-btn-sm"
            style={{ marginLeft: 'auto' }}
            onClick={() => setDraft(`@${ping.sender} `)}
          >
            Reply
          </button>
        )}
      </div>
      <div className="kd-ping-text">{ping.text}</div>
      {draft !== null && (
        <div className="kd-row" style={{ gap: '6px' }}>
          <input
            type="text"
            className="kd-input"
            aria-label={`Reply to ${ping.sender}`}
            autoFocus
            maxLength={500}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void send();
              if (e.key === 'Escape') {
                e.preventDefault();
                setDraft(null);
              }
            }}
          />
          <button
            type="button"
            className="kd-btn kd-btn-primary kd-btn-sm"
            disabled={busy || !draft.trim()}
            onClick={() => void send()}
          >
            {busy ? 'Sending…' : 'Send'}
          </button>
          <button type="button" className="kd-btn kd-btn-sm" onClick={() => setDraft(null)}>
            Cancel
          </button>
        </div>
      )}
      {error && <div className="kd-alert">{error}</div>}
    </div>
  );
}

/** Everyone who pinged the account while Auto-Chat was on, newest first. */
export function PingsPanel({
  mentions,
  onDispatch,
}: {
  mentions: AutoChatMention[];
  onDispatch: Dispatch;
}) {
  return (
    <>
      <div className="kd-row">
        <span className="kd-meta-sm">
          Caught while Auto-Chat is on: an @mention of your name, or a reply to your message.
        </span>
        {mentions.length > 0 && (
          <button
            type="button"
            className="kd-btn kd-btn-sm"
            onClick={() => void onDispatch({ type: 'AUTO_CHAT_CLEAR_MENTIONS' })}
          >
            Clear list
          </button>
        )}
      </div>
      {mentions.length === 0 ? (
        <div className="kd-muted" style={{ fontSize: '12px' }}>Nobody has pinged you yet.</div>
      ) : (
        <div className="kd-stack" style={{ gap: '8px' }}>
          {[...mentions].reverse().map((ping) => (
            <PingRow key={ping.id} ping={ping} onDispatch={onDispatch} />
          ))}
        </div>
      )}
    </>
  );
}

const PHONE_STATE_LABEL: Record<PhoneLinkStatus['state'], string> = {
  off: 'Not paired',
  connecting: 'Connecting',
  online: 'Connected',
  error: 'Problem',
};

export function phoneSummary(config: PhoneLinkConfig | null, status?: PhoneLinkStatus): string {
  if (!config) return 'Not paired';
  return status ? PHONE_STATE_LABEL[status.state] : 'Paired';
}

/** Pair the phone app, see the link state, send a test. */
export function PhonePanel({
  config,
  status,
  onDispatch,
}: {
  config: PhoneLinkConfig | null;
  status?: PhoneLinkStatus;
  onDispatch: Dispatch;
}) {
  const [showCode, setShowCode] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (action: DesktopRendererAction, okText: string): Promise<boolean> => {
    setBusy(true);
    setMessage(null);
    const res = await onDispatch(action);
    setBusy(false);
    setMessage(res.ok ? { ok: true, text: okText } : { ok: false, text: res.error });
    return res.ok;
  };

  const download = (
    <a href={PHONE_APP_DOWNLOAD_URL} target="_blank" rel={EXTERNAL_LINK_REL}>
      Kick Tracker Remote
    </a>
  );

  if (!config) {
    return (
      <>
        <ol className="kd-steps">
          <li>Install {download} on your phone.</li>
          <li>Click <strong>Pair phone</strong> below.</li>
          <li>In the phone app, tap <strong>Scan code</strong> and point it at the code.</li>
        </ol>
        <div>
          <button
            type="button"
            className="kd-btn kd-btn-primary"
            disabled={busy}
            onClick={async () => {
              if (await run({ type: 'PHONE_LINK_PAIR' }, 'Scan the code with the phone app.')) {
                setShowCode(true);
              }
            }}
          >
            Pair phone
          </button>
        </div>
        <div className="kd-meta-sm">
          Pings and replies go through the free ntfy.sh relay, encrypted with a key that only
          this PC and your phone have.
        </div>
        {message && (
          <div className={message.ok ? 'kd-alert kd-alert-success' : 'kd-alert'}>{message.text}</div>
        )}
      </>
    );
  }

  return (
    <>
      <div className="kd-row" style={{ justifyContent: 'flex-start', gap: '10px', flexWrap: 'wrap' }}>
        <span
          className={
            status?.state === 'online' ? 'kd-badge kd-pill-live' : 'kd-badge kd-pill-muted'
          }
        >
          {phoneSummary(config, status)}
        </span>
        <span className="kd-meta-sm" role="status">
          {status?.detail ?? ''}
          {status?.lastPhoneSeenAt
            ? ` Phone last seen ${formatDateTimeCompact(status.lastPhoneSeenAt)}.`
            : ' The phone has not checked in yet.'}
        </span>
      </div>
      {showCode && (
        <div className="kd-row" style={{ justifyContent: 'flex-start', gap: '16px', flexWrap: 'wrap' }}>
          <QrCode text={phonePairingUri(config)} />
          <div className="kd-meta-sm" style={{ maxWidth: '320px' }}>
            In {download}, tap <strong>Scan code</strong> and point the camera here. Anyone who
            sees this code can read your pings and post in chat as you, so hide it when done.
          </div>
        </div>
      )}
      <div className="kd-row" style={{ justifyContent: 'flex-start', gap: '8px', flexWrap: 'wrap' }}>
        <button type="button" className="kd-btn kd-btn-sm" onClick={() => setShowCode((v) => !v)}>
          {showCode ? 'Hide code' : 'Show pairing code'}
        </button>
        <button
          type="button"
          className="kd-btn kd-btn-sm"
          disabled={busy}
          onClick={() => void run({ type: 'PHONE_LINK_TEST' }, 'Test sent. Your phone should show it now.')}
        >
          Send test to phone
        </button>
        <button
          type="button"
          className="kd-btn kd-btn-sm"
          disabled={busy}
          onClick={async () => {
            if (await run({ type: 'PHONE_LINK_UNPAIR' }, 'Phone unpaired.')) setShowCode(false);
          }}
        >
          Unpair
        </button>
      </div>
      {message && (
        <div className={message.ok ? 'kd-alert kd-alert-success' : 'kd-alert'}>{message.text}</div>
      )}
    </>
  );
}
