# Live acceptance suite (every release)

Owner request, 2026-12-01: these integration runs are regular release tests. They run on the designated company test PC after the automated gates pass and **before** the build is handed to the owner.

## Where the real inputs live

Real inputs never enter this repository: company documents, seminar material, business cards, SOPs and mapping workbooks. On the test PC, the file `%USERPROFILE%\OEP-acceptance.json` names them. It is local only and is never committed:

```json
{
  "formatVersion": 1,
  "biSourceFolder": "<folder of seminar documents for BI Knowledge>",
  "sopDocument": "<SOP .docx for the Sales OI build-from-SOP run>",
  "sopMapping": "<owner-to-department mapping .xlsx>",
  "mcpExecutable": "<MXO MCP executable>"
}
```

Reports record only structural results: pass or fail, counts, timings, error codes and stages. They never include document content.

## Runs

Each run is done through the installed OEP GUI (the paired workbench), the way the owner works. Record any extra click, prompt, warning or setting that gets in the way as a defect. The owner's directive is no gates.

| # | Run | Pass condition |
|---|---|---|
| A1 | BI Knowledge end to end on `biSourceFolder` | The run goes convert (recursive folder; pptx, docx, pdf, png, html) → ingest → apply cards → testing → push → install knowledge → ask a question. The answer cites the installed knowledge. |
| A2 | SDE weekly report Workflow | The run completes and produces its report. |
| A3 | Business-card analysis and organization chart | Cards are analysed, reviewed contacts are produced, and the organization chart is generated. |
| A4 | Sales OI from SOP | The SOP plus small supplements (fiscal year, output folder) produce a Workflow. It runs against the real CRM and writes the Owner × month EUR workbook. Compare it with A5's output. |
| A5 | Sales OI pivot Workflow | The hand-built Workflow runs against the real CRM and writes the 8-sheet workbook. |
| A6 | MXO MCP | Add `mcpExecutable` as a custom MCP. The tools are listed and granted to an assistant, and help-documentation queries in chat return results. Queries only, no instrument writes. |
| A7 | Coding capability | Run 2–3 small exercises with hidden acceptance tests. Each gets an OEP project with the default coding assistant, is solved in chat, and is then checked by the tests. Record the helper or model used, the number of turns and the time. |

## Procedure

1. Build the release, then run the automated gates on the development PC, including the packaged desktop e2e with no skips (see RELEASE_CHECKLIST).
2. Copy the setup file to the test PC and install it there as an upgrade.
3. Run A1–A7. Fix failures at the root cause, rebuild, and rerun the affected runs.
4. Write the results into `docs/HANDOFF.md`: per run, pass or fail, evidence, and open items.
