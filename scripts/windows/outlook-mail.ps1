param([string]$Plan, [string]$Result)

# OEP Outlook mail and calendar through classic desktop Outlook (COM). Runs in Windows PowerShell 5.1, which has
# Marshal.GetActiveObject. One plan per process; apps/adapter/src/runs/outlook-com.ts applies a technical timeout to it.
# Nothing here sets UnRead, opens an inspector or marks a message read. The functions take the Outlook application and the
# culture as arguments so tests can drive them with a synthetic object model (tests/fixtures/outlook/fake-outlook.ps1).

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$script:StartingOutlook = $false

function Fail([string]$code) { throw [InvalidOperationException]::new("OEP:$code") }

function Release-OutlookObject($value) {
    if ($null -ne $value -and [Runtime.InteropServices.Marshal]::IsComObject($value)) {
        [void][Runtime.InteropServices.Marshal]::ReleaseComObject($value)
    }
}

function Assert-OutlookActive([string]$root) {
    if ($root -and (Test-Path -LiteralPath (Join-Path $root 'cancelled'))) { throw 'Outlook operation cancelled' }
}

function Get-OutlookApplication([string]$root) {
    # Classic Outlook registers Outlook.Application; the new Outlook (olk.exe) has no COM object model.
    if ($null -eq [Type]::GetTypeFromProgID('Outlook.Application')) {
        $newOutlook = $null
        try { $newOutlook = Get-AppxPackage -Name 'Microsoft.OutlookForWindows' -ErrorAction SilentlyContinue } catch { }
        if ($newOutlook) { Fail 'outlook-new-only' }
        Fail 'outlook-not-installed'
    }
    try { return [Runtime.InteropServices.Marshal]::GetActiveObject('Outlook.Application') } catch { }
    # Not running (or running at another integrity level). Starting it can show the profile prompt; the caller's
    # timeout reports that as outlook-not-running because of this marker.
    $script:StartingOutlook = $true
    if ($root) { [IO.File]::WriteAllText((Join-Path $root 'starting-outlook'), '') }
    try { return New-Object -ComObject Outlook.Application } catch { Fail 'outlook-not-running' }
}

function Get-FailureCode($failure) {
    $exception = $failure.Exception
    while ($null -ne $exception) {
        if ($exception.Message -match '^OEP:(outlook-[a-z-]+)$') { return $Matches[1] }
        $hr = '{0:X8}' -f $exception.HResult
        if ($hr -ceq '8004010F') { return 'outlook-message-not-found' }
        if ($hr -in @('80004004', '80070005')) { return 'outlook-blocked' }
        if ($hr -in @('80010001', '8001010A', '80010100')) {
            if ($script:StartingOutlook) { return 'outlook-not-running' } else { return 'outlook-security-prompt' }
        }
        # CO_E_SERVER_EXEC_FAILURE: Outlook runs at another elevation (one side "Run as administrator").
        if ($hr -ceq '80080005') { return 'outlook-elevation' }
        if ($hr -in @('800401E3', '800706BA', '800706BE')) { return 'outlook-not-running' }
        $exception = $exception.InnerException
    }
    return 'outlook-failed'
}

# Restrict filters take local date-times in the user's locale. The pattern comes from the culture's short date pattern
# with two-digit month and day and a 24-hour time, for example 'yyyy/MM/dd HH:mm' in zh-TW.
function Format-OutlookFilterDate([datetime]$utc, [Globalization.CultureInfo]$culture) {
    $pattern = $culture.DateTimeFormat.ShortDatePattern -replace '(?<!M)M(?!M)', 'MM' -replace '(?<!d)d(?!d)', 'dd'
    return $utc.ToLocalTime().ToString($pattern + ' HH:mm', $culture)
}

function ConvertFrom-PlanTime([string]$value) {
    return [datetime]::Parse($value, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::AdjustToUniversal)
}

function ConvertTo-PlanTime($value) {
    if ($value -isnot [datetime]) { return '' }
    return $value.ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ', [Globalization.CultureInfo]::InvariantCulture)
}

function Get-Text($value, [int]$limit) {
    if ($null -eq $value) { return '' }
    $text = [string]$value
    if ($text.Length -gt $limit) { $text = $text.Substring(0, $limit) }
    return $text
}

