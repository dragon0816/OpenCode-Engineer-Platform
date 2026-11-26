# Ported from dragon0816/agentic-engineering-platform src/integrations,
# used with the rights holder's permission.
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

$weeklyFields = [ordered]@{ key='Key'; summary='Summary'; company='Company'; status='Status'; assignee='Assignee'; sales='Sales'; comments='Comments' }
$salesFields = [ordered]@{ opp_id='Opportunity ID'; project_name='Project'; brand='Brand'; mfg='Manufacturer'; chipset_models='Chipset models'
    end_products='End products'; purpose='Purpose'; units='Units'; schedule='Schedule'; priority='Priority'; status='Status' }
$chipsetFields = [ordered]@{ chipset='Chipset'; technology='Technology'; vendor='Vendor'; status='Status'; priority='Priority'
    units='Units'; schedule='Schedule'; dri='DRI'; brands='Brands'; manufacturers='Manufacturers'; projects='Projects'; match='Match' }

function Get-Headings($defaults, $overrides) {
    $result = [ordered]@{}
    foreach ($key in $defaults.Keys) {
        $name = $overrides.$key
        $result[$key] = if ($name) { $name } else { $defaults[$key] }
    }
    return $result
}

function Get-PlainFile([string]$path) {
    $file = Get-Item -LiteralPath $path
    if ($file.PSIsContainer -or $file.Attributes -band [IO.FileAttributes]::ReparsePoint -or $file.Length -gt 104857600) {
        throw 'Invalid workbook file'
    }
    return $file.FullName
}

function Get-Revision($config) {
    $paths = @($config.workbook) + @($config.sources | ForEach-Object { $_.workbook })
    $hashes = @($paths | ForEach-Object { (Get-FileHash -Algorithm SHA256 -LiteralPath (Get-PlainFile $_)).Hash })
    $sha = [Security.Cryptography.SHA256]::Create()
    try { return ([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes(($hashes -join '.'))))).Replace('-', '') }
    finally { $sha.Dispose() }
}

function Open-Book($excel, $path, $readOnly) {
    return $excel.Workbooks.Open((Get-PlainFile $path), 0, $readOnly)
}

function Find-Sheet($book, $name) {
    if (!$name) { return $null }
    foreach ($candidate in $book.Worksheets) {
        if ($candidate.Name -ieq $name) { return $candidate }
    }
    return $null
}

function Add-Sheet($book, $name) {
    $sheet = $book.Worksheets.Add()
    $sheet.Name = $name
    return $sheet
}

function Get-SheetHeaders($sheet, $headings, $required) {
    $used = $sheet.UsedRange
    $last = [Math]::Min(128, $used.Column + $used.Columns.Count - 1)
    $names = @{}
    for ($column = 1; $column -le $last; $column++) {
        $name = ([string]$sheet.Cells.Item(1, $column).Value2).Trim()
        if ($name) {
            if ($names.ContainsKey($name)) { throw 'Duplicate column heading' }
            $names[$name] = $column
        }
    }
    $mapped = @{}
    foreach ($key in $headings.Keys) {
        if ($names.ContainsKey($headings[$key])) { $mapped[$key] = $names[$headings[$key]] }
    }
    foreach ($key in $required) {
        if (!$mapped.ContainsKey($key)) { throw 'Required column is missing' }
    }
    return [ordered]@{ mapped=$mapped; last=$last }
}

function Read-Table($sheet, $headings, $required, [int]$limit) {
    $columns = Get-SheetHeaders $sheet $headings $required
    $used = $sheet.UsedRange
    $lastRow = $used.Row + $used.Rows.Count - 1
    $records = [Collections.Generic.List[object]]::new()
    $end = [Math]::Min($lastRow, $limit + 1)
    if ($end -gt 1) {
        $data = $sheet.Range($sheet.Cells.Item(1, 1), $sheet.Cells.Item($end, $columns.last)).Value2
        if ($data -isnot [array] -or $data.Rank -ne 2) { throw 'Invalid sheet range' }
        for ($row = 2; $row -le $end; $row++) {
            $item = [ordered]@{}
            foreach ($key in $columns.mapped.Keys) {
                $value = $data[$row, $columns.mapped[$key]]
                if ($null -ne $value) { $item[$key] = [string]$value }
            }
            if ($item.Count) { $records.Add($item) }
        }
    }
    return @{ rows=$records.ToArray(); capped=($lastRow -gt $end); lastRow=$lastRow; columns=$columns.mapped }
}

