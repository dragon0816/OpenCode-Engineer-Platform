param([string]$Mode = 'probe')

# Prints what classic Outlook (OUTLOOK.EXE) shows after an Outlook operation timed out:
#   'security-prompt'  Outlook's Object Model Guard prompt ("A program is trying to access e-mail address information
#                      stored in Outlook", and the same prompt in Chinese Outlook);
#   'other-dialog'     any other dialog window (class #32770), such as Reminders or Send/Receive progress;
#   'none'             no dialog; 'unknown' when it cannot tell.
# Only the classification is printed, never a window's title or text. Read-only: it lists top-level windows and their
# controls through UI Automation, an assembly Windows already has (nothing is compiled).
# apps/adapter/src/runs/outlook-com.ts runs it to tell a prompt that waits for the owner apart from a slow or busy Outlook.
# Tests dot-source it with -Mode library and call Get-OutlookDialogKind with synthetic window texts.
# This file stays ASCII (Windows PowerShell 5.1 reads a script without a byte order mark in the ANSI code page), so the
# Chinese words are written as regex escapes.

# The guard prompt's wording. English: "A program is trying to access e-mail address information stored in Outlook" or
# "...to send an e-mail message on your behalf". Traditional Chinese: CHENG-SHI (program) ... CHANG-SHI / SHI-TU (is trying)
# ... CUN-QU / CHUAN-SONG (access / send), for example "you cheng-shi zheng chang-shi cun-qu nin chu-cun zai Outlook zhong
# de dian-zi you-jian di-zhi zi-xun". Simplified Chinese uses the simplified characters. The words are matched by meaning,
# not as one exact sentence, because Outlook builds differ slightly. (?s) lets the gaps cross the line breaks between
# the dialog's texts (the wording may be split over two controls).
$script:GuardPatterns = @(
    '(?i)\bprogram\s+is\s+trying\s+to\s+(?:access|send|perform|automatically\s+send)',
    '(?s)\u7A0B\u5F0F.{0,8}(?:\u5617\u8A66|\u8A66\u5716|\u4F01\u5716).{0,40}(?:\u5B58\u53D6|\u50B3\u9001|\u5BC4\u9001|\u4EE3\u8868\u60A8|\u57F7\u884C)',
    '(?s)\u7A0B\u5E8F.{0,8}(?:\u5C1D\u8BD5|\u8BD5\u56FE|\u4F01\u56FE).{0,40}(?:\u8BBF\u95EE|\u53D1\u9001|\u4EE3\u8868\u60A8|\u6267\u884C)'
)

# Classifies one dialog from its title and control texts. The guard prompt's layout is a fallback signature: an "Allow
# access for" check box with a minutes list, Allow and Deny buttons (Chinese YUN-XU / JU-JUE) and Outlook named in its
# title or text. Reminders and Send/Receive progress windows have neither the wording nor that layout.
function Get-OutlookDialogKind([string[]]$Texts, [int]$CheckBoxes = 0, [int]$ComboBoxes = 0) {
    $all = (@($Texts) | Where-Object { $_ }) -join "`n"
    foreach ($pattern in $script:GuardPatterns) { if ($all -match $pattern) { return 'security-prompt' } }
    $allow = $all -match '(?i)\ballow\b|\u5141\u8A31|\u5141\u8BB8'
    $deny = $all -match '(?i)\bdeny\b|\u62D2\u7D55|\u62D2\u7EDD'
    if ($CheckBoxes -ge 1 -and $ComboBoxes -ge 1 -and $allow -and $deny -and $all -match '(?i)outlook') { return 'security-prompt' }
    return 'other-dialog'
}

if ($Mode -ne 'probe') { return }

$ErrorActionPreference = 'Stop'
try {
    $ids = @(Get-Process -Name OUTLOOK -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
    if (!$ids.Count) { 'none'; exit 0 }
    Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
    $automation = [Windows.Automation.AutomationElement]
    $controlType = [Windows.Automation.ControlType]
    $kind = 'none'
    foreach ($id in $ids) {
        $condition = [Windows.Automation.AndCondition]::new(
            [Windows.Automation.PropertyCondition]::new($automation::ProcessIdProperty, [int]$id),
            [Windows.Automation.PropertyCondition]::new($automation::ClassNameProperty, '#32770'))
        foreach ($window in $automation::RootElement.FindAll([Windows.Automation.TreeScope]::Children, $condition)) {
            $texts = [Collections.Generic.List[string]]::new()
            $texts.Add([string]$window.Current.Name)
            $checks = 0
            $combos = 0
            foreach ($control in $window.FindAll([Windows.Automation.TreeScope]::Descendants, [Windows.Automation.Condition]::TrueCondition)) {
                $type = $control.Current.ControlType
                if ($type -eq $controlType::CheckBox) { $checks++ }
                if ($type -eq $controlType::ComboBox) { $combos++ }
                if ($type -in @($controlType::Text, $controlType::CheckBox, $controlType::Button, $controlType::Document)) {
                    $texts.Add([string]$control.Current.Name)
                }
            }
            $found = Get-OutlookDialogKind $texts.ToArray() $checks $combos
            if ($found -eq 'security-prompt') { 'security-prompt'; exit 0 }
            $kind = $found
        }
    }
    $kind
} catch { 'unknown' }