function Get-EntryAddress($entry) {
    if ($null -eq $entry) { return '' }
    try {
        # olExchangeUserAddressEntry (0) and olExchangeRemoteUserAddressEntry (5) carry an X500 address.
        if ($entry.AddressEntryUserType -in @(0, 5)) {
            $user = $entry.GetExchangeUser()
            if ($null -ne $user) { return [string]$user.PrimarySmtpAddress }
        }
        if ($entry.AddressEntryUserType -in @(1)) {
            $list = $entry.GetExchangeDistributionList()
            if ($null -ne $list) { return [string]$list.PrimarySmtpAddress }
        }
        return [string]$entry.Address
    } catch { return '' }
}

function Get-SenderAddress($item) {
    try {
        if ([string]$item.SenderEmailType -ceq 'EX') {
            $address = Get-EntryAddress $item.Sender
            if ($address) { return $address }
        }
        return [string]$item.SenderEmailAddress
    } catch { return '' }
}

function Get-People($item, [int]$type) {
    $people = [Collections.Generic.List[object]]::new()
    try {
        foreach ($recipient in $item.Recipients) {
            if ($recipient.Type -ne $type) { continue }
            $address = Get-EntryAddress $recipient.AddressEntry
            if (!$address) { $address = [string]$recipient.Address }
            $people.Add(@{ name = [string]$recipient.Name; address = $address })
        }
    } catch { }
    return ,$people.ToArray()
}

# Reply-To recipients (MailItem.ReplyRecipients): Reply and Reply All address them instead of the sender.
function Get-ReplyRecipients($item) {
    $people = [Collections.Generic.List[object]]::new()
    try {
        foreach ($recipient in $item.ReplyRecipients) {
            $address = Get-EntryAddress $recipient.AddressEntry
            if (!$address) { $address = [string]$recipient.Address }
            $people.Add(@{ name = [string]$recipient.Name; address = $address })
        }
    } catch { }
    return ,$people.ToArray()
}

function Get-StoreKind($store, [string]$defaultId) {
    if ($store.StoreID -ceq $defaultId) { return 'primary' }
    switch ([int]$store.ExchangeStoreType) {
        0 { return 'primary' }
        1 { return 'delegate' }
        4 { return 'delegate' }
        3 { if ([string]$store.FilePath -match '\.pst$') { return 'pst' } else { return 'other' } }
        default { return 'other' }
    }
}

function Get-OutlookStores($session) {
    $defaultId = [string]$session.DefaultStore.StoreID
    $addresses = @{}
    try {
        foreach ($account in $session.Accounts) {
            try { $addresses[[string]$account.DeliveryStore.StoreID] = [string]$account.SmtpAddress } catch { }
        }
    } catch { }
    $stores = [Collections.Generic.List[object]]::new()
    foreach ($store in $session.Stores) {
        $id = [string]$store.StoreID
        $address = ''
        if ($addresses.ContainsKey($id)) { $address = $addresses[$id] }
        $stores.Add(@{ storeId = $id; name = [string]$store.DisplayName; address = $address; primary = ($id -ceq $defaultId)
            kind = (Get-StoreKind $store $defaultId) })
    }
    return ,$stores.ToArray()
}

function Find-OutlookFolder($store, [string]$name) {
    $known = @{ inbox = 6; sent = 5; drafts = 16; deleted = 3; junk = 23; outbox = 4; calendar = 9 }
    $key = $name.ToLowerInvariant()
    if ($known.ContainsKey($key)) {
        try { return $store.GetDefaultFolder($known[$key]) } catch { return $null }
    }
    # A folder by name or path (Inbox/Projects), up to three levels under the store root.
    $parts = @($name -split '[\\/]' | Where-Object { $_ })
    $level = @($store.GetRootFolder())
    foreach ($part in $parts) {
        $next = @()
        foreach ($folder in $level) {
            foreach ($child in $folder.Folders) { if ([string]$child.Name -ieq $part) { $next += $child } }
        }
        if (!$next.Count -and $parts.Count -eq 1) {
            foreach ($folder in $level) { foreach ($child in $folder.Folders) {
                foreach ($grandchild in $child.Folders) { if ([string]$grandchild.Name -ieq $part) { $next += $grandchild } }
            } }
        }
        $level = $next
        if (!$level.Count) { return $null }
    }
    return $level[0]
}

