# Changelog

All notable changes to Kicker (formerly Kick Tracker) are documented here.

## [Unreleased]

## [0.21.0] - 2027-01-02

### Added
- Raids show up in chat, with who raided and how many viewers came along.

## [0.20.0] - 2027-01-02

### Changed
- New versions show up within 15 minutes, or when you open the window, instead of every 6 hours.
- The update slides in along the top of the app. Later keeps an Update button next to Start farming.

### Fixed
- Update checks no longer depend on GitHub's hourly limit.

## [0.19.0] - 2027-01-02

### Added
- The pinned message at the top of chat, which can be opened up or hidden.
- Channel point rewards: see your points and claim rewards from under the chat box.
- Claimed rewards, bans and timeouts show up in chat.
- Replies show the message they answer.
- Links in chat can be clicked.

## [0.18.0] - 2027-01-02

### Added
- Tab fills in names and emotes in chat. Suggestions open after an @ or a colon; press Tab again for the next one.
- A Chatters list that remembers who wrote in each channel, to search for a name and ping it.
- Right-click a message to reply, copy the message, or copy it with the time and name.
- Chat can be folded away to the side, with the arrow in its corner or C.
- Messages that mention you or answer you are highlighted.
- Channel details under the stream: about text, followers, links, the streamer's own cards, and how long they have been live.

## [0.17.2] - 2027-01-02

### Added
- A progress bar that fills while an update downloads, with the size so far.

## [0.17.1] - 2027-01-02

### Fixed
- Update checks keep working when GitHub's hourly limit for your internet address is used up (HTTP 403).

## [0.17.0] - 2027-01-02

### Added
- Updates install by themselves, without the setup window: when you quit, or after 5 minutes away with nothing farming or playing. Each download is checked against GitHub first. Switch it off in Settings, About.
- A Restart to update button for installing right away.

## [0.16.2] - 2027-01-02

### Fixed
- The app looks for updates by itself, when it opens and every 6 hours, without a GitHub token.

## [0.16.1] - 2027-01-02

### Added
- Channel pictures in the channel list, and names shown at every window size.
- Point at a channel to see a live picture of its stream, the title, category and viewers.
- Player controls over the stream: play, stop, volume slider, jump to live, settings (quality, low latency, reload), pop out, theatre and fullscreen. Keys: Space, M, T, F and the up and down arrows.

### Fixed
- The taskbar could show a blank page instead of the Kicker icon after the rename.
- A stream opened after the app started ignored the saved volume.

## [0.16.0] - 2027-01-02

