import { useEffect, useMemo, useState, type FormEvent } from 'react';
import type {
  AppState,
  ChannelLiveInfo,
  FallbackMode,
  HealthLogEntry,
  KeeperConfig,
} from '@kick-tracker/core';
import type { DesktopConfig, DesktopWorkerMode } from '../../shared/desktopConfig.js';
import type { DesktopDialogResult } from '../../shared/ipc.js';
import { KICK_THEME } from '../theme.js';
import {
  cleanChannelSlug,
  formatDateTimeCompact,
  formatWatchSeconds,
  WORKER_MODE_OPTIONS,
  type DesktopActionOutcome,
} from '../desktopView.js';

export { cleanChannelSlug };

export interface ChannelsTabProps {
  state: AppState;
  desktopConfig: DesktopConfig;
  liveChannels: Record<string, ChannelLiveInfo>;
  onUpdateKeeperConfig: (patch: Partial<KeeperConfig>) => Promise<DesktopActionOutcome>;
  onUpdateDesktopConfig: (patch: Partial<DesktopConfig>) => Promise<DesktopActionOutcome>;
  onExportChannelsCsv: () => Promise<DesktopDialogResult>;
}

const FALLBACK_MODE_OPTIONS: Array<{ value: FallbackMode; label: string; description: string }> = [
  {
    value: 'followed',
    label: 'Followed Live Channels',
    description: 'Watch highest-viewer followed Kick channel when priorities are offline.',
  },
  {
    value: 'category',
    label: 'Category Fallback',
    description: 'Switch to top live channel in your chosen Kick category.',
  },
  {
    value: 'backup_list',
    label: 'Backup Channel List',
    description: 'Use an ordered backup list of channel slugs.',
  },
  {
    value: 'none',
    label: 'None (Pause)',
    description: 'Stay idle until a Priority channel goes live.',
  },
];

export function addChannelToList(list: readonly string[], rawSlug: string): string[] {
  const cleaned = cleanChannelSlug(rawSlug);
  if (!cleaned) return [...list];
  if (list.some((s) => s.toLowerCase() === cleaned)) {
    return [...list];
  }
  return [...list, cleaned];
}

export function removeChannelFromList(list: readonly string[], slugToRemove: string): string[] {
  const target = cleanChannelSlug(slugToRemove);
  return list.filter((s) => s.toLowerCase() !== target);
}

export function moveChannelInList(
  list: readonly string[],
  index: number,
  delta: -1 | 1,
): string[] {
  const targetIdx = index + delta;
  if (index < 0 || index >= list.length || targetIdx < 0 || targetIdx >= list.length) {
    return [...list];
  }
  const next = [...list];
  const [item] = next.splice(index, 1);
  next.splice(targetIdx, 0, item);
  return next;
}

function getHealthEventBadgeStyle(event: HealthLogEntry['event']): {
  color: string;
  borderColor: string;
  background: string;
} {
  switch (event) {
    case 'auth_blocked':
    case 'auto_claim_aborted':
      return {
        color: KICK_THEME.colors.danger,
        borderColor: 'rgba(239, 68, 68, 0.4)',
        background: 'rgba(239, 68, 68, 0.14)',
      };
    case 'soft_play_recovery':
    case 'tab_reload_recovery':
    case 'offline_waiting':
      return {
        color: KICK_THEME.colors.warning,
        borderColor: 'rgba(245, 158, 11, 0.4)',
        background: 'rgba(245, 158, 11, 0.14)',
      };
    case 'switched_priority':
    case 'started':
    case 'auto_claim_attempted':
      return {
        color: KICK_THEME.accent,
        borderColor: 'rgba(83, 252, 24, 0.35)',
        background: 'rgba(83, 252, 24, 0.12)',
      };
    case 'switched_fallback':
      return {
        color: '#60A5FA',
        borderColor: 'rgba(59, 130, 246, 0.4)',
        background: 'rgba(59, 130, 246, 0.14)',
      };
    case 'stopped':
    default:
      return {
        color: KICK_THEME.mutedText,
        borderColor: KICK_THEME.border,
        background: KICK_THEME.bg,
      };
  }
}

