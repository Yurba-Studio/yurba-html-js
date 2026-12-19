# Makes v8_monolith.lib linkable by MSVC code: drops PartitionAlloc's allocator shim (the embedder has its own)
# and adds __cdecl entry points for cppgc's preserve_most functions. ninja's library is kept as v8_monolith.full.lib.
param([string]$Out = 'x64.release', [string]$Work = $env:YURBA_V8BUILD)
$ErrorActionPreference = 'Stop'
if (-not $Work) { $Work = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..\v8build')) }
$vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
$bin = Split-Path (& $vswhere -latest -prerelease -products * -find 'VC\Tools\MSVC\*\bin\Hostx64\x64\lib.exe' | Select-Object -First 1)
$obj = "$Work\v8\out\$Out\obj"
$full = "$obj\v8_monolith.full.lib"
$lib = "$obj\v8_monolith.lib"
# a new ninja library (its time differs from the stamp) replaces the kept one
$stamp = Join-Path $obj 'v8_monolith.finished'
$made = if (Test-Path $stamp) { Get-Content $stamp } else { '' }
if ((Test-Path $lib) -and ((Get-Item $lib).LastWriteTimeUtc.Ticks.ToString() -ne $made -or -not (Test-Path $full))) {
    if (Test-Path $full) { Remove-Item $full }
    Rename-Item $lib 'v8_monolith.full.lib'
}
$shims = "$Work\msvc_shims"
New-Item -ItemType Directory -Force $shims | Out-Null
Copy-Item "$PSScriptRoot\msvc_shims\gen.py" $shims -Force
& "$bin\dumpbin.exe" /linkermember:1 $full | Select-String '@cppgc@@CU' | ForEach-Object { ($_ -split '\s+')[-1] } |
    Sort-Object -Unique | Set-Content -Encoding ascii "$shims\pm_syms.txt"
Push-Location $shims
python gen.py pm_syms.txt
$env:MSYS_NO_PATHCONV = '1'
& "$Work\v8\third_party\llvm-build\Release+Asserts\bin\clang-cl.exe" /c /O2 /MD /Zl /std:c++17 preserve_most.cc /Fopreserve_most.obj
Pop-Location
# Temporal (v8_enable_temporal_support) is Rust: its crates and the Rust standard library are .rlib files that ninja
# doesn't put into the library. They go in here, with clang's builtins (half-float conversions Rust's core calls),
# so the embedder links one library as before; their metadata members (lib.rmeta, only rustc reads them) are left out.
$rust = @()
$sysroot = Get-ChildItem "$Work\v8\out\$Out\local_rustc_sysroot\lib\rustlib\*\lib" -Directory -ErrorAction SilentlyContinue
if ($sysroot) {
    $rust += Get-ChildItem $obj -Recurse -Filter *.rlib | ForEach-Object FullName
    $rust += Get-ChildItem $sysroot.FullName -Filter *.rlib |
        Where-Object { $_.Name -notmatch '^lib(test|getopts|profiler_builtins)_' } | ForEach-Object FullName
    $arch = if ($Out -like 'x86*') { 'i386' } else { 'x86_64' }
    $rust += Get-ChildItem "$Work\v8\third_party\llvm-build\Release+Asserts\lib\clang\*\lib\windows\clang_rt.builtins-$arch.lib" |
        Select-Object -First 1 | ForEach-Object FullName
    "rust: $($rust.Count) libraries"
}
$p = 'obj/third_party/partition_alloc/src/partition_alloc/allocator_shim/'
& "$bin\lib.exe" /NOLOGO "/OUT:$lib" "/REMOVE:${p}allocator_shim_win_static.obj" "/REMOVE:${p}winheap_stubs_win.obj" `
    "/REMOVE:${p}allocator_shim_default_dispatch_to_partition_alloc.obj" "/REMOVE:${p}allocator_shim_dispatch_to_noop_on_free.obj" `
    /REMOVE:lib.rmeta $full "$shims\preserve_most.obj" $rust
if ($LASTEXITCODE) { throw "lib.exe failed ($LASTEXITCODE)" }
(Get-Item $lib).LastWriteTimeUtc.Ticks.ToString() | Set-Content $stamp
"done: $lib"
