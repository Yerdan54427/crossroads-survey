@echo off
cd /d "%~dp0"
python -X utf8 -B simulation\friday\scenario_server.py
if errorlevel 1 pause
