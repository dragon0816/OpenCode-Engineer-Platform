param([Parameter(Mandatory)][ValidateSet('Protect','Unprotect','Save','Read','ReadUser','WriteUser','ReadTargets','WriteTarget')][string]$Action)
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$inputData = [Console]::In.ReadToEnd() | ConvertFrom-Json
if ($Action -in @('Save','Read','ReadTargets','WriteTarget')) {
    Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

public static class OepMcpCredentials {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct Credential {
        public uint Flags, Type;
        public string Target, Comment;
        public System.Runtime.InteropServices.ComTypes.FILETIME Written;
        public uint Size;
        public IntPtr Blob;
        public uint Persist, AttributeCount;
        public IntPtr Attributes;
        public string Alias, User;
    }

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CredRead(string target, uint type, uint flags, out IntPtr pointer);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CredWrite(ref Credential credential, uint flags);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CredDelete(string target, uint type, uint flags);
    [DllImport("advapi32.dll")]
    private static extern void CredFree(IntPtr pointer);

    public static string Read(string target) {
        IntPtr pointer;
        if (!CredRead(target, 1, 0, out pointer)) {
            if (Marshal.GetLastWin32Error() == 1168) return null;
            throw new Win32Exception();
        }
        try {
            var credential = (Credential)Marshal.PtrToStructure(pointer, typeof(Credential));
            if (credential.Size == 0) return "";
            var bytes = new byte[credential.Size];
            try {
                Marshal.Copy(credential.Blob, bytes, 0, bytes.Length);
                return Encoding.UTF8.GetString(bytes);
            } finally { Array.Clear(bytes, 0, bytes.Length); }
        } finally { CredFree(pointer); }
    }

    public static void Write(string target, string value) {
        var bytes = Encoding.UTF8.GetBytes(value);
        var pinned = GCHandle.Alloc(bytes, GCHandleType.Pinned);
        try {
            var credential = new Credential { Type = 1, Target = target, Persist = 2,
                Blob = pinned.AddrOfPinnedObject(), Size = (uint)bytes.Length };
            if (!CredWrite(ref credential, 0)) throw new Win32Exception();
        } finally { Array.Clear(bytes, 0, bytes.Length); pinned.Free(); }
    }

    public static void Delete(string target) {
        if (!CredDelete(target, 1, 0) && Marshal.GetLastWin32Error() != 1168) throw new Win32Exception();
    }
}
'@
}
switch ($Action) {
    { $_ -in @('Protect','Unprotect') } {
        Add-Type -AssemblyName System.Security
        $bytes = [Convert]::FromBase64String($inputData.value)
        $scope = [Security.Cryptography.DataProtectionScope]::CurrentUser
        $result = if ($Action -eq 'Protect') { [Security.Cryptography.ProtectedData]::Protect($bytes, $null, $scope) }
            else { [Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, $scope) }
        [Convert]::ToBase64String($result)
    }
    'Save' { [OepMcpCredentials]::Write(('OEP/MCP/' + $inputData.name), $inputData.value) }
    'WriteUser' { [Environment]::SetEnvironmentVariable($inputData.name, $inputData.value, 'User') }
    { $_ -in @('Read','ReadUser') } {
        $values = @{}
        foreach ($name in $inputData.names) {
            $value = if ($Action -eq 'Read' -and $name -notlike 'OEP_MCP_OAUTH_*') {
                [OepMcpCredentials]::Read(('OEP/MCP/' + $name))
            }
            if (!$value) { $value = [Environment]::GetEnvironmentVariable($name, 'User') }
            if ($value) { $values[$name] = $value }
        }
        $values | ConvertTo-Json -Compress
    }
    'ReadTargets' {
        $values = @{}
        foreach ($entry in $inputData.entries) {
            $value = [OepMcpCredentials]::Read($entry.target)
            if ($null -eq $value -and $inputData.allowUserEnvironment) {
                $value = [Environment]::GetEnvironmentVariable($entry.name, 'User')
            }
            if ($null -ne $value) { $values[$entry.name] = $value }
        }
        $values | ConvertTo-Json -Compress
    }
    'WriteTarget' {
        if ($null -eq $inputData.value) { [OepMcpCredentials]::Delete($inputData.target) }
        else { [OepMcpCredentials]::Write($inputData.target, $inputData.value) }
    }
}
