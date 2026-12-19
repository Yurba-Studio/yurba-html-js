@echo off
rem Builds v8_monolith.lib in v8\out\<variant> and makes it linkable by MSVC code (finish-lib.ps1):
rem   build.cmd x64.release   with JIT and WebAssembly (the browser, YURBA_JS_ENGINE=v8 on x64)
rem   build.cmd x64.lite      jitless, no WebAssembly (YURBA_JS_ENGINE=v8lite)
rem   build.cmd x86.lite      32-bit jitless (the x86-lite preset)
rem Second argument: compile jobs (default 8). Then run tools\export-deps.ps1.
setlocal
set OUT=%1
if "%OUT%"=="" set OUT=x64.release
set JOBS=%2
if "%JOBS%"=="" set JOBS=8
if not exist "%~dp0args\%OUT%.gn" (echo no args\%OUT%.gn & exit /b 1)
call "%~dp0env.cmd"
set DEPOT_TOOLS_UPDATE=0
cd /d "%YURBA_V8BUILD%\v8"
if not exist "out\%OUT%" mkdir "out\%OUT%"
copy /y "%~dp0args\%OUT%.gn" "out\%OUT%\args.gn" >nul
call buildtools\win\gn.exe gen "out\%OUT%"
if errorlevel 1 (echo GN_FAILED & exit /b 1)
third_party\ninja\ninja.exe -C "out\%OUT%" v8_monolith -j %JOBS% -k 0
if errorlevel 1 (echo BUILD_FAILED & exit /b 1)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0finish-lib.ps1" -Out %OUT% || exit /b 1
echo BUILD_DONE
