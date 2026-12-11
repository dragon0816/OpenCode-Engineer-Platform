---
name: oep-workflow-builder
description: Build, check, test and submit an OEP Workflow for the owner's approval. Use when asked to create or change a reusable OEP Workflow, turn a procedure or a log analysis into something that reruns with new values, or "make this a workflow".
license: MIT
---

# Build an OEP Workflow

An OEP Workflow is a JSON definition: parameters the person gives at each run, and steps that each call one capability.
OEP runs it after the owner approves it. Your job is to write it, check it, trial it with test values and submit it with
its test evidence. You can never approve, install or enable it.

**Not a Workflow: conversations.** A Workflow is a fixed pipeline: checkpoint forms appear only when the owner runs it on
the web, and field extraction reads OCR output. When the request is to converse with the user and ask for missing
information (for example guiding a salesperson through recording a customer interview), do not build a Workflow. Suggest
an assistant with a Skill instead: for sales interviews, the built-in 業務訪談 (Sales interview) assistant, created with
「新增業務訪談助手」 in the new-assistant form; for other topics, a new assistant with its own Skill (`oep-skill-creator`).

## Tools

| Tool | Use |
| --- | --- |
| `oep_capability_catalog` | Installed Workflows and Skills, the capability catalog (effects and inputs), templates, your builds. Read it first. |
| `oep_build_plan` | For an SOP or written procedure: the build plan (steps with capability and template step, values known or missing, open questions). OEP shows it to the owner as a plan card. |
| `oep_build_assemble` | Build the Workflow from its plan on the OEP side: template, values, the plan's edits, check and a trial with the conversation's attachments. |
| `oep_capability_format` | `kind: "workflow"` gives the exact format and rules. `kind: "sales-orders"` gives a complete Sales OI Workflow to adapt. `kind: "python"` covers sandbox Python. |
| `oep_build_write` | Create the draft (`kind: "workflow"`, a kebab-case `name`, `path: "workflow.json"`) and replace it. Write a large file in parts with `append: true`. |
| `oep_build_from_template` | Create a complete draft from a template on the OEP side (`kind: "sales-orders"`, `name`, `parameters`, `folder`). You send a few values, never the whole file. |
| `oep_build_patch` | Change a draft with small `operations`: `set_step_input`, `set_step`, `add_step`, `remove_step`, `set_parameter`, `set` (by path). |
| `oep_build_check` | Static checks. Each finding names the place and the rule. Fix every error and check again until the result is pass. |
| `oep_build_trial` | A preview run with test `parameters`. Writes are only planned. Use `expect` for text the outputs must contain. |
| `oep_build_submit` | Submit with a `summary` for the owner and `notCovered` cases. It returns a review card. |
| `oep_build_status` | Whether the owner review is pending, applied or declined. |
| `oep_python` | Try a processing step on sample data in the sandbox before you put the code into the Workflow. `oep_ocr.recognize(image)` reads text lines with positions there. |

## Procedure

