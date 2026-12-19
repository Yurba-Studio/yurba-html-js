@echo off
rem Fetches ANGLE and the dependencies of its D3D11 build; depot_tools come from the V8 work folder.
setlocal
call "%~dp0..\v8\env.cmd"
if "%YURBA_ANGLEBUILD%"=="" for %%i in ("%~dp0..\..\..\anglebuild") do set "YURBA_ANGLEBUILD=%%~fi"
if not exist "%YURBA_ANGLEBUILD%\angle" (
    git clone https://chromium.googlesource.com/angle/angle.git "%YURBA_ANGLEBUILD%\angle" || exit /b 1
)
cd /d "%YURBA_ANGLEBUILD%\angle"
git checkout e5913a587ddb3e4798a697bfbec4a2883adf4181 || exit /b 1
copy /y "%~dp0gclient.txt" .gclient >nul
set DEPOT_TOOLS_UPDATE=0
set GIT_CACHE_PATH=
call gclient sync --no-history -j 4 || exit /b 1
echo FETCH_DONE
