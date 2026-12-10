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

# The recipients of one type (1 To, 2 Cc, 3 Bcc). A failure while listing them leaves the list short; with -Strict it is
# thrown instead, so a caller that must see every recipient (sending a draft) can refuse.
function Get-People($item, [int]$type, [switch]$Strict) {
    $people = [Collections.Generic.List[object]]::new()
    try {
        foreach ($recipient in $item.Recipients) {
            if ($recipient.Type -ne $type) { continue }
            $address = Get-EntryAddress $recipient.AddressEntry
            if (!$address) { $address = [string]$recipient.Address }
            $people.Add(@{ name = [string]$recipient.Name; address = $address })
        }
    } catch { if ($Strict) { throw } }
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

# The same value as a content-index literal (ci_startswith), without the LIKE wildcards; null when it cannot be pushed.
function ConvertTo-DaslWord([string]$value) {
    if (!$value -or $value -match '[%_"\[\]\\\x00-\x1f]') { return $null }
    return "'" + $value.Replace("'", "''") + "'"
}

$script:DaslSmtp = 'http://schemas.microsoft.com/mapi/proptag/0x5D01001F'

# The keyword condition for one search mode, or null when the keyword cannot be pushed into a filter:
#   index  the header fields (subject, sender name and addresses, To and Cc display names) by LIKE, the body through
#          Outlook's content index (ci_startswith on textdescription), so no message is opened;
#   like   the same fields with the body by LIKE: the store evaluates it, still without opening messages through COM.
function Get-KeywordCondition([string]$keyword, [string]$mode) {
    $literal = ConvertTo-DaslLike $keyword
    $word = ConvertTo-DaslWord $keyword
    if (!$literal -or !$word) { return $null }
    $fields = @('urn:schemas:httpmail:subject', 'urn:schemas:httpmail:fromname', 'urn:schemas:httpmail:fromemail', $script:DaslSmtp,
        'urn:schemas:httpmail:displayto', 'urn:schemas:httpmail:displaycc')
    $parts = @($fields | ForEach-Object { '"' + $_ + '" LIKE ' + $literal })
    if ($mode -ceq 'index') { $parts += '"urn:schemas:httpmail:textdescription" ci_startswith ' + $word }
    else { $parts += '"urn:schemas:httpmail:textdescription" LIKE ' + $literal }
    return '(' + ($parts -join ' OR ') + ')'
}

# The subject and sender conditions (and, for the index and like modes, the keyword) as one DASL filter, applied to the
# date-restricted Table, where the values allow it.
function Get-DaslFilter($plan, [string]$mode = 'scan') {
    $parts = [Collections.Generic.List[string]]::new()
    if ($plan.PSObject.Properties['subject']) {
        $literal = ConvertTo-DaslLike ([string]$plan.subject)
        if ($literal) { $parts.Add('"urn:schemas:httpmail:subject" LIKE ' + $literal) }
    }
    if ($plan.PSObject.Properties['sender']) {
        $literal = ConvertTo-DaslLike ([string]$plan.sender)
        # fromemail is the X500 address for Exchange senders; 0x5D01001F (PR_SENDER_SMTP_ADDRESS) is their SMTP address.
        if ($literal) { $parts.Add('("urn:schemas:httpmail:fromname" LIKE ' + $literal + ' OR "urn:schemas:httpmail:fromemail" LIKE ' +
            $literal + ' OR "' + $script:DaslSmtp + '" LIKE ' + $literal + ')') }
    }
    if ($mode -cne 'scan' -and $plan.PSObject.Properties['keyword']) {
        $condition = Get-KeywordCondition ([string]$plan.keyword) $mode
        if ($condition) { $parts.Add($condition) }
    }
    if (!$parts.Count) { return $null }
    return '@SQL=' + ($parts -join ' AND ')
}

function Test-Contains([string]$text, [string]$part) { return $text.IndexOf($part, [StringComparison]::OrdinalIgnoreCase) -ge 0 }

# The columns of a search row. The required ones are built-in names every store's Table supports; the others are MAPI
# properties a store may lack: the sender's SMTP address (PR_SENDER_SMTP_ADDRESS), the attachment flag (PR_HASATTACH),
# the message preview Outlook shows in the message list (PR_PREVIEW, about 255 characters), the To and Cc display names
# (PR_DISPLAY_TO, PR_DISPLAY_CC), the conversation topic and id (PR_CONVERSATION_TOPIC, PR_CONVERSATION_ID) and the last
# change time (drafts have no received time). A missing optional column only leaves its value empty. Body is not a Table
# column: only kept rows without a preview open their message for a Body snippet (at most plan.limit per mailbox), and
# only the scan mode of a keyword search opens messages for their Body.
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
    @{ key = 'preview'; name = 'http://schemas.microsoft.com/mapi/proptag/0x3FD9001F'; required = $false },
    @{ key = 'displayTo'; name = 'http://schemas.microsoft.com/mapi/proptag/0x0E04001F'; required = $false },
    @{ key = 'displayCc'; name = 'http://schemas.microsoft.com/mapi/proptag/0x0E03001F'; required = $false },
    @{ key = 'conversationTopic'; name = 'http://schemas.microsoft.com/mapi/proptag/0x0070001F'; required = $false },
    @{ key = 'conversationId'; name = 'http://schemas.microsoft.com/mapi/proptag/0x30130102'; required = $false },
    @{ key = 'modified'; name = 'LastModificationTime'; required = $false }
)

