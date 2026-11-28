# Kick Watch-Time, Level & Rewards Tracker Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build `@kick-tracker/core` (pure TypeScript level/ETA calculator, 6-tier reward odds analyzer, priority-channel resolver, Kick JSON/DOM parsers, and JSON/CSV portability) and `@kick-tracker/extension` (Chromium MV3 extension with passive network tap, DOM observer, non-stop priority-channel Keeper, Shadow DOM HUD, Popup, and 4-tab Analytics Dashboard).

**Architecture:** npm workspaces TypeScript monorepo separating zero-DOM domain logic in `packages/core` from Chromium MV3 browser orchestration and React UI in `packages/extension`, communicating via typed message contracts and a serialized `chrome.storage.local` `AppState` (`schemaVersion: 1`).

**Tech Stack:** TypeScript 5, Node 22 / npm workspaces, Vitest, Vite 6, React 19, Chromium Manifest V3.

**Spec:** `docs/superpowers/specs/2026-11-28-kick-extension-design.md`

## Global Constraints

- `packages/core` must have zero imports from `chrome.*`, `window`, `document`, Electron, or Node `fs`/`path`; all time-dependent functions take an explicit `nowMs: number` or ISO-8601 timestamp parameter.
- Canonical state uses `CURRENT_SCHEMA_VERSION = 1` with bounded ring-buffer caps: `xpSamples` (500), `watchSessions` (1,000), `healthLog` (200), `debugCaptures` (30).
- `keeperConfig.autoClaimEnabled` MUST default to `false`; never bypass login walls, Cloudflare Turnstile/challenges, or CAPTCHAs; halt reloads/switching immediately on `auth_blocked`.
- `mainWorldTap.ts` runs in MV3 `"world": "MAIN"` at `"document_start"` on `https://kick.com/*`, clones JSON responses non-destructively, and strips `Authorization`, `Cookie`, `Set-Cookie`, CSRF tokens, email, and payment fields.
- Kick visual theme tokens: background `#0B0E0F`, elevated card `#14171A`, border `#24292E`, primary accent `#53FC18`, muted text `#9CA3AF`, 6 rarity tiers (`common` `#9CA3AF`, `uncommon` `#22C55E`, `rare` `#3B82F6`, `epic` `#EF4444`, `legendary` `#F59E0B`, `mythic` prismatic gradient).
- All verification commands must run cleanly on Windows PowerShell (Node v22.19.0 / npm 10.9.3) via workspace `npm` scripts.

## Review Focus

- **Sleep/wake clock jump on heartbeat (Task 4):** When a heartbeat arrives hours after the previous tick, `recordWatchHeartbeat` must cap credited active seconds to `<= 30` per heartbeat so neither `channelStats` nor `watchCaseProgressMinutes` inflates.
- **Duplicate-reward XP burst between samples (Task 2):** When a `+25m` or `+12h` duplicate conversion jumps `totalXp` abruptly, `calibrateXpRate` must reject intervals with `isDuplicateBoost`, overlapping duplicate unpacks, or implied rates outside `30–300 XP/hr`.
- **Simultaneous API + DOM capture of the same unpack (Tasks 5 & 8):** When `mainWorldTap` and `domObserver` capture the same case opening within 2 minutes, `buildRewardDedupeKey` + state upsert must merge into one `RewardUnpackRecord` (preferring richer fields) instead of double-counting odds or bonus watch minutes.
- **Daily reset rollover past `01:00 AM` without reopening modal (Task 3):** When `nowMs` passes `dailyResetAtIso`, `computeStreakTimers` must roll the reset deadline forward in 24h increments, advance `cycleKey`, and reset `watchCaseProgressMinutes` for the new cycle rather than returning negative countdowns.
- **Cloudflare/login wall mid-session on Keeper tab (Task 8):** When `isAuthOrChallengePage: true` arrives in a heartbeat, `keeperEngine` must set `playbackState = 'auth_blocked'`, stop all reload/switch actions, disable auto-claim if enabled, and fire a single deduplicated `Action Needed` notification.

---

## File Structure Map

| File | Responsibility |
| --- | --- |
| `package.json`, `tsconfig.base.json` | npm workspaces root (`packages/*`) and shared strict TS config |
| `packages/core/src/storage/schema.ts` | `AppState` v1 types, `createDefaultAppState()`, bounded ring-buffer append helpers |
| `packages/core/src/storage/portability.ts` | `exportStateToJson`, `importStateFromJson` (`replace`/`merge`), CSV exporters |
| `packages/core/src/level/xpCalibrator.ts` | Observed XP/hr calibration (`120 XP/hr` prior) with duplicate-spike rejection |
| `packages/core/src/level/etaCalculator.ts` | Exact & DOM-`%` next-level ETA + multi-level pure/bonus-adjusted projections |
| `packages/core/src/rewards/rarity.ts` | 6-tier rarity taxonomy, colors, order, and tier-threshold helpers |
| `packages/core/src/rewards/rewardStats.ts` | Filtered empirical %, 95% Wilson CI (`z = 1.96`), dry streaks, bonus time saved |
| `packages/core/src/rewards/streakTimer.ts` | Daily reset countdown rollover, `cycleKey`, and 3h watch-case progress |
| `packages/core/src/channels/priorityResolver.ts` | Pure priority target selection, `#1` snap-back, fallback modes, anti-flap |
| `packages/core/src/channels/channelLedger.ts` | Capped (`<= 30s`) watch-heartbeat crediting & session splitting (`> 120s` gap) |
| `packages/core/src/parsers/dedupe.ts` | Deterministic 2-minute-bucket `buildRewardDedupeKey` and record merge helper |
| `packages/core/src/parsers/apiPayloadParser.ts` | Defensive Kick JSON payload normalizers + secret/token sanitizer |
| `packages/core/src/parsers/domSnapshotParser.ts` | Kick profile dropdown & `Claim Your Rewards` modal text/dot normalizers |
| `packages/core/src/index.ts` | Public barrel export for `@kick-tracker/core` |
| `packages/extension/manifest.json` | Chromium MV3 manifest (`MAIN` + `ISOLATED` scripts, popup, dashboard, alarms) |
| `packages/extension/vite.config.ts` | Multi-entry Vite build producing valid MV3 `dist/` bundle |
| `packages/extension/src/shared/{messages,storageClient,theme}.ts` | Discriminated runtime/postMessage contracts, serialized storage queue, theme tokens |
| `packages/extension/src/content/{mainWorldTap,isolatedBridge,domObserver,playerMonitor}.ts` | Passive `fetch` tap, bridge, DOM MutationObserver, playback heartbeat, Eco 160p, opt-in auto-claim |
| `packages/extension/src/content/hud/` | Shadow DOM draggable/collapsible Kick HUD pill & expanded quick card |
| `packages/extension/src/background/{serviceWorker,keeperEngine,notifier}.ts` | `chrome.alarms` lifecycle, Keeper tab/window owner, backoff reloader, notifications |
| `packages/extension/src/popup/` | Quick-control extension popup (`popup.html`) |
| `packages/extension/src/dashboard/` | Full 4-tab Analytics & Settings dashboard (`dashboard.html`) |

