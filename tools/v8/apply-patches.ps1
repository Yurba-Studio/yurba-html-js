# Copies the patched V8 15.6.75.8 files in patches\ over the checkout; run it again after sync.cmd.
# The changes are marked "YurbaBrowser:" or "local:"; for another V8 version carry them over by hand.
param([string]$Work = '')

$ErrorActionPreference = 'Stop'
if (-not $Work) { $Work = if ($env:YURBA_V8BUILD) { $env:YURBA_V8BUILD } else { [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..\v8build')) } }
$v8 = Join-Path $Work 'v8'
$version = Get-Content (Join-Path $v8 'include\v8-version.h') -Raw
$parts = foreach ($n in 'MAJOR_VERSION', 'MINOR_VERSION', 'BUILD_NUMBER', 'PATCH_LEVEL') {
    if ($version -match "#define V8_$n (\d+)") { $Matches[1] } else { '?' }
}
$found = $parts -join '.'
if ($found -ne '15.6.75.8') {
    throw "the patches are for V8 15.6.75.8, the checkout is ${found}: carry the marked changes over by hand"
}
$patches = Join-Path $PSScriptRoot 'patches'
Get-ChildItem $patches -Recurse -File | ForEach-Object {
    $rel = $_.FullName.Substring($patches.Length + 1)
    Copy-Item $_.FullName (Join-Path $v8 $rel) -Force
    Write-Host "patched $rel"
}
