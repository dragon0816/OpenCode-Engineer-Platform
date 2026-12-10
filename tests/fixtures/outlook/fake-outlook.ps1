param([string]$Culture, [string]$Stage)

# Drives scripts/windows/outlook-mail.ps1 with a synthetic Outlook object model (no COM, no real mail). Restrict parses
# its date filter with the given culture, as Outlook does with the user's locale, and refuses to be skipped.
. "$PSScriptRoot/../../../scripts/windows/outlook-mail.ps1"

class FakeCollection : System.Collections.IEnumerable {
    [System.Collections.Generic.List[object]]$Values = [System.Collections.Generic.List[object]]::new()
    [int]$Count = 0
    [scriptblock]$Factory
    [object] Item([int]$index) { return $this.Values[$index - 1] }
    [object] Add([object]$value) {
        $entry = $value
        if ($null -ne $this.Factory) { $entry = & $this.Factory $value }
        $this.Values.Add($entry)
        $this.Count = $this.Values.Count
        return $entry
    }
    [bool] ResolveAll() { return $true }
    [System.Collections.IEnumerator] GetEnumerator() { return $this.Values.GetEnumerator() }
}

$culture = [Globalization.CultureInfo]::GetCultureInfo($Culture)
$log = [Collections.Generic.List[string]]::new()

function New-Collection($values, [scriptblock]$factory) {
    $collection = [FakeCollection]::new()
    $collection.Factory = $factory
    foreach ($value in @($values)) { if ($null -ne $value) { [void]$collection.Values.Add($value) } }
    $collection.Count = $collection.Values.Count
    return ,$collection
}

function New-Entry([string]$name, [string]$smtp, [bool]$exchange) {
    $entry = [pscustomobject]@{ Name = $name; AddressEntryUserType = $(if ($exchange) { 0 } else { 30 })
        Address = $(if ($exchange) { "/O=EXAMPLE/OU=SYNTHETIC/CN=RECIPIENTS/CN=$($name.ToUpperInvariant())" } else { $smtp }) }
    $entry | Add-Member ScriptMethod GetExchangeUser { [pscustomobject]@{ PrimarySmtpAddress = $this.Smtp } }
    $entry | Add-Member NoteProperty Smtp $smtp
    return $entry
}

function New-Recipient([string]$name, [string]$smtp, [int]$type, [bool]$exchange) {
    $entry = New-Entry $name $smtp $exchange
    return [pscustomobject]@{ Name = $name; Address = $entry.Address; Type = $type; AddressEntry = $entry }
}

function New-Mail([string]$id, [datetime]$utc, [string]$name, [string]$smtp, [bool]$exchange, [string]$subject, [string]$body, [bool]$unread) {
    $item = [pscustomobject]@{ EntryID = $id; ReceivedTime = $utc.ToLocalTime(); SenderName = $name
        SenderEmailType = $(if ($exchange) { 'EX' } else { 'SMTP' }); Subject = $subject; Body = $body
        Sender = (New-Entry $name $smtp $exchange)
        Recipients = (New-Collection @((New-Recipient 'Owner Example' 'owner@example.com' 1 $true), (New-Recipient 'Bob Synthetic' 'bob@example.org' 2 $false)) $null)
        Attachments = (New-Collection @([pscustomobject]@{ FileName = 'notes.txt'; Size = 12 }) $null)
        BodyFormat = 2; HTMLBody = '<html><body class="x"><p>original</p></body></html>'; Parent = $null }
    $item | Add-Member NoteProperty SenderEmailAddress $(if ($exchange) { $item.Sender.Address } else { $smtp })
    $item | Add-Member NoteProperty ReadState $unread
    # Reading UnRead is fine; setting it is a failure (OEP never changes the read state).
    $item | Add-Member ScriptProperty UnRead { $this.ReadState } { throw 'UnRead must never be set' }
    $item | Add-Member ScriptMethod ReplyAll { New-Reply $this $true }
    $item | Add-Member ScriptMethod Reply { New-Reply $this $false }
    return $item
}

function New-Reply($item, [bool]$all) {
    $people = @((New-Recipient $item.SenderName $item.Sender.Smtp 1 ($item.SenderEmailType -eq 'EX')))
    if ($all) { $people += (New-Recipient 'Bob Synthetic' 'bob@example.org' 2 $false) }
    $reply = [pscustomobject]@{ Subject = 'RE: ' + $item.Subject; BodyFormat = 2; HTMLBody = $item.HTMLBody; Body = ''
        Recipients = (New-Collection $people { param($address) [pscustomobject]@{ Name = $address; Address = $address; Type = 1
            AddressEntry = [pscustomobject]@{ AddressEntryUserType = 30; Address = $address } } }); Saved = 0; Sent = 0 }
    $reply | Add-Member ScriptMethod Save { $this.Saved++; $script:log.Add('save:' + $this.Subject) }
    $reply | Add-Member ScriptMethod Send { $this.Sent++; $script:log.Add('send:' + $this.Subject) }
    $script:replies.Add($reply)
    return $reply
}
$script:replies = [Collections.Generic.List[object]]::new()

