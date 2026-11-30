@echo off
rem Installs the native GPU engine's Python environment into local\.venv
rem (pyopencl + numpy, pinned versions). Needs Python 3.10+ and a GPU driver with OpenCL.
title BitKeys GPU setup
cd /d "%~dp0"

where python >nul 2>nul
if errorlevel 1 (
  echo Python was not found. Install Python 3.10 or newer and run this file again.
  pause
  exit /b 1
)

if not exist ".venv\Scripts\python.exe" (
  echo Creating the Python environment...
  python -m venv .venv
  if errorlevel 1 goto fail
)

echo Installing pyopencl and numpy...
".venv\Scripts\python.exe" -m pip install --disable-pip-version-check -r gpu\requirements.txt
if errorlevel 1 goto fail

echo Checking the GPU engine (kernel build + self-test, a few seconds of GPU load)...
".venv\Scripts\python.exe" -W ignore gpu\engine.py selftest
if errorlevel 1 goto fail

echo.
echo Done. The GPU engine is ready, run start.bat.
pause
exit /b 0

:fail
echo.
echo Setup failed, see the messages above.
pause
exit /b 1
