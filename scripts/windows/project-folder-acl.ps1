param(
    [Parameter(Mandatory=$true)][ValidateSet('change','verify')][string]$Operation,
    [Parameter(Mandatory=$true)][string]$ProjectPath,
    [Parameter(Mandatory=$true)][string]$Identity
)
$ErrorActionPreference = 'Stop'
$payload = [Console]::In.ReadToEnd() | ConvertFrom-Json
# The plan (the profile name and the accounts) is made in workers/files/windows_project.py, without compiled code.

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

# Serialize a retry with an earlier worker, including when a host job would not let Python contain its child.
$key = [Text.Encoding]::UTF8.GetBytes($ProjectPath.ToUpperInvariant() + ':' + $Identity)
$hash = [Security.Cryptography.SHA256]::Create()
try { $lockName = 'Local\OEP.Project.ACL.' + [BitConverter]::ToString($hash.ComputeHash($key)).Replace('-', '') }
finally { $hash.Dispose() }
$mutex = [Threading.Mutex]::new($false, $lockName)
$locked = $false
try {
    try { $locked = $mutex.WaitOne() } catch [Threading.AbandonedMutexException] { $locked = $true }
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
            if ($payload.restore -and ($identities | Where-Object {
                $_.IdentityReference -eq $rule.IdentityReference -and $_.AccessControlType -eq $rule.AccessControlType -and
                $_.FileSystemRights -eq $rule.FileSystemRights -and $_.InheritanceFlags -eq $rule.InheritanceFlags -and
                $_.PropagationFlags -eq $rule.PropagationFlags
            })) { continue }
            [Console]::Error.WriteLine('OEP-ACL-CONFLICT')
            throw 'The project already has a rule for this principal'
        }
        $dacl.AddAccessRule($rule)
    }
    if ($payload.restore) {
        # A stopped propagation can leave descendants behind even if the root already has its old rules.
        $dacl.SetSecurityDescriptorBinaryForm($dacl.GetSecurityDescriptorBinaryForm(), [Security.AccessControl.AccessControlSections]::Access)
    }
    [Console]::Out.WriteLine('changing')
    [Console]::Out.Flush()
    $directory.SetAccessControl($dacl)
    '{}'
} catch {
    $cause = $_.Exception.GetBaseException()
    $win32 = $cause.HResult -band 0xffff
    if ($win32 -in 32,33) { [Console]::Error.WriteLine('OEP-ACL-BUSY') }
    if ($cause -is [UnauthorizedAccessException] -or $win32 -in 5,1314) {
        [Console]::Error.WriteLine('OEP-ACL-DENIED')
    }
    throw
}
finally {
    if ($locked) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
