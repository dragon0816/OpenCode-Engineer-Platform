# Phase 3E Capabilities v2

Branch `phase-3e/capabilities-v2`, based on OEP `2c00fbb`.

## Implemented

- Import AEP workflow manifests as drafts. Inspect and edit JSON in the right panel, check target capabilities and bindings, and run a preview with test values. Approval requires a successful preview against the exact definition digest. The installed version is immutable. The owner may run it from Capabilities or grant it to individual assistants for chat.
- The sealed Windows Job uses the existing AppContainer startup probes and bounded broker protocol. Only the host catalog can dispatch a step. It provides value binding, reads of current run output or chat-selected sources, controlled UTF-8 file output, the instructions of an enabled Skill, and a tool-free company Gateway completion. The job supports Boolean conditions, data and file checks, cancellation, and execution budgets. Preview creates in-memory write receipts and supports reading those planned files. Startup marks interrupted runs without retrying side effects.
- The SOP authoring panel supports pasted text, PDF, PNG, and JPEG. It uses the BI converter and local OCR with configured Gateway vision fallback. After owner confirmation, the Gateway receives the extracted segments and available capabilities. The editable draft records the input filename, kind, and SHA-256. OEP retains the receipt and draft and does not archive the original upload bytes. The owner can upload a new revision to generate a new draft.
- AEP reference at `861d0c0ca0813073f3944d4aff88818980beff2a`. Reviewed the workflow and Skill authoring handshakes, asset contract, runtime field validation, registration, and check and preview paths. The TypeScript adaptations identify the original source in their headers. Removed the temporary reference checkout.
- The AEP engineering import button adds `engineering/run-python@1.0.0` and `engineering/coding-change@1.1.0` as reviewable drafts. Run Python uses a fresh Windows Job with a read-only copy of the owner-selected folder under `input/` and write access under `output/`. Coding Change sends the selected Python sources and existing tests to the Gateway, checks replacements against the selected tests and full discovered `unittest` suite, and can retry using the check output. The run exports replacement text with before and after hashes for review. The original folder receives no changes or commits. Preview output stays disposable.

### Engineering scope

The folder picker issues a temporary OEP ID for the approved local folder. Chat can use folder references explicitly selected for that turn. Python output is limited to eight top-level files and 64 KiB total. The coding workflow supports UTF-8 Python sources only, up to ten specified writable source files, and existing top-level `tests/test_*.py` unittest files. The workflow budget permits up to three Gateway requests. The external assistants, AEP's machine-specific repository configuration, wider interpreter packages such as openpyxl, and pytest or arbitrary test commands are pending.

### AEP run forms and checkpoint mapping

| AEP source | OEP implementation |
| --- | --- |
| `CHAT_WORKFLOW_FORMS.md`, `WORKFLOW_FORMS_V2.md`, `common/workflow_forms.py` and `workflow_parameters.py` | `workflow-definition.ts` normalizes typed fields, defaults, scope and channels. `workflow-form.js` renders the same declaration in Web setup and checkpoint forms. File and folder pickers issue native, scoped reference IDs. |
| `workflow_settings.py` and `workflow_uploads.py` | `workflow-store.ts` stores settings by workflow name. `local-references.ts` uses OEP's identity-checked picker. A separate browser and Telegram upload store remains pending. |
| `workflow_run_form.py`, `workflow_form_tool.py` and `CHAT_WORKFLOW_PERSISTENCE_MERGE_REVIEW.md` | `http/chat.ts` projects an explicit workflow tool result into an actionable Web chat card. The card opens the shared typed form and filters prefill to validated values. The run ledger, together with the Workflow history panel, supplies execution status. |
| `WORKFLOW_CHECKPOINTS.md`, `common/checkpoints.py`, `workflow/checkpoints.py`, `checkpoints_sqlite.py`, `engine.py` and `host_bridge.py` | `workflow-checkpoint.ts`, `workflow-store.ts`, and `workflow-service.ts` store a versioned, SHA-256-verified continuation and claim it once before a new controlled Job starts. The explicit `oep/request-input@1.0.0` step shows the typed prompt. The completed prefix is carried forward. |
| `telegram_flow.py`, `telegram.py`, `telegram_loop.py` and `TELEGRAM_HISTORY.md` | `telegram/workflow-flow.ts` asks one required question at a time and requires a confirmation before dispatch and resume. The existing Telegram router and spool establish the owner binding and deliver replies. The active form is bound to an account, agent, binding revision and conversation. |

The first checkpoint implementation supports prompts before write steps. OEP does not replay an interrupted step automatically. The originating Telegram conversation owns a Telegram checkpoint. Web picker references expire after 15 minutes or an adapter restart and must be reselected for later jobs. Scalar settings persist across restarts. Telegram uses guided text, with inline keyboards, uploads, and dynamic choices pending. AEP documents durable recovery separately from form presentation. OEP combines the typed field projection and protected continuation for explicit in-run prompts.

## Verification

All app tests use isolated synthetic data roots, the Python verification environment in test processes only, and synthetic Gateway traffic. The active owner installation and data are outside the test scope.

