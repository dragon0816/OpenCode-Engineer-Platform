$ErrorActionPreference = 'Stop'
Add-Type -Path (Join-Path $PSScriptRoot 'system-proxy-helper.cs') -ReferencedAssemblies 'System.Web.Extensions.dll'
[SystemProxyHelper]::Main()
