import { useEffect, useState } from 'react';
import {
  AUTO_CHAT_DAY_NAMES,
  AUTO_CHAT_WEEK_DAYS,
  autoChatSessionKey,
  createDefaultAutoChatState,
  formatAutoChatMoment,
  formatMinuteOfDay,
  isInTimeWindow,
  isWeeklyTimeAllowed,
  nextScheduledLine,
  parseAutoChatLines,
  parseMinuteOfDay,
  type AutoChatConfig,
  type AutoChatCopycatConfig,
  type AutoChatSchedule,
  type AutoChatState,
  type AutoChatTimeWindow,
} from '@kick-tracker/core';
import type { PhoneLinkConfig } from '../../shared/desktopConfig.js';
import type { DesktopRendererAction, PhoneLinkStatus } from '../../shared/ipc.js';
import { formatDateTimeCompact, type DesktopActionOutcome } from '../desktopView.js';
import { DrillInGroup, DrillSection } from '../components/DrillIn.js';
import { PhonePanel, PingsPanel, phoneSummary } from '../components/PhonePanels.js';

export interface AutoChatTabProps {
  autoChat: AutoChatState | undefined;
  /** Live line from the engine: what it is waiting for, or why a send failed. */
  status: string | null;
  nowMs?: number;
  /** Phone app pairing (app-wide) and its live connection state. */
  phoneLink?: PhoneLinkConfig | null;
  phoneStatus?: PhoneLinkStatus;
  onDispatch: (action: DesktopRendererAction) => Promise<DesktopActionOutcome>;
}

const HOUR_MS = 60 * 60_000;
const EVERY_DAY = [...AUTO_CHAT_WEEK_DAYS];
const WINDOW_PRESETS: Array<{ label: string; window: AutoChatTimeWindow }> = [
  { label: 'Evenings 18–23', window: { days: EVERY_DAY, startMinute: 18 * 60, endMinute: 23 * 60 } },
  { label: 'Weekdays 16–22', window: { days: [1, 2, 3, 4, 5], startMinute: 16 * 60, endMinute: 22 * 60 } },
  { label: 'Weekends all day', window: { days: [6, 0], startMinute: 0, endMinute: 0 } },
];

interface NumberFieldProps {
  label: string;
  hint?: string;
  value: number;
  min: number;
  max: number;
  onCommit: (value: number) => void;
}

/** Number input that saves when the user leaves the field, not per keystroke. */
function NumberField({ label, hint, value, min, max, onCommit }: NumberFieldProps) {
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
      {hint && <span className="kd-meta-sm">{hint}</span>}
    </label>
  );
}

/** HH:MM field that saves on blur. */
function TimeField({
  label,
  minute,
  onCommit,
}: {
  label: string;
  minute: number;
  onCommit: (minute: number) => void;
}) {
  const saved = formatMinuteOfDay(minute);
  const [draft, setDraft] = useState(saved);
  useEffect(() => setDraft(saved), [saved]);
  return (
    <input
      type="time"
      aria-label={label}
      className="kd-input kd-mono"
      style={{ width: '110px' }}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        const next = parseMinuteOfDay(draft);
        if (next === null) setDraft(saved);
        else if (next !== minute) onCommit(next);
      }}
    />
  );
}

function describeWindow({ startMinute, endMinute }: AutoChatTimeWindow): string {
  if (startMinute === endMinute) return startMinute === 0 ? 'all day' : '24 hours';
  return endMinute < startMinute ? 'runs past midnight' : '';
}

interface WindowListProps {
  title: string;
  hint: string;
  emptyText: string;
  windows: AutoChatTimeWindow[];
  presets: Array<{ label: string; window: AutoChatTimeWindow }>;
  onChange: (windows: AutoChatTimeWindow[]) => void;
}

