param([string]$Account = '', [int]$Rows = 10)

# Read-only live check of OEP's Outlook driver on a PC with classic Outlook (for example TP401555). It uses the same
# functions as OEP (scripts/windows/outlook-mail.ps1): lists the stores, then yesterday's Inbox of the primary mailbox (or
# -Account) in this PC's time zone, as a count and redacted rows. It never sends, saves, moves or marks anything, and
# prints no body text, no full subjects and no full addresses. Run it in Windows PowerShell 5.1 (powershell.exe):
#   powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts\windows\outlook-smoke.ps1

$ErrorActionPreference = 'Stop'
if ($PSVersionTable.PSVersion.Major -ne 5) { throw 'Run this in Windows PowerShell 5.1 (powershell.exe), not PowerShell 7.' }
. "$PSScriptRoot\outlook-mail.ps1"

function Hide-Text([string]$text, [int]$keep) {
    if (!$text) { return '' }
    if ($text.Length -le $keep) { return ('*' * $text.Length) }
    return $text.Substring(0, $keep) + ('*' * [Math]::Min(8, $text.Length - $keep))
}

function Hide-Address([string]$address) {
    if ($address -notmatch '^([^@]+)@(.+)$') { return (Hide-Text $address 1) }
    $domain = $Matches[2] -replace '^[^.]+', '***'
    return $Matches[1].Substring(0, 1) + '***@' + $domain
}

$culture = [Globalization.CultureInfo]::CurrentCulture
$started = Get-Date
try {
    $app = Get-OutlookApplication ''
    $session = $app.Session
    $stores = Get-OutlookStores $session
    Write-Output ("Outlook {0}; culture {1}; time zone {2}; stores {3}" -f $app.Version, $culture.Name, [TimeZoneInfo]::Local.Id, $stores.Count)
    foreach ($store in $stores) {
        Write-Output ("  store: kind={0} primary={1} name={2}" -f $store.kind, $store.primary, (Hide-Text $store.name 2))
    }
    $chosen = @($stores | Where-Object { if ($Account) { $_.name -eq $Account -or $_.address -eq $Account } else { $_.primary } })
    if (!$chosen.Count) { throw 'No matching store.' }
    # Yesterday from local midnight to local midnight, as OEP computes it for 「昨天」.
    $todayLocal = [datetime]::Today
    $start = $todayLocal.AddDays(-1).ToUniversalTime()
    $end = $todayLocal.ToUniversalTime()
    Write-Output ("Filter: [ReceivedTime] >= '{0}' AND [ReceivedTime] < '{1}'" -f (Format-OutlookFilterDate $start $culture), (Format-OutlookFilterDate $end $culture))
    $smokePlan = [pscustomobject]@{ operation = 'search'; stores = @($chosen[0].storeId); folder = 'inbox'
        start = $start.ToString('yyyy-MM-ddTHH:mm:ss.fffZ', [Globalization.CultureInfo]::InvariantCulture)
        end = $end.ToString('yyyy-MM-ddTHH:mm:ss.fffZ', [Globalization.CultureInfo]::InvariantCulture); limit = 200 }
    $smokeResult = Search-OutlookMail $session $smokePlan $culture ''
    $smokeRows = @($smokeResult.rows)
    $unread = @($smokeRows | Where-Object { $_.unread }).Count
    $exchange = @($smokeRows | Where-Object { $_.senderAddress -and $_.senderAddress -notmatch '^/O=' }).Count
    Write-Output ("Yesterday's Inbox: {0} messages ({1} unread, {2} with an SMTP sender address){3}" -f $smokeRows.Count, $unread, $exchange,
        $(if ($smokeResult.more) { ', more not listed' } else { '' }))
    foreach ($row in ($smokeRows | Select-Object -First $Rows)) {
        $local = ([datetime]::Parse($row.receivedAt, [Globalization.CultureInfo]::InvariantCulture)).ToLocalTime()
        Write-Output ("  {0:HH:mm}  from {1}  subject {2} ({3} chars)  has attachments {4}" -f $local, (Hide-Address $row.senderAddress),
            (Hide-Text $row.subject 2), $row.subject.Length, $row.hasAttachments)
    }
    # Timing of the heaviest common search: every mailbox except PST files ("all"), the last 7 days, limit 50. OEP's
    # technical timeout per operation is 45 s. Only the count and the time are printed.
    $timedStores = @($stores | Where-Object { $_.kind -ne 'pst' } | ForEach-Object { $_.storeId })
    $nowUtc = [datetime]::UtcNow
    $timedPlan = [pscustomobject]@{ operation = 'search'; stores = $timedStores; folder = 'inbox'
        start = $nowUtc.AddDays(-7).ToString('yyyy-MM-ddTHH:mm:ss.fffZ', [Globalization.CultureInfo]::InvariantCulture)
        end = $nowUtc.ToString('yyyy-MM-ddTHH:mm:ss.fffZ', [Globalization.CultureInfo]::InvariantCulture); limit = 50 }
    $timedWatch = [Diagnostics.Stopwatch]::StartNew()
    $timedResult = Search-OutlookMail $session $timedPlan $culture ''
    $timedRows = @($timedResult.rows)
    $withSnippet = @($timedRows | Where-Object { $_.snippet }).Count
    Write-Output ("All mailboxes, last 7 days, limit 50: {0} rows from {1} stores ({2} with a snippet){3} in {4:N1} s (timeout 45 s)" -f
        $timedRows.Count, $timedStores.Count, $withSnippet, $(if ($timedResult.more) { ', more not listed' } else { '' }),
        $timedWatch.Elapsed.TotalSeconds)
    Write-Output ("Done in {0:N1} s. Nothing was changed." -f ((Get-Date) - $started).TotalSeconds)
} catch {
    Write-Output ("Failed: {0} ({1})" -f (Get-FailureCode $_), $_.Exception.Message)
    exit 1
}
