@echo off
title RemoteSupport relay server
cd /d "%~dp0.."
if not exist node_modules (
  echo Node.js is required: https://nodejs.org
)
node server\server.js --port 4100 --host 0.0.0.0
pause
