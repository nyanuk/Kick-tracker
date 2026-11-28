# Kick Watch-Time, Level & Rewards Tracker — Design Specification (Sub-Project 1: Shared Core & Chromium Extension)

**Date:** 2026-11-28
**Status:** Draft for User Review
**Scope:** Sub-project 1 (`packages/core` + `packages/extension`)

---

## 1. Overview & Project Decomposition

### 1.1 Problem & Goals
Kick.com tracks global viewer progression (levels, XP, chat badges), daily login/claim streaks with streak freezes, watch-time reward cases (e.g., 3-hour *Sunset Reward Case* unlocks), and duplicate-reward conversions into bonus watch time (e.g., `+25m watch time to Level 64`). Kick does not expose an intuitive watch-time ETA calculator, multi-level planner, historical reward unpack odds dashboard, or resilient priority-channel player.

This project provides:
1. **Level & Watch-Time ETA Calculator:** Exact remaining time and completion clock projections for the next level and arbitrary future levels, self-calibrated from real observed XP accrual while filtering out duplicate-bonus XP spikes.
2. **Reward Unpacking & Drop-Rate Analytics:** Automatic and manual logging of Daily Rewards and watch-time/event cases across Kick's 6 rarity tiers, calculating empirical drop percentages with 95% Wilson confidence intervals, duplicate watch-time saved, dry streaks, and streak/reset countdowns.
3. **Non-Stop Priority-Channel Keeper:** A dedicated Kick playback tab or compact unminimized window that watches an ordered priority list of channels, snaps back immediately when `#1` goes live, falls back automatically when priority channels are offline, recovers frozen playback, and tracks per-channel active watch time.

### 1.2 Monorepo Roadmap (Two Sequential Sub-Projects)
- **Sub-Project 1 (This Specification):**
  - `packages/core` — Pure TypeScript domain engine (level/XP math, reward odds, channel priority resolution, Kick JSON/DOM parsers, versioned JSON/CSV state serialization) with zero browser or Node-only runtime dependencies.
  - `packages/extension` — Chromium Manifest V3 (MV3) browser extension (Chrome, Edge, Brave, Opera, Vivaldi) with a passive Kick.com network tap, DOM observer fallback, Shadow DOM on-page HUD, quick-control Popup, full 4-tab Analytics Dashboard, and background Keeper service worker.
- **Sub-Project 2 (Future Specification):**
  - `packages/desktop` — Standalone Windows desktop application (Electron) featuring an always-on embedded Kick player, system tray controls, and anti-throttling window management, importing `@kick-tracker/core` directly and sharing the exact `schemaVersion: 1` JSON backup format for seamless data portability.

### 1.3 Platform & Safety Boundaries
- **Real Authenticated Session Only:** All tracking and playback run inside the user's real, logged-in Kick.com browser session. The tool never spoofs views, never fabricates API heartbeats, and never replays auth cookies outside Kick's own page context.
- **No Anti-Bot or Auth Bypass:** If Kick logs the user out, triggers a Cloudflare challenge, or displays a CAPTCHA/verification prompt, the Keeper immediately halts navigation/reloads, marks runtime state as `auth_blocked`, and notifies the user to resolve it manually.
- **Opt-In Auto-Claim Default-Off:** Automatic claiming of ready cases is **disabled by default** (`autoClaimEnabled: false`), gated behind an explicit user toggle with a clear warning banner, and aborts immediately on any unexpected modal or prompt.

---

## 2. Monorepo Architecture & Module Boundaries

