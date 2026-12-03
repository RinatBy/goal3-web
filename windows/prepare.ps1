$ErrorActionPreference = 'Stop'
$Project = Split-Path -Parent $PSScriptRoot
$Runtime = Join-Path $Project 'runtime\mednafen'
$Source = Join-Path (Split-Path -Parent $Project) '0948h7_7'
$ExpectedSha = '14051a7d4b3a4608263f267c7b306411582b227863205f1d79167bd3c6921628'
if (!(Test-Path -LiteralPath (Join-Path $Runtime 'mednafen.exe'))) {
    if (!(Test-Path -LiteralPath (Join-Path $Source 'mednafen.exe'))) { throw 'Original Mednafen H7 folder was not found.' }
    New-Item -ItemType Directory -Force -Path $Runtime | Out-Null
    Copy-Item -Path (Join-Path $Source '*') -Destination $Runtime -Recurse
}
$Rom = Join-Path $Runtime 'goal_3_test_002f3.nesm'
if (!(Test-Path -LiteralPath $Rom)) { throw 'ROM was not found in the private runtime folder.' }
if ((Get-FileHash -LiteralPath $Rom -Algorithm SHA256).Hash.ToLowerInvariant() -ne $ExpectedSha) { throw 'ROM SHA-256 does not match the supplied game.' }
$Base = Join-Path $Runtime 'mednafen-09x.cfg'
$Backup = Join-Path $Runtime 'mednafen-09x.original.cfg'
if (!(Test-Path -LiteralPath $Backup)) { Copy-Item -LiteralPath $Base -Destination $Backup }
$Lines = [System.Collections.Generic.List[string]]::new()
foreach ($Line in [System.IO.File]::ReadAllLines($Backup)) {
    if ($Line -match '^command\.exit ') { $Lines.Add('command.exit keyboard 27'); continue }
    if ($Line -match '^(command\.\S+)\s+(.*)$') {
        $Key = $Matches[1]
        $Safe = @($Matches[2] -split '~' | Where-Object { $_ -match '\+(alt|ctrl|shift)' })
        $Lines.Add($Key + ' ' + ($Safe -join '~'))
        continue
    }
    if ($Line -match '^video\.fs ') { $Lines.Add('video.fs 0'); continue }
    $Lines.Add($Line)
}
[System.IO.File]::WriteAllLines($Base, $Lines, [System.Text.UTF8Encoding]::new($false))
$Bindings = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot 'bindings.json') | ConvertFrom-Json
$Override = [System.Collections.Generic.List[string]]::new()
$Override.Add('; Browser guest controls. Port 1 remains the original host gamepad.')
foreach ($Slot in $Bindings.PSObject.Properties) {
    $Override.Add("nes.input.port$($Slot.Name) gamepad")
    foreach ($Button in $Slot.Value.PSObject.Properties) {
        $Override.Add("nes.input.port$($Slot.Name).gamepad.$($Button.Name) keyboard $($Button.Value.sdl)")
    }
}
$Pg = Join-Path $Runtime 'pgconfig'
New-Item -ItemType Directory -Force -Path $Pg | Out-Null
[System.IO.File]::WriteAllLines((Join-Path $Pg 'goal_3_test_002f3.nes.cfg'), $Override, [System.Text.Encoding]::ASCII)
Write-Host 'Private runtime prepared. Original supplied folder and host gamepad mapping preserved.'
Write-Host '88 distinct bindings: NES ports 2-12. Escape exits; Alt+Shift+1 configures the host gamepad.'
