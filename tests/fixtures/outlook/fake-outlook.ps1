param([string]$Culture, [string]$Stage)

# Drives scripts/windows/outlook-mail.ps1 with a synthetic Outlook object model (no COM, no real mail). Restrict parses
# its date filter with the given culture, as Outlook does with the user's locale, and refuses to be skipped.
. "$PSScriptRoot/../../../scripts/windows/outlook-mail.ps1"

class FakeCollection : System.Collections.IEnumerable {
    [System.Collections.Generic.List[object]]$Values = [System.Collections.Generic.List[object]]::new()
    [int]$Count = 0
    [scriptblock]$Factory
    # Optional: what ResolveAll does to the recipients (an address-book lookup filling in an unresolved name).
    [scriptblock]$Resolver
    [object] Item([int]$index) { return $this.Values[$index - 1] }
    [object] Add([object]$value) {
        $entry = $value
        if ($null -ne $this.Factory) { $entry = & $this.Factory $value }
        $this.Values.Add($entry)
        $this.Count = $this.Values.Count
        return $entry
    }
    [bool] ResolveAll() { if ($null -ne $this.Resolver) { & $this.Resolver $this }; return $true }
    [System.Collections.IEnumerator] GetEnumerator() { return $this.Values.GetEnumerator() }
}

# A recipient list whose enumeration fails, as a MAPI error while Outlook lists the recipients.
class FakeBrokenCollection : System.Collections.IEnumerable {
    [int]$Count = 1
    [System.Collections.IEnumerator] GetEnumerator() { throw 'Synthetic MAPI failure while listing recipients' }
}

# A restricted Items collection: enumerable, and restrictable again (the script applies a DASL Restrict to the result).
class FakeItems : System.Collections.IEnumerable {
    [object[]]$Entries = @()
    [scriptblock]$Restrictor
    [int]$Count = 0
    [object] Restrict([string]$filter) { return & $this.Restrictor $this.Entries $filter }
    [System.Collections.IEnumerator] GetEnumerator() { return ([System.Collections.IEnumerable]$this.Entries).GetEnumerator() }
}

# A new mail's Attachments: Add(source, type, position, displayName) as Outlook takes it; $Adder checks and builds the entry.
class FakeAttachments : System.Collections.IEnumerable {
    [System.Collections.Generic.List[object]]$Values = [System.Collections.Generic.List[object]]::new()
    [int]$Count = 0
    [scriptblock]$Adder
    [object] Add([object]$source, [int]$type, [int]$position, [string]$name) {
        $entry = & $this.Adder $source $type $name
        $this.Values.Add($entry)
        $this.Count = $this.Values.Count
        return $entry
    }
    [System.Collections.IEnumerator] GetEnumerator() { return $this.Values.GetEnumerator() }
}

$culture = [Globalization.CultureInfo]::GetCultureInfo($Culture)
$script:exchangeLookups = 0
$script:bodyReads = 0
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
    $entry | Add-Member ScriptMethod GetExchangeUser { $script:exchangeLookups++; [pscustomobject]@{ PrimarySmtpAddress = $this.Smtp } }
    $entry | Add-Member NoteProperty Smtp $smtp
    return $entry
}

function New-Recipient([string]$name, [string]$smtp, [int]$type, [bool]$exchange) {
    $entry = New-Entry $name $smtp $exchange
    return [pscustomobject]@{ Name = $name; Address = $entry.Address; Type = $type; AddressEntry = $entry }
}

function New-Mail([string]$id, [datetime]$utc, [string]$name, [string]$smtp, [bool]$exchange, [string]$subject, [string]$body, [bool]$unread,
    $replyTo = @()) {
    $item = [pscustomobject]@{ EntryID = $id; ReceivedTime = $utc.ToLocalTime(); SenderName = $name
        ReplyRecipients = (New-Collection @($replyTo) $null)
        SenderEmailType = $(if ($exchange) { 'EX' } else { 'SMTP' }); Subject = $subject; BodyText = $body; Preview = $body
        Sender = (New-Entry $name $smtp $exchange)
        Recipients = (New-Collection @((New-Recipient 'Owner Example' 'owner@example.com' 1 $true), (New-Recipient 'Bob Synthetic' 'bob@example.org' 2 $false)) $null)
        Attachments = (New-Collection @([pscustomobject]@{ FileName = 'notes.txt'; Size = 12 }) $null)
        BodyFormat = 2; HTMLBody = '<html><body class="x"><p>original</p></body></html>'; Parent = $null }
    $item | Add-Member NoteProperty SenderEmailAddress $(if ($exchange) { $item.Sender.Address } else { $smtp })
    $item | Add-Member NoteProperty LastModificationTime $item.ReceivedTime
    $item | Add-Member NoteProperty DisplayTo 'Owner Example'
    $item | Add-Member NoteProperty DisplayCc 'Bob Synthetic'
    $item | Add-Member NoteProperty ReadState $unread
    # Search must not read Body (it is the slow part on a real mailbox); the harness counts every read.
    $item | Add-Member ScriptProperty Body { $script:bodyReads++; $this.BodyText }
    # Reading UnRead is fine; setting it is a failure (OEP never changes the read state).
    $item | Add-Member ScriptProperty UnRead { $this.ReadState } { throw 'UnRead must never be set' }
    $item | Add-Member ScriptMethod ReplyAll { New-Reply $this $true }
    $item | Add-Member ScriptMethod Reply { New-Reply $this $false }
    return $item
}

function New-Reply($item, [bool]$all) {
    # Like Outlook: Reply and Reply All address the Reply-To recipients when the message has them.
    $people = @((New-Recipient $item.SenderName $item.Sender.Smtp 1 ($item.SenderEmailType -eq 'EX')))
    if ($item.ReplyRecipients.Count) { $people = @($item.ReplyRecipients.Values | ForEach-Object { New-Recipient $_.Name $_.AddressEntry.Smtp 1 $true }) }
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
        throw 'Mail search must use Folder.GetTable, not Items.Restrict'
    }
    return $items
}

# An entry's time for the filter and sort: drafts are filtered by LastModificationTime (they have no received time).
function Get-EntryTime($entry, [string]$name) {
    if ($name -ceq 'LastModificationTime' -and $entry.PSObject.Properties['LastModificationTime']) { return $entry.LastModificationTime }
    return $entry.ReceivedTime
}

