---
name: oep-workflow-builder
description: Build, check, test and submit an OEP Workflow for the owner's approval. Use when asked to create or change a reusable OEP Workflow, turn a procedure or a log analysis into something that reruns with new values, or "make this a workflow".
license: MIT
---

# Build an OEP Workflow

An OEP Workflow is a JSON definition: parameters the person gives at each run, and steps that each call one capability.
OEP runs it after the owner approves it. Your job is to write it, check it, trial it with test values and submit it with
its test evidence. You can never approve, install or enable it.

## Tools

| Tool | Use |
| --- | --- |
| `oep_capability_catalog` | Installed Workflows and Skills, the capability catalog (effects and inputs), your builds. Read it first. |
| `oep_capability_format` | `kind: "workflow"` gives the exact format and rules. `kind: "python"` covers sandbox Python. |
| `oep_build_write` | Create the draft (`kind: "workflow"`, a kebab-case `name`, `path: "workflow.json"`) and replace it. |
| `oep_build_check` | Static checks. Fix every error and check again. |
| `oep_build_trial` | A preview run with test `parameters`. Writes are only planned. Use `expect` for text the outputs must contain. |
| `oep_build_submit` | Submit with a `summary` for the owner and `notCovered` cases. It returns a review card. |
| `oep_build_status` | Whether the owner review is pending, applied or declined. |
| `oep_python` | Try a processing step on sample data in the sandbox before you put the code into the Workflow. |

## Procedure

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
6. **Declare the outputs and checks.** Add `outputs` and `checks` (for example a non-empty `*.md` from the write step).
7. **Check, trial, fix.** Run `oep_build_check` until it passes. Trial at least the normal case and one edge case (empty
   input, a missing value) with `oep_build_trial`. When a trial fails, read the log, fix the draft and repeat.
8. **Submit.** Call `oep_build_submit` with a summary of what it does and the cases you did not cover. Tell the owner that a
   review card opened in the conversation and that they preview and approve it in Capabilities → Workflows.
9. **Report honestly.** Say which trials passed. Never claim the Workflow is installed until `oep_build_status` shows the
   review as applied.

## Rules

- Never put passwords, tokens, keys, internal addresses or real confidential data in a draft. Use synthetic test values.
- Code steps must be fixed values so the owner reads them before approving.
- A checkpoint form (`oep/request-input@1.0.0`) only works when the owner runs the Workflow, not from chat.
- Use the Office capabilities in the catalog for granted files and Outlook drafts. Bind `grant` and
  `attachmentGrants` to fixed permission IDs supplied by the owner. Bind the `consent` input of Excel writes and Outlook
  drafts to a required boolean answer from an earlier checkpoint. During an agent trial, Office steps produce plans.
- After the owner approves a version, a further edit moves the build to the next version for a new review.

This OEP Skill is adapted from AEP's `aep-workflow-creator` (dragon0816/agentic-engineering-platform, MIT), ported with the
AEP rights holder's permission.
