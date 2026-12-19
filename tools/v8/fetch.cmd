@echo off
rem Fetches depot_tools and V8, syncs and patches it. Run once; ~10 GB.
setlocal
call "%~dp0env.cmd"
if not exist "%YURBA_V8BUILD%\depot_tools" (
    git clone https://chromium.googlesource.com/chromium/tools/depot_tools.git "%YURBA_V8BUILD%\depot_tools" || exit /b 1
)
set DEPOT_TOOLS_UPDATE=1
cd /d "%YURBA_V8BUILD%"
call gclient --version
if not exist "%YURBA_V8BUILD%\v8" call fetch --no-history v8 || exit /b 1
copy /y "%~dp0gclient.txt" "%YURBA_V8BUILD%\.gclient" >nul
call "%~dp0sync.cmd" || exit /b 1
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0apply-patches.ps1" || exit /b 1
echo FETCH_DONE