---

### Task 1: Monorepo Workspace, Canonical `AppState` Schema & JSON/CSV Portability

**Files:**
- Create: `package.json`
- Create: `tsconfig.base.json`
- Create: `packages/core/package.json`
- Create: `packages/core/tsconfig.json`
- Create: `packages/core/vitest.config.ts`
- Create: `packages/core/src/storage/schema.ts`
- Create: `packages/core/src/storage/portability.ts`
- Create: `packages/core/src/index.ts`
- Test: `packages/core/test/portability.test.ts`

**Interfaces:**
- Consumes: none (foundation task).
- Produces:
  - All `AppState` v1 types (`CURRENT_SCHEMA_VERSION`, `RarityTier`, `CaseType`, `ItemCategory`, `CaptureSource`, `ProfileProgress`, `XpSample`, `StreakState`, `RewardUnpackRecord`, `ChannelStats`, `WatchSession`, `KeeperMode`, `FallbackMode`, `PlaybackState`, `KeeperConfig`, `HealthLogEntry`, `KeeperRuntime`, `NotificationPrefs`, `UiPrefs`, `DebugCaptureEntry`, `AppState`)
  - `createDefaultAppState(nowIso?: string): AppState`
  - `appendXpSample(state: AppState, sample: XpSample): AppState`
  - `appendWatchSession(state: AppState, session: WatchSession): AppState`
  - `appendHealthLog(state: AppState, entry: HealthLogEntry): AppState`
  - `appendDebugCapture(state: AppState, entry: DebugCaptureEntry): AppState`
  - `exportStateToJson(state: AppState): string`
  - `importStateFromJson(rawJson: string, existingState: AppState, mode: 'replace' | 'merge'): { ok: true; state: AppState } | { ok: false; error: string }`
  - `exportRewardsToCsv(records: RewardUnpackRecord[]): string`
  - `exportChannelsToCsv(stats: Record<string, ChannelStats>): string`

- [ ] **Step 1: Scaffold root & `packages/core` configs, install devDependencies (`typescript`, `vitest`)**

Create root `package.json` (`"workspaces": ["packages/*"]`), `tsconfig.base.json` (strict TS, ES2022, bundler moduleResolution), `packages/core/package.json` (`name: "@kick-tracker/core"`, scripts `"test": "vitest run"`, `"typecheck": "tsc --noEmit"`), `packages/core/tsconfig.json`, and `packages/core/vitest.config.ts`. Run `npm install` at workspace root.

- [ ] **Step 2: Write failing tests in `packages/core/test/portability.test.ts`**