### Added
- **Live chat.** The Watch page is now connected to Kick's live chat, so messages arrive as they are sent instead of every few seconds. If the connection drops it falls back to reading history until it is back.
- **Name colours and badges** as set on Kick: level, subscriber (with the channel's own artwork), moderator, VIP, gifter and event badges. Colours too dark to read are lightened.
- **7TV:** channel and global emotes, animated and zero-width ones included, plus the name paints and badges chatters have set.
- Messages removed by a moderator are greyed out, and replies show who they answer.

- **Watch, Mod, Stream:** pick what you do on Kick in the setup guide (one or several) and change it later in Settings. Mod and Stream turn on the mod tools below, in channels where your account is a mod or the owner.
- **Mod buttons** on every chat message: delete, timeout with your own lengths, and ban, with Undo.
- **User card:** click a name to see when they joined, followed and subscribed, whether they are banned, and their recent messages.
- **Chat modes:** slow, followers only, subscribers only and emotes only.
- **Slash commands:** `/timeout`, `/ban`, `/unban`, `/user`, `/slow`, `/followers`, `/subs`, `/emotes` and `/clear`.
- **Mod log** of what every moderator does while the chat is open. Kick does not say who deleted a message or changed a mode.

### Changed
- **New look.** Calmer dark greys, with Kick green kept for what is live, selected or farming. One main button per page, plain labels instead of pills, and one set of line icons.
- **Watch time as a play bar.** Levels, cases and drops all show progress the same way, like the bar under a stream.
- **Plainer wording** across every page, for example "Drops plan" and "How often each rarity drops".
- Pages use more of the window, the menu no longer shifts between pages, and glows and looping animations are gone.
- **New main screen,** laid out like kick.com: channels on the left, the stream in the middle, chat on the right.
- The big header is now one slim top menu: Watch, Drops, Levels, Channels, Twitch and Settings, with the other pages sorted under them. Accounts and player status moved into Menu.

## [0.15.0] - 2027-01-02

### Changed
- **Renamed to Kicker.** New name in the app, tray, shortcuts, installer and browser extension. Settings, sign-ins and history carry over, and existing installs still update in place. The installer file is still `Kick-Tracker-Setup.exe`, because older versions look for that name when updating.

### Fixed
- The Watch page jumped back every couple of seconds while chat was open, because following the newest message scrolled the whole page. Only the chat box scrolls now, and it stays put while you read back.
- Chat on the Watch page was refreshed almost non-stop instead of every 2 seconds.
- The default browser was not recognised on newer Windows 11 builds, which store the choice in a different place, so sign-in showed a generic "Browser" label and setup address.

## [0.14.0] - 2027-01-01

### Added
- **First-run setup guide.** Nine steps walking a new install through signing in, the browser extension, channels to farm, Auto-Drops, claiming, Auto-Chat and running unattended. It reads the live state, so it opens at your first gap instead of page one, and it never greets an existing install. Reopen it from Settings -> About, or Ctrl+K.

### Fixed
- **Could not pick a stream.** Browse listed categories as collapsed accordions that did not open, so the channels under them were unreachable. Every live channel is now listed under its category straight away.
- Watch opened on the Chat panel, which says to pick a channel but offers no way to pick one. With nothing playing it opens on the channel list instead.
- The page jumped back to the top on every tab switch.

### Changed
- `release-win.cmd` can publish the tagged release to GitHub with the installer attached. The app already knew how to check GitHub and download an update — nothing was ever published for it to find, which is why every version meant running the installer by hand.

## [0.13.4] - 2027-01-01

### Fixed
- Chat read newest-first. Kick returns history in that order; it is now sorted oldest-first, so it reads top to bottom.

## [0.13.3] - 2027-01-01

### Removed
- **Live Focus.** The full-screen session view, its header button, the buttons on Overview and Twitch, and its command-palette entry are gone. The app always opens on the dashboard now. Its CSS is still in index.html, unused.

## [0.13.2] - 2027-01-01

### Changed
- Chat draws emotes as pictures. Kick sends them inline as `[emote:123:name]`, which filled the panel with tag text.

## [0.13.1] - 2027-01-01

### Fixed
- **Chat now works.** It was written against Kick's Pusher socket, which Kick has since retired — the app key is rejected outright. Chat reads the same history API the auto-chat feature already uses, polled every two seconds while the panel is open.

### Changed
- The player remembers your volume and whether you muted it.
- **Low latency** is a switch in the player bar: on, the player chases the live edge and may rebuffer; off, it keeps four seconds of buffer.
- **Live now** is gone as its own tab. The side rail is Chat and Browse, and the channel search and live list moved into Browse.

## [0.13.0] - 2027-01-01

### Added
- **Live chat** on the Watch page, straight off Kick's chat socket, with a box to send messages as the signed-in account.
- **Theatre mode**: the player takes the window and chat stays beside it. The choice is remembered, as is which side panel you had open.
- **Browse** panel: live channels folded under their category, busiest first.

### Changed
- **Latency cut from about six seconds to about two.** Kick's IVS stream is not low-latency HLS at all — no partial segments — so hls.js could only ever play the last finished 4.2s segment, which is already a second and a half old. It does publish : the segment being encoded right now. The player rewrites those into real segments, which moves the live edge into the present.
- **Jump to live snaps instead of fast-forwarding.** It seeks to the end of the buffer rather than nudging hls.js' sync target, and resets playback speed. Automatic catch-up after a stall is down from 1.5x to 1.1x, slow enough not to hear.
- The seconds-behind readout now measures the frame on screen against the wall clock, from the stream's own timestamps, instead of the distance to the end of the playlist.

## [0.12.0] - 2027-01-01

### Added
- **Watch Kick inside the app:** a new **Watch** page, now the first thing the app opens on. It pulls the channel's Amazon IVS playlist straight from the CDN instead of loading kick.com, so latency is roughly 2-4s against about 10s in a browser tab. Live channel list down the side, channel search, quality picker, volume, jump-to-live, a seconds-behind readout, fullscreen and pop-out (picture-in-picture).
- Kick folder shortcuts shifted by one: Watch is Alt+1, Overview Alt+2, Drops Alt+3.

## [0.11.0] - 2027-01-01

### Added
- **Sign in through Brave:** Brave joins Edge as a browser you can sign a Kick or Twitch account in with, even when it is not your default. The app finds brave.exe itself, and the extension setup guide copies `brave://extensions`. StreamAlly badge pages and the alert popup open in Brave too.

## [0.10.3] - 2026-12-28

### Fixed
- The badge alert popup now fits its text, so long messages and the buttons are no longer cut off.

## [0.10.2] - 2026-12-28

### Added
- **Pulsing on-top badge alert:** when a StreamAlly badge opens, a small window pops up in the bottom-right corner above every app (full-screen too), pulses green, plays a short chime and has **Open in Opera** / **Open in Edge** buttons. It works even when Windows Do Not Disturb hides normal banners. Try it with **Test alert** on the StreamAlly card.

## [0.10.1] - 2026-12-28

### Fixed
- **StreamAlly alerts when the site is overloaded:** if the badge list fails while Haiset is live (usually right when a badge opens), the app alerts you to check the page and retries every minute.
- **Backup check on the badge page:** the app also reads the claim card in the page's corner (**VYZVEDNOUT ODZNAK**) every 30 seconds and alerts when it appears.

## [0.10.0] - 2026-12-28

### Changed
- **A Twitch account for each Kick account (built with Claude Code):** every Kick account now has its own Twitch sign-in, player, drops and Channel Points, just like Kick. Pick the account at the top, then sign in to Twitch. The first account keeps the Twitch session it already had.
- **StreamAlly badges now alert instead of claiming:** StreamAlly blocks automated tools, so the app no longer calls its API. While Haiset is live it keeps the public badge page open in the background and sends a Windows alert when a badge opens, with its closing time. Claim it yourself with **Open in Opera** / **Open in Edge** on Badge Radar.

## [0.9.1] - 2026-12-28

### Added
- **Twitch sign-in through your browser (built with Claude Code):** Twitch now signs in like Kick. **Sign in with <your browser>** or **Sign in with Edge** opens twitch.tv, and the Kick Tracker extension hands the Twitch session to the app, so Google sign-in, passkeys and 2FA work. **Sign in inside app** stays as a fallback. Reload the extension in each browser after updating.

## [0.9.0] - 2026-12-28

### Added
- **StreamAlly badges (built with Claude Code):** Haiset's Hardcore Challenge badges on StreamAlly open for about 15 minutes when a goal is reached. The app now checks StreamAlly every 2 minutes while Haiset is live (every 10 minutes otherwise) and claims an open badge for every Kick account that is signed in to StreamAlly. **Badge Radar → StreamAlly badges** shows each account's sign-in, with a **Sign in to StreamAlly** button, plus open badges and recent claims. You get a Windows notification for each claim, or a warning if an account still needs to sign in. Never buys anything.
- **Sign in with Edge (built with Claude Code):** the Kick sign-in now offers **Sign in with Edge** next to your default browser, for a second account that is signed in to Kick in Microsoft Edge. The extension setup guide then points at Edge.

## [0.8.1] - 2026-12-23

### Fixed
- **Auto-Chat got stuck on one message (fixed with Claude Code):** when Kick refuses a message because of its text (it looks like a link, is too long, or uses a bad emote), Auto-Chat now skips it and moves on to the next one instead of retrying the same line forever. The Auto-Chat status names the skipped message so you can edit it.

## [0.8.0] - 2026-12-19

### Added
- **Daily badge watch on Twitch (built with Claude Code):** while the Pokémon chat badge events run (until 2 March 2027), the Twitch player first watches 30 minutes a day of a Just Chatting or Pokémon stream, then goes back to drops. That one daily watch counts for every free Pokémon badge and evolution (Piplup → Prinplup → Empoleon, and evolutions of badges you already have). It never buys anything. **Twitch → Settings → Daily Badge Watch** turns it off; **Twitch → Overview** shows today's minutes.
- **Pings and phone replies for Auto-Chat (built with Claude Code):**
  - While Auto-Chat is on, the app catches every @mention of your name and every reply to your messages. **Kick → Auto-Chat → Pings** lists them, and you can answer each one from there.
  - **Phone**: pair the new Kick Tracker Remote Android app with a QR code. Pings show up on the phone as notifications with a Reply button, and the reply is posted in that chat by the PC. Messages go through the free ntfy.sh relay, encrypted with a key only your PC and phone have.

### Changed
- **Cleaner pages (built with Claude Code):** Settings, Overview, Drops, Rewards, Channels and Auto-Chat now show a short list of rows with their current value. Click a row to open just that part; **Back** or Esc returns to the list. Settings shows every group (Kick, Twitch, App) in one list instead of category tabs.

## [0.7.0] - 2026-12-14

### Added
- **Auto-Chat in the app (built with Claude Code):**
  - New **Kick → Auto-Chat** page posts your own messages in Kick chat on a schedule, with a per-channel daily cap, an optional channel list and a wait before the first message. Off by default, and set separately for each Kick account.
  - The app sends through Kick's own chat request with the account signed in to the app, so no browser tab has to be open. The section shows what it is waiting for, or why Kick refused a message (followers-only, slow mode, banned and so on); after a refusal it waits two minutes.
  - **Send one now** posts the next message straight away, to check that it works.
  - **Send times**: only send inside chosen weekly time ranges (presets for evenings, weekdays and weekends; ranges may run past midnight), never inside "never send" ranges, and only between optional event dates. A week grid shows when messages may go out, and the status says when the next allowed time is.
  - **Pause 1 hour** / **Pause for today**, random or top-to-bottom message order, an editable copy blocklist, and today's count per channel.
  - Optional **Copy what chat is repeating**: when several people post the same short line or emote, it is posted too after a short delay. Links, mentions and commands are never copied.

## [0.6.0] - 2026-12-08

### Fixed
- **Background players no longer leak memory for days (built with Claude Code):**
  - A healthy background player only ever reloaded during stall recovery, so it sat on the same Kick page for as long as the app ran, growing its HLS buffers and JS heap the whole time. A two-day run was holding 3.2 GB across 16 processes and burning 0.64 CPU cores non-stop.
  - The watchdog now reloads a player once it has stayed loaded for `workerRecycleHours` (new setting in `desktopConfig.json`, default `6`, `0` disables it, clamped to `72`).
  - The recycle runs only on the healthy watchdog path, so it can never race stall recovery or the reload backoff, and is skipped while the Kick window is visible so it cannot interrupt a preview.

## [0.5.0] - 2026-12-05

### Added
- **Two Kick accounts farming at once (built with Claude Code):**
  - Each account runs its own Electron session partition, background player, keeper engine, cookie vault and `state.<id>.json`, so both gain watch time, drops and rewards in parallel. Account 1 keeps the original `persist:kick` / `state.json` / `kick-cookies.vault` names, so existing installs upgrade in place.
  - Added an account strip under the dashboard title: click to switch which account is shown, double-click to rename, **+ Add account** to set the second one up. Switching only changes the view — both accounts keep farming either way.
  - Added an **Accounts** submenu to the tray (switch, plus start/stop per account); the tray tooltip and Windows notifications name the account once two are running.
  - Poll, drops-scan and watchdog ticks fan out staggered by 4s per account so two sessions never hit Kick together, and idle auto-start now starts every signed-in account.
- **All-Time Totals (built with Claude Code):**
  - New `lifetimeStats` block records watch seconds, watch sessions, rewards unpacked, drops and cases claimed, and XP/levels gained across every session the app has ever run — counters that outlive the capped 1000-session and 500-sample history arrays.
  - Added an **All-Time Totals** section to Kick → Overview showing lifetime Kick and Twitch watch time, session count since first tracked, rewards, drops, levels gained and the most-watched channels of all time.
  - JSON backup import merges lifetime counters by taking the larger side, so restoring an older backup never shrinks the record.

## [0.4.12] - 2026-12-03

### Added
- **Focus Mode Burn-In Guard (built with Claude Code):**
  - Gently shifts the Focus Mode layout (`±18px` X, `±12px` Y) and ambient background glow every 40 seconds with a smooth 2.4s glide, while moving the large Kick & Twitch session clocks on a wider non-repeating orbit (`±42px` X, `±14px` Y) so fullscreen viewing never leaves static text or borders on the same pixels.
  - Added a persisted **Burn-In Guard: ON/OFF** toggle in Focus Mode controls (defaults to ON, pauses when hidden, and softens to a slow 12s creep under Windows `prefers-reduced-motion`).

## [0.4.11] - 2026-12-03

### Improved
- **Clean workspace + subfolder UI redesign (built with Claude Code):**
  - Simplified top-level navigation to 4 clean workspaces (**Kick**, **Twitch**, **Badge Radar**, **Settings**) with clean counter chips and a de-cluttered top bar.
  - Added dedicated folder bars inside **Kick** (`Overview`, `Drops`, `Rewards`, `Collectibles`, `Channels`, `Kick Settings`) and inside **Twitch** (`Overview`, `Drops`, `Channels`, `Twitch Settings`) so every platform's tools and settings live neatly inside its own workspace.
  - Redesigned **Overview** into balanced side-by-side cards: Kick & Twitch status cards, **Streak & Cases**, and **Event Drops Radar** showing **Dropping Now**, **Ready to Claim** (with quick Claim button), **Dropping Soon**, and **Recently Dropped** (with rarity colors), followed by Profile & Level Progress.
  - Unified spacing, card padding, typography, and button sizing (`34px` standard / `28px` compact) across all desktop tabs in `index.html`.

## [0.4.10] - 2026-12-03

### Fixed
- **Twitch sign-in notification spam & login window auto-close:**
  - Ignored transient `overwrite` / `expired_overwrite` `cookies.on('changed')` removals in `twitchWorker` and debounced/verified actual cookie removal, eliminating the repeated *"Twitch sign-in needed — cookie was removed or expired"* Windows popup loop whenever Twitch refreshed `auth-token`.
  - Fixed `openInAppLogin()` closing immediately when an existing `auth-token` cookie was already present: the sign-in window now stays open until `auth-token` changes or login redirects off `/login`.
  - Deduplicated Twitch sign-in notifications with a 6-hour bucket key and suppressed them while the Twitch sign-in window is open.

## [0.4.9] - 2026-12-02

### Added
- **Auto-start background farming on PC idle (30 min default):** Uses Electron's `powerMonitor.getSystemIdleTime()` to automatically start signed-in Kick and Twitch background players once your PC has been inactive for 30 minutes (configurable 5–240 min or toggleable in **Settings → Windows Notifications & Desktop Startup** and `Ctrl+K`).

### Improved
- **Cleaner navigation & header layout:** Moved status & Auto Drops pills into the title row and split navigation into two clean, dedicated zones — primary workspace tabs (`Kick`, `Twitch`, `Badge Radar`, `Settings`) above a recessed Kick sub-navigation bar (`Overview`, `Drops`, `Rewards`, `Collectibles`, `Channels`) so primary tabs never shift or collide.

## [0.4.8] - 2026-12-02

### Improved
- **Smarter Command Palette (`Ctrl+K` Search):**
  - Added 1-edit typo tolerance (e.g. `drosp` → Drops, `twich` → Twitch) and `hint` matching.
  - Indexed priority Kick/Twitch channels, active/upcoming Drop campaigns, cached Badge Radar entries, cached Collectibles/Emotes, and Settings sub-sections (`Kick`, `Twitch`, `App & Updates`) while typing.
  - Added smart **Search Instead** fallback actions whenever no command matches your query — jump directly to live Kick lookup, Twitch channel search, Collectibles search, Badge Radar search, or all Settings with arrow keys + `Enter`.
  - Fixed the Command Palette footer shortcut hint (`Alt + 1-8` tabs).

## [0.4.7] - 2026-12-02

### Fixed
- **Collectible & reward inspect modal centering:** Fixed `.kd-modal-backdrop` being trapped inside `.kd-tab-panel`'s `transform` animation containing block when scrolled down the Collectibles/Rewards list. Portaled all inspect and edit modals to `document.body` via `ModalPortal` (with `Escape` to close), switched tab/disclosure fade-up animations from `both` to `backwards`, and added `margin: auto` + `max-height: calc(100vh - 32px)` scrolling on `.kd-modal` so modals always open centered in the viewport.

## [0.4.6] - 2026-12-02

### Improved
- **Visual & Twitch theme polish:** Removed inline tab styles that blocked CSS hover highlights, added dedicated Twitch purple hover/active/primary/focus styling across Overview, Twitch, Badge Radar, Channels, and Settings, and added `:focus-visible` + hover/active polish for external links.
- **Clickable channel & badge links:** Active `#channel` badges in Overview and Live Focus, priority channels in Twitch & Channels, category preview `#slug` pills, and recent free badge chips in Overview now open directly in your default browser.
- **Keyboard shortcuts:** Fixed `Alt+8` to switch to Badge Radar and updated tab tooltip & Settings shortcut hints (`Alt 1–8`).

### Fixed
- **Unified search Twitch URL parsing:** Pasting a `https://twitch.tv/...` URL into Unified Profile & Channel Search no longer resolves the slug to `https:`; each platform now uses its own slug rules and rejects invalid Kick slugs.
- **Settings Releases feedback:** **Open Releases ↗** now displays an explicit error message if the desktop bridge is unavailable instead of failing silently.

## [0.4.5] - 2026-12-02

### Fixed
- **External links working:** Updated `dashboardWindow`'s `setWindowOpenHandler` and `will-navigate` to open `http://` / `https://` links (such as **Open Source ↗** in Badge Radar and **Open Profile ↗** in Channels) in your default browser via `shell.openExternal`.

### Improved
- **Visual polish:** Added `.kd-queue-card` hover lift and spacing polish to the 2-row Kick + Twitch Command Center on Overview.

## [0.4.4] - 2026-12-02

### Added
- **Twitch mature content auto-accept:** Automatically clicks Twitch's **"Start Watching"** mature/adult content gate after a 1-second delay so streams don't stay paused.
- **Twitch automatic drops discovery:** Starting Twitch with no priority channels now auto-enables Drops farming and discovers live Drops streams from `twitch.tv/directory?filter=drops`.

## [0.4.3] - 2026-12-02

### Fixed
- **Windows metadata:** Added `description` and `author` to `packages/desktop/package.json` so packaged `.exe` metadata shows **Kick Tracker** / `nyanuk` instead of `GitHub, Inc.` / `Electron`.

## [0.4.2] - 2026-12-02

### Improved
- **Separated Settings:** Divided `SettingsTab` into **Kick Settings**, **Twitch Settings**, **App & Updates**, and **Show All** sections so Kick and Twitch settings are cleanly isolated.
- **Unified Profile & Channel Search:** Added a unified Kick + Twitch channel/profile search & priority card at the top of `ChannelsTab`.

## [0.4.1] - 2026-12-02

### Fixed
- **Twitch in-app login (`ERR_FAILED -2`):** Allowed resources on the visible login window (`loginPending`) and prevented `ERR_FAILED` when a completed login closes the window during redirect.

### Added
- **2-Row Main Screen Command Center** in `OverviewTab`: side-by-side Kick and Twitch live status rows with Start/Stop, Live Focus, Drops/Twitch, and Settings buttons, plus a Recent Free Badges news strip linking to Badge Radar.

## [0.4.0] - 2026-12-02

### Added
- **Platform Switcher** in the header separating **Kick**, **Twitch**, **Badge Radar**, and **Settings** into clean dedicated pages.
- **Obtainable Badge Radar** (`BadgeRadarTab` + `badgeRadarScanner` + `badgeRadarParser`):
  - Automatically scans **StreamDatabase** (`streamdatabase.com/events`), **BadgeBase.co**, **BadgeBase.de**, and an optional **Discord Bot Token + Channel ID** configured in Settings.
  - Defaults to **Free Only** obtainable badges, with a **Paid** tab showing estimated cost (e.g. gift subs, bits, currency) and step-by-step instructions.

## [0.3.1] - 2026-12-02

### Improved
- **Twitch background player & auth resilience:** Enforced `160p30` `localStorage` quality in `twitchPreload`, re-applied chat/mute/quality settings on SPA navigation, added 10s cooldown on Channel Points chest clicks, added `auth_blocked` expiry/recovery handling, added `/drops/campaigns` fallback scanning, and added a summary strip to the Twitch Drops queue.

## [0.3.0] - 2026-12-02

### Added
- **Unified Twitch Support** alongside Kick in the same desktop app:
  - **Twitch Tab (`Alt+3`)** with in-app Twitch sign-in (`twitch.tv/login`) and `auth-token` cookie import.
  - **Dedicated Twitch Background Worker** (`persist:twitch`, 1-FPS / hidden / micro-window, 160p eco mode, chat/image suppression).
  - **Twitch Drops EDF Scheduler** with multi-drop priority ordering (`Priority #N`, `↑`/`↓`), `Pin`, `Skip`, and `Skip Game` exclusions.
  - **Auto-Claim Channel Points Bonus Chests** and **Auto-Claim Completed Twitch Drops**.
  - **Live Focus (`ActiveSessionOverlay`)** support for Kick, Twitch, or both running simultaneously.

## [0.2.3] - 2026-12-01

### Fixed
- **Unpack History notes deduplication:** Stopped alternating `Synced from Kick Rewards` / `Boxed Kick Reward` sync merges from repeatedly appending duplicate note segments.

## [0.2.2] - 2026-12-01

### Added
- **Full-screen Active Session focus view** (`Live Focus`) showing a live session timer, watch time gained, level/XP progress, drops claimed, rewards unpacked, and recent gains.
- **Automatic update check & reminder banner** on startup (and every 6 hours) with 1-click **Download & Install** and **Later** controls across both the dashboard and Live Focus view.

## [0.2.1] - 2026-12-01

### Added
- **In-app GitHub Releases updater** in Settings (Check for Updates, Download & Install Update, Open Releases, and optional GitHub token for private repo access).
- **Multi-drop priority ordering & game exclusions** in the Drops tab (`Priority #N`, `↑`/`↓` controls, `Skip Game`/`Include Game`, and `All / Active / Skipped` filter).
- **Collapsible Drops queue cards** with hover lift, border glow, frosted overlays, and progress bar sheen.

### Changed
- **Desktop performance:** in-memory `fileStore` caching with compact `state.json` writes, throttled Kick.com `MutationObserver`, disabled worker spellcheck, capped `worker-net.log`, and memoized dashboard metrics.

## [0.2.0] - 2026-11-30

### Added
- **Drops planner tab** — earliest-deadline-first schedule across all active and
  upcoming Kick Drops, with live-channel checks, slack/buffer per drop, flash-window
  warnings, per-reward watch-time ETAs, an upcoming-drops watchlist with countdowns,
  and Pin / Skip controls.
- **Watch-time calculations** for the 3h Watch Case, Kick challenges and
  badge/emote progress on Overview and Rewards.
- **Command palette** (`Ctrl+K`) — jump to any tab or run any action (start/stop
  player, scan drops, claim, sync, worker mode, resource saver, backup export).
- **Keyboard shortcuts** — `Alt+1`…`Alt+6` switch tabs, `Esc` closes menus.
- **Toast notifications** for action results (success and errors).
- Compact top bar with a `Menu` popover for worker telemetry and quick actions.
- Collapsible sections across Overview, Rewards, Channels and Settings.
- **About & Keyboard Shortcuts** section in Settings with the app version.
- **Simpler Kick sign-in** — one card with two clear choices: *Email & password*
  (signs in inside the app, no extension) or *Google, Apple or other* (opens your
  default browser — named on the button, e.g. "Sign in with Chrome").
- Live sign-in tracker (*Browser opened → Extension connected → Signed in*) and a
  "Signed in as @you" notification when it completes.
- Default-browser detection (Chrome, Edge, Opera GX, Opera, Brave, Vivaldi,
  Firefox). Browsers that can't run the extension (Firefox) sign in via Edge.
- Guided one-time extension setup with *Copy address* / *Copy folder path*
  buttons, shown automatically if the extension doesn't check in within ~20s
  (previously the app waited silently for 5 minutes).
- Companion extension 0.2.0 checks in with the app as soon as the Kick tab opens.

### Changed
- Sign-in messages no longer assume Opera GX.
- Smooth motion throughout: tab transitions, animated accordions, menu pop-in,
  button press feedback, gliding progress bars and a live-status pulse. All
  animation is disabled when Windows "reduce motion" is on.
- Consistent chevrons for every expandable section; dark scrollbars.

### Performance
- Dashboard updates are batched and paused while the window is hidden or
  minimized, then delivered instantly when it is shown again.
- Tray menu is only rebuilt when its contents actually change.
- Dashboard window appears only after its first paint (no blank flash), reuses
  V8's code cache on every launch, and skips spell-check dictionaries.
- Heavy calculations are cached and shared across the header and tabs; the
  countdown clock pauses while minimized.
- Long tables and collectible grids skip rendering off-screen rows; card art is
  decoded off the main thread.

## [0.1.0]

- Initial release: background watch-time keeper, level ETA, streak and watch-case
  tracking, rewards and collectibles inventory, priority channels, Windows installer.