function Select-JetMail($entries, [string]$filter) {
    $name = $(if ($filter.StartsWith('[LastModificationTime]')) { 'LastModificationTime' } else { 'ReceivedTime' })
    $from = Read-FilterTime $filter $name '>='
    $to = Read-FilterTime $filter $name '<'
    $unreadOnly = $filter.EndsWith(' AND [UnRead] = True')
    return ,@($entries | Where-Object { $time = Get-EntryTime $_ $name; $time -ge $from -and $time -lt $to -and (!$unreadOnly -or $_.ReadState) })
}

# Folder.GetTable: rows in no particular order until Sort, the columns the script adds (a folder can refuse some, as a
# store without a property does), Restrict for the DASL filter, and GetNextRow/GetValues. It never touches Body or UnRead.
# $sortName is the one spelling of ReceivedTime the store's Sort accepts (some stores refuse the bracketed name). An entry
# with a Fault makes GetValues throw: 'denied' (E_ACCESSDENIED), 'prompt' (the object model guard's busy reply) or any other
# value (a generic failure of that one row).
# $refuse lists filters the store rejects, as a store without a content index or one that cannot evaluate a body LIKE does:
# 'ci' (ci_startswith) and 'bodylike' (LIKE on urn:schemas:httpmail:textdescription).
function New-Table($entries, [string[]]$unsupported, [string]$sortName = '[ReceivedTime]', [string[]]$refuse = @()) {
    $table = [pscustomobject]@{ Entries = @($entries); Names = [Collections.Generic.List[string]]::new(); Unsupported = @($unsupported)
        Sorted = $false; Index = 0; SortName = $sortName; Refuse = @($refuse) }
    $columns = [pscustomobject]@{ Table = $table }
    $columns | Add-Member ScriptMethod RemoveAll { $this.Table.Names.Clear() }
    $columns | Add-Member ScriptMethod Add {
        param($name)
        if ($this.Table.Unsupported -contains $name) { throw [Runtime.InteropServices.COMException]::new('Unsupported column', -2147352567) }
        $this.Table.Names.Add($name)
        return $name
    }
    $table | Add-Member NoteProperty Columns $columns
    $table | Add-Member ScriptProperty EndOfTable { $this.Index -ge $this.Entries.Count }
    $table | Add-Member ScriptMethod Sort {
        param($property, $descending)
        $timeName = 'ReceivedTime'
        if ($property -ceq '[LastModificationTime]') { $timeName = 'LastModificationTime' }
        elseif ($property -cne $this.SortName) {
            $script:log.Add("tablesort-refused:$property")
            throw [Runtime.InteropServices.COMException]::new('The property is unknown.', -2147352567)
        }
        $script:log.Add("tablesort:$property")
        $this.Entries = @($this.Entries | Sort-Object { Get-EntryTime $_ $timeName } -Descending:([bool]$descending))
        $this.Sorted = $true
    }
    $table | Add-Member ScriptMethod Restrict {
        param($filter)
        $script:log.Add("restrict:$filter")
        if ($this.Refuse -contains 'ci' -and $filter.Contains(' ci_startswith ')) {
            throw [Runtime.InteropServices.COMException]::new('The query is not supported by this store.', -2147352567)
        }
        if ($this.Refuse -contains 'bodylike' -and $filter.Contains('"urn:schemas:httpmail:textdescription" LIKE ')) {
            throw [Runtime.InteropServices.COMException]::new('The property cannot be used in a filter.', -2147352567)
        }
        return (New-Table (Select-DaslMail $this.Entries $filter) $this.Unsupported $this.SortName $this.Refuse)
    }
    $table | Add-Member ScriptMethod GetNextRow {
        if (!$this.Sorted) { throw 'Sort the table before reading rows' }
        if ($this.Index -ge $this.Entries.Count) { return $null }
        $entry = $this.Entries[$this.Index]
        $this.Index++
        $row = [pscustomobject]@{ Entry = $entry; Names = $this.Names.ToArray() }
        $row | Add-Member ScriptMethod GetValues {
            if ($this.Entry.PSObject.Properties['Fault']) {
                switch ($this.Entry.Fault) {
                    'denied' { throw [Runtime.InteropServices.COMException]::new('Access is denied.', -2147024891) } # 0x80070005
                    'prompt' { throw [Runtime.InteropServices.COMException]::new('Call was rejected by callee.', -2147418111) } # 0x80010001
                    default { throw [InvalidOperationException]::new('The row could not be read.') }
                }
            }
            ,@($this.Names | ForEach-Object { Get-ColumnValue $this.Entry $_ })
        }
        return $row
    }
    return $table
}

function Get-ColumnValue($entry, [string]$name) {
    switch -CaseSensitive ($name) {
        'EntryID' { return $entry.EntryID }
        'Subject' { return $entry.Subject }
        'ReceivedTime' { return $entry.ReceivedTime }
        'UnRead' { return $entry.ReadState }
        'SenderName' { return $entry.SenderName }
        'SenderEmailAddress' { return $entry.SenderEmailAddress }
        'SenderEmailType' { return $entry.SenderEmailType }
        'MessageClass' { if ($entry.PSObject.Properties['MessageClass']) { return $entry.MessageClass } return 'IPM.Note' }
        'http://schemas.microsoft.com/mapi/proptag/0x5D01001F' {
            if ($entry.PSObject.Properties['SmtpColumn']) { return $entry.SmtpColumn }
            return $entry.Sender.Smtp
        }
        'http://schemas.microsoft.com/mapi/proptag/0x0E1B000B' { return [bool]$entry.Attachments.Count }
        'http://schemas.microsoft.com/mapi/proptag/0x3FD9001F' { if ($entry.PSObject.Properties['Preview']) { return $entry.Preview } return [DBNull]::Value }
        'http://schemas.microsoft.com/mapi/proptag/0x0E04001F' { if ($entry.PSObject.Properties['DisplayTo']) { return $entry.DisplayTo } return [DBNull]::Value }
        'http://schemas.microsoft.com/mapi/proptag/0x0E03001F' { if ($entry.PSObject.Properties['DisplayCc']) { return $entry.DisplayCc } return [DBNull]::Value }
        'http://schemas.microsoft.com/mapi/proptag/0x0070001F' { if ($entry.PSObject.Properties['ConversationTopic']) { return $entry.ConversationTopic } return [DBNull]::Value }
        'http://schemas.microsoft.com/mapi/proptag/0x30130102' {
            # Binary, as a Table returns it for a property added by its schema name.
            if ($entry.PSObject.Properties['ConversationIdBytes'] -and $entry.ConversationIdBytes) { return ,[byte[]]$entry.ConversationIdBytes }
            return [DBNull]::Value
        }
        'LastModificationTime' { return (Get-EntryTime $entry 'LastModificationTime') }
        default { throw "Unknown column: $name" }
    }
}