```ts
import { describe, it, expect } from 'vitest';
import {
  CURRENT_SCHEMA_VERSION,
  createDefaultAppState,
  appendXpSample,
  appendHealthLog,
  appendDebugCapture,
  appendWatchSession,
  exportStateToJson,
  importStateFromJson,
  exportRewardsToCsv,
  exportChannelsToCsv,
} from '../src/index.js';

describe('schema & portability', () => {
  it('defaults autoClaimEnabled to false and enforces ring buffer caps', () => {
    let state = createDefaultAppState('2026-11-28T10:00:00.000Z');
    expect(state.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(state.keeperConfig.autoClaimEnabled).toBe(false);
    expect(state.uiPrefs.debugCaptureEnabled).toBe(false);

    for (let i = 0; i < 510; i++) {
      state = appendXpSample(state, {
        timestamp: `2026-11-28T10:00:${String(i % 60).padStart(2, '0')}.000Z`,
        level: 63, totalXp: 1000 + i, progressXp: i, xpToNextLevel: 5000 - i,
        percentToNextLevel: 75, source: 'api', isDuplicateBoost: false,
      });
    }
    expect(state.xpSamples).toHaveLength(500);
    expect(state.xpSamples[0].totalXp).toBe(1010);

    for (let i = 0; i < 205; i++) {
      state = appendHealthLog(state, { timestamp: '2026-11-28T10:00:00.000Z', event: 'started', channelSlug: 'x', detail: String(i) });
    }
    expect(state.keeperRuntime.healthLog).toHaveLength(200);

    for (let i = 0; i < 35; i++) {
      state = appendDebugCapture(state, { capturedAt: '2026-11-28T10:00:00.000Z', channel: 'api', endpointOrSelector: '/a', sanitizedPreview: i });
    }
    expect(state.debugCaptures).toHaveLength(30);

    for (let i = 0; i < 1005; i++) {
      state = appendWatchSession(state, { id: `s-${i}`, channelSlug: 'kick', startedAt: '2026-11-28T10:00:00.000Z', endedAt: '2026-11-28T10:01:00.000Z', activeSeconds: 60, keeperManaged: true });
    }
    expect(state.watchSessions).toHaveLength(1000);
  });

  it('strips ephemeral tab/window IDs on JSON export and deduplicates on merge import', () => {
    const base = createDefaultAppState('2026-11-28T10:00:00.000Z');
    base.keeperRuntime.keeperTabId = 42;
    base.keeperRuntime.keeperWindowId = 99;
    base.rewardUnpacks.push({
      id: 'r1', dedupeKey: 'dk-1', openedAt: '2026-11-28T09:00:00.000Z',
      caseType: 'daily', caseName: 'Daily Reward', itemName: 'FEELSCOMFYMAN',
      itemCategory: 'emote', rarity: 'common', isDuplicate: true, bonusWatchMinutes: 25, source: 'auto_dom',
    });

    const json = exportStateToJson(base);
    const parsed = JSON.parse(json);
    expect(parsed.keeperRuntime.keeperTabId).toBeNull();
    expect(parsed.keeperRuntime.keeperWindowId).toBeNull();

    const imported = createDefaultAppState('2026-11-28T10:00:00.000Z');
    imported.rewardUnpacks.push(
      { ...base.rewardUnpacks[0], id: 'r1-dup' },
      { id: 'r2', dedupeKey: 'dk-2', openedAt: '2026-11-28T11:00:00.000Z', caseType: 'watch_event', caseName: 'Sunset Reward Case', itemName: 'Badge', itemCategory: 'badge', rarity: 'rare', isDuplicate: false, bonusWatchMinutes: 0, source: 'manual' }
    );

    const res = importStateFromJson(exportStateToJson(imported), base, 'merge');
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.state.rewardUnpacks).toHaveLength(2);
  });

  it('rejects malformed JSON or unsupported schemaVersion and escapes CSV cells', () => {
    const base = createDefaultAppState();
    expect(importStateFromJson('{bad', base, 'replace').ok).toBe(false);
    expect(importStateFromJson(JSON.stringify({ ...base, schemaVersion: 99 }), base, 'replace').ok).toBe(false);

    const csv = exportRewardsToCsv([{
      id: '1', dedupeKey: 'k', openedAt: '2026-11-28T10:00:00.000Z',
      caseType: 'daily', caseName: 'Daily, Reward', itemName: 'Emote "X"',
      itemCategory: 'emote', rarity: 'common', isDuplicate: true, bonusWatchMinutes: 25, source: 'manual',
    }]);
    expect(csv.split('\n')[0]).toBe('openedAt,caseType,caseName,itemName,itemCategory,rarity,isDuplicate,bonusWatchMinutes,source,notes');
    expect(csv).toContain('"Daily, Reward"');
    expect(csv).toContain('"Emote ""X"""');

    const chCsv = exportChannelsToCsv({
      xqc: { slug: 'xqc', displayName: 'xQc', totalWatchSeconds: 3600, sessionsCount: 2, lastWatchedAt: '2026-11-28T10:00:00.000Z', lastSeenLiveAt: null, isPriority: true },
    });
    expect(chCsv.split('\n')[0]).toBe('slug,displayName,totalWatchSeconds,sessionsCount,isPriority,lastWatchedAt');
  });
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `npm --workspace @kick-tracker/core test`
Expected: FAIL because modules in `packages/core/src/` do not exist yet.

- [ ] **Step 4: Implement `schema.ts`, `portability.ts`, and `index.ts`**

Implement all schema interfaces verbatim from Spec Section 3.1, defaults (`resetHourLocal: 1`, `watchCaseTargetMinutes: 180`, `autoClaimEnabled: false`, `pollIntervalSeconds: 60`, `stallThresholdSeconds: 45`, `dailyWatchGoalHours: 4`), ring-buffer append helpers, `exportStateToJson`, `importStateFromJson` (`replace` / `merge` with `dedupeKey` & session ID deduplication, `channelStats` merging, newer `profileProgress` selection), and RFC-4180 CSV escaping in `exportRewardsToCsv` / `exportChannelsToCsv`.

- [ ] **Step 5: Run tests and typecheck to verify pass**

Run: `npm --workspace @kick-tracker/core test; npm --workspace @kick-tracker/core run typecheck`
Expected: PASS (all tests green, 0 TS errors).

- [ ] **Step 6: Commit**

Run: `git add package.json tsconfig.base.json packages/core; git commit -m "feat(core): add canonical AppState schema and JSON/CSV portability"`

---

### Task 2: Self-Calibrating XP Rate & Next-Level / Multi-Level ETA Engine

**Files:**
- Create: `packages/core/src/level/xpCalibrator.ts`
- Create: `packages/core/src/level/etaCalculator.ts`
- Modify: `packages/core/src/index.ts`
- Test: `packages/core/test/xpCalibrator.test.ts`
- Test: `packages/core/test/etaCalculator.test.ts`

**Interfaces:**
- Consumes: `ProfileProgress`, `XpSample`, `RewardUnpackRecord` (Task 1)
- Produces:
  - `BASELINE_XP_PER_HOUR = 120`
  - `XpCalibrationResult`: `{ effectiveXpPerHour: number; confidence: 'baseline' | 'calibrating' | 'calibrated'; validIntervalCount: number }`
  - `calibrateXpRate(samples: XpSample[], rewards: RewardUnpackRecord[]): XpCalibrationResult`
  - `NextLevelEta`: `{ mode: 'exact' | 'percent_estimate' | 'unavailable'; isEstimate: boolean; currentLevel: number; targetLevel: number; percentComplete: number | null; xpRemaining: number | null; hoursRemaining: number | null; continuousCompletionIso: string | null; pacedCompletionIso: string | null }`
  - `calculateNextLevelEta(profile: ProfileProgress | null, samples: XpSample[], calibration: XpCalibrationResult, dailyWatchHours: number, nowMs: number): NextLevelEta`
  - `MultiLevelProjection`: `{ targetLevel: number; totalXpNeeded: number; pureWatchHours: number; pureCalendarDays: number; pureCompletionIso: string; effectiveCalendarDays: number; effectiveCompletionIso: string; avgDailyBonusMinutes: number; isEstimate: boolean }`
  - `projectMultiLevelEta(profile: ProfileProgress | null, targetLevel: number, calibration: XpCalibrationResult, rewards: RewardUnpackRecord[], dailyWatchHours: number, nowMs: number): MultiLevelProjection | null`

- [ ] **Step 1: Write failing tests in `xpCalibrator.test.ts` and `etaCalculator.test.ts`**

Include assertions pinning:
1. Baseline `120` XP/hr when `< 1` valid interval.
2. Converges toward observed rate (e.g., `150 XP/hr` across 6 intervals of 10–30 min each -> `confidence: 'calibrated'`).
3. **Review Focus test:** Rejects duplicate-reward XP burst (`isDuplicateBoost: true`, overlapping duplicate `RewardUnpackRecord` in `[s1, s2]`, or implied rate `> 300 XP/hr` or `< 30 XP/hr`) so calibration stays at ~`120 XP/hr`.
4. Exact next-level ETA (`xpToNextLevel: 240` at `120 XP/hr` -> `2.0h`, exact `continuousCompletionIso` and `pacedCompletionIso` at `4h/day`).
5. DOM `%` fallback ETA (`75% towards Lvl 64` with `xpToNextLevel: null` -> `isEstimate: true`, `mode: 'percent_estimate'`, non-null `hoursRemaining`).
6. Multi-level projection from Lvl 63 to Lvl 66 comparing `pureCalendarDays` vs faster `effectiveCalendarDays` when duplicate watch-time bonuses exist.

- [ ] **Step 2: Run tests to verify failure**

Run: `npm --workspace @kick-tracker/core test`
Expected: FAIL with missing `calibrateXpRate` / `calculateNextLevelEta` / `projectMultiLevelEta`.

- [ ] **Step 3: Implement `xpCalibrator.ts`, `etaCalculator.ts`, and re-export in `index.ts`**

- `calibrateXpRate`: pairs consecutive samples spanning `4–180` min; filters out `isDuplicateBoost`, overlapping duplicate rewards, and rates outside `[30, 300]`; takes median of up to last 20 valid intervals blended with `120` prior for `< 5` intervals (`confidence: 'baseline'` for 0, `'calibrating'` for 1–4, `'calibrated'` for 5+).
- `calculateNextLevelEta`: uses `xpToNextLevel / effectiveXpPerHour` in exact mode; falls back to DOM `%` delta (`>= 15m` gap) or curve `xpForLevel(L) = 120 * (0.04 * L * L + 0.35 * L + 2)` in estimate mode; computes paced calendar days using `dailyWatchHours` (`1..24`).
- `projectMultiLevelEta`: sums `xpToNextLevel` + curve-scaled XP for intermediate levels, computes pure watch hours/days and bonus-adjusted effective days using average daily `bonusWatchMinutes` converted via `effectiveXpPerHour / 60`.

- [ ] **Step 4: Run tests and typecheck**

Run: `npm --workspace @kick-tracker/core test; npm --workspace @kick-tracker/core run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

