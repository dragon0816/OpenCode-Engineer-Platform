# Phase 3E and 3F integration

Integration branch `integ/3e-3f`. Merge `4422f01` brings Share Platform `777fdc1` into the Workflow merge `2411ab5`. Follow-ups `d4a2d1c` and `10cf0b6` handle standalone preview databases and Share Workflow review.

## Conflict resolutions

- Kept both Adapter route handlers, Web assets, Capabilities tabs and bilingual catalogs. Workflows retain the 3E draft editor, forms, and run history. Share Platform retains connection setup, catalog, install and removal, and private submissions.
- The 1.0.0 colleague-preview channel defaults Workflows and Share Platform to hidden. Each switch independently controls its tab and Capabilities API routes. Focused Chromium coverage checks both defaults, enabling the two tabs and APIs, and persistence across restart.
- The release allowlist includes both Workflow workers and the scanner used for Share Platform publishing. The archive test verifies the Workflow form, Share Platform UI, and all three migrations against their source bytes.
- A verified Share Workflow uses the existing 3E draft record. The owner can inspect, check, and preview it, and successful preview of the same definition is required for approval. The verified definition is read-only. Uninstall withdraws active access and assistant grants, preserves run history, and refuses removal while a run is active or waiting for input. Reinstall of the identical definition can reuse its prior approval and requires new assistant grants. Unsupported targets fail the existing Workflow check.

## Web schema

| Version | Migration | Tables |
| --- | --- | --- |
| 15 | `015_workflow_runs.sql` | `workflow_runs`, `workflow_approvals` |
| 16 | `016_workflow_forms.sql` | `workflow_settings`, `workflow_inputs`, `workflow_channel_forms` |
| 17 | `017_share_installations.sql` | `share_installations` |

The migrator also recognizes the standalone Share Platform v15 by its existing receipt table. Reconciliation verifies existing rows, requires each newly added table to be empty, and applies both schema verifiers at v17. Contract fixtures cover the standalone Share v15 and Workflow v16 upgrade paths. The Windows rollback assertions check that the six tables are absent from the restored v2 Web database. Existing assertions and timeouts were retained.

## Gate results

Windows x64, Node 24.14.1. Dependencies were installed in this worktree, Phase 0 assets and source were copied from the main checkout, and the checked-in hooks were enabled for the integration worktree. Commands used separate temporary OEP data roots, with verification Python configured only in test processes. Tests used synthetic services and credentials. The owner's installation and data were outside the test scope. See `.phase0/integ-3e-3f-gates/` for the command logs.

| Gate | Result |
| --- | --- |
| `npm run lint` | Passed. |
| `npm run typecheck` | Passed. |
| `npm test` | Exit 1 in 108.3 s. 133 passed. The CLI subscription contract was the sole cancellation at its existing 35 s timeout. Running `tests/contract/external-subscription.test.ts` alone passed in 17.2 s, with the original timeout. |
| `npm run test:e2e:browser` | Full gate pending confirmation for temporary sandbox ACL operations. The focused colleague-preview Chromium test passed in 12.4 s. |
| `npm run test:e2e:capabilities` | Full gate pending the same confirmation. The two focused cases for library and Knowledge imports and stdio MCP passed in 75.3 s. |
| `npm run test:share-platform` | 2 passed in 41.3 s. Includes draft inspection, unsupported target rejection, and removal. |
| `npm run test:plugins` | Full gate pending the same confirmation. All five Plugin contract tests passed in 7.0 s. |
| `npm run test:e2e:knowledge` | Passed in 65.8 s. |
| `npm run test:e2e:mcp` | Passed in 214.8 s. |
| `npm run test:telegram` | 8 passed in 47.8 s. |
| `npm run test:compliance` | Passed. |
| `npm run build:release` | Passed in 22.1 s, including archive scan. |
| `npm run test:release:determinism` | Passed in 53.5 s at `OEP_TEST_RELEASE_VERSION=1.0.0`. Both colleague-preview ZIP files were byte-identical. |
| `npm run scan` | Passed with zero hits. |

The focused ledger and reconciliation suites passed all 21 tests. The Share Workflow lifecycle contract also passed.

The additional `npm run test:upgrade` run passed the two future-schema cases. The upgrade and rollback scenario stopped at the installer’s active-process guard. Retrying with `OEP_TEST_ISOLATED_INSTALL=1` passed the initial fixture installation and reached the upgrade launcher guard, which detected another OEP launcher. The Windows installer rollback scenario remains unverified.

Release archive SHA-256 for 0.0.0 is `2eadf612200e4ba816f52dbc3ccada720f88a8b2a7eec05d30f062297874edf2`. Both 1.0.0 determinism builds produced `b6305a7c030209f45ebf0a18a0758080e20ed3ed53d16388e7af60c74b25a348`.