function Get-StoreById($session, [string]$storeId) {
    foreach ($store in $session.Stores) { if ([string]$store.StoreID -ceq $storeId) { return $store } }
    Fail 'outlook-input-invalid'
}

function Get-Snippet($item) {
    try { return ((Get-Text $item.Body 600) -replace '\s+', ' ').Trim() } catch { return '' }
}

# A DASL LIKE literal for a user value: single-quoted with '' for a quote. LIKE has no escape for its wildcards, so a value
# with %, _, double quotes, brackets, backslashes or control characters is not pushed into the filter; PowerShell filters
# those rows instead.
function ConvertTo-DaslLike([string]$value) {
    if (!$value -or $value -match '[%_"\[\]\\\x00-\x1f]') { return $null }
    return "'%" + $value.Replace("'", "''") + "%'"
}

# The subject and sender conditions as one DASL filter (applied to the date-restricted items), where the values allow it.
function Get-DaslFilter($plan) {
    $parts = [Collections.Generic.List[string]]::new()
    if ($plan.PSObject.Properties['subject']) {
        $literal = ConvertTo-DaslLike ([string]$plan.subject)
        if ($literal) { $parts.Add('"urn:schemas:httpmail:subject" LIKE ' + $literal) }
    }
    if ($plan.PSObject.Properties['sender']) {
        $literal = ConvertTo-DaslLike ([string]$plan.sender)
        # fromemail is the X500 address for Exchange senders; 0x5D01001F (PR_SENDER_SMTP_ADDRESS) is their SMTP address.
        if ($literal) { $parts.Add('("urn:schemas:httpmail:fromname" LIKE ' + $literal + ' OR "urn:schemas:httpmail:fromemail" LIKE ' +
            $literal + ' OR "http://schemas.microsoft.com/mapi/proptag/0x5D01001F" LIKE ' + $literal + ')') }
    }
    if (!$parts.Count) { return $null }
    return '@SQL=' + ($parts -join ' AND ')
}

function Test-Contains([string]$text, [string]$part) { return $text.IndexOf($part, [StringComparison]::OrdinalIgnoreCase) -ge 0 }

# The columns of a search row. The required ones are built-in names every store's Table supports; the others are MAPI
# properties a store may lack: the sender's SMTP address (PR_SENDER_SMTP_ADDRESS), the attachment flag (PR_HASATTACH)
# and the message preview Outlook shows in the message list (PR_PREVIEW, about 255 characters). A missing optional
# column only leaves its value empty. Body is not a Table column: only kept rows without a preview open their message
# for a Body snippet (at most plan.limit per mailbox).
$script:MailTableColumns = @(
    @{ key = 'entryId'; name = 'EntryID'; required = $true },
    @{ key = 'subject'; name = 'Subject'; required = $true },
    @{ key = 'received'; name = 'ReceivedTime'; required = $true },
    @{ key = 'unread'; name = 'UnRead'; required = $true },
    @{ key = 'senderName'; name = 'SenderName'; required = $true },
    @{ key = 'senderEmail'; name = 'SenderEmailAddress'; required = $true },
    @{ key = 'messageClass'; name = 'MessageClass'; required = $false },
    @{ key = 'senderType'; name = 'SenderEmailType'; required = $false },
    @{ key = 'senderSmtp'; name = 'http://schemas.microsoft.com/mapi/proptag/0x5D01001F'; required = $false },
    @{ key = 'hasAttachments'; name = 'http://schemas.microsoft.com/mapi/proptag/0x0E1B000B'; required = $false },
    @{ key = 'preview'; name = 'http://schemas.microsoft.com/mapi/proptag/0x3FD9001F'; required = $false }
)

