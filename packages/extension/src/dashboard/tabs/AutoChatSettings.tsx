import { useEffect, useState } from 'react';
import {
  createDefaultAutoChatState,
  parseAutoChatLines,
  type AutoChatConfig,
  type AutoChatCopycatConfig,
  type AutoChatState,
} from '@kick-tracker/core';
import { KICK_THEME } from '../../shared/theme.js';
import { formatDateTimeCompact, type SubmitManualRewardResult } from '../../shared/trackerView.js';

export interface AutoChatSettingsProps {
  autoChat: AutoChatState | undefined;
  onUpdateConfig: (patch: Partial<AutoChatConfig>) => Promise<SubmitManualRewardResult>;
  onClearLog: () => Promise<SubmitManualRewardResult>;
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

export function AutoChatSettings({ autoChat, onUpdateConfig, onClearLog }: AutoChatSettingsProps) {
  const { config, runtime } = autoChat ?? createDefaultAutoChatState();
  const savedMessages = config.messages.join('\n');
  const savedChannels = config.channels.join(', ');
  const [messagesDraft, setMessagesDraft] = useState(savedMessages);
  const [channelsDraft, setChannelsDraft] = useState(savedChannels);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => setMessagesDraft(savedMessages), [savedMessages]);
  useEffect(() => setChannelsDraft(savedChannels), [savedChannels]);

  const run = async (action: Promise<SubmitManualRewardResult>): Promise<void> => {
    setError(null);
    const res = await action;
    if (!res.ok) setError(res.error);
  };
  const update = (patch: Partial<AutoChatConfig>): void => void run(onUpdateConfig(patch));
  const updateCopycat = (patch: Partial<AutoChatCopycatConfig>): void =>
    update({ copycat: { ...config.copycat, ...patch } });

  const recentSends = runtime.log.slice(-10).reverse();

  return (
    <section
      className="kd-card"
      style={{ background: KICK_THEME.card, borderColor: KICK_THEME.border }}
    >
      <div style={{ marginBottom: '10px' }}>
        <h2 className="kd-section-title">Auto-Chat</h2>
        <p className="kd-muted kd-subtext">
          Posts your messages in chat while you have a channel open. You must be signed in to Kick
          and the chat panel must be visible. Changes reach open tabs within 15 seconds.
        </p>
      </div>

      {error && <div className="kd-alert">{error}</div>}

      <div
        className="kd-alert"
        style={{
          background: 'rgba(245, 158, 11, 0.12)',
          borderColor: 'rgba(245, 158, 11, 0.45)',
          color: '#FDE68A',
          marginBottom: '12px',
        }}
      >
        <strong>Risk:</strong> Moderators or Kick can time out or ban accounts for automated
        messages. Keep the count low.
      </div>

      <div className="kd-stack" style={{ gap: '12px' }}>
        <label className="kd-toggle-row">
          <div>
            <div style={{ fontWeight: 700 }}>Send messages for me</div>
            <div className="kd-muted" style={{ fontSize: '11px' }}>
              Off by default.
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
          <span>Only in these channels (comma separated, empty = every channel you open)</span>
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
          <div style={{ fontWeight: 600 }}>Only while the stream is live and playing</div>
          <input
            type="checkbox"
            checked={config.requirePlaying}
            onChange={(e) => update({ requirePlaying: e.target.checked })}
          />
        </label>

        <label className="kd-toggle-row">
          <div>
            <div style={{ fontWeight: 600 }}>Copy what chat is repeating</div>
            <div className="kd-muted" style={{ fontSize: '11px' }}>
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

        {recentSends.length > 0 && (
          <div className="kd-subcard">
            <div className="kd-row" style={{ marginBottom: '8px' }}>
              <strong style={{ fontSize: '13px' }}>Recently sent</strong>
              <button type="button" className="kd-btn" onClick={() => void run(onClearLog())}>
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
    </section>
  );
}
