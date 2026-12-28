import { useEffect, useMemo, useState } from 'react';
import type { BadgeCostKind, BadgePlatform, ObtainableBadgeRecord } from '@kick-tracker/core';
import type { BadgeRadarStatus, DesktopRendererAction, StreamAllyStatus } from '../../shared/ipc.js';
import { StreamAllyCard } from '../components/StreamAllyCard.js';
import { EXTERNAL_LINK_REL, isHttpUrl, type DesktopActionOutcome } from '../desktopView.js';
import { KICK_THEME } from '../theme.js';

export interface BadgeRadarTabProps {
  badgeRadar?: BadgeRadarStatus;
  streamAlly?: StreamAllyStatus;
  streamAllyEnabled?: boolean;
  hasDiscordConfigured: boolean;
  externalSearch?: { query: string; nonce: number } | null;
  onDispatch: (action: DesktopRendererAction) => Promise<DesktopActionOutcome>;
  onOpenSettings?: () => void;
}

type CostFilter = 'free' | 'paid' | 'all';
type PlatformFilter = 'all' | BadgePlatform;

function formatSourceLabel(source: string): string {
  switch (source) {
    case 'streamdatabase':
      return 'StreamDB';
    case 'badgebase.de':
      return 'BadgeBase.de';
    case 'badgebase.co':
      return 'BadgeBase.co';
    case 'discord':
      return 'Discord';
    default:
      return source;
  }
}

function costBadgeStyle(kind: BadgeCostKind) {
  if (kind === 'free') {
    return {
      color: KICK_THEME.accent,
      borderColor: 'rgba(83, 252, 24, 0.4)',
      background: 'rgba(83, 252, 24, 0.12)',
    };
  }
  if (kind === 'paid') {
    return {
      color: '#FBBF24',
      borderColor: 'rgba(245, 158, 11, 0.42)',
      background: 'rgba(245, 158, 11, 0.14)',
    };
  }
  return {
    color: KICK_THEME.mutedText,
    borderColor: KICK_THEME.border,
    background: KICK_THEME.bg,
  };
}

function platformBadgeStyle(platform: BadgePlatform) {
  if (platform === 'twitch') {
    return {
      color: '#C084FC',
      borderColor: 'rgba(145, 70, 255, 0.45)',
      background: 'rgba(145, 70, 255, 0.14)',
    };
  }
  if (platform === 'kick') {
    return {
      color: KICK_THEME.accent,
      borderColor: 'rgba(83, 252, 24, 0.35)',
      background: 'rgba(83, 252, 24, 0.10)',
    };
  }
  return {
    color: KICK_THEME.mutedText,
    borderColor: KICK_THEME.border,
    background: KICK_THEME.bg,
  };
}

function formatDateShort(iso: string | null): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
  });
}

