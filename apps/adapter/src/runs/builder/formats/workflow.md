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
- `oep/browser-operate@1.1.0`: needs a top-level `"web": {"origins": ["https://host:port"]}` with every site it may reach
  (exact scheme, host and port). Fixed `actions`; `open` URLs must start with a declared origin. A step with `fill` or a
  click on anything but a labelled link needs `consent` bound to an earlier `oep/request-input@1.0.0` answer.
- No credentials, private paths, internal addresses or real confidential data. Use synthetic test values.

Office capabilities take a fixed `grant` permission ID and a `request` object. File paths are relative to their folders.
Outlook attachments take a `grant` and `path` each. The optional fixed `attachmentGrants` list names the folder permission
IDs the step may use. Each permission appears in the owner's Workflow install review.

Excel original-file writes and Outlook drafts need a `consent` binding from an earlier `oep/request-input@1.0.0` step.
Use a required boolean with no affirmative default. Bind `request` to a fixed value, run input, or output from a step
before the checkpoint so OEP can display the exact plan during the checkpoint.

Loop: `oep_build_write` → `oep_build_check` (fix every error) → `oep_build_trial` with test `parameters` (a preview;
use `expect` for text that must appear in the outputs) → `oep_build_submit` with a summary and `notCovered`.
The owner then previews and approves the draft in Capabilities → Workflows. You cannot approve or enable it.
