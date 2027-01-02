@echo off
setlocal EnableExtensions
cd /d "%~dp0"

for /f "usebackq delims=" %%v in (`node -p "require('./packages/desktop/package.json').version"`) do set "APP_VERSION=%%v"
echo.
echo ==============================================
echo   Kicker release build  v%APP_VERSION%
echo ==============================================
echo.

rem Kicker was called Kick Tracker up to v0.14.0, so close either one.
for %%P in ("Kicker.exe" "Kick Tracker.exe") do call :close_app %%P

echo [0/5] Checking the Electron runtime...
set "EL_DIST=%~dp0node_modules\electron\dist"
set "EL_ASAR_SIZE="
for %%A in ("%EL_DIST%\resources\default_app.asar") do set "EL_ASAR_SIZE=%%~zA"
if not defined EL_ASAR_SIZE set "EL_ASAR_SIZE=0"
if %EL_ASAR_SIZE% LSS 1000 (
  echo Electron runtime is damaged ^(default_app.asar is %EL_ASAR_SIZE% bytes^). Reinstalling it...
  if exist "%EL_DIST%" rmdir /s /q "%EL_DIST%"
  if exist "%EL_DIST%" (
    echo Could not remove "%EL_DIST%" - a file in it is locked. Restart the PC and try again.
    goto :fail
  )
  call node "%~dp0node_modules\electron\install.js" || goto :fail
  set "EL_ASAR_SIZE="
  for %%A in ("%EL_DIST%\resources\default_app.asar") do set "EL_ASAR_SIZE=%%~zA"
)
if not defined EL_ASAR_SIZE set "EL_ASAR_SIZE=0"
if %EL_ASAR_SIZE% LSS 1000 (
  echo Electron runtime is still damaged after reinstalling. Run "npm install" and try again.
  goto :fail
)
echo Electron runtime OK.

rem The desktop and extension packages typecheck against packages\core\dist,
rem so core has to be rebuilt before the typecheck, not after it. A stale dist
rem fails the typecheck with "has no exported member" on brand-new core exports.
rem Core is a composite project: without dropping tsconfig.tsbuildinfo, tsc
rem thinks it is up to date and emits nothing, even when dist is missing.
echo [1/5] Build shared core...
if exist "%~dp0packages\core\tsconfig.tsbuildinfo" del /q "%~dp0packages\core\tsconfig.tsbuildinfo"
call npm --workspace @kick-tracker/core run build || goto :fail
if not exist "%~dp0packages\core\dist\index.d.ts" (
  echo Core build produced no dist\index.d.ts - the typecheck would fail on missing core exports.
  goto :fail
)

echo [2/5] Typecheck...
call npm run typecheck || goto :fail

echo [3/5] Tests...
call npm test || goto :fail

echo [4/5] Build core, extension and desktop...
call npm run build || goto :fail

echo [5/5] Package Windows installer...
pushd "%~dp0packages\desktop"
rem Build each version into its own fresh folder (release\<version>) so files
rem locked by an earlier interrupted build can never block packaging (EBUSY).
set "OUT_DIR=release\%APP_VERSION%"
if exist "%OUT_DIR%" rmdir /s /q "%OUT_DIR%" 2>nul
if exist "%OUT_DIR%" (
  echo.
  echo Could not clear %OUT_DIR% - a file in it is locked. Restart the PC and try again.
  popd
  goto :fail
)
rem Best-effort cleanup of old-layout leftovers; ignored if still locked.
for %%D in ("release\win-unpacked.tmp" "release\win-unpacked") do (
  if exist %%D rmdir /s /q %%D 2>nul
)
set "CSC_IDENTITY_AUTO_DISCOVERY=false"
rem Copy files instead of hard-linking them, so packaging can never write
rem through a link into node_modules\electron (that is what emptied it before).
set "USE_HARD_LINKS=false"
call npx electron-builder --win nsis --config electron-builder.yml "-c.directories.output=%OUT_DIR%"
set "PACK_EXIT=%ERRORLEVEL%"
popd
if not "%PACK_EXIT%"=="0" goto :fail

