@echo off
setlocal EnableExtensions
cd /d "%~dp0"
title GLB Studio Launcher
set "LOG=%TEMP%\glb-studio-launch.log"
echo [%date% %time%] START > "%LOG%"

echo.
echo ==========================================
echo   GLB Studio - GLB screenshot workbench
echo ==========================================
echo.

rem --- Locate Node.js: PATH first, then common install dirs ---
set "NODE_DIR="
where node >nul 2>nul
if not errorlevel 1 goto HAVE_NODE

if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_DIR=%ProgramFiles%\nodejs"
if not defined NODE_DIR if exist "%ProgramFiles(x86)%\nodejs\node.exe" set "NODE_DIR=%ProgramFiles(x86)%\nodejs"
if not defined NODE_DIR if exist "%LOCALAPPDATA%\Programs\Nodejs\node.exe" set "NODE_DIR=%LOCALAPPDATA%\Programs\Nodejs"
if not defined NODE_DIR if exist "D:\nodejs\node.exe" set "NODE_DIR=D:\nodejs"
for /d %%D in ("%USERPROFILE%\.workbuddy\binaries\node\versions\*") do if not defined NODE_DIR if exist "%%~D\node.exe" set "NODE_DIR=%%~D"

if not defined NODE_DIR goto NO_NODE
set "PATH=%NODE_DIR%;%PATH%"

:HAVE_NODE
echo [%date% %time%] HAVE_NODE >> "%LOG%"
if not exist "node_modules\vite\bin\vite.js" goto INSTALL
goto PORTCHECK

:INSTALL
echo First run: installing dependencies...
call npm install
if errorlevel 1 goto INSTALL_FAIL

:PORTCHECK
echo [%date% %time%] PORTCHECK >> "%LOG%"
netstat -ano | findstr ":5179" | findstr "LISTENING" >nul
if not errorlevel 1 goto ALREADY_RUNNING

echo Starting server: http://127.0.0.1:5179
echo Browser opens in a few seconds. Close this window to stop the server.
echo.
echo [%date% %time%] STARTING_DEV >> "%LOG%"
start "" /min cmd /c "ping -n 4 127.0.0.1 >nul & rundll32 url.dll,FileProtocolHandler http://127.0.0.1:5179/?agents=6"
call npm run dev -- --strictPort
echo.
echo Server stopped.
pause
exit /b 0

:NO_NODE
echo [%date% %time%] NO_NODE >> "%LOG%"
echo [ERROR] Node.js not found. Install Node 18+ or check D:\nodejs.
pause
exit /b 1

:INSTALL_FAIL
echo [%date% %time%] INSTALL_FAIL >> "%LOG%"
echo [ERROR] npm install failed. Check your network and try again.
pause
exit /b 1

:ALREADY_RUNNING
echo [%date% %time%] ALREADY_RUNNING >> "%LOG%"
echo [INFO] Port 5179 is already listening. The workbench may be running.
echo Open http://127.0.0.1:5179 directly.
echo If another program occupies the port, close it and run this script again.
start "" /min cmd /c "rundll32 url.dll,FileProtocolHandler http://127.0.0.1:5179/?agents=6"
pause
exit /b 0
