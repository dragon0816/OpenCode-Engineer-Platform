[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('Add', 'Remove')][string]$Action,
    [Parameter(Mandatory)][ValidateRange(1024, 65535)][int]$Port
)
# Elevated helper for the built-in LLM gateway's LAN option (DECISIONS 2026-11-30 "Optional LAN access for the
# built-in gateway"). OEP starts it with Start-Process -Verb RunAs for this single step. It keeps exactly one
# inbound rule: TCP on the gateway port, Domain and Private profiles only, from the local subnet only. The Public
# profile is never included. Remove deletes the rule. Exit 0 on success, 1 otherwise.
$ErrorActionPreference = 'Stop'
$name = 'OEP-LLM-Gateway-LAN'
try {
    Get-NetFirewallRule -Name $name -ErrorAction SilentlyContinue | Remove-NetFirewallRule
    if ($Action -eq 'Add') {
        New-NetFirewallRule -Name $name -DisplayName 'OEP LLM Gateway (local network)' `
            -Description 'Lets computers on the local subnet use the OEP LLM gateway. Created by OEP; turn LAN access off in OEP Settings to remove it.' `
            -Direction Inbound -Action Allow -Protocol TCP -LocalPort $Port `
            -Profile Domain, Private -RemoteAddress LocalSubnet | Out-Null
    }
    exit 0
} catch {
    exit 1
}
