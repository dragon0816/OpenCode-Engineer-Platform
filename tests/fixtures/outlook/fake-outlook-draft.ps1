param([string]$Stage)

# Drives scripts/windows/oep-outlook-draft.ps1 with a synthetic Outlook object model (no COM, no real mail): two stores,
# a store without a Sent folder, a subfolder, a folder whose Restrict refuses phrase matching, one that refuses every DASL
# filter, a meeting item and threads with and without a ConversationID. Every Send() call is logged; there must be none.
. "$PSScriptRoot/../../../scripts/windows/oep-outlook-draft.ps1" -LoadOnly

class FakeCollection : System.Collections.IEnumerable {
    [System.Collections.Generic.List[object]]$Values = [System.Collections.Generic.List[object]]::new()
    [int]$Count = 0
    [object] Item([int]$index) { return $this.Values[$index - 1] }
    [object] Add([object]$value) { $this.Values.Add($value); $this.Count = $this.Values.Count; return $value }
    [System.Collections.IEnumerator] GetEnumerator() { return $this.Values.GetEnumerator() }
}

class FakeItems : System.Collections.IEnumerable {
    [object[]]$Entries = @()
    [string]$Refuses = ''
    [object] Restrict([string]$filter) {
        $script:log.Add('restrict:' + $filter)
        if ($this.Refuses -eq 'all' -or ($this.Refuses -eq 'phrase' -and $filter -match 'ci_phrasematch')) { throw 'DASL filter refused' }
        if ($filter -notmatch "(?:ci_phrasematch '|like '%)([^'%]+)") { throw 'unexpected filter' }
        $needle = $Matches[1].ToLowerInvariant()
        return @($this.Entries | Where-Object { ([string]$_.Subject + ' ' + [string]$_.Body).ToLowerInvariant().Contains($needle) })
    }
    [System.Collections.IEnumerator] GetEnumerator() { return ([System.Collections.IEnumerable]$this.Entries).GetEnumerator() }
}

$script:log = [Collections.Generic.List[string]]::new()
$script:byId = @{}

function New-Mail([string]$id, [string]$subject, [string]$body, [datetime]$time, [string]$conversation, [int]$class = 43) {
    $mail = [pscustomobject]@{ EntryID = $id; Subject = $subject; Body = $body; ReceivedTime = $time; ConversationID = $conversation; Class = $class }
    $mail | Add-Member ScriptMethod SaveAs { param($path, $type) $script:log.Add("saveas:$($this.EntryID):$type"); [IO.File]::WriteAllText($path, "synthetic msg $($this.EntryID)") }
    $mail | Add-Member ScriptMethod Send { $script:log.Add('SEND CALLED') }
    $script:byId[$id] = $mail
    return $mail
}

function New-Folder([string]$name, $mails, $children = @(), [string]$refuses = '') {
    $items = [FakeItems]::new()
    $items.Entries = @($mails)
    $items.Refuses = $refuses
    return [pscustomobject]@{ Name = $name; Items = $items; Folders = @($children) }
}

$base = Get-Date '2026-12-01T09:00:00'
$projects = New-Folder 'Projects' @(
    (New-Mail 'm-b2' 'RE: Sample Widget report' 'reply' $base.AddDays(3) ''),
    (New-Mail 'm-other' 'Lunch' 'nothing here' $base.AddDays(4) '')) @() 'phrase'
$inbox = New-Folder 'Inbox' @(
    (New-Mail 'm-a1' 'Sample Widget kickoff' 'first' $base 'conv-a'),
    (New-Mail 'm-b1' 'Sample Widget report' 'numbers' $base.AddDays(1) ''),
    (New-Mail 'm-meeting' 'Sample Widget review' 'meeting' $base.AddDays(5) 'conv-m' 53)) @($projects)
$sent = New-Folder 'Sent Items' @((New-Mail 'm-a2' 'RE: Sample Widget kickoff' 'answer' $base.AddDays(2) 'conv-a'))
$drafts = New-Folder 'Drafts' @()
$archiveInbox = New-Folder 'Inbox' @(
    (New-Mail 'm-c1' (([string][char]0x56DE + [char]0x8986) + [char]0xFF1A + ' Sample Widget pricing') 'old' $base.AddDays(-10) ''),
    (New-Mail 'm-c-old' 'FW: sample widget PRICING' 'older' $base.AddDays(-20) '')) @() 'all'

