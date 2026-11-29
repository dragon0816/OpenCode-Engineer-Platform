param([string]$Stage)

. "$PSScriptRoot/../../../scripts/windows/office-capabilities.ps1"

function New-FakeItems {
    $list = [pscustomobject]@{ Values = [Collections.Generic.List[string]]::new() }
    $list | Add-Member ScriptMethod Add { param($value) $this.Values.Add($value); return [pscustomobject]@{} }
    return $list
}

$mail = [pscustomobject]@{ Subject = ''; Body = ''; EntryID = ''; Saved = 0; Sent = 0
    Recipients = (New-FakeItems); Attachments = (New-FakeItems) }
$mail | Add-Member ScriptMethod Save { $this.Saved++; $this.EntryID = 'synthetic-draft' }
$mail | Add-Member ScriptMethod Send { $this.Sent++; throw 'Unexpected send' }
$application = [pscustomobject]@{ Mail = $mail; Created = 0 }
$application | Add-Member ScriptMethod CreateItem {
    param($kind)
    if ($kind -ne 0) { throw 'Unexpected Outlook item type' }
    $this.Created++
    return $this.Mail
}
$fakePlan = [IO.File]::ReadAllText((Join-Path $Stage 'fake-plan.json'), [Text.Encoding]::UTF8) | ConvertFrom-Json
$receipt = Save-OutlookDraft $fakePlan $Stage {
    param($progid)
    if ($progid -ne 'Outlook.Application') { throw 'Unexpected COM class' }
    return $application
}
@{ entryId = $receipt.entryId; created = $application.Created; saved = $mail.Saved; sent = $mail.Sent;
    recipients = $mail.Recipients.Values; subject = $mail.Subject; body = $mail.Body;
    attachments = @($mail.Attachments.Values | ForEach-Object { [IO.Path]::GetFileName($_) }) } | ConvertTo-Json -Depth 5 -Compress
