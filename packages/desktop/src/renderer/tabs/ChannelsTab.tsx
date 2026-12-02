import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  DEFAULT_CATEGORY_247_KEYWORDS,
  formatWatchMinutes,
  matchesCategoryNameOrSlug,
  matchesFarmingKeywords,
  type AppState,
  type ChannelLiveInfo,
  type DropCampaignProgress,
  type FallbackMode,
  type HealthLogEntry,
  type KeeperConfig,
} from '@kick-tracker/core';
import type { DesktopConfig, DesktopWorkerMode } from '../../shared/desktopConfig.js';
import type { DesktopDialogResult, DesktopRendererAction } from '../../shared/ipc.js';
import { KICK_THEME } from '../theme.js';
import { CollapsibleSection } from '../components/CollapsibleSection.js';
import {
  EXTERNAL_LINK_REL,
  cleanChannelSlug,
  formatDateTimeCompact,
  formatWatchSeconds,
  kickChannelUrl,
  twitchChannelUrl,
  WORKER_MODE_OPTIONS,
  type DesktopActionOutcome,
} from '../desktopView.js';
import { normalizeTwitchSlugInput } from './TwitchTab.js';

/** Kick slugs are lowercase letters, digits, `_` and `-` (rejects pasted non-Kick URLs). */
const KICK_SLUG_RE = /^[a-z0-9_-]+$/;

export { cleanChannelSlug };

export interface ChannelsTabProps {
  state: AppState;
  desktopConfig: DesktopConfig;
  liveChannels: Record<string, ChannelLiveInfo>;
  twitchLiveChannels?: Record<string, ChannelLiveInfo>;
  lastChannelLookup?: ChannelLiveInfo | null;
  dropsCampaigns?: DropCampaignProgress[];
  activeDropCampaignId?: string | null;
  dropsLastScannedAt?: string | null;
  externalSearch?: { query: string; platform?: 'kick' | 'twitch'; nonce: number } | null;
  onDispatch?: (action: DesktopRendererAction) => Promise<DesktopActionOutcome>;
  onUpdateKeeperConfig: (patch: Partial<KeeperConfig>) => Promise<DesktopActionOutcome>;
  onUpdateDesktopConfig: (patch: Partial<DesktopConfig>) => Promise<DesktopActionOutcome>;
  onLookupChannel?: (slug: string) => Promise<DesktopActionOutcome>;
  onScanCategory?: (category?: string) => Promise<DesktopActionOutcome>;
  onScanDrops?: () => Promise<DesktopActionOutcome>;
  onExportChannelsCsv: () => Promise<DesktopDialogResult>;
  onNavigateTab?: (
    tab: 'overview' | 'drops' | 'rewards' | 'collectibles' | 'channels' | 'settings',
  ) => void;
}

