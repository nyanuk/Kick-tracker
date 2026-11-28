# Kick Watch-Time, Level & Rewards Desktop App Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build `@kick-tracker/desktop`, a standalone Windows Electron app with a silent, zero-audio, hidden low-resource Kick background worker, Windows System Tray, on-demand 4-tab Analytics Dashboard, portable `.exe` build, and full `schemaVersion: 1` JSON/CSV sync with `@kick-tracker/extension`.

**Architecture:** Electron Main/Preload/Renderer workspace (`packages/desktop`) importing pure domain logic from `@kick-tracker/core`, persisting canonical state atomically to `%APPDATA%\KickTracker\state.json`, blocking cosmetic bloat in hidden mode via `webRequest`, and destroying the Dashboard renderer when closed to tray.

**Tech Stack:** TypeScript 5, Electron, Vite, React 19, Vitest, electron-builder (`portable` Windows `.exe`), `@kick-tracker/core`.

**Spec:** `docs/superpowers/specs/2026-11-28-kick-desktop-design.md`

## Global Constraints

- Zero duplicated domain math: all XP calibration, ETA, Wilson 95% CI odds, streak/3h-case timers, priority resolution, heartbeat ledger, Kick API/DOM parsers, and JSON/CSV portability come directly from `@kick-tracker/core`.
- Zero audio to headphones in background: `webContents.setAudioMuted(true)` enforced continuously when hidden (and automatically re-applied on hide even if user unmuted while previewing).
- Default `DesktopConfig`: `workerMode: 'hidden'`, `resourceSaverEnabled: true`, `startMinimizedToTray: false`, `xpStagnationThresholdMinutes: 25`.
- `keeperConfig.autoClaimEnabled` MUST default to `false`; never bypass login walls, Cloudflare challenges, or CAPTCHAs; halt immediately on `auth_blocked`.
- Electron security: Dashboard uses `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`; Kick Worker uses `partition: 'persist:kick'`, `backgroundThrottling: false`, `contextIsolation: true`, `nodeIntegration: false`, strips auth/cookie/CSRF/token/email/payment fields before IPC.
- Kick visual theme tokens: background `#0B0E0F`, elevated card `#14171A`, border `#24292E`, primary accent `#53FC18`, muted text `#9CA3AF`, 6 rarity tiers (`common` `#9CA3AF`, `uncommon` `#22C55E`, `rare` `#3B82F6`, `epic` `#EF4444`, `legendary` `#F59E0B`, `mythic` prismatic gradient).
- All verification commands must run cleanly on Windows PowerShell (Node v22.19.0 / npm 10.9.3) via workspace `npm` scripts (`;` instead of `&&`).

## Review Focus

- **Corrupted `state.json` or concurrent writes (Task 1):** Concurrent `updateState` mutations serialize atomically (temp write + rename), and corrupted `state.json` backs up to `state.json.corrupt.<ts>` and recovers cleanly to `createDefaultAppState()`.
- **Resource-Saver accidentally blocking HLS stream or Cloudflare login (Task 2):** `shouldBlockWorkerRequest` strictly allows `.m3u8`/`.ts`/`.m4s`, Kick core JS/API/WebSockets, and Cloudflare/hCaptcha/reCAPTCHA assets, and bypasses ALL blocking whenever `isKickWindowVisible === true`.
- **Hidden playback running while Kick pauses XP counting (Task 3):** `desktopKeeper` triggers `xpStagnationWarning: true` and one deduplicated Windows notification after `>= 25` minutes of `playing` with zero XP/level progress, clearing immediately on XP advance.
- **Audio leaking after previewing and re-hiding Kick window (Task 4):** Hiding the Kick window must automatically re-enforce `webContents.setAudioMuted(true)` and re-enable Resource-Saver blocking.
- **Re-importing a Chrome extension JSON backup in Merge mode (Tasks 1 & 3):** Importing a `schemaVersion: 1` backup preserves exact unpack deduplication, non-doubled channel totals, and `watchCaseCycleKey` rollover without corrupting `desktopConfig.json`.