function Get-WeeklySnapshot($excel, $config, $revision) {
    $book = Open-Book $excel $config.workbook $true
    try {
        $scratch = Find-Sheet $book $config.sheet
        $seed = if (!$scratch) { Find-Sheet $book $config.seedSheet }
        $source = if ($scratch) { $scratch } else { $seed }
        if ($config.seedSheet -and !$source) { throw 'Configured seed sheet is missing' }
        $rows = @()
        if ($source) {
            $table = Read-Table $source (Get-Headings $weeklyFields $config.columns) @('key','comments') 1000
            if ($table.capped) { throw 'Weekly workbook exceeds read limit' }
            $rows = @($table.rows | Where-Object { $_.key } | ForEach-Object { @{ key=$_.key; comments=$_.comments } })
        }
        return @{ revision=$revision; sheet=$config.sheet; seedSheet=([string]$seed.Name); rows=$rows; draftRecipients=@($config.recipients) }
    } finally { $book.Close($false) }
}

function Get-ChipsetSnapshot($excel, $config, $revision, [int]$limit) {
    $projects = [Collections.Generic.List[object]]::new()
    $capped = $false
    foreach ($source in $config.sources) {
        $book = Open-Book $excel $source.workbook $true
        try {
            $sheet = Find-Sheet $book $source.sheet
            if (!$sheet) { throw 'Sales sheet is missing' }
            $table = Read-Table $sheet (Get-Headings $salesFields $source.columns) @('project_name','chipset_models') ($limit - $projects.Count)
            $projects.AddRange([object[]]$table.rows)
            if ($table.capped) { $capped = $true }
        } finally { $book.Close($false) }
    }
    $target = Open-Book $excel $config.workbook $true
    try {
        $primary = Find-Sheet $target $config.targetSheet
        if (!$primary) { throw 'Target sheet is missing' }
        $table = Read-Table $primary (Get-Headings $chipsetFields $config.columns) @('chipset','technology') 1000
        if ($table.capped) { throw 'Tracked sheet exceeds read limit' }
        $existing = @($table.rows | Where-Object { $_.chipset } | ForEach-Object {
            @{ chipset=$_.chipset; technology=$_.technology; status=$_.status; watch=@{ units=$_.units; schedule=$_.schedule } }
        })
        $result = @{ revision=$revision; targetSheet=$config.targetSheet; sheet=$config.sheet
            capped=$capped; rows=$projects.ToArray(); existing=$existing }
        $baseline = Find-Sheet $target $config.baselineSheet
        if ($baseline) {
            $prior = Read-Table $baseline $salesFields @('project_name','chipset_models') 500
            if ($prior.capped) { throw 'Sales snapshot exceeds read limit' }
            $result.previous = $prior.rows
        }
        return $result
    } finally { $target.Close($false) }
}

function Format-Cell($value) {
    if ($null -eq $value) { return '' }
    if ($value -is [ValueType]) { return $value }
    $plain = if ($value -is [array]) { $value -join ', ' } else { [string]$value }
    if ($plain.Length -gt 32767) { throw 'Workbook cell exceeds Excel limit' }
    if ($plain -match '^[\s\uFEFF]*[=+@\-\x27]') { return "'" + $plain }
    return $plain
}

function Write-Table($sheet, $headings, $records) {
    $records = @($records)
    $grid = [object[,]]::new($records.Count + 1, $headings.Count)
    $column = 0
    foreach ($key in $headings.Keys) {
        $grid[0, $column] = Format-Cell $headings[$key]
        for ($row = 0; $row -lt $records.Count; $row++) { $grid[($row + 1), $column] = Format-Cell $records[$row].$key }
        $column++
    }
    $sheet.Range($sheet.Cells.Item(1, 1), $sheet.Cells.Item(($records.Count + 1), $headings.Count)).Value2 = $grid
}