Run: `git add packages/core; git commit -m "feat(core): add self-calibrating XP rate and next/multi-level ETA engine"`

---

### Task 3: 6-Tier Rarity Taxonomy, Empirical Drop Odds (Wilson 95% CI) & Streak/3h-Case Timers

**Files:**
- Create: `packages/core/src/rewards/rarity.ts`
- Create: `packages/core/src/rewards/rewardStats.ts`
- Create: `packages/core/src/rewards/streakTimer.ts`
- Modify: `packages/core/src/index.ts`
- Test: `packages/core/test/rewardStats.test.ts`
- Test: `packages/core/test/streakTimer.test.ts`

**Interfaces:**
- Consumes: `RarityTier`, `CaseType`, `RewardUnpackRecord`, `StreakState` (Task 1)
- Produces:
  - `RARITY_META: Record<RarityTier, { tier: RarityTier; label: string; colorHex: string; dotIndex: number; rank: number }>`
  - `RARITY_ORDER: readonly RarityTier[]` (`['common', 'uncommon', 'rare', 'epic', 'legendary', 'mythic']`)
  - `RewardStatsFilter`: `{ scope: 'all' | 'daily' | 'watch_event' | 'case_name'; caseName?: string }`
  - `RarityTierStat`: `{ tier: RarityTier; count: number; empiricalPercent: number; ci95LowPercent: number; ci95HighPercent: number }`
  - `RewardAnalytics`: `{ totalCount: number; newCount: number; duplicateCount: number; duplicateRatePercent: number; totalBonusWatchMinutes: number; avgBonusMinutesPerCase: number; avgBonusMinutesPerDuplicate: number; byRarity: RarityTierStat[]; dryStreakRarePlus: number; dryStreakEpicPlus: number; dryStreakLegendaryPlus: number }`
  - `computeWilsonInterval95(successes: number, total: number): { low: number; high: number }`
  - `computeRewardAnalytics(records: RewardUnpackRecord[], filter?: RewardStatsFilter): RewardAnalytics`
  - `StreakTimerSnapshot`: `{ cycleKey: string; nextResetAtIso: string; msUntilReset: number; dailyClaimedInCurrentCycle: boolean; streakWarningActive: boolean; watchCaseMinutesInCycle: number; watchCaseTargetMinutes: number; watchCaseReady: boolean }`
  - `computeStreakTimers(streak: StreakState, warningHoursBeforeReset: number, nowMs: number): StreakTimerSnapshot`

- [ ] **Step 1: Write failing tests in `rewardStats.test.ts` and `streakTimer.test.ts`**

Include assertions pinning:
1. All 6 rarity tiers (`common` `#9CA3AF`, `uncommon` `#22C55E`, `rare` `#3B82F6`, `epic` `#EF4444`, `legendary` `#F59E0B`, `mythic` prismatic).
2. Wilson 95% CI boundaries: `n=0` -> `[0, 0]`; `k=0, n=10` -> `low === 0`, `high > 0`; `k=10, n=10` -> `high === 1`, `low < 1`; `k=5, n=10` symmetric around `0.5`.
3. `computeRewardAnalytics` filters (`all`, `daily`, `watch_event`, `case_name`), duplicate ratio, `totalBonusWatchMinutes` (`+25m` + `+60m` = `85m`), and dry streaks since last `rare+`, `epic+`, `legendary+` ordered newest-first.
4. **Review Focus test:** `computeStreakTimers` rolls `dailyResetAtIso` forward in 24h increments when `nowMs` is 5 hours past `dailyResetAtIso`, advances `cycleKey`, resets `watchCaseMinutesInCycle` to `0` when the stored progress belongs to an earlier cycle, and triggers `streakWarningActive: true` within `warningHoursBeforeReset` when unclaimed.

- [ ] **Step 2: Run tests to verify failure**

Run: `npm --workspace @kick-tracker/core test`
Expected: FAIL.

- [ ] **Step 3: Implement `rarity.ts`, `rewardStats.ts`, `streakTimer.ts`, and re-export in `index.ts`**

Implement the 6-tier metadata table, Wilson score formula (`z = 1.96`, clamped `[0, 1]`), filterable unpack aggregator, dry-streak scanner (sorting by `openedAt` descending), and 24h rollover reset/cycle calculator.

- [ ] **Step 4: Run tests and typecheck**