---

## File Structure Map

| File | Responsibility |
| --- | --- |
| `packages/desktop/package.json`, `tsconfig.json`, `vitest.config.ts`, `electron-builder.yml` | Workspace metadata, Electron + Vite + React + Vitest + portable `.exe` config |
| `packages/desktop/src/shared/desktopConfig.ts` | `DesktopWorkerMode`, `DesktopConfig`, `DesktopRuntimeStatus`, defaults & sanitizer |
| `packages/desktop/src/shared/ipc.ts` | Allowlisted IPC channels & typed request/payload contracts |
| `packages/desktop/src/main/fileStore.ts` | Serialized atomic `state.json` / `desktopConfig.json` persistence & corrupt backup |
| `packages/desktop/src/main/resourceFilter.ts` | `shouldBlockWorkerRequest` pure filter + chat-collapsing CSS constant |
| `packages/desktop/src/main/notifier.ts` | Electron `Notification` wrapper + persisted 200-entry/14-day dedupe ledger |
| `packages/desktop/src/main/desktopKeeper.ts` | Desktop Keeper state machine, 45s stall backoff, `auth_blocked` halt, 25m XP stagnation detector |
| `packages/desktop/src/preload/kickPreload.ts` | Main-world sanitized `fetch` tap, DOM observer, 15s video heartbeat, 160p & chat CSS |
| `packages/desktop/src/preload/dashboardPreload.ts` | Sandbox-safe `contextBridge` `window.kickDesktop` API |
| `packages/desktop/src/main/kickWorker.ts` | `persist:kick` BrowserWindow lifecycle (`hidden`/`offscreen_1fps`/`micro_window`), mute & filter wiring |
| `packages/desktop/src/main/tray.ts` | Windows System Tray icon, live ETA/channel tooltip, & context menu |
| `packages/desktop/src/main/index.ts` | Single-instance lock, lifecycle, IPC handlers, JSON/CSV dialogs, on-demand Dashboard window |
| `packages/desktop/index.html`, `src/renderer/*` | On-demand 4-tab Kick dark/neon-green Dashboard + Worker Status Bar |
| `packages/desktop/scripts/build.mjs` | Vite renderer + Main/Preload CJS/ESM build script producing `dist/` |

---

### Task 1: Desktop Workspace Scaffold, Shared `DesktopConfig`/IPC Contracts & Atomic `fileStore`

**Files:**
- Modify: `.gitignore` (add `packages/desktop/release/`)
- Create: `packages/desktop/package.json`
- Create: `packages/desktop/tsconfig.json`
- Create: `packages/desktop/vitest.config.ts`
- Create: `packages/desktop/src/shared/desktopConfig.ts`
- Create: `packages/desktop/src/shared/ipc.ts`
- Create: `packages/desktop/src/main/fileStore.ts`
- Test: `packages/desktop/test/fileStore.test.ts`

**Interfaces:**
- Consumes: `AppState`, `createDefaultAppState`, `exportStateToJson`, `importStateFromJson`, `RewardUnpackRecord`, `KeeperConfig`, `UiPrefs`, `StreakState`, `ChannelLiveInfo`, `DomProfileSnapshot`, `DomRewardsModalSnapshot` (`@kick-tracker/core`)
- Produces:
  - `DesktopWorkerMode` (`'hidden' | 'offscreen_1fps' | 'micro_window'`)
  - `DesktopConfig`: `{ workerMode: DesktopWorkerMode; resourceSaverEnabled: boolean; startMinimizedToTray: boolean; xpStagnationThresholdMinutes: number }`
  - `DesktopRuntimeStatus`: `{ isKickWindowVisible: boolean; isPreviewUnmuted: boolean; xpStagnationWarning: boolean; workerMemoryMb: number | null; liveChannels: Record<string, ChannelLiveInfo> }`
  - `DesktopStateSnapshot`: `{ appState: AppState; desktopConfig: DesktopConfig; status: DesktopRuntimeStatus }`
  - `createDefaultDesktopConfig(): DesktopConfig`
  - `normalizeDesktopConfig(raw: unknown): DesktopConfig`
  - `IPC_CHANNELS` & `KickDesktopApi` (`getSnapshot`, `subscribeSnapshot`, `dispatchAction`, `exportJsonDialog`, `importJsonDialog`, `exportCsvDialog`)
  - `createFileStore(dataDir: string): DesktopFileStore` (`loadAppState`, `updateAppState`, `loadDesktopConfig`, `saveDesktopConfig`, `getDataDir`)