### 2.1 Directory Layout
```text
d:\Kick extension\
├── package.json                          # npm workspaces root ("packages/*")
├── tsconfig.base.json                    # Shared strict TypeScript compiler options
├── docs/
│   └── superpowers/
│       └── specs/
│           └── 2026-11-28-kick-extension-design.md
└── packages/
    ├── core/                             # @kick-tracker/core (pure TypeScript + Vitest)
    │   ├── package.json
    │   ├── tsconfig.json
    │   └── src/
    │       ├── index.ts                  # Public barrel exports
    │       ├── level/
    │       │   ├── xpCalibrator.ts       # Observed XP/hr calibration & spike rejection
    │       │   └── etaCalculator.ts      # Next-level, % fallback, & multi-level projections
    │       ├── rewards/
    │       │   ├── rarity.ts             # 6-tier rarity taxonomy & color/label metadata
    │       │   ├── rewardStats.ts        # Empirical %, Wilson 95% CI, dry streaks, bonus saved
    │       │   └── streakTimer.ts        # Daily reset countdown, streak & 3h case progress
    │       ├── channels/
    │       │   ├── priorityResolver.ts   # Pure target selection, snap-back, & fallback rules
    │       │   └── channelLedger.ts      # Per-channel watch-time & session aggregation
    │       ├── parsers/
    │       │   ├── apiPayloadParser.ts   # Defensive normalizers for Kick JSON responses
    │       │   ├── domSnapshotParser.ts  # Text/DOM normalizers for profile menu & rewards modal
    │       │   └── dedupe.ts             # Deterministic deduplication keys
    │       └── storage/
    │           ├── schema.ts             # AppState v1 types, defaults, & bounded-buffer helpers
    │           └── portability.ts        # JSON export/import (replace/merge) & CSV exporters
    └── extension/                        # @kick-tracker/extension (Vite + React + MV3)
        ├── package.json
        ├── tsconfig.json
        ├── vite.config.ts
        ├── manifest.json                 # Chromium Manifest V3
        └── src/
            ├── shared/
            │   ├── messages.ts           # Typed runtime & window.postMessage contracts
            │   ├── storageClient.ts      # chrome.storage.local read/write & atomic updates
            │   └── theme.ts              # Kick dark (#0B0E0F) + neon green (#53FC18) tokens
            ├── content/
            │   ├── mainWorldTap.ts       # MV3 world:"MAIN" passive fetch wrapper
            │   ├── isolatedBridge.ts     # Message validation + forwarding to service worker
            │   ├── domObserver.ts        # MutationObserver for profile & rewards modals
            │   ├── playerMonitor.ts      # Video heartbeat, Eco Mode 160p, optional auto-claim
            │   └── hud/                  # Shadow DOM collapsible HUD pill & expanded card
            ├── background/
            │   ├── serviceWorker.ts      # Alarm lifecycle, message router, state persistence
            │   ├── keeperEngine.ts       # Tab/window owner, backoff reloader, channel switcher
            │   └── notifier.ts           # chrome.notifications dispatcher & cycle dedupe
            ├── popup/                    # Quick-control popup (popup.html)
            └── dashboard/                # Full 4-tab Analytics & Settings page (dashboard.html)
```

### 2.2 Boundary Rules
1. `packages/core` must **never** import `chrome.*`, `window`, `document`, `Electron`, or Node `fs`/`path` APIs. Every function operates on plain TypeScript values and explicit timestamps (`nowMs: number` parameter where time-dependent) so all math and state transitions are 100% deterministic in Vitest and reusable in `packages/desktop`.
2. `packages/extension` owns all Chromium MV3 lifecycle details (`chrome.storage.local`, `chrome.alarms`, `chrome.tabs`, `chrome.windows`, `chrome.notifications`, DOM observers, Shadow DOM).
3. All cross-context communication uses discriminated union messages defined in `packages/extension/src/shared/messages.ts`.

---

## 3. Canonical Versioned Data Schema (`schemaVersion: 1`)

### 3.1 Core State Types (`packages/core/src/storage/schema.ts`)

