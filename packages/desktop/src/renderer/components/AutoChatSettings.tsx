import { useEffect, useState } from 'react';
import {
  createDefaultAutoChatState,
  parseAutoChatLines,
  type AutoChatConfig,
  type AutoChatCopycatConfig,
  type AutoChatState,
} from '@kick-tracker/core';
import type { DesktopRendererAction } from '../../shared/ipc.js';
import { formatDateTimeCompact, type DesktopActionOutcome } from '../desktopView.js';
import { CollapsibleSection } from './CollapsibleSection.js';

export interface AutoChatSettingsProps {
  autoChat: AutoChatState | undefined;
  /** Live line from the engine: what it is waiting for, or why a send failed. */
  status: string | null;
  defaultOpen?: boolean;
  onDispatch: (action: DesktopRendererAction) => Promise<DesktopActionOutcome>;
}

interface NumberFieldProps {
  label: string;
  value: number;
  min: number;
  max: number;
  onCommit: (value: number) => void;
}

/** Number input that saves when the user leaves the field, not per keystroke. */
function NumberField({ label, value, min, max, onCommit }: NumberFieldProps) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);

  const commit = (): void => {
    const parsed = Number(draft);
    if (draft.trim() === '' || !Number.isFinite(parsed)) {
      setDraft(String(value));
      return;
    }
    const next = Math.min(max, Math.max(min, Math.round(parsed)));
    setDraft(String(next));
    if (next !== value) onCommit(next);
  };

  return (
    <label className="kd-field">
      <span>{label}</span>
      <input
        type="number"
        min={min}
        max={max}
        step={1}
        className="kd-input kd-mono"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
      />
    </label>
  );
}

