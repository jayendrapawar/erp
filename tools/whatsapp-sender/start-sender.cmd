@echo off
rem Shayona WhatsApp sender - started by the "Shayona WhatsApp sender" shortcut in the Windows Startup
rem folder (minimized window), or by double-clicking this file. Keep the window open; minimized is fine.
rem If the program crashes it starts again after 30 seconds. It stops for good when it is stopped on
rem purpose or when another copy is already running (sender.lock: never two copies, never sent twice).
title Shayona WhatsApp sender
cd /d "%~dp0"
:loop
echo Shayona WhatsApp sender - keep this window open (minimized is fine). Log: sender.log
node sender.mjs
if errorlevel 1 (
  echo The sender stopped with an error; starting it again in 30 seconds. Close this window to stop.
  timeout /t 30 /nobreak >nul
  goto loop
)
