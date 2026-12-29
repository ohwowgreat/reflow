@echo off
rem Double-click to start Reflow on Windows. It opens in your browser.
rem Keep the window that appears open while you use it.
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   Reflow needs Node, which is not on this computer yet.
  echo   Install it from https://nodejs.org, then double-click Start Reflow again.
  echo.
  if not defined REFLOW_BROWSER pause
  exit /b 1
)
node start.mjs
if errorlevel 1 if not defined REFLOW_BROWSER pause
