param(
    [string[]]$Keyword = @(),
    [string]$To = '',
    [string]$Cc = '',
    [string]$Subject = '',
    [string]$Body = '',
    [ValidateSet('Inbox', 'Sent', 'Drafts', 'Deleted')][string[]]$Folders = @('Inbox', 'Sent'),
    [int]$Days = 0,
    [int]$MaxThreads = 20,
    [string]$OutDir = 'outlook-msg',
    [switch]$List,
    [switch]$LoadOnly
)

# OEP no-send Outlook helper for the oep-office-automation Skill (owner decision 2026-12-10). The main assistant runs it
# with its agent terminal in the conversation's work folder, as the owner, when the oep_outlook_* tools failed or cannot
# express the task. Windows PowerShell 5.1 (Marshal.GetActiveObject). It finds the mail threads that mention a keyword,
# saves the latest mail of each thread as .msg into -OutDir, and saves ONE new draft with those files attached. It never
# sends, deletes or moves mail and never prints a mail body. Output is one line of JSON.
#   powershell -NoProfile -ExecutionPolicy Bypass -File oep-outlook-draft.ps1 -Keyword Sample -List
#   powershell -NoProfile -ExecutionPolicy Bypass -File oep-outlook-draft.ps1 -Keyword Sample -To a@example.com -Subject "Threads"
# The file is ASCII only: Windows PowerShell 5.1 reads a script without a byte order mark in the ANSI code page.
# Functions take the Outlook application as an argument so tests drive them with a synthetic object model
# (tests/fixtures/outlook/fake-outlook-draft.ps1, -LoadOnly).

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$script:olFolder = @{ Inbox = 6; Sent = 5; Drafts = 16; Deleted = 3 }
$script:olMSG = 3
$script:olMailItem = 0
$script:olMailClass = 43
# Chinese reply and forward prefixes (traditional and simplified reply, answer, forward, send-on), as code points.
$script:cjkPrefixes = @(
    ([string][char]0x56DE + [char]0x8986), ([string][char]0x7B54 + [char]0x8986), ([string][char]0x56DE + [char]0x590D),
    ([string][char]0x8F49 + [char]0x5BC4), ([string][char]0x8F6C + [char]0x53D1), ([string][char]0x8F49 + [char]0x9001),
    ([string][char]0x8F6C + [char]0x9001))

function Release-OepCom($value) {
    if ($null -ne $value -and [Runtime.InteropServices.Marshal]::IsComObject($value)) {
        [void][Runtime.InteropServices.Marshal]::ReleaseComObject($value)
    }
}

# The subject without reply and forward prefixes (RE:, FW:, FWD:, AW:, WG:, SV:, the Chinese ones, with ASCII or
# full-width colons, repeated), trimmed and lower-cased: the thread key when Outlook gives no ConversationID.
function ConvertTo-OepThreadSubject([string]$text) {
    if ($null -eq $text) { return '' }
    $value = $text.Trim()
    $words = @('re', 'fw', 'fwd', 'aw', 'wg', 'sv', 'vs', 'tr') + $script:cjkPrefixes
    $colon = '[:' + [char]0xFF1A + ']'
    $pattern = '^(?:\[[^\]]{0,40}\]\s*)?(?:' + (($words | ForEach-Object { [regex]::Escape($_) }) -join '|') + ')\s*(?:\[\d+\])?\s*' + $colon + '\s*'
    for ($i = 0; $i -lt 20; $i++) {
        $next = [regex]::Replace($value, $pattern, '', 'IgnoreCase')
        if ($next -eq $value) { break }
        $value = $next.Trim()
    }
    return ([regex]::Replace($value, '\s+', ' ')).ToLowerInvariant()
}

function Get-OepThreadKey([string]$conversationId, [string]$subject) {
    if ($conversationId) { return 'conversation:' + $conversationId }
    return 'subject:' + (ConvertTo-OepThreadSubject $subject)
}

# One row per thread: the latest by time. Rows are objects with Key and Time.
function Select-OepLatestPerThread($rows, [int]$max) {
    $latest = [ordered]@{}
    foreach ($row in @($rows)) {
        if ($null -eq $row) { continue }
        if (-not $latest.Contains($row.Key) -or $row.Time -gt $latest[$row.Key].Time) { $latest[$row.Key] = $row }
    }
    $picked = @($latest.Values | Sort-Object -Property Time -Descending)
    if ($max -gt 0 -and $picked.Count -gt $max) { $picked = @($picked[0..($max - 1)]) }
    return , $picked
}