export function BadgeRadarTab({
  badgeRadar,
  streamAlly,
  streamAllyEnabled = true,
  hasDiscordConfigured,
  externalSearch = null,
  onDispatch,
  onOpenSettings,
}: BadgeRadarTabProps) {
  const [costFilter, setCostFilter] = useState<CostFilter>('free');
  const [platformFilter, setPlatformFilter] = useState<PlatformFilter>('all');
  const [activeOnly, setActiveOnly] = useState<boolean>(true);
  const [query, setQuery] = useState<string>('');
  const [busy, setBusy] = useState<boolean>(false);

  useEffect(() => {
    if (!externalSearch) return;
    setCostFilter('all');
    setPlatformFilter('all');
    setActiveOnly(false);
    setQuery(externalSearch.query);
  }, [externalSearch]);

  const badges = badgeRadar?.badges ?? [];
  const scanning = badgeRadar?.scanning ?? false;

  const counts = useMemo(() => {
    let free = 0;
    let paid = 0;
    let newCount = 0;
    for (const b of badges) {
      if (activeOnly && !b.isActive) continue;
      if (b.costKind === 'free') free += 1;
      else if (b.costKind === 'paid') paid += 1;
      if (b.isNew) newCount += 1;
    }
    return { free, paid, all: activeOnly ? badges.filter((b) => b.isActive).length : badges.length, newCount };
  }, [badges, activeOnly]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return badges
      .filter((b) => {
        if (activeOnly && !b.isActive) return false;
        if (costFilter === 'free' && b.costKind !== 'free') return false;
        if (costFilter === 'paid' && b.costKind !== 'paid') return false;
        if (platformFilter !== 'all' && b.platform !== platformFilter) return false;
        if (q) {
          const hay = `${b.title} ${b.howToGet} ${b.estimatedCost ?? ''} ${b.sources.join(' ')}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (Boolean(a.isNew) !== Boolean(b.isNew)) return a.isNew ? -1 : 1;
        if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
        return Date.parse(b.firstSeenAt) - Date.parse(a.firstSeenAt);
      });
  }, [badges, activeOnly, costFilter, platformFilter, query]);

  const handleScan = async (): Promise<void> => {
    if (busy || scanning) return;
    setBusy(true);
    try {
      await onDispatch({ type: 'SCAN_BADGE_RADAR' });
    } finally {
      setBusy(false);
    }
  };

  const sourceEntries = Object.entries(badgeRadar?.sourceCounts ?? {});

  return (
    <div className="kd-stack">
      <StreamAllyCard status={streamAlly} enabled={streamAllyEnabled} onDispatch={onDispatch} />
      <section className="kd-card" style={{ background: KICK_THEME.card, borderColor: KICK_THEME.border }}>
        <div className="kd-row" style={{ flexWrap: 'wrap', gap: '10px', marginBottom: '12px' }}>
          <div>
            <h2 className="kd-section-title">Obtainable Badge Radar</h2>
            <p className="kd-muted kd-subtext">
              Scans StreamDatabase, BadgeBase.co, BadgeBase.de{hasDiscordConfigured ? ', and Discord' : ''} for newly obtainable free &amp; paid badges.
            </p>
          </div>
          <div className="kd-row" style={{ gap: '8px', flexWrap: 'wrap' }}>
            {!hasDiscordConfigured && onOpenSettings && (
              <button type="button" className="kd-btn" onClick={onOpenSettings}>
                Connect Discord Bot
              </button>
            )}
            <button
              type="button"
              className="kd-btn kd-btn-primary"
              disabled={busy || scanning}
              onClick={() => void handleScan()}
            >
              {busy || scanning ? 'Scanning…' : 'Scan Badges Now'}
            </button>
          </div>
        </div>

        <div className="kd-row" style={{ flexWrap: 'wrap', gap: '8px', justifyContent: 'space-between', marginBottom: '12px' }}>
          <div className="kd-row" style={{ gap: '6px', flexWrap: 'wrap' }}>
            <button
              type="button"
              className={costFilter === 'free' ? 'kd-btn kd-btn-primary' : 'kd-btn'}
              onClick={() => setCostFilter('free')}
            >
              Free Only ({counts.free})
            </button>
            <button
              type="button"
              className={costFilter === 'paid' ? 'kd-btn kd-btn-primary' : 'kd-btn'}
              onClick={() => setCostFilter('paid')}
            >
              Paid ({counts.paid})
            </button>
            <button
              type="button"
              className={costFilter === 'all' ? 'kd-btn kd-btn-primary' : 'kd-btn'}
              onClick={() => setCostFilter('all')}
            >
              All ({counts.all})
            </button>
            <button
              type="button"
              className={activeOnly ? 'kd-btn kd-btn-primary' : 'kd-btn'}
              onClick={() => setActiveOnly((v) => !v)}
            >
              {activeOnly ? 'Active Only' : 'Include Ended'}
            </button>
          </div>

          <div className="kd-row" style={{ gap: '6px', flexWrap: 'wrap' }}>
            {(['all', 'twitch', 'kick'] as const).map((plat) => (
              <button
                key={plat}
                type="button"
                className={
                  platformFilter === plat
                    ? plat === 'twitch'
                      ? 'kd-btn kd-btn-twitch-primary'
                      : 'kd-btn kd-btn-primary'
                    : 'kd-btn'
                }
                aria-pressed={platformFilter === plat}
                onClick={() => setPlatformFilter(plat)}
              >
                {plat === 'all' ? 'All Platforms' : plat === 'twitch' ? 'Twitch' : 'Kick'}
              </button>
            ))}
            <input
              type="search"
              className="kd-input"
              aria-label="Search badges"
              placeholder="Search badges, cost, steps..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              style={{ width: '210px', maxWidth: '100%' }}
            />
          </div>
        </div>

        <div className="kd-row" style={{ flexWrap: 'wrap', gap: '6px', justifyContent: 'space-between' }}>
          <div className="kd-row" style={{ gap: '6px', flexWrap: 'wrap' }}>
            {sourceEntries.length > 0 ? (
              sourceEntries.map(([src, count]) => (
                <span key={src} className="kd-badge kd-mono">
                  {formatSourceLabel(src)}: {count}
                </span>
              ))
            ) : (
              <span className="kd-muted" style={{ fontSize: '12px' }}>
                No scan cached yet — click <strong>Scan Badges Now</strong>.
              </span>
            )}
            {counts.newCount > 0 && (
              <span className="kd-badge kd-mono" style={costBadgeStyle('free')}>
                {counts.newCount} new
              </span>
            )}
          </div>
          {badgeRadar?.lastScannedAt && (
            <span className="kd-muted kd-mono" style={{ fontSize: '11px' }}>
              Last scan: {new Date(badgeRadar.lastScannedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
            </span>
          )}
        </div>

        {badgeRadar?.lastError && (
          <div className="kd-alert" style={{ marginTop: '10px' }}>
            {badgeRadar.lastError}
          </div>
        )}
      </section>

      {filtered.length === 0 ? (
        <div className="kd-card kd-empty">
          {badges.length === 0
            ? 'No badges scanned yet. Click Scan Badges Now to fetch from StreamDatabase, BadgeBase.co, and BadgeBase.de.'
            : 'No badges match your current filters.'}
        </div>
      ) : (
        <div className="kd-stack" style={{ gap: '8px' }}>
          {filtered.map((badge: ObtainableBadgeRecord) => {
            const endStr = formatDateShort(badge.endsAt);
            const startStr = formatDateShort(badge.startsAt);
            return (
              <div
                key={badge.id}
                className={
                  badge.platform === 'twitch'
                    ? 'kd-subcard kd-queue-card kd-queue-card-twitch'
                    : 'kd-subcard kd-queue-card'
                }
                style={{ padding: '12px 14px', opacity: badge.isActive ? 1 : 0.72 }}
              >
                <div className="kd-row" style={{ gap: '12px', alignItems: 'center', flexWrap: 'wrap' }}>
                  <div className="kd-row" style={{ gap: '12px', alignItems: 'center', flex: '1 1 320px', minWidth: 0 }}>
                    {badge.imageUrl ? (
                      <img
                        src={badge.imageUrl}
                        alt={badge.title}
                        width={40}
                        height={40}
                        style={{
                          width: '40px',
                          height: '40px',
                          borderRadius: '8px',
                          background: KICK_THEME.bg,
                          border: `1px solid ${KICK_THEME.border}`,
                          objectFit: 'contain',
                          flexShrink: 0,
                        }}
                      />
                    ) : (
                      <div
                        style={{
                          width: '40px',
                          height: '40px',
                          borderRadius: '8px',
                          background: KICK_THEME.bg,
                          border: `1px solid ${KICK_THEME.border}`,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          fontWeight: 800,
                          color: KICK_THEME.mutedText,
                          flexShrink: 0,
                        }}
                      >
                        ★
                      </div>
                    )}
                    <div style={{ minWidth: 0 }}>
                      <div className="kd-row" style={{ gap: '6px', flexWrap: 'wrap', justifyContent: 'flex-start' }}>
                        <strong style={{ overflowWrap: 'anywhere' }}>{badge.title}</strong>
                        <span className="kd-badge kd-mono" style={platformBadgeStyle(badge.platform)}>
                          {badge.platform.toUpperCase()}
                        </span>
                        <span className="kd-badge kd-mono" style={costBadgeStyle(badge.costKind)}>
                          {badge.costKind === 'free'
                            ? 'FREE'
                            : badge.costKind === 'paid'
                              ? `PAID${badge.estimatedCost ? ` • ${badge.estimatedCost}` : ''}`
                              : 'CHECK SOURCE'}
                        </span>
                        {badge.isNew && (
                          <span className="kd-badge kd-mono" style={costBadgeStyle('free')}>
                            NEW
                          </span>
                        )}
                        {!badge.isActive && <span className="kd-badge kd-mono">Ended</span>}
                      </div>
                      <p className="kd-muted" style={{ margin: '6px 0 0', fontSize: '12px', lineHeight: 1.45 }}>
                        {badge.howToGet}
                      </p>
                      <div className="kd-row" style={{ gap: '8px', marginTop: '6px', flexWrap: 'wrap', justifyContent: 'flex-start' }}>
                        {badge.sources.map((src) => (
                          <span key={src} className="kd-badge kd-mono" style={{ fontSize: '10px', padding: '2px 7px' }}>
                            {formatSourceLabel(src)}
                          </span>
                        ))}
                        {(startStr || endStr) && (
                          <span className="kd-muted kd-mono" style={{ fontSize: '11px' }}>
                            {startStr ? `${startStr}` : ''}{startStr && endStr ? ' → ' : ''}{endStr ? `Ends ${endStr}` : ''}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                  {isHttpUrl(badge.sourceUrl) && (
                    <a
                      href={badge.sourceUrl}
                      target="_blank"
                      rel={EXTERNAL_LINK_REL}
                      className={badge.platform === 'twitch' ? 'kd-btn kd-btn-twitch' : 'kd-btn'}
                      style={{ flexShrink: 0 }}
                      title={`Open ${badge.title} on ${formatSourceLabel(badge.sources[0] ?? 'source')}`}
                    >
                      Open Source ↗
                    </a>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
