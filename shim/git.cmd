@echo off
node "%~dp0..\bin\guard.mjs" git %*
exit /b %ERRORLEVEL%
