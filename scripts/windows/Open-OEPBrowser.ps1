param([switch]$WritePairingFile)
if (!$WritePairingFile) {
    Start-Process -FilePath $env:OEP_BROWSER_URL -ErrorAction Stop
    exit 0
}
$ErrorActionPreference = 'Stop'
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
$acl = [Security.AccessControl.FileSecurity]::new()
$acl.SetAccessRuleProtection($true, $false)
$acl.SetAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid, 'FullControl', 'Allow'))
$file = [IO.FileStream]::new($env:OEP_PAIR_FILE, 'CreateNew', [Security.AccessControl.FileSystemRights]::Write, 'None', 4096, 'None', $acl)
try {
  $bytes = [Text.Encoding]::ASCII.GetBytes($env:OEP_BROWSER_URL)
  $file.Write($bytes, 0, $bytes.Length)
} finally { $file.Dispose() }
