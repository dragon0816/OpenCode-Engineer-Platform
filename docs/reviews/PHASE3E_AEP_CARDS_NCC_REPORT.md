# Phase 3E AEP business cards and NCC improvement plan

Branch **phase-3e/aep-cards-ncc**. The local merge of capabilities v2 was completed at **45b6cec**. The conflict in the Web capability wrapper preserved the release-preview control and the direct Workflow panel entry point. Business-card tables use migration **018**. Migration **017** is reserved for Share Platform on the integration branch.

## Business cards

- **Capabilities → Workflow → Import AEP business cards** imports all 14 Workflow definitions and installs the business-cards Skill. Workflow approval uses a successful preview of the same definition. Assistant access uses the existing per-assistant grants.
- A card photo uses Windows OCR with an explicit option to allow the configured Gateway vision fallback. Pasted signatures and selected **.eml** and **.msg** files yield contact candidates. Mail harvesting accepts uploads or a Web-selected folder and extracts bounded signature blocks locally. The run history contains candidate fields and numbers for later selection.
- Additions, corrections, candidate batches, employment status changes, reporting lines, and undo requests stage proposals in **Review**. Preview validates the proposed change without writing a proposal. Approval atomically updates the SQLite collection and appends history. Concurrent decisions and changed contact revisions are checked, and reporting cycles are rejected.
- The live workflow pauses after staging the proposal. Continuing waits for a decision in Review. The owner can end the run and decide the proposal later. Searches and organization charts read the approved collection. The chart exports a searchable HTML file and a PNG, with inferred reporting lines distinguished from evidenced lines.

## NCC improvement plan

- **Capabilities → Workflow → Import AEP engineering Workflows** includes **engineering/rs-ncc-improvement-plan@1.0.0**. The pre-run form takes separate file references for the catalogue and Word template, a photo-folder reference, and a write-authorized output-folder reference. Station choices come from the selected catalogue. The planner reads the catalogue’s content sections.
- **ncc-plan/prepare** resolves the selected station, channels, work items, prices, dates, and expected photos using AEP’s content rules. Dry run presents the calculated plan without writing files. A real run shows the plan at a checkpoint before **ncc-plan/render**. The continuation retains the authorized sources and content digests so the renderer can recheck its inputs.
- Render fills the template’s paragraphs, system table, service table, and available station photos. A uniquely named Word document is written to the selected output folder and offered as a Workflow download. The selected template and source photos are read through the controlled reference path.

## AEP to OEP mapping

All AEP sources are from **dragon0816/agentic-engineering-platform@861d0c0ca0813073f3944d4aff88818980beff2a**. The AEP repository was accessed through read-only GitHub API calls. Source headers identify the revision on the adapted code.

| AEP source | OEP implementation |
| --- | --- |
| **business_cards/contracts.py**, **names.py**, **store.py**, **manifest.py**, **host_runtime/business_cards_tools.py** | **business-card-store.ts**, **business-card-workflows.ts**, and the business-cards **SKILL.md**. OEP’s review queue and transactional revisions implement D5. |
| **business_cards/reading.py**, **signatures.py**, **harvest.py** | **business-card-read.ts**, the existing Windows OCR and Gateway route, and the isolated **card_signatures.py** worker for user-selected mail. |
| **business_cards/chart.py**, **chart_html.py** | **business-card-chart.ts** renders searchable HTML. **business-card-chart.ps1** draws the PNG from approved structured records. |
| **ncc_plan/manifest.py**, **contracts.py**, **planning.py**, **rules.py**, **handlers.py**, **document.py** | **ncc-workflow.ts** imports the Workflow and registers its steps. **ncc_plan.py**, **ncc_rules.py**, and **ncc_document.py** resolve the plan and render the template in the existing isolated Python job. |
| **common/workflow_forms.py**, **workflow_parameters.py**, **WORKFLOW_FORMS_V2.md** | **workflow-definition.ts** validates typed declarations and registered dynamic choices. **workflow-form.js** renders the same field declarations for setup and checkpoints. Contact choices come from SQLite and station choices come from the selected catalogue. |
| **common/workflow_run_form.py**, **host_runtime/workflow_form_tool.py**, **CHAT_WORKFLOW_FORMS.md** | The existing chat Workflow form offer opens the typed Workbench form. Imports use Capabilities and Telegram uses **/run** with the granted Workflow identity. |
| **host_runtime/workflow_settings.py**, **workflow_uploads.py** | **workflow-store.ts** retains scalar settings. **workflow-uploads.ts** issues scoped, short-lived IDs for Web and Telegram input. NCC uses OEP’s identity-checked native file and folder picker. |
| **common/checkpoints.py**, **workflow/checkpoints.py**, **checkpoints_sqlite.py**, **WORKFLOW_CHECKPOINTS.md** | **workflow-checkpoint.ts**, **workflow-store.ts**, and **workflow-service.ts** persist the manifest digest and completed prefix and claim the continuation once. Card staging can precede a checkpoint. NCC includes the plan summary and protected source grants. |
| **channels/telegram_flow.py** | **telegram/workflow-flow.ts** projects the typed questions, stages uploads one at a time, and supplies inline choices and confirmation. Callback data is bound to the current prompt and owner conversation. The outbound spool persists the keyboard with its reply. |

