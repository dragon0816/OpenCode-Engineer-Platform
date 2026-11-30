param(
    [ValidateSet('file', 'folder')][string]$Kind,
    [ValidateSet('en', 'zh-TW')][string]$Locale,
    [ValidateSet('reference', 'bi-export', 'bi-schema', 'bi-sources')][string]$Purpose = 'reference'
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[Windows.Forms.Application]::EnableVisualStyles()

$owner = [Windows.Forms.Form]::new()
$owner.StartPosition = 'CenterScreen'
$owner.Size = [Drawing.Size]::new(1, 1)
$owner.FormBorderStyle = 'None'
$owner.ShowInTaskbar = $false
$owner.TopMost = $true
$owner.Opacity = 0
$dialog = $null
try {
    if ($Kind -eq 'file') {
        $dialog = [Windows.Forms.OpenFileDialog]::new()
        $dialog.Title = if ($Purpose -eq 'bi-sources') {
            if ($Locale -eq 'en') { 'Choose files to convert' } else { -join ([char[]]@(36984,25799,35201,36681,27284,30340,27284,26696)) }
        } elseif ($Locale -eq 'en') { 'Attach local files to OEP' } else { -join ([char[]]@(38468,21152,26412,27231,27284,26696)) }
        if ($Purpose -eq 'bi-sources') {
            $supported = if ($Locale -eq 'en') { 'Supported files' } else { -join ([char[]]@(25903,25588,30340,27284,26696)) }
            $all = if ($Locale -eq 'en') { 'All files' } else { -join ([char[]]@(25152,26377,27284,26696)) }
            $dialog.Filter = $supported + '|*.pdf;*.png;*.jpg;*.jpeg;*.html;*.htm;*.txt;*.md;*.markdown;*.csv;*.docx;*.doc;*.pptx;*.ppt;*.xlsx|' + $all + '|*.*'
        }
        $dialog.Multiselect = $true
        $dialog.CheckFileExists = $true
        $dialog.RestoreDirectory = $true
    } else {
        $dialog = [Windows.Forms.FolderBrowserDialog]::new()
        $dialog.Description = switch ($Purpose) {
            'bi-export' {
                if ($Locale -eq 'en') { 'Select a BI export folder (containing schemas)' }
                else { -join ([char[]]@(36984,25799,32,66,73,32,21295,20986,36039,26009,22846,65288,20839,21547,32,115,99,104,101,109,97,115,65289)) }
            }
            'bi-sources' {
                if ($Locale -eq 'en') { 'Choose a folder to convert (subfolders included)' }
                else { -join ([char[]]@(36984,25799,35201,36681,27284,30340,36039,26009,22846,65288,21547,23376,36039,26009,22846,65289)) }
            }
            'bi-schema' {
                if ($Locale -eq 'en') { 'Select the BI export root or its schemas folder' }
                else { -join ([char[]]@(36984,25799,32,66,73,32,21295,20986,26681,30446,37636,25110,32,115,99,104,101,109,97,115,32,36039,26009,22846)) }
            }
            default {
                if ($Locale -eq 'en') { 'Attach a read-only folder to OEP' }
                else { -join ([char[]]@(38468,21152,21807,35712,36039,26009,22846)) }
            }
        }
        if ($Purpose -ne 'reference' -and $dialog.PSObject.Properties['UseDescriptionForTitle']) {
            $dialog.UseDescriptionForTitle = $true
        }
        $dialog.ShowNewFolderButton = $false
    }
    $owner.Show()
    $owner.Activate()
    [Windows.Forms.Application]::DoEvents()
    [string[]]$paths = @()
    if ($dialog.ShowDialog($owner) -eq [Windows.Forms.DialogResult]::OK) {
        if ($Kind -eq 'file') { $paths = $dialog.FileNames }
        else { $paths = @($dialog.SelectedPath) }
    }
    ConvertTo-Json -InputObject $paths -Compress
} finally {
    if ($dialog) { $dialog.Dispose() }
    $owner.Dispose()
}