# DASL filters for Items.Restrict: phrase match on subject and body first, then substring match, quotes doubled.
function Get-OepKeywordFilter([string]$keyword, [ValidateSet('phrase', 'like')][string]$mode) {
    $value = $keyword.Replace("'", "''")
    $fields = @('urn:schemas:httpmail:subject', 'urn:schemas:httpmail:textdescription')
    $parts = foreach ($field in $fields) {
        if ($mode -eq 'phrase') { '"' + $field + '" ci_phrasematch ''' + $value + '''' }
        else { '"' + $field + '" like ''%' + $value + '%''' }
    }
    return '@SQL=' + ($parts -join ' OR ')
}

# a***@example.com: enough to recognise an address in the answer without repeating it.
function Hide-OepAddress([string]$address) {
    if (-not $address) { return '' }
    return (($address -split '[;,]') | ForEach-Object {
        $part = $_.Trim()
        if ($part -match '^([^@\s])[^@\s]*@(.+)$') { $Matches[1] + '***@' + $Matches[2] } elseif ($part) { '***' }
    }) -join '; '
}

function ConvertTo-OepFileName([string]$text, [int]$index) {
    $name = if ($text) { $text } else { 'mail' }
    $name = [regex]::Replace($name, '[\\/:*?"<>|\x00-\x1F]', '_').Trim(' .')
    if ($name.Length -gt 60) { $name = $name.Substring(0, 60).Trim(' .') }
    return ('{0:D2}-{1}.msg' -f $index, $name)
}

function Get-OepFailureCode($failure) {
    $exception = $failure.Exception
    while ($null -ne $exception) {
        if ($exception.Message -match '^OEP:([a-z-]+)$') { return $Matches[1] }
        $hr = '{0:X8}' -f $exception.HResult
        if ($hr -in @('80004004', '80070005')) { return 'outlook-blocked' }
        if ($hr -in @('80010001', '8001010A', '80010100')) { return 'outlook-security-prompt' }
        if ($hr -ceq '80080005') { return 'outlook-elevation' }
        if ($hr -in @('800401E3', '800706BA', '800706BE')) { return 'outlook-not-running' }
        $exception = $exception.InnerException
    }
    return 'outlook-failed'
}

function Get-OepOutlook {
    if ($null -eq [Type]::GetTypeFromProgID('Outlook.Application')) { throw [InvalidOperationException]::new('OEP:outlook-not-installed') }
    try { return [Runtime.InteropServices.Marshal]::GetActiveObject('Outlook.Application') } catch { }
    try { return New-Object -ComObject Outlook.Application } catch { throw [InvalidOperationException]::new('OEP:outlook-not-running') }
}

# The folder and all its subfolders, depth first.
function Get-OepFolderTree($folder, [int]$depth = 0) {
    $folder
    if ($depth -ge 12) { return }
    $children = $null
    try { $children = $folder.Folders } catch { return }
    foreach ($child in @($children)) { Get-OepFolderTree $child ($depth + 1) }
}

# Mail items of one folder that mention the keyword: Restrict with a phrase match, then a substring match, then a scan
# of subjects (some stores, such as some PST files, reject DASL content filters).
function Find-OepKeywordItems($folder, [string]$keyword, [datetime]$since) {
    $items = $folder.Items
    $found = $null
    foreach ($mode in @('phrase', 'like')) {
        try { $found = @($items.Restrict((Get-OepKeywordFilter $keyword $mode))); break } catch { $found = $null }
    }
    if ($null -eq $found) {
        $needle = $keyword.ToLowerInvariant()
        $found = @(foreach ($item in @($items)) {
            try { if ([string]$item.Subject -and ([string]$item.Subject).ToLowerInvariant().Contains($needle)) { $item } } catch { }
        })
    }
    foreach ($item in $found) {
        try {
            if ($item.Class -ne $script:olMailClass) { continue }
            $time = $item.ReceivedTime
            if ($since -ne [datetime]::MinValue -and $time -lt $since) { continue }
            $item
        } catch { }
    }
}