```ts
export const CURRENT_SCHEMA_VERSION = 1 as const;

export type RarityTier =
  | 'common'      // Grey   (#9CA3AF)
  | 'uncommon'    // Green  (#22C55E)
  | 'rare'        // Blue   (#3B82F6)
  | 'epic'        // Red    (#EF4444)
  | 'legendary'   // Orange (#F59E0B)
  | 'mythic';     // Prismatic / Rainbow

export type CaseType = 'daily' | 'watch_event' | 'other';
export type ItemCategory = 'emote' | 'badge' | 'collectible' | 'prize' | 'xp' | 'other';
export type CaptureSource = 'auto_api' | 'auto_dom' | 'manual';

export interface ProfileProgress {
  username: string | null;
  level: number;
  progressXp: number | null;
  xpToNextLevel: number | null;
  totalXp: number | null;
  percentToNextLevel: number | null; // 0..100 fallback from DOM e.g. "75% towards Lvl 64"
  source: 'api' | 'dom' | 'manual';
  updatedAt: string; // ISO-8601
}

export interface XpSample {
  timestamp: string; // ISO-8601
  level: number;
  totalXp: number | null;
  progressXp: number | null;
  xpToNextLevel: number | null;
  percentToNextLevel: number | null;
  source: 'api' | 'dom';
  isDuplicateBoost: boolean;
}

export interface StreakState {
  currentStreakDays: number;
  freezeCount: number;
  dailyClaimedForCycleKey: string | null; // e.g. "2026-11-28"
  dailyResetAtIso: string | null;         // parsed from Kick UI or computed from resetHourLocal
  resetHourLocal: number;                 // 0..23 default 1 (01:00 AM fallback)
  watchCaseName: string | null;           // e.g. "Sunset Reward Case"
  watchCaseProgressMinutes: number;       // 0..target
  watchCaseTargetMinutes: number;         // default 180 (3 hours)
  watchCaseClaimedForCycleKey: string | null;
  updatedAt: string | null;
}

export interface RewardUnpackRecord {
  id: string;
  dedupeKey: string;
  openedAt: string; // ISO-8601
  caseType: CaseType;
  caseName: string;
  itemName: string;
  itemCategory: ItemCategory;
  rarity: RarityTier;
  isDuplicate: boolean;
  bonusWatchMinutes: number; // e.g. 25 for "+25m watch time to Level 64"
  source: CaptureSource;
  notes?: string;
}

export interface ChannelStats {
  slug: string; // normalized lowercase
  displayName: string;
  totalWatchSeconds: number;
  sessionsCount: number;
  lastWatchedAt: string | null;
  lastSeenLiveAt: string | null;
  isPriority: boolean;
}

export interface WatchSession {
  id: string;
  channelSlug: string;
  startedAt: string;
  endedAt: string;
  activeSeconds: number;
  keeperManaged: boolean;
}

export type KeeperMode = 'pinned_tab' | 'compact_window';
export type FallbackMode = 'followed' | 'category' | 'backup_list' | 'none';
export type PlaybackState =
  | 'idle'
  | 'playing'
  | 'stalled'
  | 'paused'
  | 'offline'
  | 'auth_blocked';

export interface KeeperConfig {
  enabled: boolean;
  mode: KeeperMode;
  priorityChannels: string[]; // ordered lowercase slugs: ["#1", "#2", ...]
  fallbackMode: FallbackMode;
  fallbackCategory: string | null;
  fallbackChannels: string[];
  ecoMode160p: boolean;
  tabMute: boolean;
  autoClaimEnabled: boolean; // MUST default to false
  pollIntervalSeconds: number; // default 60
  stallThresholdSeconds: number; // default 45
}

export interface HealthLogEntry {
  timestamp: string;
  event:
    | 'started'
    | 'stopped'
    | 'switched_priority'
    | 'switched_fallback'
    | 'soft_play_recovery'
    | 'tab_reload_recovery'
    | 'auth_blocked'
    | 'auto_claim_attempted'
    | 'auto_claim_aborted'
    | 'offline_waiting';
  channelSlug: string | null;
  detail: string;
}

export interface KeeperRuntime {
  keeperTabId: number | null;
  keeperWindowId: number | null;
  activeChannelSlug: string | null;
  activeSource: 'priority' | 'fallback' | 'manual' | 'none';
  playbackState: PlaybackState;
  consecutiveReloads: number;
  lastHeartbeatAt: string | null;
  lastSwitchAt: string | null;
  lastAutoClaimAttemptCycleKey: string | null;
  healthLog: HealthLogEntry[]; // capped at 200 entries
}

export interface NotificationPrefs {
  streakWarningHoursBeforeReset: number; // 0 = disabled, default 2
  dailyReady: boolean;
  watchCaseReady: boolean;
  priorityLive: boolean;
  actionNeeded: boolean;
}

export interface UiPrefs {
  hudVisible: boolean;
  hudCollapsed: boolean;
  hudPosition: { x: number; y: number };
  dailyWatchGoalHours: number; // 1..24, default 4
  notifications: NotificationPrefs;
  debugCaptureEnabled: boolean; // default false
}

export interface DebugCaptureEntry {
  capturedAt: string;
  channel: 'api' | 'dom';
  endpointOrSelector: string;
  sanitizedPreview: unknown; // tokens/cookies stripped, capped at 30 entries
}

export interface AppState {
  schemaVersion: typeof CURRENT_SCHEMA_VERSION;
  profileProgress: ProfileProgress | null;
  xpSamples: XpSample[]; // capped at 500 entries
  streakState: StreakState;
  rewardUnpacks: RewardUnpackRecord[];
  channelStats: Record<string, ChannelStats>;
  watchSessions: WatchSession[]; // capped at 1000 entries
  keeperConfig: KeeperConfig;
  keeperRuntime: KeeperRuntime;
  uiPrefs: UiPrefs;
  debugCaptures: DebugCaptureEntry[]; // capped at 30 entries
}
```

