# Kick Watch-Time, Level & Rewards Tracker — Design Specification (Sub-Project 2: Standalone Windows Desktop App)

**Date:** 2026-11-28
**Status:** Draft for User Review
**Scope:** Sub-project 2 (`packages/desktop` consuming `@kick-tracker/core`)

---

## 1. Overview & Goals

### 1.1 Problem & Purpose
While the Chromium extension (`@kick-tracker/extension`, Sub-Project 1) tracks progression and manages playback inside the user's browser, running a dedicated desktop companion gives users a truly quiet, low-overhead, always-available Kick watch-time engine independent of browser windows.

Sub-Project 2 (`@kick-tracker/desktop`) delivers a standalone Windows Electron application designed specifically for:
1. **Silent Background Playback:** Plays Kick streams in a hidden background Chromium worker (`show: false`) with **zero audio sent to headphones** (`webContents.setAudioMuted(true)`) and **no visible video player** on screen.
2. **Minimum CPU, RAM & Bandwidth:** Forces lowest available stream resolution (**160p**), blocks cosmetic images/GIFs/emotes/fonts/third-party trackers in background mode, collapses chat DOM layout, and destroys the Dashboard renderer window whenever minimized to the Windows System Tray.
3. **Full Feature Parity with Shared Core:** Directly imports `@kick-tracker/core` (`packages/core`) so XP rate calibration, next/multi-level ETA planning, 6-tier reward drop odds (95% Wilson CI), streak/3-hour watch-case timers, priority-channel snap-back, stall recovery, and `schemaVersion: 1` JSON/CSV import/export behave identically to the Chrome extension.

### 1.2 Platform & Safety Boundaries
- **Real Authenticated Session Only:** Uses a persistent Electron Chromium session (`partition: 'persist:kick'`) where the user logs in once manually via the *Show Kick Window* toggle. Never spoofs views, never fabricates API heartbeats, and never exports/replays session cookies.
- **No Auth / Cloudflare / CAPTCHA Bypass:** If Kick lands on a login screen, Cloudflare Turnstile challenge, or CAPTCHA, `desktopKeeper` immediately halts navigation and reloads (`playbackState = 'auth_blocked'`), disables `autoClaimEnabled`, and raises a native Windows notification asking the user to click *Show Kick Window* and resolve it manually.
- **Opt-In Auto-Claim Default-Off:** `keeperConfig.autoClaimEnabled` defaults to `false` and obeys the same strict 1-attempt-per-cycle and immediate-abort safety rules as Sub-Project 1.

---

## 2. Directory Layout & Module Boundaries (`packages/desktop`)

```text
packages/desktop/
├── package.json                        # @kick-tracker/desktop (Electron, Vite, React, Vitest, electron-builder)
├── tsconfig.json
├── vite.config.ts                      # Renderer + Main/Preload bundling config
├── vitest.config.ts
├── electron-builder.yml                # Windows portable .exe packaging config
├── index.html                          # On-demand Dashboard HTML entry
├── resources/
│   └── tray-icon.png                   # Kick neon-green tray/app icon
├── src/
│   ├── shared/
│   │   ├── desktopConfig.ts            # DesktopConfig types, defaults, & validation
│   │   └── ipc.ts                      # Typed Electron IPC channel names & request/response contracts
│   ├── main/
│   │   ├── index.ts                    # Single-instance lock, Electron lifecycle, IPC registration
│   │   ├── fileStore.ts                # Atomic %APPDATA%\KickTracker\{state,desktopConfig}.json persistence
│   │   ├── kickWorker.ts               # Hidden Kick BrowserWindow, persist:kick session, mute & modes
│   │   ├── resourceFilter.ts           # Low-resource webRequest filter & chat-collapsing CSS
│   │   ├── desktopKeeper.ts            # Priority snap-back, stall backoff, XP stagnation detector
│   │   ├── tray.ts                     # Windows System Tray icon, live tooltip, & context menu
│   │   └── notifier.ts                 # Native Windows Notification dispatcher with cycle dedupe
│   ├── preload/
│   │   ├── kickPreload.ts              # Sanitized MAIN-world fetch tap + DOM observer + 15s video heartbeat + 160p
│   │   └── dashboardPreload.ts         # Sandbox-safe contextBridge API for Dashboard renderer
│   └── renderer/
│       ├── main.tsx
│       ├── DashboardApp.tsx            # 4-tab shell + Background Worker status strip
│       └── tabs/
│           ├── OverviewTab.tsx         # Live ETA, XP/hr, Multi-Level Planner, 14-day watch chart
│           ├── RewardsTab.tsx          # 6-tier Wilson odds, dry streaks, bonus saved, Add/Edit/Delete log
│           ├── ChannelsTab.tsx         # Priority list, fallback, worker mode, channel leaderboard, health log
│           └── SettingsTab.tsx         # Notifications, resource saver, auto-claim, debug inspector, JSON/CSV sync
└── test/
    ├── fileStore.test.ts
    ├── resourceFilter.test.ts
    ├── desktopKeeper.test.ts
    └── dashboard.test.tsx
```