rem Guard: the packaged app code must really be inside the installer.
set "APP_ASAR_SIZE="
for %%A in ("%~dp0packages\desktop\release\%APP_VERSION%\win-unpacked\resources\app.asar") do set "APP_ASAR_SIZE=%%~zA"
if not defined APP_ASAR_SIZE set "APP_ASAR_SIZE=0"
if %APP_ASAR_SIZE% LSS 100000 (
  echo.
  echo The packaged app.asar is only %APP_ASAR_SIZE% bytes - the installer would show a blank window.
  goto :fail
)
echo Packaged app.asar: %APP_ASAR_SIZE% bytes - OK.

set "INSTALLER=%~dp0packages\desktop\release\%APP_VERSION%\Kick-Tracker-Setup.exe"
if not exist "%INSTALLER%" (
  echo Installer not found at "%INSTALLER%"
  goto :fail
)

echo.
echo SUCCESS: %INSTALLER%
echo.

where git >nul 2>&1
if errorlevel 1 goto :publish
choice /C YN /T 60 /D N /M "Commit everything and tag v%APP_VERSION% in git (auto-No in 60s)"
if errorlevel 2 goto :publish
git add --renormalize . || goto :fail
git add -A || goto :fail
git commit -m "release: v%APP_VERSION%" || goto :fail
git tag -a "v%APP_VERSION%" -m "Kicker v%APP_VERSION%" || goto :fail
echo Committed and tagged v%APP_VERSION%.

:publish
rem Publishing the installer to a GitHub release is what lets the app update
rem itself: its updater reads the latest release and downloads this asset, so
rem without this step every update means running the installer by hand.
where gh >nul 2>&1
if errorlevel 1 goto :install
git rev-parse -q --verify "refs/tags/v%APP_VERSION%" >nul 2>&1
if errorlevel 1 (
  echo No tag v%APP_VERSION% - skipping the GitHub release.
  goto :install
)
choice /C YN /T 60 /D N /M "Publish v%APP_VERSION% to GitHub for in-app update (auto-No in 60s)"
if errorlevel 2 goto :install
git push origin HEAD || goto :fail
git push origin "v%APP_VERSION%" || goto :fail
rem The app reads this checksum when GitHub's API limit is used up.
powershell -NoProfile -Command "(Get-FileHash -LiteralPath '%INSTALLER%' -Algorithm SHA256).Hash.ToLower() | Set-Content -LiteralPath '%INSTALLER%.sha256' -Encoding ascii" || goto :fail
gh release view "v%APP_VERSION%" >nul 2>&1
if errorlevel 1 (
  gh release create "v%APP_VERSION%" "%INSTALLER%" "%INSTALLER%.sha256" --title "Kicker v%APP_VERSION%" --notes "See CHANGELOG.md." || goto :fail
) else (
  gh release upload "v%APP_VERSION%" "%INSTALLER%" "%INSTALLER%.sha256" --clobber || goto :fail
)
echo Published v%APP_VERSION%. The app will offer it on its next update check.

:install
choice /C YN /T 30 /D Y /M "Install v%APP_VERSION% now (auto-Yes in 30s)"
if errorlevel 2 goto :done
start "" "%INSTALLER%"
exit /b 0

:done
start "" explorer.exe "%~dp0packages\desktop\release\%APP_VERSION%"
timeout /t 120
exit /b 0

:close_app
tasklist /FI "IMAGENAME eq %~1" 2>nul | find /I "%~1" >nul
if errorlevel 1 exit /b 0
echo Closing the running %~1 so it does not lock any files...
taskkill /IM "%~1" >nul 2>&1
timeout /t 3 /nobreak >nul
taskkill /IM "%~1" /F >nul 2>&1
timeout /t 2 /nobreak >nul
exit /b 0

:fail
echo.
echo RELEASE FAILED - see the errors above. Nothing was committed.
pause
exit /b 1