- [ ] **Step 1: Scaffold `packages/desktop` configs and install dependencies (`electron`, `electron-builder`, `vite`, `@vitejs/plugin-react`, `react`, `react-dom`, `@types/react`, `@types/react-dom`, `typescript`, `vitest`)**

Add `packages/desktop/release/` to root `.gitignore`. Create `packages/desktop/package.json` (`"name": "@kick-tracker/desktop"`, `"main": "dist/main/index.cjs"`, `"type": "module"`, scripts `"test": "vitest run"`, `"typecheck": "tsc --noEmit"`, `"build": "node scripts/build.mjs"`, `"dev": "npm run build && electron ."`, `"dist:win": "npm run build && electron-builder --win portable --config electron-builder.yml"`). Run `npm install` at workspace root.

- [ ] **Step 2: Write failing tests in `packages/desktop/test/fileStore.test.ts`**

Pin:
1. `createDefaultDesktopConfig()` returns `{ workerMode: 'hidden', resourceSaverEnabled: true, startMinimizedToTray: false, xpStagnationThresholdMinutes: 25 }`.
2. **Review Focus test:** 10 concurrent `store.updateAppState` calls in a temp directory serialize cleanly without losing updates and never leave `.tmp` files behind.
3. **Review Focus test:** Writing malformed JSON to `state.json` causes `loadAppState()` to rename it to `state.json.corrupt.<ts>` and return valid `createDefaultAppState()`.
4. **Review Focus test:** Re-importing a `@kick-tracker/extension` JSON export (`schemaVersion: 1`, duplicate rewards, `watchCaseCycleKey`, `channelStats`) in `'merge'` mode via `importStateFromJson` updates `state.json` cleanly without altering `desktopConfig.json`.

- [ ] **Step 3: Run test to verify failure** (`npm --workspace @kick-tracker/desktop test`)
- [ ] **Step 4: Implement `desktopConfig.ts`, `ipc.ts`, and `fileStore.ts`**

Use promise-serialized `writeFile` (`*.tmp`) + `rename` inside `fileStore.ts` (`state.json`, `desktopConfig.json`). Validate `state.json` on load with `importStateFromJson(raw, createDefaultAppState(), 'replace')`, backing up corrupted files to `state.json.corrupt.<timestamp>` before resetting.

- [ ] **Step 5: Run tests and typecheck** (`npm --workspace @kick-tracker/desktop test; npm --workspace @kick-tracker/desktop run typecheck`)
- [ ] **Step 6: Commit** (`git add .gitignore package.json package-lock.json packages/desktop; git commit -m "feat(desktop): scaffold workspace, config/IPC contracts, and atomic fileStore"`)

---

### Task 2: Ultra-Low-Resource Network Filter & Chat-Suppressing CSS

**Files:**
- Create: `packages/desktop/src/main/resourceFilter.ts`
- Test: `packages/desktop/test/resourceFilter.test.ts`

**Interfaces:**
- Consumes: `DesktopConfig` (Task 1)
- Produces:
  - `CHAT_SUPPRESSION_CSS: string`
  - `shouldBlockWorkerRequest(url: string, resourceType: string, config: DesktopConfig, isKickWindowVisible: boolean): boolean`
  - `installResourceFilter(session: Electron.Session, getState: () => { config: DesktopConfig; isKickWindowVisible: boolean }): void`

