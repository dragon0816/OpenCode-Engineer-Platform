# Exports a staged Office copy with the installed Office application for the read-only views: a deck or document to PDF,
# a legacy .xls workbook to .xlsx (which OEP's sheet reader then shows).
# The source is OEP's private copy in the preview cache, never the owner's original. Macros are force-disabled, files
# open read-only and hidden, and a password-protected file fails instead of prompting where Office allows it.
# Exit codes: 0 exported, 3 the Office application is not installed, 4 the file could not be opened, 1 other failure.
# The first output line names the Office process this script started (if any) so the caller can stop it on a timeout.
param(
    [Parameter(Mandatory = $true)][ValidateSet('slides', 'document', 'workbook')][string]$Kind,
    [Parameter(Mandatory = $true)][string]$Source,
    [Parameter(Mandatory = $true)][string]$Output
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

function Release-OfficeObject($value) {
    if ($null -ne $value -and [Runtime.InteropServices.Marshal]::IsComObject($value)) {
        [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($value)
    }
}

$names = @{ slides = 'POWERPNT'; document = 'WINWORD'; workbook = 'EXCEL' }
$progIds = @{ slides = 'PowerPoint.Application'; document = 'Word.Application'; workbook = 'Excel.Application' }
$processName = $names[$Kind]
$entry = Get-Item -LiteralPath $Source
if ($entry.PSIsContainer -or ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $entry.Length -gt 64MB) { exit 1 }
if (-not (Test-Path -LiteralPath ("Registry::HKEY_CLASSES_ROOT\" + $progIds[$Kind] + "\CLSID"))) {
    [Console]::Out.WriteLine('{"started":null}')
    exit 3
}

$before = @(Get-Process -Name $processName -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
$app = $file = $null
$started = $null
$opened = $false
try {
    try { $app = New-Object -ComObject $progIds[$Kind] }
    catch {
        [Console]::Out.WriteLine('{"started":null}')
        exit 3
    }
    $new = @(Get-Process -Name $processName -ErrorAction SilentlyContinue | Where-Object { $before -notcontains $_.Id })
    if ($new.Count -eq 1) { $started = $new[0].Id }
    [Console]::Out.WriteLine((ConvertTo-Json -Compress @{ started = $started }))
    [Console]::Out.Flush()
    # msoAutomationSecurityForceDisable: no macros or add-in code runs in files OEP opens.
    $app.AutomationSecurity = 3
    try {
        if ($Kind -eq 'slides') {
            $app.DisplayAlerts = 1  # ppAlertsNone
            # ReadOnly, not Untitled, WithWindow = false: the presentation never appears on screen.
            $file = $app.Presentations.Open($entry.FullName, -1, 0, 0)
        } elseif ($Kind -eq 'document') {
            $app.Visible = $false
            $app.DisplayAlerts = 0  # wdAlertsNone
            # A placeholder password makes a protected document fail instead of prompting; unprotected files ignore it.
            $file = $app.Documents.Open($entry.FullName, $false, $true, $false, 'oep-no-password', 'oep-no-password')
        } else {
            $app.Visible = $false
            $app.DisplayAlerts = $false
            $app.AskToUpdateLinks = $false
            $file = $app.Workbooks.Open($entry.FullName, 0, $true, [Type]::Missing, 'oep-no-password', 'oep-no-password', $true)
        }
        $opened = $true
    } catch { exit 4 }
    if ($Kind -eq 'slides') {
        $file.SaveAs($Output, 32)  # ppSaveAsPDF; hidden slides are left out as in a slide show
        $file.Close()
    } elseif ($Kind -eq 'document') {
        $file.ExportAsFixedFormat($Output, 17)  # wdExportFormatPDF
        $file.Close(0)
    } else {
        $file.SaveAs($Output, 51)  # xlOpenXMLWorkbook
        $file.Close($false)
    }
    $opened = $false
    if (-not (Test-Path -LiteralPath $Output)) { exit 1 }
    exit 0
} catch {
    exit 1
} finally {
    if ($opened -and $null -ne $file) { try { $file.Close() } catch { } }
    Release-OfficeObject $file
    if ($null -ne $app) {
        # PowerPoint and Word may share one process with the owner's own windows: quit only an instance this script started.
        $mine = $null -ne $started
        if ($Kind -eq 'workbook') { $mine = $true }
        if ($mine) {
            $busy = $false
            try { if ($Kind -eq 'slides') { $busy = $app.Presentations.Count -gt 0 } elseif ($Kind -eq 'document') { $busy = $app.Documents.Count -gt 0 } } catch { }
            if (-not $busy) { try { $app.Quit() } catch { } }
        }
        Release-OfficeObject $app
    }
    [GC]::Collect()
    [GC]::WaitForPendingFinalizers()
}
