# Claude Code Prompt — Kick Tracker Desktop UI Overhaul & Watch-Time / Drops Planner

Copy and paste everything below into **Claude Code** inside `D:\Kick extension`.

---

```markdown
You are working in `D:\Kick extension` (npm workspaces: `@kick-tracker/core`, `@kick-tracker/desktop`, `@kick-tracker/extension`).

## What Is Already Implemented & Passing
The backend/core engine for optimal event drops, upcoming drop tracking, live channel detection, and watch-time/badge/emote scheduling is already implemented, built, and passing all tests (`core`: 85, `desktop`: 121, `extension`: 78):

1. **`packages/core/src/storage/schema.ts` & `portability.ts`**:
   - `DropRewardProgress` now includes optional `itemCategory?: ItemCategory` and `imageUrl?: string | null`.
   - `HealthLogEntry['event']` includes `'drop_detected'` (also added to `HEALTH_EVENTS` in `portability.ts`).

2. **`packages/core/src/drops/dropPlanner.ts`** (re-exported from `packages/core/src/index.ts`):
   - `parseDropCampaignsAndProgress` preserves `upcoming` campaigns, infers reward `itemCategory` (`badge` / `emote` / `collectible` / `prize`), and extracts `imageUrl`.
   - `refreshDropCampaignStatuses(campaigns, nowMs)` promotes `upcoming` -> `active` and removes `expired` campaigns.
   - `findLiveEligibleChannelsForDrop(campaign, liveMap, config?, excludedSlugs?)` returns healthy live channels ordered by priority list -> 24/7 keyword match -> viewers.
   - `planDropSchedule(campaigns, config, nowMs?, liveMap?, excludedSlugs?)` returns `DropSchedulePlan` with:
     - EDF + Moore-Hodgson scheduling (prioritizes tight/short-window flash drops, skips impossible drops, computes partial-tier achievability).
     - Live-channel-aware `activeTarget` selection (`waitingForLive` list when top-ranked drop has no live channel).
     - `entries: DropCampaignScheduleEntry[]` with `state`, `queueOrder`, `startsInMinutes`, `windowRemainingMinutes`, `windowTotalMinutes`, `isShortWindow`, `neededWatchMinutes`, `achievableWatchMinutes`, `achievableRewardsCount`, `unclaimedRewardsCount`, `slackMinutes`, `scheduledStartIso`, `scheduledFinishIso`, `willCompleteAllInQueue`, `hasLiveEligibleChannel`, `liveEligibleChannels`, `recommendedChannelSlug`, and per-reward `rewardCalculations: DropRewardCalculation[]`.
     - `totals`: `activeCount`, `upcomingCount`, `completedCount`, `totalWatchMinutesNeeded`, `upcomingWatchMinutesNeeded`, `activeBadgesRemaining`, `activeEmotesRemaining`, `activeOtherRemaining`, `allActiveCanFinishInTime`, `estimatedAllDoneIso`.
   - `selectNextDropCampaign` delegates to `planDropSchedule(...).activeTarget`.

3. **`packages/desktop/src/main/kickWorker.ts`, `desktopKeeper.ts`, `index.ts`**:
   - `fetchLiveChannelsForDrops` & multi-campaign `fetchChannelLiveMapForState` scan active incomplete and soon-upcoming (<120m) drop campaigns.
   - `desktopKeeper.ts` promotes upcoming drops to active on poll ticks, detects newly published drops (`'drop_detected'` health log + notification), and switches channels immediately when a higher-priority drop's channel goes live or an upcoming drop activates.

---

## Your Task: Desktop UI Overhaul, Collapsible Menus & Watch-Time / Drops Calculations

Implement the UI overhaul in `packages/desktop`:

### 1. Styling (`packages/desktop/index.html`)
Add clean CSS classes matching the existing Kick dark theme (`#0B0E0F`, `#14171A`, `#24292E`, `#53FC18`):
- `.kd-topbar`: compact single-row header bar.
- `.kd-menu-popover`, `.kd-menu-trigger`, `.kd-menu-panel`: floating top-right `Menu ▾` popover using `<details>` for worker telemetry & secondary actions.
- `.kd-disclosure`, `.kd-disclosure-summary`, `.kd-disclosure-body`, `.kd-disclosure-chevron`: sleek collapsible accordion cards (`<details>`/`<summary>`) with rotating chevron on `[open]`.
- Status & urgency pills: `.kd-pill-live`, `.kd-pill-urgent`, `.kd-pill-tight`, `.kd-pill-upcoming`, `.kd-pill-danger`, `.kd-pill-muted`, `.kd-schedule-step`, and `.kd-calc-grid`.

