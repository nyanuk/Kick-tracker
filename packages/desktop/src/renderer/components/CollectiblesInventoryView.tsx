import { useMemo, useState } from 'react';
import {
  RARITY_META,
  type AppState,
  type CollectibleCatalogItem,
  type ItemCategory,
  type RarityTier,
} from '@kick-tracker/core';
import type { DesktopRuntimeStatus } from '../../shared/ipc.js';
import { KICK_THEME } from '../theme.js';
import { formatDateTimeCompact, type DesktopActionOutcome } from '../desktopView.js';

export interface CollectiblesInventoryViewProps {
  state: AppState;
  status?: DesktopRuntimeStatus;
  onSyncAccountNow?: () => Promise<DesktopActionOutcome>;
  onDownloadCollectiblesLibrary?: () => Promise<DesktopActionOutcome>;
  onOpenCollectiblesPage?: () => Promise<DesktopActionOutcome>;
  showSyncButton?: boolean;
}

const DESCENDING_RARITIES: readonly RarityTier[] = [
  'mythic',
  'legendary',
  'epic',
  'rare',
  'uncommon',
  'common',
];

type CollectiblesSortMode = 'rarity' | 'unlocked' | 'type';
type CollectiblesUnlockFilter = 'all' | 'unlocked' | 'locked';
type CollectiblesTypeFilter = 'all' | 'badge' | 'emote' | 'other';

function resolveCollectibleImageUrl(
  item: CollectibleCatalogItem,
  assetMap: Record<string, string>,
): string | null {
  return assetMap[item.id] ?? item.imageUrl ?? null;
}

function getCollectibleFrameBorder(tier: RarityTier, unlocked: boolean): string {
  const color = KICK_THEME.rarityColors[tier];
  if (!unlocked) return '#24292E';
  if (tier === 'mythic') return '#EC4899';
  return color;
}

function matchesTypeFilter(
  itemCategory: ItemCategory,
  typeFilter: CollectiblesTypeFilter,
): boolean {
  if (typeFilter === 'all') return true;
  if (typeFilter === 'badge') return itemCategory === 'badge';
  if (typeFilter === 'emote') return itemCategory === 'emote';
  return itemCategory !== 'badge' && itemCategory !== 'emote';
}

/**
 * Kick-identical Collectibles Inventory gallery (`https://kick.com/collectibles` style)
 * displaying portrait collectible cards grouped by Rarity / Unlocked / Type with
 * Missing, Badges, and Emotes filters and full-size click-to-inspect preview.
 */
