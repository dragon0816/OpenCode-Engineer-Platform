param([string]$Plan, [string]$Result)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

function Release-OfficeObject($value) {
    if ($null -ne $value -and [Runtime.InteropServices.Marshal]::IsComObject($value)) {
        [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($value)
    }
}

function Confirm-Fields($item, [string[]]$allowed) {
    if ($null -eq $item -or @($item.PSObject.Properties | Where-Object { $_.Name -cnotin $allowed }).Count) { throw 'Invalid plan' }
}

function Confirm-Text($value, [int]$maximum) {
    if ($value -isnot [string] -or $value.Length -gt $maximum -or $value -match '[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]') { throw 'Invalid text' }
}

function Get-StagedOfficeFile([string]$root, [string]$name) {
    $child = Join-Path $root $name
    $entry = Get-Item -LiteralPath $child
    if ($entry.PSIsContainer -or ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $entry.Length -gt 20MB) {
        throw 'Invalid staged file'
    }
    return $entry.FullName
}

function Assert-OfficeActive([string]$root) {
    if (Test-Path -LiteralPath (Join-Path $root 'cancelled')) { throw 'Office operation cancelled' }
}

function Save-OutlookDraft($inputPlan, [string]$root, [scriptblock]$createApplication) {
    Confirm-Fields $inputPlan @('operation','recipients','subject','body','attachments')
    Confirm-Text $inputPlan.subject 200
    Confirm-Text $inputPlan.body 16000
    if ($inputPlan.subject -match '[\r\n\t]' -or !$inputPlan.subject.Trim() -or $inputPlan.recipients -isnot [array] -or
        $inputPlan.recipients.Count -lt 1 -or $inputPlan.recipients.Count -gt 20 -or
        $inputPlan.attachments -isnot [array] -or $inputPlan.attachments.Count -gt 10) { throw 'Invalid draft' }
    foreach ($address in $inputPlan.recipients) {
        Confirm-Text $address 254
        if ($address -notmatch "^[a-z\d.!#$%&'*+/=?^_{}|~-]+@(?:[a-z\d](?:[a-z\d-]*[a-z\d])?\.)+[a-z\d](?:[a-z\d-]*[a-z\d])?$") {
            throw 'Invalid recipient'
        }
    }
    $paths = @(foreach ($name in $inputPlan.attachments) {
        Confirm-Text $name 270
        if ($name -notmatch '^attachment-[0-9]\\[^<>:"/\\|?*\x00-\x1f]{1,255}$' -or $name -match '[. ]$') { throw 'Invalid attachment' }
        $folder = Get-Item -LiteralPath (Join-Path $root ($name.Split('\')[0]))
        if (!$folder.PSIsContainer -or ($folder.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Invalid attachment folder' }
        Get-StagedOfficeFile $root $name
    })
    $app = $mail = $recipients = $attachments = $null
    try {
        Assert-OfficeActive $root
        $app = & $createApplication 'Outlook.Application'
        $mail = $app.CreateItem(0)
        $recipients = $mail.Recipients
        foreach ($address in $inputPlan.recipients) {
            $recipient = $recipients.Add($address)
            Release-OfficeObject $recipient
        }
        $mail.Subject = $inputPlan.subject
        $mail.Body = $inputPlan.body
        $attachments = $mail.Attachments
        foreach ($path in $paths) {
            $attachment = $attachments.Add($path)
            Release-OfficeObject $attachment
        }
        Assert-OfficeActive $root
        $mail.Save()
        return @{ entryId = [string]$mail.EntryID }
    } finally {
        Release-OfficeObject $attachments
        Release-OfficeObject $recipients
        Release-OfficeObject $mail
        Release-OfficeObject $app
    }
}

function Invoke-ExcelPlan($inputPlan, [string]$root, [scriptblock]$createApplication) {
    Confirm-Fields $inputPlan @('operation','file','sheet','range','values','recalculate')
    $writing = $inputPlan.operation -ceq 'excel-write'
    Confirm-Text $inputPlan.sheet 31
    if ($inputPlan.file -cnotin @('input.xls','input.xlsx') -or !$inputPlan.sheet.Trim() -or
        $inputPlan.sheet -match '[\\/:*?\[\]\r\n\t]' -or $inputPlan.recalculate -isnot [bool] -or
        $inputPlan.range -cnotmatch '^([A-Z]{1,3})([1-9]\d{0,6})(?::([A-Z]{1,3})([1-9]\d{0,6}))?$') { throw 'Invalid workbook plan' }
    function Convert-Column([string]$letters) {
        $column = 0
        foreach ($letter in $letters.ToCharArray()) { $column = $column * 26 + [int]$letter - 64 }
        return $column
    }
    $top = [int]$Matches[2]
    $left = Convert-Column $Matches[1]
    $bottom = if ($Matches.ContainsKey(4)) { [int]$Matches[4] } else { $top }
    $right = if ($Matches.ContainsKey(3)) { Convert-Column $Matches[3] } else { $left }
    $height = $bottom - $top + 1
    $width = $right - $left + 1
    if ($right -gt 16384 -or $bottom -gt 1048576 -or $height -lt 1 -or $width -lt 1 -or [long]$width * $height -gt 1000 -or
        $inputPlan.file -ceq 'input.xls' -and ($bottom -gt 65536 -or $right -gt 256)) { throw 'Invalid range' }
    if ($writing) {
        if ($inputPlan.values -isnot [array] -or $inputPlan.values.Count -ne $height) { throw 'Invalid cells' }
        foreach ($row in $inputPlan.values) {
            if ($row -isnot [array] -or $row.Count -ne $width) { throw 'Invalid cells' }
            foreach ($value in $row) {
                if ($value -is [string]) { Confirm-Text $value 4096 }
                elseif ($null -ne $value -and $value -isnot [bool] -and $value -isnot [int] -and
                    $value -isnot [long] -and ($value -isnot [double] -or [double]::IsNaN($value) -or [double]::IsInfinity($value))) { throw 'Invalid cell' }
            }
        }
    }
    $path = Get-StagedOfficeFile $root $inputPlan.file
    $app = $books = $book = $sheets = $sheet = $range = $cells = $null
    try {
        Assert-OfficeActive $root
        $app = & $createApplication 'Excel.Application'
        $app.Visible = $false
        $app.DisplayAlerts = $false
        $app.AutomationSecurity = 3
        $app.EnableEvents = $false
        $app.AskToUpdateLinks = $false
        $books = $app.Workbooks
        $book = $books.Open($path, 0, !$writing, [Type]::Missing, '', '', $true)
        Assert-OfficeActive $root
        $sheets = $book.Worksheets
        $sheet = $sheets.Item($inputPlan.sheet)
        $range = $sheet.Range($inputPlan.range)
        if ($writing) {
            $cells = $range.Cells
            for ($row = 0; $row -lt $height; $row++) {
                for ($col = 0; $col -lt $width; $col++) {
                    $cell = $cells.Item($row + 1, $col + 1)
                    try {
                        $value = $inputPlan.values[$row][$col]
                        if ($value -is [string]) { $cell.Value2 = "'" + $value }
                        elseif ($value -is [int] -or $value -is [long]) { $cell.Value2 = [double]$value }
                        elseif ($null -eq $value) { [void]$cell.ClearContents() }
                        else { $cell.Value2 = $value }
                    } finally { Release-OfficeObject $cell }
                }
            }
        }
        Assert-OfficeActive $root
        if ($inputPlan.recalculate) { $app.CalculateFull() }
        if ($writing) {
            Assert-OfficeActive $root
            $book.Save()
            return @{ written = $true }
        }
        $values = $range.Value2
        $result = [Collections.Generic.List[object]]::new()
        for ($row = 0; $row -lt $height; $row++) {
            $line = [object[]]::new($width)
            for ($col = 0; $col -lt $width; $col++) {
                $line[$col] = if ($values -is [array]) { $values.GetValue($row + 1, $col + 1) } else { $values }
                if ($line[$col] -is [string] -and $line[$col].Length -gt 4096) { $line[$col] = $line[$col].Substring(0, 4096) }
            }
            $result.Add($line)
        }
        return @{ values = $result }
    } finally {
        try { if ($null -ne $book) { $book.Close($false) } }
        finally {
            try { if ($null -ne $app) { $app.Quit() } }
            finally { foreach ($object in @($cells,$range,$sheet,$sheets,$book,$books,$app)) { Release-OfficeObject $object } }
        }
    }
}

if ($Plan -and $Result) {
    $root = Split-Path -LiteralPath $Plan
    $inputPlan = [IO.File]::ReadAllText($Plan, [Text.Encoding]::UTF8) | ConvertFrom-Json
    $application = { param($id) New-Object -ComObject $id }
    $output = switch -CaseSensitive ($inputPlan.operation) {
        'outlook-draft' { Save-OutlookDraft $inputPlan $root $application }
        'excel-read' { Invoke-ExcelPlan $inputPlan $root $application }
        'excel-write' { Invoke-ExcelPlan $inputPlan $root $application }
        default { throw 'Unsupported Office operation' }
    }
    [IO.File]::WriteAllText($Result, ($output | ConvertTo-Json -Depth 8 -Compress), [Text.UTF8Encoding]::new($false))
}
