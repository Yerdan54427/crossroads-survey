@echo off
cd /d "%~dp0"
if not exist ".local-v5\env\Scripts\python.exe" (
  echo Local V5 runtime is missing. See the V5 deployment guide.
  if exist "dist\vehicle\index.html" start "" "dist\vehicle\index.html"
  pause
  exit /b 1
)
".local-v5\env\Scripts\python.exe" -X utf8 -B bridge\v5_app.py
if errorlevel 1 pause
