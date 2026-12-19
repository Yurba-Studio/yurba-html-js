@echo off
rem Syncs V8 15.6.75.8. Run apply-patches.ps1 after it: a sync undoes the patches.
setlocal
call "%~dp0env.cmd"
set DEPOT_TOOLS_UPDATE=0
set GIT_CACHE_PATH=
cd /d "%YURBA_V8BUILD%"
call gclient sync --no-history -D --force --revision v8@4b33f15d4d172248a95629d6aa9917b20a79ad76 -j 8 || exit /b 1
rem drop what builds never read: git history, Rust debug symbols, the download cache (trim.sh)
"%ProgramFiles%\Git\bin\bash.exe" "%~dp0trim.sh" || exit /b 1
echo SYNC_DONE