- [ ] **Step 1: Write failing tests in `packages/desktop/test/resourceFilter.test.ts`**

Include assertions pinning:
1. **Review Focus test:** When `!isKickWindowVisible && config.resourceSaverEnabled`:
   - Blocks `image`, `font`, `.png`/`.gif`/`.webp`/`.woff2` URLs, `7tv.app` / `betterttv.net` / `frankerfacez.com` / `google-analytics.com` / `sentry.io`.
   - Strictly ALLOWS Kick core HTML/JS/API/WSS (`https://kick.com/`, `https://kick.com/api/v2/...`, `wss://ws-us2.pusher.com/...`), HLS video manifests & segments (`https://stream.live-video.net/live/index.m3u8`, `https://playback.live-video.net/seg-1.ts`, `.m4s`, `.mp4`), and Cloudflare/CAPTCHA assets (`https://challenges.cloudflare.com/...`, `https://hcaptcha.com/...`, `https://www.google.com/recaptcha/...`), even if an auth URL contains an image/script resource.
2. **Review Focus test:** When `isKickWindowVisible === true` OR `config.resourceSaverEnabled === false`, `shouldBlockWorkerRequest` returns `false` for all URLs.
3. Invalid/malformed URLs fail open (`return false`, never throw).

- [ ] **Step 2: Run test to verify failure** (`npm --workspace @kick-tracker/desktop test`)
- [ ] **Step 3: Implement `resourceFilter.ts`**

Implement pure `shouldBlockWorkerRequest` (allowlist checked before block rules!) + `CHAT_SUPPRESSION_CSS` hiding chat/sidebar containers cleanly without hiding `<video>`, and `installResourceFilter` attaching `session.webRequest.onBeforeRequest`.

- [ ] **Step 4: Run tests and typecheck** (`npm --workspace @kick-tracker/desktop test; npm --workspace @kick-tracker/desktop run typecheck`)
- [ ] **Step 5: Commit** (`git add packages/desktop; git commit -m "feat(desktop): add ultra-low-resource request filter and chat suppression CSS"`)

---

### Task 3: Desktop Keeper Engine, 25-Min XP Stagnation Detector & Native Notification Deduplicator

**Files:**
- Create: `packages/desktop/src/main/notifier.ts`
- Create: `packages/desktop/src/main/desktopKeeper.ts`
- Test: `packages/desktop/test/desktopKeeper.test.ts`

**Interfaces:**
- Consumes: `AppState`, `ChannelLiveInfo`, `resolveTargetChannel`, `recordWatchHeartbeat`, `parseKickApiPayload`, `parseDomProfileSnapshot`, `parseDomRewardsModalSnapshot`, `upsertRewardUnpack`, `buildRewardDedupeKey`, `sanitizeDebugPayload`, `computeStreakTimers`, `appendXpSample`, `appendHealthLog`, `appendDebugCapture`, `importStateFromJson`, `createDefaultAppState` (`@kick-tracker/core`), `DesktopConfig`, `DesktopRuntimeStatus` (Task 1)
- Produces:
  - `DesktopKeeperActions` adapter (`navigateWorker`, `reloadWorker`, `setWorkerMuted`, `sendWorkerCommand`, `notify`)
  - `createDesktopNotifier(dataDir: string, sendNative: (title: string, body: string) => void)` (persisted `notifications.json` 200-entry/14-day TTL dedupe)
  - `DesktopKeeperEngine` class/factory (`createDesktopKeeperEngine`) managing:
    - `applyAction(...)`, `handleHeartbeat(...)`, `handleApiTap(...)`, `handleDomProfile(...)`, `handleDomRewards(...)`, `runPollCycle(liveMap, nowMs)`, `checkWatchdog(nowMs)`, `reconcileWorkerClosed()`, `getRuntimeStatus()`

- [ ] **Step 1: Write failing tests in `packages/desktop/test/desktopKeeper.test.ts`**