# A Table of the folder's mail for the Jet filter (date and unread), restricted again by the DASL filter (subject and
# sender) and sorted newest first. A Table reads only its columns, so a row costs one call instead of opening a MailItem.
function Open-OutlookMailTable($folder, [string]$filter, $dasl) {
    $table = $folder.GetTable($filter, 0) # olUserItems
    if ($dasl) {
        $restricted = $table.Restrict($dasl)
        Release-OutlookObject $table
        $table = $restricted
    }
    $columns = $table.Columns
    $columns.RemoveAll()
    $keys = [Collections.Generic.List[string]]::new()
    foreach ($column in $script:MailTableColumns) {
        try { [void]$columns.Add($column.name); $keys.Add($column.key) } catch { if ($column.required) { throw } }
    }
    # Some stores refuse the bracketed name in Table.Sort; the bare property name is the documented alternative.
    try { $table.Sort('[ReceivedTime]', $true) } catch { $table.Sort('ReceivedTime', $true) }
    return @{ table = $table; keys = $keys.ToArray() }
}

# Mail-like items only, as the per-item search kept them: messages (IPM.Note, including signed and encrypted ones), meeting
# requests and responses (IPM.Schedule.Meeting.*) and posts (IPM.Post). The old search read SenderName first, which report
# items (REPORT.IPM.Note.NDR, read receipts) and recall or task items lack, so it skipped them; a Table returns every
# item. Without the MessageClass column the row is kept.
function Test-MailClass([string]$class) {
    if (!$class) { return $true }
    return $class -like 'IPM.Note*' -or $class -like 'IPM.Schedule.Meeting*' -or $class -like 'IPM.Post*'
}

function Read-OutlookMailRow($row, [string[]]$keys) {
    $values = @($row.GetValues())
    $record = @{}
    for ($index = 0; $index -lt $keys.Count -and $index -lt $values.Count; $index++) {
        $value = $values[$index]
        if ($value -is [DBNull]) { $value = $null }
        $record[$keys[$index]] = $value
    }
    return $record
}

# The sender's SMTP address for a Table row. Exchange (EX) senders have an X500 address in SenderEmailAddress: the
# PR_SENDER_SMTP_ADDRESS column answers for most; otherwise the message is opened and its sender resolved through
# GetExchangeUser, once per X500 address in this call ($cache). Only a resolved SMTP address is cached: a failed lookup
# (address book offline, or GetExchangeUser refused) is tried again for the next row from that sender.
function Resolve-OutlookRowSender($session, $record, [string]$storeId, [hashtable]$cache) {
    $address = [string]$record['senderEmail']
    $type = [string]$record['senderType']
    $exchange = $(if ($type) { $type -ceq 'EX' } else { $address -match '^/o=' })
    if (!$exchange) { return $address }
    $smtp = [string]$record['senderSmtp']
    if ($smtp) { return $smtp }
    if ($address -and $cache.ContainsKey($address)) { return $cache[$address] }
    $resolved = ''
    $item = $null
    try {
        $item = $session.GetItemFromID([string]$record['entryId'], $storeId)
        $resolved = Get-SenderAddress $item
    } catch { } finally { Release-OutlookObject $item }
    if (!$resolved -or $resolved -ceq $address -or $resolved -match '^/o=') { return $address }
    if ($address) { $cache[$address] = $resolved }
    return $resolved
}

# The Body snippet of a kept row whose store has no preview (PST, IMAP, S/MIME or old mail). Reading Body never marks the
# message read. The body the keyword scan already read is reused. A refused access or security prompt fails the search;
# any other failure leaves the snippet empty.
function Get-RowBodySnippet($session, [string]$entryId, [string]$storeId, $bodyText) {
    if ($null -ne $bodyText) { return ((Get-Text $bodyText 600) -replace '\s+', ' ').Trim() }
    $item = $null
    try {
        $item = $session.GetItemFromID($entryId, $storeId)
        return ((Get-Text $item.Body 600) -replace '\s+', ' ').Trim()
    } catch {
        if ((Get-FailureCode $_) -in @('outlook-blocked', 'outlook-security-prompt')) { throw }
        return ''
    } finally { Release-OutlookObject $item }
}