Run: `npm --workspace @kick-tracker/core test; npm --workspace @kick-tracker/core run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

Run: `git add packages/core; git commit -m "feat(core): add 6-tier rarity odds analytics and daily reset streak timers"`

---

### Task 4: Priority-Channel Resolver (Snap-Back + Fallback + Anti-Flap) & Watch-Time Ledger

**Files:**
- Create: `packages/core/src/channels/priorityResolver.ts`
- Create: `packages/core/src/channels/channelLedger.ts`
- Modify: `packages/core/src/index.ts`
- Test: `packages/core/test/priorityResolver.test.ts`
- Test: `packages/core/test/channelLedger.test.ts`

**Interfaces:**
- Consumes: `KeeperConfig`, `ChannelStats`, `WatchSession`, `StreakState` (Task 1)
- Produces:
  - `MAX_HEARTBEAT_CREDIT_SECONDS = 30`
  - `ChannelLiveInfo`: `{ slug: string; displayName?: string; isLive: boolean; isFollowed?: boolean; category?: string | null; viewerCount?: number; hasError?: boolean }`
  - `TargetResolution`: `{ targetSlug: string | null; source: 'priority' | 'fallback' | 'none'; reason: 'stay_current' | 'priority_selected' | 'priority_snapback' | 'fallback_selected' | 'all_offline'; shouldNavigate: boolean }`
  - `resolveTargetChannel(config: KeeperConfig, liveMap: Record<string, ChannelLiveInfo>, currentSlug: string | null, currentSource: 'priority' | 'fallback' | 'manual' | 'none'): TargetResolution`
  - `HeartbeatCreditInput`: `{ channelSlug: string; displayName?: string; videoExists: boolean; paused: boolean; currentTime: number; prevCurrentTime: number | null; elapsedSinceLastHeartbeatSec: number; keeperManaged: boolean; nowIso: string; cycleKey: string }`
  - `recordWatchHeartbeat(channelStats: Record<string, ChannelStats>, watchSessions: WatchSession[], streak: StreakState, priorityChannels: string[], input: HeartbeatCreditInput): { channelStats: Record<string, ChannelStats>; watchSessions: WatchSession[]; streakState: StreakState; creditedSeconds: number }`

- [ ] **Step 1: Write failing tests in `priorityResolver.test.ts` and `channelLedger.test.ts`**

Include assertions pinning:
1. `#1` offline and `#2` live -> switches to `#2` (`source: 'priority'`).
2. Currently watching `#2` or fallback when `#1` becomes `live` -> `reason: 'priority_snapback'`, `targetSlug: '#1'`, `shouldNavigate: true`.
3. All priority channels offline -> tests `followed` (picks highest-viewer live followed channel), `category`, `backup_list`, and `none` (`targetSlug: priority[0] ?? null`, `source: 'none'`).
4. Anti-flap: currently on healthy live fallback channel A while fallback channel B has more viewers -> `reason: 'stay_current'`, `shouldNavigate: false`.
5. **Review Focus test:** `recordWatchHeartbeat` with `elapsedSinceLastHeartbeatSec = 21600` (6h sleep/wake gap) caps `creditedSeconds` to `<= 30`, credits `0` when `paused: true` or `currentTime <= prevCurrentTime`, and splits `WatchSession` on channel change or `> 120s` gap.

- [ ] **Step 2: Run tests to verify failure**

Run: `npm --workspace @kick-tracker/core test`
Expected: FAIL.

- [ ] **Step 3: Implement `priorityResolver.ts`, `channelLedger.ts`, and re-export in `index.ts`**

Implement exact priority resolution with lowercase slug normalization, anti-flap fallback retention, capped active-watch crediting, and session splitting/merging using `appendWatchSession`.

- [ ] **Step 4: Run tests and typecheck**

Run: `npm --workspace @kick-tracker/core test; npm --workspace @kick-tracker/core run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

Run: `git add packages/core; git commit -m "feat(core): add priority channel resolver and capped watch-time ledger"`

---

### Task 5: Defensive Kick API & DOM Parsers + Deduplication + Debug Sanitizer

**Files:**
- Create: `packages/core/src/parsers/dedupe.ts`
- Create: `packages/core/src/parsers/apiPayloadParser.ts`
- Create: `packages/core/src/parsers/domSnapshotParser.ts`
- Modify: `packages/core/src/index.ts`
- Test: `packages/core/test/parsers.test.ts`

**Interfaces:**
- Consumes: `ProfileProgress`, `RewardUnpackRecord`, `StreakState`, `RarityTier`, `CaseType`, `ItemCategory` (Task 1), `ChannelLiveInfo` (Task 4)
- Produces:
  - `buildRewardDedupeKey(caseType: CaseType, itemName: string, openedAtIso: string): string`
  - `upsertRewardUnpack(records: RewardUnpackRecord[], incoming: RewardUnpackRecord): { records: RewardUnpackRecord[]; inserted: boolean }`
  - `sanitizeDebugPayload(raw: unknown): unknown`
  - `parseKickApiPayload(endpointPath: string, raw: unknown, capturedAtIso: string): { progress?: ProfileProgress; streak?: Partial<StreakState>; reward?: RewardUnpackRecord; channels?: ChannelLiveInfo[] }`
  - `DomProfileSnapshot`: `{ username?: string | null; progressLine?: string | null; streakText?: string | null; freezeText?: string | null }`
  - `DomRewardsModalSnapshot`: `{ caseTitle?: string | null; subtitleText?: string | null; outcomeHeading?: string | null; bonusWatchText?: string | null; itemTypeText?: string | null; itemNameText?: string | null; activeRarityDotIndex?: number | null; activeRarityColorHint?: string | null; resetFooterText?: string | null; claimButtonAvailable?: boolean }`
  - `parseDomProfileSnapshot(snapshot: DomProfileSnapshot, capturedAtIso: string): { progress?: ProfileProgress; streak?: Partial<StreakState> }`
  - `parseDomRewardsModalSnapshot(snapshot: DomRewardsModalSnapshot, capturedAtIso: string): { streak?: Partial<StreakState>; reward?: RewardUnpackRecord }`

- [ ] **Step 1: Write failing tests in `parsers.test.ts`**

Include assertions pinning:
1. `parseKickApiPayload` parses `{ level: 36, progress_xp: 1250, xp_to_next_level: 3571, total_xp: 4821 }` (both flat and nested under `data`/`user`), channel livestream `{ slug, livestream: { is_live: true, viewer_count: 5000 } }`, and ignores malformed/unrelated JSON without throwing.
2. `sanitizeDebugPayload` strips `authorization`, `cookie`, `set-cookie`, `csrf`, `token`, `email`, and `password` keys recursively.
3. `parseDomProfileSnapshot` parses fixtures matching the user's Kick screenshots: `username: 'nanuk007'`, `progressLine: '75% towards Lvl 64'` -> `level: 63, percentToNextLevel: 75`, `streakText: 'x90'` -> `currentStreakDays: 90`, `freezeText: '1'` -> `freezeCount: 1`.
4. `parseDomRewardsModalSnapshot` parses fixtures matching the user's screenshots:
   - `Daily Reward` + `You Already Have This Reward!` + `+25m watch time to Level 64` + `EMOTE` + `FEELSCOMFYMAN` + `Daily Reward resets at Nov 29, 01:00 AM` -> `caseType: 'daily'`, `isDuplicate: true`, `bonusWatchMinutes: 25`, `itemCategory: 'emote'`, `itemName: 'FEELSCOMFYMAN'`, valid `dailyResetAtIso`.
   - `Sunset Reward Case` + `Watch any stream for 3 hours to unlock...` + `Sunset Reward Case resets at Nov 29, 01:00 AM` -> `watchCaseName: 'Sunset Reward Case'`.
5. **Review Focus test:** `buildRewardDedupeKey` produces the same key for timestamps 45s apart in the same 2-minute bucket; `upsertRewardUnpack` merges `auto_api` + `auto_dom` into 1 record keeping richer fields (non-zero `bonusWatchMinutes`, non-`'other'` category).

- [ ] **Step 2: Run tests to verify failure**

Run: `npm --workspace @kick-tracker/core test`
Expected: FAIL.

- [ ] **Step 3: Implement `dedupe.ts`, `apiPayloadParser.ts`, `domSnapshotParser.ts`, and re-export in `index.ts`**

Implement deterministic 2-minute bucket hashing, upsert merge logic, recursive secret key redaction, defensive Kick JSON extractors, and regex/color-dot DOM text parsers (`+<N>m` and `+<N>h` watch-time parsing, `<N>% towards Lvl <M>` parsing where `level = M - 1`, `resets at <Month Day, HH:MM AM/PM>` parsing).

- [ ] **Step 4: Run tests and typecheck**

Run: `npm --workspace @kick-tracker/core test; npm --workspace @kick-tracker/core run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