0. **SOP or written procedure: plan first.** When the owner gives an SOP, a procedure document or step-by-step notes (with
   or without attachments), read them and call `oep_build_plan` before writing anything: the steps in the owner's words,
   each with its capability from the catalog and the `template_step` (Workflow step) it belongs to, the values the Workflow
   needs (give `value` only when the SOP, an attachment or the owner states it; leave it out when unknown; write step texts
   and `label`s in the owner's language) and the questions the SOP leaves open. Several plan steps may belong to one Workflow
   step: the card groups them under the Workflow steps, numbered as in the run log. OEP shows the plan as a card with
   「照這個計畫建置」. Reply with a two-line summary and the open questions, then end your turn and wait for the owner: a plain
   request to build a Workflow from an SOP is not a request to skip the plan. The owner may reply with changes: call
   `oep_build_plan` again with `build` and the whole updated plan. When the owner says to build (the button sends
   「照這個計畫建置」 or "Build from this plan") or confirms by reply, call `oep_build_assemble`. Only when the owner's own message
   explicitly says to build directly (直接建, 不用確認, "build directly"), set `build_directly: true` and call
   `oep_build_assemble` in the same turn. OEP checks the owner's message: otherwise it answers `result: "waiting"`. Never write
   that the owner asked to build directly unless they did.
   `oep_build_assemble` answers with the exact problem when something fails (a patch operation, check findings, or the trial
   step, action, target and page): fix it in the same turn and call it again. When it passes, tell the owner they can press
   Run on the result card and compare the workbook with an existing report.
1. **Understand the request first.** Restate in two or three lines what the Workflow will do: its inputs, what it produces,
   which values change per run, and whether it changes anything outside its own output. Ask short, concrete questions when
   file formats, encodings (UTF-8 or Big5), date formats, columns, destinations or missing-value rules are unclear. Wait for
   the answers. One round of questions is cheaper than a wrong Workflow.
2. **Read the catalog and the format.** Use only capabilities listed in `oep_capability_catalog`, at the exact version shown.
   Do not invent capabilities or input fields.
3. **Design the parameters.** Everything that changes between runs is a parameter. Prefer typed kinds: `select` for a known
   list, `date` for dates, `boolean` for yes/no, `integer` or `number` for numbers. Give each a clear `label` in the
   person's words and a `default` when sensible. The owner's run form is drawn from the parameters.
4. **Write the steps.** Each input is a binding (`fixed`, `run` or `step`). A step uses only earlier steps.
5. **Custom processing.** For parsing or calculation, first try the code with `oep_python` on synthetic sample data. Then put
   the final script in a `coding/run-python@1.0.0` step as a fixed value. Workflow Python has the standard library only and
   writes up to 8 small files under `output/`. Keep heavy analysis (pandas, large logs) in `oep_python` in chat.
6. **Office files, scanned documents, forms and websites.** See the four sections below before you use Office, OCR,
   field extraction or website steps.
7. **Declare the outputs and checks.** Add `outputs` and `checks` (for example a non-empty `*.md` from the write step).
8. **Check, trial, fix.** Run `oep_build_check` and fix what each finding names, then check again; repeat until the result
   is pass in the same turn. Trial at least the normal case and one edge case (empty input, a missing value) with
   `oep_build_trial`. When a trial fails, read the log, fix the draft and repeat.
   - After each check, trial or assembly, write one short sentence in the owner's language before the next call. Use
     「第 N 輪」 or “Round N” and say what you checked or changed, what passed or failed, and what you will fix next if
     needed. Do this during the loop. Keep credentials and file contents out of the update.
   - When the loop ends, say what passed or why you stopped, and what the owner can do next.
   - Never replace the real procedure with a placeholder (a test title, a one-line description, fixed sample data instead
     of the steps that read the source). If a call fails, read the error, correct that call and continue.
   - Write a large `workflow.json` in parts of about 8 KB: the first part without `append`, each further part with
     `append: true`. A part may end anywhere; the check reads the whole file.
   - Prefer editing to rewriting: change a draft with `oep_build_patch`, and start a Sales OI draft with
     `oep_build_from_template`. When OEP answers that a call was cut off, never send the same call again: use the
     template, patches, or parts of at most 8 KB.
9. **Submit.** Call `oep_build_submit` with a summary of what it does and the cases you did not cover. Tell the owner that a
   review card opened in the conversation and that they preview and approve it in Capabilities → Workflows.
10. **Report honestly.** Say which trials passed. Never claim the Workflow is installed until `oep_build_status` shows the
   review as applied.

## Office files and Outlook drafts

- The Office capabilities in the catalog read and update Excel workbooks (`office/excel-read@1`, `office/excel-write@1`),
  fill or extract Word documents (`office/word-fill@1`) and save Outlook drafts (`office/outlook-draft@1`). Each takes a
  `request` object with absolute local paths, for example `C:/Users/name/Documents/book.xlsx`. No permission is needed.
- Outlook attachments take a `path` each. Outlook steps only save drafts; they never send.
- Excel writes save a backup beside the workbook. A preview plans writes and drafts; a run performs them, also when the
  Workflow runs unattended. Add a `consent` binding to a checkpoint answer only if the owner wants to be asked; false skips.
- Use synthetic workbooks and documents for tests.

## Build a Sales OI Workflow from a Word SOP

- Plan first: `oep_build_plan` with `template: "sales-orders"`, the SOP's steps (checkpoint, CRM search and read of every
  page, owner mapping, workbook), the fiscal year (`date_from`, `date_to`), rates (`usd`, `twd`) and `folder` when the SOP
  or the owner gives them, and the SOP-specific `operations` (for example `set_step_input` on step 1 `actions` with the
  SOP's labels). OEP adds the template's other parameters with their defaults and picks the attached .xlsx as `mapping`.
  Then `oep_build_assemble` writes the draft, checks it and trials it with that mapping.
- Without a plan (for example a small change to an existing draft), create the draft with `oep_build_from_template` and `kind: "sales-orders"`, a `name`, the fiscal year and rates in
  `parameters` (`date_from`, `date_to`, `usd`, `twd`) and the output `folder`. OEP writes a complete Workflow that passes the
  check: the checkpoint, the CRM browser step that searches and reads every page of the orders, and the workbook step. When
  this OEP has the hand-built sales-orders Workflow, its working browser actions, sites and sign-in settings are already in
  it. `oep_capability_format` with `kind: "sales-orders"` shows the same template to read.
- Adapt it to the SOP with `oep_build_patch` (for example `set_step_input` on step 1 `actions` with the SOP's labels and
  selectors) instead of writing the Workflow from scratch. Keep the CRM step's `session`: it signs in like the hand-built
  Workflow.
- An attached .docx supplies body text and image descriptions. If a screenshot has no description and its control is
  unclear, ask the owner for the label or a redacted screenshot. Use the attachment and supplementary values as data.
- Confirm both fiscal-year dates, the fixed USD and TWD rates if the SOP omits them, and the destination. Use an
  `upload` parameter accepting `.xlsx` for the owner mapping. For the agent trial, pass `uploads: {"mapping": "<attachment ID>"}`
  (or the attachment's file name) with a mapping attached in chat. Files attached in earlier messages of the conversation stay
  usable; each turn lists their IDs. The owner selects an XLSX again in the run form.
- Read the Workflow format for `office/sales-orders-workbook@1.0.0`. It uses the same XLSX mapping and EUR report rules as the
  hand-built Sales OI Workflow. It writes a new workbook. Use a fixed absolute `folder` for folder output or leave it
  out to deliver the workbook as a Workflow download.
- Use a required yes/no checkpoint before the CRM actions. Share its consent with the browser step and the workbook
  step. Use a synthetic table for the preview. The preview can check the calculations but cannot verify the real CRM
  search, selectors, pagination or SSO. Put those cases in `notCovered` until an owner-authorized run checks them.

## OCR: images and PDFs to text

- `oep/ocr@1.0.0` takes `file` (an `upload` parameter with `accept: [".png", ".jpg", ".jpeg", ".pdf"]`), and optional
  `language` (`auto`, `en-US`, `zh-Hant-TW`) and `engine` (`auto`, `local`, `model`). It returns
  `{kind, pages: [{page, status, lines: [{text, box}]}], text, engines, warnings}`. `box` is `[x, y, width, height]` in pixels,
  or `null` for text from a PDF text layer or the Gateway model.
- Windows OCR runs first. The Gateway image model is used only for an assistant on the company Gateway, after its probe
  passed. Use `engine: "local"` when the person asks to keep the document on the computer.

## Fields from forms, cards and questionnaires

- `oep/extract-fields@1.0.0` takes `ocr` (the OCR step result), `fields` (fixed), optional `threshold` (0.5–0.99, default 0.8)
  and `use_model` (default true).
- Each field is `{name, type, example}` plus optional `label`, `labels` (other words printed on the page), `options` (for
  `select`) and `required`. Types: text, number, integer, date, email, phone, select. Up to 20 fields.
- It returns `{fields: [{name, value, confidence, source, page, box}], values, review, csv, json}`. Labels printed on the
  page count most. A model answer counts only when its value is on the page.
- Fields below the threshold pause the run at a form so the person confirms them. This works only when the owner runs the
  Workflow, so put extract-fields before any write, and never use it in a Workflow meant for chat or schedules unless low
  confidence should stop the run. More than 12 uncertain fields stop the run.
- Save the result with `oep/file-write@1.0.0` and `content` bound to `["csv"]` or `["json"]` of the extract step.

## Websites, including intranet sites

- Website steps may open any http or https site, intranet sites included. You may list the sites in
  `"web": {"origins": ["https://intranet.example:443"]}` (exact scheme, host and port) so the owner sees them in the
  install review; the list is for reference and does not block other sites.
- `oep/browser-operate@1.1.0` takes fixed `actions` (`open`, `reload`, `wait_for`, `ensure_visible`, `click`,
  `click_wait_network`, `fill`, `read_table`), optional `values` for `{name}` placeholders (bind `{"source":"run","path":[]}`),
  and `consent`. It returns `{tables, pages, finalUrl, blocked}`.
- Targets are `{"label": "...", "kind": "field" | "button" | "link" | "any"}` or `{"css": "..."}`.
- A step that types (`fill`) or clicks anything except a labelled link may send data. A preview only plans it and a run
  performs it. An optional `consent` bound to an earlier `oep/request-input@1.0.0` answer skips it when the answer is no.
- Keep reading and sending in separate steps. When a site asks for a sign-in, OEP opens its dedicated Edge window for the
  owner; the run stops with `workflow-web-handoff` and the owner runs it again after signing in.
- For a company site with Windows or single sign-on (such as the CRM), add a fixed `session`
  `{"profile": "signed-in", "identity_origins": ["https://sign-in.example"], "headless": false, "action_timeout_seconds": 60}`.
  The step then runs in OEP's signed-in browser profile, the same one the hand-built sales-orders Workflow uses, and answers
  Windows sign-in for the step's sites and the identity sites.
- An owner run of a Workflow with a website step may take up to 600 seconds. A failed step names the action, its target,
  the page and the wait in the run log.

## Rules

- Never put passwords, tokens or keys in a draft. Intranet addresses are fine. Use synthetic test values.
- Code steps must be fixed values so the owner reads them before approving.
- A checkpoint form (`oep/request-input@1.0.0`) only works when the owner runs the Workflow, not from chat.
- Test with synthetic data only. The `oep-test-harness-builder` Skill describes fixtures, expected outputs and the trial.
- After the owner approves a version, a further edit moves the build to the next version for a new review.

This OEP Skill is adapted from AEP's `aep-workflow-creator` (dragon0816/agentic-engineering-platform, MIT), ported with the
AEP rights holder's permission.