# A Table of the folder's mail for the Jet filter (date and unread), restricted again by the DASL filter and sorted newest
# first by $timeName. A Table reads only its columns, so a row costs one call instead of opening a MailItem.
function Open-OutlookMailTable($folder, [string]$filter, $dasl, [string]$timeName = 'ReceivedTime') {
    $table = $folder.GetTable($filter, 0) # olUserItems
    if ($dasl) {
        try { $restricted = $table.Restrict($dasl) } catch { Release-OutlookObject $table; throw }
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
    try { $table.Sort("[$timeName]", $true) } catch { $table.Sort($timeName, $true) }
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

# PR_CONVERSATION_ID is binary: a Table returns it as bytes (or, for some stores, as a hex string). Empty when missing.
function ConvertTo-ConversationKey($value) {
    if ($null -eq $value) { return '' }
    if ($value -is [byte[]]) { return (($value | ForEach-Object { $_.ToString('X2') }) -join '') }
    return [string]$value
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

# Whether the store has Outlook's content index (Instant Search). A store that cannot tell counts as not indexed.
function Test-InstantSearch($store) {
    try { return [bool]$store.IsInstantSearchEnabled } catch { return $false }
}

# The search's progress so far (rows and the cursor after them, written together), for apps/adapter/src/runs/outlook-com.ts:
# if the technical timeout stops this process anyway (a hung Restrict or message), OEP returns these rows with a
# continuation instead of an error. Written at each folder start and, while rows are kept, at most every two seconds.
function Write-SearchProgress([string]$root, $state) {
    if (!$root) { return }
    try {
        $json = ConvertTo-Json -InputObject @{ rows = $state.rows.ToArray(); more = $state.more; cursor = $state.cursor; modes = $state.modes.ToArray() } -Depth 8 -Compress
        [IO.File]::WriteAllText((Join-Path $root 'progress.json'), $json, [Text.UTF8Encoding]::new($false))
        $state.written = $state.watch.ElapsedMilliseconds
    } catch { }
}

# Searches each mailbox (plan.stores) and folder (plan.folders, or plan.folder) and limits each mailbox on its own (up to
# plan.limit rows each); OEP merges and sorts the rows. Date and unread go into the Table filter, subject and sender into
# a DASL Restrict where possible. The snippet is the preview column, SMTP addresses are resolved only for rows that are
# kept, and messages are opened only for kept rows without a preview and for the scan mode of a keyword search.
#
# A keyword uses the first mode the folder accepts: 'index' (Outlook's content index, when the store has Instant Search),
# 'like' (a store-side LIKE on the body) or 'scan' (each row's header fields in PowerShell, then its Body; at most 300
# bodies per mailbox and call). A filter the store refuses moves to the next mode.
#
# plan.budgetMs (a slice of the caller's technical timeout, not a product limit) and the 300-body cap stop the search
# early: the result then has partial = true and a cursor (store and folder positions, the time of the last row read and
# the ids read at that time). The same plan with plan.cursor continues after that row. A row that fails to read is
# skipped, except when Outlook refuses access or shows a security prompt: that fails the search instead of reporting no
# mail.
function Search-OutlookMail($session, $plan, [Globalization.CultureInfo]$culture, [string]$root) {
    $watch = [Diagnostics.Stopwatch]::StartNew()
    $budget = $(if ($plan.PSObject.Properties['budgetMs']) { [int]$plan.budgetMs } else { 0 })
    $start = ConvertFrom-PlanTime $plan.start
    $end = ConvertFrom-PlanTime $plan.end
    $from = Format-OutlookFilterDate $start $culture
    $to = Format-OutlookFilterDate $end $culture
    $wantUnread = $plan.PSObject.Properties['unread'] -and [bool]$plan.unread
    $sender = $(if ($plan.PSObject.Properties['sender']) { [string]$plan.sender } else { $null })
    $subjectPart = $(if ($plan.PSObject.Properties['subject']) { [string]$plan.subject } else { $null })
    $keyword = $(if ($plan.PSObject.Properties['keyword']) { [string]$plan.keyword } else { $null })
    $threads = $plan.PSObject.Properties['threads'] -and [bool]$plan.threads
    $folders = @($(if ($plan.PSObject.Properties['folders'] -and $null -ne $plan.folders) { @($plan.folders) } else { @([string]$plan.folder) }))
    $stores = @($plan.stores)
    $resume = $(if ($plan.PSObject.Properties['cursor'] -and $null -ne $plan.cursor) { $plan.cursor } else { $null })
    $state = @{ rows = [Collections.Generic.List[object]]::new(); more = $false; cursor = $null; modes = [Collections.Generic.List[string]]::new()
        watch = $watch; written = 0 }
    $capped = $false
    $partial = $false
    $senders = @{}
    $firstStore = $(if ($resume) { [int]$resume.store } else { 0 })
    for ($storeIndex = $firstStore; $storeIndex -lt $stores.Count -and !$partial; $storeIndex++) {
        $storeId = [string]$stores[$storeIndex]
        $store = Get-StoreById $session $storeId
        $account = [string]$store.DisplayName
        $indexed = Test-InstantSearch $store
        # The default Drafts folder of this mailbox, whatever its localized name (zh-TW Outlook names it in Chinese).
        $draftsId = ''
        try { $draftsId = [string]$store.GetDefaultFolder(16).EntryID } catch { }
        # Rows kept for this mailbox so far, also by the earlier calls of a continued search (the per-mailbox cap).
        $kept = 0
        if ($resume -and $storeIndex -eq [int]$resume.store -and $resume.PSObject.Properties['kept']) { $kept = [int]$resume.kept }
        $bodyScans = 0
        $firstFolder = $(if ($resume -and $storeIndex -eq [int]$resume.store) { [int]$resume.folder } else { 0 })
        for ($folderIndex = $firstFolder; $folderIndex -lt $folders.Count -and !$partial; $folderIndex++) {
            if ($kept -ge [int]$plan.limit) { $state.more = $true; break }
            # The resume point applies to the first folder of the continued call only.
            $skipBefore = $null
            $skipSeen = @()
            if ($resume -and $storeIndex -eq [int]$resume.store -and $folderIndex -eq [int]$resume.folder -and $resume.before) {
                $skipBefore = ConvertFrom-PlanTime ([string]$resume.before)
                $skipSeen = @($resume.seen)
            }
            $state.cursor = @{ store = $storeIndex; folder = $folderIndex; before = $null; seen = @(); kept = $kept }
            if ($skipBefore) { $state.cursor.before = [string]$resume.before; $state.cursor.seen = $skipSeen }
            Write-SearchProgress $root $state
            if ($budget -gt 0 -and $watch.ElapsedMilliseconds -ge $budget) { $partial = $true; break }
            $folderName = [string]$folders[$folderIndex]
            $folder = Find-OutlookFolder $store $folderName
            if ($null -eq $folder) { continue }
            # Drafts have no received time: the default Drafts folder (by EntryID, so a localized name works) uses the last change.
            $isDrafts = $folderName -ieq 'drafts'
            if (!$isDrafts -and $draftsId) { try { $isDrafts = [string]$folder.EntryID -ceq $draftsId } catch { } }
            $timeName = $(if ($isDrafts) { 'LastModificationTime' } else { 'ReceivedTime' })
            $filter = "[$timeName] >= '$from' AND [$timeName] < '$to'"
            if ($wantUnread) { $filter += ' AND [UnRead] = True' }
            # The content index matches words, so a keyword with CJK characters (no spaces between words) skips it and
            # uses the store's substring LIKE instead.
            $modes = [Collections.Generic.List[string]]::new()
            if ($null -ne $keyword -and (Get-KeywordCondition $keyword 'like')) {
                if ($indexed -and $keyword -notmatch '[\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF]') { $modes.Add('index') }
                $modes.Add('like')
            }
            $modes.Add('scan')
            $opened = $null
            $mode = 'scan'
            foreach ($candidate in $modes) {
                try { $opened = Open-OutlookMailTable $folder $filter (Get-DaslFilter $plan $candidate) $timeName; $mode = $candidate; break }
                catch {
                    if ((Get-FailureCode $_) -in @('outlook-blocked', 'outlook-security-prompt')) { throw }
                    if ($candidate -ceq 'scan') { throw }
                }
            }
            if ($null -eq $opened) { Fail 'outlook-failed' }
            if ($null -ne $keyword) { $state.modes.Add($mode) }
            $table = $opened.table
            $folderLabel = [string]$folder.Name
            $scanned = 0
            $timeText = $null
            $entryId = ''
            try {
                while (!$table.EndOfTable) {
                    Assert-OutlookActive $root
                    if ($budget -gt 0 -and $watch.ElapsedMilliseconds -ge $budget) { $partial = $true; break }
                    $row = $table.GetNextRow()
                    if ($null -eq $row) { break }
                    # Whether this call kept this row: $kept also counts rows of earlier calls (a continuation), whose rows
                    # are not in $state.rows, so it never says which row was just added.
                    $keptRow = $false
                    try {
                        $record = Read-OutlookMailRow $row $opened.keys
                        $entryId = [string]$record['entryId']
                        $time = $(if ($timeName -ceq 'LastModificationTime') { $record['modified'] } else { $record['received'] })
                        $timeText = ConvertTo-PlanTime $time
                        # Rows a previous call already read are skipped without counting towards the scan cap.
                        if ($skipBefore -and $time -is [datetime]) {
                            $utcTime = $time.ToUniversalTime()
                            if ($utcTime -gt $skipBefore -or ($utcTime -eq $skipBefore -and $skipSeen -contains $entryId)) { continue }
                            $skipBefore = $null
                        }
                        if (++$scanned -gt 1500) { $state.more = $true; $timeText = $null; break }
                        if (!(Test-MailClass ([string]$record['messageClass']))) { continue }
                        $senderName = [string]$record['senderName']
                        $subject = [string]$record['subject']
                        if ($null -ne $subjectPart -and !(Test-Contains $subject $subjectPart)) { continue }
                        $unread = [bool]$record['unread']
                        if ($wantUnread -and !$unread) { continue }
                        $senderAddress = $null
                        if ($null -ne $sender -and !(Test-Contains $senderName $sender)) {
                            $senderAddress = Resolve-OutlookRowSender $session $record $storeId $senders
                            if (!(Test-Contains $senderAddress $sender)) { continue }
                        }
                        $bodyText = $null
                        if ($null -ne $keyword -and $mode -ceq 'scan') {
                            $headers = @($subject, $senderName, [string]$record['senderEmail'], [string]$record['senderSmtp'],
                                [string]$record['displayTo'], [string]$record['displayCc'])
                            if (!@($headers | Where-Object { Test-Contains $_ $keyword }).Count) {
                                if (++$bodyScans -gt 300) { $state.more = $true; $capped = $true; $partial = $true; break }
                                $item = $null
                                try {
                                    $item = $session.GetItemFromID($entryId, $storeId)
                                    $bodyText = Get-Text $item.Body 100000
                                } finally { Release-OutlookObject $item }
                                if (!(Test-Contains $bodyText $keyword)) { continue }
                            }
                        }
                        if ($kept -ge [int]$plan.limit) { $state.more = $true; break }
                        if ($null -eq $senderAddress) { $senderAddress = Resolve-OutlookRowSender $session $record $storeId $senders }
                        $snippet = ((Get-Text $record['preview'] 600) -replace '\s+', ' ').Trim()
                        if (!$snippet) { $snippet = Get-RowBodySnippet $session $entryId $storeId $bodyText }
                        $entry = @{ entryId = $entryId; storeId = $storeId; receivedAt = $timeText
                            senderName = $senderName; senderAddress = $senderAddress; subject = $subject; unread = $unread
                            hasAttachments = [bool]$record['hasAttachments']; snippet = $snippet; account = $account; folder = $folderLabel }
                        if ($threads) {
                            $entry.conversationId = ConvertTo-ConversationKey $record['conversationId']
                            $entry.conversationTopic = [string]$record['conversationTopic']
                            $entry.displayTo = Get-Text $record['displayTo'] 1000
                            $entry.displayCc = Get-Text $record['displayCc'] 1000
                        }
                        $state.rows.Add($entry)
                        $keptRow = $true
                        $kept++
                        $state.cursor.kept = $kept
                    } catch {
                        if ((Get-FailureCode $_) -in @('outlook-blocked', 'outlook-security-prompt')) { throw }
                        continue
                    } finally {
                        # The cursor moves past every row that was read (kept or not), so a continuation starts after it.
                        if ($null -ne $timeText -and $timeText -and !$skipBefore -and !$partial) {
                            if ($state.cursor.before -ceq $timeText) { $state.cursor.seen = @($state.cursor.seen) + @($entryId) }
                            else { $state.cursor.before = $timeText; $state.cursor.seen = @($entryId) }
                            if ($keptRow -and $watch.ElapsedMilliseconds - $state.written -ge 2000) { Write-SearchProgress $root $state }
                        }
                        $timeText = $null
                        Release-OutlookObject $row
                    }
                }
            } finally { Release-OutlookObject $table }
        }
    }
    $result = @{ rows = $state.rows.ToArray(); more = $state.more; capped = $capped }
    if ($state.modes.Count) { $result.modes = $state.modes.ToArray() }
    if ($partial) { $result.partial = $true; $result.cursor = $state.cursor }
    return $result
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
    # Whether every recipient could be listed: OEP never sends a draft whose recipients it could not all check.
    $recipientsIncomplete = $false
    try { foreach ($type in 1, 2, 3) { [void](Get-People $item $type -Strict) } } catch {
        if ((Get-FailureCode $_) -in @('outlook-blocked', 'outlook-security-prompt')) { throw }
        $recipientsIncomplete = $true
    }
    $attachments = [Collections.Generic.List[object]]::new()
    $index = 0
    foreach ($attachment in $item.Attachments) {
        $index++
        $attachments.Add(@{ index = $index; name = [string]$attachment.FileName; size = [long]$attachment.Size })
    }
    $store = $item.Parent.Store
    return @{ entryId = [string]$item.EntryID; storeId = [string]$plan.storeId; receivedAt = (ConvertTo-PlanTime $item.ReceivedTime)
        senderName = [string]$item.SenderName; senderAddress = (Get-SenderAddress $item); subject = [string]$item.Subject
        unread = [bool]$item.UnRead; hasAttachments = ($index -gt 0); attachments = $index; snippet = ''; account = [string]$store.DisplayName
        folder = [string]$item.Parent.Name; to = (Get-People $item 1); cc = (Get-People $item 2); bcc = (Get-People $item 3)
        replyTo = (Get-ReplyRecipients $item); recipientsIncomplete = $recipientsIncomplete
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

# A file name for a message saved as .msg: its subject without characters Windows refuses, at most 80 characters, unique
# within the draft (" (2)" and so on).
function Get-MessageFileName([string]$subject, [hashtable]$used) {
    $base = ($subject -replace '[<>:"/\\|?*\x00-\x1f]', '_').Trim().TrimEnd('.')
    if (!$base) { $base = 'message' }
    if ($base.Length -gt 80) { $base = $base.Substring(0, 80).TrimEnd() }
    $name = $base + '.msg'
    for ($number = 2; $used.ContainsKey($name.ToLowerInvariant()); $number++) { $name = "$base ($number).msg" }
    $used[$name.ToLowerInvariant()] = $true
    return $name
}

# A recipient as Outlook resolves it without the address book: '"Name" <address>' (a one-off SMTP entry), or the address.
# Quotes, angle brackets, semicolons (Outlook's recipient separator), backslashes and control characters are removed from
# the name, so a name cannot add a second recipient or break out of the quotes.
function Format-DraftRecipient($person) {
    $name = ([string]$person.name) -replace '["<>;\\\x00-\x1f\x7f]', ''
    if ($name.Trim()) { return '"' + $name.Trim() + '" <' + [string]$person.address + '>' }
    return [string]$person.address
}

# A new mail saved in Drafts; it is never sent here. Each attached message is saved as an Outlook .msg file (olMSGUnicode)
# in this operation's folder and attached by value, the method a script on the owner's PC already used successfully; when
# Outlook refuses SaveAs for a message, it is attached as an embedded Outlook item (olEmbeddeditem) instead. The .msg
# files are deleted after the draft is saved (the caller removes the whole folder as well). The draft is read back.
function Save-OutlookDraft($app, $session, $plan, [string]$root) {
    $mail = $app.CreateItem(0)
    $mail.Subject = [string]$plan.subject
    if ([bool]$plan.html) { $mail.HTMLBody = [string]$plan.body } else { $mail.Body = [string]$plan.body }
    foreach ($pair in @(@('to', 1), @('cc', 2), @('bcc', 3))) {
        foreach ($person in @($plan.($pair[0]))) {
            if ($null -eq $person -or !$person.address) { continue }
            $recipient = $mail.Recipients.Add((Format-DraftRecipient $person))
            $recipient.Type = $pair[1]
        }
    }
    if ($mail.Recipients.Count -and !$mail.Recipients.ResolveAll()) { Fail 'outlook-input-invalid' }
    $folder = Join-Path $root 'draft-attachments'
    $used = @{}
    try {
        foreach ($ref in @($plan.messages)) {
            if ($null -eq $ref) { continue }
            Assert-OutlookActive $root
            $item = Get-OutlookItem $session $ref
            try {
                $name = Get-MessageFileName ([string]$item.Subject) $used
                $saved = $false
                try {
                    [void][IO.Directory]::CreateDirectory($folder)
                    $path = Join-Path $folder $name
                    $item.SaveAs($path, 9) # olMSGUnicode
                    [void]$mail.Attachments.Add($path, 1, 1, $name) # olByValue
                    $saved = $true
                } catch {
                    if ((Get-FailureCode $_) -in @('outlook-blocked', 'outlook-security-prompt')) { throw }
                }
                if (!$saved) { [void]$mail.Attachments.Add($item, 5, 1, $name) } # olEmbeddeditem
            } finally { Release-OutlookObject $item }
        }
        $mail.Save()
    } finally {
        if (Test-Path -LiteralPath $folder) { Remove-Item -LiteralPath $folder -Recurse -Force -ErrorAction SilentlyContinue }
    }
    $names = [Collections.Generic.List[string]]::new()
    foreach ($attachment in $mail.Attachments) {
        $label = [string]$attachment.DisplayName
        if (!$label) { $label = [string]$attachment.FileName }
        $names.Add($label)
    }
    $summary = Get-RecipientSummary $mail
    return @{ entryId = [string]$mail.EntryID; storeId = [string]$mail.Parent.Store.StoreID; to = $summary.to; cc = $summary.cc
        bcc = $summary.bcc; subject = $summary.subject; attachments = $names.ToArray() }
}

# Sends an existing draft as it is (OEP checks the owner's request and the recipients first). A message that was already
# sent, or is not a mail message, is refused. After ResolveAll the recipients are read again: every one must have a
# non-empty SMTP address that OEP checked (plan.expected, lower case), so a name the address book resolves to another
# address, or a recipient that cannot be read, is refused (outlook-send-refused) instead of sent.
function Test-ExpectedRecipients($item, $expected) {
    $allowed = @{}
    foreach ($address in @($expected)) { if ($address) { $allowed[([string]$address).ToLowerInvariant()] = $true } }
    $count = 0
    try {
        foreach ($recipient in $item.Recipients) {
            $count++
            $address = Get-EntryAddress $recipient.AddressEntry
            if (!$address) { $address = [string]$recipient.Address }
            $address = ([string]$address).Trim()
            if ($address -notmatch '^[^@\s/]+@[^@\s]+\.[^@\s]+$' -or !$allowed.ContainsKey($address.ToLowerInvariant())) { return $false }
        }
    } catch {
        if ((Get-FailureCode $_) -in @('outlook-blocked', 'outlook-security-prompt')) { throw }
        return $false
    }
    return $count -gt 0
}

function Send-OutlookDraft($session, $plan) {
    $item = Get-OutlookItem $session $plan
    if ([bool]$item.Sent -or [string]$item.MessageClass -notlike 'IPM.Note*') { Fail 'outlook-input-invalid' }
    if (!$plan.PSObject.Properties['expected'] -or !@($plan.expected).Count) { Fail 'outlook-send-refused' }
    if (!$item.Recipients.Count -or !$item.Recipients.ResolveAll()) { Fail 'outlook-send-failed' }
    if (!(Test-ExpectedRecipients $item $plan.expected)) { Fail 'outlook-send-refused' }
    $summary = Get-RecipientSummary $item
    try { $item.Send() } catch {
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
        'draft' { return Save-OutlookDraft $app $session $plan $root }
        'send-draft' { return Send-OutlookDraft $session $plan }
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
