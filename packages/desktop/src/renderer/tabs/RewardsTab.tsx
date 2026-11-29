import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  computeRewardAnalytics,
  formatWatchMinutes,
  formatWatchMinutesText,
  RARITY_META,
  RARITY_ORDER,
  type AppState,
  type CaseType,
  type CollectibleCatalogItem,
  type ItemCategory,
  type KeeperConfig,
  type RarityTier,
  type RewardStatsFilter,
  type RewardUnpackRecord,
} from '@kick-tracker/core';
import type { DesktopRuntimeStatus } from '../../shared/ipc.js';
import { KICK_THEME } from '../theme.js';
import {
  CASE_TYPE_OPTIONS,
  ITEM_CATEGORY_OPTIONS,
  formatDateTimeCompact,
  type DesktopActionOutcome,
} from '../desktopView.js';

export interface ManualRewardInput {
  caseType: CaseType;
  caseName: string;
  itemName: string;
  itemCategory: ItemCategory;
  rarity: RarityTier;
  isDuplicate: boolean;
  bonusWatchMinutes: string | number;
  notes?: string;
}

export type ManualRewardPayload = Omit<RewardUnpackRecord, 'id' | 'dedupeKey' | 'source'>;

export interface RewardsTabProps {
  state: AppState;
  status?: DesktopRuntimeStatus;
  onUpdateKeeperConfig?: (patch: Partial<KeeperConfig>) => Promise<DesktopActionOutcome>;
  onSyncAccountNow?: () => Promise<DesktopActionOutcome>;
  onDownloadCollectiblesLibrary?: () => Promise<DesktopActionOutcome>;
  onOpenCollectiblesPage?: () => Promise<DesktopActionOutcome>;
  onClaimReadyNow?: () => Promise<DesktopActionOutcome>;
  onLogReward: (record: ManualRewardPayload) => Promise<DesktopActionOutcome>;
  onUpdateReward: (
    id: string,
    patch: Partial<RewardUnpackRecord>,
  ) => Promise<DesktopActionOutcome>;
  onDeleteReward: (id: string) => Promise<DesktopActionOutcome>;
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

type InspectModalTarget =
  | { kind: 'collectible'; item: CollectibleCatalogItem; imageUrl: string | null }
  | { kind: 'reward'; record: RewardUnpackRecord; imageUrl: string | null };

function resolveDisplayImageUrl(
  collectibleId: string | undefined | null,
  itemName: string,
  directImageUrl: string | undefined | null,
  assetMap: Record<string, string>,
  catalog: readonly CollectibleCatalogItem[],
): string | null {
  if (collectibleId && assetMap[collectibleId]) {
    return assetMap[collectibleId];
  }
  const norm = itemName.trim().toLowerCase();
  const catalogMatch =
    (collectibleId ? catalog.find((c) => c.id === collectibleId) : undefined) ??
    catalog.find((c) => c.name.trim().toLowerCase() === norm);
  if (catalogMatch && assetMap[catalogMatch.id]) {
    return assetMap[catalogMatch.id];
  }
  return directImageUrl || catalogMatch?.imageUrl || null;
}

function getCollectibleFrameBorder(tier: RarityTier, unlocked: boolean): string {
  const color = KICK_THEME.rarityColors[tier];
  if (!unlocked) return '#24292E';
  if (tier === 'mythic') return '#EC4899';
  return color;
}

/**
 * Filter reward unpacks by case scope and case-insensitive search query, sorted newest-first.
 */
export function filterRewardRecords(
  records: readonly RewardUnpackRecord[],
  filter: RewardStatsFilter,
  searchQuery: string,
): RewardUnpackRecord[] {
  const query = searchQuery.trim().toLowerCase();

  return records
    .filter((record) => {
      if (filter.scope === 'daily' && record.caseType !== 'daily') return false;
      if (filter.scope === 'watch_event' && record.caseType !== 'watch_event') return false;
      if (filter.scope === 'case_name' && record.caseName !== filter.caseName) return false;

      if (!query) return true;
      return (
        record.itemName.toLowerCase().includes(query) ||
        record.caseName.toLowerCase().includes(query) ||
        record.rarity.toLowerCase().includes(query) ||
        record.itemCategory.toLowerCase().includes(query) ||
        (record.notes?.toLowerCase().includes(query) ?? false)
      );
    })
    .slice()
    .sort((a, b) => {
      const bMs = Date.parse(b.openedAt);
      const aMs = Date.parse(a.openedAt);
      return (Number.isFinite(bMs) ? bMs : 0) - (Number.isFinite(aMs) ? aMs : 0);
    });
}

/**
 * Validate and normalize a manual reward input before dispatching LOG_MANUAL_REWARD.
 */
export function validateManualRewardInput(
  input: ManualRewardInput,
  nowIso = new Date().toISOString(),
): { ok: true; record: ManualRewardPayload } | { ok: false; error: string } {
  const trimmedItem = input.itemName.trim();
  if (!trimmedItem) {
    return { ok: false, error: 'Item name is required.' };
  }
  const parsedMinutes = Number(input.bonusWatchMinutes);
  const safeBonusMinutes =
    Number.isFinite(parsedMinutes) && parsedMinutes > 0 ? Math.round(parsedMinutes) : 0;
  const trimmedNotes = input.notes?.trim();

  return {
    ok: true,
    record: {
      openedAt: nowIso,
      caseType: input.caseType,
      caseName: input.caseName.trim() || 'Reward Case',
      itemName: trimmedItem,
      itemCategory: input.itemCategory,
      rarity: input.rarity,
      isDuplicate: input.isDuplicate,
      bonusWatchMinutes: safeBonusMinutes,
      ...(trimmedNotes ? { notes: trimmedNotes } : {}),
    },
  };
}

/**
 * Validate and sanitize reward edit patches, preserving `notes: notes.trim()`.
 */
export function sanitizeRewardEditPatch(
  patch: Partial<RewardUnpackRecord>,
): { ok: true; patch: Partial<RewardUnpackRecord> } | { ok: false; error: string } {
  if (patch.itemName !== undefined && patch.itemName.trim().length === 0) {
    return { ok: false, error: 'Item name is required.' };
  }

  return {
    ok: true,
    patch: {
      ...patch,
      ...(patch.itemName !== undefined ? { itemName: patch.itemName.trim() } : {}),
      ...(patch.caseName !== undefined
        ? { caseName: patch.caseName.trim() || 'Reward Case' }
        : {}),
      ...(patch.bonusWatchMinutes !== undefined
        ? {
            bonusWatchMinutes:
              Number.isFinite(patch.bonusWatchMinutes) && patch.bonusWatchMinutes > 0
                ? Math.round(patch.bonusWatchMinutes)
                : 0,
          }
        : {}),
      ...(patch.notes !== undefined ? { notes: patch.notes.trim() } : {}),
    },
  };
}

export function RewardsTab({
  state,
  status,
  onUpdateKeeperConfig,
  onSyncAccountNow,
  onDownloadCollectiblesLibrary,
  onOpenCollectiblesPage,
  onClaimReadyNow,
  onLogReward,
  onUpdateReward,
  onDeleteReward,
}: RewardsTabProps) {
  const [filter, setFilter] = useState<RewardStatsFilter>({ scope: 'all' });
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [collectiblesSort, setCollectiblesSort] = useState<CollectiblesSortMode>('rarity');
  const [collectiblesFilter, setCollectiblesFilter] =
    useState<CollectiblesUnlockFilter>('all');
  const [collectiblesSearch, setCollectiblesSearch] = useState<string>('');
  const [inspectTarget, setInspectTarget] = useState<InspectModalTarget | null>(null);
  const [busy, setBusy] = useState<boolean>(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [automationFeedback, setAutomationFeedback] = useState<{
    tone: 'success' | 'error';
    message: string;
  } | null>(null);
  const [cutoffHourDraft, setCutoffHourDraft] = useState<string>(() =>
    state.keeperConfig.autoClaimCutoffHourLocal !== null &&
    state.keeperConfig.autoClaimCutoffHourLocal !== undefined
      ? String(state.keeperConfig.autoClaimCutoffHourLocal)
      : '23',
  );
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  useEffect(() => {
    if (
      state.keeperConfig.autoClaimCutoffHourLocal !== null &&
      state.keeperConfig.autoClaimCutoffHourLocal !== undefined
    ) {
      setCutoffHourDraft(String(state.keeperConfig.autoClaimCutoffHourLocal));
    }
  }, [state.keeperConfig.autoClaimCutoffHourLocal]);

  const [modalOpen, setModalOpen] = useState<boolean>(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [caseType, setCaseType] = useState<CaseType>('daily');
  const [caseName, setCaseName] = useState<string>('Daily Reward');
  const [itemName, setItemName] = useState<string>('');
  const [itemCategory, setItemCategory] = useState<ItemCategory>('emote');
  const [rarity, setRarity] = useState<RarityTier>('common');
  const [isDuplicate, setIsDuplicate] = useState<boolean>(false);
  const [bonusWatchMinutes, setBonusWatchMinutes] = useState<string>('0');
  const [notes, setNotes] = useState<string>('');
  const [modalError, setModalError] = useState<string | null>(null);

  const collectiblesCatalog = state.collectiblesCatalog ?? [];
  const collectiblesAssetMap = status?.collectiblesAssetMap ?? {};
  const collectiblesCacheStats = status?.collectiblesCacheStats;

  const unlockedCollectiblesCount = useMemo(
    () => collectiblesCatalog.filter((c) => c.unlocked).length,
    [collectiblesCatalog],
  );

  const filteredCollectibles = useMemo(() => {
    const q = collectiblesSearch.trim().toLowerCase();
    return collectiblesCatalog.filter((item) => {
      if (collectiblesFilter === 'unlocked' && !item.unlocked) return false;
      if (collectiblesFilter === 'locked' && item.unlocked) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.rarity.toLowerCase().includes(q) ||
        item.itemCategory.toLowerCase().includes(q)
      );
    });
  }, [collectiblesCatalog, collectiblesFilter, collectiblesSearch]);

  const groupedCollectibles = useMemo(() => {
    const groups: Array<{
      key: string;
      title: string;
      unlockedInGroup: number;
      totalInGroup: number;
      items: CollectibleCatalogItem[];
    }> = [];

    if (collectiblesSort === 'rarity') {
      for (const tier of DESCENDING_RARITIES) {
        const allOfTier = collectiblesCatalog.filter((c) => c.rarity === tier);
        const visibleOfTier = filteredCollectibles
          .filter((c) => c.rarity === tier)
          .slice()
          .sort((a, b) => {
            if (a.unlocked !== b.unlocked) return a.unlocked ? -1 : 1;
            return a.name.localeCompare(b.name);
          });
        if (visibleOfTier.length === 0) continue;
        groups.push({
          key: tier,
          title: RARITY_META[tier].label,
          unlockedInGroup: allOfTier.filter((c) => c.unlocked).length,
          totalInGroup: allOfTier.length,
          items: visibleOfTier,
        });
      }
      return groups;
    }

    if (collectiblesSort === 'unlocked') {
      const unlockedList = filteredCollectibles
        .filter((c) => c.unlocked)
        .slice()
        .sort(
          (a, b) =>
            RARITY_META[b.rarity].rank - RARITY_META[a.rarity].rank ||
            a.name.localeCompare(b.name),
        );
      const lockedList = filteredCollectibles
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
          items: unlockedList,
        });
      }
      if (lockedList.length > 0) {
        groups.push({
          key: 'locked',
          title: 'Locked',
          unlockedInGroup: 0,
          totalInGroup: lockedList.length,
          items: lockedList,
        });
      }
      return groups;
    }

    const categories: ItemCategory[] = ['emote', 'badge', 'collectible', 'prize', 'xp', 'other'];
    for (const cat of categories) {
      const allOfCat = collectiblesCatalog.filter((c) => c.itemCategory === cat);
      const visibleOfCat = filteredCollectibles
        .filter((c) => c.itemCategory === cat)
        .slice()
        .sort(
          (a, b) =>
            Number(b.unlocked) - Number(a.unlocked) ||
            RARITY_META[b.rarity].rank - RARITY_META[a.rarity].rank ||
            a.name.localeCompare(b.name),
        );
      if (visibleOfCat.length === 0) continue;
      groups.push({
        key: cat,
        title: cat.charAt(0).toUpperCase() + cat.slice(1) + 's',
        unlockedInGroup: allOfCat.filter((c) => c.unlocked).length,
        totalInGroup: allOfCat.length,
        items: visibleOfCat,
      });
    }
    return groups;
  }, [collectiblesCatalog, collectiblesSort, filteredCollectibles]);

  const handleDownloadLibrary = async (): Promise<void> => {
    if (!onDownloadCollectiblesLibrary) return;
    setBusy(true);
    setAutomationFeedback(null);
    try {
      const res = await onDownloadCollectiblesLibrary();
      if (!res.ok) {
        setAutomationFeedback({ tone: 'error', message: res.error });
      } else {
        const snapCatalog = res.snapshot?.appState.collectiblesCatalog ?? [];
        const unlockedCount = snapCatalog.filter((c) => c.unlocked).length;
        const cached = res.snapshot?.status.collectiblesCacheStats?.cachedCount ?? 0;
        setAutomationFeedback({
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
    setAutomationFeedback(null);
    try {
      const res = await onOpenCollectiblesPage();
      if (!res.ok) {
        setAutomationFeedback({ tone: 'error', message: res.error });
      } else {
        setAutomationFeedback({
          tone: 'success',
          message:
            'Opened Kick Collectibles page in-app — scrolling or browsing it will automatically capture and backlog your full collectibles library.',
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const uniqueCaseNames = useMemo(() => {
    const names = new Set<string>();
    for (const r of state.rewardUnpacks) {
      if (r.caseName.trim()) {
        names.add(r.caseName.trim());
      }
    }
    return Array.from(names).sort((a, b) => a.localeCompare(b));
  }, [state.rewardUnpacks]);

  const analytics = useMemo(
    () => computeRewardAnalytics(state.rewardUnpacks, filter),
    [state.rewardUnpacks, filter],
  );

  const filteredHistory = useMemo(
    () => filterRewardRecords(state.rewardUnpacks, filter, searchQuery),
    [state.rewardUnpacks, filter, searchQuery],
  );

  const openAddModal = (): void => {
    setEditingId(null);
    setCaseType('daily');
    setCaseName('Daily Reward');
    setItemName('');
    setItemCategory('emote');
    setRarity('common');
    setIsDuplicate(false);
    setBonusWatchMinutes('0');
    setNotes('');
    setModalError(null);
    setModalOpen(true);
  };

  const openEditModal = (record: RewardUnpackRecord): void => {
    setEditingId(record.id);
    setCaseType(record.caseType);
    setCaseName(record.caseName);
    setItemName(record.itemName);
    setItemCategory(record.itemCategory);
    setRarity(record.rarity);
    setIsDuplicate(record.isDuplicate);
    setBonusWatchMinutes(String(record.bonusWatchMinutes));
    setNotes(record.notes ?? '');
    setModalError(null);
    setModalOpen(true);
  };

  const handleCaseTypeChange = (nextType: CaseType): void => {
    const prevDefault = CASE_TYPE_OPTIONS.find((opt) => opt.value === caseType)?.defaultName;
    const nextDefault =
      CASE_TYPE_OPTIONS.find((opt) => opt.value === nextType)?.defaultName ?? 'Reward Case';
    setCaseType(nextType);
    if (!editingId && (!caseName.trim() || caseName === prevDefault)) {
      setCaseName(nextDefault);
    }
  };

  const handleModalSubmit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    setBusy(true);
    setModalError(null);
    try {
      const parsedMin = Number(bonusWatchMinutes);
      const safeBonusMin = Number.isFinite(parsedMin) && parsedMin > 0 ? Math.round(parsedMin) : 0;

      let result: DesktopActionOutcome;
      if (editingId) {
        const sanitized = sanitizeRewardEditPatch({
          caseType,
          caseName: caseName.trim() || 'Reward Case',
          itemName: itemName.trim(),
          itemCategory,
          rarity,
          isDuplicate,
          bonusWatchMinutes: safeBonusMin,
          notes: notes.trim(),
        });
        if (!sanitized.ok) {
          setModalError(sanitized.error);
          return;
        }
        result = await onUpdateReward(editingId, sanitized.patch);
      } else {
        const validated = validateManualRewardInput({
          caseType,
          caseName,
          itemName,
          itemCategory,
          rarity,
          isDuplicate,
          bonusWatchMinutes: safeBonusMin,
          notes,
        });
        if (!validated.ok) {
          setModalError(validated.error);
          return;
        }
        result = await onLogReward(validated.record);
      }

      if (!result.ok) {
        setModalError(result.error);
        return;
      }
      setModalOpen(false);
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (id: string): Promise<void> => {
    setBusy(true);
    setActionError(null);
    try {
      const result = await onDeleteReward(id);
      if (!result.ok) {
        setActionError(result.error);
      } else {
        setConfirmDeleteId(null);
      }
    } finally {
      setBusy(false);
    }
  };

  const savedHoursText = (analytics.totalBonusWatchMinutes / 60).toFixed(1);

  const challenges = status?.kickChallenges ?? [];
  const boxedCount = status?.boxedRewardIds?.length ?? 0;
  const readyDropCount = (status?.dropsCampaigns ?? []).reduce(
    (sum, camp) => sum + camp.rewards.filter((r) => r.readyToClaim && !r.claimed).length,
    0,
  );
  const claimableChallengesCount = challenges.filter((c) => c.status === 'claimable').length;
  const totalReadyToClaim = claimableChallengesCount + boxedCount + readyDropCount;
  const claimImmediately = state.keeperConfig.autoClaimCutoffHourLocal === null;
  const accountSync = status?.accountSync ?? null;

  const handleToggleAutoClaim = async (checked: boolean): Promise<void> => {
    if (!onUpdateKeeperConfig) return;
    setAutomationFeedback(null);
    const res = await onUpdateKeeperConfig({ autoClaimEnabled: checked });
    if (!res.ok) {
      setAutomationFeedback({ tone: 'error', message: res.error });
    }
  };

  const handleToggleAutoClaimDrops = async (checked: boolean): Promise<void> => {
    if (!onUpdateKeeperConfig) return;
    setAutomationFeedback(null);
    const res = await onUpdateKeeperConfig({ autoClaimDropsEnabled: checked });
    if (!res.ok) {
      setAutomationFeedback({ tone: 'error', message: res.error });
    }
  };

  const handleSelectTimingMode = async (immediate: boolean): Promise<void> => {
    if (!onUpdateKeeperConfig) return;
    setAutomationFeedback(null);
    if (immediate) {
      const res = await onUpdateKeeperConfig({ autoClaimCutoffHourLocal: null });
      if (!res.ok) setAutomationFeedback({ tone: 'error', message: res.error });
      return;
    }
    const parsed = Number.parseInt(cutoffHourDraft, 10);
    const hour = Number.isFinite(parsed) && parsed >= 0 && parsed <= 23 ? parsed : 23;
    setCutoffHourDraft(String(hour));
    const res = await onUpdateKeeperConfig({ autoClaimCutoffHourLocal: hour });
    if (!res.ok) setAutomationFeedback({ tone: 'error', message: res.error });
  };

  const handleCutoffDraftChange = async (raw: string): Promise<void> => {
    setCutoffHourDraft(raw);
    if (!onUpdateKeeperConfig) return;
    const parsed = Number.parseInt(raw, 10);
    if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 23) {
      const res = await onUpdateKeeperConfig({ autoClaimCutoffHourLocal: parsed });
      if (!res.ok) setAutomationFeedback({ tone: 'error', message: res.error });
    }
  };

  const handleSyncInventoryNow = async (): Promise<void> => {
    if (!onSyncAccountNow) return;
    setBusy(true);
    setAutomationFeedback(null);
    try {
      const res = await onSyncAccountNow();
      if (!res.ok) {
        setAutomationFeedback({ tone: 'error', message: res.error });
      } else {
        const sync = res.snapshot?.status.accountSync;
        const catalogCount = res.snapshot?.appState.collectiblesCatalog?.length ?? 0;
        if (sync && sync.collectiblesTotalCount === 0 && catalogCount === 0) {
          setAutomationFeedback({
            tone: 'success',
            message: `Synced ${sync.username || 'account'}: ${sync.rewardsInventoryCount} rewards, ${sync.claimedDropsCount} drops (${sync.newlyImportedRewardsCount} backlogged). Direct collectibles endpoint returned 0 items — click "Scan from Kick Collectibles Page" below to capture your full library.`,
          });
        } else if (sync) {
          setAutomationFeedback({
            tone: 'success',
            message: `Synced ${sync.username || 'account'}: ${sync.collectiblesOwnedCount}/${sync.collectiblesTotalCount ?? 0} collectibles, ${sync.rewardsInventoryCount} rewards, ${sync.claimedDropsCount} drops (+${sync.newlyImportedRewardsCount} backlogged).`,
          });
        } else {
          setAutomationFeedback({
            tone: 'success',
            message: 'Kick profile, cases, inventory collectibles, and drops history synced.',
          });
        }
      }
    } finally {
      setBusy(false);
    }
  };

  const handleClaimReadyNow = async (): Promise<void> => {
    if (!onClaimReadyNow) return;
    setBusy(true);
    setAutomationFeedback(null);
    try {
      const res = await onClaimReadyNow();
      if (!res.ok) {
        setAutomationFeedback({ tone: 'error', message: res.error });
      } else {
        setAutomationFeedback({
          tone: 'success',
          message: 'Claimed available Kick reward(s) and updated your unpack history.',
        });
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="kd-stack">
      <section
        className="kd-card"
        style={{ background: KICK_THEME.card, borderColor: KICK_THEME.border }}
      >
        <div className="kd-row" style={{ marginBottom: '12px', flexWrap: 'wrap', gap: '10px' }}>
          <div>
            <h2 className="kd-section-title">Auto-Open Cases &amp; Inventory Sync</h2>
            <p className="kd-muted kd-subtext">
              Automatically open Daily &amp; Watch cases as soon as they unlock and scan previous
              rewards from your Kick inventory.
            </p>
          </div>
          <div className="kd-row" style={{ gap: '8px', flexWrap: 'wrap' }}>
            <button
              type="button"
              className="kd-btn"
              disabled={busy || !onSyncAccountNow}
              onClick={() => void handleSyncInventoryNow()}
            >
              Scan Inventory &amp; Sync All
            </button>
            <button
              type="button"
              className={totalReadyToClaim > 0 ? 'kd-btn kd-btn-primary' : 'kd-btn'}
              disabled={busy || !onClaimReadyNow}
              onClick={() => void handleClaimReadyNow()}
            >
              {totalReadyToClaim > 0
                ? `Claim Ready Now (${totalReadyToClaim})`
                : 'Claim Ready Now'}
            </button>
          </div>
        </div>

        <div className="kd-grid-2" style={{ gap: '10px', marginBottom: '12px' }}>
          <label className="kd-toggle-row">
            <div>
              <div style={{ fontWeight: 700 }}>
                Auto-Open Cases When Available (
                {state.keeperConfig.autoClaimEnabled ? 'ON' : 'OFF'})
              </div>
              <div className="kd-muted" style={{ fontSize: '11px' }}>
                Opens Daily &amp; 3h Watch Reward cases automatically via Kick&apos;s rewards API
                (with safe DOM fallback). Never bypasses CAPTCHAs or verification.
              </div>
            </div>
            <input
              type="checkbox"
              aria-label="Auto-Open Cases When Available"
              checked={state.keeperConfig.autoClaimEnabled}
              onChange={(e) => void handleToggleAutoClaim(e.target.checked)}
            />
          </label>

          <label className="kd-toggle-row">
            <div>
              <div style={{ fontWeight: 700 }}>
                Auto-Claim Completed Drops (
                {state.keeperConfig.autoClaimDropsEnabled ? 'ON' : 'OFF'})
              </div>
              <div className="kd-muted" style={{ fontSize: '11px' }}>
                Automatically claims Kick Drops rewards as soon as a campaign reward reaches 100%.
              </div>
            </div>
            <input
              type="checkbox"
              aria-label="Auto-Claim Completed Drops"
              checked={Boolean(state.keeperConfig.autoClaimDropsEnabled)}
              onChange={(e) => void handleToggleAutoClaimDrops(e.target.checked)}
            />
          </label>
        </div>

        <div
          className="kd-row"
          style={{
            flexWrap: 'wrap',
            gap: '8px',
            padding: '10px 12px',
            background: '#0B0E0F',
            borderRadius: '8px',
            border: `1px solid ${KICK_THEME.border}`,
            marginBottom: '10px',
          }}
        >
          <span className="kd-muted" style={{ fontSize: '12px', fontWeight: 600 }}>
            Case Open Timing:
          </span>
          <button
            type="button"
            className={claimImmediately ? 'kd-seg kd-seg-active' : 'kd-seg'}
            onClick={() => void handleSelectTimingMode(true)}
          >
            Open Immediately When Ready
          </button>
          <button
            type="button"
            className={!claimImmediately ? 'kd-seg kd-seg-active' : 'kd-seg'}
            onClick={() => void handleSelectTimingMode(false)}
          >
            Wait Until Cutoff Hour
          </button>
          {!claimImmediately && (
            <label className="kd-row" style={{ gap: '6px', marginLeft: '4px' }}>
              <span className="kd-muted" style={{ fontSize: '11px' }}>
                Local Hour (0–23):
              </span>
              <input
                type="number"
                min={0}
                max={23}
                step={1}
                className="kd-input kd-mono"
                style={{ width: '72px', padding: '4px 8px' }}
                value={cutoffHourDraft}
                onChange={(e) => void handleCutoffDraftChange(e.target.value)}
              />
            </label>
          )}
        </div>

        {(challenges.length > 0 || boxedCount > 0 || readyDropCount > 0 || accountSync) && (
          <div className="kd-row" style={{ flexWrap: 'wrap', gap: '8px', justifyContent: 'flex-start' }}>
            {challenges.map((ch) => {
              const isClaimable = ch.status === 'claimable';
              const isClaimed = ch.status === 'claimed';
              return (
                <span
                  key={ch.id}
                  className="kd-badge kd-mono"
                  style={
                    isClaimable
                      ? {
                          color: KICK_THEME.accent,
                          borderColor: 'rgba(83, 252, 24, 0.45)',
                          background: 'rgba(83, 252, 24, 0.14)',
                        }
                      : isClaimed
                        ? { color: '#60A5FA', borderColor: 'rgba(59, 130, 246, 0.4)' }
                        : undefined
                  }
                >
                  {ch.name}: {ch.status}
                  {ch.progressMinutes !== null && ch.targetMinutes !== null
                    ? ` (${formatWatchMinutes(ch.progressMinutes)} / ${formatWatchMinutes(ch.targetMinutes)})`
                    : ''}
                </span>
              );
            })}
            {boxedCount > 0 && (
              <span
                className="kd-badge kd-mono"
                style={{
                  color: KICK_THEME.accent,
                  borderColor: 'rgba(83, 252, 24, 0.45)',
                  background: 'rgba(83, 252, 24, 0.14)',
                }}
              >
                Boxed Cases Ready: {boxedCount}
              </span>
            )}
            {readyDropCount > 0 && (
              <span
                className="kd-badge kd-mono"
                style={{
                  color: KICK_THEME.accent,
                  borderColor: 'rgba(83, 252, 24, 0.45)',
                  background: 'rgba(83, 252, 24, 0.14)',
                }}
              >
                Drops Ready to Claim: {readyDropCount}
              </span>
            )}
            {accountSync && (
              <span className="kd-badge kd-mono kd-muted">
                Last Sync: {formatDateTimeCompact(accountSync.syncedAt)} •{' '}
                {accountSync.collectiblesOwnedCount} collectibles •{' '}
                {accountSync.rewardsInventoryCount} rewards • {accountSync.claimedDropsCount}{' '}
                drops claimed
              </span>
            )}
          </div>
        )}

        {automationFeedback && (
          <div
            className={
              automationFeedback.tone === 'success' ? 'kd-alert kd-alert-success' : 'kd-alert'
            }
            style={{ marginTop: '10px' }}
          >
            {automationFeedback.message}
          </div>
        )}
      </section>

      <section
        className="kd-card"
        style={{ background: KICK_THEME.card, borderColor: KICK_THEME.border }}
      >
        <div className="kd-row" style={{ marginBottom: '10px', flexWrap: 'wrap', gap: '10px' }}>
          <div>
            <div className="kd-row" style={{ justifyContent: 'flex-start', gap: '8px' }}>
              <h2 className="kd-section-title">Collectibles</h2>
              <span className="kd-badge kd-mono" style={{ color: KICK_THEME.accent }}>
                {unlockedCollectiblesCount} of {collectiblesCatalog.length} Unlocked
              </span>
              {collectiblesCacheStats && collectiblesCacheStats.totalWithImages > 0 && (
                <span className="kd-badge kd-mono kd-muted">
                  {collectiblesCacheStats.syncing
                    ? 'Downloading images...'
                    : `${collectiblesCacheStats.cachedCount}/${collectiblesCacheStats.totalWithImages} cached locally`}
                </span>
              )}
            </div>
            <p className="kd-muted kd-subtext">
              Full Kick collectibles library showing unlocked vs. locked emotes, badges, and
              collectibles. Click any card to inspect full artwork.
            </p>
          </div>

          <div className="kd-row" style={{ gap: '8px', flexWrap: 'wrap' }}>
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

        <div className="kd-row" style={{ flexWrap: 'wrap', gap: '8px', marginBottom: '12px' }}>
          <div className="kd-row" style={{ gap: '6px', flexWrap: 'wrap' }}>
            <button
              type="button"
              className={collectiblesFilter === 'all' ? 'kd-seg kd-seg-active' : 'kd-seg'}
              onClick={() => setCollectiblesFilter('all')}
            >
              All ({collectiblesCatalog.length})
            </button>
            <button
              type="button"
              className={collectiblesFilter === 'unlocked' ? 'kd-seg kd-seg-active' : 'kd-seg'}
              onClick={() => setCollectiblesFilter('unlocked')}
            >
              Unlocked ({unlockedCollectiblesCount})
            </button>
            <button
              type="button"
              className={collectiblesFilter === 'locked' ? 'kd-seg kd-seg-active' : 'kd-seg'}
              onClick={() => setCollectiblesFilter('locked')}
            >
              Locked ({Math.max(0, collectiblesCatalog.length - unlockedCollectiblesCount)})
            </button>
          </div>

          <div className="kd-row" style={{ gap: '8px', flexWrap: 'wrap' }}>
            <input
              type="search"
              className="kd-input"
              style={{ width: '200px' }}
              placeholder="Search collectibles..."
              value={collectiblesSearch}
              onChange={(e) => setCollectiblesSearch(e.target.value)}
            />
            <label className="kd-row" style={{ gap: '6px' }}>
              <span className="kd-muted" style={{ fontSize: '12px' }}>
                Sort by:
              </span>
              <select
                aria-label="Sort collectibles by"
                className="kd-input"
                style={{ width: '130px' }}
                value={collectiblesSort}
                onChange={(e) => setCollectiblesSort(e.target.value as CollectiblesSortMode)}
              >
                <option value="rarity">Rarity</option>
                <option value="unlocked">Unlocked</option>
                <option value="type">Type</option>
              </select>
            </label>
          </div>
        </div>

        {collectiblesCatalog.length === 0 ? (
          <div className="kd-empty">
            No Kick Collectibles downloaded yet. Sign in to Kick and click{' '}
            <strong>Download Library</strong> above to pull the full catalog and artwork cache.
          </div>
        ) : groupedCollectibles.length === 0 ? (
          <div className="kd-empty">No collectibles match your current filter.</div>
        ) : (
          <div className="kd-stack" style={{ gap: '14px' }}>
            {groupedCollectibles.map((group) => (
              <div key={group.key}>
                <div style={{ marginBottom: '8px' }}>
                  <div style={{ fontWeight: 700, fontSize: '14px' }}>{group.title}</div>
                  <div className="kd-muted kd-mono" style={{ fontSize: '11px' }}>
                    {group.unlockedInGroup} of {group.totalInGroup} Unlocked
                  </div>
                </div>
                <div className="kd-collectible-grid">
                  {group.items.map((item) => {
                    const imgSrc = resolveDisplayImageUrl(
                      item.id,
                      item.name,
                      item.imageUrl,
                      collectiblesAssetMap,
                      collectiblesCatalog,
                    );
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
                        onClick={() =>
                          setInspectTarget({ kind: 'collectible', item, imageUrl: imgSrc })
                        }
                      >
                        {!item.unlocked && (
                          <span
                            className="kd-collectible-lock-badge"
                            title="Locked collectible"
                            aria-label="Locked"
                          >
                            🔒
                          </span>
                        )}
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
                          {imgSrc ? (
                            <img
                              src={imgSrc}
                              alt={item.name}
                              loading="lazy"
                              className="kd-collectible-thumb"
                            />
                          ) : (
                            <span
                              className="kd-mono"
                              style={{
                                fontSize: '18px',
                                fontWeight: 800,
                                color: tierColor,
                              }}
                            >
                              {item.name.slice(0, 2).toUpperCase()}
                            </span>
                          )}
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
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section
        className="kd-card"
        style={{ background: KICK_THEME.card, borderColor: KICK_THEME.border }}
      >
        <div className="kd-row" style={{ flexWrap: 'wrap', gap: '10px' }}>
          <div className="kd-row" style={{ gap: '6px', flexWrap: 'wrap' }}>
            <button
              type="button"
              className={filter.scope === 'all' ? 'kd-seg kd-seg-active' : 'kd-seg'}
              onClick={() => setFilter({ scope: 'all' })}
            >
              All Cases
            </button>
            <button
              type="button"
              className={filter.scope === 'daily' ? 'kd-seg kd-seg-active' : 'kd-seg'}
              onClick={() => setFilter({ scope: 'daily' })}
            >
              Daily Reward
            </button>
            <button
              type="button"
              className={filter.scope === 'watch_event' ? 'kd-seg kd-seg-active' : 'kd-seg'}
              onClick={() => setFilter({ scope: 'watch_event' })}
            >
              Watch / Event Cases
            </button>
          </div>

          <div className="kd-row" style={{ gap: '8px', flexWrap: 'wrap' }}>
            <select
              aria-label="Filter by specific case name"
              className="kd-input"
              style={{ width: '210px' }}
              value={filter.scope === 'case_name' ? filter.caseName ?? '' : ''}
              onChange={(e) => {
                const name = e.target.value;
                setFilter(name ? { scope: 'case_name', caseName: name } : { scope: 'all' });
              }}
            >
              <option value="">Specific Case Name...</option>
              {uniqueCaseNames.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>

            <button type="button" className="kd-btn kd-btn-primary" onClick={openAddModal}>
              + Add Reward
            </button>
          </div>
        </div>
      </section>

      <div className="kd-grid-4">
        <div
          className="kd-card"
          style={{ background: KICK_THEME.card, borderColor: KICK_THEME.border }}
        >
          <div className="kd-muted kd-label">Total Cases</div>
          <div className="kd-mono kd-kpi">{analytics.totalCount}</div>
          <div className="kd-muted kd-mono" style={{ fontSize: '12px', marginTop: '4px' }}>
            {analytics.newCount} New / {analytics.duplicateCount} Dup (
            {analytics.duplicateRatePercent.toFixed(1)}%)
          </div>
        </div>

        <div
          className="kd-card"
          style={{ background: KICK_THEME.card, borderColor: KICK_THEME.border }}
        >
          <div className="kd-muted kd-label">Bonus Watch Time Saved</div>
          <div className="kd-mono kd-kpi" style={{ color: KICK_THEME.accent }}>
            {formatWatchMinutes(analytics.totalBonusWatchMinutes)}
          </div>
          <div className="kd-muted kd-mono" style={{ fontSize: '12px', marginTop: '4px' }}>
            {analytics.totalBonusWatchMinutes}m • {savedHoursText}h total saved
          </div>
        </div>

        <div
          className="kd-card"
          style={{ background: KICK_THEME.card, borderColor: KICK_THEME.border }}
        >
          <div className="kd-muted kd-label">Avg Bonus per Case / Dup</div>
          <div className="kd-mono kd-kpi">
            {analytics.avgBonusMinutesPerCase >= 60
              ? formatWatchMinutes(Math.round(analytics.avgBonusMinutesPerCase))
              : `${analytics.avgBonusMinutesPerCase.toFixed(1)}m`}
          </div>
          <div className="kd-muted kd-mono" style={{ fontSize: '12px', marginTop: '4px' }}>
            {analytics.avgBonusMinutesPerDuplicate >= 60
              ? formatWatchMinutes(Math.round(analytics.avgBonusMinutesPerDuplicate))
              : `${analytics.avgBonusMinutesPerDuplicate.toFixed(1)}m`}{' '}
            per duplicate
          </div>
        </div>

        <div
          className="kd-card"
          style={{ background: KICK_THEME.card, borderColor: KICK_THEME.border }}
        >
          <div className="kd-muted kd-label">Dry Streaks</div>
          <div className="kd-stack" style={{ gap: '4px', marginTop: '6px' }}>
            <div className="kd-row kd-mono" style={{ fontSize: '12px' }}>
              <span style={{ color: KICK_THEME.rarityColors.rare }}>Rare+</span>
              <strong>{analytics.dryStreakRarePlus}</strong>
            </div>
            <div className="kd-row kd-mono" style={{ fontSize: '12px' }}>
              <span style={{ color: KICK_THEME.rarityColors.epic }}>Epic+</span>
              <strong>{analytics.dryStreakEpicPlus}</strong>
            </div>
            <div className="kd-row kd-mono" style={{ fontSize: '12px' }}>
              <span style={{ color: KICK_THEME.rarityColors.legendary }}>Legendary+</span>
              <strong>{analytics.dryStreakLegendaryPlus}</strong>
            </div>
          </div>
        </div>
      </div>

      <section
        className="kd-card"
        style={{ background: KICK_THEME.card, borderColor: KICK_THEME.border }}
      >
        <div className="kd-row" style={{ marginBottom: '12px' }}>
          <div>
            <h2 className="kd-section-title">6-Tier Rarity Distribution &amp; 95% Wilson CI</h2>
            <p className="kd-muted kd-subtext">
              Empirical drop rates with 95% Wilson score confidence intervals across your filtered
              unpacks.
            </p>
          </div>
        </div>

        <div className="kd-table-wrap">
          <table className="kd-table">
            <thead>
              <tr>
                <th>Rarity Tier</th>
                <th>Distribution</th>
                <th style={{ textAlign: 'right' }}>Pulls</th>
                <th style={{ textAlign: 'right' }}>Empirical %</th>
                <th style={{ textAlign: 'right' }}>95% Wilson CI</th>
              </tr>
            </thead>
            <tbody>
              {analytics.byRarity.map((row) => {
                const meta = RARITY_META[row.tier];
                const color = KICK_THEME.rarityColors[row.tier];
                const barWidth =
                  row.count > 0 ? Math.min(100, Math.max(3, row.empiricalPercent)) : 0;

                return (
                  <tr key={row.tier}>
                    <td>
                      <div className="kd-row" style={{ justifyContent: 'flex-start', gap: '8px' }}>
                        <span className="kd-rarity-swatch" style={{ background: color }} />
                        <span style={{ fontWeight: 600 }}>{meta.label}</span>
                      </div>
                    </td>
                    <td style={{ minWidth: '180px' }}>
                      <div className="kd-bar-track" style={{ height: '8px' }}>
                        <div
                          className="kd-bar-fill"
                          style={{ width: `${barWidth}%`, background: color }}
                        />
                      </div>
                    </td>
                    <td className="kd-mono" style={{ textAlign: 'right' }}>
                      {row.count}
                    </td>
                    <td className="kd-mono" style={{ textAlign: 'right' }}>
                      {row.empiricalPercent.toFixed(1)}%
                    </td>
                    <td className="kd-mono kd-muted" style={{ textAlign: 'right' }}>
                      {row.ci95LowPercent.toFixed(1)}%–{row.ci95HighPercent.toFixed(1)}%
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <section
        className="kd-card"
        style={{ background: KICK_THEME.card, borderColor: KICK_THEME.border }}
      >
        <div className="kd-row" style={{ marginBottom: '12px', flexWrap: 'wrap', gap: '10px' }}>
          <div>
            <h2 className="kd-section-title">Unpack History ({filteredHistory.length})</h2>
            <p className="kd-muted kd-subtext">
              Search, manually log, edit, or remove captured reward records.
            </p>
          </div>
          <input
            type="search"
            className="kd-input"
            style={{ width: '260px' }}
            placeholder="Search item, case, rarity, notes..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
        </div>

        {actionError && (
          <div className="kd-alert" style={{ marginBottom: '10px' }}>
            {actionError}
          </div>
        )}

        {filteredHistory.length === 0 ? (
          <div className="kd-empty">
            No reward unpacks match the current filter. Click &ldquo;+ Add Reward&rdquo; to log a
            case manually.
          </div>
        ) : (
          <div className="kd-table-wrap">
            <table className="kd-table">
              <thead>
                <tr>
                  <th>Opened</th>
                  <th>Case</th>
                  <th>Item</th>
                  <th>Rarity</th>
                  <th>Result</th>
                  <th>Source</th>
                  <th style={{ textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredHistory.map((record) => {
                  const meta = RARITY_META[record.rarity];
                  const color = KICK_THEME.rarityColors[record.rarity];
                  const confirming = confirmDeleteId === record.id;
                  const rowImgSrc = resolveDisplayImageUrl(
                    record.collectibleId,
                    record.itemName,
                    record.imageUrl,
                    collectiblesAssetMap,
                    collectiblesCatalog,
                  );

                  return (
                    <tr
                      key={record.id}
                      className="kd-history-row-clickable"
                      onClick={() =>
                        setInspectTarget({ kind: 'reward', record, imageUrl: rowImgSrc })
                      }
                    >
                      <td className="kd-mono kd-muted" style={{ whiteSpace: 'nowrap' }}>
                        {formatDateTimeCompact(record.openedAt)}
                      </td>
                      <td>
                        <div style={{ fontWeight: 600 }}>{record.caseName}</div>
                        <div className="kd-muted kd-mono" style={{ fontSize: '11px' }}>
                          {record.caseType}
                        </div>
                      </td>
                      <td>
                        <div
                          className="kd-row"
                          style={{ justifyContent: 'flex-start', gap: '8px' }}
                        >
                          <div
                            style={{
                              width: '32px',
                              height: '32px',
                              borderRadius: '6px',
                              border: `1px solid ${color}`,
                              background: '#0B0E0F',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              flexShrink: 0,
                              overflow: 'hidden',
                            }}
                          >
                            {rowImgSrc ? (
                              <img
                                src={rowImgSrc}
                                alt={record.itemName}
                                className="kd-collectible-thumb"
                              />
                            ) : (
                              <span
                                className="kd-mono"
                                style={{ fontSize: '11px', fontWeight: 700, color }}
                              >
                                {record.itemName.slice(0, 2).toUpperCase()}
                              </span>
                            )}
                          </div>
                          <div>
                            <div style={{ fontWeight: 600 }}>
                              {formatWatchMinutesText(record.itemName)}
                            </div>
                            <div className="kd-muted" style={{ fontSize: '11px' }}>
                              {record.itemCategory}
                              {record.notes ? ` • ${formatWatchMinutesText(record.notes)}` : ''}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td>
                        <span className="kd-badge" style={{ gap: '6px' }}>
                          <span className="kd-rarity-swatch" style={{ background: color }} />
                          <span>{meta.label}</span>
                        </span>
                      </td>
                      <td className="kd-mono">
                        {record.isDuplicate
                          ? `Duplicate (+${formatWatchMinutes(record.bonusWatchMinutes)})`
                          : 'New Item'}
                      </td>
                      <td className="kd-mono kd-muted">{record.source}</td>
                      <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                        <div
                          className="kd-row"
                          style={{ justifyContent: 'flex-end', gap: '6px' }}
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            className="kd-btn"
                            disabled={busy}
                            onClick={() =>
                              setInspectTarget({ kind: 'reward', record, imageUrl: rowImgSrc })
                            }
                          >
                            View
                          </button>
                          <button
                            type="button"
                            className="kd-btn"
                            disabled={busy}
                            onClick={() => openEditModal(record)}
                          >
                            Edit
                          </button>
                          {confirming ? (
                            <>
                              <button
                                type="button"
                                className="kd-btn kd-btn-danger"
                                disabled={busy}
                                onClick={() => void handleDelete(record.id)}
                              >
                                Confirm
                              </button>
                              <button
                                type="button"
                                className="kd-btn"
                                disabled={busy}
                                onClick={() => setConfirmDeleteId(null)}
                              >
                                Cancel
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              className="kd-btn kd-btn-danger"
                              disabled={busy}
                              onClick={() => setConfirmDeleteId(record.id)}
                            >
                              Delete
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {inspectTarget && (
        <div
          className="kd-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Inspect Reward Image"
          onClick={() => setInspectTarget(null)}
        >
          <div className="kd-modal" onClick={(e) => e.stopPropagation()}>
            {(() => {
              const isCollectible = inspectTarget.kind === 'collectible';
              const title = isCollectible
                ? inspectTarget.item.name
                : formatWatchMinutesText(inspectTarget.record.itemName);
              const tier = isCollectible
                ? inspectTarget.item.rarity
                : inspectTarget.record.rarity;
              const category = isCollectible
                ? inspectTarget.item.itemCategory
                : inspectTarget.record.itemCategory;
              const unlocked = isCollectible ? inspectTarget.item.unlocked : true;
              const tierColor = KICK_THEME.rarityColors[tier];
              const meta = RARITY_META[tier];

              return (
                <>
                  <div className="kd-row">
                    <strong style={{ fontSize: '16px' }}>{title}</strong>
                    <button
                      type="button"
                      className="kd-btn"
                      onClick={() => setInspectTarget(null)}
                    >
                      Close
                    </button>
                  </div>

                  <div
                    className="kd-inspect-showcase"
                    style={{
                      border: `2px solid ${getCollectibleFrameBorder(tier, unlocked)}`,
                      boxShadow: unlocked ? `0 0 24px ${tierColor}33` : undefined,
                      opacity: unlocked ? 1 : 0.65,
                    }}
                  >
                    {inspectTarget.imageUrl ? (
                      <img
                        src={inspectTarget.imageUrl}
                        alt={title}
                        className="kd-collectible-thumb"
                      />
                    ) : (
                      <span
                        className="kd-mono"
                        style={{ fontSize: '36px', fontWeight: 800, color: tierColor }}
                      >
                        {title.slice(0, 2).toUpperCase()}
                      </span>
                    )}
                  </div>

                  <div
                    className="kd-row"
                    style={{ justifyContent: 'center', gap: '8px', flexWrap: 'wrap' }}
                  >
                    <span className="kd-badge" style={{ gap: '6px' }}>
                      <span className="kd-rarity-swatch" style={{ background: tierColor }} />
                      <span>{meta.label}</span>
                    </span>
                    <span className="kd-badge kd-mono">{category}</span>
                    <span
                      className="kd-badge kd-mono"
                      style={
                        unlocked
                          ? {
                              color: KICK_THEME.accent,
                              borderColor: 'rgba(83, 252, 24, 0.35)',
                            }
                          : undefined
                      }
                    >
                      {unlocked ? 'Unlocked' : 'Locked'}
                    </span>
                  </div>

                  {isCollectible ? (
                    <div className="kd-subcard kd-muted" style={{ fontSize: '12px' }}>
                      {inspectTarget.item.unlockedAt
                        ? `Unlocked: ${formatDateTimeCompact(inspectTarget.item.unlockedAt)}`
                        : unlocked
                          ? 'Unlocked in your Kick Inventory.'
                          : 'Locked — keep opening Daily & 3h Watch Cases to unlock.'}
                      {inspectTarget.item.description && (
                        <div style={{ marginTop: '4px' }}>{inspectTarget.item.description}</div>
                      )}
                    </div>
                  ) : (
                    <div className="kd-subcard kd-stack" style={{ gap: '4px', fontSize: '12px' }}>
                      <div>
                        <strong>Case:</strong> {inspectTarget.record.caseName} (
                        {inspectTarget.record.caseType})
                      </div>
                      <div>
                        <strong>Opened:</strong>{' '}
                        {formatDateTimeCompact(inspectTarget.record.openedAt)}
                      </div>
                      <div>
                        <strong>Result:</strong>{' '}
                        {inspectTarget.record.isDuplicate
                          ? `Duplicate (+${formatWatchMinutes(inspectTarget.record.bonusWatchMinutes)} bonus watch time)`
                          : 'New Unlock'}
                      </div>
                      {inspectTarget.record.notes && (
                        <div className="kd-muted">
                          {formatWatchMinutesText(inspectTarget.record.notes)}
                        </div>
                      )}
                    </div>
                  )}

                  {!isCollectible && (
                    <div className="kd-row" style={{ justifyContent: 'flex-end', gap: '8px' }}>
                      <button
                        type="button"
                        className="kd-btn"
                        onClick={() => {
                          const targetRecord = inspectTarget.record;
                          setInspectTarget(null);
                          openEditModal(targetRecord);
                        }}
                      >
                        Edit Record
                      </button>
                    </div>
                  )}
                </>
              );
            })()}
          </div>
        </div>
      )}

      {modalOpen && (
        <div
          className="kd-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={editingId ? 'Edit Reward' : 'Log Manual Reward'}
        >
          <form className="kd-modal" onSubmit={(e) => void handleModalSubmit(e)}>
            <div className="kd-row">
              <strong style={{ fontSize: '15px' }}>
                {editingId ? 'Edit Reward Record' : 'Log Manual Reward'}
              </strong>
              <button type="button" className="kd-btn" onClick={() => setModalOpen(false)}>
                Close
              </button>
            </div>

            <div className="kd-grid-2">
              <label className="kd-field">
                <span>Case Type</span>
                <select
                  className="kd-input"
                  value={caseType}
                  onChange={(e) => handleCaseTypeChange(e.target.value as CaseType)}
                >
                  {CASE_TYPE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="kd-field">
                <span>Category</span>
                <select
                  className="kd-input"
                  value={itemCategory}
                  onChange={(e) => setItemCategory(e.target.value as ItemCategory)}
                >
                  {ITEM_CATEGORY_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <label className="kd-field">
              <span>Case Name</span>
              <input
                type="text"
                className="kd-input"
                value={caseName}
                onChange={(e) => setCaseName(e.target.value)}
              />
            </label>

            <label className="kd-field">
              <span>Item Name</span>
              <input
                type="text"
                className="kd-input"
                placeholder="e.g. FEELSCOMFYMAN"
                value={itemName}
                onChange={(e) => setItemName(e.target.value)}
              />
            </label>

            <div className="kd-field">
              <span>Rarity</span>
              <div className="kd-rarity-grid">
                {RARITY_ORDER.map((tier) => {
                  const meta = RARITY_META[tier];
                  const selected = rarity === tier;
                  return (
                    <button
                      key={tier}
                      type="button"
                      className={selected ? 'kd-rarity-btn kd-rarity-selected' : 'kd-rarity-btn'}
                      onClick={() => setRarity(tier)}
                    >
                      <span
                        className="kd-rarity-swatch"
                        style={{ background: KICK_THEME.rarityColors[tier] }}
                      />
                      <span>{meta.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="kd-grid-2" style={{ alignItems: 'center' }}>
              <label className="kd-check">
                <input
                  type="checkbox"
                  checked={isDuplicate}
                  onChange={(e) => setIsDuplicate(e.target.checked)}
                />
                <span>Duplicate</span>
              </label>

              <label className="kd-field">
                <span>Bonus Watch Minutes</span>
                <input
                  type="number"
                  min={0}
                  step={1}
                  className="kd-input kd-mono"
                  value={bonusWatchMinutes}
                  onChange={(e) => setBonusWatchMinutes(e.target.value)}
                />
              </label>
            </div>

            <label className="kd-field">
              <span>Notes (optional)</span>
              <input
                type="text"
                className="kd-input"
                placeholder="Optional note"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
              />
            </label>

            {modalError && <div className="kd-alert">{modalError}</div>}

            <div className="kd-row" style={{ justifyContent: 'flex-end', gap: '8px' }}>
              <button type="button" className="kd-btn" onClick={() => setModalOpen(false)}>
                Cancel
              </button>
              <button type="submit" className="kd-btn kd-btn-primary" disabled={busy}>
                {editingId ? 'Save Changes' : 'Save Reward'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