The focused Workflow integration test passed on Windows 11. It covered validation, fail-closed approval, per-step preview, stale-preview denial, write receipts, cancellation, budgets, assistant tool admission and Gateway completion inside a chat workflow.

The focused SOP integration test passed with a pasted-text equivalent, a text-layer PDF, and a raster PNG read by Windows OCR. Each source produced an editable draft with a matching SHA-256 and passed check and preview.

Both focused engineering tests passed. Run Python read the selected folder copy and wrote its artifact while attempts to access the original file, write outside the workspace, alter copied inputs, and connect to loopback were blocked. Coding Change repaired the first model proposal after a synthetic `unittest` failure, passed the selected and full test suite checks, and exported verified before and after hashes without editing the original source folder.

The focused checkpoint test reopened the same data root and submitted the stored prompt. It verified durable settings, typed answer validation, one-time continuation and no replay of the completed model step. The fake Telegram Bot API test verified a guided pre-run form, a confirmation before execution, an in-run prompt, and resumed file output using synthetic input.

### Ordered release gates

The ordered run used source commit `e70b8f6952cc260e70d65924170313bd64efb5ce` and a fresh `OEP_DATA_DIR` for each command. Unedited command logs are in `.phase0/phase3e-final/` in the worktree.

| Gate | Result |
| --- | --- |
| `npm run lint` | Passed. Checked 430 source and configuration files. |
| `npm run typecheck` | Passed. `tsc --noEmit` exited 0. |
| `npm test` | The default run passed 118, failed 9 and cancelled 1. It recorded Windows subprocess timeouts and related failures. The same command reran with four logical processors available to the test process and passed all 128 tests without edits to the assertions. |
| `npm run build:release` | Passed, including the archive scan. |
| `npm run test:e2e:browser` run 1 | Failed at the workbook tool result after the bilingual Workflow checks. The Gateway relay rejected the synthetic workbook completion and Chromium timed out waiting for a finished tool card. Supervisor and child exited 0 with zero orphans. |
| `npm run test:e2e:browser` run 2 | Failed later at Chromium `Runtime.evaluate`, after the Workflow checks, workbook case, dictation and attachment checks. Supervisor and child exited 0 with zero orphans. |
| `npm run test:e2e:capabilities` | 8 passed. Covered Workflow and chat grants, the chat form offer, the Web checkpoint restart, fake Telegram, both engineering workflows, SOP conversion, the existing Skill and Knowledge import, and stdio MCP trust. |
| `npm run test:plugins` | 9 passed. |
| `npm run test:e2e:knowledge` | 1 passed. Chromium rendered cited retrieval and OpenCode MCP produced verified and rejected results. |
| `npm run test:e2e:mcp` | Passed. Isolated MCP probes, pinned HTTPS transport, OAuth, and bilingual Chromium MCP coverage. |
| `npm run test:contract:native:isolation` | 5 passed. Supervisor and child exited 0 with zero orphans. |
| `npm run test:release:determinism` | 1 passed. Both builds matched the release archive SHA-256. |
| `npm run scan` | Passed. 978 files, zero hits. |

Two subsequent full Chromium runs passed in fresh data roots in 256.5 and 264.8 seconds. Both covered zh-TW and en and exited with zero supervisor orphans. The tests and application source were identical across those retries.

Release archive SHA-256 is `54c0cd888b5c84080037c14061a163b299deb32cb96e72cc0e1309d8e1e5e062`.

## Assertion changes

- Web migration assertions now require v16 and verify that the run, approval, settings, checkpoint and Telegram form tables are empty after migration and absent after rollback. The prior upgrade assertions about content and counts remain in place.
- Workflow catalog message references are static so the existing localization coverage detects unused or missing entries. No test conditions or timeouts were relaxed.
- The Chromium capability test still verifies legacy import and expands its original preview. It additionally checks target validation, draft editing, preview, approval, run completion, and locale switching.

## Remaining work

- The priority changed after the SOP checkpoint was committed. Next are the AEP business cards workflow and Skill, including D5 review, contact history, signature ingestion and org charts, then the NCC improvement plan with reference-based catalogue, template and photo inputs. Engineering still needs the external-source and broader test-runner paths listed above.
- Workflow form parity for dynamic choices, real Web and Telegram uploads, Telegram inline keyboards, natural-language run intent, and per-card durable Web attempt keys.

- Workflow catalog coverage for Plugin and MCP tools and AEP advanced authoring fields such as dynamic choices, regex constraints, run aliases, and retries. OEP v1 supports only static field defaults for install settings, source IDs for scoped files, and simple file checks. Unknown capabilities remain visible as import drafts and fail the execution check.
- Controlled Python and Node Skill scripts with session workspace confinement and blocked network access.
- R20 Skill draft generation, overlap and permission checks, comparison trials, and approval with assistant selection.
- `.oepkb` interchange and fresh-root Q&A verification.
- Loopback HTTP MCP trust and live MXO verification.
- Reviewer gates for Web, Excel, installation, upgrade, and backup.