Pin:
1. Priority `#1` snap-back & offline fallback via `resolveTargetChannel` + `setWorkerMuted(true)` enforcement.
2. 45s stall -> `SOFT_PLAY_RECOVER` -> 15s later `reloadWorker` with exponential backoff (`30s -> 60s -> 120s -> 300s`, max 5 attempts), resetting `consecutiveReloads` after 30s of healthy playback.
3. `auth_blocked`: `isAuthOrChallengePage: true` sets `playbackState = 'auth_blocked'`, disables `autoClaimEnabled`, invokes zero reloads/navigations, and emits one deduplicated `Action Needed` notification.
4. Simultaneous `TAP_API_PAYLOAD` + `DOM_REWARDS_SNAPSHOT` within 60s produces 1 merged `RewardUnpackRecord`, and `mergeStreakUpdate` preserves post-reset `watchCaseCycleKey` rollover without carrying yesterday's minutes.
5. **Review Focus test (XP Stagnation Detector):** Continuous `playing` heartbeats for `>= 25` minutes with unchanged `level`/`totalXp`/`progressXp`/`percentToNextLevel` sets `xpStagnationWarning = true` and emits one deduplicated `XP Stagnation Warning` notification; advancing XP/percent clears `xpStagnationWarning = false` immediately.

- [ ] **Step 2: Run test to verify failure** (`npm --workspace @kick-tracker/desktop test`)
- [ ] **Step 3: Implement `notifier.ts` and `desktopKeeper.ts`**

Reuse all `@kick-tracker/core` functions directly (never copy-paste core math or parsers). Ensure `mergeProfileUpdate` preserves exact API XP fields against partial DOM snapshots, and `mergeStreakUpdate` resets prior-cycle `watchCaseProgressMinutes` via `computeStreakTimers` + `watchCaseCycleKey`.

- [ ] **Step 4: Run tests and typecheck** (`npm --workspace @kick-tracker/desktop test; npm --workspace @kick-tracker/desktop run typecheck`)
- [ ] **Step 5: Commit** (`git add packages/desktop; git commit -m "feat(desktop): add desktop keeper engine, XP stagnation detector, and notifier"`)

---

### Task 4: Electron Main Process, Hidden Kick Worker, Preload Bridges & Windows System Tray

**Files:**
- Create: `packages/desktop/resources/tray-icon.png` (valid `256x256` Kick `#0B0E0F`/`#53FC18` PNG icon so both Windows System Tray and `electron-builder` `.exe` icon conversion succeed without warnings)
- Create: `packages/desktop/src/preload/kickPreload.ts`
- Create: `packages/desktop/src/preload/dashboardPreload.ts`
- Create: `packages/desktop/src/main/kickWorker.ts`
- Create: `packages/desktop/src/main/tray.ts`
- Create: `packages/desktop/src/main/index.ts`
- Create: `packages/desktop/scripts/build.mjs`
- Create: `packages/desktop/index.html` (minimal shell for build check, fleshed out in Task 5)
- Create: `packages/desktop/src/renderer/main.tsx` (minimal shell for build check, fleshed out in Task 5)
- Test: `packages/desktop/test/kickWorker.test.ts`

**Interfaces:**
- Consumes: `DesktopFileStore` (Task 1), `installResourceFilter`, `CHAT_SUPPRESSION_CSS` (Task 2), `createDesktopKeeperEngine`, `createDesktopNotifier` (Task 3), `IPC_CHANNELS`, `DesktopConfig` (Task 1)
- Produces:
  - `buildKickWorkerWindowOptions(config: DesktopConfig, preloadPath: string): Electron.BrowserWindowConstructorOptions`
  - `enforceWorkerAudioAndFilterState(win: WorkerWindowLike, isVisible: boolean, allowPreviewUnmute: boolean): void`
  - `buildTrayTooltip(appState: AppState): string`
  - Complete Electron Main entry (`dist/main/index.cjs`), Preload scripts (`dist/preload/kickPreload.cjs`, `dist/preload/dashboardPreload.cjs`), and Tray integration.

