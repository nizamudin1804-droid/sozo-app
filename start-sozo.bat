@echo off
title SOZO App Server
cd /d "%~dp0"
echo Starting SOZO Server on http://localhost:3001 ...
start "" http://localhost:3001
node server/index.js
pause