### 2. Reusable Collapsible Component (`packages/desktop/src/renderer/components/CollapsibleSection.tsx`)
Create `CollapsibleSection`:
- Props: `title: string`, `subtitle?: string`, `summaryRight?: ReactNode`, `defaultOpen?: boolean`, `className?: string`, `children: ReactNode`.
- Renders `<details className="kd-card kd-disclosure" open={defaultOpen ? true : undefined}>` with `<summary className="kd-disclosure-summary">` showing title, optional subtitle, right-aligned status pills, and chevron, plus `<div className="kd-disclosure-body">{children}</div>`.

### 3. View Calculations (`packages/desktop/src/renderer/desktopView.ts`)
Add `deriveWatchTimeRewardCalculations(state, status, nowMs)` computing:
- `dropPlan`: `planDropSchedule(status?.dropsCampaigns ?? [], state.keeperConfig, nowMs, status?.liveChannels)`.
- `watchCase`: `{ name, watchedMinutes, targetMinutes, remainingMinutes, percent, etaFinishIso, msUntilReset, achievableBeforeReset, slackMinutes, claimed, ready }`.
- `activeChallenges`: Kick challenges with `targetMinutes > 0` (`remainingMinutes`, `percent`, `etaFinishIso`, `msUntilEnd`, `achievable`).
- `badgeEmoteCounts`: Daily Badges (`owned/total`), Daily Emotes (`owned/total`), Drop/Event Badges & Emotes owned, plus active & upcoming Drop Badges/Emotes remaining and total watch time required.
- Add `formatMinutesCompact(minutes)` / `formatSlackLabel(slackMinutes)` helpers.

### 4. Compact Header & Navigation (`packages/desktop/src/renderer/DashboardApp.tsx`)
- Add `'drops'` to `DashboardTabId` (`'overview' | 'drops' | 'rewards' | 'collectibles' | 'channels' | 'settings'`).
- Overhaul `<header>` into a clean 1-row topbar + tab strip:
  - Left: Kick neon dot + `Kick Tracker` + `@username • Lvl ...`.
  - Right: Status pill (`Playing #1 xqc`, etc.), compact active Auto Drops pill (clicking navigates to `'drops'`), primary `Start/Stop Background Player` button, and a floating **`Menu ▾` popover** (with click-outside and `Escape` close handling) containing:
    - Worker telemetry (`formatWorkerModeLabel`, `Resource Saver: ON/OFF`, `Audio: ...`, `Worker RAM: ... MB`).
    - Quick actions: `Show/Hide Kick Window`, conditional `Unmute Preview` / `Mute Preview` (only when `status.isKickWindowVisible`), `Sync Account`, `Scan Drops Now`, `Claim Ready Now`, and `Open Settings`.
  - Tabs: `Overview`, `Drops` (with active/upcoming count badge when > 0), `Rewards`, `Collectibles`, `Channels`, `Settings`.
- Pass `onNavigateTab` to `OverviewTab`, `RewardsTab`, and `ChannelsTab`.

### 5. New Dedicated Drops Tab (`packages/desktop/src/renderer/tabs/DropsTab.tsx`)
Build `DropsTab` powered by `planDropSchedule`:
- Top controls: `Autonomous Drop Farming` toggle, `Auto-Claim Completed Drops` toggle, `Scan Drops Now` button, last scanned timestamp.
- Collapsible `Stream Hopping & Matching Rules ▾` (`defaultOpen={false}`) containing `Hop on Category Switch`, `Hop on Stream Refresh / Stall`, and `Prefer 24/7 Streams`.
- 4-card Watch-Time & Schedule Calculations summary:
  1. Current Target / Live Channel Status + Finish ETA.
  2. Total Active Drop Watch Time Needed + remaining Badges & Emotes count + Est. All Done time.
  3. Schedule Feasibility (`All Drops Fit` / `Tight Window` / `Deadline Conflict`) + tightest slack/buffer.
  4. Upcoming Drops count + Next Drop `Starts in Xh Ym` & window duration.