### 3.2 Bounded Buffers & Portability Contract
- **Ring Buffer Caps:** `xpSamples` (500), `watchSessions` (1,000), `healthLog` (200), and `debugCaptures` (30) trim oldest records on append so `chrome.storage.local` remains fast and well under quota.
- **JSON Export/Import (`portability.ts`):**
  - `exportStateToJson(state)` serializes `AppState` (excluding ephemeral tab/window IDs in `keeperRuntime`, resetting them to `null` on export).
  - `importStateFromJson(rawJson, existingState, mode: 'replace' | 'merge')`:
    - Validates `schemaVersion === 1` and required structural shapes, returning typed validation errors on malformed input.
    - In `'merge'` mode: deduplicates `rewardUnpacks` by `dedupeKey`, deduplicates `watchSessions` by `id`, merges `channelStats` taking the higher `totalWatchSeconds` per slug or summing distinct imported sessions, keeps the newer `profileProgress` by `updatedAt`, and preserves `keeperConfig` unless explicitly overwritten.
- **CSV Export:**
  - `exportRewardsToCsv(rewardUnpacks)` exports `openedAt,caseType,caseName,itemName,itemCategory,rarity,isDuplicate,bonusWatchMinutes,source,notes`.
  - `exportChannelsToCsv(channelStats)` exports `slug,displayName,totalWatchSeconds,sessionsCount,isPriority,lastWatchedAt`.

---

## 4. Dual-Layer Kick Data Capture Pipeline

### 4.1 Layer 1 — Passive `fetch` Tap (`world: "MAIN"`)
- Injected via `manifest.json` `content_scripts` with `"matches": ["https://kick.com/*"]`, `"world": "MAIN"`, `"run_at": "document_start"`.
- Wraps `window.fetch` non-destructively: invokes the original `fetch`, returns the original `Response` untouched to Kick's application code, and asynchronously inspects `response.clone()` only when `Content-Type` includes `application/json` and the URL is on `kick.com`.
- **Sanitization:** Never reads or forwards `Authorization`, `Cookie`, `Set-Cookie`, CSRF headers, or email/payment fields. Only inspects whitelisted structural signatures:
  - **Progression payload:** objects containing `level` plus any of `progress_xp`, `xp_to_next_level`, `total_xp` (either at root or nested under `data` / `user` / `gamification`).
  - **Streak & Rewards payload:** objects containing streak counts, freeze counts, daily/watch-case unlock state, or unpacked reward objects (rarity, collectible/emote/badge name, duplicate conversion watch time, reset timestamp).
  - **Channel & Livestream payload:** channel endpoints containing `slug`, `livestream` (`is_live`, `session_title`, `viewer_count`, `categories`) and followed-channels live lists (cached in memory/state for fallback channel selection without extra polling).
- Dispatches `{ type: 'KICK_TRACKER_TAP', kind, endpointPath, payload, capturedAt }` via `window.postMessage` with origin check (`window.location.origin === 'https://kick.com'`).