function Read-FilterTime([string]$filter, [string]$name, [string]$operator) {
    $pattern = [regex]::Escape("[$name] $operator '") + "([^']+)'"
    $match = [regex]::Match($filter, $pattern)
    if (!$match.Success) { throw "Filter without [$name] $operator" }
    return [datetime]::Parse($match.Groups[1].Value, $culture)
}

function New-Items($entries, [string]$kind) {
    $items = [pscustomobject]@{ Entries = @($entries); Sorted = ''; IncludeRecurrences = $false }
    $items | Add-Member ScriptMethod Sort { param($property, $descending) $this.Sorted = $property; $script:log.Add("sort:$property") }
    $items | Add-Member ScriptMethod Restrict {
        param($filter)
        $script:log.Add("restrict:$filter")
        if ($this.Entries.Count -and $this.Entries[0].PSObject.Properties['Start']) {
            if (!$this.IncludeRecurrences -or $this.Sorted -ne '[Start]') { throw 'Calendar needs IncludeRecurrences and Sort([Start]) first' }
            $before = Read-FilterTime $filter 'Start' '<'
            $after = Read-FilterTime $filter 'End' '>'
            $found = @($this.Entries | Where-Object { $_.Start -lt $before -and $_.End -gt $after })
            $cursor = [pscustomobject]@{ Found = $found; Index = 0 }
            $cursor | Add-Member ScriptMethod GetFirst { $this.Index = 0; if ($this.Found.Count) { $this.Found[0] } else { $null } }
            $cursor | Add-Member ScriptMethod GetNext { $this.Index++; if ($this.Index -lt $this.Found.Count) { $this.Found[$this.Index] } else { $null } }
            return $cursor
        }
        $from = Read-FilterTime $filter 'ReceivedTime' '>='
        $to = Read-FilterTime $filter 'ReceivedTime' '<'
        return ,@($this.Entries | Where-Object { $_.ReceivedTime -ge $from -and $_.ReceivedTime -lt $to } | Sort-Object ReceivedTime -Descending)
    }
    return $items
}

function New-Folder([string]$name, $entries) {
    $folder = [pscustomobject]@{ Name = $name; Items = (New-Items $entries $name); Folders = (New-Collection @() $null) }
    foreach ($entry in @($entries)) { if ($entry.PSObject.Properties['Parent']) { $entry.Parent = $folder } }
    return $folder
}

$utc = { param($text) [datetime]::Parse($text, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::AdjustToUniversal) }
$inboxMail = @(
    (New-Mail 'entry-a' (& $utc '2026-12-08T16:05:00Z') '陳小明' 'ming.chen@example.com' $true '明天下午的測試排程' '您好，明天下午兩點在三號實驗室進行合成測試。' $true),
    (New-Mail 'entry-b' (& $utc '2026-12-09T02:00:00Z') 'Alice Synthetic' 'alice@example.org' $false 'Quarterly report draft' 'Please review the budget table.' $false),
    (New-Mail 'entry-c' (& $utc '2026-12-08T15:59:00Z') 'Early Bird' 'early@example.org' $false 'Before midnight' 'Too early.' $false),
    (New-Mail 'entry-d' (& $utc '2026-12-09T17:00:00Z') 'Night Owl' 'night@example.org' $false 'After midnight' 'Already today.' $false)
)
$events = @(
    [pscustomobject]@{ Subject = '專案週會'; Start = (& $utc '2026-12-10T01:00:00Z').ToLocalTime(); End = (& $utc '2026-12-10T02:00:00Z').ToLocalTime()
        AllDayEvent = $false; Location = '會議室 A'; Organizer = '陳小明'; IsRecurring = $true; BusyStatus = 2; Body = '議程' },
    [pscustomobject]@{ Subject = 'Yesterday review'; Start = (& $utc '2026-12-09T06:00:00Z').ToLocalTime(); End = (& $utc '2026-12-09T07:00:00Z').ToLocalTime()
        AllDayEvent = $false; Location = ''; Organizer = 'Alice'; IsRecurring = $false; BusyStatus = 2; Body = '' }
)
$inbox = New-Folder 'Inbox' $inboxMail
$calendar = New-Folder 'Calendar' $events
function New-Store([string]$id, [string]$name, [int]$type, [string]$path, $folders) {
    $store = [pscustomobject]@{ StoreID = $id; DisplayName = $name; ExchangeStoreType = $type; FilePath = $path; Folders = $folders }
    $store | Add-Member ScriptMethod GetDefaultFolder { param($kind) if ($this.Folders.ContainsKey([int]$kind)) { $this.Folders[[int]$kind] } else { throw 'No such folder' } }
    $store | Add-Member ScriptMethod GetRootFolder { [pscustomobject]@{ Name = 'root'; Folders = (New-Collection @() $null) } }
    return $store
}
$primaryStore = New-Store 'store-primary' 'owner@example.com' 0 '' @{ 6 = $inbox; 9 = $calendar }
foreach ($mail in $inboxMail) { $inbox | Out-Null; $mail.Parent | Add-Member NoteProperty Store $primaryStore -Force }
$stores = @($primaryStore, (New-Store 'store-delegate' 'Team Desk' 1 '' @{ 6 = (New-Folder 'Inbox' @()) }),
    (New-Store 'store-archive' 'Archive 2025' 3 'C:\Synthetic\archive.pst' @{}))
