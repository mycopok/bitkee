@echo off
rem Starts the local BitKeys site and opens it in the browser.
rem The site is served from the "build" folder on 127.0.0.1 only.
title BitKeys (local)
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found. Install Node.js and run this file again.
  pause
  exit /b 1
)

if not exist "build\index.html" (
  echo The "build" folder is missing. Run local\build.bat first.
  pause
  exit /b 1
)

node local\serve.mjs --open
if errorlevel 1 pause
