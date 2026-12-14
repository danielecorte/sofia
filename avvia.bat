@echo off
cd /d "%~dp0frontend"
if exist node_modules\electron\dist\electron.exe (
  start "" node_modules\electron\dist\electron.exe .
) else (
  start "" /b npx electron .
)
