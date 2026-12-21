@echo off
setlocal
cd /d "%~dp0"
set "PY=C:\Espressif\tools\python\v5.5.6\venv\Scripts\python.exe"
if not exist "%PY%" set "PY=python"
"%PY%" -B -c "import urllib.request; r=urllib.request.urlopen('http://127.0.0.1:8765/',timeout=0.7); assert b'IoT Lab' in r.read()" >nul 2>nul
if not errorlevel 1 (
  start "" http://127.0.0.1:8765/
  exit /b
)
"%PY%" -B monitor.py --open
if errorlevel 1 pause