### Boundary Rules
1. All domain math, state schemas, parsers, and portability functions live strictly in `@kick-tracker/core` — `packages/desktop` must never duplicate XP calibration, ETA calculation, Wilson CI math, priority resolution, or Kick payload parsing.
2. `src/main/desktopKeeper.ts` and `src/main/resourceFilter.ts` encapsulate pure Electron-independent decision logic behind thin adapter interfaces so every state transition and URL filter rule runs fast in Node Vitest without launching GUI windows.

---

## 3. Ultra-Low-Resource Background Kick Worker (`kickWorker.ts` & `resourceFilter.ts`)

### 3.1 Single Instance, Session & Audio Silence
- **Single-Instance Lock:** `app.requestSingleInstanceLock()`. Launching a second instance focuses (or opens) the on-demand Dashboard window rather than spawning duplicate background players.
- **Persistent Login Session:** Kick Worker uses `partition: 'persist:kick'`. Cookies and local storage persist across app restarts so the user signs in once.
- **Zero Headphone Audio:** `kickWorker.ts` enforces `workerWindow.webContents.setAudioMuted(true)` whenever the Kick window is hidden (and keeps it muted by default even when shown unless the user explicitly clicks *Unmute Preview*). Kick's internal `<video>` player stays unmuted so Kick's watch-time tracker continues counting.

### 3.2 Worker Modes (`DesktopConfig.workerMode`)
Three configurable modes balance minimum resource usage against Kick's focus/visibility heuristics:
1. **`hidden` (Default):** `BrowserWindow({ show: false, skipTaskbar: true, width: 640, height: 360, webPreferences: { backgroundThrottling: false, partition: 'persist:kick', contextIsolation: true, nodeIntegration: false, sandbox: false } })`. Zero visible player, zero taskbar clutter.
2. **`offscreen_1fps`:** `webPreferences: { offscreen: true, backgroundThrottling: false, ... }` with `workerWindow.webContents.setFrameRate(1)` and a no-op `paint` handler — keeps Chromium rendering active offscreen at 1 frame/sec with minimal GPU/CPU cost.
3. **`micro_window`:** Optional 1-click fallback (`180x110` compact frameless unminimized corner window) for maximum compatibility if Kick ever enforces visible-viewport checks.

### 3.3 Resource-Saver Filter (`resourceFilter.ts`)
When `desktopConfig.resourceSaverEnabled === true` AND the Kick window is **not** currently shown for user interaction (`!isKickWindowVisible`):
- **Network Request Filter (`session.webRequest.onBeforeRequest`):**
  - **Strictly Allowlisted (Never Blocked):**
    - Kick core domains (`kick.com`, `*.kick.com`) for HTML, JS, CSS, API, and WebSocket (`wss://`) traffic.
    - Kick real-time sockets (`pusher.com`, `*.pusher.com`).
    - Auth & anti-bot challenge domains (`challenges.cloudflare.com`, `*.cloudflare.com`, `hcaptcha.com`, `*.hcaptcha.com`, `recaptcha.net`, `*.gstatic.com`).
    - HLS media stream manifests & segments (`.m3u8`, `.ts`, `.m4s`, `.mp4`, `.aac`, `.vtt` or known video/playback CDN hosts such as `live-video.net`, `playback.live-video.net`, `ivs.rocks`).
  - **Blocked to Save Bandwidth/RAM/CPU:**
    - `resourceType === 'image'` or `'font'` (avatars, thumbnails, animated emotes, badges, custom web fonts).
    - Known third-party analytics/telemetry/ad/chat-emote CDNs (`7tv.app`, `betterttv.net`, `frankerfacez.com`, `google-analytics.com`, `googletagmanager.com`, `sentry.io`, `doubleclick.net`, `scorecardresearch.com`).
    - Cosmetic image/font URL extensions (`.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.svg`, `.ico`, `.woff`, `.woff2`, `.ttf`).
