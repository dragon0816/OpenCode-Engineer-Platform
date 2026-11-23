# Phase 3E Capabilities v2

Branch `phase-3e/capabilities-v2`, based on OEP `2c00fbb`.

## Implemented

- Import AEP workflow manifests as drafts. Inspect and edit JSON in the right panel, check target capabilities and bindings, and run a preview with test values. Approval requires a successful preview against the exact definition digest. The installed version is immutable. The owner may run it from Capabilities or grant it to individual assistants for chat.
- The sealed Windows Job uses the existing AppContainer startup probes and bounded broker protocol. Only the host catalog can dispatch a step. It provides value binding, reads of current run output or chat-selected sources, controlled UTF-8 file output, the instructions of an enabled Skill, and a tool-free company Gateway completion. The job supports Boolean conditions, data and file checks, cancellation, and execution budgets. Preview creates in-memory write receipts and supports reading those planned files. Startup marks interrupted runs without retrying side effects.
- The SOP authoring panel supports pasted text, PDF, PNG, and JPEG. It uses the BI converter and local OCR with configured Gateway vision fallback. After owner confirmation, the Gateway receives the extracted segments and available capabilities. The editable draft records the input filename, kind, and SHA-256. OEP retains the receipt and draft and does not archive the original upload bytes. The owner can upload a new revision to generate a new draft.
- AEP reference at `861d0c0ca0813073f3944d4aff88818980beff2a`. Reviewed the workflow and Skill authoring handshakes, asset contract, runtime field validation, registration, and check and preview paths. The TypeScript adaptations identify the original source in their headers. Removed the temporary reference checkout.

## Verification

All app tests use isolated synthetic data roots, the Python verification environment in test processes only, and synthetic Gateway traffic. The active owner installation and data are outside the test scope.

The focused Workflow integration test passed on Windows 11. It covered validation, fail-closed approval, per-step preview, stale-preview denial, write receipts, cancellation, budgets, assistant tool admission and Gateway completion inside a chat workflow.

The focused SOP integration test passed with a pasted-text equivalent, a text-layer PDF, and a raster PNG read by Windows OCR. Each source produced an editable draft with a matching SHA-256 and passed check and preview.

## Assertion changes

- Web migration assertions now require v15 and verify that the Workflow run and approval tables are empty after migration and absent after rollback. The prior upgrade assertions about content and counts remain in place.
- The Chromium capability test still verifies legacy import and expands its original preview. It additionally checks target validation, draft editing, preview, approval, run completion, and locale switching.

## Remaining work

- Workflow catalog coverage for Plugin and MCP tools and AEP advanced authoring fields such as dynamic choices, regex constraints, run aliases, and retries. OEP v1 supports only static field defaults for install settings, source IDs for scoped files, and simple file checks. Unknown capabilities remain visible as import drafts and fail the execution check.
- Controlled Python and Node Skill scripts with session workspace confinement and blocked network access.
- R20 Skill draft generation, overlap and permission checks, comparison trials, and approval with assistant selection.
- `.oepkb` interchange and fresh-root Q&A verification.
- Loopback HTTP MCP trust and live MXO verification.
- Reviewer gates for Web, Excel, installation, upgrade, and backup.
