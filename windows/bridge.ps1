param([int]$MednafenPid, [switch]$ValidateOnly)
$ErrorActionPreference = 'Stop'
$StateFile = Join-Path $PSScriptRoot 'input-state.json'
$Bindings = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot 'bindings.json') | ConvertFrom-Json
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class Goal3Native {
    [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public UIntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public UIntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Sequential)] public struct HARDWAREINPUT { public uint uMsg; public ushort wParamL, wParamH; }
    [StructLayout(LayoutKind.Explicit)] public struct INPUTUNION {
        [FieldOffset(0)] public MOUSEINPUT mi;
        [FieldOffset(0)] public KEYBDINPUT ki;
        [FieldOffset(0)] public HARDWAREINPUT hi;
    }
    [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public INPUTUNION data; }
    [DllImport("user32.dll", SetLastError=true)] static extern uint SendInput(uint count, INPUT[] inputs, int size);
    [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint kind);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
    public static bool IsForeground(uint expected) { uint actual; GetWindowThreadProcessId(GetForegroundWindow(), out actual); return actual == expected; }
    public static int InputSize() { return Marshal.SizeOf(typeof(INPUT)); }
    public static uint ScanCode(uint vk) { return MapVirtualKey(vk, 0); }
    public static void Key(ushort vk, bool extended, bool down) {
        var input = new INPUT(); input.type = 1;
        input.data.ki.wScan = (ushort)MapVirtualKey(vk, 0);
        input.data.ki.dwFlags = 0x0008u | (extended ? 0x0001u : 0u) | (down ? 0u : 0x0002u);
        if (input.data.ki.wScan == 0) throw new InvalidOperationException("Key has no scan code: " + vk);
        if (SendInput(1, new INPUT[] { input }, InputSize()) != 1) throw new InvalidOperationException("SendInput failed: " + Marshal.GetLastWin32Error());
    }
}
'@
$ExpectedSize = if ([IntPtr]::Size -eq 8) { 40 } else { 28 }
if ([Goal3Native]::InputSize() -ne $ExpectedSize) { throw 'Invalid Win32 INPUT layout.' }
if ($ValidateOnly) {
    $Scans = @{}
    foreach ($Slot in $Bindings.PSObject.Properties) {
        foreach ($Button in $Slot.Value.PSObject.Properties) {
            $Key = $Button.Value
            $Scan = [Goal3Native]::ScanCode([uint32]$Key.vk)
            if ($Scan -eq 0) { throw "Key has no scan code: $($Key.vk)" }
            $Id = "$Scan/$([bool]$Key.extended)"
            if ($Scans.ContainsKey($Id)) { throw "Duplicate native scan code: $Id" }
            $Scans[$Id] = $true
        }
    }
    Write-Output "INPUT layout OK: $ExpectedSize bytes; $($Scans.Count) distinct scan codes. No keys were sent."
    exit 0
}
if ($MednafenPid -le 0) { throw 'Mednafen process id is required.' }
$Target = Get-Process -Id $MednafenPid -ErrorAction Stop
$ExpectedExe = Join-Path (Split-Path -Parent $PSScriptRoot) 'runtime\mednafen\mednafen.exe'
if ($Target.Path -ne $ExpectedExe) { throw 'Target must be the private Mednafen runtime.' }
$Pressed = @{}
$State = $null
$LastStamp = [DateTime]::MinValue
try {
    while (!(Get-Process -Id $MednafenPid -ErrorAction SilentlyContinue).HasExited) {
        $Desired = @{}
        $Stamp = [System.IO.File]::GetLastWriteTimeUtc($StateFile)
        if ($Stamp -ne $LastStamp) {
            try { $State = [System.IO.File]::ReadAllText($StateFile) | ConvertFrom-Json; $LastStamp = $Stamp } catch { $State = $null }
        }
        $Fresh = ([DateTime]::UtcNow - $Stamp).TotalSeconds -lt 1
        if ($Fresh -and $State.connected -and [Goal3Native]::IsForeground([uint32]$MednafenPid)) {
            foreach ($Slot in $Bindings.PSObject.Properties) {
                $SlotData = $State.slots.PSObject.Properties[$Slot.Name].Value
                foreach ($Button in $Slot.Value.PSObject.Properties) {
                    if ($SlotData -and $SlotData.PSObject.Properties[$Button.Name].Value -eq $true) {
                        $Key = $Button.Value
                        $Desired[[string]$Key.vk] = $Key
                    }
                }
            }
        }
        foreach ($Id in @($Pressed.Keys | Where-Object { !$Desired.ContainsKey($_) })) {
            $Key = $Pressed[$Id]; [Goal3Native]::Key([ushort]$Key.vk, [bool]$Key.extended, $false); $Pressed.Remove($Id)
        }
        foreach ($Id in @($Desired.Keys | Where-Object { !$Pressed.ContainsKey($_) })) {
            $Key = $Desired[$Id]; [Goal3Native]::Key([ushort]$Key.vk, [bool]$Key.extended, $true); $Pressed[$Id] = $Key
        }
        Start-Sleep -Milliseconds 8
        if (!(Get-Process -Id $MednafenPid -ErrorAction SilentlyContinue)) { break }
    }
} finally {
    foreach ($Key in $Pressed.Values) { [Goal3Native]::Key([ushort]$Key.vk, [bool]$Key.extended, $false) }
}
