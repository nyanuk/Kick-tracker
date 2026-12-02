@echo off
setlocal EnableExtensions
cd /d "%~dp0.."

echo.
echo ==============================================
echo   Kick Tracker - PC Setup from Source
echo ==============================================
echo.

where node >nul 2>&1
if errorlevel 1 (
  echo [ERROR] Node.js was not found on PATH.
  echo Please install Node.js 20+ from https://nodejs.org/ and re-run this script.
  echo.
  pause
  exit /b 1
)

where npm >nul 2>&1
if errorlevel 1 (
  echo [ERROR] npm was not found on PATH.
  echo Please reinstall Node.js 20+ from https://nodejs.org/ and re-run this script.
  echo.
  pause
  exit /b 1
)

for /f "delims=" %%v in ('node -v') do set "NODE_VER=%%v"
echo Detected Node.js %NODE_VER%.
echo.

echo [1/2] Installing workspace dependencies...
call npm install
if errorlevel 1 goto :fail

echo.
echo [2/2] Building core, extension, and desktop app...
call npm run build
if errorlevel 1 goto :fail

echo.
echo ==============================================
echo   Build complete! Choose what to do next:
echo     [1] Package ^& install Kick-Tracker-Setup.exe
echo     [2] Launch Kick Tracker right now
echo     [3] Exit
echo ==============================================
echo.
choice /C 123 /N /M "Select [1, 2, or 3]: "
if errorlevel 3 exit /b 0
if errorlevel 2 goto :launch
if errorlevel 1 goto :package

:package
call "%~dp0..\release-win.cmd"
exit /b %ERRORLEVEL%

:launch
echo Starting Kick Tracker...
call npm --workspace @kick-tracker/desktop exec electron .
exit /b %ERRORLEVEL%

:fail
echo.
echo SETUP FAILED - check the error output above.
pause
exit /b 1
