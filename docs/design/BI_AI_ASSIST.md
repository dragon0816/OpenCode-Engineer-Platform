# BI AI assistance design

The three BI settings panels keep their editors and offer an inline AI conversation beside them. Each turn takes one line of owner instruction. It displays proposed additions and removals against the editor draft that started the conversation. The owner can refine the proposal, reject it, or accept it as a new local revision. Reverting creates another revision and restores the selected configuration without erasing history. The panel exposes revision and audit history.

## AEP mapping

| AEP reference | OEP behavior |
| --- | --- |
| `cards/ai_runs.py` | Resolve the selected model with the host and use its text completion path. |
| `cards/analysis_session.py` | Validate proposed analyses before displaying an acceptable diff. Check the base again on acceptance. Save the analyses and layout together. |
| `cards/analyses.py` | Run the existing OEP Dashboard SQL broker over its in-memory card and field projection, with its table, function, resource and row limits. |
| `cards/benchmark.py` and `host/bi_questions_agent.py` | Verify expected quotes with local source evidence. |
| `cards/methods.py` and `host/bi_skill_agent.py` | Use a validated extraction instruction draft and record accepted and reverted revisions. |
| `host/bi_page.py` | Keep the conversation, diff and owner actions in the active right-hand panel. |

The source reviewed was `dragon0816/agentic-engineering-platform` at `861d0c0ca0813073f3944d4aff88818980beff2a`, under `feature_plugins/bi_knowledge/python/aep_bi/`.

## Context and model routing

Host code builds the context from the selected KB, domain definition, card schema, the current draft and a bounded sample of cards with digest-verified evidence. The sample contains field values and quote, passage and locator metadata. Each turn can use the preceding valid proposal and a bounded conversation history. The prompt treats the context as data and specifies a JSON response with a short reply and a complete proposed value. Extraction Skills describe field selection and evidence handling. Benchmark rows use exact source quotations. Dashboard requests include the names of the projected tables and columns and a bounded selection of visible imported SQL. A replacement for an imported analysis shows the previous SQL in the diff.

The company Gateway is the default. If the provider is enabled and ready, an owner can explicitly confirm a turn to Cursor Agent, Codex or Claude Code. The host checks the KB and domain classifications before building a prompt for an external helper and again immediately before dispatch. The all-domain scope also checks the KB's domains. A conversation fixes its provider. The external helper receives the same bounded text context through the isolated helper runner with an empty workspace. External helper approval and policy checks still apply.

## Validation and persistence

Generated extraction Skills use the OEP Skill format check and contain only text instructions for the existing BI extraction completion, which has no tools. Benchmark expectations must match a source passage verbatim and are rechecked at acceptance. Generated SQL must pass the same bounded read-only worker validation as imported SQL. It can read only the selected KB projection and returns a bounded table. The host checks the Dashboard layout against the available view IDs. Unsafe or invalid proposals are shown with a validation error and cannot be accepted.

Pending proposals live in memory. The saved base fingerprint covers the selected settings scope and is checked on acceptance. The settings, accepted revision and audit event are written together using the existing BI workspace database, through additive tables. Existing BI workspaces, stage settings, question sets and reviews remain readable across the plugin upgrade. Audit records keep action, scope, provider and outcome, and omit model prompt and response text.