export function ChannelsTab({
  state,
  desktopConfig,
  liveChannels,
  onUpdateKeeperConfig,
  onUpdateDesktopConfig,
  onExportChannelsCsv,
}: ChannelsTabProps) {
  const [newPrioritySlug, setNewPrioritySlug] = useState('');
  const [categoryDraft, setCategoryDraft] = useState(
    state.keeperConfig.fallbackCategory ?? '',
  );
  const [backupSlugsDraft, setBackupSlugsDraft] = useState(
    state.keeperConfig.fallbackChannels.join(', '),
  );
  const [channelError, setChannelError] = useState<string | null>(null);
  const [exportNote, setExportNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setCategoryDraft(state.keeperConfig.fallbackCategory ?? '');
  }, [state.keeperConfig.fallbackCategory]);

  useEffect(() => {
    setBackupSlugsDraft(state.keeperConfig.fallbackChannels.join(', '));
  }, [state.keeperConfig.fallbackChannels]);

  const leaderboard = useMemo(
    () =>
      Object.values(state.channelStats)
        .slice()
        .sort(
          (a, b) => b.totalWatchSeconds - a.totalWatchSeconds || a.slug.localeCompare(b.slug),
        ),
    [state.channelStats],
  );

  const healthLogNewestFirst = useMemo(
    () => state.keeperRuntime.healthLog.slice().reverse(),
    [state.keeperRuntime.healthLog],
  );

  const persistKeeperConfig = async (patch: Partial<KeeperConfig>): Promise<void> => {
    setBusy(true);
    setChannelError(null);
    try {
      const res = await onUpdateKeeperConfig(patch);
      if (!res.ok) {
        setChannelError(res.error);
      }
    } finally {
      setBusy(false);
    }
  };

  const persistDesktopConfig = async (patch: Partial<DesktopConfig>): Promise<void> => {
    setBusy(true);
    setChannelError(null);
    try {
      const res = await onUpdateDesktopConfig(patch);
      if (!res.ok) {
        setChannelError(res.error);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleAddPriority = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    const cleaned = cleanChannelSlug(newPrioritySlug);
    if (!cleaned) {
      setChannelError('Enter a valid Kick channel slug or URL.');
      return;
    }
    const nextList = addChannelToList(state.keeperConfig.priorityChannels, cleaned);
    await persistKeeperConfig({ priorityChannels: nextList });
    setNewPrioritySlug('');
  };

  const handleSaveCategory = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    const cleanedCategory = categoryDraft.trim() || null;
    await persistKeeperConfig({
      fallbackMode: 'category',
      fallbackCategory: cleanedCategory,
    });
  };

  const handleSaveBackupList = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    const parsedSlugs = backupSlugsDraft
      .split(/[\n,]+/)
      .map(cleanChannelSlug)
      .filter((s, idx, arr) => s.length > 0 && arr.indexOf(s) === idx);
    await persistKeeperConfig({
      fallbackMode: 'backup_list',
      fallbackChannels: parsedSlugs,
    });
  };

  const handleExportChannelsCsv = async (): Promise<void> => {
    setChannelError(null);
    setExportNote(null);
    const res = await onExportChannelsCsv();
    if (!res.ok) {
      setChannelError(res.error ?? 'Failed to export channels CSV.');
    } else if (!res.canceled && res.filePath) {
      setExportNote(`Exported channels CSV to ${res.filePath}`);
    }
  };

  return (
    <div className="kd-stack">
      {channelError && <div className="kd-alert">{channelError}</div>}

      <div className="kd-grid-2">
        <section
          className="kd-card"
          style={{ background: KICK_THEME.card, borderColor: KICK_THEME.border }}
        >
          <div style={{ marginBottom: '10px' }}>
            <h2 className="kd-section-title">Priority Channel List</h2>
            <p className="kd-muted kd-subtext">
              Keeper automatically snaps back to the highest-ranked live channel (#1 &gt; #2 &gt;
              #3...).
            </p>
          </div>

          <form
            className="kd-row"
            style={{ gap: '8px', marginBottom: '12px' }}
            onSubmit={(e) => void handleAddPriority(e)}
          >
            <input
              type="text"
              className="kd-input"
              placeholder="Add channel slug or URL (e.g. xqc)"
              value={newPrioritySlug}
              onChange={(e) => setNewPrioritySlug(e.target.value)}
            />
            <button type="submit" className="kd-btn kd-btn-primary" disabled={busy}>
              Add Channel
            </button>
          </form>

          {state.keeperConfig.priorityChannels.length === 0 ? (
            <div className="kd-empty">
              No priority channels configured yet. Add a channel slug above.
            </div>
          ) : (
            <ul className="kd-list">
              {state.keeperConfig.priorityChannels.map((slug, idx) => {
                const live = liveChannels[slug];
                return (
                  <li key={slug} className="kd-list-item">
                    <div className="kd-row" style={{ gap: '8px' }}>
                      <span
                        className="kd-mono"
                        style={{ color: KICK_THEME.accent, fontWeight: 700, minWidth: '28px' }}
                      >
                        #{idx + 1}
                      </span>
                      <strong className="kd-mono">{slug}</strong>
                      <span
                        className="kd-badge kd-mono"
                        style={{
                          color: live?.isLive ? KICK_THEME.accent : KICK_THEME.mutedText,
                          borderColor: live?.isLive
                            ? 'rgba(83, 252, 24, 0.35)'
                            : KICK_THEME.border,
                        }}
                      >
                        {live?.isLive ? 'LIVE' : live ? 'OFFLINE' : 'UNKNOWN'}
                      </span>
                    </div>

                    <div className="kd-row" style={{ gap: '6px' }}>
                      <button
                        type="button"
                        className="kd-btn"
                        aria-label={`Move ${slug} up`}
                        disabled={busy || idx === 0}
                        onClick={() =>
                          void persistKeeperConfig({
                            priorityChannels: moveChannelInList(
                              state.keeperConfig.priorityChannels,
                              idx,
                              -1,
                            ),
                          })
                        }
                      >
                        Up
                      </button>
                      <button
                        type="button"
                        className="kd-btn"
                        aria-label={`Move ${slug} down`}
                        disabled={busy || idx === state.keeperConfig.priorityChannels.length - 1}
                        onClick={() =>
                          void persistKeeperConfig({
                            priorityChannels: moveChannelInList(
                              state.keeperConfig.priorityChannels,
                              idx,
                              1,
                            ),
                          })
                        }
                      >
                        Down
                      </button>
                      <button
                        type="button"
                        className="kd-btn kd-btn-danger"
                        aria-label={`Remove ${slug}`}
                        disabled={busy}
                        onClick={() =>
                          void persistKeeperConfig({
                            priorityChannels: removeChannelFromList(
                              state.keeperConfig.priorityChannels,
                              slug,
                            ),
                          })
                        }
                      >
                        Remove
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section
          className="kd-card"
          style={{ background: KICK_THEME.card, borderColor: KICK_THEME.border }}
        >
          <div style={{ marginBottom: '10px' }}>
            <h2 className="kd-section-title">Fallback Mode &amp; Background Worker</h2>
            <p className="kd-muted kd-subtext">
              Configure stream fallback behavior and desktop background playback tuning.
            </p>
          </div>

          <div className="kd-stack" style={{ gap: '8px', marginBottom: '12px' }}>
            {FALLBACK_MODE_OPTIONS.map((opt) => {
              const active = state.keeperConfig.fallbackMode === opt.value;
              return (
                <label
                  key={opt.value}
                  className="kd-radio-card"
                  style={{
                    borderColor: active ? KICK_THEME.accent : KICK_THEME.border,
                    background: active ? 'rgba(83, 252, 24, 0.06)' : KICK_THEME.bg,
                  }}
                >
                  <input
                    type="radio"
                    name="fallbackMode"
                    value={opt.value}
                    checked={active}
                    disabled={busy}
                    onChange={() => void persistKeeperConfig({ fallbackMode: opt.value })}
                  />
                  <div>
                    <div style={{ fontWeight: 600 }}>{opt.label}</div>
                    <div className="kd-muted" style={{ fontSize: '11px' }}>
                      {opt.description}
                    </div>
                  </div>
                </label>
              );
            })}
          </div>

          {state.keeperConfig.fallbackMode === 'category' && (
            <form
              className="kd-row"
              style={{ gap: '8px', marginBottom: '12px' }}
              onSubmit={(e) => void handleSaveCategory(e)}
            >
              <input
                type="text"
                className="kd-input"
                aria-label="Fallback category"
                placeholder="Category name (e.g. Just Chatting)"
                value={categoryDraft}
                onChange={(e) => setCategoryDraft(e.target.value)}
              />
              <button type="submit" className="kd-btn kd-btn-primary" disabled={busy}>
                Save Category
              </button>
            </form>
          )}

          {state.keeperConfig.fallbackMode === 'backup_list' && (
            <form
              className="kd-stack"
              style={{ gap: '8px', marginBottom: '12px' }}
              onSubmit={(e) => void handleSaveBackupList(e)}
            >
              <label className="kd-field">
                <span>Backup Channel Slugs (comma or newline separated)</span>
                <input
                  type="text"
                  className="kd-input"
                  placeholder="slug1, slug2, slug3"
                  value={backupSlugsDraft}
                  onChange={(e) => setBackupSlugsDraft(e.target.value)}
                />
              </label>
              <div className="kd-row" style={{ justifyContent: 'flex-end' }}>
                <button type="submit" className="kd-btn kd-btn-primary" disabled={busy}>
                  Save Backup Slugs
                </button>
              </div>
            </form>
          )}

          <div
            style={{
              borderTop: `1px solid ${KICK_THEME.border}`,
              paddingTop: '12px',
              marginBottom: '12px',
            }}
          >
            <label className="kd-field" style={{ marginBottom: '10px' }}>
              <span style={{ fontWeight: 700, color: KICK_THEME.colors.text }}>
                Desktop Background Worker Mode
              </span>
              <select
                aria-label="Worker Mode"
                className="kd-input"
                value={desktopConfig.workerMode}
                disabled={busy}
                onChange={(e) =>
                  void persistDesktopConfig({
                    workerMode: e.target.value as DesktopWorkerMode,
                  })
                }
              >
                {WORKER_MODE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <span className="kd-muted" style={{ fontSize: '11px' }}>
                {
                  WORKER_MODE_OPTIONS.find((opt) => opt.value === desktopConfig.workerMode)
                    ?.description
                }
              </span>
            </label>

            <div className="kd-stack" style={{ gap: '8px' }}>
              <label className="kd-toggle-row">
                <div>
                  <div style={{ fontWeight: 600 }}>Resource Saver</div>
                  <div className="kd-muted" style={{ fontSize: '11px' }}>
                    Block heavy images, fonts, and chat media when Kick window is hidden.
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={desktopConfig.resourceSaverEnabled}
                  disabled={busy}
                  onChange={(e) =>
                    void persistDesktopConfig({ resourceSaverEnabled: e.target.checked })
                  }
                />
              </label>

              <label className="kd-toggle-row">
                <div>
                  <div style={{ fontWeight: 600 }}>Eco 160p Stream Quality</div>
                  <div className="kd-muted" style={{ fontSize: '11px' }}>
                    Request lowest video quality inside the background Kick player.
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={state.keeperConfig.ecoMode160p}
                  disabled={busy}
                  onChange={(e) =>
                    void persistKeeperConfig({ ecoMode160p: e.target.checked })
                  }
                />
              </label>
            </div>
          </div>
        </section>
      </div>

      <section
        className="kd-card"
        style={{ background: KICK_THEME.card, borderColor: KICK_THEME.border }}
      >
        <div className="kd-row" style={{ marginBottom: '12px', flexWrap: 'wrap' }}>
          <div>
            <h2 className="kd-section-title">Per-Channel Watch-Time Leaderboard</h2>
            <p className="kd-muted kd-subtext">
              Active watch time tracked across desktop background worker sessions and imported
              history.
            </p>
          </div>
          <button
            type="button"
            className="kd-btn"
            onClick={() => void handleExportChannelsCsv()}
          >
            Export Channels CSV
          </button>
        </div>

        {exportNote && (
          <div
            className="kd-alert"
            style={{
              marginBottom: '10px',
              background: 'rgba(83, 252, 24, 0.12)',
              borderColor: 'rgba(83, 252, 24, 0.35)',
              color: KICK_THEME.accent,
            }}
          >
            {exportNote}
          </div>
        )}

        {leaderboard.length === 0 ? (
          <div className="kd-empty">
            No channel watch time recorded yet. Start the background player to populate stats.
          </div>
        ) : (
          <div className="kd-table-wrap">
            <table className="kd-table">
              <thead>
                <tr>
                  <th>Channel</th>
                  <th>Role</th>
                  <th style={{ textAlign: 'right' }}>Active Watch Time</th>
                  <th style={{ textAlign: 'right' }}>Sessions</th>
                  <th style={{ textAlign: 'right' }}>Last Watched</th>
                </tr>
              </thead>
              <tbody>
                {leaderboard.map((ch) => {
                  const isPriority =
                    ch.isPriority || state.keeperConfig.priorityChannels.includes(ch.slug);
                  return (
                    <tr key={ch.slug}>
                      <td>
                        <div style={{ fontWeight: 700 }}>{ch.displayName || ch.slug}</div>
                        <div className="kd-mono kd-muted" style={{ fontSize: '11px' }}>
                          #{ch.slug}
                        </div>
                      </td>
                      <td>
                        {isPriority ? (
                          <span
                            className="kd-badge"
                            style={{
                              color: KICK_THEME.accent,
                              borderColor: 'rgba(83, 252, 24, 0.35)',
                              background: 'rgba(83, 252, 24, 0.12)',
                            }}
                          >
                            Priority
                          </span>
                        ) : (
                          <span className="kd-muted kd-mono" style={{ fontSize: '12px' }}>
                            Standard
                          </span>
                        )}
                      </td>
                      <td
                        className="kd-mono"
                        style={{ textAlign: 'right', fontWeight: 700, color: KICK_THEME.accent }}
                      >
                        {formatWatchSeconds(ch.totalWatchSeconds)}
                      </td>
                      <td className="kd-mono" style={{ textAlign: 'right' }}>
                        {ch.sessionsCount}
                      </td>
                      <td className="kd-mono kd-muted" style={{ textAlign: 'right' }}>
                        {ch.lastWatchedAt ? formatDateTimeCompact(ch.lastWatchedAt) : 'Never'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section
        className="kd-card"
        style={{ background: KICK_THEME.card, borderColor: KICK_THEME.border }}
      >
        <div className="kd-row" style={{ marginBottom: '12px' }}>
          <div>
            <h2 className="kd-section-title">Live Keeper Health Log</h2>
            <p className="kd-muted kd-subtext">
              Newest events first — channel switches, stall recoveries, auth halts, and auto-claim
              guardrails.
            </p>
          </div>
          <span className="kd-badge kd-mono">{healthLogNewestFirst.length} entries</span>
        </div>

        {healthLogNewestFirst.length === 0 ? (
          <div className="kd-empty">No Keeper health log events recorded yet.</div>
        ) : (
          <div className="kd-table-wrap">
            <table className="kd-table">
              <thead>
                <tr>
                  <th>Timestamp</th>
                  <th>Event</th>
                  <th>Channel</th>
                  <th>Detail</th>
                </tr>
              </thead>
              <tbody>
                {healthLogNewestFirst.map((entry, idx) => {
                  const badgeStyle = getHealthEventBadgeStyle(entry.event);
                  return (
                    <tr key={`${entry.timestamp}-${entry.event}-${idx}`}>
                      <td className="kd-mono kd-muted" style={{ whiteSpace: 'nowrap' }}>
                        {formatDateTimeCompact(entry.timestamp)}
                      </td>
                      <td>
                        <span className="kd-badge kd-mono" style={badgeStyle}>
                          {entry.event}
                        </span>
                      </td>
                      <td className="kd-mono">
                        {entry.channelSlug ? `#${entry.channelSlug}` : '--'}
                      </td>
                      <td>{entry.detail}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
