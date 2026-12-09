@echo off
cd /d "%~dp0"
"C:\Program Files\nodejs\node.exe" "%~dp0scripts\launch.mjs"
if errorlevel 1 (
  echo.
  echo Failed to start Wavy Trade Journal. Check data\launcher.log and data\server.log.
  pause
)
