@echo off
node "%~dp0..\bin\guard.mjs" gh %*
exit /b %ERRORLEVEL%