function Update-Weekly($book, $config, $plan) {
    $headings = Get-Headings $weeklyFields $config.columns
    $scratch = Find-Sheet $book $config.sheet
    if (!$scratch) {
        $seed = Find-Sheet $book $config.seedSheet
        if ($seed) {
            $seed.Copy([Type]::Missing, $seed)
            $scratch = $book.Worksheets.Item($seed.Index + 1)
            $scratch.Name = $config.sheet
        } else {
            $scratch = Add-Sheet $book $config.sheet
            Write-Table $scratch $headings @()
        }
    }
    $table = Read-Table $scratch $headings @('key','comments') 1000
    if ($table.capped) { throw 'Weekly workbook exceeds read limit' }
    $keyColumn = $table.columns.key
    $numbers = @{}
    for ($row = 2; $row -le $table.lastRow; $row++) {
        $key = [string]$scratch.Cells.Item($row, $keyColumn).Value2
        if ($key) { $numbers[$key] = $row }
    }
    $next = $table.lastRow + 1
    foreach ($item in $plan.rows) {
        $row = $numbers[[string]$item.key]
        if (!$row) { $row = $next; $next++ }
        foreach ($key in $table.columns.Keys) {
            if ($key -ne 'comments') { $scratch.Cells.Item($row, $table.columns[$key]).Value2 = Format-Cell $item.$key }
        }
        if ($item.url) {
            $link = $scratch.Cells.Item($row, $keyColumn)
            if ($link.Hyperlinks.Count -gt 0) { $link.Hyperlinks.Delete() }
            $scratch.Hyperlinks.Add($link, [string]$item.url) | Out-Null
        }
        $scratch.Cells.Item($row, $keyColumn).Interior.ColorIndex = if ($item.highlight) { 6 } else { -4142 }
        if ($item.prepend) {
            $cell = $scratch.Cells.Item($row, $table.columns.comments)
            $cell.Value2 = Format-Cell ([string]$item.prepend + [string]$cell.Value2)
            $cell.Characters(1, $item.prepend.Length).Font.Color = 255
        }
    }
}

function Update-Chipset($book, $config, $plan) {
    $scratch = Find-Sheet $book $config.sheet
    if (!$scratch) { $scratch = Add-Sheet $book $config.sheet }
    else { $scratch.UsedRange.ClearContents() | Out-Null }
    $records = @($plan.rows | ForEach-Object {
        $_.projects = @($_.projects | ForEach-Object { $_.id + ' ' + $_.name })
        $_
    })
    Write-Table $scratch (Get-Headings $chipsetFields $config.columns) $records
    $baseline = Find-Sheet $book $config.baselineSheet
    if (!$baseline) { $baseline = Add-Sheet $book $config.baselineSheet }
    else { $baseline.UsedRange.ClearContents() | Out-Null }
    Write-Table $baseline $salesFields @($plan.sourceSnapshot)
    $primary = Find-Sheet $book $config.targetSheet
    $primary.Activate()
    $baseline.Visible = 2
}

function Save-OutlookDraft($draft, $output) {
    $outlook = New-Object -ComObject Outlook.Application
    $message = $outlook.CreateItem(0)
    $message.Subject = [string]$draft.subject
    $message.To = @($draft.recipients) -join ';'
    $files = [Collections.Generic.List[string]]::new()
    try {
        foreach ($image in $draft.images) {
            $file = Join-Path $output ('chart-' + [Guid]::NewGuid().ToString('N') + '.png')
            $files.Add($file)
            [IO.File]::WriteAllBytes($file, [Convert]::FromBase64String($image.base64))
            $attachment = $message.Attachments.Add($file, 1)
            $attachment.PropertyAccessor.SetProperty('http://schemas.microsoft.com/mapi/proptag/0x3712001F', [string]$image.id)
        }
        $message.HTMLBody = [string]$draft.html
        $message.Save()
    } finally {
        foreach ($file in $files) {
            if ([IO.File]::Exists($file)) { [IO.File]::Delete($file) }
        }
    }
    if (!$message.EntryID) { throw 'Outlook draft receipt is missing' }
    return $message.EntryID
}