# Each mailbox is searched and limited on its own (up to plan.limit rows each); OEP merges and sorts the rows. Date and
# unread go into the Table filter, subject and sender into a DASL Restrict where possible. The snippet is the preview
# column, SMTP addresses are resolved only for rows that are kept, and messages are opened only for the keyword's body scan
# (capped) and for kept rows without a preview. A row that fails to read is skipped, except when Outlook refuses access or
# shows a security prompt: that fails the search instead of reporting no mail.
function Search-OutlookMail($session, $plan, [Globalization.CultureInfo]$culture, [string]$root) {
    $start = ConvertFrom-PlanTime $plan.start
    $end = ConvertFrom-PlanTime $plan.end
    $filter = "[ReceivedTime] >= '" + (Format-OutlookFilterDate $start $culture) + "' AND [ReceivedTime] < '" + (Format-OutlookFilterDate $end $culture) + "'"
    $wantUnread = $plan.PSObject.Properties['unread'] -and [bool]$plan.unread
    if ($wantUnread) { $filter += ' AND [UnRead] = True' }
    $dasl = Get-DaslFilter $plan
    $sender = $(if ($plan.PSObject.Properties['sender']) { [string]$plan.sender } else { $null })
    $subjectPart = $(if ($plan.PSObject.Properties['subject']) { [string]$plan.subject } else { $null })
    $keyword = $(if ($plan.PSObject.Properties['keyword']) { [string]$plan.keyword } else { $null })
    $rows = [Collections.Generic.List[object]]::new()
    $more = $false
    $capped = $false
    $senders = @{}
    foreach ($storeId in @($plan.stores)) {
        $store = Get-StoreById $session ([string]$storeId)
        $folder = Find-OutlookFolder $store ([string]$plan.folder)
        if ($null -eq $folder) { continue }
        $opened = Open-OutlookMailTable $folder $filter $dasl
        $table = $opened.table
        $account = [string]$store.DisplayName
        $folderName = [string]$folder.Name
        $kept = 0
        $scanned = 0
        $bodyScans = 0
        try {
            while (!$table.EndOfTable) {
                Assert-OutlookActive $root
                $row = $table.GetNextRow()
                if ($null -eq $row) { break }
                try {
                    if (++$scanned -gt 1500) { $more = $true; break }
                    $record = Read-OutlookMailRow $row $opened.keys
                    if (!(Test-MailClass ([string]$record['messageClass']))) { continue }
                    $entryId = [string]$record['entryId']
                    $senderName = [string]$record['senderName']
                    $subject = [string]$record['subject']
                    if ($null -ne $subjectPart -and !(Test-Contains $subject $subjectPart)) { continue }
                    $unread = [bool]$record['unread']
                    if ($wantUnread -and !$unread) { continue }
                    $senderAddress = $null
                    if ($null -ne $sender -and !(Test-Contains $senderName $sender)) {
                        $senderAddress = Resolve-OutlookRowSender $session $record ([string]$storeId) $senders
                        if (!(Test-Contains $senderAddress $sender)) { continue }
                    }
                    $bodyText = $null
                    if ($null -ne $keyword -and !(Test-Contains $subject $keyword)) {
                        if (++$bodyScans -gt 300) { $more = $true; $capped = $true; break }
                        $item = $null
                        try {
                            $item = $session.GetItemFromID($entryId, [string]$storeId)
                            $bodyText = Get-Text $item.Body 100000
                        } finally { Release-OutlookObject $item }
                        if (!(Test-Contains $bodyText $keyword)) { continue }
                    }
                    if ($kept -ge [int]$plan.limit) { $more = $true; break }
                    if ($null -eq $senderAddress) { $senderAddress = Resolve-OutlookRowSender $session $record ([string]$storeId) $senders }
                    $snippet = ((Get-Text $record['preview'] 600) -replace '\s+', ' ').Trim()
                    if (!$snippet) { $snippet = Get-RowBodySnippet $session $entryId ([string]$storeId) $bodyText }
                    $rows.Add(@{ entryId = $entryId; storeId = [string]$storeId; receivedAt = (ConvertTo-PlanTime $record['received'])
                        senderName = $senderName; senderAddress = $senderAddress; subject = $subject; unread = $unread
                        attachments = $(if ([bool]$record['hasAttachments']) { 1 } else { 0 })
                        snippet = $snippet; account = $account; folder = $folderName })
                    $kept++
                } catch {
                    if ((Get-FailureCode $_) -in @('outlook-blocked', 'outlook-security-prompt')) { throw }
                    continue
                }
                finally { Release-OutlookObject $row }
            }
        } finally { Release-OutlookObject $table }
    }
    return @{ rows = $rows.ToArray(); more = $more; capped = $capped }
}

