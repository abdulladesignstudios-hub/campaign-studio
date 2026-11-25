@echo off
title Building Campaign Studio installer
cd /d "%~dp0"
set PY=python
where py >nul 2>nul && set PY=py -3
%PY% -c "import PyInstaller" 2>nul || %PY% -m pip install pyinstaller
%PY% installer\build.py
echo.
echo The installer is in the "release" folder.
pause
