# Synthetic stand-in for scripts/windows/external-helper-job.ps1 in the packaged desktop end-to-end test, selected
# with OEP_DESKTOP_E2E=1 and OEP_TEST_HELPER_SUPERVISOR. It speaks the same request and receipt protocol. Like the
# real supervisor it admits one operation at a time (here per data folder) and turns a concurrent one away with exit
# code 10. Version and sign-in probes run fake-cli.mjs on the executable of the OEP process that asked, with a
# minimal environment, so a desktop OEP.exe needs ELECTRON_RUN_AS_NODE to run it as Node.
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false, $true)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false, $true)

function Quote-Argument([string]$Value) {
    $result = [Text.StringBuilder]::new('"')
    $slashes = 0
    foreach ($character in $Value.ToCharArray()) {
        if ($character -eq '\') { $slashes++; continue }
        if ($character -eq '"') { [void]$result.Append('\', $slashes * 2 + 1) }
        elseif ($slashes) { [void]$result.Append('\', $slashes) }
        [void]$result.Append($character)
        $slashes = 0
    }
    [void]$result.Append('\', $slashes * 2).Append('"')
    $result.ToString()
}

$held = $false
$mutex = $null
try {
    $request = [Console]::ReadLine() | ConvertFrom-Json
    $sha = [Security.Cryptography.SHA256]::Create()
    $scope = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes(([string]$request.dataRoot).ToLowerInvariant())))
    $mutex = [Threading.Mutex]::new($false, 'Global\OEP.ExternalHelper.Test.' + $scope.Replace('-', '').Substring(0, 32))
    try { $held = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $held = $true }
    if (!$held) { exit 10 }
    # The real supervisor compiles its native launcher on every start. Hold the boundary for a comparable time.
    Start-Sleep -Milliseconds 1500
    $versions = @{ codex_cli = '1.2.3'; claude_code = '1.2.3'; cursor_agent = '2026.11.22-e9042b2'; gemini_cli = '1.2.3' }
    $provider = [string]$request.provider
    if (!$versions.ContainsKey($provider)) { exit 1 }
    $cli = Join-Path $PSScriptRoot 'fake-cli.mjs'
    $pin = @{ version = $versions[$provider]; sha256 = (Get-FileHash -LiteralPath $cli -Algorithm SHA256).Hash.ToLowerInvariant() }
    if ($request.operation -ceq 'inspect') {
        $result = @{ isolation = 'verified'; pin = $pin; copyRoot = (Join-Path $request.dataRoot 'synthetic-helper-runs') }
    } else {
        if ($request.operation -cnotin @('version', 'status')) { exit 1 }
        if ($request.pin.version -cne $pin.version -or $request.pin.sha256 -cne $pin.sha256) { exit 1 }
        $owner = Get-Process -Id ([int]$request.owner)
        $info = [Diagnostics.ProcessStartInfo]::new($owner.Path)
        $info.Arguments = ((@($cli, $provider, 'normal') + @($request.arguments)) | ForEach-Object { Quote-Argument $_ }) -join ' '
        $info.UseShellExecute = $false
        $info.CreateNoWindow = $true
        $info.RedirectStandardOutput = $true
        $info.StandardOutputEncoding = [Text.UTF8Encoding]::new($false)
        $info.WorkingDirectory = $env:TEMP
        $info.EnvironmentVariables.Clear()
        foreach ($name in @('SystemRoot', 'WINDIR', 'TEMP', 'TMP')) { $info.EnvironmentVariables[$name] = [Environment]::GetEnvironmentVariable($name) }
        $info.EnvironmentVariables['ELECTRON_RUN_AS_NODE'] = '1'
        $process = [Diagnostics.Process]::Start($info)
        $output = $process.StandardOutput.ReadToEndAsync()
        if (!$process.WaitForExit(15000)) { $process.Kill(); exit 1 }
        $result = @{ exit = $process.ExitCode; members = 1; orphans = 0; stderr = $null
            stdout = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($output.Result)) }
    }
    [Console]::WriteLine(($result | ConvertTo-Json -Depth 5 -Compress))
} catch {
    exit 1
} finally {
    if ($held) { $mutex.ReleaseMutex() }
    if ($mutex) { $mutex.Dispose() }
}
