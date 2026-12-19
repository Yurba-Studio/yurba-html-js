@echo off
rem Builds libEGL.dll and libGLESv2.dll into angle\out\Release. Argument: compile jobs (default 8).
setlocal
set JOBS=%1
if "%JOBS%"=="" set JOBS=8
call "%~dp0..\v8\env.cmd"
if "%YURBA_ANGLEBUILD%"=="" for %%i in ("%~dp0..\..\..\anglebuild") do set "YURBA_ANGLEBUILD=%%~fi"
set DEPOT_TOOLS_UPDATE=0
cd /d "%YURBA_ANGLEBUILD%\angle"
if not exist out\Release mkdir out\Release
copy /y "%~dp0args.gn" out\Release\args.gn >nul
call gn gen out\Release
if errorlevel 1 (echo GN_FAILED & exit /b 1)
call autoninja -C out\Release libEGL libGLESv2 -j %JOBS%
if errorlevel 1 (echo BUILD_FAILED & exit /b 1)
echo BUILD_DONE
