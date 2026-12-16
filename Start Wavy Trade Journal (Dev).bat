@echo off
setlocal
cd /d "%~dp0"
title Wavy Trade Journal [DEV] Launcher

set "NODE_EXE=C:\Program Files\nodejs\node.exe"
if not exist "%NODE_EXE%" set "NODE_EXE=node"

"%NODE_EXE%" "%~dp0scripts\dev-desktop.mjs" %*
if errorlevel 1 (
  echo.
  echo Failed to start Wavy Trade Journal [DEV]. Check data\dev-launcher.log.
  pause
)