Run: `git add packages/core; git commit -m "feat(core): add defensive Kick API/DOM parsers and unpack deduplication"`

---

### Task 6: Extension MV3 Scaffolding, Vite Multi-Entry Build, Message Contracts & Serialized Storage Client

**Files:**
- Create: `packages/extension/package.json`
- Create: `packages/extension/tsconfig.json`
- Create: `packages/extension/vitest.config.ts`
- Create: `packages/extension/vite.config.ts`
- Create: `packages/extension/manifest.json`
- Create: `packages/extension/src/shared/theme.ts`
- Create: `packages/extension/src/shared/messages.ts`
- Create: `packages/extension/src/shared/storageClient.ts`
- Create: `packages/extension/popup.html` (minimal shell for build verification)
- Create: `packages/extension/dashboard.html` (minimal shell for build verification)
- Test: `packages/extension/test/storageClient.test.ts`

**Interfaces:**
- Consumes: `AppState`, `RewardUnpackRecord`, `KeeperConfig`, `UiPrefs` (Task 1), `ChannelLiveInfo` (Task 4), `DomProfileSnapshot`, `DomRewardsModalSnapshot` (Task 5)
- Produces:
  - `KICK_THEME` tokens (`#0B0E0F`, `#14171A`, `#24292E`, `#53FC18`, `#9CA3AF`)
  - `MainWorldTapMessage` (`type: 'KICK_TRACKER_TAP'`)
  - `ExtensionRuntimeMessage` union (`GET_STATE`, `TAP_API_PAYLOAD`, `DOM_PROFILE_SNAPSHOT`, `DOM_REWARDS_SNAPSHOT`, `PLAYBACK_HEARTBEAT`, `KEEPER_START`, `KEEPER_STOP`, `KEEPER_UPDATE_CONFIG`, `LOG_MANUAL_REWARD`, `UPDATE_REWARD`, `DELETE_REWARD`, `UPDATE_UI_PREFS`, `IMPORT_STATE`, `AUTO_CLAIM_RESULT`, `OPEN_DASHBOARD`)
  - `TabCommandMessage` union (`SOFT_PLAY_RECOVER`, `APPLY_ECO_QUALITY`, `TRIGGER_AUTO_CLAIM`)
  - `StorageClient` (`loadState(): Promise<AppState>`, `updateState(mutator: (prev: AppState) => AppState): Promise<AppState>`)

- [ ] **Step 1: Scaffold `packages/extension` configs and install dependencies (`react`, `react-dom`, `vite`, `@vitejs/plugin-react`, `@types/react`, `@types/react-dom`, `@types/chrome`)**

Ensure `manifest.json` declares `manifest_version: 3`, permissions `storage`, `alarms`, `tabs`, `notifications`, `host_permissions: ["https://kick.com/*"]`, `background.service_worker`, `action.default_popup: "popup.html"`, and two `content_scripts` entries (`mainWorldTap.js` in `"world": "MAIN"` at `"document_start"`, and `contentMain.js` in `"world": "ISOLATED"` at `"document_idle"`).

- [ ] **Step 2: Write failing test in `packages/extension/test/storageClient.test.ts`**

Test that concurrent calls to `storageClient.updateState` execute strictly sequentially (no lost writes from parallel heartbeat + reward mutations) against an in-memory mock of `chrome.storage.local`.

- [ ] **Step 3: Run test to verify failure**

Run: `npm --workspace @kick-tracker/extension test`
Expected: FAIL.

- [ ] **Step 4: Implement `theme.ts`, `messages.ts`, `storageClient.ts`, `manifest.json`, and `vite.config.ts`**

Serialize `updateState` using an async promise queue backed by `chrome.storage.local.get/set` (key `'kickTrackerStateV1'`). Configure `vite.config.ts` to emit clean non-hashed entrypoints (`serviceWorker.js`, `mainWorldTap.js`, `contentMain.js`, `popup.html`, `dashboard.html`) and copy `manifest.json` into `dist/`.

- [ ] **Step 5: Run extension tests and typecheck**

Run: `npm --workspace @kick-tracker/extension test; npm --workspace @kick-tracker/extension run typecheck`
Expected: PASS.

- [ ] **Step 6: Commit**

Run: `git add package.json package-lock.json packages/extension; git commit -m "feat(ext): scaffold MV3 extension, message contracts, and serialized storage"`

---

### Task 7: Content Scripts — Passive `fetch` Tap (`world: "MAIN"`), Isolated Bridge, DOM Observer & Player Monitor

