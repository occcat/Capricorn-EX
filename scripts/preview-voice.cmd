@echo off
setlocal
cd /d "%~dp0..\host"
node dist\cli.js test-voice %*
