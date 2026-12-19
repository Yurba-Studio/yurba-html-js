# Copies what the projects use from the V8 and ANGLE work folders into deps, so the work folders can be deleted.
# Run after building V8 or ANGLE again; parts that aren't built are skipped.
param([string[]]$Variants = @('x64.release', 'x64.lite', 'x86.lite'),
      [string]$V8Build = '', [string]$AngleBuild = '', [string]$Out = '',
      # keep the build folders of the variants other than x64.release (by default they go once exported)
      [switch]$KeepBuild)

$ErrorActionPreference = 'Stop'
$workspace = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
if (-not $V8Build) { $V8Build = if ($env:YURBA_V8BUILD) { $env:YURBA_V8BUILD } else { Join-Path $workspace 'v8build' } }
if (-not $AngleBuild) { $AngleBuild = if ($env:YURBA_ANGLEBUILD) { $env:YURBA_ANGLEBUILD } else { Join-Path $workspace 'anglebuild' } }
if (-not $Out) { $Out = Join-Path $workspace 'deps' }
$Variants = @($Variants | ForEach-Object { $_ -split ',' } | Where-Object { $_ })

function Copy-Tree([string]$from, [string]$to) {
    New-Item -ItemType Directory -Force -Path $to | Out-Null
    # only newer files; robocopy exit codes below 8 are success
    robocopy $from $to /E /XO /NFL /NDL /NJH /NJS /NP | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "robocopy $from -> $to failed ($LASTEXITCODE)" }
    $global:LASTEXITCODE = 0
}
function Copy-File([string]$from, [string]$toDir) {
    New-Item -ItemType Directory -Force -Path $toDir | Out-Null
    Copy-Item -LiteralPath $from -Destination $toDir -Force
}

$v8 = Join-Path $V8Build 'v8'
if (Test-Path (Join-Path $v8 'include\v8.h')) {
    Copy-Tree (Join-Path $v8 'include') (Join-Path $Out 'v8\include')
    Get-ChildItem (Join-Path $v8 'LICENSE*') | ForEach-Object { Copy-File $_.FullName (Join-Path $Out 'v8') }
    foreach ($v in $Variants) {
        $src = Join-Path $v8 "out\$v"
        $lib = Join-Path $src 'obj\v8_monolith.lib'
        if (-not (Test-Path $lib)) { Write-Host "V8 $v`: not built, skipped"; continue }
        $dst = Join-Path $Out "v8\out\$v"
        Copy-File $lib (Join-Path $dst 'obj')
        Copy-Tree (Join-Path $src 'gen\include') (Join-Path $dst 'gen\include')
        Copy-File (Join-Path $src 'args.gn') $dst
        Write-Host ("V8 {0}: {1:N0} MB" -f $v, ((Get-Item $lib).Length / 1MB))
        # 2 to 3 GB of objects and symbols each, only needed to rebuild a variant incrementally; build.cmd writes
        # args.gn again, and these variants are rarely rebuilt, so their next build is simply a full one
        if ($v -ne 'x64.release' -and -not $KeepBuild) { Remove-Item -LiteralPath $src -Recurse -Force; Write-Host "V8 $v`: build folder removed" }
    }
    $icu = Join-Path $v8 'third_party\icu\source'
    foreach ($f in @('test\testdata\LineBreakTest.txt', 'data\unidata\ppucd.txt', 'data\unidata\NormalizationTest.txt')) {
        $p = Join-Path $icu $f
        if (Test-Path $p) { Copy-File $p (Join-Path $Out 'icu') }
    }
    Get-ChildItem (Join-Path $v8 'third_party\icu\LICENSE*') -ErrorAction SilentlyContinue |
        ForEach-Object { Copy-File $_.FullName (Join-Path $Out 'icu') }
} else {
    Write-Host "no V8 in $v8, skipped"
}

$angle = Join-Path $AngleBuild 'angle'
$angleOut = Join-Path $angle 'out\Release'
if (Test-Path (Join-Path $angleOut 'libGLESv2.dll')) {
    foreach ($f in @('libEGL.dll', 'libGLESv2.dll')) { Copy-File (Join-Path $angleOut $f) (Join-Path $Out 'angle') }
    Copy-File (Join-Path $angle 'LICENSE') (Join-Path $Out 'angle')
    $vk = Join-Path $angle 'third_party\vulkan-headers\src\include'
    if (Test-Path $vk) { Copy-Tree $vk (Join-Path $Out 'angle\vulkan-headers\include') }
    Write-Host 'ANGLE: libEGL.dll, libGLESv2.dll'
} else {
    Write-Host "no ANGLE build in $angleOut, skipped"
}
Write-Host "deps: $Out"
