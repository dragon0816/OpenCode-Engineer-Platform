$prefix = $env:OEP_RUNTIME_PREFIX
if (!$prefix) { exit 1 }
$count = 0
Get-CimInstance Win32_Process | Where-Object {
    $_.ExecutablePath -and $_.ExecutablePath.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)
} | ForEach-Object {
    Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
    $count++
}
Start-Sleep -Milliseconds 800
$count