- **Chat & Chrome DOM Suppression:** When hidden with Resource Saver enabled, `kickPreload.ts` injects a lightweight stylesheet (`display: none !important` on chat panel, recommendations, and sidebars) so Chromium skips laying out and painting high-frequency live chat messages.
- **Automatic Unblock When Shown:** Clicking **Show Kick Window** immediately flips `isKickWindowVisible = true`, pauses cosmetic request blocking and chat-hiding CSS, and reloads cleanly if needed so login, stream preview, and verification prompts render normally.

---

## 4. Atomic Local Storage & Extension Sync (`fileStore.ts`)

### 4.1 Persisted Files (`%APPDATA%\KickTracker\`)
- **`state.json`:** Canonical `@kick-tracker/core` `AppState` (`CURRENT_SCHEMA_VERSION = 1`), completely schema-identical to the Chrome extension's JSON backup.
- **`desktopConfig.json`:** Desktop-specific configuration:
  ```ts
  export type DesktopWorkerMode = 'hidden' | 'offscreen_1fps' | 'micro_window';

  export interface DesktopConfig {
    workerMode: DesktopWorkerMode;        // default 'hidden'
    resourceSaverEnabled: boolean;        // default true
    startMinimizedToTray: boolean;        // default false
    xpStagnationThresholdMinutes: number; // default 25
  }
  ```
