param([int]$ProcessId, [string]$Created, [switch]$Stop)
$found = Get-Process -Id $ProcessId -ErrorAction SilentlyContinue
if (!$PSBoundParameters.ContainsKey("Created")) {
    if ($found) { $found.StartTime.ToFileTimeUtc() } else { 'none' }
    exit 0
}
if (!$found) { 'gone'; exit 0 }
$handle = $null
try { $handle = $found.Handle } catch {}
if (!$handle) {
    if (Get-Process -Id $ProcessId -ErrorAction SilentlyContinue) { 'unknown' } else { 'gone' }
    exit 0
}
if ($found.StartTime.ToFileTimeUtc() -ne [decimal]$Created) { 'gone'; exit 0 }
if ($Stop) {
    Stop-Process -InputObject $found -Force -ErrorAction SilentlyContinue
    $null = Wait-Process -InputObject $found -Timeout 10 -ErrorAction SilentlyContinue
}
if ($found.HasExited) { 'gone' } else { 'running' }