export function AutoChatSettings({
  autoChat,
  status,
  defaultOpen,
  onDispatch,
}: AutoChatSettingsProps) {
  const { config, runtime } = autoChat ?? createDefaultAutoChatState();
  const savedMessages = config.messages.join('\n');
  const savedChannels = config.channels.join(', ');
  const [messagesDraft, setMessagesDraft] = useState(savedMessages);
  const [channelsDraft, setChannelsDraft] = useState(savedChannels);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  useEffect(() => setMessagesDraft(savedMessages), [savedMessages]);
  useEffect(() => setChannelsDraft(savedChannels), [savedChannels]);

  const run = async (action: DesktopRendererAction): Promise<void> => {
    setError(null);
    const res = await onDispatch(action);
    if (!res.ok) setError(res.error);
  };
  const update = (patch: Partial<AutoChatConfig>): void =>
    void run({ type: 'AUTO_CHAT_UPDATE_CONFIG', patch });
  const sendNow = async (): Promise<void> => {
    setSending(true);
    await run({ type: 'AUTO_CHAT_SEND_NOW' }).finally(() => setSending(false));
  };
  const updateCopycat = (patch: Partial<AutoChatCopycatConfig>): void =>
    update({ copycat: { ...config.copycat, ...patch } });

  const recentSends = runtime.log.slice(-10).reverse();

  return (
    <CollapsibleSection
      title="Auto-Chat"
      subtitle="Posts your messages in Kick chat from this app, on a schedule. Off by default."
      defaultOpen={defaultOpen}
      summaryRight={
        <span
          className={
            config.enabled ? 'kd-badge kd-pill-live kd-mono' : 'kd-badge kd-pill-muted kd-mono'
          }
        >
          Auto-Chat: {config.enabled ? 'ON' : 'OFF'}
        </span>
      }
    >
      <div className="kd-alert kd-alert-warn" style={{ marginBottom: '12px' }}>
        <strong>Risk:</strong> Moderators or Kick can time out or ban accounts for automated
        messages. Keep the count low.
      </div>

      <div className="kd-stack" style={{ gap: '12px' }}>
        <label className="kd-toggle-row">
          <div>
            <div style={{ fontWeight: 700 }}>Send messages for me</div>
            <div className="kd-meta-sm" role="status">
              {status ?? 'Uses the Kick account you are signed in to here.'}
            </div>
          </div>
          <input
            type="checkbox"
            checked={config.enabled}
            onChange={(e) => update({ enabled: e.target.checked })}
          />
        </label>

        <label className="kd-field">
          <span>Messages (one per line, sent in order)</span>
          <textarea
            rows={5}
            className="kd-input"
            value={messagesDraft}
            onChange={(e) => setMessagesDraft(e.target.value)}
            onBlur={() => {
              if (messagesDraft !== savedMessages) {
                update({ messages: parseAutoChatLines(messagesDraft) });
              }
            }}
          />
        </label>

        <label className="kd-field">
          <span>Only in these channels (comma separated, empty = the one the app is watching)</span>
          <input
            type="text"
            className="kd-input"
            value={channelsDraft}
            onChange={(e) => setChannelsDraft(e.target.value)}
            onBlur={() => {
              if (channelsDraft !== savedChannels) {
                update({ channels: channelsDraft.split(/[\s,]+/) });
              }
            }}
          />
        </label>

        <div className="kd-grid-2">
          <NumberField
            label="Minutes between messages"
            value={config.intervalMinutes}
            min={1}
            max={720}
            onCommit={(intervalMinutes) => update({ intervalMinutes })}
          />
          <NumberField
            label="Max messages per channel per day"
            value={config.maxPerSession}
            min={0}
            max={100}
            onCommit={(maxPerSession) => update({ maxPerSession })}
          />
          <NumberField
            label="Wait before the first message (seconds)"
            value={config.startDelaySeconds}
            min={0}
            max={3600}
            onCommit={(startDelaySeconds) => update({ startDelaySeconds })}
          />
        </div>

        <label className="kd-toggle-row">
          <div style={{ fontWeight: 600 }}>Only while the stream is live</div>
          <input
            type="checkbox"
            checked={config.liveOnly}
            onChange={(e) => update({ liveOnly: e.target.checked })}
          />
        </label>

        <label className="kd-toggle-row">
          <div>
            <div style={{ fontWeight: 600 }}>Copy what chat is repeating</div>
            <div className="kd-meta-sm">
              When several people post the same short message or emote, post it too. Links,
              mentions and commands are never copied.
            </div>
          </div>
          <input
            type="checkbox"
            checked={config.copycat.enabled}
            onChange={(e) => updateCopycat({ enabled: e.target.checked })}
          />
        </label>

        {config.copycat.enabled && (
          <div className="kd-grid-2">
            <NumberField
              label="Different people posting it"
              value={config.copycat.minDistinctSenders}
              min={2}
              max={50}
              onCommit={(minDistinctSenders) => updateCopycat({ minDistinctSenders })}
            />
            <NumberField
              label="Within (seconds)"
              value={config.copycat.windowSeconds}
              min={5}
              max={600}
              onCommit={(windowSeconds) => updateCopycat({ windowSeconds })}
            />
            <NumberField
              label="Then wait before copying (seconds)"
              value={config.copycat.delaySeconds}
              min={0}
              max={600}
              onCommit={(delaySeconds) => updateCopycat({ delaySeconds })}
            />
            <NumberField
              label="Max copies per channel per day"
              value={config.copycat.maxPerSession}
              min={0}
              max={50}
              onCommit={(maxPerSession) => updateCopycat({ maxPerSession })}
            />
          </div>
        )}

        <div className="kd-row" style={{ justifyContent: 'flex-start', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="kd-btn kd-btn-sm"
            disabled={sending || config.messages.length === 0}
            onClick={() => void sendNow()}
          >
            {sending ? 'Sending…' : 'Send one now'}
          </button>
          <span className="kd-meta-sm">
            Posts your next message for real in{' '}
            {config.channels[0] ?? 'the channel the app is watching'}.
          </span>
        </div>
        {error && <div className="kd-alert">{error}</div>}

        {recentSends.length > 0 && (
          <div className="kd-subcard">
            <div className="kd-row" style={{ marginBottom: '8px' }}>
              <strong style={{ fontSize: '13px' }}>Recently sent</strong>
              <button
                type="button"
                className="kd-btn kd-btn-sm"
                onClick={() => void run({ type: 'AUTO_CHAT_CLEAR_LOG' })}
              >
                Clear list
              </button>
            </div>
            {recentSends.map((entry) => (
              <div key={`${entry.at}-${entry.text}`} style={{ fontSize: '12px' }}>
                <span className="kd-muted kd-mono">{formatDateTimeCompact(entry.at)}</span>{' '}
                {entry.channelSlug}: {entry.text}
                {entry.source === 'copycat' && <span className="kd-muted"> (copied)</span>}
              </div>
            ))}
          </div>
        )}
      </div>
    </CollapsibleSection>
  );
}
