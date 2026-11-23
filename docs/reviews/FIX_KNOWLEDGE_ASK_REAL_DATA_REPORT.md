# Grounded BI answers on published repository exports

Base commit `3bb1bb6` on `integration/0.10`. The investigation used an isolated data directory and the default `gpt-5.4-mini` alias. The owner's installed application and data directories were outside the test.

## Findings

- The published export contained 760 cards and 4,608 passages. All 4,608 passages linked to a card. The SQLite search indexed only excerpt text. BI evidence can store the subject and field in linked records and provide a value-only excerpt. For the initial title question, FTS found 10 rows with a best ranker score of 29.21 and no match for the sampled linked passage. The five transmitted candidates lacked that passage, and the model returned a valid abstention. The endpoint reported `unsupported` with zero citations.
- The five evidence-opening probes put the expected text at rank 1 before the fix. One excerpt had 326 equivalent provenance entries. The wire payload preserved the selected excerpt text. The live model returned valid JSON for all six probes, but one Chinese answer returned five exact quotes with known IDs. The verifier allows three citations, so that response was rejected. Four of the original six probes verified.
- Assistant chat reached a separate failure before any tool could run. The gateway rejected the batch of eight authorized tool definitions with HTTP 400 and `invalid_function_parameters`. A synthetic replay of the delegation schema reproduced HTTP 400 with its top-level `oneOf` and HTTP 200 after removing that keyword.

## Changes

- Expand passage retrieval through exact card titles, keys, and part numbers from the pinned repository publication. Use the linked evidence field to rank value-only excerpts. Keep independently matching FTS passages eligible and prioritize longer literal evidence anchors. Deduplicate within the selected card and field when identity matters. This applies to existing publications through their stored snapshot and requires no database migration.
- Send card identity and field labels separately from the excerpt. The model can use that context to identify the property. The verifier still checks the original passage ID, locator, source, and SHA-256. It accepts canonical Unicode and whitespace equivalence by recovering the exact contiguous source span. Changed signs, units, omitted words, and fabricated quotes fail validation.
- Prompt for one to three unique citations and retry an invalid response once with a more explicit format instruction. An explicit abstention ends the request. Both attempts retain the same authorization, revision, and evidence.
- Rank exact card identities in the BI query tool and have the assistant use the matched title or key and requested field in its verified knowledge call. The synthetic chat case exercises search, links, card detail, and verified knowledge excerpts.
- Project the delegation tool to a gateway-compatible schema. The broker keeps its original schema and validates the native and external input modes before issuing a ticket.

The opt-in owner-export test replaces the generic title-only question because many cards contain several independently cited fields. A majority of the concrete card-field and excerpt-derived prompts must cite the expected field or excerpt, with an exact span in the pinned publication. The test repeats the sample after uninstall. The import, review, publication, binding, and uninstall assertions are retained.

The Chromium and chat knowledge test now expects one extra request for each forged response. The new assertions count repair calls, require zero calls for a query with no evidence, and retain rejection of fabricated quotes from both call paths.

The delegation E2E assertion now checks the schema actually accepted by the gateway. A contract test retains the original `oneOf` assertion on the local schema and checks that both valid input modes receive tickets and mixed arguments are rejected.

The live chat assertion requires a BI search, a knowledge-tool citation for the expected field, and a completed assistant reply. The live model sometimes searches twice and answers with verified evidence without a separate detail call. The live scoped-tool check verifies card detail directly, and the synthetic chat check requires the full search, links, detail, and evidence sequence.

The first full rerun completed the answer checks but left its disposable Edge profile locked. The Chromium harness now closes the browser that owns the debugging session, which also handles Windows process handoff.

## Verification

The gates ran sequentially with a fresh `OEP_DATA_DIR` for each command and the test Python virtual environment on the process path.

| Gate | Result |
| --- | --- |
| `npm run lint` | Passed, 416 files checked |
| `npm run typecheck` | Passed |
| `npm test` | 132 passed |
| `npm run build:release` | Passed |
| `npm run build:plugin:bi` | Passed |
| `npm run test:e2e:browser` | Passed, zero orphan processes |
| `npm run test:e2e:knowledge` | 1 passed |
| `npm run test:knowledge` | 15 passed |
| `npm run test:bi-parity` | 2 passed |
| `npm run test:e2e:bi-plugin` | 3 passed, owner export opt-in |
| `npm run test:e2e:capabilities` | 2 passed |
| `npm run test:e2e:delegation` | 4 passed |
| `npm run test:release:determinism` | 1 passed |
| `npm run scan` | Zero hits across 964 tracked files |
| Owner export with `OEP_MARKET_INTEL_DIR` and `OEP_LIVE_GATEWAY=1` | 1 passed |

| Live check | Result |
| --- | --- |
| Published export questions | 9/10 verified, 5/5 English and 4/5 Chinese |
| Published export questions after uninstall | 9/10 verified, 5/5 English and 4/5 Chinese |
| Card-field questions, each run | 5/6 verified |
| Excerpt-derived questions, each run | 4/4 verified |
| Scoped BI card detail | 6/6 lookups returned cited evidence |
| Live assistant chat | 1/1 completed with two BI search results and one verified citation for the expected field |

One Chinese field question returned `unsupported` in each run. The tested questions produced zero invalid citations.