$excel = $null
$stage = $null
try {
    $request = [Console]::In.ReadToEnd() | ConvertFrom-Json
    $config = $request.config
    $plan = $request.input
    $operation = $request.operation
    if ($operation -eq 'weekly.mail') {
        $receipt = 'weekly-draft-' + $request.runId
        $journal = Join-Path $config.output ($receipt + '.json')
        $entry = [IO.File]::Open($journal, [IO.FileMode]::CreateNew)
        $entry.Dispose()
        $draftId = Save-OutlookDraft $plan.draft $config.output
        [IO.File]::WriteAllText($journal, (ConvertTo-Json @{ draftId=$draftId } -Compress))
        [Console]::WriteLine((ConvertTo-Json @{ applied=$true; receipt=$receipt } -Compress))
        exit 0
    }
    if ($operation -notin @('weekly.workbook','weekly.apply','chipset.snapshot','chipset.apply')) { throw 'Invalid office operation' }
    $revision = Get-Revision $config
    $write = $operation.EndsWith('.apply')
    if ($write -and $revision -cne $plan.revision) {
        [Console]::WriteLine('{"stale":true}')
        exit 0
    }
    $excel = New-Object -ComObject Excel.Application
    $excel.Visible = $false
    $excel.DisplayAlerts = $false
    $excel.EnableEvents = $false
    $excel.AutomationSecurity = 3
    if (!$write) {
        $result = if ($operation -eq 'weekly.workbook') { Get-WeeklySnapshot $excel $config $revision }
            else { Get-ChipsetSnapshot $excel $config $revision ([int]$plan.limit) }
        if ((Get-Revision $config) -cne $revision) { $result = @{ stale=$true } }
    } else {
        $extension = [IO.Path]::GetExtension($config.workbook)
        $receipt = $operation.Split('.')[0] + '-' + $request.runId
        $destination = Join-Path $config.output ($receipt + $extension)
        $journal = Join-Path $config.output ($receipt + '.json')
        if ([IO.File]::Exists($destination) -or [IO.File]::Exists($journal)) { throw 'Prior office effect needs reconciliation' }
        $stage = Join-Path $config.output ('stage-' + [Guid]::NewGuid().ToString('N') + $extension)
        $source = Get-PlainFile $config.workbook
        if ($operation -eq 'chipset.apply') {
            $backup = Join-Path $config.backup ($receipt + $extension)
            [IO.File]::Copy($source, $backup, $false)
            $source = $backup
        }
        [IO.File]::Copy($source, $stage, $false)
        $book = Open-Book $excel $stage $false
        try {
            if ($book.ReadOnly -or $plan.sheet -cne $config.sheet) { throw 'Scratch sheet changed' }
            if ($operation -eq 'weekly.apply') { Update-Weekly $book $config $plan }
            elseif ($plan.targetSheet -ceq $config.targetSheet) { Update-Chipset $book $config $plan }
            else { throw 'Tracked sheet changed' }
            $book.Save()
        } finally { $book.Close($false) }
        if ((Get-Revision $config) -cne $revision) {
            $result = @{ stale=$true }
        } else {
            [IO.File]::Move($stage, $destination)
            $stage = $null
            $result = @{ applied=$true; receipt=$receipt; workbook=([IO.Path]::GetFileName($destination)) }
            [IO.File]::WriteAllText($journal, (ConvertTo-Json -InputObject $result -Compress))
        }
    }
    [Console]::WriteLine((ConvertTo-Json -InputObject $result -Depth 20 -Compress))
} catch {
    # Avoid returning workbook paths, COM messages or mailbox data to the app.
    [Console]::Error.WriteLine('Company Office connector failed.')
    exit 1
} finally {
    if ($excel) { try { $excel.Quit() } catch {} }
    if ($stage -and [IO.File]::Exists($stage)) { [IO.File]::Delete($stage) }
}