**Files:**
- Create: `packages/extension/src/content/mainWorldTap.ts`
- Create: `packages/extension/src/content/isolatedBridge.ts`
- Create: `packages/extension/src/content/domObserver.ts`
- Create: `packages/extension/src/content/playerMonitor.ts`
- Create: `packages/extension/src/content/contentMain.ts`
- Test: `packages/extension/test/playerMonitor.test.ts`

**Interfaces:**
- Consumes: `MainWorldTapMessage`, `ExtensionRuntimeMessage`, `TabCommandMessage` (Task 6), `DomProfileSnapshot`, `DomRewardsModalSnapshot` (Task 5)
- Produces:
  - `extractChannelSlugFromUrl(url: string): string | null`
  - `detectAuthOrChallengePage(url: string, title: string, bodyText: string, hasTurnstileFrame: boolean): boolean`
  - `readVideoHeartbeat(doc: Document, url: string): { channelSlug: string | null; videoExists: boolean; paused: boolean; currentTime: number; readyState: number; isLive: boolean; isAuthOrChallengePage: boolean }`
  - `runAutoClaimAttempt(doc: Document, delayMs: number): Promise<{ attempted: boolean; abortedReason?: string }>`
  - Bundled `mainWorldTap.js` and `contentMain.js` entrypoints.

- [ ] **Step 1: Write failing tests in `packages/extension/test/playerMonitor.test.ts`**

Test `detectAuthOrChallengePage` (returns `true` for Cloudflare/Turnstile iframe or login/verify-human text, `false` for normal Kick channel stream), `extractChannelSlugFromUrl`, and `runAutoClaimAttempt` aborting immediately without clicking when a CAPTCHA/unexpected modal is present.

- [ ] **Step 2: Run test to verify failure**

Run: `npm --workspace @kick-tracker/extension test`
Expected: FAIL.

- [ ] **Step 3: Implement `mainWorldTap.ts`, `isolatedBridge.ts`, `domObserver.ts`, `playerMonitor.ts`, and `contentMain.ts`**

- `mainWorldTap.ts`: wraps `window.fetch`, clones JSON responses on `kick.com`, checks whitelisted shape signatures (progression, rewards/streaks, livestream/followed channels), posts sanitized `KICK_TRACKER_TAP` via `window.postMessage` (origin `https://kick.com`), never reads/forwards auth headers or cookies.
- `domObserver.ts`: throttled (300ms) `MutationObserver` scraping profile dropdown + `Claim Your Rewards` modal into `DOM_PROFILE_SNAPSHOT` / `DOM_REWARDS_SNAPSHOT` messages.
- `playerMonitor.ts`: 15s heartbeat loop sending `PLAYBACK_HEARTBEAT`; listens for `SOFT_PLAY_RECOVER` (`video.play()`), `APPLY_ECO_QUALITY` (picks lowest quality preset up to 2 lazy retries), and `TRIGGER_AUTO_CLAIM` (randomized 15–45s wait, single click, aborts immediately on any auth/CAPTCHA check).

- [ ] **Step 4: Run tests and typecheck**

Run: `npm --workspace @kick-tracker/extension test; npm --workspace @kick-tracker/extension run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

Run: `git add packages/extension; git commit -m "feat(ext): add MAIN-world fetch tap, DOM observer, and player monitor"`

---

### Task 8: Background Service Worker — Keeper Engine & Deduplicated Notifications

**Files:**
- Create: `packages/extension/src/background/keeperEngine.ts`
- Create: `packages/extension/src/background/notifier.ts`
- Create: `packages/extension/src/background/serviceWorker.ts`
- Test: `packages/extension/test/keeperEngine.test.ts`

**Interfaces:**
- Consumes: `StorageClient`, `ExtensionRuntimeMessage`, `TabCommandMessage` (Task 6), `resolveTargetChannel`, `recordWatchHeartbeat` (Task 4), `parseKickApiPayload`, `parseDomProfileSnapshot`, `parseDomRewardsModalSnapshot`, `upsertRewardUnpack`, `sanitizeDebugPayload` (Task 5), `computeStreakTimers` (Task 3), `calibrateXpRate` (Task 2)
- Produces:
  - `KeeperActions` adapter interface (tab/window create, update, reload, remove, sendTabMessage) for testable MV3 orchestration
  - `handlePlaybackHeartbeat(state: AppState, msg: Extract<ExtensionRuntimeMessage, { type: 'PLAYBACK_HEARTBEAT' }>, nowMs: number, actions: KeeperActions): Promise<AppState>`
  - `runKeeperPollCycle(state: AppState, liveMap: Record<string, ChannelLiveInfo>, nowMs: number, actions: KeeperActions): Promise<AppState>`
  - `dispatchCycleNotifications(state: AppState, nowMs: number): Promise<void>`

- [ ] **Step 1: Write failing tests in `packages/extension/test/keeperEngine.test.ts`**

Using mocked `KeeperActions`, test:
1. Stall detection (`currentTime` unchanged for `>= 45s` while live) -> sends `SOFT_PLAY_RECOVER` first; if still stalled 15s later -> calls `reloadTab` with backoff (`30s -> 60s -> 120s -> 300s`), capping at `5` reloads and resetting `consecutiveReloads = 0` after 30s of healthy playback.
2. **Review Focus test (Auth block):** Heartbeat with `isAuthOrChallengePage: true` immediately sets `playbackState = 'auth_blocked'`, disables `autoClaimEnabled`, invokes zero reloads/navigations, and emits one deduplicated `Action Needed` notification.
3. **Review Focus test (API + DOM unpack merge):** Handling `TAP_API_PAYLOAD` followed within 60s by `DOM_REWARDS_SNAPSHOT` for the same reward produces exactly 1 entry in `state.rewardUnpacks`.
4. Priority `#1` snap-back triggers `updateTabUrl` to `#1` and fires `Priority #1 Live` notification when enabled.

- [ ] **Step 2: Run test to verify failure**

Run: `npm --workspace @kick-tracker/extension test`
Expected: FAIL.

- [ ] **Step 3: Implement `keeperEngine.ts`, `notifier.ts`, and `serviceWorker.ts`**

Wire `chrome.alarms` (`keeper-poll` and `watchdog-check` at `1` min period), `chrome.tabs.onRemoved` cleanup, `chrome.tabs.update(tabId, { muted })` for `tabMute`, `compact_window` (`440x320` unminimized window) / `pinned_tab` creation, serialized state message routing, and deduplicated `chrome.notifications` (`Streak Saver`, `3-Hour Case Ready`, `Priority #1 Live`, `Action Needed`).

- [ ] **Step 4: Run tests and typecheck**

