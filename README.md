# Kick Tracker

Desktop tracker & background stream keeper for **Kick** and **Twitch** — watch-time XP & level ETA, automatic Drops farming & claiming, Twitch Channel Points auto-claim, Daily/3h Reward case unpacking & Collectibles library, Badge Radar, and Discord alerts.

<p align="left">
  <a href="https://github.com/nyanuk/Kick-tracker/releases/latest/download/Kick-Tracker-Setup.exe">
    <img src="https://img.shields.io/badge/Download-Kick--Tracker--Setup.exe-53FC18?style=for-the-badge&logo=windows&logoColor=0B0E0F&labelColor=14171A" alt="Download Kick-Tracker-Setup.exe" />
  </a>
  &nbsp;
  <a href="./setup/README.md">
    <img src="https://img.shields.io/badge/Setup%20Guide-How%20To%20Install-3B82F6?style=for-the-badge&logo=bookstack&logoColor=FFFFFF&labelColor=14171A" alt="PC Setup Guide" />
  </a>
  &nbsp;
  <a href="https://github.com/nyanuk/Kick-tracker/releases/latest">
    <img src="https://img.shields.io/badge/Releases-Latest-9146FF?style=for-the-badge&logo=github&logoColor=FFFFFF&labelColor=14171A" alt="Latest GitHub Release" />
  </a>
</p>

👉 **Looking to set it up on a Windows PC?** Open the **[`setup/`](./setup/README.md)** folder for the full step-by-step guide, companion extension instructions, and one-click source setup (`setup/setup-pc.cmd`).

---

## Highlights

- **Dual-Platform Automation (Kick + Twitch):** Run Kick and Twitch background players simultaneously in isolated sessions (`persist:kick` & `persist:twitch`).
- **XP, Level ETA & Streaks:** Live watch-time calibration, daily watch goals, streak reset countdown, and multi-level projection.
- **Drops & Rewards:** Automatic Drops scanning, priority queuing, auto-claim, Daily/3h Reward case unpacking, full Collectibles gallery, and rarity/savings analytics.
- **Twitch Features:** Auto-farm Twitch Drops with directory discovery, auto-claim Drops & Channel Points chests, 1-second mature content gate auto-accept, and 160p Eco Mode.
- **Badge Radar & Discord Alerts:** Scan StreamDatabase, BadgeBase.co, and BadgeBase.de for free & paid badges and forward alerts to Discord.
- **Low-CPU Resource Saver:** Offscreen 1-FPS / micro-window worker modes and resource filtering to keep background CPU/RAM minimal.

## Monorepo Packages

| Package | Description |
| :--- | :--- |
| `packages/core` | Shared parsers, XP/ETA calculators, drop scheduler, and portability helpers |
| `packages/desktop` | Electron + React desktop app, dual background workers, and Windows NSIS installer |
| `packages/extension` | Companion Chrome/Edge MV3 browser extension for Kick auth handoff & HUD |
| `setup` | Easy Windows PC setup guide, download links, and one-click `setup-pc.cmd` |
