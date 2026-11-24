param(
    [Parameter(Mandatory=$true)][ValidateSet('plan','change','verify')][string]$Operation,
    [Parameter(Mandatory=$true)][string]$ProjectPath,
    [Parameter(Mandatory=$true)][string]$Identity
)
$ErrorActionPreference = 'Stop'
$payload = [Console]::In.ReadToEnd() | ConvertFrom-Json
$helper = 'HKLM:\SOFTWARE\OEP\ExternalHelper'
$owner = [Security.Principal.WindowsIdentity]::GetCurrent()
try {
    $policy = Get-ItemProperty -LiteralPath $helper -ErrorAction SilentlyContinue
    $helperSid = if ($policy -and $policy.OwnerSid -eq $owner.User.Value -and $policy.HelperSid -match '^S-1-5-21-(?:[0-9]+-){3}[0-9]+$') {
        $policy.HelperSid
    }
} finally { $owner.Dispose() }

if ($Operation -eq 'plan') {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Security.Principal;
public static class OepProjectSid {
    [DllImport("userenv.dll", CharSet = CharSet.Unicode)]
    static extern int DeriveAppContainerSidFromAppContainerName(string name, out IntPtr sid);
    [DllImport("advapi32.dll")] static extern IntPtr FreeSid(IntPtr sid);
    public static string Derive(string name) {
        IntPtr sid;
        Marshal.ThrowExceptionForHR(DeriveAppContainerSidFromAppContainerName(name, out sid));
        try { return new SecurityIdentifier(sid).Value; }
        finally { FreeSid(sid); }
    }
}
'@
    $hash = [Security.Cryptography.SHA256]::Create()
    try {
        $key = [BitConverter]::ToString($hash.ComputeHash([Text.Encoding]::UTF8.GetBytes($ProjectPath.ToLowerInvariant() + ':' + $Identity))).Replace('-', '').ToLowerInvariant()
    } finally { $hash.Dispose() }
    $profile = $key.Substring(0, 32)
    @{ profile = $profile; runtime_sid = [OepProjectSid]::Derive('OEP.Project.' + $profile); helper_sid = [string]$helperSid; helper_access = $null } |
        ConvertTo-Json -Compress
    exit
}

function New-ProjectRule($Sid, $Access, $Rights = 'ReadAndExecute') {
    if (!$Sid) { return }
    $principal = [Security.Principal.SecurityIdentifier]::new([string]$Sid)
    $type = if ($Access -eq 'deny') { 'Deny' } else { 'Allow' }
    [Security.AccessControl.FileSystemAccessRule]::new($principal, $Rights, 'ContainerInherit,ObjectInherit', 'None', $type)
}

function ProjectRules($Grant) {
    if (!$Grant) { return }
    if ($Grant.runtime_sid -notmatch '^S-1-15-2-(?:[0-9]+-){6}[0-9]+$') { throw 'Invalid project runtime SID' }
    $write = 'Write,Delete,DeleteSubdirectoriesAndFiles,ChangePermissions,TakeOwnership'
    New-ProjectRule $Grant.runtime_sid 'deny' $write
    New-ProjectRule $Grant.runtime_sid 'read'
    if ($Grant.helper_sid) {
        if ($Grant.helper_sid -notmatch '^S-1-5-21-(?:[0-9]+-){3}[0-9]+$' -or $Grant.helper_access -notin 'read','deny') {
            throw 'Invalid external-helper grant'
        }
        if ($Grant.helper_access -eq 'deny') {
            New-ProjectRule $Grant.helper_sid 'deny' ($write + ',ReadAndExecute')
        } else {
            New-ProjectRule $Grant.helper_sid 'deny' $write
            New-ProjectRule $Grant.helper_sid 'read'
        }
    }
}

$directory = [IO.DirectoryInfo]::new($ProjectPath)
if (!$directory.Exists -or $directory.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unsafe project directory' }
$dacl = $directory.GetAccessControl([Security.AccessControl.AccessControlSections]::Access)
if ($Operation -eq 'verify') {
    $existing = $dacl.GetAccessRules($true, $false, [Security.Principal.SecurityIdentifier])
    foreach ($rule in @(ProjectRules $payload.old)) {
        if (!($existing | Where-Object {
            $_.IdentityReference -eq $rule.IdentityReference -and $_.AccessControlType -eq $rule.AccessControlType -and
            $_.FileSystemRights -eq $rule.FileSystemRights -and $_.InheritanceFlags -eq $rule.InheritanceFlags -and
            $_.PropagationFlags -eq $rule.PropagationFlags
        })) { throw 'A project permission changed' }
    }
    '{}'
    exit
}
foreach ($rule in @(ProjectRules $payload.old)) {
    $dacl.RemoveAccessRuleSpecific($rule)
}
foreach ($rule in @(ProjectRules $payload.next)) {
    $identities = $dacl.GetAccessRules($true, $false, [Security.Principal.SecurityIdentifier])
    if ($identities | Where-Object { $_.IdentityReference -eq $rule.IdentityReference -and $_.AccessControlType -eq $rule.AccessControlType }) {
        throw 'The project already has a rule for this principal'
    }
    $dacl.AddAccessRule($rule)
}
$directory.SetAccessControl($dacl)
'{}'