function Get-OutlookItem($session, $plan) {
    try { $item = $session.GetItemFromID([string]$plan.entryId, [string]$plan.storeId) } catch {
        $code = Get-FailureCode $_
        if ($code -ne 'outlook-failed') { throw }
        Fail 'outlook-message-not-found'
    }
    if ($null -eq $item) { Fail 'outlook-message-not-found' }
    return $item
}

function Read-OutlookMail($session, $plan) {
    $item = Get-OutlookItem $session $plan
    $attachments = [Collections.Generic.List[object]]::new()
    $index = 0
    foreach ($attachment in $item.Attachments) {
        $index++
        $attachments.Add(@{ index = $index; name = [string]$attachment.FileName; size = [long]$attachment.Size })
    }
    $store = $item.Parent.Store
    return @{ entryId = [string]$item.EntryID; storeId = [string]$plan.storeId; receivedAt = (ConvertTo-PlanTime $item.ReceivedTime)
        senderName = [string]$item.SenderName; senderAddress = (Get-SenderAddress $item); subject = [string]$item.Subject
        unread = [bool]$item.UnRead; attachments = $index; snippet = ''; account = [string]$store.DisplayName
        folder = [string]$item.Parent.Name; to = (Get-People $item 1); cc = (Get-People $item 2); replyTo = (Get-ReplyRecipients $item)
        body = (Get-Text $item.Body 60000); attachmentList = $attachments.ToArray() }
}

function Save-OutlookAttachment($session, $plan, [string]$root) {
    $item = Get-OutlookItem $session $plan
    if ([int]$plan.index -lt 1 -or [int]$plan.index -gt $item.Attachments.Count) { Fail 'outlook-input-invalid' }
    $attachment = $item.Attachments.Item([int]$plan.index)
    if ([long]$attachment.Size -gt 20MB) { Fail 'outlook-input-invalid' }
    $name = ([string]$attachment.FileName) -replace '[<>:"/\\|?*\x00-\x1f]', '_'
    if (!$name -or $name -match '^[. ]+$') { $name = 'attachment.bin' }
    $folder = Join-Path $root 'attachment'
    [void][IO.Directory]::CreateDirectory($folder)
    $attachment.SaveAsFile((Join-Path $folder $name))
    return @{ name = $name }
}

function Get-OutlookCalendar($session, $plan, [Globalization.CultureInfo]$culture, [string]$root) {
    $store = Get-StoreById $session ([string]$plan.storeId)
    $folder = Find-OutlookFolder $store 'calendar'
    $events = [Collections.Generic.List[object]]::new()
    if ($null -eq $folder) { return @{ events = $events.ToArray(); more = $false } }
    $start = Format-OutlookFilterDate (ConvertFrom-PlanTime $plan.start) $culture
    $end = Format-OutlookFilterDate (ConvertFrom-PlanTime $plan.end) $culture
    $items = $folder.Items
    $items.IncludeRecurrences = $true
    $items.Sort('[Start]')
    $found = $items.Restrict("[Start] < '$end' AND [End] > '$start'")
    $more = $false
    $item = $found.GetFirst()
    while ($null -ne $item) {
        Assert-OutlookActive $root
        if ($events.Count -ge [int]$plan.limit) { $more = $true; Release-OutlookObject $item; break }
        try {
            $busy = switch ([int]$item.BusyStatus) { 0 { 'free' } 1 { 'tentative' } 2 { 'busy' } 3 { 'away' } 4 { 'working-elsewhere' } default { 'busy' } }
            $events.Add(@{ subject = [string]$item.Subject; start = (ConvertTo-PlanTime $item.Start); end = (ConvertTo-PlanTime $item.End)
                allDay = [bool]$item.AllDayEvent; location = [string]$item.Location; organizer = [string]$item.Organizer
                recurring = [bool]$item.IsRecurring; busy = $busy; snippet = (Get-Snippet $item) })
        } catch { }
        Release-OutlookObject $item
        $item = $found.GetNext()
    }
    return @{ events = $events.ToArray(); more = $more }
}

