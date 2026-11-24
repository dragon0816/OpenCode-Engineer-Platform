# OEP 1.0.6 integration report

The integration branch `integ/wave-106` started from 1.0.5 at `3845ca7`. It contains three merge commits in the requested order.

| Area | Source | Merge |
| --- | --- | --- |
| Review cards, plugin navigation, and Marketplace | `8c8a04c` | `9ae60ea` |
| Assistant settings, project folders, and sessions | `813ac24` | `d9fbfed` |
| Editable Gateway connection | `a644cfe` | `35d2372` |

The two incoming SOP patches matched the fix in `a2f0b56`. The merged converter contains the fix once. The assistant merge retained all the new Web and Knowledge allowlist entries and exact schema assertions. The Gateway merge combined request authorization for the Gateway and assistant project endpoints and retained the existing locale checks for Capability terms and the Gateway heading.

## Upgrades and rollback

Web v21 adds assistant delegation settings. Web v22 adds assistant project bindings, grants, and changes. Knowledge v5 adds the Review card decision log. The Gateway editor records its state in the existing settings audit table. The Web migrations run in order after Cursor v20.

| Release | Starting Web | Starting Knowledge | Target Web | Target Knowledge |
| --- | ---: | ---: | ---: | ---: |
| 1.0.1 | 18 | 4 | 22 | 5 |
| 1.0.2 | 20 | 4 | 22 | 5 |
| 1.0.3 | 20 | 4 | 22 | 5 |
| 1.0.4 | 20 | 4 | 22 | 5 |
| 1.0.5 | 20 | 4 | 22 | 5 |

The historical fixture test checks that the new tables were absent before migration and empty afterward, existing imports survive, a second migration makes no changes, and upgrade reconciliation succeeds. Restore reconciliation rejects the upgraded files against the old manifest and accepts the restored snapshot. The restored files then migrate to the same result. Installer upgrade assertions also check the exact versions and these empty tables for the tech lead's release run.

## Chromium coverage

The BI review fixture checks that the **外掛** group and the unified assistant session list are visible together. It opens BI Knowledge, reviews a large draft, opens Main Assistant settings over the selected card, and returns to its detail. It opens and cancels the Gateway editor, returns to the same assistant session, and checks that the Review decisions survived the navigation. The fixture retains its existing per-card, bulk, localization, and partial publication checks. In the full BI gate, 1,102 changes opened in 180 ms with 50 rows mounted. The broader Chromium suites exercise the assistant project modes, automatic session titles, and guarded Gateway restart.

## Verification environment

Windows x64, Node 24.14.1, npm 11.11.0, and the Python 3.12.7 verification venv. The worktree used `npm ci`, the prepared .phase0 assets and source, and the checked-in hooks. The hook installer required selecting `.githooks` in this worktree's configuration because the inherited snapshot belonged to a different Git directory.

Each gate received a fresh `OEP_DATA_DIR` under the normal Windows temporary directory. The venv was first on PATH, and only test invocations set `OEP_PYTHON`. A worktree-local fixture substituted synthetic values for protected Windows user credential lookups by the release scan and blocked writes to those credential names. Tests used synthetic services and disposable files. The BI plugin build preceded the BI gates. The release cache was populated from the pinned OpenCode archive and OpenAPI document after verifying their hashes.

The first browser attempt stopped at a Workflow checkpoint because redirecting `LOCALAPPDATA` for the AppContainer supervisor prevented the worker from starting. A focused worker probe reproduced that failure and passed with the normal Windows location. The runner now supplies that location only to the AppContainer supervisor and keeps a disposable location for the parent test processes. The existing isolation and Workflow assertions were retained.

The standalone install, upgrade, backup, Web, Excel, and bundled release gates are assigned to the tech lead. Local logs are in `.phase0/integ-106-gates/`.

## Release artifacts

The standard candidate is `dist/OEP-1.0.6-windows-x64.zip`. Its SHA-256 is `d53c2080b452739b690c5a718f2b02a41d7f0dd1696b85529894a9eab33bdbcd`. Both 1.0.6 determinism builds matched that hash. The candidate manifest identifies the colleague preview channel. Thirteen integrated runtime, migration, and Web files matched the source bytes in the candidate.

The BI Knowledge 1.5.0 package is `dist/plugins/BI-Knowledge.oepplugin`. Its SHA-256 is `1d0a9b10e0a4bc777147b9d934b788f8a0cf13ff17602fefa151dc14d106e2a0`.

## Gate results

All 25 assigned gate runs passed. The focused migration run passed all 25 tests. The versioned candidate also passed the standard determinism suite.

| Command | Seconds | Result |
| --- | ---: | --- |
| `npm run lint` | 2.5 | Passed |
| `npm run typecheck` | 9 | Passed |
| `npm test` | 115.3 | 154 passed |
| `npm run test:ingest` | 5.2 | 16 passed |
| `npm run test:knowledge` | 3.4 | 15 passed |
| `npm run test:e2e:knowledge` | 55.5 | 1 passed |
| `npm run test:telegram` | 46.8 | 8 passed |
| `npm run test:e2e:browser, run 1` | 365.5 | Passed, zero supervisor orphans |
| `npm run test:e2e:browser, run 2` | 355.7 | Passed, zero supervisor orphans |
| `npm run test:e2e:mcp` | 138.2 | Passed |
| `npm run test:compliance` | 0.8 | 2 passed |
| `npm run test:contract:native:isolation` | 46.3 | 5 passed |
| `npm run test:e2e:delegation` | 129.5 | 4 passed |
| `npm run test:e2e:external-helpers` | 132.9 | 12 passed |
| `npm run test:e2e:capabilities` | 386.7 | 11 passed |
| `npm run test:share-platform` | 34.7 | 2 passed |
| `npm run build:plugin:bi` | 1.8 | Passed |
| `npm run test:bi-extraction` | 19.8 | 4 passed |
| `npm run test:bi-ocr` | 39.9 | 3 passed |
| `npm run test:bi-parity` | 87.1 | 2 passed |
| `npm run test:e2e:bi-plugin` | 330.6 | 6 passed, optional owner-export fixture skipped |
| `npm run test:plugins` | 59 | 9 passed |
| `npm run build:release -- 1.0.6` | 27.5 | Passed |
| `npm run test:release:determinism` | 55.3 | 1 passed |
| `npm run scan` | 2.8 | Zero findings |
