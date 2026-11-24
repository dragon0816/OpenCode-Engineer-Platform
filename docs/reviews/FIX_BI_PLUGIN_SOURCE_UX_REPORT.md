# BI Knowledge source and stage controls

The fix branch starts at `0c6b561`. The plugin version is `1.2.2`. The updated page ships in the OEP host, so colleague validation should use the candidate OEP release with the updated plugin.

## Chromium diagnosis

On the starting commit, clicking **匯入工作草稿** with the export field empty sent an authenticated `POST /api/plugins/oep.bi-knowledge/runtime` for `bi.importdraft` with an empty `folder`. Chromium observed HTTP 400 and `plugin-runtime-input`. The picker received zero calls. The plugin runtime validates the folder argument before entering the working-repository reader or starting the `worktree` worker. The existing error appeared in the progress section below the stages. Baseline parity passed when the test filled that field directly with a valid synthetic path.

## Candidate workflow

1. In **來源 / Sources**, click the **BI 匯出資料夾路徑 / BI export folder path** field or activate it with Enter or Space. The Windows picker opens and the field displays the chosen path. **建立知識庫 / Create knowledge base** opens the picker if a folder is still needed. Leaving the name blank uses the export's repository title.
2. **匯入維護／草稿資料庫 / Import maintained or draft knowledge base** opens its own Windows folder picker. Select the repository directory containing `repo.json` and its working files or `bi.sqlite`. The source section reports opening, cancellation, progress, success, and errors. Import copies the working data into the local draft through the existing read-only repository reader.
3. **Convert** shows **Build from BI export** for a workspace with an associated export folder. The build uses the existing tag and immutable snapshot verification and targets the selected workspace. **Create empty knowledge base** remains available in Convert after entering a name, for document and Telegram workflows that begin without an export.
4. **Ingest** shows **Edit working cards** for drafts with cards. **Testing** shows **Prepare working draft for review** for those drafts. Document work supports both fully automatic and checkpointed Convert → Ingest → Testing. Submission, approval and publication remain separate operations. Previous runs can be selected from history.

The staged layout follows the AEP reference. The implementation uses OEP's existing readers and controls. [AEP BI page source](https://github.com/dragon0816/agentic-engineering-platform/blob/647d3d1b76cbe2b0d4594de6241919c5c006a4c5/feature_plugins/bi_knowledge/python/aep_bi/host/bi_page.py)

## Chromium assertions

- The PDF and repository flows activate the folder field in place of the former standalone picker. The tests compare the displayed path with the exact synthetic fixture path and exercise click, Enter and Space. The picker records the requested locale. The browser checks that Sources contains two primary actions and that each relocated action is in its labelled stage in both locales.
- The repository publication flow creates a workspace before using the Convert action. It checks a custom name and the repository-derived name, plus the prior upstream tag, counts, citations, binding, review and publication assertions. The opt-in test uses the same create-then-build selectors.
- The empty-workspace and scheduled-intake flows click **Create empty knowledge base** in Convert. The checkpoint test checks the successful workspace creation and that edit and prepare actions are hidden on an empty draft. It checks that both actions become visible after import. It retains the narrow-screen, stage settings, keyboard, threshold, review, publication, and assistant assertions.
- The draft test lets the fake native picker supply the folder. It verifies visible progress and success in both languages, cancellation and malformed-folder feedback, and that the draft selection is independent of the export field. The existing large synthetic replay, card edit, prepare, publish and post-uninstall query assertions remain in place.
- The browser installs 1.2.1, creates a draft, updates through **Update from file** with consent, and verifies the 1.2.2 active version, the 1.2.1 rollback version, and the retained draft. The reconstructed 1.2.1 fixture has the same SHA-256 as the package built from the starting commit.

## Verification

Windows verification used Node 24.14.1, npm 11.11.0 and Python 3.12.7. Setup ran `npm ci`, copied the pinned Phase 0 assets and source cache, and enabled the checked-in Phase 0 hooks for this worktree. Each gate used a fresh temporary `OEP_DATA_DIR`. Test processes used the verification Python venv first on PATH with `OEP_PYTHON` set to its interpreter. The owner-export and live Gateway options were disabled.

| Gate | Result | Output |
| --- | --- | --- |
| `npm run lint` | Pass | 462 files checked |
| `npm run typecheck` | Pass | TypeScript completed |
| `npm test` | Pass | 136 passed |
| `npm run test:e2e:browser` | Fail | The synthetic workbook call received HTTP 422 and the tool completion selector timed out |
| `npm run test:e2e:bi-plugin` | Pass | 3 passed, 1 opt-in owner export skipped |
| `npm run test:bi-parity` | Pass | 2 passed |
| `npm run test:bi-extraction` | Pass | 1 passed |
| `npm run test:bi-ocr` | Pass | 3 passed |
| `npm run test:plugins` | Pass | 9 passed |
| `npm run build:plugin:bi` | Pass | `dist/plugins/BI-Knowledge.oepplugin` |
| `npm run build:release` | Pass | `dist/OEP-0.0.0-windows-x64.zip` |
| `npm run scan` | Pass | 0 hits |

The general browser gate failed during the synthetic workbook check on the initial run and retries. A diagnostic run completed the workbook check and then timed out waiting for delegation cards after the relay rejected the synthetic delegation call. The starting commit's browser gate timed out at the same delegation assertion. The BI-specific Chromium gates passed independently.

The plugin SHA-256 is `5c172b564f38ae2795fe20eb4ecc7fd3b1a381e8d893e476be6171559f1c9884`. The release ZIP SHA-256 is `b067108e8e301145f75c4ef4d314c9d2b7bd28573d3e7fe442af034ca8df317a`. The ZIP entries for the plugin and the host's BI page match the candidate files byte for byte. Worktree gate logs are in `.phase0/bi-source-gates/`.
