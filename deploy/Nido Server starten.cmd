@echo off
chcp 65001 >nul
title Nido Server
cd /d "%~dp0.."
where node >nul 2>nul || (
  echo Nido braucht Node.js ab Version 24: https://nodejs.org
  pause
  exit /b 1
)
if not exist node_modules (
  echo Erster Start: Bausteine werden geladen, das dauert ein paar Minuten ...
  call npm ci --ignore-scripts || (pause & exit /b 1)
)
if not exist admin\dist (
  call npm run build || (pause & exit /b 1)
)
start "" /min cmd /c "timeout /t 4 >nul & start http://localhost:8080"
:start
call npm run start
rem Code 75: Nido hat sich gerade selbst aktualisiert und will neu starten
if %errorlevel%==75 (
  echo Update eingespielt, Nido startet neu ...
  goto start
)
pause