const CATEGORY_PRESETS: readonly string[] = [
  'Just Chatting',
  'IRL',
  'Music',
  'Grand Theft Auto V',
  'Slots & Casino',
];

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
    case 'stream_refreshed':
      return {
        color: KICK_THEME.colors.warning,
        borderColor: 'rgba(245, 158, 11, 0.4)',
        background: 'rgba(245, 158, 11, 0.14)',
      };
    case 'switched_priority':
    case 'switched_drop_campaign':
    case 'started':
    case 'auto_claim_attempted':
      return {
        color: KICK_THEME.accent,
        borderColor: 'rgba(83, 252, 24, 0.35)',
        background: 'rgba(83, 252, 24, 0.12)',
      };
    case 'switched_fallback':
    case 'category_mismatch_hop':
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
  twitchLiveChannels,
  lastChannelLookup = null,
  dropsCampaigns = [],
  activeDropCampaignId = null,
  dropsLastScannedAt = null,
  externalSearch = null,
  onDispatch,
  onUpdateKeeperConfig,
  onUpdateDesktopConfig,
  onLookupChannel,
  onScanCategory,
  onScanDrops,
  onExportChannelsCsv,
  onNavigateTab,
}: ChannelsTabProps) {
  const [newPrioritySlug, setNewPrioritySlug] = useState('');
  const [lookupSlugDraft, setLookupSlugDraft] = useState('');
  const [unifiedPlatform, setUnifiedPlatform] = useState<'kick' | 'twitch'>('kick');
  const [unifiedQuery, setUnifiedQuery] = useState('');
  const [categoryDraft, setCategoryDraft] = useState(
    state.keeperConfig.fallbackCategory ?? '',
  );
  const [keywordsDraft, setKeywordsDraft] = useState(
    (state.keeperConfig.categoryMatchKeywords ?? DEFAULT_CATEGORY_247_KEYWORDS).join(', '),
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
    setKeywordsDraft(
      (state.keeperConfig.categoryMatchKeywords ?? DEFAULT_CATEGORY_247_KEYWORDS).join(', '),
    );
  }, [state.keeperConfig.categoryMatchKeywords]);

  useEffect(() => {
    setBackupSlugsDraft(state.keeperConfig.fallbackChannels.join(', '));
  }, [state.keeperConfig.fallbackChannels]);

  useEffect(() => {
    if (!externalSearch) return;
    if (externalSearch.platform) setUnifiedPlatform(externalSearch.platform);
    setUnifiedQuery(externalSearch.query);
  }, [externalSearch]);

  const activeCategoryLabel = (state.keeperConfig.fallbackCategory ?? categoryDraft).trim();
  const categoryScanSummary = useMemo(() => {
    if (!activeCategoryLabel) {
      return { totalLive: 0, matchedCount: 0, preview: [] as Array<{ info: ChannelLiveInfo; isMatch: boolean }> };
    }
    const keywords = state.keeperConfig.categoryMatchKeywords ?? DEFAULT_CATEGORY_247_KEYWORDS;
    const inCategory = Object.values(liveChannels)
      .filter(
        (info) =>
          info &&
          info.isLive &&
          info.hasError !== true &&
          matchesCategoryNameOrSlug(info, activeCategoryLabel),
      )
      .map((info) => ({
        info,
        isMatch: matchesFarmingKeywords(info, keywords),
      }));

    const matchedCount = inCategory.filter((entry) => entry.isMatch).length;
    inCategory.sort((a, b) => {
      if (a.isMatch !== b.isMatch) return a.isMatch ? -1 : 1;
      return (b.info.viewerCount ?? 0) - (a.info.viewerCount ?? 0);
    });

    return {
      totalLive: inCategory.length,
      matchedCount,
      preview: inCategory.slice(0, 5),
    };
  }, [activeCategoryLabel, liveChannels, state.keeperConfig.categoryMatchKeywords]);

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

  const handleLookupChannel = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (!onLookupChannel) return;
    const cleaned = cleanChannelSlug(lookupSlugDraft);
    if (!cleaned) {
      setChannelError('Enter a valid Kick channel slug or URL.');
      return;
    }
    setBusy(true);
    setChannelError(null);
    try {
      const res = await onLookupChannel(cleaned);
      if (!res.ok) setChannelError(res.error);
    } finally {
      setBusy(false);
    }
  };

  const handleSaveCategory = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    const cleanedCategory = categoryDraft.trim() || null;
    await persistKeeperConfig({
      fallbackMode: 'category',
      fallbackCategory: cleanedCategory,
    });
    if (cleanedCategory && onScanCategory) {
      setBusy(true);
      try {
        const res = await onScanCategory(cleanedCategory);
        if (!res.ok) setChannelError(res.error);
      } finally {
        setBusy(false);
      }
    }
  };

  const handleScanNow = async (): Promise<void> => {
    const target = (categoryDraft || state.keeperConfig.fallbackCategory || '').trim();
    if (!target) {
      setChannelError('Enter a Kick category name first.');
      return;
    }
    if (target !== (state.keeperConfig.fallbackCategory ?? '').trim()) {
      await persistKeeperConfig({
        fallbackMode: 'category',
        fallbackCategory: target,
      });
    }
    if (!onScanCategory) return;
    setBusy(true);
    setChannelError(null);
    try {
      const res = await onScanCategory(target);
      if (!res.ok) setChannelError(res.error);
    } finally {
      setBusy(false);
    }
  };

  const handleTogglePrefer247 = async (checked: boolean): Promise<void> => {
    await persistKeeperConfig({ prefer247InCategory: checked });
    const target = (categoryDraft || state.keeperConfig.fallbackCategory || '').trim();
    if (checked && target && onScanCategory) {
      setBusy(true);
      try {
        const res = await onScanCategory(target);
        if (!res.ok) setChannelError(res.error);
      } finally {
        setBusy(false);
      }
    }
  };

  const handleSaveKeywords = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    const parsed = keywordsDraft
      .split(/[\n,]+/)
      .map((s) => s.trim())
      .filter((s, idx, arr) => s.length > 0 && arr.indexOf(s) === idx);
    await persistKeeperConfig({ categoryMatchKeywords: parsed });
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

  const handleScanDrops = async (): Promise<void> => {
    if (!onScanDrops) return;
    setBusy(true);
    setChannelError(null);
    try {
      const res = await onScanDrops();
      if (!res.ok) setChannelError(res.error);
    } finally {
      setBusy(false);
    }
  };

  const handleToggleExcludedDrop = async (campaignId: string): Promise<void> => {
    const currentExcluded = state.keeperConfig.dropsExcludedCampaignIds ?? [];
    const exists = currentExcluded.includes(campaignId);
    const nextExcluded = exists
      ? currentExcluded.filter((id) => id !== campaignId)
      : [...currentExcluded, campaignId];
    const nextPinned =
      !exists && state.keeperConfig.dropsPinnedCampaignId === campaignId
        ? null
        : state.keeperConfig.dropsPinnedCampaignId;
    await persistKeeperConfig({
      dropsExcludedCampaignIds: nextExcluded,
      dropsPinnedCampaignId: nextPinned,
    });
  };

  const twitchPriority = state.twitch?.config.priorityChannels ?? [];
  // Each platform has its own slug rules: a pasted twitch.tv URL must not become a "https:" Kick slug.
  const kickUnified = cleanChannelSlug(unifiedQuery);
  const cleanUnified =
    unifiedPlatform === 'twitch'
      ? (normalizeTwitchSlugInput(unifiedQuery) ?? '')
      : KICK_SLUG_RE.test(kickUnified)
        ? kickUnified
        : '';
  const unifiedTwitchInfo = cleanUnified ? twitchLiveChannels?.[cleanUnified] : undefined;
  const unifiedKickInfo = cleanUnified
    ? (lastChannelLookup?.slug === cleanUnified ? lastChannelLookup : liveChannels[cleanUnified])
    : undefined;

  return (
    <div className="kd-stack">
      {channelError && <div className="kd-alert">{channelError}</div>}

      <section className="kd-card" style={{ background: KICK_THEME.card, borderColor: KICK_THEME.border }}>
        <div className="kd-row" style={{ flexWrap: 'wrap', gap: '8px', marginBottom: '10px' }}>
          <div>
            <h2 className="kd-section-title">Unified Profile &amp; Channel Search</h2>
            <p className="kd-muted kd-subtext">
              Search, inspect live status, or add channels to Priority for either Kick or Twitch in one place.
            </p>
          </div>
          <div className="kd-row" style={{ gap: '6px' }} role="group" aria-label="Search platform">
            <button
              type="button"
              className={unifiedPlatform === 'kick' ? 'kd-btn kd-btn-primary' : 'kd-btn'}
              aria-pressed={unifiedPlatform === 'kick'}
              onClick={() => setUnifiedPlatform('kick')}
            >
              Kick
            </button>
            <button
              type="button"
              className={unifiedPlatform === 'twitch' ? 'kd-btn kd-btn-twitch-primary' : 'kd-btn kd-btn-twitch'}
              aria-pressed={unifiedPlatform === 'twitch'}
              onClick={() => setUnifiedPlatform('twitch')}
            >
              Twitch
            </button>
          </div>
        </div>

        <div className="kd-row" style={{ gap: '8px', flexWrap: 'wrap' }}>
          <input
            type="text"
            className="kd-input kd-mono"
            style={{ flex: '1 1 240px' }}
            placeholder={
              unifiedPlatform === 'kick'
                ? 'Kick username or URL (e.g. xqc or https://kick.com/xqc)'
                : 'Twitch username or URL (e.g. shroud or https://twitch.tv/shroud)'
            }
            aria-label={unifiedPlatform === 'kick' ? 'Kick username or URL' : 'Twitch username or URL'}
            value={unifiedQuery}
            onChange={(e) => setUnifiedQuery(e.target.value)}
          />
          {unifiedPlatform === 'kick' ? (
            <>
              {onLookupChannel && (
                <button
                  type="button"
                  className="kd-btn kd-btn-primary"
                  disabled={busy || !cleanUnified}
                  onClick={() => {
                    if (!cleanUnified) return;
                    setBusy(true);
                    void onLookupChannel(cleanUnified).finally(() => setBusy(false));
                  }}
                >
                  Search Kick
                </button>
              )}
              <button
                type="button"
                className="kd-btn"
                disabled={busy || !cleanUnified}
                onClick={() => {
                  if (!cleanUnified) return;
                  void onUpdateKeeperConfig({
                    priorityChannels: addChannelToList(state.keeperConfig.priorityChannels, cleanUnified),
                  });
                }}
              >
                + Kick Priority
              </button>
            </>
          ) : (
            onDispatch && (
              <button
                type="button"
                className="kd-btn kd-btn-twitch-primary"
                disabled={busy || !cleanUnified}
                onClick={() => {
                  if (!cleanUnified) return;
                  setBusy(true);
                  void onDispatch({
                    type: 'TWITCH_UPDATE_CONFIG',
                    patch: { priorityChannels: addChannelToList(twitchPriority, cleanUnified) },
                  }).finally(() => setBusy(false));
                }}
              >
                + Twitch Priority
              </button>
            )
          )}
        </div>

        {cleanUnified && (
          <div className="kd-subcard" style={{ marginTop: '10px' }}>
            {unifiedPlatform === 'kick' ? (
              <div className="kd-row" style={{ flexWrap: 'wrap', gap: '8px' }}>
                <span className="kd-mono">
                  <strong>#{cleanUnified}</strong> •{' '}
                  {unifiedKickInfo
                    ? unifiedKickInfo.isLive
                      ? `LIVE (${unifiedKickInfo.category || 'Live'})`
                      : 'Offline'
                    : 'Click Search Kick to fetch live info'}
                </span>
                <a
                  href={kickChannelUrl(cleanUnified)}
                  target="_blank"
                  rel={EXTERNAL_LINK_REL}
                  className="kd-btn kd-btn-sm"
                  title={`Open ${cleanUnified} on Kick`}
                >
                  Open Profile ↗
                </a>
              </div>
            ) : (
              <div className="kd-row" style={{ flexWrap: 'wrap', gap: '8px' }}>
                <span className="kd-mono">
                  <strong>#{cleanUnified}</strong> •{' '}
                  {unifiedTwitchInfo
                    ? unifiedTwitchInfo.isLive
                      ? `LIVE (${unifiedTwitchInfo.category || 'Live'})`
                      : 'Offline'
                    : twitchPriority.includes(cleanUnified)
                      ? 'In Twitch Priority list'
                      : 'Ready to add to Twitch Priority'}
                </span>
                <a
                  href={twitchChannelUrl(cleanUnified)}
                  target="_blank"
                  rel={EXTERNAL_LINK_REL}
                  className="kd-btn kd-btn-sm kd-btn-twitch"
                  title={`Open ${cleanUnified} on Twitch`}
                >
                  Open Profile ↗
                </a>
              </div>
            )}
          </div>
        )}
      </section>

      <CollapsibleSection
        title="Quick Kick Channel Lookup"
        subtitle="Look up any Kick streamer live inside the app to check online status, category, viewers, and add them directly to Priority."
        defaultOpen={Boolean(lastChannelLookup)}
        summaryRight={
          lastChannelLookup ? (
            <span className="kd-badge kd-mono">
              {lastChannelLookup.displayName || lastChannelLookup.slug}
            </span>
          ) : undefined
        }
      >

        <form
          className="kd-row"
          style={{ gap: '8px', marginBottom: lastChannelLookup ? '10px' : '0' }}
          onSubmit={(e) => void handleLookupChannel(e)}
        >
          <input
            type="text"
            className="kd-input"
            placeholder="Look up any Kick channel (e.g. xqc)..."
            value={lookupSlugDraft}
            onChange={(e) => setLookupSlugDraft(e.target.value)}
          />
          <button
            type="submit"
            className="kd-btn kd-btn-primary"
            disabled={busy || !onLookupChannel}
          >
            Lookup Channel
          </button>
        </form>

        {lastChannelLookup && (() => {
          const alreadyPriority = state.keeperConfig.priorityChannels.some(
            (s) => s.toLowerCase() === lastChannelLookup.slug.toLowerCase(),
          );
          return (
            <div className="kd-subcard">
              <div className="kd-row" style={{ flexWrap: 'wrap', gap: '8px' }}>
                <div style={{ flex: '1 1 260px' }}>
                  <div className="kd-row" style={{ justifyContent: 'flex-start', gap: '8px', flexWrap: 'wrap' }}>
                    <strong className="kd-mono">
                      <a
                        className="kd-channel-link"
                        href={kickChannelUrl(lastChannelLookup.slug)}
                        target="_blank"
                        rel={EXTERNAL_LINK_REL}
                        title={`Open ${lastChannelLookup.slug} on Kick`}
                      >
                        {lastChannelLookup.displayName || lastChannelLookup.slug}
                      </a>
                    </strong>
                    <span
                      className="kd-badge kd-mono"
                      style={
                        lastChannelLookup.isLive
                          ? {
                              color: KICK_THEME.accent,
                              borderColor: 'rgba(83, 252, 24, 0.35)',
                              background: 'rgba(83, 252, 24, 0.12)',
                            }
                          : undefined
                      }
                    >
                      {lastChannelLookup.isLive ? 'LIVE' : 'Offline'}
                    </span>
                    {lastChannelLookup.category && (
                      <span className="kd-badge kd-mono">{lastChannelLookup.category}</span>
                    )}
                    {typeof lastChannelLookup.viewerCount === 'number' && (
                      <span className="kd-muted kd-mono" style={{ fontSize: '11px' }}>
                        {lastChannelLookup.viewerCount.toLocaleString()} viewers
                      </span>
                    )}
                  </div>
                  {lastChannelLookup.streamTitle && (
                    <div className="kd-muted" style={{ fontSize: '12px', marginTop: '4px' }}>
                      {lastChannelLookup.streamTitle}
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  className={alreadyPriority ? 'kd-btn' : 'kd-btn kd-btn-primary'}
                  disabled={busy || alreadyPriority}
                  onClick={() =>
                    void persistKeeperConfig({
                      priorityChannels: addChannelToList(
                        state.keeperConfig.priorityChannels,
                        lastChannelLookup.slug,
                      ),
                    })
                  }
                >
                  {alreadyPriority ? 'In Priority' : '+ Add to Priority'}
                </button>
              </div>
            </div>
          );
        })()}
      </CollapsibleSection>

      <CollapsibleSection
        title="Autonomous Drop Farming & Stream Hopping"
        subtitle="Automatically scans active Kick Drops & your progress, targets the best category (and 24/7 streams), and hops channels if a streamer changes category or stalls."
        defaultOpen={false}
        summaryRight={
          <>
            <span
              className={
                state.keeperConfig.autoDropsEnabled
                  ? 'kd-badge kd-pill-live kd-mono'
                  : 'kd-badge kd-pill-muted kd-mono'
              }
            >
              Auto Drops: {state.keeperConfig.autoDropsEnabled ? 'ON' : 'OFF'}
            </span>
            {activeDropCampaignId && (
              <span className="kd-badge kd-mono">
                {dropsCampaigns.find((c) => c.id === activeDropCampaignId)?.categoryName ?? 'Active'}
              </span>
            )}
            {onNavigateTab && (
              <button
                type="button"
                className="kd-btn"
                style={{ padding: '4px 8px', fontSize: '11px' }}
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  onNavigateTab('drops');
                }}
              >
                Open Drops Tab &rarr;
              </button>
            )}
          </>
        }
      >
        <div className="kd-row" style={{ flexWrap: 'wrap', gap: '10px', marginBottom: '12px' }}>
          <div className="kd-muted" style={{ fontSize: '12px' }}>
            Scan &amp; configure drop targeting:
          </div>
          <div className="kd-row" style={{ gap: '8px', flexWrap: 'wrap' }}>
            {dropsLastScannedAt && (
              <span className="kd-muted kd-mono" style={{ fontSize: '11px' }}>
                Scanned {formatDateTimeCompact(dropsLastScannedAt)}
              </span>
            )}
            <button
              type="button"
              className="kd-btn"
              disabled={busy || !onScanDrops}
              onClick={() => void handleScanDrops()}
            >
              Scan Drops Now
            </button>
          </div>
        </div>

        <div className="kd-grid-3" style={{ marginBottom: '12px' }}>
          <label className="kd-toggle-row">
            <div>
              <div style={{ fontWeight: 600 }}>Autonomous Drop Farming</div>
              <div className="kd-muted" style={{ fontSize: '11px' }}>
                Pick incomplete drops and farm their category automatically
              </div>
            </div>
            <input
              type="checkbox"
              checked={state.keeperConfig.autoDropsEnabled}
              disabled={busy}
              onChange={(e) =>
                void persistKeeperConfig({ autoDropsEnabled: e.target.checked })
              }
            />
          </label>

          <label className="kd-toggle-row">
            <div>
              <div style={{ fontWeight: 600 }}>Hop on Category Switch</div>
              <div className="kd-muted" style={{ fontSize: '11px' }}>
                Switch streams immediately if channel leaves target category
              </div>
            </div>
            <input
              type="checkbox"
              checked={state.keeperConfig.hopOnCategoryMismatch}
              disabled={busy}
              onChange={(e) =>
                void persistKeeperConfig({ hopOnCategoryMismatch: e.target.checked })
              }
            />
          </label>

          <label className="kd-toggle-row">
            <div>
              <div style={{ fontWeight: 600 }}>Hop on Stream Refresh / Stall</div>
              <div className="kd-muted" style={{ fontSize: '11px' }}>
                Auto-reload restarts and hop if a stream stays stalled
              </div>
            </div>
            <input
              type="checkbox"
              checked={state.keeperConfig.hopOnStreamRefresh}
              disabled={busy}
              onChange={(e) =>
                void persistKeeperConfig({ hopOnStreamRefresh: e.target.checked })
              }
            />
          </label>
        </div>

        {dropsCampaigns.length === 0 ? (
          <div className="kd-empty">
            No active Drop campaigns scanned yet. Click <strong>Scan Drops Now</strong> (ensure you
            are signed in to fetch your personal progress).
          </div>
        ) : (
          <div className="kd-stack" style={{ gap: '8px' }}>
            {dropsCampaigns.map((camp) => {
              const isActiveTarget = camp.id === activeDropCampaignId;
              const isPinned = state.keeperConfig.dropsPinnedCampaignId === camp.id;
              const isExcluded = (state.keeperConfig.dropsExcludedCampaignIds ?? []).includes(
                camp.id,
              );
              const pct =
                camp.maxRequiredMinutes > 0
                  ? Math.min(100, Math.round((camp.progressMinutes / camp.maxRequiredMinutes) * 100))
                  : 0;
              const endMs = camp.endsAt ? Date.parse(camp.endsAt) : NaN;
              const minsLeft = Number.isFinite(endMs)
                ? Math.max(0, Math.round((endMs - Date.now()) / 60_000))
                : null;
              const endsLabel =
                minsLeft === null
                  ? null
                  : minsLeft >= 7 * 1_440
                    ? `Ends in ${Math.round(minsLeft / 1_440)}d`
                    : minsLeft >= 1_440
                      ? `Ends in ${formatWatchMinutes(Math.floor(minsLeft / 60) * 60)}`
                      : `Ends in ${formatWatchMinutes(minsLeft)}`;

              return (
                <div
                  key={camp.id}
                  className="kd-subcard"
                  style={{
                    borderColor: isActiveTarget ? 'rgba(83, 252, 24, 0.5)' : KICK_THEME.border,
                    opacity: isExcluded ? 0.6 : 1,
                  }}
                >
                  <div className="kd-row" style={{ flexWrap: 'wrap', gap: '8px', marginBottom: '6px' }}>
                    <div className="kd-row" style={{ gap: '6px', flexWrap: 'wrap' }}>
                      <strong>{camp.name}</strong>
                      <span className="kd-badge">{camp.categoryName}</span>
                      {isActiveTarget && (
                        <span
                          className="kd-badge"
                          style={{
                            color: KICK_THEME.accent,
                            borderColor: 'rgba(83, 252, 24, 0.4)',
                            background: 'rgba(83, 252, 24, 0.1)',
                          }}
                        >
                          Active Target
                        </span>
                      )}
                      {camp.status === 'completed' && (
                        <span className="kd-badge" style={{ color: '#86EFAC' }}>
                          Completed
                        </span>
                      )}
                      {endsLabel && (
                        <span className="kd-muted kd-mono" style={{ fontSize: '11px' }}>
                          {endsLabel}
                        </span>
                      )}
                    </div>
                    <div className="kd-row" style={{ gap: '6px' }}>
                      <span className="kd-mono" style={{ fontSize: '12px' }}>
                        {formatWatchMinutes(camp.progressMinutes)} /{' '}
                        {formatWatchMinutes(camp.maxRequiredMinutes)} ({pct}%)
                      </span>
                      <button
                        type="button"
                        className={isPinned ? 'kd-btn kd-btn-primary' : 'kd-btn'}
                        style={{ padding: '4px 8px', fontSize: '11px' }}
                        disabled={busy || camp.status === 'completed'}
                        onClick={() =>
                          void persistKeeperConfig({
                            dropsPinnedCampaignId: isPinned ? null : camp.id,
                            autoDropsEnabled: true,
                          })
                        }
                      >
                        {isPinned ? 'Pinned' : 'Pin'}
                      </button>
                      <button
                        type="button"
                        className="kd-btn"
                        style={{ padding: '4px 8px', fontSize: '11px' }}
                        disabled={busy}
                        onClick={() => void handleToggleExcludedDrop(camp.id)}
                      >
                        {isExcluded ? 'Include' : 'Skip'}
                      </button>
                    </div>
                  </div>

                  <div className="kd-bar-track" style={{ marginBottom: '6px' }}>
                    <div
                      className="kd-bar-fill"
                      style={{
                        width: `${pct}%`,
                        background: camp.status === 'completed' ? '#22C55E' : KICK_THEME.accent,
                      }}
                    />
                  </div>

                  {camp.rewards.length > 0 && (
                    <div className="kd-row" style={{ justifyContent: 'flex-start', flexWrap: 'wrap', gap: '6px' }}>
                      {camp.rewards.map((rew) => (
                        <span
                          key={rew.id}
                          className="kd-badge kd-mono"
                          style={{
                            fontSize: '10px',
                            color: rew.claimed || rew.progressMinutes >= rew.requiredMinutes
                              ? KICK_THEME.accent
                              : KICK_THEME.mutedText,
                          }}
                        >
                          {rew.name} ({formatWatchMinutes(rew.requiredMinutes)}
                          {rew.claimed
                            ? ' ✓'
                            : rew.readyToClaim
                              ? ' Ready!'
                              : ''}
                          )
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </CollapsibleSection>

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
                    <div className="kd-row" style={{ gap: '8px', minWidth: 0 }}>
                      <span
                        className="kd-mono"
                        style={{ color: KICK_THEME.accent, fontWeight: 700, minWidth: '28px' }}
                      >
                        #{idx + 1}
                      </span>
                      <strong className="kd-mono kd-truncate">
                        <a
                          className="kd-channel-link"
                          href={kickChannelUrl(slug)}
                          target="_blank"
                          rel={EXTERNAL_LINK_REL}
                          title={`Open ${slug} on Kick`}
                        >
                          {slug}
                        </a>
                      </strong>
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

        <CollapsibleSection
          title="Fallback Mode & Background Worker"
          subtitle="Configure stream fallback behavior and desktop background playback tuning."
          defaultOpen={false}
          summaryRight={
            <>
              <span className="kd-badge kd-mono">{state.keeperConfig.fallbackMode}</span>
              <span className="kd-badge kd-mono">{desktopConfig.workerMode}</span>
            </>
          }
        >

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
            <div
              className="kd-stack"
              style={{
                gap: '10px',
                marginBottom: '12px',
                padding: '10px 12px',
                background: KICK_THEME.bg,
                borderRadius: '8px',
                border: `1px solid ${KICK_THEME.border}`,
              }}
            >
              <form
                className="kd-row"
                style={{ gap: '8px', flexWrap: 'wrap' }}
                onSubmit={(e) => void handleSaveCategory(e)}
              >
                <input
                  type="text"
                  className="kd-input"
                  style={{ flex: '1 1 180px' }}
                  aria-label="Fallback category"
                  placeholder="Category name (e.g. Just Chatting)"
                  value={categoryDraft}
                  onChange={(e) => setCategoryDraft(e.target.value)}
                />
                <button type="submit" className="kd-btn kd-btn-primary" disabled={busy}>
                  Save Category
                </button>
                <button
                  type="button"
                  className="kd-btn"
                  disabled={busy}
                  onClick={() => void handleScanNow()}
                >
                  Scan Now
                </button>
              </form>

              <div className="kd-row" style={{ gap: '6px', flexWrap: 'wrap' }}>
                <span className="kd-muted" style={{ fontSize: '11px' }}>
                  Presets:
                </span>
                {CATEGORY_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    className="kd-btn"
                    style={{ fontSize: '11px', padding: '3px 8px' }}
                    disabled={busy}
                    onClick={() => {
                      setCategoryDraft(preset);
                      void persistKeeperConfig({
                        fallbackMode: 'category',
                        fallbackCategory: preset,
                      }).then(() => onScanCategory?.(preset));
                    }}
                  >
                    {preset}
                  </button>
                ))}
              </div>

              <label className="kd-toggle-row">
                <div>
                  <div style={{ fontWeight: 600 }}>
                    Auto-Scan Category for 24/7 &amp; Always-On Streams
                  </div>
                  <div className="kd-muted" style={{ fontSize: '11px' }}>
                    Automatically scans live channels in this category and prioritizes streams with
                    24/7, marathon, or subathon in their name or title (falls back to top viewer if
                    none match).
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={Boolean(state.keeperConfig.prefer247InCategory)}
                  disabled={busy}
                  onChange={(e) => void handleTogglePrefer247(e.target.checked)}
                />
              </label>

              {state.keeperConfig.prefer247InCategory && (
                <form
                  className="kd-stack"
                  style={{ gap: '6px' }}
                  onSubmit={(e) => void handleSaveKeywords(e)}
                >
                  <label className="kd-field">
                    <span style={{ fontSize: '12px', fontWeight: 600 }}>
                      24/7 Match Keywords (comma separated)
                    </span>
                    <div className="kd-row" style={{ gap: '6px', flexWrap: 'wrap' }}>
                      <input
                        type="text"
                        className="kd-input kd-mono"
                        style={{ flex: '1 1 200px', fontSize: '12px' }}
                        value={keywordsDraft}
                        onChange={(e) => setKeywordsDraft(e.target.value)}
                      />
                      <button type="submit" className="kd-btn" disabled={busy}>
                        Save Keywords
                      </button>
                      <button
                        type="button"
                        className="kd-btn"
                        disabled={busy}
                        onClick={() =>
                          void persistKeeperConfig({
                            categoryMatchKeywords: [...DEFAULT_CATEGORY_247_KEYWORDS],
                          })
                        }
                      >
                        Reset Defaults
                      </button>
                    </div>
                  </label>
                </form>
              )}

              {activeCategoryLabel && (
                <div
                  className="kd-subcard"
                  style={{ padding: '8px 10px', fontSize: '12px' }}
                >
                  <div className="kd-row" style={{ marginBottom: categoryScanSummary.preview.length > 0 ? '6px' : 0, flexWrap: 'wrap', gap: '8px' }}>
                    <strong>Category Scan ({activeCategoryLabel})</strong>
                    <span className="kd-muted kd-mono" style={{ fontSize: '11px' }}>
                      {categoryScanSummary.totalLive} live found •{' '}
                      <span style={{ color: categoryScanSummary.matchedCount > 0 ? KICK_THEME.accent : undefined }}>
                        {categoryScanSummary.matchedCount} matching 24/7 keywords
                      </span>
                    </span>
                  </div>
                  {categoryScanSummary.preview.length > 0 && (
                    <div className="kd-stack" style={{ gap: '4px' }}>
                      {categoryScanSummary.preview.map(({ info, isMatch }) => (
                        <div
                          key={info.slug}
                          className="kd-row"
                          style={{ gap: '8px', flexWrap: 'wrap', fontSize: '11px' }}
                        >
                          <strong className="kd-mono">
                            <a
                              className="kd-channel-link"
                              href={kickChannelUrl(info.slug)}
                              target="_blank"
                              rel={EXTERNAL_LINK_REL}
                              title={`Open ${info.slug} on Kick`}
                            >
                              {`#${info.slug}`}
                            </a>
                          </strong>
                          {isMatch && (
                            <span
                              className="kd-badge kd-mono"
                              style={{
                                color: KICK_THEME.accent,
                                borderColor: 'rgba(83, 252, 24, 0.35)',
                                background: 'rgba(83, 252, 24, 0.1)',
                              }}
                            >
                              24/7 MATCH
                            </span>
                          )}
                          <span className="kd-muted kd-mono">
                            {(info.viewerCount ?? 0).toLocaleString()} viewers
                          </span>
                          {info.streamTitle && (
                            <span
                              className="kd-muted"
                              style={{
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                                maxWidth: '340px',
                              }}
                            >
                              {info.streamTitle}
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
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
        </CollapsibleSection>

      <CollapsibleSection
        title="Per-Channel Watch-Time Leaderboard"
        subtitle="Active watch time tracked across desktop background worker sessions and imported history."
        defaultOpen={false}
        summaryRight={
          <span className="kd-badge kd-mono">{leaderboard.length} channels</span>
        }
      >
        <div className="kd-row" style={{ marginBottom: '12px', flexWrap: 'wrap' }}>
          <div className="kd-muted" style={{ fontSize: '12px' }}>
            Watch-time breakdown per channel:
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
      </CollapsibleSection>

      <CollapsibleSection
        title="Live Keeper Health Log"
        subtitle="Newest events first — channel switches, stall recoveries, auth halts, and auto-claim guardrails."
        defaultOpen={false}
        summaryRight={
          <>
            {healthLogNewestFirst[0] && (
              <span className="kd-badge kd-mono">{healthLogNewestFirst[0].event}</span>
            )}
            <span className="kd-badge kd-mono">{healthLogNewestFirst.length} entries</span>
          </>
        }
      >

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
      </CollapsibleSection>
    </div>
  );
}