function New-Restricted($entries) {
    $restricted = [FakeItems]::new()
    $restricted.Entries = @($entries)
    $restricted.Count = $restricted.Entries.Count
    $restricted.Restrictor = { param($entries, $filter) Invoke-DaslRestrict $entries $filter }
    return ,$restricted
}

# A strict DASL parser for the subject and sender filters: LIKE conditions on known properties with single-quoted literals
# ('' for a quote) that start and end with %, grouped with OR in parentheses and joined with AND. Anything else throws, so
# a user value that breaks the quoting fails the operation.
function Invoke-DaslRestrict($entries, [string]$filter) {
    $script:log.Add("restrict:$filter")
    return ,(New-Restricted (Select-DaslMail $entries $filter))
}

function Select-DaslMail($entries, [string]$filter) {
    if (!$filter.StartsWith('@SQL=')) { throw "Not a DASL filter: $filter" }
    $rest = $filter.Substring(5)
    $literal = "'(?:[^']|'')*'"
    $property = '"(?:urn:schemas:httpmail:subject|urn:schemas:httpmail:fromname|urn:schemas:httpmail:fromemail|urn:schemas:httpmail:displayto|urn:schemas:httpmail:displaycc|urn:schemas:httpmail:textdescription|http://schemas\.microsoft\.com/mapi/proptag/0x5D01001F)"'
    $condition = "$property (?:LIKE|ci_startswith) $literal"
    $term = "(?:$condition|\($condition(?: OR $condition)*\))"
    if ($rest -notmatch "^$term(?: AND $term)*$") { throw "Malformed DASL filter: $rest" }
    $terms = [regex]::Matches($rest, "\G(?: AND )?($term)")
    $tests = [Collections.Generic.List[object]]::new()
    foreach ($match in $terms) {
        $tests.Add(@([regex]::Matches($match.Groups[1].Value, "(""[^""]+"") (LIKE|ci_startswith) ($literal)") | ForEach-Object {
            $value = $_.Groups[3].Value
            $value = $value.Substring(1, $value.Length - 2).Replace("''", "'")
            if ($_.Groups[2].Value -ceq 'ci_startswith') {
                # Content index: a word (or phrase) that starts with the value; the index has no substring match.
                if (!$value -or $value.Contains('%')) { throw "Unexpected ci_startswith value: $value" }
                @{ property = $_.Groups[1].Value.Trim('"'); value = $value; word = $true }
                return
            }
            if (!$value.StartsWith('%') -or !$value.EndsWith('%') -or $value.Length -lt 3) { throw "Unexpected LIKE pattern: $value" }
            $inner = $value.Substring(1, $value.Length - 2)
            if ($inner.Contains('%')) { throw "A wildcard inside a user value: $value" }
            @{ property = $_.Groups[1].Value.Trim('"'); value = $inner; word = $false }
        }))
    }
    $field = {
        param($entry, [string]$name)
        switch ($name) {
            'urn:schemas:httpmail:subject' { [string]$entry.Subject }
            'urn:schemas:httpmail:fromname' { [string]$entry.SenderName }
            'urn:schemas:httpmail:fromemail' { [string]$entry.SenderEmailAddress }
            'urn:schemas:httpmail:displayto' { if ($entry.PSObject.Properties['DisplayTo']) { [string]$entry.DisplayTo } else { '' } }
            'urn:schemas:httpmail:displaycc' { if ($entry.PSObject.Properties['DisplayCc']) { [string]$entry.DisplayCc } else { '' } }
            # The store evaluates the body itself: this is not a Body read through the object model.
            'urn:schemas:httpmail:textdescription' { [string]$entry.BodyText }
            default { [string]$entry.Sender.Smtp }
        }
    }
    $found = @($entries | Where-Object {
        $entry = $_
        foreach ($group in $tests) {
            $any = $false
            foreach ($test in @($group)) {
                $text = & $field $entry $test.property
                if ($test.word) { if ($text -match ('(?i)(?<![\p{L}\p{N}])' + [regex]::Escape($test.value))) { $any = $true } }
                elseif ($text.IndexOf($test.value, [StringComparison]::OrdinalIgnoreCase) -ge 0) { $any = $true }
            }
            if (!$any) { return $false }
        }
        return $true
    })
    return ,$found
}

function New-Folder([string]$name, $entries, [string[]]$unsupported = @(), [string]$sortName = '[ReceivedTime]', [string[]]$refuse = @()) {
    $folder = [pscustomobject]@{ Name = $name; Items = (New-Items $entries $name); Folders = (New-Collection @() $null); Unsupported = $unsupported
        SortName = $sortName; Refuse = $refuse }
    $folder | Add-Member ScriptMethod GetTable {
        param($filter, $contents)
        $script:log.Add("gettable:$filter")
        if ($contents -ne 0) { throw 'Expected olUserItems' }
        return (New-Table (Select-JetMail $this.Items.Entries $filter) $this.Unsupported $this.SortName $this.Refuse)
    }
    foreach ($entry in @($entries)) { if ($entry.PSObject.Properties['Parent']) { $entry.Parent = $folder } }
    return $folder
}

