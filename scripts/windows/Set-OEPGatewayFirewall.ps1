[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('Add', 'Remove', 'Query')][string]$Action,
    [ValidateRange(1024, 65535)][int]$Port,
    [switch]$RequestElevation
)
# Elevated helper for the built-in LLM gateway's LAN option (DECISIONS 2026-11-30 "Optional LAN access for the
# built-in gateway"). OEP starts it with Start-Process -Verb RunAs for this single step. It keeps exactly one
# inbound rule: TCP on the gateway port, Domain and Private profiles only, from the local subnet only. The Public
# profile is never included. Remove deletes the rule from the local policy store.
$ErrorActionPreference = 'Stop'
$name = 'OEP-LLM-Gateway-LAN'
if ($Action -eq 'Query') {
    try {
        $rules = Get-NetFirewallRule -PolicyStore ActiveStore | Where-Object { $_.Name -eq $name }
        if ($rules | Where-Object { $_.Enabled -eq 'True' }) { 'present' } elseif ($rules) { 'disabled' } else { 'absent' }
        exit 0
    } catch {}
    try {
        $rules = (New-Object -ComObject HNetCfg.FwPolicy2).Rules |
            Where-Object { $_.Name -eq 'OEP LLM Gateway (local network)' }
        if ($rules | Where-Object Enabled) { 'present' } elseif ($rules) { 'disabled' } else { 'absent' }
        exit 0
    } catch { exit 1 }
}
if (!$Port) { exit 5 }
if ($RequestElevation) {
    try {
        $arguments = "-NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File `"$PSCommandPath`" -Action $Action -Port $Port"
        $process = Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -Verb RunAs -Wait -PassThru `
            -WindowStyle Hidden -ArgumentList $arguments
        exit $process.ExitCode
    } catch {
        for ($failure = $_.Exception; $failure; $failure = $failure.InnerException) {
            if ($failure.NativeErrorCode -eq 1223) { exit 1223 }
            if ($failure.NativeErrorCode -gt 0 -and $failure.NativeErrorCode -le 65535) { exit (10000 + $failure.NativeErrorCode) }
        }
        exit 5
    }
}
try {
    $rules = Get-NetFirewallRule -PolicyStore PersistentStore |
        Where-Object { $_.Name -eq $name }
} catch {
    exit 2
}
try {
    if ($rules) { $rules | Remove-NetFirewallRule }
} catch {
    exit 3
}
try {
    if ($Action -eq 'Add') {
        New-NetFirewallRule -Name $name -DisplayName 'OEP LLM Gateway (local network)' `
            -Description 'Lets computers on the local subnet use the OEP LLM gateway. Created by OEP; turn LAN access off in OEP Settings to remove it.' `
            -Direction Inbound -Action Allow -Protocol TCP -LocalPort $Port `
            -Profile Domain, Private -RemoteAddress LocalSubnet | Out-Null
    }
    exit 0
} catch {
    exit 4
}