export function CollectiblesInventoryView({
  state,
  status,
  onSyncAccountNow,
  onDownloadCollectiblesLibrary,
  onOpenCollectiblesPage,
  showSyncButton = false,
}: CollectiblesInventoryViewProps) {
  const [sortMode, setSortMode] = useState<CollectiblesSortMode>('rarity');
  const [unlockFilter, setUnlockFilter] = useState<CollectiblesUnlockFilter>('all');
  const [typeFilter, setTypeFilter] = useState<CollectiblesTypeFilter>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [inspectItem, setInspectItem] = useState<{
    item: CollectibleCatalogItem;
    imageUrl: string | null;
  } | null>(null);
  const [busy, setBusy] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<{
    tone: 'success' | 'error';
    message: string;
  } | null>(null);

  const catalog = state.collectiblesCatalog ?? [];
  const assetMap = status?.collectiblesAssetMap ?? {};
  const cacheStats = status?.collectiblesCacheStats;

  const summaryCounts = useMemo(() => {
    let unlocked = 0;
    let badgesTotal = 0;
    let badgesUnlocked = 0;
    let emotesTotal = 0;
    let emotesUnlocked = 0;
    let otherTotal = 0;
    let otherUnlocked = 0;

    for (const c of catalog) {
      if (c.unlocked) unlocked += 1;
      if (c.itemCategory === 'badge') {
        badgesTotal += 1;
        if (c.unlocked) badgesUnlocked += 1;
      } else if (c.itemCategory === 'emote') {
        emotesTotal += 1;
        if (c.unlocked) emotesUnlocked += 1;
      } else {
        otherTotal += 1;
        if (c.unlocked) otherUnlocked += 1;
      }
    }

    return {
      total: catalog.length,
      unlocked,
      missing: Math.max(0, catalog.length - unlocked),
      badgesTotal,
      badgesUnlocked,
      badgesMissing: Math.max(0, badgesTotal - badgesUnlocked),
      emotesTotal,
      emotesUnlocked,
      emotesMissing: Math.max(0, emotesTotal - emotesUnlocked),
      otherTotal,
      otherUnlocked,
    };
  }, [catalog]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return catalog.filter((item) => {
      if (unlockFilter === 'unlocked' && !item.unlocked) return false;
      if (unlockFilter === 'locked' && item.unlocked) return false;
      if (!matchesTypeFilter(item.itemCategory, typeFilter)) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.rarity.toLowerCase().includes(q) ||
        item.itemCategory.toLowerCase().includes(q)
      );
    });
  }, [catalog, unlockFilter, typeFilter, searchQuery]);

  const groupedSections = useMemo(() => {
    const groups: Array<{
      key: string;
      title: string;
      unlockedInGroup: number;
      totalInGroup: number;
      missingInGroup: number;
      items: CollectibleCatalogItem[];
    }> = [];

    const typeScopedCatalog = catalog.filter((c) => matchesTypeFilter(c.itemCategory, typeFilter));

    if (sortMode === 'rarity') {
      for (const tier of DESCENDING_RARITIES) {
        const allOfTier = typeScopedCatalog.filter((c) => c.rarity === tier);
        const visibleOfTier = filteredItems
          .filter((c) => c.rarity === tier)
          .slice()
          .sort((a, b) => {
            if (a.unlocked !== b.unlocked) return a.unlocked ? -1 : 1;
            return a.name.localeCompare(b.name);
          });
        if (visibleOfTier.length === 0) continue;
        const unlockedCount = allOfTier.filter((c) => c.unlocked).length;
        groups.push({
          key: tier,
          title: RARITY_META[tier].label,
          unlockedInGroup: unlockedCount,
          totalInGroup: allOfTier.length,
          missingInGroup: Math.max(0, allOfTier.length - unlockedCount),
          items: visibleOfTier,
        });
      }
      return groups;
    }

    if (sortMode === 'unlocked') {
      const unlockedList = filteredItems
        .filter((c) => c.unlocked)
        .slice()
        .sort(
          (a, b) =>
            RARITY_META[b.rarity].rank - RARITY_META[a.rarity].rank ||
            a.name.localeCompare(b.name),
        );
      const lockedList = filteredItems
        .filter((c) => !c.unlocked)
        .slice()
        .sort(
          (a, b) =>
            RARITY_META[b.rarity].rank - RARITY_META[a.rarity].rank ||
            a.name.localeCompare(b.name),
        );
      if (unlockedList.length > 0) {
        groups.push({
          key: 'unlocked',
          title: 'Unlocked',
          unlockedInGroup: unlockedList.length,
          totalInGroup: unlockedList.length,
          missingInGroup: 0,
          items: unlockedList,
        });
      }
      if (lockedList.length > 0) {
        groups.push({
          key: 'locked',
          title: 'Missing / Locked',
          unlockedInGroup: 0,
          totalInGroup: lockedList.length,
          missingInGroup: lockedList.length,
          items: lockedList,
        });
      }
      return groups;
    }

    const categories: ItemCategory[] = ['badge', 'emote', 'collectible', 'prize', 'xp', 'other'];
    for (const cat of categories) {
      const allOfCat = typeScopedCatalog.filter((c) => c.itemCategory === cat);
      const visibleOfCat = filteredItems
        .filter((c) => c.itemCategory === cat)
        .slice()
        .sort(
          (a, b) =>
            Number(b.unlocked) - Number(a.unlocked) ||
            RARITY_META[b.rarity].rank - RARITY_META[a.rarity].rank ||
            a.name.localeCompare(b.name),
        );
      if (visibleOfCat.length === 0) continue;
      const unlockedCount = allOfCat.filter((c) => c.unlocked).length;
      groups.push({
        key: cat,
        title: cat.charAt(0).toUpperCase() + cat.slice(1) + 's',
        unlockedInGroup: unlockedCount,
        totalInGroup: allOfCat.length,
        missingInGroup: Math.max(0, allOfCat.length - unlockedCount),
        items: visibleOfCat,
      });
    }
    return groups;
  }, [catalog, filteredItems, sortMode, typeFilter]);

  const handleSyncNow = async (): Promise<void> => {
    if (!onSyncAccountNow) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await onSyncAccountNow();
      if (!res.ok) {
        setFeedback({ tone: 'error', message: res.error });
      } else {
        const sync = res.snapshot?.status.accountSync;
        setFeedback({
          tone: 'success',
          message: sync
            ? `Synced ${sync.username || 'account'}: ${sync.collectiblesOwnedCount}/${sync.collectiblesTotalCount ?? 0} collectibles, ${sync.rewardsInventoryCount} rewards (+${sync.newlyImportedRewardsCount} backlogged).`
            : 'Synced Kick Collectibles inventory.',
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleDownloadLibrary = async (): Promise<void> => {
    if (!onDownloadCollectiblesLibrary) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await onDownloadCollectiblesLibrary();
      if (!res.ok) {
        setFeedback({ tone: 'error', message: res.error });
      } else {
        const snapCatalog = res.snapshot?.appState.collectiblesCatalog ?? [];
        const unlockedCount = snapCatalog.filter((c) => c.unlocked).length;
        const cached = res.snapshot?.status.collectiblesCacheStats?.cachedCount ?? 0;
        setFeedback({
          tone: 'success',
          message:
            snapCatalog.length > 0
              ? `Downloaded ${unlockedCount} of ${snapCatalog.length} collectibles and cached ${cached} artwork images locally.`
              : 'Downloaded Kick Collectibles library and cached item artwork locally.',
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleOpenCollectiblesPage = async (): Promise<void> => {
    if (!onOpenCollectiblesPage) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await onOpenCollectiblesPage();
      if (!res.ok) {
        setFeedback({ tone: 'error', message: res.error });
      } else {
        setFeedback({
          tone: 'success',
          message:
            'Opened Kick Collectibles page in-app — browsing it automatically captures all artwork & names.',
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const completionPct =
    summaryCounts.total > 0
      ? Math.min(100, Math.round((summaryCounts.unlocked / summaryCounts.total) * 100))
      : 0;

  return (
    <section
      className="kd-card"
      style={{ background: KICK_THEME.card, borderColor: KICK_THEME.border }}
    >
      <div className="kd-row" style={{ marginBottom: '12px', flexWrap: 'wrap', gap: '10px' }}>
        <div>
          <h2 className="kd-section-title" style={{ fontSize: '20px' }}>
            Collectibles
          </h2>
          <p className="kd-muted kd-subtext" style={{ marginTop: '4px' }}>
            Daily rewards offer players a chance to earn collectibles like emotes, badges, and XP.
            Filter by <strong>Missing</strong>, <strong>Badges</strong>, or <strong>Emotes</strong>{' '}
            to see everything you haven&apos;t unlocked yet.
          </p>
        </div>

        <div className="kd-row" style={{ gap: '8px', flexWrap: 'wrap' }}>
          {showSyncButton && onSyncAccountNow && (
            <button
              type="button"
              className="kd-btn"
              disabled={busy}
              onClick={() => void handleSyncNow()}
            >
              Sync Inventory
            </button>
          )}
          {onOpenCollectiblesPage && (
            <button
              type="button"
              className="kd-btn"
              disabled={busy}
              onClick={() => void handleOpenCollectiblesPage()}
            >
              Scan from Kick Collectibles Page
            </button>
          )}
          <button
            type="button"
            className="kd-btn kd-btn-primary"
            disabled={busy || !onDownloadCollectiblesLibrary}
            onClick={() => void handleDownloadLibrary()}
          >
            {busy ? 'Downloading...' : 'Download Library'}
          </button>
        </div>
      </div>

      {feedback && (
        <div
          className={feedback.tone === 'success' ? 'kd-alert kd-alert-success' : 'kd-alert'}
          style={{ marginBottom: '12px' }}
        >
          {feedback.message}
        </div>
      )}

      <div
        className="kd-row"
        style={{
          marginBottom: '10px',
          paddingBottom: '10px',
          borderBottom: `1px solid ${KICK_THEME.border}`,
          flexWrap: 'wrap',
          gap: '10px',
        }}
      >
        <div>
          <div style={{ fontWeight: 700, fontSize: '15px' }}>Inventory</div>
          <div className="kd-row" style={{ gap: '8px', flexWrap: 'wrap', marginTop: '3px' }}>
            <span className="kd-muted kd-mono" style={{ fontSize: '12px' }}>
              {summaryCounts.unlocked} of {summaryCounts.total} Unlocked
            </span>
            {summaryCounts.total > 0 && (
              <span
                className="kd-badge kd-mono"
                style={{
                  color: summaryCounts.missing > 0 ? '#FBBF24' : KICK_THEME.accent,
                  borderColor:
                    summaryCounts.missing > 0
                      ? 'rgba(251, 191, 36, 0.35)'
                      : 'rgba(83, 252, 24, 0.35)',
                }}
              >
                {summaryCounts.missing} Missing
              </span>
            )}
            {cacheStats && cacheStats.totalWithImages > 0 && (
              <span className="kd-badge kd-mono kd-muted">
                {cacheStats.syncing
                  ? 'Downloading images...'
                  : `${cacheStats.cachedCount}/${cacheStats.totalWithImages} cached locally`}
              </span>
            )}
          </div>
        </div>

        <div className="kd-row" style={{ gap: '8px', flexWrap: 'wrap' }}>
          <input
            type="search"
            className="kd-input"
            style={{ width: '190px' }}
            placeholder="Search collectibles..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
          <label className="kd-row" style={{ gap: '6px' }}>
            <span className="kd-muted" style={{ fontSize: '12px' }}>
              Sort by:
            </span>
            <select
              aria-label="Sort collectibles by"
              className="kd-input"
              style={{ width: '125px' }}
              value={sortMode}
              onChange={(e) => setSortMode(e.target.value as CollectiblesSortMode)}
            >
              <option value="rarity">Rarity</option>
              <option value="unlocked">Unlocked</option>
              <option value="type">Type</option>
            </select>
          </label>
        </div>
      </div>

      {summaryCounts.total > 0 && (
        <div className="kd-bar-track" style={{ marginBottom: '12px' }}>
          <div
            className="kd-bar-fill"
            style={{
              width: `${completionPct}%`,
              background: KICK_THEME.accent,
            }}
          />
        </div>
      )}

      <div
        className="kd-row"
        style={{ flexWrap: 'wrap', gap: '8px', marginBottom: '16px', alignItems: 'center' }}
      >
        <div className="kd-row" style={{ gap: '6px', flexWrap: 'wrap' }}>
          <button
            type="button"
            className={unlockFilter === 'all' ? 'kd-seg kd-seg-active' : 'kd-seg'}
            onClick={() => setUnlockFilter('all')}
          >
            All ({summaryCounts.total})
          </button>
          <button
            type="button"
            className={unlockFilter === 'unlocked' ? 'kd-seg kd-seg-active' : 'kd-seg'}
            onClick={() => setUnlockFilter('unlocked')}
          >
            Unlocked ({summaryCounts.unlocked})
          </button>
          <button
            type="button"
            className={unlockFilter === 'locked' ? 'kd-seg kd-seg-active' : 'kd-seg'}
            onClick={() => setUnlockFilter('locked')}
          >
            Missing ({summaryCounts.missing})
          </button>
        </div>

        <div className="kd-row" style={{ gap: '6px', flexWrap: 'wrap' }}>
          <button
            type="button"
            className={typeFilter === 'all' ? 'kd-seg kd-seg-active' : 'kd-seg'}
            onClick={() => setTypeFilter('all')}
          >
            All Types
          </button>
          <button
            type="button"
            className={typeFilter === 'badge' ? 'kd-seg kd-seg-active' : 'kd-seg'}
            onClick={() => setTypeFilter('badge')}
          >
            Badges ({summaryCounts.badgesUnlocked}/{summaryCounts.badgesTotal} •{' '}
            {summaryCounts.badgesMissing} missing)
          </button>
          <button
            type="button"
            className={typeFilter === 'emote' ? 'kd-seg kd-seg-active' : 'kd-seg'}
            onClick={() => setTypeFilter('emote')}
          >
            Emotes ({summaryCounts.emotesUnlocked}/{summaryCounts.emotesTotal} •{' '}
            {summaryCounts.emotesMissing} missing)
          </button>
          {summaryCounts.otherTotal > 0 && (
            <button
              type="button"
              className={typeFilter === 'other' ? 'kd-seg kd-seg-active' : 'kd-seg'}
              onClick={() => setTypeFilter('other')}
            >
              Streaks &amp; Other ({summaryCounts.otherUnlocked}/{summaryCounts.otherTotal})
            </button>
          )}
        </div>
      </div>

      {catalog.length === 0 ? (
        <div className="kd-empty">
          No Kick Collectibles downloaded yet. Sign in to Kick and click{' '}
          <strong>Download Library</strong> above to pull the full 245-item catalog and artwork
          cache.
        </div>
      ) : groupedSections.length === 0 ? (
        <div className="kd-empty">No collectibles match your current filter.</div>
      ) : (
        <div className="kd-stack" style={{ gap: '18px' }}>
          {groupedSections.map((group) => (
            <div key={group.key}>
              <div className="kd-row" style={{ marginBottom: '10px', justifyContent: 'space-between' }}>
                <div>
                  <div style={{ fontWeight: 700, fontSize: '15px' }}>{group.title}</div>
                  <div className="kd-muted kd-mono" style={{ fontSize: '12px' }}>
                    {group.unlockedInGroup} of {group.totalInGroup} Unlocked
                  </div>
                </div>
                {group.missingInGroup > 0 ? (
                  <span className="kd-badge kd-mono kd-muted">{group.missingInGroup} missing</span>
                ) : (
                  <span
                    className="kd-badge kd-mono"
                    style={{
                      color: KICK_THEME.accent,
                      borderColor: 'rgba(83, 252, 24, 0.35)',
                    }}
                  >
                    Complete
                  </span>
                )}
              </div>

              <div className="kd-collectible-grid">
                {group.items.map((item) => {
                  const imgSrc = resolveCollectibleImageUrl(item, assetMap);
                  const borderColor = getCollectibleFrameBorder(item.rarity, item.unlocked);
                  const tierColor = KICK_THEME.rarityColors[item.rarity];
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className={
                        item.unlocked
                          ? 'kd-collectible-card'
                          : 'kd-collectible-card kd-collectible-card-locked'
                      }
                      style={{
                        borderColor,
                        boxShadow:
                          item.unlocked && item.rarity === 'mythic'
                            ? '0 0 12px rgba(236, 72, 153, 0.25)'
                            : undefined,
                      }}
                      title={item.name}
                      onClick={() => setInspectItem({ item, imageUrl: imgSrc })}
                    >
                      {!item.unlocked && (
                        <span
                          className="kd-collectible-lock-badge"
                          title="Locked / Missing collectible"
                          aria-label="Locked"
                        >
                          <svg
                            width="10"
                            height="10"
                            viewBox="0 0 24 24"
                            fill="currentColor"
                            aria-hidden="true"
                          >
                            <path d="M17 9h-1V7a4 4 0 0 0-8 0v2H7a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-8a2 2 0 0 0-2-2Zm-7-2a2 2 0 1 1 4 0v2h-4V7Z" />
                          </svg>
                        </span>
                      )}

                      {imgSrc ? (
                        <img
                          src={imgSrc}
                          alt={item.name}
                          loading="lazy"
                          className="kd-collectible-card-art"
                        />
                      ) : (
                        <div className="kd-collectible-card-fallback">
                          <span
                            className="kd-mono"
                            style={{
                              fontSize: '9px',
                              fontWeight: 700,
                              letterSpacing: '0.06em',
                              textTransform: 'uppercase',
                              color: item.unlocked ? tierColor : '#6B7280',
                            }}
                          >
                            {item.itemCategory}
                          </span>
                          <div className="kd-collectible-thumb-box">
                            <span
                              className="kd-mono"
                              style={{
                                fontSize: '20px',
                                fontWeight: 800,
                                color: tierColor,
                              }}
                            >
                              {item.name.slice(0, 2).toUpperCase()}
                            </span>
                          </div>
                          <span
                            className="kd-mono"
                            style={{
                              fontSize: '10px',
                              fontWeight: 700,
                              textTransform: 'uppercase',
                              wordBreak: 'break-word',
                              lineHeight: 1.2,
                            }}
                          >
                            {item.name}
                          </span>
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}

      {inspectItem && (
        <div
          className="kd-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={inspectItem.item.name}
          onClick={() => setInspectItem(null)}
        >
          <div className="kd-modal" onClick={(e) => e.stopPropagation()}>
            <div className="kd-row">
              <strong style={{ fontSize: '16px' }}>{inspectItem.item.name}</strong>
              <button
                type="button"
                className="kd-btn"
                onClick={() => setInspectItem(null)}
              >
                Close
              </button>
            </div>

            <div
              className="kd-inspect-card-showcase"
              style={{
                border: `2px solid ${getCollectibleFrameBorder(
                  inspectItem.item.rarity,
                  inspectItem.item.unlocked,
                )}`,
                boxShadow: inspectItem.item.unlocked
                  ? `0 0 24px ${KICK_THEME.rarityColors[inspectItem.item.rarity]}33`
                  : undefined,
                opacity: inspectItem.item.unlocked ? 1 : 0.72,
                filter: inspectItem.item.unlocked ? undefined : 'grayscale(0.3)',
              }}
            >
              {inspectItem.imageUrl ? (
                <img
                  src={inspectItem.imageUrl}
                  alt={inspectItem.item.name}
                  className="kd-collectible-card-art"
                />
              ) : (
                <span
                  className="kd-mono"
                  style={{
                    fontSize: '36px',
                    fontWeight: 800,
                    color: KICK_THEME.rarityColors[inspectItem.item.rarity],
                  }}
                >
                  {inspectItem.item.name.slice(0, 2).toUpperCase()}
                </span>
              )}
            </div>

            <div className="kd-row" style={{ justifyContent: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <span className="kd-badge" style={{ gap: '6px' }}>
                <span
                  className="kd-rarity-swatch"
                  style={{ background: KICK_THEME.rarityColors[inspectItem.item.rarity] }}
                />
                <span>{RARITY_META[inspectItem.item.rarity].label}</span>
              </span>
              <span className="kd-badge kd-mono">{inspectItem.item.itemCategory}</span>
              <span
                className="kd-badge kd-mono"
                style={
                  inspectItem.item.unlocked
                    ? {
                        color: KICK_THEME.accent,
                        borderColor: 'rgba(83, 252, 24, 0.35)',
                      }
                    : {
                        color: '#FBBF24',
                        borderColor: 'rgba(251, 191, 36, 0.35)',
                      }
                }
              >
                {inspectItem.item.unlocked ? 'Unlocked' : 'Missing (Locked)'}
              </span>
            </div>

            <div className="kd-subcard kd-muted" style={{ fontSize: '12px' }}>
              {inspectItem.item.unlockedAt
                ? `Unlocked: ${formatDateTimeCompact(inspectItem.item.unlockedAt)}`
                : inspectItem.item.unlocked
                  ? 'Unlocked in your Kick Inventory.'
                  : 'Not unlocked yet — keep opening Daily & 3h Watch Cases to collect this item.'}
              {inspectItem.item.description && (
                <div style={{ marginTop: '4px' }}>{inspectItem.item.description}</div>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