$session = [pscustomobject]@{ DefaultStore = $primaryStore; Stores = $stores
    Accounts = @([pscustomobject]@{ SmtpAddress = 'owner@example.com'; DeliveryStore = $primaryStore }) }
$session | Add-Member ScriptMethod GetItemFromID {
    param($entryId, $storeId)
    $found = @($inboxMail | Where-Object { $_.EntryID -ceq $entryId })
    if (!$found.Count) { throw [Runtime.InteropServices.COMException]::new('The operation failed.', -2147221233) }
    return $found[0]
}
$created = [Collections.Generic.List[object]]::new()
$app = [pscustomobject]@{ Session = $session }
$app | Add-Member ScriptMethod CreateItem {
    param($kind)
    $mail = [pscustomobject]@{ Subject = ''; Body = ''; Recipients = (New-Collection @() { param($address) [pscustomobject]@{ Name = $address
        Address = $address; Type = 1; AddressEntry = [pscustomobject]@{ AddressEntryUserType = 30; Address = $address } } }) }
    $mail | Add-Member ScriptMethod Send { $script:log.Add('send:' + $this.Subject) }
    $script:created.Add($mail)
    return $mail
}

function Invoke-Fake($plan) {
    $json = $plan | ConvertTo-Json -Depth 6 -Compress
    try { return @{ ok = $true; data = (Invoke-OutlookPlan ($json | ConvertFrom-Json) $Stage $app $culture) } }
    catch { return @{ ok = $false; error = (Get-FailureCode $_); text = $_.Exception.Message } }
}

$results = [ordered]@{
    filterDate = (Format-OutlookFilterDate (& $utc '2026-12-08T16:00:00Z') $culture)
    stores = (Invoke-Fake @{ operation = 'stores' })
    yesterday = (Invoke-Fake @{ operation = 'search'; stores = @('store-primary'); folder = 'inbox'; start = '2026-12-08T16:00:00.000Z'
        end = '2026-12-09T16:00:00.000Z'; limit = 20 })
    keyword = (Invoke-Fake @{ operation = 'search'; stores = @('store-primary'); folder = 'inbox'; start = '2026-12-02T16:00:00.000Z'
        end = '2026-12-09T16:00:00.000Z'; keyword = '三號實驗室'; limit = 20 })
    read = (Invoke-Fake @{ operation = 'read'; entryId = 'entry-a'; storeId = 'store-primary' })
    missing = (Invoke-Fake @{ operation = 'read'; entryId = 'entry-zzz'; storeId = 'store-primary' })
    calendar = (Invoke-Fake @{ operation = 'calendar'; storeId = 'store-primary'; start = '2026-12-09T16:00:00.000Z'; end = '2026-12-10T16:00:00.000Z'; limit = 10 })
    draft = (Invoke-Fake @{ operation = 'reply-draft'; entryId = 'entry-b'; storeId = 'store-primary'; all = $true; body = "Thanks <team>`nSee you" })
    send = (Invoke-Fake @{ operation = 'send'; to = @('ming.chen@example.com'); cc = @(); bcc = @(); subject = '確認'; body = '收到' })
    replySend = (Invoke-Fake @{ operation = 'send'; to = @(); cc = @(); bcc = @(); subject = ''; body = 'OK'
        reply = @{ entryId = 'entry-a'; storeId = 'store-primary'; all = $false } })
}
$results.draftHtml = $script:replies[0].HTMLBody
$results.log = $log.ToArray()
ConvertTo-Json -InputObject $results -Depth 10 -Compress