- [ ] **Step 1: Write failing tests in `packages/desktop/test/kickWorker.test.ts`**

Pin:
1. `buildKickWorkerWindowOptions`: `'hidden'` sets `show: false, skipTaskbar: true, backgroundThrottling: false, partition: 'persist:kick', contextIsolation: true, nodeIntegration: false`; `'offscreen_1fps'` sets `offscreen: true, backgroundThrottling: false`; `'micro_window'` sets `width: 180, height: 110, show: true`.
2. **Review Focus test:** `enforceWorkerAudioAndFilterState` calls `setAudioMuted(true)` whenever `isVisible === false` (even if `allowPreviewUnmute` was `true` while previewing!), and only unmutes when `isVisible === true && allowPreviewUnmute === true`.
3. `buildTrayTooltip` formats `Kick Tracker • Lvl 63 (75%) • Watching #1 xqc` or `Stopped` / `Auth Needed` cleanly.

- [ ] **Step 2: Run test to verify failure** (`npm --workspace @kick-tracker/desktop test`)
- [ ] **Step 3: Implement `kickPreload.ts`, `dashboardPreload.ts`, `kickWorker.ts`, `tray.ts`, `index.ts`, and `scripts/build.mjs`**

- `kickPreload.ts`: installs the passive `fetch` wrapper in page main world via `webFrame.executeJavaScript` (stripping auth/cookie/CSRF/token/email/payment keys), attaches the throttled DOM observer (profile menu + rewards modal), 15s `<video>` heartbeat, 160p quality picker, and chat CSS injection when hidden + Resource Saver enabled, forwarding sanitized events via `ipcRenderer.send`.
- `dashboardPreload.ts`: exposes `window.kickDesktop` via `contextBridge` (`sandbox: true` safe).
- `index.ts`: single-instance lock, lazy on-demand Dashboard window (`close` destroys renderer & stays in tray), native Open/Save file dialogs for JSON/CSV sync, 60s poll + 60s watchdog timers, `app.getAppMetrics()` worker MB reporting.
- `scripts/build.mjs`: builds Vite renderer (`dist/renderer/index.html`) + esbuild/Vite CJS bundles for `main/index.cjs`, `preload/kickPreload.cjs`, `preload/dashboardPreload.cjs`.

- [ ] **Step 4: Run tests, typecheck, and build**

Run: `npm --workspace @kick-tracker/desktop test; npm --workspace @kick-tracker/desktop run typecheck; npm --workspace @kick-tracker/desktop run build`
Expected: PASS, `packages/desktop/dist/` contains `main/index.cjs`, `preload/kickPreload.cjs`, `preload/dashboardPreload.cjs`, and `renderer/index.html`.

- [ ] **Step 5: Commit** (`git add packages/desktop; git commit -m "feat(desktop): add hidden Kick worker, preloads, system tray, and main IPC"`)

---

### Task 5: On-Demand 4-Tab Desktop Dashboard UI

**Files:**
- Modify: `packages/desktop/index.html`
- Modify: `packages/desktop/src/renderer/main.tsx`
- Create: `packages/desktop/src/renderer/DashboardApp.tsx`
- Create: `packages/desktop/src/renderer/tabs/OverviewTab.tsx`
- Create: `packages/desktop/src/renderer/tabs/RewardsTab.tsx`
- Create: `packages/desktop/src/renderer/tabs/ChannelsTab.tsx`
- Create: `packages/desktop/src/renderer/tabs/SettingsTab.tsx`
- Test: `packages/desktop/test/dashboard.test.tsx`

**Interfaces:**
- Consumes: `@kick-tracker/core` analytics & CSV/JSON helpers, `KickDesktopApi`, `DesktopStateSnapshot`, `DesktopConfig` (Task 1)
- Produces: Complete 4-tab Kick-styled desktop Dashboard renderer + Background Worker status strip (`Show Kick Window`, `Worker Mode`, `Resource Saver`, worker MB badge, `xpStagnationWarning` & `auth_blocked` banners).