- **Optimized Active Drops Queue**: ordered by EDF/Moore-Hodgson schedule (`#1 Farming Now`, `#2 Up Next`, `Waiting for Live`, `Partial Only`, `Won't Fit`, `Skipped`), live channel availability pill, `Watch Needed`, `Window Left` (`Ends in ...`), `Slack / Buffer`, `Planned Window` (`Start -> Finish ETA`), progress bar, per-reward Badge/Emote tier pills with watch-time ETA & achievability, and `Pin` / `Skip` buttons.
- **Upcoming Drops Watchlist**: cards showing `Starts in Xh Ym`, local start time, window length (`Flash Event` badge when <= 24h), watch time needed, expected buffer, live channel pre-check status, and reward tiers.
- **Completed Drops** collapsed inside `<CollapsibleSection title="Completed Drops (N)" defaultOpen={false}>`.

### 6. Clean Up Existing Tabs with Collapsible Menus
- **`OverviewTab.tsx`**:
  - Keep top hero focused on: Profile Progress & Next Level ETA, Daily Streak & 3h Watch Case (with remaining watch time, `Ready at HH:MM`, slack before reset) + Badges/Emotes Watch-Time summary, and a compact Event Drops Radar card (active or next upcoming drop + `Open Drops Planner ->` button).
  - Wrap `Multi-Level Target Calculator`, `Daily Watch-Time History (Last 14 Days)`, and `Account Sync & Data Backtrack` in `<CollapsibleSection defaultOpen={false}>` with key metrics in each summary header.
- **`RewardsTab.tsx`**:
  - Add a primary **Watch-Time Rewards, Badges & Emotes Calculations** card (3h Watch Case + Kick Challenges with remaining time/finish ETA/reset countdown + Badges & Emotes counts + active drop badge/emote watch-time link).
  - Keep the 4-KPI strip and Unpack History table visible.
  - Wrap `Auto-Open Cases & Inventory Sync` (with ON/OFF badges & `Claim Ready Now (N)` in summary), `6-Tier Rarity Distribution & 95% Wilson CI`, and `Collectibles Library` preview in `<CollapsibleSection defaultOpen={false}>`.
- **`ChannelsTab.tsx`**:
  - Keep `Priority Channel List` front-and-center.
  - Wrap `Autonomous Drop Farming & Stream Hopping`, `Quick Kick Channel Lookup` (`defaultOpen={Boolean(lastChannelLookup)}`), `Fallback Mode & Background Worker`, `Per-Channel Watch-Time Leaderboard`, and `Keeper Health Log` in `<CollapsibleSection>` with live status pills in each summary header.
- **`SettingsTab.tsx`**:
  - Wrap `Kick Account & Authentication` (`defaultOpen={true}` — with First-Time Extension Setup & Manual Cookie Import collapsed inside it), `Notifications & Timers`, `Desktop Window & Automation Safety`, `Backup, Restore & CSV Export`, and `Diagnostics & Debug Payload Inspector` in `<CollapsibleSection>`.

### 7. Tests & Verification (`packages/desktop/test/dashboard.test.tsx`)
- Keep all 15 existing `dashboard.test.tsx` tests passing (note: `renderToStaticMarkup` still renders `<details>` contents in HTML, so existing assertions remain testable while visually collapsed in the app!).
- Add tests for:
  - `DropsTab` rendering optimal EDF queue order, short-window flash drop urgency/slack calculations, `Waiting for Live` status, per-reward badge/emote ETA calculations, and Upcoming Drops countdowns (`Starts in ...`).
  - `OverviewTab` rendering Watch-Time & Badges/Emotes calculations + Event Drops Radar.
  - Compact header `Menu` popover and `<details class="kd-disclosure">` collapsible sections.
- Run and verify all three:
  - `npm run build`
  - `npm run typecheck`
  - `npm test`
```