function Invoke-OepOutlookDraft($app, [string[]]$keywords, [string]$to, [string]$cc, [string]$subject, [string]$body,
    [string[]]$folders, [int]$days, [int]$maxThreads, [string]$outDir, [bool]$listOnly) {
    $keywords = @($keywords | Where-Object { $_ -and $_.Trim() } | ForEach-Object { $_.Trim() })
    if (-not $keywords.Count) { throw [InvalidOperationException]::new('OEP:keyword-required') }
    if (-not $listOnly -and -not $to.Trim()) { throw [InvalidOperationException]::new('OEP:recipient-required') }
    $since = if ($days -gt 0) { (Get-Date).AddDays(-$days) } else { [datetime]::MinValue }
    $namespace = $app.GetNamespace('MAPI')
    $rows = New-Object System.Collections.ArrayList
    $seen = @{}
    $searched = 0
    foreach ($store in @($namespace.Stores)) {
        foreach ($name in $folders) {
            $root = $null
            try { $root = $store.GetDefaultFolder($script:olFolder[$name]) } catch { continue }
            foreach ($folder in @(Get-OepFolderTree $root)) {
                $searched++
                foreach ($keyword in $keywords) {
                    foreach ($item in @(Find-OepKeywordItems $folder $keyword $since)) {
                        $entry = [string]$item.EntryID
                        if ($seen.ContainsKey($entry)) { continue }
                        $seen[$entry] = $true
                        $conversation = ''
                        try { $conversation = [string]$item.ConversationID } catch { }
                        [void]$rows.Add([pscustomobject]@{ Key = (Get-OepThreadKey $conversation ([string]$item.Subject)); Time = $item.ReceivedTime
                            Subject = [string]$item.Subject; EntryID = $entry; StoreID = [string]$store.StoreID })
                    }
                }
            }
        }
    }
    $threads = Select-OepLatestPerThread $rows $maxThreads
    $summary = [ordered]@{ ok = $true; foldersSearched = $searched; matches = $rows.Count; threads = $threads.Count
        threadSubjects = @($threads | ForEach-Object { $_.Subject }) }
    if ($listOnly) { return $summary }
    if (-not $threads.Count) { $summary.ok = $false; $summary.error = 'no-matching-mail'; return $summary }
    $folderPath = if ([IO.Path]::IsPathRooted($outDir)) { $outDir } else { Join-Path (Get-Location).Path $outDir }
    [void](New-Item -ItemType Directory -Force -Path $folderPath)
    $files = @()
    $index = 0
    foreach ($thread in $threads) {
        $index++
        $path = Join-Path $folderPath (ConvertTo-OepFileName $thread.Subject $index)
        $mail = $namespace.GetItemFromID($thread.EntryID, $thread.StoreID)
        try { $mail.SaveAs($path, $script:olMSG) } finally { Release-OepCom $mail }
        $files += $path
    }
    $draft = $null
    $check = $null
    try {
        $draft = $app.CreateItem($script:olMailItem)
        $draft.To = $to
        if ($cc) { $draft.CC = $cc }
        $draft.Subject = $subject
        $draft.Body = $body
        foreach ($file in $files) { [void]$draft.Attachments.Add($file) }
        $draft.Save()
        # Read the saved draft back: recipients, attachment count and the folder it is in.
        $check = $namespace.GetItemFromID($draft.EntryID)
        $summary.draft = [ordered]@{ subject = [string]$check.Subject; to = (Hide-OepAddress ([string]$check.To))
            attachments = [int]$check.Attachments.Count; folder = [string]$check.Parent.Name; sent = [bool]$check.Sent }
        $summary.savedFiles = @($files | ForEach-Object { Join-Path $outDir (Split-Path $_ -Leaf) })
    } finally {
        Release-OepCom $check
        Release-OepCom $draft
    }
    return $summary
}

if ($LoadOnly) { return }
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false) } catch { }
$app = $null
try {
    $app = Get-OepOutlook
    $result = Invoke-OepOutlookDraft $app $Keyword $To $Cc $Subject $Body $Folders $Days $MaxThreads $OutDir $List.IsPresent
    [Console]::Out.WriteLine(($result | ConvertTo-Json -Depth 5 -Compress))
} catch {
    [Console]::Out.WriteLine((@{ ok = $false; error = (Get-OepFailureCode $_) } | ConvertTo-Json -Compress))
    exit 1
} finally {
    Release-OepCom $app
    [GC]::Collect()
    [GC]::WaitForPendingFinalizers()
}