## Verification

The new Chromium scenario exercises the card photo upload, review approval, and resume. It also selects the NCC catalogue, template, photo folder, and output folder, verifies that the station menu follows the catalogue, and checks the preview and confirmed Word output. The synthetic Word package is inspected for the station, price, and embedded photo bytes.

The fake Telegram Bot API scenario checks inline pre-run and checkpoint buttons, stale button rejection, one photo download, and resuming after the owner approves in Review. Additional tests cover **.eml** and **.msg** signatures, downloadable chart files, conflict rejection and undo, and rollback and retry of migration 018.

Every gate uses a fresh synthetic **OEP_DATA_DIR** and the verification Python venv. Gate logs are under **.phase0/aep-gates/**. The worktree has its own npm dependencies and Phase 0 hooks. The source and asset caches were copied from the main checkout. The installed OEP directories and owner data were outside the test scope. Telegram and Gateway traffic in the new tests use synthetic endpoints and credentials.

| Gate | Result |
| --- | --- |
| **lint** | Passed. |
| **typecheck** | Passed. |
| **npm test** | Passed 134 tests on the isolated v18 run with four processors available to the test process. |
| **test:e2e:browser** | Passed in isolation in 326 seconds, with no supervisor orphans. |
| **test:e2e:capabilities** | Passed all 10 tests, including the new Chromium and fake Telegram scenarios. |
| **test:plugins** | Passed all 9 tests. |
| **test:telegram** | Passed all 8 tests. |
| **test:e2e:knowledge** | Passed. Chromium rendered the cited result and MCP exercised verified and rejected answers. |
| **test:compliance** | Passed both tests. |
| **build:release** | Passed the release build and its archive scan. |
| **test:release:determinism** | Passed. Both builds produced identical archives. |
| **scan** | Passed with zero hits. |

The first contract run identified three assertions still reading v16 or its table inventory. A later concurrent v18 run timed out in the synthetic subscription-login test. The isolated rerun passed.

The first browser run reached colleague-preview setup and timed out waiting for obsolete HTTPS-only validation. The focused colleague-preview scenario passed after the test fixture and guidance were updated. Two reruns reached the existing delegation test with no recorded delegation after reload. Its fixture now waits for the selected session and enabled composer before submitting. One concurrent v18 attempt timed out in the existing workbook case. The isolated browser suite passed with the delegation and workbook assertions and timeouts in place.

The standalone build and both determinism builds produced the same release SHA-256 **c5bb3f0f8c587dffff31d8429a4e156d1ef37ff3c0775487ab7426fd78aa5770** from implementation commit **6f7a7ed**.

## Assertion changes

- Updated Web ledger assertions to require v18 and reserved v17 for Share Platform. Existing data-preservation checks remain. New assertions cover rollback of partially created card tables and an empty v18 collection after retry.
- Extended the release inventory assertions to check the exact new workers, Skill, chart script, and migration bytes.
- Added Chromium, synthetic mail, chart export, and Telegram callback assertions. The workflow tests retain their earlier assertions and timeouts.
- Added a case that stages a complete 20-person harvest batch for review.
- The colleague-preview browser test uses an unsupported protocol to exercise address rejection and a synthetic HTTP endpoint to exercise successful setup and restart. This follows the Gateway protocol behavior already present in the release candidate.

## Remaining parity

- NCC uses per-run native source references in Web and expects the AEP template’s system and service tables. Telegram can render shared scalar and upload fields, and directs the owner to Web when a Workflow requires native file or folder selection. Outlook draft creation is outside this port.
- Uploads are held in memory for up to 15 minutes. A pre-run form interrupted by an adapter restart needs a fresh upload. A card checkpoint created after staging and an NCC checkpoint created after preparation can use their stored continuation.
- The supported dynamic choice providers are approved contacts and NCC catalogue stations. Other AEP choice providers, recent-value presets, and natural-language run-intent routing remain separate parity work.
- Card harvesting reads selected mail. Contact matching uses normalized email or name plus company. AEP’s live mailbox sync, cross-device memory registry, and per-field evidence reconciliation are outside the OEP collection.
