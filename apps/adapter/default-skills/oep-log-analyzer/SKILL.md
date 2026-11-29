---
name: oep-log-analyzer
description: Analyze large text logs and CSV or other structured test-result files in the OEP sandbox, then report or export the findings. Use when asked to read, filter, count, summarize or convert a log or test-result file, or to turn a log analysis into a reusable Workflow.
license: MIT
---

# Analyze logs and test results

Large logs do not fit in the conversation and models miscount long tables. Process the files with `oep_python` and the
`oep_logkit` toolkit in the sandbox, and bring only summaries back into the conversation.

## Procedure

1. **Get the files.** Use the attachments of this turn (`{"attachment": "<id>", "name": "logs/run.log"}`) or an earlier
   result (`{"output": "<ref>"}`). If no file is attached, ask for it. Never ask the person to paste a large log.
2. **Sample the format first.** Run `lk.profile("input/logs/run.log")` and print it: encoding, line count, levels,
   timestamp style, the first and last lines. For CSV or JSON, read a few rows and print the columns.
3. **Agree on the fields.** From the sample, propose how lines map to fields (time, level, test case, result, values) and
   what counts as pass or fail. Ask when the rule is unclear.
4. **Extract and aggregate.** Use `lk.iter_extract` with a named-group regex or a `"{time} [{level}] {case}: {result}"`
   template, then `lk.pass_fail` or `lk.aggregate`. Both read the rows once, so they handle 50 MB logs. Use pandas
   (`lk.to_dataframe`) only for smaller tables or when the data pack is available.
5. **Verify the numbers.** Compare the number of extracted rows with `lk.count` of lines that should match. Report any lines
   that did not match the pattern. Recompute one total another way.
6. **Write the outputs.** `lk.write_xlsx({"summary": ..., "failures": ...}, "report.xlsx")`, `lk.write_csv` or `lk.write_json`.
   Tell the owner the file names; they download them from the tool card.
7. **Report.** Give the key numbers, the pass/fail rule you applied, unmatched lines and limits. Separate what you verified
   from what you inferred.
8. **Offer a Workflow.** When the same analysis will run again with new files, offer to build it with the
   `oep-workflow-builder` Skill.

## Example

```python
import json, oep_logkit as lk
info = lk.profile("input/logs/run.log")
rows = lk.iter_extract("input/logs/run.log", "{time} [{level}] {case}: {result} rssi={rssi}")
summary = lk.pass_fail(rows, "result", by="case")
failed = lk.extract("input/logs/run.log", r"\] (?P<case>[\w-]+): FAIL", limit=200)
lk.write_xlsx({"summary": summary, "failures": failed}, "report.xlsx")
print(json.dumps({"lines": info["lines"], "cases": len(summary), "failures_shown": len(failed)}))
```

## Rules

- The sandbox has no network and cannot start programs. Do not try to install packages; the owner imports wheels.
- Keep confidential results in this conversation and the project. Do not copy them into Skills, Workflows or tests.
- Print short summaries. Do not print whole files back into the conversation.
