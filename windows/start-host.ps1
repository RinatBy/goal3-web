$ErrorActionPreference = 'Stop'
$Project = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $Project
& (Join-Path $PSScriptRoot 'prepare.ps1')
$Node = (Get-Command node -ErrorAction Stop).Source
if (!(Test-Path -LiteralPath (Join-Path $Project 'node_modules\ws\package.json'))) {
    & npm.cmd ci --ignore-scripts --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw 'Dependency installation failed.' }
}
if (Get-NetTCPConnection -LocalPort 8088 -State Listen -ErrorAction SilentlyContinue) { throw 'Port 8088 is in use. Close the previous Goal3 host first.' }
$Agent = $null; $Game = $null; $Bridge = $null
try {
    $Agent = Start-Process -FilePath $Node -ArgumentList 'host-agent.js' -WorkingDirectory $Project -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $Project 'host.log') -RedirectStandardError (Join-Path $Project 'host-error.log')
    $Ready = $false
    for ($i=0; $i -lt 40; $i++) {
        try { $Health = Invoke-RestMethod 'http://127.0.0.1:8088/api/health' -TimeoutSec 1; if ($Health.mode -eq 'local-host') { $Ready = $true; break } } catch { }
        Start-Sleep -Milliseconds 250
    }
    if (!$Ready) { throw 'The local host service did not start. See host-error.log.' }
    $Runtime = Join-Path $Project 'runtime\mednafen'
    $Game = Start-Process -FilePath (Join-Path $Runtime 'mednafen.exe') -ArgumentList '-video.fs','0','goal_3_test_002f3.nesm' -WorkingDirectory $Runtime -PassThru
    $BridgeArgs = '-NoProfile -ExecutionPolicy Bypass -File "' + (Join-Path $PSScriptRoot 'bridge.ps1') + '" -MednafenPid ' + $Game.Id
    $Bridge = Start-Process -FilePath 'powershell.exe' -ArgumentList $BridgeArgs -WorkingDirectory $Project -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $Project 'bridge.log') -RedirectStandardError (Join-Path $Project 'bridge-error.log')
    Start-Process 'http://127.0.0.1:8088'
    Write-Host 'Create a room on the local page, share the Mednafen window, enable input, then focus Mednafen.'
    Write-Host 'Closing Mednafen stops the local host helpers. Escape closes Mednafen.'
    $Game.WaitForExit()
} finally {
    foreach ($Process in @($Agent,$Bridge)) { if ($Process -and !$Process.HasExited) { Stop-Process -Id $Process.Id -ErrorAction SilentlyContinue } }
    [System.IO.File]::WriteAllText((Join-Path $PSScriptRoot 'input-state.json'), '{"connected":false,"slots":{}}')
}