- [ ] **Step 1: Write failing tests in `packages/desktop/test/dashboard.test.tsx`**

Use `renderToStaticMarkup` (Node Vitest) to pin:
1. Top Background Worker bar renders active channel, muted background indicator, worker memory MB, `Show Kick Window`, `XP Stagnation Warning` banner (with 1-click switch suggestion) when `xpStagnationWarning: true`, and `Auth Needed` banner when `playbackState === 'auth_blocked'`.
2. Overview tab renders calibrated XP/hr, Multi-Level Planner (`projectMultiLevelEta`), and 14-day watch bar chart.
3. Rewards tab renders all 6 rarity tiers with 95% Wilson CI, dry streaks, and Add/Edit/Delete controls.
4. Channels tab renders Priority list + Worker Mode selector (`hidden`, `offscreen_1fps`, `micro_window`) + Resource Saver toggle + Health Log.
5. Settings tab renders default-off Auto-Claim warning (`Disabled by default`), `startMinimizedToTray`, `xpStagnationThresholdMinutes`, Debug Payload Inspector, and Extension JSON/CSV Import/Export controls.

- [ ] **Step 2: Run test to verify failure** (`npm --workspace @kick-tracker/desktop test`)
- [ ] **Step 3: Implement `DashboardApp.tsx`, all 4 tabs, `main.tsx`, and `index.html`**
- [ ] **Step 4: Run tests, typecheck, and build** (`npm --workspace @kick-tracker/desktop test; npm --workspace @kick-tracker/desktop run typecheck; npm --workspace @kick-tracker/desktop run build`)
- [ ] **Step 5: Commit** (`git add packages/desktop; git commit -m "feat(desktop): add on-demand 4-tab desktop analytics dashboard"`)

---

### Task 6: Windows Portable `.exe` Packaging & End-to-End Workspace Verification

**Files:**
- Create: `packages/desktop/electron-builder.yml`
- Modify: `package.json` (add root `"desktop": "npm --workspace @kick-tracker/desktop run dev"` and ensure `"test"` / `"typecheck"` cover `--workspaces`)
- Verify: `packages/desktop/release/Kick-Tracker-Portable.exe` (or unpacked Windows binary directory if code-signing/compression step hits environment limits — verify `electron-builder` exit code and output artifacts!)

**Interfaces:**
- Consumes: Built `packages/desktop/dist/` (Tasks 1–5)
- Produces: Windows portable `.exe` build pipeline + full green workspace verification.

- [ ] **Step 1: Create `packages/desktop/electron-builder.yml` and update root `package.json` scripts**

Configure `appId: "com.kicktracker.desktop"`, `productName: "Kick Tracker"`, `directories.output: "release"`, `files: ["dist/**/*", "resources/**/*", "package.json"]`, `win: { target: ["portable"], icon: "resources/tray-icon.png" }`, `portable: { artifactName: "Kick-Tracker-Portable.exe" }`.

- [ ] **Step 2: Run full workspace checks and portable `.exe` build**

Run:
`npm --workspace @kick-tracker/core run build; if ($LASTEXITCODE -eq 0) { npm run typecheck }; if ($LASTEXITCODE -eq 0) { npm test }; if ($LASTEXITCODE -eq 0) { npm --workspace @kick-tracker/extension run build }; if ($LASTEXITCODE -eq 0) { npm --workspace @kick-tracker/desktop run dist:win }`

Verify:
- Zero TypeScript errors across `@kick-tracker/core`, `@kick-tracker/extension`, and `@kick-tracker/desktop`.
- All Vitest suites pass across all 3 packages.
- `packages/desktop/release/Kick-Tracker-Portable.exe` exists on disk.

- [ ] **Step 3: Commit** (`git add package.json packages/desktop/electron-builder.yml; git commit -m "chore(desktop): add Windows portable exe packaging and workspace scripts"`)
