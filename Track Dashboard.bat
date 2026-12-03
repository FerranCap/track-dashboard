@echo off
cd /d "%~dp0"
python scripts\launch_desktop.py
if errorlevel 1 pause
