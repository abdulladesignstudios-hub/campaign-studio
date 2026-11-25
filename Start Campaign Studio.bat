@echo off
rem Opens Campaign Studio. If it's already running, this just brings up the window.
set "APP=%~dp0app\main.py"
set "PYW=%LOCALAPPDATA%\Programs\Python\Python314\pythonw.exe"
if exist "%PYW%" (
  start "" "%PYW%" "%APP%"
  exit /b
)
where pyw >nul 2>nul && (
  start "" pyw -3 "%APP%"
  exit /b
)
start "" pythonw "%APP%"