Run: `npm --workspace @kick-tracker/extension test; npm --workspace @kick-tracker/extension run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

Run: `git add packages/extension; git commit -m "feat(ext): add Keeper engine, backoff watchdog, and MV3 service worker"`

---

### Task 9: On-Page Shadow DOM Collapsible HUD & Extension Quick-Control Popup

**Files:**
- Create: `packages/extension/src/content/hud/HudApp.tsx`
- Create: `packages/extension/src/content/hud/mountHud.tsx`
- Modify: `packages/extension/src/content/contentMain.ts`
- Create: `packages/extension/src/popup/PopupApp.tsx`
- Create: `packages/extension/src/popup/main.tsx`
- Modify: `packages/extension/popup.html`

**Interfaces:**
- Consumes: `StorageClient`, `ExtensionRuntimeMessage`, `KICK_THEME` (Task 6), `calibrateXpRate`, `calculateNextLevelEta` (Task 2), `computeStreakTimers` (Task 3)
- Produces:
  - Shadow DOM isolated HUD pill + expanded card mounted on `kick.com` (collapsible, draggable, `Hide HUD`, live `chrome.storage.onChanged` reactivity)
  - Popup UI (`popup.html`) with level ring, exact/`~` ETA, streak/reset countdown, Start/Stop Keeper, `Compact Window` / `Pinned Tab` selector, `#1` Priority Channel quick input, `Eco 160p + Tab Mute` toggles, `Open Full Dashboard`, and `+ Log Reward` quick modal.

- [ ] **Step 1: Implement Shadow DOM HUD (`HudApp.tsx`, `mountHud.tsx`) and wire into `contentMain.ts`**

Ensure all HUD CSS lives inside the `ShadowRoot` (`mode: 'open'`) using `KICK_THEME` tokens (`#0B0E0F`, `#14171A`, `#53FC18`), persists `hudCollapsed` and `hudPosition` via `UPDATE_UI_PREFS`, and reacts to `chrome.storage.onChanged`.

- [ ] **Step 2: Implement Extension Popup (`PopupApp.tsx`, `main.tsx`, `popup.html`)**

Wire live state subscription, Keeper Start/Stop & mode/Eco/priority controls (`KEEPER_START`, `KEEPER_STOP`, `KEEPER_UPDATE_CONFIG`), inline `+ Log Reward` modal (`LOG_MANUAL_REWARD`), and `Open Full Dashboard` (`chrome.tabs.create({ url: chrome.runtime.getURL('dashboard.html') })`).

- [ ] **Step 3: Build extension & verify TypeScript + bundle**

Run: `npm --workspace @kick-tracker/extension run typecheck; npm --workspace @kick-tracker/extension run build`
Expected: PASS (clean `dist/` output with `popup.html`, `contentMain.js`, `mainWorldTap.js`, `serviceWorker.js`).

- [ ] **Step 4: Commit**

Run: `git add packages/extension; git commit -m "feat(ext): add Shadow DOM Kick HUD and extension quick-control popup"`

---

### Task 10: Full 4-Tab Analytics Dashboard & End-to-End Verification

**Files:**
- Create: `packages/extension/src/dashboard/DashboardApp.tsx`
- Create: `packages/extension/src/dashboard/tabs/OverviewTab.tsx`
- Create: `packages/extension/src/dashboard/tabs/RewardsTab.tsx`
- Create: `packages/extension/src/dashboard/tabs/ChannelsTab.tsx`
- Create: `packages/extension/src/dashboard/tabs/SettingsTab.tsx`
- Create: `packages/extension/src/dashboard/main.tsx`
- Modify: `packages/extension/dashboard.html`

**Interfaces:**
- Consumes: `@kick-tracker/core` analytics (`calibrateXpRate`, `calculateNextLevelEta`, `projectMultiLevelEta`, `computeRewardAnalytics`, `computeStreakTimers`, `RARITY_META`, `exportStateToJson`, `importStateFromJson`, `exportRewardsToCsv`, `exportChannelsToCsv`), `StorageClient`, `ExtensionRuntimeMessage`, `KICK_THEME` (Tasks 1–6)
- Produces: Complete 4-tab Dashboard (`dashboard.html`) and verified production `packages/extension/dist` package.

- [ ] **Step 1: Implement Dashboard shell and 4 tabs (`OverviewTab`, `RewardsTab`, `ChannelsTab`, `SettingsTab`)**

- **OverviewTab:** Live calibrated XP/hr badge (`baseline` / `calibrating` / `calibrated`), next-level ETA breakdown, interactive Multi-Level Target Calculator (`targetLevel` + `dailyWatchGoalHours` slider `1–24h/day`, showing Pure Watch ETA vs Effective ETA with duplicate bonus projection), and daily watch-time bar chart built from `watchSessions`.
- **RewardsTab:** Filter bar (`All` / `Daily Reward` / `Watch Cases` / specific `caseName`), 6-tier rarity table + distribution bars showing pull count, empirical `%`, and 95% Wilson CI, New vs Duplicate stats, Total Bonus Watch Time Saved, Dry Streaks, and CRUD table (`+ Add`, `Edit`, `Delete`).
- **ChannelsTab:** Up/down priority-order controls, Fallback Mode selector (`followed` / `category` / `backup_list` / `none`), Per-Channel Watch-Time leaderboard + CSV export, and live Keeper Health Log.
- **SettingsTab:** Notification toggles, `resetHourLocal` setting, opt-in `Auto-Claim` toggle with explicit safety warning banner, `Debug Payload Inspector` toggle + sanitized capture viewer, and JSON Import (`Merge` / `Replace`) + JSON/CSV Export actions.

- [ ] **Step 2: Run full workspace verification suite**

Run: `npm --workspaces run typecheck; npm --workspaces test; npm --workspace @kick-tracker/extension run build`
Expected: PASS — all `packages/core` and `packages/extension` unit tests pass, zero TypeScript errors, and `packages/extension/dist/manifest.json` + all MV3 assets build cleanly.

- [ ] **Step 3: Verify `packages/extension/dist` manifest & asset integrity**

Check `packages/extension/dist` contains `manifest.json`, `serviceWorker.js`, `mainWorldTap.js`, `contentMain.js`, `popup.html`, and `dashboard.html` and every script/html path referenced in `dist/manifest.json` exists on disk.

- [ ] **Step 4: Commit**

Run: `git add packages/extension; git commit -m "feat(ext): add 4-tab analytics dashboard and complete MV3 build"`
