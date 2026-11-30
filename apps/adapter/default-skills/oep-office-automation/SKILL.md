---
name: oep-office-automation
description: Read and update Excel workbooks, fill or extract Word documents, and prepare Outlook drafts by local path in the paired OEP workbench.
license: MIT
---

# Use OEP Office capabilities

- Use absolute local paths, for example C:/Users/name/Documents/book.xlsx. No permission ID is needed; `grant` is only for
  older Workflows that name one with a relative path.
- Prefer file libraries in the sandbox. Excel uses openpyxl for .xlsx and Word uses python-docx for .docx.
  Request Excel recalculation only when cached results are insufficient. Legacy .xls and recalculation use Excel COM.
- Workbook changes run without a confirmation. OEP backs up the original beside it before replacing it and reports the
  replacement SHA-256. Report the outcome to the owner.
- For Word extraction, supply the path. For a template, pass a map of fields for the {{field}} placeholders and a
  lowercase .docx output name. OEP produces a new file and keeps the template.
- Outlook only saves drafts; it never sends. Provide email addresses, a subject, plain text and any attachments as
  absolute paths. The owner sends the draft from Outlook.
- Treat Office data as the owner's work data: never put keys or passwords from it into replies, and use synthetic data in
  fixtures and shared capability packages.
- Unattended Workflows and schedules may update workbooks and save Outlook drafts too.
