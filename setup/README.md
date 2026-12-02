# Kick Tracker — PC Setup Guide

**Kick Tracker** is a Windows desktop app for **Kick** and **Twitch** that tracks watch-time, XP & level ETA, daily streaks, automatic Drops farming & claiming, Twitch Channel Points claiming, Daily/3h Reward case unpacking & Collectibles library, Badge Radar, and Discord alerts — all running quietly in the background with **Resource Saver** & **160p Eco Mode**.

<p align="left">
  <a href="https://github.com/nyanuk/Kick-tracker/releases/latest/download/Kick-Tracker-Setup.exe">
    <img src="https://img.shields.io/badge/Download-Kick--Tracker--Setup.exe-53FC18?style=for-the-badge&logo=windows&logoColor=0B0E0F&labelColor=14171A" alt="Download Kick-Tracker-Setup.exe" />
  </a>
  &nbsp;
  <a href="https://github.com/nyanuk/Kick-tracker/releases/latest">
    <img src="https://img.shields.io/badge/Releases-Latest%20Version-9146FF?style=for-the-badge&logo=github&logoColor=FFFFFF&labelColor=14171A" alt="Latest GitHub Release" />
  </a>
</p>

> **Note for Private Repo Access:** Make sure you are signed into a GitHub account with access to `nyanuk/Kick-tracker` before clicking the download button above.

---

## Option 1 — Easy Windows Installer (Recommended, ~1 Minute)

Everything you need (desktop app + bundled Chrome/Edge companion extension) is inside **`Kick-Tracker-Setup.exe`**. No Node.js or coding tools required.

1. **Download:** Click **[Download Kick-Tracker-Setup.exe](https://github.com/nyanuk/Kick-tracker/releases/latest/download/Kick-Tracker-Setup.exe)** (or open **[Latest Release](https://github.com/nyanuk/Kick-tracker/releases/latest)** and download `Kick-Tracker-Setup.exe` under *Assets*).
2. **Install:** Double-click `Kick-Tracker-Setup.exe` and finish the installer.
   - **Windows SmartScreen:** If it says *"Windows protected your PC"*, click **More info** → **Run anyway** (the installer is unsigned).
   - **Windows 11 Smart App Control** (*"Smart App Control blocked an app that may be unsafe"* / *"Inteligentní řízení aplikací zablokovalo aplikaci..."* — popup only shows **OK** and **Get apps from Store**):
     1. Open **Start** → **Windows Security** (*Zabezpečení Windows*).
     2. Go to **App & browser control** (*Řízení aplikací a prohlížeče*) → **Smart App Control settings** (*Nastavení Inteligentního řízení aplikací*).
     3. Set it to **Off** (*Vypnuto*), then run `Kick-Tracker-Setup.exe` again.
     *(Standard Microsoft Defender & SmartScreen stay active; on older Windows 11 builds turning Smart App Control off may require a Windows reset to re-enable, while recent Windows 11 builds allow toggling it back on.)*
3. **Launch:** Open **Kick Tracker** from your **Desktop** shortcut or **Start Menu**.
4. **Sign In:**
   - **Kick (Email & Password / 2FA):** Click **Sign in Inside App** on the Overview welcome card (fastest — no browser extension needed).
   - **Kick (Google / Apple):** Click **Sign in with Chrome / Edge** and follow the quick **Extension Setup Guide** if prompted (see below).
   - **Twitch (Optional — runs simultaneously with Kick):** Go to the **Twitch** tab (or **Settings → Twitch Settings**) and click **Sign In**.
5. **Start Farming:**
   - Add your favorite streamers in **Channels**, or enable **Auto-Farm Drops** in **Drops** / **Twitch**.
   - Click **Start Kick** and/or **Start Twitch** on **Overview**!

---

## Companion Browser Extension (Only for Google/Apple Browser Sign-In)

If you sign in to Kick with **Email & Password**, you can skip this section completely.

If you use **Google or Apple** via **Sign in via Browser**, load the bundled companion extension once:

1. In **Kick Tracker**, click **Open Extension Folder** on the sign-in guide (this opens the bundled `resources\extension` folder).
2. Open `chrome://extensions` (Chrome/Brave/Opera) or `edge://extensions` (Edge).
3. Turn ON **Developer mode** (top-right toggle).
4. Click **Load unpacked** and select that `extension` folder.
5. Click **Sign in via Browser** again in Kick Tracker — it will connect automatically once you're signed in to `kick.com`.

---

## Option 2 — Build & Run from Source (`setup-pc.cmd`)

If you downloaded or cloned the repository instead of the `.exe` installer, use the included one-click script in this folder:

### Requirements
- **Windows 10 / 11 (64-bit)**
- **[Node.js 20 LTS or newer](https://nodejs.org/)** (includes `npm`)

### Steps
1. Open the **`setup`** folder and double-click **`setup-pc.cmd`** (or run `.\setup\setup-pc.cmd` in PowerShell / Terminal).
2. It automatically installs dependencies (`npm install`), builds `@kick-tracker/core`, `@kick-tracker/extension`, and `@kick-tracker/desktop`, and lets you choose:
   - **`[1]` Build & install `Kick-Tracker-Setup.exe`** (packages the Windows installer via `release-win.cmd` and installs it)
   - **`[2]` Launch Kick Tracker right now** (starts the app immediately without packaging an installer)

---

## Tips & Troubleshooting

- **Kick + Twitch at the same time:** Both workers run in isolated sessions (`persist:kick` and `persist:twitch`) so you can farm Kick XP/Drops and Twitch Drops/Channel Points simultaneously.
- **Twitch mature content gate:** Kick Tracker automatically clicks Twitch's *"Start Watching"* mature content prompt after a 1-second delay.
- **In-App Updates:** Check **Settings → App & Updates** (or the green banner when a new version is out). If the repository is private, paste a read-only GitHub token in **Settings → App & Updates → GitHub Token** to enable one-click in-app updates.
- **Keyboard Shortcuts:**
  - `Ctrl + K` — Open Command Palette
  - `Alt + 1` to `Alt + 8` — Switch tabs (`Overview`, `Drops`, `Twitch`, `Rewards`, `Collectibles`, `Channels`, `Settings`, `Badge Radar`)
- **Collectibles & Reward Library:** Open **Collectibles** → **Download Library** while signed in to cache all emote/badge artwork locally; click any card for a centered close-up view (`Esc` or click outside to close).
