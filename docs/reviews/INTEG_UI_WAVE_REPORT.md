# UI integration wave

Branch `integ/ui-wave` started at `dc16045`, which combined the browser relay fix, BI and Knowledge parity, the resizable side panel, and Capabilities parity. Merge `9da7d3a` brought in Cursor Agent from `6071f17`.

## Merge and upgrade

- Resolved four conflicts in the Web ledger version, WebStore migration order, the upgrade contract, and the synthetic subscription CLI.
- Kept `019_capability_revisions.sql` as Web v19 and moved the Cursor provider migration to `020_cursor_agent.sql`. WebStore applies the revisions migration before the provider migration in its transaction. The release determinism gate checks both SQL files byte for byte.
- The upgrade contract exercises Web v12, v14, v18, and v19 as the starting schemas for 0.9.0, 1.0.0, 1.0.1, and the capabilities branch. Each path asserts the exact source version and target v20, runs reconciliation, and repeats migration to check idempotence. Seeded settings, model selections, snapshot bytes, linked confirmations, and applicable Workflow definitions and revisions survive. The v19 case forces a collision partway through the table rebuild, verifies rollback, retries, then verifies reconciliation detects changed snapshot bytes even when the row count matches.
- Snapshot reconciliation uses the existing column and row digest checks for the four rebuilt tables and verifies the final schema and foreign keys. The mismatch diagnostics now identify the table.
- The synthetic supervisor validates the provider pin and argv, emits short version, status, and logout receipts directly, and runs interactive login through a child process. Cursor's browser challenge, expired status, and login behavior remain in the fixture.

## Capabilities layout

Plugins, Skills, Workflows, Knowledge, and MCP share a responsive card grid. Columns use an 18 rem minimum when the available space permits. Empty tracks collapse so single-card groups and filtered results use the full width. The MCP search field spans the content width. The browser test checks the Workflow grid before and after expanding the preview panel and retains the narrow viewport checks. The browser regenerated nine synthetic captures in [Capabilities validation](../validation/capabilities-ux/). Seven captures changed. The narrow Skills view and Workflow Add menu reproduced the existing images byte for byte.

## Verification

Windows x64, Node 24.14.1, npm 11.11.0. The worktree used the prepared dependencies and Phase 0 assets. Each gate used a fresh temporary data directory. Test processes used the verification venv and cleared inherited OEP service settings before running synthetic fixtures. The BI plugin build ran before its test gates. The release build used version `0.0.0` and the pinned OpenCode archive and OpenAPI document after checking their hashes.

The release artifact is `dist/OEP-0.0.0-windows-x64.zip`. The build and both determinism builds produced SHA-256 `28ed5380898d44e90be20c6e7d6e4c03b506f279ef8cef6669c36384fcb44710`.

The two browser runs ran consecutively. Independent gate groups overlapped and used separate data roots. The BI plugin gate skipped its optional owner-export fixture. The tech lead owns the install, upgrade, backup, Web, Excel, and bundled release gates. Local logs are in `.phase0/integ-ui-gates/`.

## Gate results

| Command | Seconds | Result |
| --- | ---: | --- |
| `npm run lint` | 2.1 | Passed |
| `npm run typecheck` | 7.7 | Passed |
| `npm test` | 64.2 | 141 passed |
| `npm run test:e2e:browser` run 1 | 295.7 | Passed, zero supervisor orphans |
| `npm run test:e2e:browser` run 2 | 289.3 | Passed, zero supervisor orphans |
| `npm run test:e2e:knowledge` | 53.9 | 1 passed |
| `npm run test:knowledge` | 3.5 | 15 passed |
| `npm run test:ingest` | 5.1 | 16 passed |
| `npm run test:telegram` | 44.7 | 8 passed |
| `npm run test:e2e:mcp` | 139.4 | Passed |
| `npm run test:compliance` | 0.6 | 2 passed |
| `npm run test:contract:native:isolation` | 48.7 | 5 passed |
| `npm run test:e2e:delegation` | 113.1 | 4 passed |
| `npm run test:e2e:external-helpers` | 123.8 | 12 passed |
| `npm run build:plugin:bi` | 2.7 | Passed |
| `npm run test:bi-extraction` | 23.6 | 1 passed |
| `npm run test:bi-ocr` | 46.0 | 3 passed |
| `npm run test:bi-parity` | 83.5 | 2 passed |
| `npm run test:e2e:bi-plugin` | 131.2 | 3 passed, 1 optional case skipped |
| `npm run test:plugins` | 62.5 | 9 passed |
| `npm run build:release` | 23.1 | Passed |
| `npm run test:release:determinism` | 50.6 | 1 passed |
| `npm run test:e2e:capabilities` | 361.6 | 11 passed with screenshot capture enabled |
| `npm run test:share-platform` | 35.2 | 2 passed |
| `npm run scan` | 2.4 | Zero findings |
