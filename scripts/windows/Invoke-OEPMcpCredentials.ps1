# The actions that need Windows Credential Manager run in scripts/windows/oep_credentials.py: PowerShell has no cmdlet
# for it, and compiling C# for it at run time is flagged by company antivirus. What is left uses classes .NET provides.
param([Parameter(Mandatory)][ValidateSet('Protect','Unprotect','ReadUser','WriteUser')][string]$Action)
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$inputData = [Console]::In.ReadToEnd() | ConvertFrom-Json
switch ($Action) {
    { $_ -in @('Protect','Unprotect') } {
        Add-Type -AssemblyName System.Security
        $bytes = [Convert]::FromBase64String($inputData.value)
        $scope = [Security.Cryptography.DataProtectionScope]::CurrentUser
        $result = if ($Action -eq 'Protect') { [Security.Cryptography.ProtectedData]::Protect($bytes, $null, $scope) }
            else { [Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, $scope) }
        [Convert]::ToBase64String($result)
    }
    'WriteUser' { [Environment]::SetEnvironmentVariable($inputData.name, $inputData.value, 'User') }
    'ReadUser' {
        $values = @{}
        foreach ($name in $inputData.names) {
            $value = [Environment]::GetEnvironmentVariable($name, 'User')
            if ($value) { $values[$name] = $value }
        }
        $values | ConvertTo-Json -Compress
    }
}