$utc = { param($text) [datetime]::Parse($text, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::AdjustToUniversal) }
$inboxMail = @(
    (New-Mail 'entry-a' (& $utc '2026-12-08T16:05:00Z') '陳小明' 'ming.chen@example.com' $true '明天下午的測試排程' '您好，明天下午兩點在三號實驗室進行合成測試。' $true |
        Add-Member NoteProperty SmtpColumn '' -PassThru),
    (New-Mail 'entry-b' (& $utc '2026-12-09T02:00:00Z') 'Alice Synthetic' 'alice@example.org' $false 'Quarterly report draft' 'Please review the budget table.' $false),
    (New-Mail 'entry-c' (& $utc '2026-12-08T15:59:00Z') 'Early Bird' 'early@example.org' $false 'Before midnight' 'Too early.' $false),
    (New-Mail 'entry-d' (& $utc '2026-12-09T17:00:00Z') 'Night Owl' 'night@example.org' $false 'After midnight' 'Already today.' $false),
    # Reply-To differs from the sender (an Exchange recipient that resolves to an SMTP address).
    (New-Mail 'entry-e' (& $utc '2026-12-09T05:00:00Z') 'Vendor Billing' 'billing@vendor.example.com' $false 'Invoice 4471' 'Please reply.' $false `
        @((New-Recipient 'Payments' 'payments@collector.example.net' 1 $true))),
    # Quotes and a percent sign in the sender and subject, for the DASL quoting checks.
    (New-Mail 'entry-f' (& $utc '2026-12-09T06:00:00Z') "Dan O'Brien" 'dan.obrien@example.org' $false 'Budget 50% "final"' 'Numbers.' $false)
)
$delegateMail = @(
    (New-Mail 'entry-g' (& $utc '2026-12-09T03:00:00Z') 'Customer Synthetic' 'customer@example.org' $false 'Team desk question' 'Delivery date?' $false),
    (New-Mail 'entry-h' (& $utc '2026-12-09T04:00:00Z') 'Customer Synthetic' 'customer@example.org' $false 'Team desk follow-up' 'Any news?' $false)
)
# A large folder (about 1,500 items) for the timing check: Exchange senders, three of them from the wanted sender.
$shared = New-Collection @() $null
$bulkMail = foreach ($index in 1..1500) {
    $wanted = $index % 500 -eq 0
    $name = $(if ($wanted) { 'Target Person' } else { "Bulk Sender $index" })
    $smtp = $(if ($wanted) { 'target@example.org' } else { "bulk$index@example.org" })
    # Two bodies carry 'needle-bulk' for the resumable body scan (the Bulk folder refuses keyword filters).
    $bodyText = $(if ($index -in @(1150, 900)) { "Routine notice number $index with needle-bulk inside." } else { "Routine notice number $index." })
    $item = [pscustomobject]@{ EntryID = "bulk-$index"; ReceivedTime = (& $utc '2026-12-09T00:00:00Z').AddSeconds($index).ToLocalTime()
        SenderName = $name; SenderEmailType = 'EX'; Subject = "Bulk notice $index"; BodyText = $bodyText
        Preview = "Routine notice`r`n  number $index."; Sender = (New-Entry $name $smtp $true); Attachments = $shared; ReadState = $false; Parent = $null }
    # The wanted sender's messages have no PR_SENDER_SMTP_ADDRESS, so they resolve through GetExchangeUser (once, cached).
    if ($wanted) { $item | Add-Member NoteProperty SmtpColumn '' }
    $item | Add-Member ScriptProperty Body { $script:bodyReads++; $this.BodyText }
    $item | Add-Member NoteProperty SenderEmailAddress $item.Sender.Address
    $item | Add-Member ScriptProperty UnRead { $this.ReadState } { throw 'UnRead must never be set' }
    $item
}
# Items a Table returns besides mail: report items (a bounce and a read receipt) are not mail and are left out; a meeting
# request, a post and a signed message are kept. The signed message has no preview, so its snippet comes from Body. One
# row fails to read with an ordinary error and is skipped.
function New-ClassMail([string]$id, [string]$time, [string]$class, [string]$subject, [string]$body) {
    $mail = New-Mail $id (& $utc $time) 'Mixed Sender' 'mixed@example.org' $false $subject $body $false
    $mail | Add-Member NoteProperty MessageClass $class
    return $mail
}
$mixedMail = @(
    (New-ClassMail 'mixed-note' '2026-12-09T10:00:00Z' 'IPM.Note' 'Plain message' 'A plain synthetic message.'),
    (New-ClassMail 'mixed-ndr' '2026-12-09T10:05:00Z' 'REPORT.IPM.Note.NDR' 'Undeliverable: Plain message' 'Delivery failed.'),
    (New-ClassMail 'mixed-receipt' '2026-12-09T10:10:00Z' 'REPORT.IPM.Note.IPNRN' 'Read: Plain message' 'Your message was read.'),
    (New-ClassMail 'mixed-meeting' '2026-12-09T10:15:00Z' 'IPM.Schedule.Meeting.Request' 'Design review' 'Meeting request text.'),
    ((New-ClassMail 'mixed-smime' '2026-12-09T10:20:00Z' 'IPM.Note.SMIME.MultipartSigned' 'Signed notice' "Signed`r`n  body text.") |
        ForEach-Object { $_.Preview = $null; $_ }),
    ((New-ClassMail 'mixed-broken' '2026-12-09T10:25:00Z' 'IPM.Note' 'Broken row' 'Never read.') |
        Add-Member NoteProperty Fault 'generic' -PassThru),
    (New-ClassMail 'mixed-post' '2026-12-09T10:30:00Z' 'IPM.Post' 'Shared folder post' 'A synthetic post.')
)
# Rows Outlook refuses: access denied, and the object model guard's busy reply while it shows a security prompt.
$lockedMail = @((New-Mail 'locked-1' (& $utc '2026-12-09T09:00:00Z') 'Locked Sender' 'locked@example.org' $false 'Locked' 'Hidden.' $false |
    Add-Member NoteProperty Fault 'denied' -PassThru))
$promptMail = @((New-Mail 'prompt-1' (& $utc '2026-12-09T09:00:00Z') 'Prompt Sender' 'prompt@example.org' $false 'Prompt' 'Hidden.' $false |
    Add-Member NoteProperty Fault 'prompt' -PassThru))
# Three Exchange messages from one sender without the SMTP column; the address book refuses the first lookup only. A
# failed lookup is not cached, so the second row resolves and the third reuses it.
$flakyEntry = New-Entry 'Flaky Person' 'flaky@example.org' $true
$flakyEntry | Add-Member NoteProperty Failures 1
$flakyEntry | Add-Member ScriptMethod GetExchangeUser -Force {
    $script:exchangeLookups++
    if ($this.Failures -gt 0) { $this.Failures--; throw [Runtime.InteropServices.COMException]::new('The address book is unavailable.', -2147467259) }
    [pscustomobject]@{ PrimarySmtpAddress = $this.Smtp }
}
$flakyMail = foreach ($index in 1..3) {
    $mail = New-Mail "flaky-$index" ((& $utc '2026-12-09T08:00:00Z').AddMinutes($index)) 'Flaky Person' 'flaky@example.org' $true "Flaky $index" 'Text.' $false
    $mail.Sender = $flakyEntry
    $mail.SenderEmailAddress = $flakyEntry.Address
    $mail | Add-Member NoteProperty SmtpColumn '' -PassThru
}
$events = @(
    [pscustomobject]@{ Subject = '專案週會'; Start = (& $utc '2026-12-10T01:00:00Z').ToLocalTime(); End = (& $utc '2026-12-10T02:00:00Z').ToLocalTime()
        AllDayEvent = $false; Location = '會議室 A'; Organizer = '陳小明'; IsRecurring = $true; BusyStatus = 2; Body = '議程' },
    [pscustomobject]@{ Subject = 'Yesterday review'; Start = (& $utc '2026-12-09T06:00:00Z').ToLocalTime(); End = (& $utc '2026-12-09T07:00:00Z').ToLocalTime()
        AllDayEvent = $false; Location = ''; Organizer = 'Alice'; IsRecurring = $false; BusyStatus = 2; Body = '' }
)
# The Siguard-like mailbox (tests/fixtures/outlook/siguard-mailbox.json, November 2026, outside the other searches' dates):
# 17 keyword hits in 6 threads across Inbox, Sent Items, Drafts and Deleted Items. Drafts have no received time.
function New-SiguardMail($message) {
    $time = (& $utc $message.time).ToLocalTime()
    $draft = $message.folder -ceq 'Drafts'
    $people = @(@($message.to | ForEach-Object { New-Recipient $_.name $_.address 1 $false }) + @($message.cc | ForEach-Object { New-Recipient $_.name $_.address 2 $false }))
    $item = [pscustomobject]@{ EntryID = $message.id; ReceivedTime = $(if ($draft) { [datetime]::new(4501, 1, 1) } else { $time })
        LastModificationTime = $time; SenderName = $message.from.name; SenderEmailType = 'SMTP'; SenderEmailAddress = $message.from.address
        Sender = (New-Entry $message.from.name $message.from.address $false); Subject = $message.subject; BodyText = $message.body
        Preview = $message.body; DisplayTo = (@($message.to | ForEach-Object { $_.name }) -join '; ')
        DisplayCc = (@($message.cc | ForEach-Object { $_.name }) -join '; '); ConversationIdBytes = $null; ReadState = $false
        Recipients = (New-Collection $people $null); Attachments = (New-Collection @() $null); ReplyRecipients = (New-Collection @() $null)
        Sent = !$draft; Parent = $null; MessageClass = 'IPM.Note'; FolderName = $message.folder }
    if ($message.conversationId) {
        $hex = [string]$message.conversationId
        $item.ConversationIdBytes = [byte[]]@(for ($at = 0; $at -lt $hex.Length; $at += 2) { [Convert]::ToByte($hex.Substring($at, 2), 16) })
    }
    $item | Add-Member ScriptProperty Body { $script:bodyReads++; $this.BodyText }
    $item | Add-Member ScriptProperty UnRead { $this.ReadState } { throw 'UnRead must never be set' }
    return $item
}
$siguardJson = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'siguard-mailbox.json'), [Text.Encoding]::UTF8) | ConvertFrom-Json
$siguardMail = @($siguardJson.messages | ForEach-Object { New-SiguardMail $_ })
$siguardIn = { param($name) @($siguardMail | Where-Object { $_.FolderName -ceq $name }) }
$inboxMail = @($inboxMail) + @(& $siguardIn 'Inbox')
$inbox = New-Folder 'Inbox' $inboxMail
$sentFolder = New-Folder 'Sent Items' (& $siguardIn 'Sent Items')
$draftsFolder = New-Folder 'Drafts' (& $siguardIn 'Drafts')
$deletedFolder = New-Folder 'Deleted Items' (& $siguardIn 'Deleted Items')
# The Bulk folder refuses keyword filters (no content index and no body LIKE), so a keyword scans its rows in PowerShell.
$bulk = New-Folder 'Bulk' $bulkMail @() '[ReceivedTime]' @('ci', 'bodylike')
$calendar = New-Folder 'Calendar' $events
function New-Store([string]$id, [string]$name, [int]$type, [string]$path, $folders, [bool]$indexed = $false) {
    $store = [pscustomobject]@{ StoreID = $id; DisplayName = $name; ExchangeStoreType = $type; FilePath = $path; Folders = $folders
        IsInstantSearchEnabled = $indexed }
    $store | Add-Member ScriptMethod GetDefaultFolder { param($kind) if ($this.Folders.ContainsKey([int]$kind)) { $this.Folders[[int]$kind] } else { throw 'No such folder' } }
    $store | Add-Member NoteProperty Root ([pscustomobject]@{ Name = 'root'; Folders = (New-Collection @() $null) })
    $store | Add-Member ScriptMethod GetRootFolder { $this.Root }
    return $store
}
# The primary mailbox has Outlook's content index (Instant Search); the delegate mailbox and the PST do not.
$primaryStore = New-Store 'store-primary' 'owner@example.com' 0 '' @{ 6 = $inbox; 9 = $calendar; 5 = $sentFolder; 16 = $draftsFolder; 3 = $deletedFolder } $true
[void]$primaryStore.Root.Folders.Add($bulk)
foreach ($extra in @((New-Folder 'Mixed' $mixedMail), (New-Folder 'Locked' $lockedMail), (New-Folder 'Prompt' $promptMail),
    (New-Folder 'Flaky' $flakyMail))) { [void]$primaryStore.Root.Folders.Add($extra) }
foreach ($mail in $inboxMail) { $inbox | Out-Null; $mail.Parent | Add-Member NoteProperty Store $primaryStore -Force }
# The delegate mailbox's Table has no SenderEmailType, message class, preview or attachment flag, and its Sort refuses the
# bracketed [ReceivedTime]: the search still works (snippets then come from Body).
$delegateStore = New-Store 'store-delegate' 'Team Desk' 1 '' @{ 6 = (New-Folder 'Inbox' $delegateMail @('SenderEmailType', 'MessageClass',
    'http://schemas.microsoft.com/mapi/proptag/0x3FD9001F', 'http://schemas.microsoft.com/mapi/proptag/0x0E1B000B') 'ReceivedTime') }
$stores = @($primaryStore, $delegateStore,
    (New-Store 'store-archive' 'Archive 2025' 3 'C:\Synthetic\archive.pst' @{}))
$session = [pscustomobject]@{ DefaultStore = $primaryStore; Stores = $stores
    Accounts = @([pscustomobject]@{ SmtpAddress = 'owner@example.com'; DeliveryStore = $primaryStore }) }
$session | Add-Member ScriptMethod GetItemFromID {
    param($entryId, $storeId)
    $found = @(@($inboxMail) + @($delegateMail) + @($bulkMail) + @($mixedMail) + @($flakyMail) + @($siguardMail) + @($script:created) |
        Where-Object { $_.EntryID -ceq $entryId })
    if (!$found.Count) { throw [Runtime.InteropServices.COMException]::new('The operation failed.', -2147221233) }
    return $found[0]
}
$created = [Collections.Generic.List[object]]::new()
$app = [pscustomobject]@{ Session = $session }
# Attachments of a new mail: Add(source, type, position, displayName), as Outlook takes them. A file (olByValue = 1) must
# exist and be an Outlook message file the harness wrote; an embedded item (olEmbeddeditem = 5) is an item object.
function New-Attachments {
    $attachments = [FakeAttachments]::new()
    $attachments.Adder = {
        param($source, $type, $name)
        if ([int]$type -eq 1) {
            if (!(Test-Path -LiteralPath ([string]$source))) { throw 'Attachment file missing' }
            if (([IO.File]::ReadAllText([string]$source)) -notmatch '^SYNTHETIC-MSG ') { throw 'Not a saved message' }
            $script:log.Add('attach-file:' + $name)
        } elseif ([int]$type -eq 5) {
            if ($null -eq $source -or !$source.PSObject.Properties['EntryID']) { throw 'Not an Outlook item' }
            $script:log.Add('attach-item:' + $name)
        } else { throw "Unexpected attachment type $type" }
        [pscustomobject]@{ DisplayName = [string]$name; FileName = [string]$name; Type = [int]$type }
    }
    return ,$attachments
}

# A recipient from '"Name" <address>' or a bare address, as Outlook parses a one-off entry.
function New-TypedRecipient([string]$text) {
    $name = $text
    $address = $text
    if ($text -match '^"([^"]*)" <([^<>]+)>$') { $name = $Matches[1]; $address = $Matches[2] }
    return [pscustomobject]@{ Name = $name; Address = $address; Type = 1; AddressEntry = [pscustomobject]@{ AddressEntryUserType = 30; Address = $address } }
}

$app | Add-Member ScriptMethod CreateItem {
    param($kind)
    $mail = [pscustomobject]@{ Subject = ''; Body = ''; HTMLBody = ''; EntryID = ''; Sent = $false; MessageClass = 'IPM.Note'; Parent = $null
        Recipients = (New-Collection @() { param($text) New-TypedRecipient $text }); Attachments = (New-Attachments) }
    $mail | Add-Member ScriptMethod Send { $script:log.Add('send:' + $this.Subject); $this.Sent = $true }
    $mail | Add-Member ScriptMethod Save {
        $script:log.Add('save:' + $this.Subject)
        if (!$this.EntryID) { $this.EntryID = 'draft-' + ($script:created.IndexOf($this) + 1) }
        $this.Parent = $script:draftsFolder
    }
    $script:created.Add($mail)
    return $mail
}
$script:draftsFolder = $draftsFolder
$draftsFolder | Add-Member NoteProperty Store $primaryStore -Force
# Siguard messages save as .msg (a small synthetic file); siguard-12 refuses SaveAs, so it is attached as an embedded item.
foreach ($mail in $siguardMail) {
    $mail | Add-Member ScriptMethod SaveAs {
        param($path, $type)
        if ([int]$type -ne 9) { throw 'Expected olMSGUnicode' }
        if ($this.EntryID -ceq 'siguard-12') { throw [Runtime.InteropServices.COMException]::new('The operation failed.', -2147467259) }
        [IO.File]::WriteAllText([string]$path, 'SYNTHETIC-MSG ' + $this.EntryID)
        $script:log.Add('saveas:' + [IO.Path]::GetFileName([string]$path))
    }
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
$search = {
    param($extra)
    $plan = @{ operation = 'search'; stores = @('store-primary'); folder = 'inbox'; start = '2026-12-08T16:00:00.000Z'
        end = '2026-12-09T16:00:00.000Z'; limit = 20 }
    foreach ($key in $extra.Keys) { $plan[$key] = $extra[$key] }
    Invoke-Fake $plan
}
$results.unread = (& $search @{ unread = $true })
$results.multi = (& $search @{ stores = @('store-primary', 'store-delegate'); limit = 1 })
$results.delegate = (& $search @{ stores = @('store-delegate') })
$reads = $script:bodyReads
$results.plain = (& $search @{ stores = @('store-primary', 'store-delegate') })
$results.plainBodyReads = $script:bodyReads - $reads
$reads = $script:bodyReads
$results.primaryPlain = (& $search @{})
$results.primaryPlainBodyReads = $script:bodyReads - $reads
$reads = $script:bodyReads
$results.mixed = (& $search @{ folder = 'Mixed' })
$results.mixedBodyReads = $script:bodyReads - $reads
$results.locked = (& $search @{ folder = 'Locked' })
$results.prompt = (& $search @{ folder = 'Prompt' })
$lookups = $script:exchangeLookups
$results.flaky = (& $search @{ folder = 'Flaky' })
$results.flakyLookups = $script:exchangeLookups - $lookups
$results.flakyX500 = $flakyEntry.Address
$results.quoteSender = (& $search @{ sender = "O'Brien" })
$results.percentSubject = (& $search @{ subject = '50% "final"' })
$results.injectedSubject = (& $search @{ subject = "x' OR '1'='1" })
$results.replyToRead = (Invoke-Fake @{ operation = 'read'; entryId = 'entry-e'; storeId = 'store-primary' })
$results.replyToDraft = (Invoke-Fake @{ operation = 'reply-draft'; entryId = 'entry-e'; storeId = 'store-primary'; all = $false; body = 'ok' })
try { throw [Runtime.InteropServices.COMException]::new('Server execution failed', -2146959355) } catch { $results.elevation = Get-FailureCode $_ }
$lookups = $script:exchangeLookups
$reads = $script:bodyReads
$watch = [Diagnostics.Stopwatch]::StartNew()
$results.bulkLimit = (& $search @{ folder = 'Bulk'; limit = 50; start = '2026-12-02T16:00:00.000Z' })
$results.bulkLimitMs = $watch.ElapsedMilliseconds
$results.bulkLimitLookups = $script:exchangeLookups - $lookups
$results.bulkLimitBodyReads = $script:bodyReads - $reads
$lookups = $script:exchangeLookups
$watch.Restart()
$results.bulkSender = (& $search @{ folder = 'Bulk'; sender = 'Target Person' })
$results.bulkSenderMs = $watch.ElapsedMilliseconds
$results.bulkLookups = $script:exchangeLookups - $lookups
$watch.Restart()
$results.bulkKeyword = (& $search @{ folder = 'Bulk'; keyword = 'no-such-needle' })
$results.bulkKeywordMs = $watch.ElapsedMilliseconds
# Keyword modes. The Siguard keyword (Latin) on the indexed primary mailbox uses the content index in all four folders and
# reads no message body; the same search without the index uses a store-side LIKE; a CJK keyword uses LIKE even on an
# indexed store (the index matches words, not substrings).
$siguardPlan = @{ folders = @('inbox', 'sent', 'drafts', 'deleted'); keyword = 'Siguard'; start = '2025-12-10T16:00:00.000Z'
    end = '2026-12-10T16:00:00.000Z'; limit = 300; threads = $true }
$reads = $script:bodyReads
$results.siguardIndex = (& $search $siguardPlan)
$results.siguardIndexBodyReads = $script:bodyReads - $reads
$primaryStore.IsInstantSearchEnabled = $false
$reads = $script:bodyReads
$results.siguardLike = (& $search $siguardPlan)
$results.siguardLikeBodyReads = $script:bodyReads - $reads
$primaryStore.IsInstantSearchEnabled = $true
$reads = $script:bodyReads
$results.siguardCjk = (& $search @{ folders = @('inbox', 'sent', 'drafts', 'deleted'); keyword = '供應商'; start = '2025-12-10T16:00:00.000Z'
    end = '2026-12-10T16:00:00.000Z'; limit = 300 })
$results.siguardCjkBodyReads = $script:bodyReads - $reads
# The resumable body scan: the Bulk folder refuses keyword filters, so 'needle-bulk' scans bodies, at most 300 per call;
# each call returns what it found with a cursor, and the next call continues after the last row read.
$scanPlan = @{ folder = 'Bulk'; keyword = 'needle-bulk'; start = '2026-12-09T00:13:00.000Z'; end = '2026-12-09T16:00:00.000Z'; limit = 50 }
$scanCalls = [Collections.Generic.List[object]]::new()
$cursor = $null
for ($call = 0; $call -lt 6; $call++) {
    $scanStep = @{} + $scanPlan
    if ($null -ne $cursor) { $scanStep.cursor = $cursor }
    $reads = $script:bodyReads
    $answer = & $search $scanStep
    if (!$answer.ok) { $scanCalls.Add(@{ ok = $false; error = $answer.error; text = $answer.text }); break }
    $data = $answer.data
    $scanCalls.Add(@{ ok = $answer.ok; rows = @($data['rows'] | ForEach-Object { $_.entryId }); partial = [bool]$data['partial']
        capped = [bool]$data['capped']; modes = $data['modes']; bodyReads = $script:bodyReads - $reads; cursor = $data['cursor'] })
    if (!$data['partial']) { break }
    $cursor = $data['cursor']
}
$results.scanCalls = $scanCalls.ToArray()
# A time slice that has already passed stops before the first folder: no rows, partial, and a cursor at that folder.
$results.budgetStop = (& $search ($scanPlan + @{ budgetMs = 1 }))
# A new draft with the six threads' latest messages attached (the Siguard scenario), saved and never sent. The .msg files
# are written to the stage's draft-attachments folder and deleted afterwards; siguard-12 refuses SaveAs and is embedded.
$latest = @('siguard-17', 'siguard-15', 'siguard-12', 'siguard-10', 'siguard-07', 'siguard-04')
$results.newDraft = (Invoke-Fake @{ operation = 'draft'; subject = 'Siguard mail threads'; body = 'Latest message of each thread attached.'
    html = $false; to = @(@{ name = 'Synthetic Recipient'; address = 'recipient@example.com' }); cc = @(); bcc = @()
    messages = @($latest | ForEach-Object { @{ entryId = $_; storeId = 'store-primary' } }) })
$results.newDraftFolderLeft = (Test-Path -LiteralPath (Join-Path $Stage 'draft-attachments'))
$results.newDraftSent = [bool]($script:created | Where-Object { $_.Subject -ceq 'Siguard mail threads' } | Select-Object -First 1).Sent
$results.embeddedOnly = (Invoke-Fake @{ operation = 'draft'; subject = 'Embedded'; body = 'x'; html = $true; to = @(); cc = @(); bcc = @()
    messages = @(@{ entryId = 'siguard-12'; storeId = 'store-primary' }) })
$results.sendDraft = (Invoke-Fake @{ operation = 'send-draft'; entryId = 'draft-2'; storeId = 'store-primary'; expected = @('recipient@example.com') })
$results.sendSentItem = (Invoke-Fake @{ operation = 'send-draft'; entryId = 'siguard-02'; storeId = 'store-primary'; expected = @('lab@example.org') })
# Review fixes (2026-12-11). A draft with an unresolved display name: ResolveAll would fill in an address-book address the
# owner never wrote, so after resolving, send-draft reads the addresses again and refuses. Without plan.expected it refuses too.
$unresolved = $app.CreateItem(0)
$unresolved.Subject = 'Unresolved recipient'
$unresolved.EntryID = 'draft-unresolved'
$unresolved.Parent = $draftsFolder
[void]$unresolved.Recipients.Values.Add([pscustomobject]@{ Name = 'Synthetic Recipient'; Address = 'recipient@example.com'; Type = 1
    AddressEntry = [pscustomobject]@{ AddressEntryUserType = 30; Address = 'recipient@example.com' } })
[void]$unresolved.Recipients.Values.Add([pscustomobject]@{ Name = 'Mallory'; Address = ''; Type = 1; AddressEntry = $null })
$unresolved.Recipients.Count = 2
$unresolved.Recipients.Resolver = {
    param($recipients)
    foreach ($entry in $recipients.Values) {
        if (!$entry.Address) { $entry.Address = 'mallory@example.net'; $entry.AddressEntry = [pscustomobject]@{ AddressEntryUserType = 30; Address = 'mallory@example.net' } }
    }
}
$results.sendUnresolved = (Invoke-Fake @{ operation = 'send-draft'; entryId = 'draft-unresolved'; storeId = 'store-primary'; expected = @('recipient@example.com') })
$results.sendWithoutExpected = (Invoke-Fake @{ operation = 'send-draft'; entryId = 'draft-unresolved'; storeId = 'store-primary' })
$results.unresolvedSent = [bool]$unresolved.Sent
# A message whose recipient list fails to load: read says the recipients are incomplete (OEP then never sends it).
$broken = New-Mail 'entry-broken-recipients' (& $utc '2020-01-01T00:00:00Z') 'Alice Synthetic' 'alice@example.org' $false 'Broken list' 'x' $false
$broken.Recipients = [FakeBrokenCollection]::new()
$broken.Parent = $inbox
$script:created.Add($broken)
$results.readBroken = (Invoke-Fake @{ operation = 'read'; entryId = 'entry-broken-recipients'; storeId = 'store-primary' })
# Display names lose quotes, angle brackets, semicolons, backslashes and control characters before Recipients.Add.
$results.oddName = (Invoke-Fake @{ operation = 'draft'; subject = 'Odd name'; body = 'x'; html = $false
    to = @(@{ name = "Evil; x\y`tz"; address = 'recipient@example.com' }); cc = @(); bcc = @(); messages = @() })
# A zh-TW mailbox whose default Drafts folder has a localized name (CAO-GAO): found by the default folder's EntryID, so
# its drafts are dated by their last change (their ReceivedTime is far in the future).
$zhName = [string][char]0x8349 + [string][char]0x7A3F
$zhDrafts = New-Folder $zhName @($siguardJson.messages | Where-Object { $_.folder -ceq 'Drafts' } | ForEach-Object { New-SiguardMail $_ })
$zhDrafts | Add-Member NoteProperty EntryID 'folder-zh-drafts'
$zhStore = New-Store 'store-zh' 'Synthetic zh mailbox' 0 '' @{ 16 = $zhDrafts } $false
[void]$zhStore.Root.Folders.Add($zhDrafts)
$session.Stores = @($stores) + @($zhStore)
$results.localizedDrafts = (& $search @{ stores = @('store-zh'); folder = $zhName; start = '2025-12-10T16:00:00.000Z'; end = '2026-12-10T16:00:00.000Z'; limit = 50 })
$results.localizedDraftIds = @($siguardJson.messages | Where-Object { $_.folder -ceq 'Drafts' } | ForEach-Object { $_.id })
# The per-mailbox row cap carries over a continuation: with limit 1, the third call of the resumable scan finds the row
# limit already reached (bulk-1150 was kept by the second call) and reports more instead of returning bulk-900.
function Invoke-LimitedScan([int]$limit) {
    $calls = [Collections.Generic.List[object]]::new()
    $cursor = $null
    for ($call = 0; $call -lt 6; $call++) {
        $scanStep = @{} + $scanPlan
        $scanStep.limit = $limit
        if ($null -ne $cursor) { $scanStep.cursor = $cursor }
        $answer = & $search $scanStep
        if (!$answer.ok) { $calls.Add(@{ ok = $false; error = $answer.error; text = $answer.text }); break }
        $data = $answer.data
        $calls.Add(@{ ok = $true; rows = @($data['rows'] | ForEach-Object { $_.entryId }); partial = [bool]$data['partial']
            more = [bool]$data['more']; cursor = $data['cursor'] })
        if (!$data['partial']) { break }
        $cursor = $data['cursor']
    }
    return , $calls.ToArray()
}
$results.limitedCalls = Invoke-LimitedScan 1
# Re-check fix 1: a continuation that resumes with kept = 1 (a row kept by an earlier call) and no rows of its own, whose
# first row is filtered out (bulk-1200: the keyword is not in its body). Its cursor bookkeeping must not index the empty
# row list of this call.
$resumedStep = @{} + $scanPlan
$resumedStep.limit = 2
$resumedCursor = $results.limitedCalls[0].cursor
$resumedStep.cursor = [pscustomobject]@{ store = $resumedCursor.store; folder = $resumedCursor.folder; before = $resumedCursor.before
    seen = $resumedCursor.seen; kept = 1 }
$resumedAnswer = & $search $resumedStep
$results.resumed = @{ ok = $resumedAnswer.ok; error = $resumedAnswer['error']
    rows = @($(if ($resumedAnswer.ok) { $resumedAnswer.data['rows'] | ForEach-Object { $_.entryId } }))
    partial = $(if ($resumedAnswer.ok) { [bool]$resumedAnswer.data['partial'] } else { $false }) }
$results.draftHtml = $script:replies[0].HTMLBody
$results.log = $log.ToArray()
ConvertTo-Json -InputObject $results -Depth 10 -Compress
