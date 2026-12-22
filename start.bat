@echo off
title ASCENSO AI — HRMS & Talent Portal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Please install Node.js 22+ from https://nodejs.org
  pause
  exit /b 1
)
echo Starting ASCENSO AI server at http://localhost:3000 ...
start "" http://localhost:3000
node server.js
pause
