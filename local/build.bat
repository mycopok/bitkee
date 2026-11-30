@echo off
rem Rebuilds everything from source inside Docker containers (nothing is installed on the PC):
rem   1. Rust tests + WASM module  -> public\wasm
rem   2. React site                -> build
rem Requires Docker Desktop to be running.
title BitKeys build
cd /d "%~dp0\.."

docker info >nul 2>nul
if errorlevel 1 (
  echo Docker is not running. Start Docker Desktop and run this file again.
  pause
  exit /b 1
)

echo [1/3] Build container...
docker build -q -t bitkee-wasm wasm\btc_wasm
if errorlevel 1 goto fail

echo [2/3] Rust tests + WASM...
docker run --rm -v "%cd%:/src" -v bitkee-target:/target -v bitkee-cargo:/usr/local/cargo/registry bitkee-wasm
if errorlevel 1 goto fail

echo [3/3] Site...
docker run --rm -v "%cd%:/src" -v bitkee-node-modules:/src/node_modules -w /src -e GENERATE_SOURCEMAP=false node:24-slim sh -c "npm ci --ignore-scripts --no-audit --no-fund && npm run build"
if errorlevel 1 goto fail

echo.
echo Done. Run start.bat to open the site.
pause
exit /b 0

:fail
echo.
echo Build failed, see the messages above.
pause
exit /b 1
