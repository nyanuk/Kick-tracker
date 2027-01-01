# Kicker — notes for Claude

Kick.com watch-time / drops tracker: a Windows Electron desktop app plus a
Chrome MV3 companion extension. npm workspaces monorepo.

## Layout
- `packages/core` — shared logic (`@kick-tracker/core`): drop planner (EDF /
  Moore-Hodgson), parsers, storage schema, XP/ETA math.
- `packages/desktop` — Electron 45 + React 19 app, built with Vite
  (`scripts/build.mjs`), packaged with electron-builder NSIS (`electron-builder.yml`).
  - `src/main` — main process: `desktopKeeper.ts` (engine/actions), `kickWorker.ts`
    (hidden Kick player), `browserAuthBridge.ts` (localhost sign-in bridge),
    `defaultBrowser.ts`, `tray.ts`, `index.ts` (windows, IPC, snapshot coalescing).
  - `src/renderer` — `DashboardApp.tsx`, `tabs/` (Overview, Drops, Rewards,
    Channels, Settings), `components/` (CommandPalette, ToastStack,
    CollapsibleSection, BrowserSignIn).
  - Chat: `src/main/liveChat.ts` (Kick Centrifugo socket, history fallback),
    `src/main/sevenTv.ts`, `src/shared/chat.ts` (state, parsing), `src/renderer/chat/`.
    Chat is pushed on its own IPC channel, not in snapshots.
  - `src/renderer/navigation.ts` — top menu groups and the pages under them.
  - `src/shared/ipc.ts` — IPC channels, snapshot and action types.
  - `index.html` — all app CSS (`kd-*` classes) lives here.
- `packages/extension` — Chrome MV3 extension (needed for Google/Apple sign-in and
  watch-time crediting; Chrome cookie encryption blocks reading cookies directly).

## Commands (run from repo root)
- `npm run typecheck` · `npm test` (vitest) · `npm run build`
- `release-win.cmd` — full release: typecheck, test, build, package to
  `packages/desktop/release/<version>/Kick-Tracker-Setup.exe`, optional git
  commit + tag, then offers to run the installer.
- Version lives in root `package.json`, `packages/desktop/package.json`,
  `packages/extension/manifest.json`, and `CHANGELOG.md` — bump all together.

## Machine facts
- Repo: `D:\Kick extension`. Installed app: under `E:\kicktracker`
  (per-user NSIS install; installer upgrades in place).
- User data: `%APPDATA%\KickTracker` (`state.json`, `desktopConfig.json`).
- Windows, Czech locale. User's browser: Brave, no longer Opera GX (extension
  loaded unpacked — click Reload in `brave://extensions` after extension changes).

## Conventions and gotchas
- The app was called Kick Tracker up to v0.14.0. These keep the old name on
  purpose: `appId`, `app.setName('KickTracker')` (data folder), storage keys,
  `@kick-tracker/*` packages, and `Kick-Tracker-Setup.exe` (older installs look
  for exactly that file when updating). Kick Tracker Remote is a separate app.
- Files use CRLF line endings; keep them (`.gitattributes` has `* text=auto`).
- Another agent (Antigravity) edits this repo too. Re-read a file right before
  editing it, never overwrite changes you didn't make, and if both changed the
  same thing, ask which version to keep.
- Don't force-close or relaunch the app blindly: Kicker is single-instance,
  so a stuck copy makes every new launch just focus a blank window. Check for a
  running `Kicker.exe` (or the older `Kick Tracker.exe`) first.
- `.asar` files are misreported (0 bytes) by Electron-based file tools; check them
  with a real shell (`dir`, `npx asar list`).
- Packaging can fail with EBUSY on files in `release\`; the script builds into a
  fresh `release\<version>` folder to avoid this. Leftover locked folders go away
  after a reboot.
- Commit after each finished task, with a short clear message.

## How to reply to the user
- No explanations or background. Only what to do and how, as short numbered steps.
