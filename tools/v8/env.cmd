@echo off
rem Keeps depot_tools and every cache in the work folder, so nothing goes to C: or the user profile.
if "%YURBA_V8BUILD%"=="" for %%i in ("%~dp0..\..\..\v8build") do set "YURBA_V8BUILD=%%~fi"
if not exist "%YURBA_V8BUILD%\tmp" mkdir "%YURBA_V8BUILD%\tmp"
set "PATH=%YURBA_V8BUILD%\depot_tools;%PATH%"
set DEPOT_TOOLS_WIN_TOOLCHAIN=0
set "TEMP=%YURBA_V8BUILD%\tmp"
set "TMP=%YURBA_V8BUILD%\tmp"
set "VPYTHON_VIRTUALENV_ROOT=%YURBA_V8BUILD%\vpython-root"
set "CIPD_CACHE_DIR=%YURBA_V8BUILD%\cipd-cache"
rem GN finds Visual Studio 2026 by this
if "%vs2026_install%"=="" for /f "usebackq delims=" %%i in (`"%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe" -latest -prerelease -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath`) do set "vs2026_install=%%i"
