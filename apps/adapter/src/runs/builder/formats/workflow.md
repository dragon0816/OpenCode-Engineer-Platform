# OEP Workflow build format

A Workflow build has one file, `workflow.json`. Start the build with `oep_build_write` (kind `workflow`, a lowercase-kebab-case
name, path `workflow.json`). The result gives `workflowId`: put it in `metadata.identity` exactly.

```json
{
  "kind": "workflow",
  "metadata": { "identity": "<workflowId from oep_build_write>", "title": "Short title" },
  "description": "What the Workflow does and its limits.",
  "parameters": [
    { "name": "log_name", "label": "Log file name", "kind": "text", "required": true },
    { "name": "threshold", "label": "Fail threshold", "kind": "number", "default": 0.95 }
  ],
  "steps": [
    { "capability": "oep/value@1.0.0", "inputs": { "value": { "source": "run", "path": ["log_name"] } } },
    { "capability": "oep/model-complete@1.0.0",
      "inputs": { "prompt": { "source": "fixed", "value": "Summarize the result in three bullet points." },
                  "input": { "source": "step", "step_index": 0 } } },
    { "capability": "oep/file-write@1.0.0",
      "inputs": { "name": { "source": "fixed", "value": "summary.md" }, "content": { "source": "step", "step_index": 1, "path": ["text"] } } }
  ],
  "outputs": { "summary": { "source": "step", "step_index": 2 } },
  "checks": [{ "check_id": "summary", "step_index": 2, "kind": "files_nonempty", "pattern": "*.md" }]
}
```

Rules:

- Use only capabilities listed by `oep_capability_catalog`. Every input is a binding: `{"source":"fixed","value":...}`,
  `{"source":"run","path":["parameter"]}` or `{"source":"step","step_index":N,"path":["field"]}`. A step may use only earlier steps.
- Parameter kinds: text, integer, number, boolean, date, select (with `options`), text_list, upload (a file chosen at run time, with `accept`).
- `when` (optional on a step) is a binding that resolves to a boolean.
- Code in `coding/run-python@1.0.0` must be a fixed value (`request: {"source":"fixed","value":{"workspace":"workflow","script":"..."}}`).
  It runs in the sandbox with the standard library only, prints JSON to stdout for `data`, and writes files under `output/`
  (up to 8 files, 64 KiB). The owner sees the code in the review panel.
- `oep/request-input@1.0.0` (checkpoint form) works only when the owner runs the Workflow, not from chat.
- `oep/file-write@1.0.0` takes a lowercase file name and UTF-8 text up to 64 KiB. In a preview, writes are only planned.
- `oep/ocr@1.0.0`: `file` is an `upload` parameter (accept .png, .jpg, .jpeg, .pdf); optional `language` and `engine`
  (`auto`, `local`, `model`). Returns pages of `{text, box}` lines. The Gateway image model runs only for Gateway assistants.
- `oep/extract-fields@1.0.0`: `ocr` from the OCR step, fixed `fields` (`{name, type, example, label?, labels?, options?,
  required?}`; types text, number, integer, date, email, phone, select), optional `threshold` and `use_model`. Fields below
  the threshold pause at a confirmation form (owner runs only; put it before any write). Bind `["csv"]` or `["json"]` to a file write.
- `oep/vision-complete@1.0.0`: `photos` is a multiple upload parameter for up to 10 PNG/JPEG images, `prompt` is the task,
  and optional `input` is supporting data such as a caption. Returns `text`. The Gateway image model sees the photos in order
  and receives Windows OCR hints when available.
- `oep/knowledge-card-upsert@1.0.0`: bind `photos` to the same upload list and `result` to the vision step's `text`.
  Use a fixed `destination` (`{id, title, type}`) and a fixed `fields` array of field names. An optional `caption` supports
  field evidence and `title_field` selects a field for the card title. The vision response must be JSON with `text` and
  `fields`; supported values need `{value, evidence, confidence}` where the quote contains the literal value and occurs in
  the text or the caption, and confidence is 0–1. Omitted or unsupported fields remain empty. The step returns `id`, `text`,
  and `fields`. Owner runs write originals, available OCR and a card to a local Workflow-owned Knowledge edition. A preview
  only plans the save. Keep the two steps together so the saved note includes the OCR from the vision step.
