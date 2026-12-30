@echo off
setlocal
where node >nul 2>&1 || (echo Install Node.js 22.19 or later first. & pause & exit /b 1)
node "%~dp0setup-host.mjs" %*
if errorlevel 1 (pause & exit /b 1)
pause
