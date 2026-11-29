---
name: oep-office-automation
description: Read and update granted Excel workbooks, fill or extract granted Word documents, and prepare Outlook drafts in the paired OEP workbench.
license: MIT
---

# Use OEP Office capabilities

- Ask the owner for the permission ID shown in Settings → Host permissions. Supply a path relative to that folder.
- Prefer file libraries in the sandbox. Excel uses openpyxl for .xlsx and Word uses python-docx for .docx.
  Request Excel recalculation only when cached results are insufficient. Legacy .xls and recalculation use Excel COM.
- Workbook changes require a read-write permission and owner confirmation. OEP backs up the original before replacing it
  and reports the replacement SHA-256. Use the confirmation card and report the outcome after the owner confirms.
- For Word extraction, supply the path. For a template, pass a map of fields for the {{field}} placeholders and a
  lowercase .docx output name. OEP produces a new file and keeps the template.
- Outlook saves drafts. Provide email addresses, a subject, plain text and any attachments as relative paths with their
  respective folder permission IDs. Declare those IDs in attachmentGrants. The owner reviews the operation in OEP and
  can send the draft manually from Outlook.
- Office data is confidential. Use it in OEP's sandbox or Gateway. Keep it out of public web tools, external helpers,
  shared capability packages and fixtures.
- For unattended Workflows, use reads and new Workflow output files. Original workbook updates and Outlook drafts need a
  local owner checkpoint.
