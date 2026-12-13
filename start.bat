@echo off
setlocal
title Hollowmere Game Server
cd /d "%~dp0"

where node >nul 2>&1
if errorlevel 1 goto missing
where npm >nul 2>&1
if errorlevel 1 goto missing
node -e "process.exit(Number(process.versions.node.split('.')[0]) < 18 ? 1 : 0)"
if errorlevel 1 goto missing

if not exist "node_modules\express\package.json" goto install
if not exist "node_modules\qrcode\package.json" goto install
if not exist "node_modules\socket.io\package.json" goto install
goto start

:install
echo Installing Hollowmere dependencies. This needs internet on the first run.
call npm ci --omit=dev
if errorlevel 1 goto failed

:start
echo Keep this window open while playing. Press Ctrl+C to stop the server.
call npm start
if errorlevel 1 goto failed
exit /b 0

:missing
echo Install Node.js 18 or newer with npm, then run this file again.
:failed
pause
exit /b 1