/** Editable list of weekly time ranges: day chips plus from/to times. */
function WindowList({ title, hint, emptyText, windows, presets, onChange }: WindowListProps) {
  const replace = (index: number, patch: Partial<AutoChatTimeWindow>): void =>
    onChange(windows.map((w, i) => (i === index ? { ...w, ...patch } : w)));

  return (
    <div className="kd-subcard kd-stack" style={{ gap: '10px' }}>
      <div>
        <strong style={{ fontSize: '13px' }}>{title}</strong>
        <div className="kd-meta-sm">{hint}</div>
      </div>
      {windows.length === 0 && <div className="kd-muted" style={{ fontSize: '12px' }}>{emptyText}</div>}
      {windows.map((w, index) => (
        <div
          key={index}
          className="kd-row"
          style={{ justifyContent: 'flex-start', flexWrap: 'wrap', gap: '8px' }}
        >
          <div className="kd-row" style={{ gap: '4px', flexWrap: 'wrap' }} role="group" aria-label="Days">
            {AUTO_CHAT_WEEK_DAYS.map((day) => {
              const on = w.days.includes(day);
              return (
                <button
                  key={day}
                  type="button"
                  aria-pressed={on}
                  className={on ? 'kd-seg kd-seg-active' : 'kd-seg'}
                  style={{ padding: '5px 8px' }}
                  onClick={() =>
                    replace(index, { days: on ? w.days.filter((d) => d !== day) : [...w.days, day] })
                  }
                >
                  {AUTO_CHAT_DAY_NAMES[day]}
                </button>
              );
            })}
          </div>
          <TimeField label="From" minute={w.startMinute} onCommit={(startMinute) => replace(index, { startMinute })} />
          <span className="kd-muted">to</span>
          <TimeField label="To" minute={w.endMinute} onCommit={(endMinute) => replace(index, { endMinute })} />
          <span className="kd-meta-sm">
            {w.days.length === 0 ? 'Pick at least one day.' : describeWindow(w)}
          </span>
          <button
            type="button"
            className="kd-btn kd-btn-sm"
            style={{ marginLeft: 'auto' }}
            onClick={() => onChange(windows.filter((_, i) => i !== index))}
          >
            Remove
          </button>
        </div>
      ))}
      <div className="kd-row" style={{ justifyContent: 'flex-start', flexWrap: 'wrap', gap: '6px' }}>
        {presets.map((preset) => (
          <button
            key={preset.label}
            type="button"
            className="kd-btn kd-btn-sm"
            onClick={() => onChange([...windows, { ...preset.window, days: [...preset.window.days] }])}
          >
            + {preset.label}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Seven rows of half-hour cells showing when messages may go out. */
function WeekPreview({ schedule, nowMs }: { schedule: AutoChatSchedule; nowMs: number }) {
  const now = new Date(nowMs);
  const nowSlot = Math.floor((now.getHours() * 60 + now.getMinutes()) / 30);
  return (
    <div className="kd-week" role="img" aria-label="Week overview of send times">
      <div className="kd-week-row">
        <span />
        <div className="kd-week-hours">
          {[0, 3, 6, 9, 12, 15, 18, 21].map((h) => (
            <span key={h}>{String(h).padStart(2, '0')}</span>
          ))}
        </div>
      </div>
      {AUTO_CHAT_WEEK_DAYS.map((day) => (
        <div key={day} className="kd-week-row">
          <span className="kd-week-day">{AUTO_CHAT_DAY_NAMES[day]}</span>
          <div className="kd-week-cells">
            {Array.from({ length: 48 }, (_, slot) => {
              const minute = slot * 30;
              const blocked = schedule.blackouts.some((w) => isInTimeWindow(w, day, minute));
              const allowed = isWeeklyTimeAllowed(schedule, day, minute);
              const classes = [
                'kd-week-cell',
                allowed ? 'is-on' : blocked ? 'is-blocked' : '',
                day === now.getDay() && slot === nowSlot ? 'is-now' : '',
              ];
              return <span key={slot} className={classes.filter(Boolean).join(' ')} />;
            })}
          </div>
        </div>
      ))}
      <div className="kd-meta-sm" style={{ display: 'flex', gap: '14px', flexWrap: 'wrap' }}>
        <span><span className="kd-week-cell is-on kd-week-key" /> sends</span>
        <span><span className="kd-week-cell is-blocked kd-week-key" /> never</span>
        <span><span className="kd-week-cell kd-week-key" /> off</span>
        <span><span className="kd-week-cell is-now kd-week-key" /> now</span>
      </div>
    </div>
  );
}

export function AutoChatTab({
  autoChat,
  status,
  nowMs = Date.now(),
  phoneLink = null,
  phoneStatus,
  onDispatch,
}: AutoChatTabProps) {
  const state = autoChat ?? createDefaultAutoChatState();
  const { config, runtime } = state;
  const savedMessages = config.messages.join('\n');
  const savedChannels = config.channels.join(', ');
  const savedBlocklist = config.copycat.blocklist.join(', ');
  const [messagesDraft, setMessagesDraft] = useState(savedMessages);
  const [channelsDraft, setChannelsDraft] = useState(savedChannels);
  const [blocklistDraft, setBlocklistDraft] = useState(savedBlocklist);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  useEffect(() => setMessagesDraft(savedMessages), [savedMessages]);
  useEffect(() => setChannelsDraft(savedChannels), [savedChannels]);
  useEffect(() => setBlocklistDraft(savedBlocklist), [savedBlocklist]);

  const run = async (action: DesktopRendererAction): Promise<void> => {
    setError(null);
    const res = await onDispatch(action);
    if (!res.ok) setError(res.error);
  };
  const update = (patch: Partial<AutoChatConfig>): void =>
    void run({ type: 'AUTO_CHAT_UPDATE_CONFIG', patch });
  const updateCopycat = (patch: Partial<AutoChatCopycatConfig>): void =>
    update({ copycat: { ...config.copycat, ...patch } });
  const updateSchedule = (patch: Partial<AutoChatSchedule>): void =>
    update({ schedule: { ...config.schedule, ...patch } });
  const sendNow = async (): Promise<void> => {
    setSending(true);
    await run({ type: 'AUTO_CHAT_SEND_NOW' }).finally(() => setSending(false));
  };

  const pausedUntilMs = config.pausedUntilIso ? Date.parse(config.pausedUntilIso) : Number.NaN;
  const paused = nowMs < pausedUntilMs;
  const now = new Date(nowMs);
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();
  const todaySuffix = (autoChatSessionKey('x', nowMs) ?? '').slice(1);
  const today = Object.entries(runtime.sessions)
    .filter(([key]) => key.endsWith(todaySuffix))
    .map(([key, s]) => ({ slug: key.slice(0, key.indexOf('|')), ...s }));
  const nextLine = nextScheduledLine(state);
  const target = config.channels[0] ?? 'the channel the app is watching';
  const { startDate, endDate } = config.schedule;

  const { windows, blackouts } = config.schedule;
  const timesSummary = [
    windows.length === 0 ? 'Any time' : `${windows.length} time range${windows.length === 1 ? '' : 's'}`,
    blackouts.length > 0 ? `${blackouts.length} blocked` : '',
    startDate || endDate ? 'event dates' : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const todaySent = today.reduce((sum, s) => sum + s.sent + s.copied, 0);
  const unanswered = runtime.mentions.filter((m) => !m.answeredAt).length;

  const stateLabel = !config.enabled
    ? 'OFF'
    : paused
      ? `PAUSED until ${formatAutoChatMoment(pausedUntilMs, nowMs)}`
      : 'ON';

  return (
    <DrillInGroup>
    <div className="kd-stack">
      <section className="kd-card kd-stack" style={{ gap: '14px' }}>
        <div className="kd-row" style={{ alignItems: 'flex-start', flexWrap: 'wrap' }}>
          <div style={{ minWidth: 0, flex: '1 1 320px' }}>
            <div className="kd-row" style={{ justifyContent: 'flex-start', gap: '10px' }}>
              <h2 className="kd-section-title" style={{ margin: 0 }}>Auto-Chat</h2>
              <span
                className={
                  config.enabled && !paused
                    ? 'kd-badge kd-pill-live kd-mono'
                    : 'kd-badge kd-pill-muted kd-mono'
                }
              >
                {stateLabel}
              </span>
            </div>
            <p className="kd-muted kd-subtext" role="status" style={{ marginTop: '6px' }}>
              {config.enabled
                ? (status ?? 'Starting…')
                : 'Posts your messages in Kick chat with the account signed in to this app.'}
            </p>
          </div>
          <button
            type="button"
            className={config.enabled ? 'kd-btn' : 'kd-btn kd-btn-primary'}
            onClick={() => update({ enabled: !config.enabled })}
          >
            {config.enabled ? 'Turn off' : 'Turn on'}
          </button>
        </div>

        <div className="kd-row" style={{ justifyContent: 'flex-start', flexWrap: 'wrap', gap: '8px' }}>
          <button
            type="button"
            className="kd-btn kd-btn-sm"
            disabled={sending || config.messages.length === 0}
            onClick={() => void sendNow()}
            title={`Posts your next message for real in ${target}`}
          >
            {sending ? 'Sending…' : 'Send one now'}
          </button>
          {paused ? (
            <button type="button" className="kd-btn kd-btn-sm" onClick={() => update({ pausedUntilIso: null })}>
              Resume
            </button>
          ) : (
            <>
              <button
                type="button"
                className="kd-btn kd-btn-sm"
                onClick={() => update({ pausedUntilIso: new Date(nowMs + HOUR_MS).toISOString() })}
              >
                Pause 1 hour
              </button>
              <button
                type="button"
                className="kd-btn kd-btn-sm"
                onClick={() => update({ pausedUntilIso: new Date(midnight).toISOString() })}
              >
                Pause for today
              </button>
            </>
          )}
          <span className="kd-meta-sm">
            Today:{' '}
            {today.length === 0
              ? 'nothing sent yet'
              : today
                  .map(
                    (s) =>
                      `${s.slug} ${s.sent}/${config.maxPerSession}${s.copied ? ` +${s.copied} copied` : ''}`,
                  )
                  .join(' · ')}
          </span>
        </div>
        {error && <div className="kd-alert">{error}</div>}
        <div className="kd-meta-sm">
          Moderators or Kick can time out or ban accounts for automated messages. Keep the count
          low.
        </div>
      </section>

      <DrillSection
        title="Pings"
        subtitle="Who mentioned you or replied to you, and answer them."
        summaryRight={
          unanswered > 0 ? (
            <span className="kd-badge kd-pill-live">{unanswered} new</span>
          ) : runtime.mentions.length > 0 ? (
            `${runtime.mentions.length} answered`
          ) : (
            'none yet'
          )
        }
      >
        <PingsPanel mentions={runtime.mentions} onDispatch={onDispatch} />
      </DrillSection>

      <DrillSection
        title="Messages"
        subtitle="What to post, and in which order."
        summaryRight={`${config.messages.length} message${config.messages.length === 1 ? '' : 's'} · ${config.order === 'shuffle' ? 'random' : 'top to bottom'}`}
      >
          <label className="kd-field">
            <span>One per line ({config.messages.length}/30)</span>
            <textarea
              rows={8}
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
          <div className="kd-row" style={{ justifyContent: 'flex-start', gap: '6px' }}>
            <span className="kd-meta-sm">Order:</span>
            {(
              [
                ['in_order', 'Top to bottom'],
                ['shuffle', 'Random'],
              ] as const
            ).map(([order, label]) => (
              <button
                key={order}
                type="button"
                aria-pressed={config.order === order}
                className={config.order === order ? 'kd-seg kd-seg-active' : 'kd-seg'}
                onClick={() => update({ order })}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="kd-meta-sm">
            {nextLine ? `Next up: ${nextLine}.` : 'Write at least one message.'} Kick emotes work as{' '}
            <span className="kd-mono">[emote:id:name]</span>.
          </div>
      </DrillSection>

      <DrillSection
        title="Where and how often"
        subtitle="Channels, time between messages, daily limit."
        summaryRight={`every ${config.intervalMinutes} min · max ${config.maxPerSession}/day`}
      >
          <label className="kd-field">
            <span>Channels (comma separated)</span>
            <input
              type="text"
              className="kd-input"
              placeholder="empty = the channel the app is watching"
              value={channelsDraft}
              onChange={(e) => setChannelsDraft(e.target.value)}
              onBlur={() => {
                if (channelsDraft !== savedChannels) {
                  update({ channels: channelsDraft.split(/[\s,]+/) });
                }
              }}
            />
          </label>
          <div className="kd-grid-3">
            <NumberField
              label="Minutes between messages"
              value={config.intervalMinutes}
              min={1}
              max={720}
              onCommit={(intervalMinutes) => update({ intervalMinutes })}
            />
            <NumberField
              label="Random extra wait (s)"
              hint="So it is not exactly on the clock."
              value={config.jitterSeconds}
              min={0}
              max={600}
              onCommit={(jitterSeconds) => update({ jitterSeconds })}
            />
            <NumberField
              label="Max per channel per day"
              value={config.maxPerSession}
              min={0}
              max={100}
              onCommit={(maxPerSession) => update({ maxPerSession })}
            />
            <NumberField
              label="Shortest gap, any channel (s)"
              value={config.minGapSeconds}
              min={20}
              max={3600}
              onCommit={(minGapSeconds) => update({ minGapSeconds })}
            />
            <NumberField
              label="Wait before the first (s)"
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
      </DrillSection>

      <DrillSection
        title="Send times"
        subtitle="When it may post, and when never."
        summaryRight={timesSummary}
      >
        <p className="kd-muted kd-subtext" style={{ margin: 0 }}>
          Your computer&apos;s local time. Outside these times nothing is sent, not even copied
          lines. &quot;Send one now&quot; ignores them.
        </p>
        <WeekPreview schedule={config.schedule} nowMs={nowMs} />
        <div className="kd-stack" style={{ gap: '12px' }}>
          <WindowList
            title="Only send at these times"
            hint="Leave empty to allow any time."
            emptyText="Any time."
            windows={config.schedule.windows}
            presets={[...WINDOW_PRESETS, { label: 'Custom', window: { days: EVERY_DAY, startMinute: 12 * 60, endMinute: 14 * 60 } }]}
            onChange={(windows) => updateSchedule({ windows })}
          />
          <WindowList
            title="Never send at these times"
            hint="Wins over the send times above."
            emptyText="No blocked times."
            windows={config.schedule.blackouts}
            presets={[
              { label: 'Nights 01–09', window: { days: EVERY_DAY, startMinute: 60, endMinute: 9 * 60 } },
              { label: 'Custom', window: { days: EVERY_DAY, startMinute: 12 * 60, endMinute: 13 * 60 } },
            ]}
            onChange={(blackouts) => updateSchedule({ blackouts })}
          />
        </div>
        <div className="kd-subcard kd-row" style={{ justifyContent: 'flex-start', flexWrap: 'wrap', gap: '10px' }}>
          <strong style={{ fontSize: '13px' }}>Event dates</strong>
          <label className="kd-row" style={{ gap: '6px' }}>
            <span className="kd-meta-sm">From</span>
            <input
              type="date"
              className="kd-input kd-mono"
              style={{ width: '150px' }}
              value={startDate ?? ''}
              onChange={(e) => updateSchedule({ startDate: e.target.value || null })}
            />
          </label>
          <label className="kd-row" style={{ gap: '6px' }}>
            <span className="kd-meta-sm">to</span>
            <input
              type="date"
              className="kd-input kd-mono"
              style={{ width: '150px' }}
              value={endDate ?? ''}
              onChange={(e) => updateSchedule({ endDate: e.target.value || null })}
            />
          </label>
          {(startDate || endDate) && (
            <button
              type="button"
              className="kd-btn kd-btn-sm"
              onClick={() => updateSchedule({ startDate: null, endDate: null })}
            >
              Clear dates
            </button>
          )}
          <span className="kd-meta-sm">
            {startDate && endDate && startDate > endDate
              ? 'The start is after the end, so nothing will be sent.'
              : 'Both days included. Empty = no limit.'}
          </span>
        </div>
      </DrillSection>

      <DrillSection
        title="Copy chat"
        subtitle="Post what many people in chat are repeating."
        summaryRight={config.copycat.enabled ? 'On' : 'Off'}
      >
          <label className="kd-toggle-row">
            <div>
              <div style={{ fontWeight: 700 }}>Copy what chat is repeating</div>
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
            <>
              <div className="kd-grid-3">
                <NumberField
                  label="Different people"
                  value={config.copycat.minDistinctSenders}
                  min={2}
                  max={50}
                  onCommit={(minDistinctSenders) => updateCopycat({ minDistinctSenders })}
                />
                <NumberField
                  label="Within (s)"
                  value={config.copycat.windowSeconds}
                  min={5}
                  max={600}
                  onCommit={(windowSeconds) => updateCopycat({ windowSeconds })}
                />
                <NumberField
                  label="Then wait (s)"
                  value={config.copycat.delaySeconds}
                  min={0}
                  max={600}
                  onCommit={(delaySeconds) => updateCopycat({ delaySeconds })}
                />
                <NumberField
                  label="Longest line (chars)"
                  value={config.copycat.maxLength}
                  min={1}
                  max={200}
                  onCommit={(maxLength) => updateCopycat({ maxLength })}
                />
                <NumberField
                  label="Max copies per channel per day"
                  value={config.copycat.maxPerSession}
                  min={0}
                  max={50}
                  onCommit={(maxPerSession) => updateCopycat({ maxPerSession })}
                />
              </div>
              <label className="kd-field">
                <span>Never copy lines containing (comma separated)</span>
                <textarea
                  rows={2}
                  className="kd-input"
                  value={blocklistDraft}
                  onChange={(e) => setBlocklistDraft(e.target.value)}
                  onBlur={() => {
                    if (blocklistDraft !== savedBlocklist) {
                      updateCopycat({ blocklist: blocklistDraft.split(/\s*[,\n]\s*/) });
                    }
                  }}
                />
              </label>
            </>
          )}
      </DrillSection>

      <DrillSection
        title="Sent messages"
        subtitle="Everything it has posted."
        summaryRight={`${todaySent} today`}
      >
          <div className="kd-row" style={{ justifyContent: 'flex-end' }}>
            {runtime.log.length > 0 && (
              <button
                type="button"
                className="kd-btn kd-btn-sm"
                onClick={() => void run({ type: 'AUTO_CHAT_CLEAR_LOG' })}
              >
                Clear list
              </button>
            )}
          </div>
          {runtime.log.length === 0 ? (
            <div className="kd-muted" style={{ fontSize: '12px' }}>Nothing sent yet.</div>
          ) : (
            <div style={{ maxHeight: '320px', overflowY: 'auto' }}>
              {[...runtime.log].reverse().map((entry) => (
                <div key={`${entry.at}-${entry.text}`} style={{ fontSize: '12px', padding: '3px 0' }}>
                  <span className="kd-muted kd-mono">{formatDateTimeCompact(entry.at)}</span>{' '}
                  {entry.channelSlug}: {entry.text}
                  {entry.source === 'copycat' && <span className="kd-muted"> (copied)</span>}
                  {entry.source === 'reply' && <span className="kd-muted"> (your reply)</span>}
                </div>
              ))}
            </div>
          )}
      </DrillSection>

      <DrillSection
        title="Phone"
        subtitle="Get pings on your phone and reply from there."
        summaryRight={phoneSummary(phoneLink, phoneStatus)}
      >
        <PhonePanel config={phoneLink} status={phoneStatus} onDispatch={onDispatch} />
      </DrillSection>
    </div>
    </DrillInGroup>
  );
}