$primary = [pscustomobject]@{ StoreID = 'store-primary'; DisplayName = 'owner@example.com' }
$primary | Add-Member ScriptMethod GetDefaultFolder { param($id) switch ($id) { 6 { $inbox } 5 { $sent } 16 { $drafts } default { throw 'no folder' } } }
$archive = [pscustomobject]@{ StoreID = 'store-archive'; DisplayName = 'Archive' }
$archive | Add-Member ScriptMethod GetDefaultFolder { param($id) if ($id -eq 6) { $archiveInbox } else { throw [Runtime.InteropServices.COMException]::new('no folder') } }

$namespace = [pscustomobject]@{ Stores = @($primary, $archive) }
$namespace | Add-Member ScriptMethod GetItemFromID { param($entry, $store) $script:log.Add("get:$entry"); $script:byId[$entry] }
$app = [pscustomobject]@{}
$app | Add-Member ScriptMethod GetNamespace { param($name) $namespace }
$app | Add-Member ScriptMethod CreateItem {
    param($type)
    $script:log.Add("create:$type")
    $draft = [pscustomobject]@{ EntryID = ''; To = ''; CC = ''; Subject = ''; Body = ''; Attachments = [FakeCollection]::new(); Parent = $drafts; Sent = $false }
    $draft | Add-Member ScriptMethod Save { $this.EntryID = 'draft-1'; $script:byId['draft-1'] = $this; $script:log.Add('save') }
    $draft | Add-Member ScriptMethod Send { $script:log.Add('SEND CALLED') }
    $draft
}

$result = [ordered]@{}
$result.subjects = @(@('RE: FW: Sample', 'Re:Fw:  Sample  Text', 'AW: WG: x', ([string][char]0x8F49 + [char]0x5BC4 + ': ' + [char]0x56DE + [char]0x8986 + [char]0xFF1A + 'Hello'),
    '[EXT] RE: Hello', 'RE[2]: Hello', 'Resume: Hello', '') | ForEach-Object { , @($_, (ConvertTo-OepThreadSubject $_)) })
$result.keys = @((Get-OepThreadKey 'abc' 'RE: x'), (Get-OepThreadKey '' 'RE: Sample'))
$rows = @([pscustomobject]@{ Key = 'k1'; Time = $base; Subject = 'a' }, [pscustomobject]@{ Key = 'k1'; Time = $base.AddDays(1); Subject = 'b' },
    [pscustomobject]@{ Key = 'k2'; Time = $base.AddDays(-1); Subject = 'c' })
$result.latest = @((Select-OepLatestPerThread $rows 0) | ForEach-Object { $_.Subject })
$result.latestCapped = @((Select-OepLatestPerThread $rows 1) | ForEach-Object { $_.Subject })
$result.filters = @((Get-OepKeywordFilter "O'Brien" 'phrase'), (Get-OepKeywordFilter 'Widget' 'like'))
$result.masked = Hide-OepAddress 'alice@example.com; bob@example.org'
$result.fileName = ConvertTo-OepFileName 'RE: a/b:c*?' 3

Push-Location $Stage
try {
    $result.list = Invoke-OepOutlookDraft $app @('Sample Widget') '' '' '' '' @('Inbox', 'Sent') 0 20 'outlook-msg' $true
    $result.listCreated = @($script:log | Where-Object { $_ -like 'create:*' -or $_ -like 'saveas:*' }).Count
    try { Invoke-OepOutlookDraft $app @('Sample Widget') ' ' '' 'Threads' '' @('Inbox') 0 20 'outlook-msg' $false | Out-Null; $result.noRecipient = 'accepted' }
    catch { $result.noRecipient = Get-OepFailureCode $_ }
    $script:log.Clear()
    $result.draft = Invoke-OepOutlookDraft $app @('Sample Widget') 'carol@example.com' '' 'Sample Widget threads' 'Latest mail of each thread.' @('Inbox', 'Sent') 0 20 'outlook-msg' $false
    $result.files = @(Get-ChildItem -LiteralPath (Join-Path $Stage 'outlook-msg') | ForEach-Object { $_.Name } | Sort-Object)
    $result.attachments = @($script:byId['draft-1'].Attachments.Values | ForEach-Object { Split-Path $_ -Leaf })
    $result.log = @($script:log)
} finally { Pop-Location }
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::Out.WriteLine(($result | ConvertTo-Json -Depth 6 -Compress))
