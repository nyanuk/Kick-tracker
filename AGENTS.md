# Kick Tracker — Workspace Rules

## Release & In-App Update Policy
- Whenever code changes are completed, bump the version across `package.json`, `packages/desktop/package.json`, `packages/extension/manifest.json`, and `CHANGELOG.md`, then:
  1. Run `npm --workspace @kick-tracker/core run build`, `npm run typecheck`, `npm test`, and `npm run build`.
  2. Package `packages/desktop/release/<version>/Kick-Tracker-Setup.exe` (`$env:CSC_IDENTITY_AUTO_DISCOVERY = "false"; npx electron-builder --win nsis --config electron-builder.yml --config.directories.output=release/<version>`).
  3. Commit, tag `v<version>`, and `git push origin master --tags`.
  4. Publish a GitHub Release on `nyanuk/Kick-tracker` with `Kick-Tracker-Setup.exe` attached using `[Environment]::GetEnvironmentVariable("KICK_TRACKER_GH_TOKEN", "User")` (never commit or print the token).

## Monorepo & Windows PowerShell Gotchas
- `@kick-tracker/desktop` typechecks against `@kick-tracker/core/dist`: always build `@kick-tracker/core` before running `npm run typecheck` after editing `core`.
- Keep CRLF line endings across the repo.
- PowerShell 5.1 does not support `&&`; chain commands with `; if ($LASTEXITCODE -eq 0) { ... }`.
- Never write JSON files read by Node.js with `Set-Content -Encoding UTF8` (it writes a UTF-8 BOM that breaks `JSON.parse`). Use `[System.IO.File]::WriteAllText($path, $json, [System.Text.UTF8Encoding]::new($false))`.
