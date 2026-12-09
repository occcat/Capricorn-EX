@echo off
setlocal
cd /d "%~dp0..\host"
if "%~1"=="" (
  node dist\cli.js enroll-voice "..\voices\capri-reference.wav"
) else (
  node dist\cli.js enroll-voice "%~1"
)
pause