### 4.2 Layer 2 — DOM Observer Fallback (`world: "ISOLATED"`)
- `domObserver.ts` attaches a throttled `MutationObserver` (debounced at 300ms) watching two high-signal Kick UI surfaces:
  1. **Profile Menu / Avatar Dropdown:**
     - Parses `<N>% towards Lvl <M>` (e.g., `75% towards Lvl 64` -> `level: 63`, `percentToNextLevel: 75`).
     - Parses current username, streak count badge (`x90` -> `currentStreakDays: 90`), and freeze icon counter (`1` -> `freezeCount: 1`).
  2. **Claim Your Rewards Modal:**
     - Case header & description (e.g., `Daily Reward`, `Sunset Reward Case`, `Watch any stream for 3 hours to unlock...`).
     - Unpack outcome state: detects `You Already Have This Reward!` -> `isDuplicate: true`, bonus line `+<N>m watch time to Level <M>` (or `+<N>h ...`) -> `bonusWatchMinutes`, item type/name badge (`EMOTE`, `FEELSCOMFYMAN`, etc.).
     - 6-dot rarity indicator bar: identifies the active/highlighted dot position (`0..5`) or CSS color token to map cleanly to `mythic` / `legendary` / `epic` / `rare` / `uncommon` / `common` (verified against the modal's dot order and active styling, with manual override in the Log editor).
     - Reset footer text (`Daily Reward resets at Nov 29, 01:00 AM` / `Sunset Reward Case resets at ...`) -> parsed into `dailyResetAtIso`.

### 4.3 Deduplication & Bridge Protocol
- `isolatedBridge.ts` validates incoming `KICK_TRACKER_TAP` messages and combines them with DOM captures when sending typed runtime messages (`PROGRESSION_OBSERVED`, `REWARD_UNPACKED`, `STREAK_OBSERVED`, `CHANNEL_LIVE_OBSERVED`, `PLAYBACK_HEARTBEAT`) to `serviceWorker.ts`.
- **Unpack Deduplication (`dedupe.ts`):** Generates `dedupeKey = hash(caseType + '|' + normalize(itemName) + '|' + floorTo2MinBucket(openedAt))`. If the API tap and DOM observer both capture the same case opening within 2 minutes, the richer payload updates the existing record rather than creating a duplicate entry.

---

## 5. Core Calculation & Analytics Specifications (`packages/core`)

### 5.1 Self-Calibrating XP Rate (`xpCalibrator.ts`)
- **Baseline Prior:** Kick's baseline active watch rate is **`120 XP/hr`** (`2 XP/min`, ~4 XP every 2 minutes).
- **Sample Filtering & Calibration:**
  - Consecutive `XpSample` pairs `(s1, s2)` with valid `totalXp` (or monotonic `progressXp` within the same level) and elapsed time `dtHours >= 4 minutes` (and `<= 180 minutes`) produce an implied rate `rate = dXp / dtHours`.
  - **Duplicate Spike Rejection:** Any pair where `s2.isDuplicateBoost === true`, or where a duplicate `RewardUnpackRecord` occurred in `[s1.timestamp, s2.timestamp]`, or where `rate > 300 XP/hr` or `rate < 30 XP/hr` is rejected from watch-rate calibration so bonus watch-time bursts never distort the natural watch-time rate.
  - **Estimator:** Takes the median of the last 20 valid observed intervals (weighted toward recent intervals once at least 5 valid intervals exist), blended smoothly with the `120 XP/hr` prior until 5 valid intervals are recorded.
  - Exposes `{ effectiveXpPerHour, confidence: 'baseline' | 'calibrating' | 'calibrated', validIntervalCount }`.

### 5.2 Next-Level & Multi-Level ETA (`etaCalculator.ts`)
- **Exact Next-Level Mode** (when `xpToNextLevel !== null` and `xpToNextLevel >= 0`):
  - `hoursRemaining = xpToNextLevel / effectiveXpPerHour`
  - Returns exact minutes remaining, `estimatedCompletionAt` (wall-clock ISO timestamp assuming continuous watching, plus paced completion timestamp at `uiPrefs.dailyWatchGoalHours`), and current level progress `%`.
- **DOM `%` Fallback Mode** (when `xpToNextLevel === null` and `percentToNextLevel !== null`):
  - If two DOM `%` samples exist on the same level spanning `>= 15 minutes` without a duplicate boost, estimates `percentPerHour` directly (`hoursRemaining = (100 - percent) / percentPerHour`).
  - Otherwise falls back to a documented level-tier XP estimate anchored to observed community curve (`xpForLevel(L) ≈ 120 * (0.04 * L^2 + 0.35 * L + 2)` — e.g. ~4,800 XP / ~40h around Level 36, scaling smoothly upward for higher levels) and flags the output with `isEstimate: true`.
- **Multi-Level Planner:**
  - Computes cumulative XP needed from current progress to any `targetLevel > currentLevel`:
    - Uses exact `xpToNextLevel` for the current level.
    - Uses observed historical XP-per-level totals when recorded across level-ups, or scales smoothly from the current level's known/estimated total XP (`progressXp + xpToNextLevel`) using the calibrated curve ratio `curve(L) / curve(currentLevel)`.
  - Outputs two side-by-side timelines at the user's `dailyWatchGoalHours` pace (`1–24h/day`):
    1. **Pure Watch Time ETA:** Total watch hours & calendar days with zero duplicate bonuses.
    2. **Effective ETA (with Avg Duplicate Bonuses):** Incorporates average daily duplicate watch-time minutes earned across the user's recorded `RewardUnpackRecord` history.

### 5.3 Reward Odds & Analytics (`rewardStats.ts` & `streakTimer.ts`)
- **6-Tier Rarity Taxonomy:**
  1. `common` — Common (Grey `#9CA3AF`)
  2. `uncommon` — Uncommon (Green `#22C55E`)
  3. `rare` — Rare (Blue `#3B82F6`)
  4. `epic` — Epic (Red `#EF4444`)
  5. `legendary` — Legendary (Orange `#F59E0B`)
  6. `mythic` — Mythic / Special (Prismatic gradient)
- **Empirical Drop Chances & 95% Wilson Score Interval:**
  - Given `n` filtered unpacks and `k` pulls of rarity `r`:
    - Empirical proportion `p = k / n` (`0` when `n === 0`)
    - Wilson 95% bounds (`z = 1.96`):
      $$\text{center} = \frac{p + \frac{z^2}{2n}}{1 + \frac{z^2}{n}}, \quad \text{half} = \frac{z \sqrt{\frac{p(1-p)}{n} + \frac{z^2}{4n^2}}}{1 + \frac{z^2}{n}}$$
      Clamped to `[0, 1]`. Displayed as e.g. `42.0% (95% CI: 29.4%–55.8%)` so small sample sizes are never overstated.
- **Additional Reward Insights:**
  - Filter scopes: `All Cases`, `Daily Reward`, `Watch / Event Cases`, or by specific `caseName`.
  - New vs. Duplicate counts and percentages.
  - Total bonus watch minutes saved (`sum(bonusWatchMinutes)`), converted into equivalent hours + levels saved.
  - Average bonus watch minutes per opened case and per duplicate unpack.
  - **Dry Streak Counters:** Unpacks since last `rare+`, `epic+`, and `legendary+` drop.
- **Daily Reset & 3-Hour Watch Case Timer (`streakTimer.ts`):**
  - Computes countdown to `dailyResetAtIso` (rolling forward 24h from `resetHourLocal` if the timestamp has elapsed and no fresh Kick UI timestamp was observed).
  - Tracks active watch minutes accumulated within the current reset cycle toward `watchCaseTargetMinutes` (default `180` min) so the user can see live progress toward unlocking today's 3-hour case.

---

## 6. Non-Stop Priority-Channel Keeper State Machine

### 6.1 Dedicated Tab / Window Ownership
- When started, `keeperEngine.ts` creates (or re-attaches to) a single Kick tab in one of two modes:
  - **`compact_window` (default):** Unminimized compact popup-style browser window (`440x320`, regular window type with Kick stream visible) so Kick's active-focus watch-time tracker continues counting even while the user works in other windows.
  - **`pinned_tab`:** A pinned tab in the user's current browser window.
- Stores `keeperTabId` and `keeperWindowId` in `keeperRuntime`. Only one Keeper tab exists at a time; closing the tab transitions `keeperConfig.enabled` or pauses cleanly depending on user action (`onRemoved` listener).

### 6.2 Priority Resolution, Smart Fallback & Instant Snap-Back (`priorityResolver.ts`)
Pure function `resolveTargetChannel(config, liveStatuses, currentSlug)` runs every poll cycle (`pollIntervalSeconds = 60` via `chrome.alarms`) and whenever a passive live-status update arrives:
1. Iterate `config.priorityChannels` in order (`#1`, `#2`, `#3`, ...). Return the **first channel whose status is `live`**.
   - **Snap-back invariant:** If the Keeper is currently on `#2` or a fallback channel and `#1` becomes `live`, `resolveTargetChannel` immediately returns `#1` with reason `'priority_snapback'`.
2. If **no** priority channel is `live`:
   - `fallbackMode === 'followed'`: pick the highest-viewer (or most recently seen) `live` channel from the user's observed followed channels list (excluding channels with known errors).
   - `fallbackMode === 'category'`: pick a `live` channel observed in `config.fallbackCategory`.
   - `fallbackMode === 'backup_list'`: pick the first `live` channel in `config.fallbackChannels`.
   - `fallbackMode === 'none'`: stay on `priorityChannels[0]` (or idle waiting page) with `playbackState = 'offline'`.
3. **Anti-Flap Hysteresis:** For non-priority fallback-to-fallback switches, only switch if the current fallback stream goes offline/errors (never channel-hop while a fallback stream is healthy). Only higher-ranked priority channels preempt an active stream.

### 6.3 Playback Health Watchdog & Eco Mode
- `playerMonitor.ts` sends a `PLAYBACK_HEARTBEAT` every 15 seconds while running inside `keeperTabId`:
  - Reports `{ channelSlug, videoExists, paused, currentTime, readyState, isLive, isAuthOrChallengePage, at }`.
- **Auth / Challenge Guard:** If `isAuthOrChallengePage` is `true` (login page, Cloudflare turnstile/challenge, or verification prompt), `keeperEngine` immediately sets `playbackState = 'auth_blocked'`, logs `auth_blocked`, disables reloads/navigation, and sends an `Action Needed` desktop notification.
- **Stall Recovery:**
  - If the stream is live and `currentTime` fails to advance for `stallThresholdSeconds` (default `45s`), or `paused === true` unexpectedly:
    1. First attempt: send `SOFT_PLAY_RECOVER` to `playerMonitor.ts` (`video.play()`, dismiss non-auth overlay banners if any) and log `soft_play_recovery`.
    2. If still stalled 15 seconds later: reload `keeperTabId` with exponential backoff (`30s -> 60s -> 120s -> 300s`).
    3. Cap at `5` consecutive reload attempts without healthy playback (`currentTime` advancing for 30s resets `consecutiveReloads = 0`). After 5 failed reloads, pause recovery for 5 minutes and notify the user (`Action Needed`).
- **Eco Mode:**
  - `tabMute: true` uses `chrome.tabs.update(tabId, { muted: true })` so Chrome mutes audio at the browser mixer level while Kick's player itself stays unmuted (preventing Kick from pausing watch-time XP on muted players).
  - `ecoMode160p: true` opens the player quality menu once per stream load if needed and selects the lowest available resolution (`160p` / lowest preset), retrying silently up to 2 times if the player controls mount lazily.

### 6.4 Per-Channel Watch-Time Ledger (`channelLedger.ts`)
- Active watch seconds are credited **only** while a heartbeat confirms `videoExists && !paused && currentTime > prevCurrentTime` (capped per heartbeat interval to `<= 30s` so laptop sleep/wake never inflates watch time).
- Updates both `channelStats[slug]` and the active `WatchSession` (splitting cleanly on channel switch or session gaps `> 120s`).

### 6.5 Opt-In Auto-Claim (OFF by Default)
- Gated behind `keeperConfig.autoClaimEnabled === true` (default `false`).
- Only runs inside `keeperTabId` when:
  - A ready Daily Reward or 3-hour Watch Case indicator is observed, AND
  - `lastAutoClaimAttemptCycleKey !== currentCycleKey`.
- Waits a randomized `15–45s` natural delay, opens Kick's Rewards panel, clicks the primary claim/open control **at most once**, records the resulting unpack via the standard capture pipeline, and marks `lastAutoClaimAttemptCycleKey = currentCycleKey` so it never retries in a loop.
- If any unexpected modal, CAPTCHA, or error state appears, immediately aborts, logs `auto_claim_aborted`, sets `autoClaimEnabled = false`, and notifies the user.

---

## 7. UI Surfaces & Notifications

### 7.1 Visual Design Language
- Kick-native dark theme: background `#0B0E0F`, elevated cards `#14171A`, borders `#24292E`, primary accent Kick neon green `#53FC18`, muted text `#9CA3AF`, crisp monospace tabular numerals for timers/XP/odds.

### 7.2 Three Synchronized Surfaces
1. **On-Page Kick.com HUD (`content/hud/`):**
   - Rendered inside an isolated **Shadow DOM** host so Kick's CSS never leaks in and extension styles never affect Kick's layout.
   - **Collapsed Pill:** Draggable floating pill showing `Lvl 63 -> 64 (75%) • ~10h 12m`, live `120 XP/hr`, 3h case progress (`1h 45m / 3h`), and Keeper badge (`#1 Live` / `Fallback` / `Paused` / `Auth Blocked`).
   - **Expanded Quick Card:** Adds streak & reset countdown (`x90 • resets in 4h 20m`), active channel watch time this session, quick `Open Dashboard` button, and `Hide HUD` toggle.
2. **Extension Popup (`popup.html`):**
   - **Header:** Level badge ring, `%` progress, exact or `~` remaining watch time + completion clock time.
   - **Streak & Case Strip:** Streak days (`x90`), freezes (`1`), reset countdown, and today's 3-hour case progress bar.
   - **Keeper Control Box:** Start / Stop Keeper button, mode selector (`Compact Window` / `Pinned Tab`), `#1` Priority Channel quick input + live badge, `Eco 160p + Tab Mute` toggles, and current playback health indicator.
   - **Footer Actions:** `Open Full Dashboard` and `+ Log Reward` quick modal.
3. **Full Analytics Dashboard (`dashboard.html` — 4 Tabs):**
   - **Tab 1 — Overview & Level Planner:** Live XP/hr calibration status, next-level breakdown, interactive Multi-Level Target Calculator (target level input + daily watch-hours slider `1–24h/day`, showing Pure Watch ETA vs. Effective ETA with duplicate bonus projection), and daily watch-time history bar chart.
   - **Tab 2 — Rewards & Drop Odds:** Filter bar (`All` / `Daily Reward` / `Watch Cases` / specific case), 6-tier rarity table & visual distribution bars with pull counts, empirical `%`, and 95% Wilson CI, New vs. Duplicate breakdown, Total Bonus Watch Time Saved, Dry Streak counters, and searchable/editable Unpack History table (`+ Add`, `Edit`, `Delete`).
   - **Tab 3 — Channels & Keeper:** Drag-or-button reorderable Priority Channel list, Fallback Mode configuration (`Followed` / `Category` / `Backup List` / `None`), Per-Channel Watch-Time leaderboard & CSV export, and live Keeper Health Log (switches, stall recoveries, alerts).
   - **Tab 4 — Settings & Data:** Notification preferences, daily reset hour fallback, opt-in Auto-Claim toggle with explicit safety disclaimer, Debug Payload Inspector toggle + sanitized capture viewer, and JSON Import (`Merge` / `Replace`) + JSON/CSV Export buttons.

### 7.3 Desktop Notifications (`chrome.notifications`)
Each notification type can be toggled independently in Settings and deduplicates per event/cycle:
- **Streak Saver:** Fires `streakWarningHoursBeforeReset` (default `2h`) before daily reset if `dailyClaimedForCycleKey !== currentCycleKey`.
- **3-Hour Case Ready:** Fires once per cycle when `watchCaseProgressMinutes >= watchCaseTargetMinutes` and unclaimed.
- **Priority #1 Live:** Fires when the Keeper switches back to `priorityChannels[0]` from offline/fallback.
- **Action Needed:** Fires immediately on `auth_blocked` or after 5 consecutive failed recovery reloads.

---

## 8. Error Handling, MV3 Resilience & Testing Plan

### 8.1 MV3 Service Worker Persistence
- Chrome MV3 terminates idle service workers after ~30s. No critical state may live solely in module-level variables.
- Every state mutation reads/updates `chrome.storage.local` through a serialized update queue in `storageClient.ts` to prevent read-modify-write races between heartbeats, alarms, and UI edits.
- Recurring work uses `chrome.alarms`:
  - `keeper-poll` (period `1` minute): channel live polling, priority/fallback resolution, daily reset rollover, streak warning check.
  - `watchdog-check` (period `1` minute): checks `lastHeartbeatAt` age while `keeperConfig.enabled` is true so stalled tabs without heartbeats still trigger recovery.

### 8.2 Defensive Parsing & Graceful Degradation
- Every field read from Kick JSON or DOM is optional-chained and type-checked. Unknown or changed Kick endpoint formats never throw uncaught exceptions; when `debugCaptureEnabled` is `true`, sanitized payload summaries are appended to `debugCaptures` for user inspection.
- If exact XP fields are unavailable, ETA calculation automatically falls back to DOM `%` mode and marks figures with `~`.

### 8.3 Testing & Verification Plan
1. **Unit & Integration Tests (`packages/core` via Vitest):**
   - `xpCalibrator.test.ts`: baseline fallback, rate convergence on regular 2-min ticks, rejection of duplicate-reward XP spikes (`+25m`, `+1h`), handling gaps/offline periods.
   - `etaCalculator.test.ts`: exact next-level ETA, DOM `%` fallback ETA, multi-level target calculation across daily pace sliders (`4h/day` vs `24h/day`), pure vs duplicate-adjusted timelines.
   - `rewardStats.test.ts`: all 6 rarity tiers, Wilson 95% CI boundary cases (`n=0`, `k=0`, `k=n`, mixed pools), case-type filtering, dry-streak calculation, bonus watch minutes & hours saved.
   - `priorityResolver.test.ts`: `#1` offline -> `#2` live, instant snap-back when `#1` goes live, all priority offline -> `followed` / `category` / `backup_list` / `none` fallback, anti-flap behavior.
   - `parsers.test.ts`: API payload variants + DOM snapshot fixtures directly matching Kick's profile menu (`75% towards Lvl 64`, `x90`, `1`), `Sunset Reward Case`, and `Daily Reward` (`+25m watch time to Level 64`, duplicate flag, reset timestamp), plus `dedupeKey` collision tests.
   - `portability.test.ts`: `schemaVersion: 1` JSON export/import (`replace` and `merge` deduplication), invalid JSON rejection, CSV formatting & escaping.
2. **Extension Verification (`packages/extension`):**
   - Strict TypeScript check (`tsc --noEmit`) across `packages/core` and `packages/extension`.
   - Production Vite build (`npm run build`) verifying valid `manifest.json` and bundled assets in `packages/extension/dist`.
   - Unpacked extension verification checklist in Chromium (`chrome://extensions` Developer Mode):
     - Confirm `mainWorldTap` captures progression without console errors or auth interference.
     - Confirm Shadow DOM HUD renders, collapses, drags, and updates live.
     - Confirm Popup controls start/stop Keeper in `compact_window`, toggle `Eco Mode` (`chrome.tabs` mute), and update priority `#1`.
     - Confirm Dashboard tabs render real data, manual reward CRUD works, and JSON/CSV export & re-import round-trip cleanly.
