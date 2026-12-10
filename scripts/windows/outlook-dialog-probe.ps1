# Prints 'dialog' when classic Outlook (OUTLOOK.EXE) shows a dialog window (class #32770), such as its security prompt
# "A program is trying to access e-mail address information", otherwise 'none' ('unknown' when it cannot tell).
# Read-only: it only lists top-level windows through UI Automation, an assembly Windows already has (nothing is compiled).
# apps/adapter/src/runs/outlook-com.ts runs it after an Outlook operation timed out, to tell a prompt that waits for the
# owner apart from an operation that was only slow.
$ErrorActionPreference = 'Stop'
try {
    $ids = @(Get-Process -Name OUTLOOK -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
    if (!$ids.Count) { 'none'; exit 0 }
    Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
    $automation = [Windows.Automation.AutomationElement]
    $found = $false
    foreach ($id in $ids) {
        $condition = [Windows.Automation.AndCondition]::new(
            [Windows.Automation.PropertyCondition]::new($automation::ProcessIdProperty, [int]$id),
            [Windows.Automation.PropertyCondition]::new($automation::ClassNameProperty, '#32770'))
        $windows = $automation::RootElement.FindAll([Windows.Automation.TreeScope]::Children, $condition)
        if ($windows.Count -gt 0) { $found = $true; break }
    }
    if ($found) { 'dialog' } else { 'none' }
} catch { 'unknown' }
