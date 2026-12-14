@echo off
rem Double-click this file to start TITAN WORLD.
title TITAN WORLD
cd /d "%~dp0"

where node >nul 2>nul
if not errorlevel 1 goto found
rem Node.js may have been installed after Windows last refreshed its list of programs.
set "PATH=%ProgramFiles%\nodejs;%PATH%"
where node >nul 2>nul
if not errorlevel 1 goto found
echo.
echo  TITAN WORLD needs Node.js, which is not installed yet.
echo  1. Open https://nodejs.org in your browser.
echo  2. Download the version marked LTS and install it with the default choices.
echo  3. Double-click this file again.
echo.
pause
exit /b 1

:found
if exist "node_modules\vite" goto start
echo.
echo  First start: downloading the parts TITAN WORLD is built from.
echo  This needs the internet and takes a minute or two.
echo.
call npm.cmd install
if errorlevel 1 goto failed

:start
echo.
echo  Starting TITAN WORLD. Your browser will open by itself.
echo  Keep this window open while you play. Close it to stop.
echo.
call npm.cmd run start
if errorlevel 1 goto failed
exit /b 0

:failed
echo.
echo  Something went wrong. The message above says what happened.
echo  README.md has a section called "If something goes wrong".
echo.
pause
exit /b 1