- **`notifications.json`:** Persisted notification deduplication ledger (matching Sub-Project 1's 200-entry / 14-day TTL pruning).

### 4.2 Atomic Persistence & Portability
- Writes go through a serialized promise queue (`state.json.tmp` written and flushed, then `fs.rename` onto `state.json`) to eliminate partial-write corruption.
- On startup, `fileStore` validates `state.json` via `@kick-tracker/core`'s `importStateFromJson(..., 'replace')`. If corrupted, it renames the damaged file to `state.json.corrupt.<timestamp>` and initializes `createDefaultAppState()` cleanly.
- **Extension Sync:** Settings tab exposes **Export Full JSON**, **Import JSON (`Merge` / `Replace`)**, **Export Rewards CSV**, and **Export Channels CSV** using Electron native file dialogs and `@kick-tracker/core`'s `exportStateToJson`, `importStateFromJson`, `exportRewardsToCsv`, and `exportChannelsToCsv`.

---

## 5. Desktop Keeper Engine, XP Stagnation Detector & Notifications

### 5.1 Shared Core Reuse (`desktopKeeper.ts`)
- Reuses `@kick-tracker/core` directly for:
  - Priority selection, `#1` instant snap-back, and fallback resolution (`resolveTargetChannel`).
  - Capped (`<= 30s`) active watch crediting & session tracking (`recordWatchHeartbeat`).
  - API & DOM capture parsing + 2-minute unpack deduplication (`parseKickApiPayload`, `parseDomProfileSnapshot`, `parseDomRewardsModalSnapshot`, `upsertRewardUnpack`).
  - Daily reset rollover & 3-hour case countdown (`computeStreakTimers`) and XP rate calibration (`calibrateXpRate`).
- Polls configured `priorityChannels` and `fallbackChannels` every `pollIntervalSeconds` (default `60s`) via Main-process `fetch` with `8,000ms` timeout, plus reacts immediately to passive live-status payloads captured in `kickPreload.ts`.
- Runs the same 15s `<video>` heartbeat, 45s stall → soft `video.play()` recovery → exponential reload backoff (`30s → 60s → 120s → 300s`, max 5 attempts), and strict `auth_blocked` halt.

### 5.2 XP Stagnation Detector
To protect against Kick changing its background-tab focus enforcement:
- `desktopKeeper` tracks `playingSinceMs` and `lastObservedXpMarker` (`${level}:${totalXp ?? ''}:${progressXp ?? ''}:${percentToNextLevel ?? ''}`) whenever `playbackState === 'playing'` and `keeperConfig.enabled === true`.
- If `playbackState === 'playing'` continuously for `>= desktopConfig.xpStagnationThresholdMinutes` (default `25` minutes) without any change in XP or level percentage (and an initial XP marker was observed, or 25m elapsed after baseline check):
  - Sets `xpStagnationWarning = true` in live desktop status.
  - Emits one deduplicated `XP Stagnation Warning` notification advising the user to switch `workerMode` (e.g. `offscreen_1fps` or `micro_window`) or inspect the Kick window via *Show Kick Window*.
- Clears `xpStagnationWarning = false` immediately on the next XP/level increase or when Keeper stops.

### 5.3 Native Windows Notifications (`notifier.ts`)
Uses Electron `Notification` with persisted cycle/episode deduplication for:
- **Streak Saver:** Within `streakWarningHoursBeforeReset` (default `2h`) of daily reset while unclaimed.
- **3-Hour Case Ready:** Once per cycle when `watchCaseProgressMinutes >= watchCaseTargetMinutes` and unclaimed.
- **Priority #1 Live:** When Keeper switches back to `priorityChannels[0]` (`priority_snapback`).
- **XP Stagnation Warning:** Once per stagnation episode if hidden playback produces 0 XP movement for 25+ minutes.
- **Action Needed:** Immediately on `auth_blocked` or after 5 failed reload attempts.

---

## 6. Windows System Tray & On-Demand Dashboard (`tray.ts` & `renderer/`)

### 6.1 Windows System Tray
- Persistent tray icon (`resources/tray-icon.png`) created on startup.
- Hover tooltip updates automatically on state changes:
  `Kick Tracker • Lvl 63 (75%) • ~10h 12m • Watching #1 xqc` (or `Stopped` / `Auth Needed`).
- Context menu items:
  - `Start Background Player` / `Stop Background Player`
  - `Open Dashboard` (left-click on tray icon also opens/focuses Dashboard)
  - `Show Kick Window` / `Hide Kick Window` (for one-time login or manual verification)
  - `Resource Saver (ON/OFF)` checkbox
  - `Worker Mode` submenu (`Hidden (Lowest CPU)`, `Offscreen 1-FPS`, `Micro-Window (180x110)`)
  - `Audio: Muted in Background` (disabled status indicator when hidden; switches to `Mute / Unmute Preview` only while Kick Window is shown, and automatically re-mutes on hide)
  - `Quit Kick Tracker` (stops worker & exits app cleanly)

### 6.2 On-Demand Dashboard Window (`renderer/`)
- Opened on launch (unless `startMinimizedToTray: true`) and lazily recreated whenever opened from Tray.
- Closing the Dashboard window (`X`) **destroys** the `BrowserWindow` (when Keeper is enabled or tray is active) so Dashboard React/DOM memory drops to `0` in the background while the silent Kick Worker keeps running.
- Kick dark `#0B0E0F` + `#14171A` + `#53FC18` UI with:
  - **Top Background Worker Bar:** Shows live Keeper state (`Playing #1 xqc` / `Fallback` / `Stopped` / `Auth Blocked`), current Worker Mode, Resource Saver badge, live worker memory footprint (MB via `app.getAppMetrics()`), `Start/Stop`, and `Show Kick Window` button, plus an inline alert banner when `xpStagnationWarning` or `auth_blocked` is active.
  - **4 Tabs:**
    1. **Overview & Level Planner:** Live ETA, calibrated XP/hr, Multi-Level Target Calculator (`1–24h/day` slider + Pure vs Bonus-Adjusted ETA), 14-day watch-time SVG bar chart.
    2. **Rewards & Drop Odds:** Case filters, 6-tier rarity distribution bars with 95% Wilson CI, bonus watch-time saved, dry streaks, and searchable Add/Edit/Delete unpack log.
    3. **Channels & Background Player:** Ranked priority channel list (`#1`, `#2`, `#3`...), fallback modes, Worker Mode & Resource Saver controls, per-channel watch-time leaderboard + CSV export, and live Keeper Health Log.
    4. **Settings & Extension Sync:** Windows notification toggles, reset hour, opt-in Auto-Claim toggle (OFF by default with explicit warning), Debug Payload Inspector, `startMinimizedToTray` & `xpStagnationThresholdMinutes` settings, and JSON/CSV Import/Export for 1-click sync with the Chrome Extension.

---

## 7. Security, Launch, Packaging & Testing Plan

### 7.1 Electron Security Model
- **Dashboard Window:** `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`, exposing only typed IPC methods in `dashboardPreload.ts` via `contextBridge.exposeInMainWorld('kickDesktop', ...)`.
- **Kick Worker Window:** `contextIsolation: true`, `nodeIntegration: false`, `webSecurity: true`, `allowRunningInsecureContent: false`. `kickPreload.ts` installs the passive `fetch` wrapper (using `webFrame.executeJavaScript` in main world cleanly with the same sensitive-key stripping as Sub-Project 1), attaches the throttled `MutationObserver` & 15s `<video>` heartbeat, and forwards only typed allowlisted IPC messages to Main.
- **External Links:** Any `target="_blank"` or external URL navigation outside `kick.com` / auth challenge domains is denied or opened in the user's default OS browser (`shell.openExternal`) only from Dashboard links.

### 7.2 Launch & Windows Portable Packaging
- **Workspace Launch:** Root `package.json` adds `"desktop": "npm --workspace @kick-tracker/desktop run dev"`.
- **Portable Windows `.exe`:** `electron-builder` (`electron-builder.yml`) builds `packages/desktop/release/Kick-Tracker-Portable.exe` (`win.target: portable`, `npm --workspace @kick-tracker/desktop run dist:win`). `packages/desktop/release/` is excluded in root `.gitignore`.

### 7.3 Automated Verification & Test Plan (`packages/desktop/test/`)
1. **`fileStore.test.ts`:** Atomic temp-write + rename persistence, sequential concurrent mutation safety, corrupted `state.json` backup + recovery, and 100% round-trip compatibility importing an `AppState` JSON exported by `@kick-tracker/extension`.
2. **`resourceFilter.test.ts`:** Verifies `shouldBlockWorkerRequest(url, resourceType, config, isKickWindowVisible)`:
   - Blocks `image`, `font`, analytics/emote CDNs, and `.png`/`.gif`/`.woff2` when hidden + `resourceSaverEnabled: true`.
   - Strictly allows Kick core HTML/JS/CSS/API/WebSockets, HLS `.m3u8`/`.ts`/`.m4s` streams, and Cloudflare Turnstile/hCaptcha/reCAPTCHA auth assets.
   - Allows all requests whenever `isKickWindowVisible === true` or `resourceSaverEnabled === false`.
3. **`desktopKeeper.test.ts`:** Tests `#1` priority snap-back, 45s stall → soft play recovery → exponential backoff reload (`30s → 60s → 120s → 300s`, max 5), `auth_blocked` halt + auto-claim disable, API+DOM reward merge, and **25-minute XP stagnation detection** (fires once after 25m of `playing` with unchanged XP, clears immediately when XP advances).
4. **`dashboard.test.tsx`:** Node SSR `renderToStaticMarkup` checks across all 4 tabs, Background Worker status bar (hidden mode + muted badge + memory MB), XP stagnation alert banner, `auth_blocked` banner, and default-off Auto-Claim warning.
5. **Build & Typecheck:** `npm --workspaces run typecheck; npm --workspaces test; npm --workspace @kick-tracker/desktop run build` (plus packaging verification if Wine/Windows Electron binaries download cleanly in `dist:win`).