function Add-ReplyText($reply, [string]$text) {
    # olFormatHTML = 2: keep the quoted HTML and put the escaped reply at the top of the body.
    if ([int]$reply.BodyFormat -eq 2) {
        $html = [string]$reply.HTMLBody
        $escaped = ([Net.WebUtility]::HtmlEncode($text) -replace "`r?`n", '<br>')
        $block = '<div>' + $escaped + '</div><br>'
        $match = [regex]::Match($html, '<body[^>]*>', 'IgnoreCase')
        if ($match.Success) { $reply.HTMLBody = $html.Insert($match.Index + $match.Length, $block) }
        else { $reply.HTMLBody = $block + $html }
    } else {
        $reply.Body = $text + "`r`n`r`n" + [string]$reply.Body
    }
}

function Get-RecipientSummary($mail) {
    return @{ to = (Get-People $mail 1); cc = (Get-People $mail 2); bcc = (Get-People $mail 3); subject = [string]$mail.Subject }
}

function Save-OutlookReplyDraft($session, $plan) {
    $item = Get-OutlookItem $session $plan
    if ($plan.all) { $reply = $item.ReplyAll() } else { $reply = $item.Reply() }
    Add-ReplyText $reply ([string]$plan.body)
    $reply.Save()
    $summary = Get-RecipientSummary $reply
    return @{ to = $summary.to; cc = $summary.cc; subject = $summary.subject }
}

function Send-OutlookMail($app, $session, $plan) {
    if ($plan.PSObject.Properties['reply'] -and $null -ne $plan.reply) {
        $item = Get-OutlookItem $session $plan.reply
        if ($plan.reply.all) { $mail = $item.ReplyAll() } else { $mail = $item.Reply() }
        Add-ReplyText $mail ([string]$plan.body)
        if ([string]$plan.subject) { $mail.Subject = [string]$plan.subject }
    } else {
        $mail = $app.CreateItem(0)
        $mail.Subject = [string]$plan.subject
        $mail.Body = [string]$plan.body
    }
    foreach ($pair in @(@('to', 1), @('cc', 2), @('bcc', 3))) {
        foreach ($address in @($plan.($pair[0]))) {
            if (!$address) { continue }
            $recipient = $mail.Recipients.Add([string]$address)
            $recipient.Type = $pair[1]
        }
    }
    if (!$mail.Recipients.ResolveAll()) { Fail 'outlook-send-failed' }
    $summary = Get-RecipientSummary $mail
    try { $mail.Send() } catch {
        $code = Get-FailureCode $_
        if ($code -eq 'outlook-failed') { Fail 'outlook-send-failed' }
        throw
    }
    $addresses = { param($people) ,@($people | ForEach-Object { $_.address }) }
    return @{ to = (& $addresses $summary.to); cc = (& $addresses $summary.cc); bcc = (& $addresses $summary.bcc); subject = $summary.subject }
}

function Invoke-OutlookPlan($plan, [string]$root, $app, [Globalization.CultureInfo]$culture) {
    $session = $app.Session
    switch -CaseSensitive ([string]$plan.operation) {
        'stores' { return @{ stores = (Get-OutlookStores $session) } }
        'search' { return Search-OutlookMail $session $plan $culture $root }
        'read' { return Read-OutlookMail $session $plan }
        'attachment' { return Save-OutlookAttachment $session $plan $root }
        'calendar' { return Get-OutlookCalendar $session $plan $culture $root }
        'reply-draft' { return Save-OutlookReplyDraft $session $plan }
        'send' { return Send-OutlookMail $app $session $plan }
        default { Fail 'outlook-input-invalid' }
    }
}

if ($Plan -and $Result) {
    $root = Split-Path -LiteralPath $Plan
    $output = $null
    try {
        $inputPlan = [IO.File]::ReadAllText($Plan, [Text.Encoding]::UTF8) | ConvertFrom-Json
        $app = Get-OutlookApplication $root
        Assert-OutlookActive $root
        $output = @{ ok = $true; data = (Invoke-OutlookPlan $inputPlan $root $app ([Globalization.CultureInfo]::CurrentCulture)) }
    } catch {
        $output = @{ ok = $false; error = (Get-FailureCode $_) }
    }
    [IO.File]::WriteAllText($Result, (ConvertTo-Json -InputObject $output -Depth 8 -Compress), [Text.UTF8Encoding]::new($false))
}