- `oep/browser-operate@1.1.0`: fixed `actions` that may open any http or https site, intranet sites included. An optional
  top-level `"web": {"origins": ["https://host:port"]}` lists the sites for the owner's review. A step with `fill` or a click on
  anything but a labelled link sends data: a preview only plans it, a run performs it. An optional `consent` binding skips it
  when the answer is false. An optional fixed `session` `{"profile":"signed-in","identity_origins":[...],"headless":false,
  "action_timeout_seconds":60}` runs the step in OEP's signed-in browser profile (the hand-built sales-orders Workflow's), with
  Windows sign-in for its sites and the identity sites. Owner runs with a website step may take up to 600 seconds.
- No credentials, private paths, internal addresses or real confidential data. Use synthetic test values.

Office capabilities take a `request` object with absolute local paths (for example `C:/Users/name/Documents/book.xlsx`);
Outlook attachments take a `path` each. No permission is needed. Excel original-file writes save a backup beside the
workbook; Outlook steps only save drafts. A preview plans writes and drafts; a run performs them, also unattended.
An optional `consent` binding (for example from an `oep/request-input@1.0.0` answer) skips the change when false.
Older Workflows may still name a fixed `grant` permission ID with a path relative to its folder.

For an SOP or written procedure, plan first with `oep_build_plan` (steps with capability and template step, values known or
missing, open questions; OEP shows it to the owner as a plan card and groups the steps under the template's Workflow steps),
wait for the owner to confirm, then build it with `oep_build_assemble` (template, values, the plan's `operations`, check and a
trial with the conversation's attachments, in one call). Only when the owner's own message says to build directly (直接建,
"build directly"), set `build_directly: true` and assemble in the same turn; otherwise `oep_build_assemble` answers
`result: "waiting"` in the turn that made the plan.

For a Sales OI SOP without a plan, create the draft with `oep_build_from_template` (`kind: "sales-orders"`), then adapt it with
`oep_build_patch`. `oep_capability_format` with `kind: "sales-orders"` shows the same template.
`office/sales-orders-workbook@1.0.0` uses the built-in Sales Orders XLSX reader, EUR conversion and
eight-sheet writer. The graph is one checkpoint, an optional preview-only read-only browser step for a synthetic table,
the submitting `oep/browser-operate@1.1.0` CRM step, and the workbook step. Use these bindings on the workbook step:

- `approved` is the same required checkpoint boolean used for the browser step's `consent`, with no affirmative default.
- `browser` is the entire submitting step result. `table` is the fixed `save_as` key. Read these columns per row:
  ID, ERP Order ID, Description, Account, Primary Contact, Document Date, Document Type, Discount (%), Net Value,
  Owner, Sales Office. Read later pages and confirm the actual browser selectors and CRM/SSO origins before live use.
- `sample` is a fixed array of synthetic rows with the same columns, or the `tables.<save_as>` field of the optional
  preview-only browser step. Preview calculates using the sample and mapping, with zero CRM form submissions or writes.
- `mapping` binds a required single `upload` parameter with `accept: [".xlsx"]`. Select the XLSX at preview/run time.
  For `oep_build_trial`, bind it using `uploads: {"mapping": "<session attachment ID>"}` with a synthetic XLSX.
- `settings` supplies `date_from`, `date_to` (ISO dates), `usd` and `twd` (positive rates to EUR). EUR uses 1. Format
  the browser filter values for the CRM locale. The report verifies that dated results lie in the selected period.
- `grant`, if supplied, is a fixed read-write host folder grant ID. The owner reviews it at installation. With no
  grant, the successful run produces a Workflow download. Use only the workbook step's receipt as the output.

Large files: prefer `oep_build_patch` edits; otherwise write `workflow.json` in parts of about 8 KB, with `append: true` after the first part. Each check finding names the place (step number, input, parameter) and the rule; fix it and check again until pass.

Loop: `oep_build_write` → `oep_build_check` (fix every error) → `oep_build_trial` with test `parameters` (a preview;
use `expect` for text that must appear in the outputs) → `oep_build_submit` with a summary and `notCovered`.
The owner then previews and approves the draft in Capabilities → Workflows. You cannot approve or enable it.
