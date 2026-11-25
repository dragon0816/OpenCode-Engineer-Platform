# Hook cache and intermittent test verification

Branch `fix/hook-cache-and-flakes` starts from `cdacc07`.

## Reference transaction

The prepared hook ran one Git subprocess per tracked path whenever a local branch ref was created or updated. Several commits can point at the same tree, so the file reads and detection work were repeated even when the input was identical.

The hook now resolves the original commit tree with Git object replacements disabled. A successful full scan records an authenticated receipt in the common Git directory. The receipt identity contains the tree OID, the scanner file's SHA-256, and a rules fingerprint that includes the Node version and the current runtime scan values. The fingerprint uses a repository-local key and retains no runtime values. Invalid or unreadable receipts cause a full scan. A caller with control of the repository's hook code and Git metadata is already inside the local hook trust boundary. Working-tree, staged and merge-check scans still run in full.

The real-Git fixtures cover cache reuse by a different commit in a linked worktree, invalidation by tree, scanner and runtime rule changes, rejection of a copied receipt for a dirty tree, and the existing staged, merge and fast-forward canaries. Reviewed hook snapshots include the receipt helper when present in the source commit.

The 1,121-file base tree was used for the before and after measurements. The runs overlapped other verification jobs. Load varied between measurement groups.

| Reference scan | Wall time |
| --- | ---: |
| Original scanner, three full scans | 67.84 s, 71.94 s, 67.31 s |
| Revised hook, first scan | 115.48 s |
| Revised hook, five receipt hits | 0.58 s, 0.39 s, 0.78 s, 0.52 s, 0.81 s |

The five hits inspected zero files. In a back-to-back replay against the same base tree during BI verification, the original hook took 46.55 seconds and the revised hook took 0.20 seconds with a receipt.

## Browser model restart

The deferred restart scenario held a live synthetic Gateway request while Chromium saved model settings, observed an automatic recheck, left the settings view, waited for rechecks to stop, reloaded, and issued a manual recheck. Those UI operations consumed part of the Gateway relay's 35-second request deadline.

The fixture now waits for durable acceptance while the existing model seat is held. It releases the seat after the reload and manual deferral checks. It observes routing to the original alias and a restart rejection while the real Gateway request is in flight. The fixture then releases the reply, checks that the same run is verified before closing the old runtime, and retains the browser checks after startup.

With a 38-second scheduling delay at the manual recheck, the original relay returned 502 after 35.23 seconds. OpenCode's next request succeeded after another 11.66 seconds, and the scenario passed. With the delay on the revised fixture, both Gateway calls completed successfully at the first attempt. The Gateway calls took 2.12 and 1.77 seconds.

A 112-second scheduling delay in the original fixture reproduced the exact post-restart condition timeout. The Gateway audit recorded two upstream deadlines at 35.27 and 35.01 seconds. The run audit recorded cancellation at 112.29 seconds after the turn limit was reached. The new adapter returned the cancelled run. The revised fixture also passed with the same 112-second delay. Each original and fallback turn completed on its first Gateway request, in approximately one second.

## BI schema import

Export selection, workspace creation and manual import projected the same schema definitions in separate isolated Python workers. Each launch staged Python and the verified plugin, then started the AppContainer worker. The browser's 12-second check covered the full manual operation. A controlled 13-second delay before the third launch of the same schema input reproduced the original status timeout at the manual import line.

The adapter retains one successful projection for the active page grant, keyed by the SHA-256 of the exact schema worker input. Each selection rereads the repository, and changed content goes through the isolated worker. The browser fixture checks that each import starts, completes, calls the picker with the intended directory, and renders the exact schema count or validation error. The fixture temporarily removes one type from the same schema file and checks that the import count changes from two to one. The later locale checks wait for each picker action to settle before using the existing schema options or starting another action.

With the same scoped delay probe on the revised fixture, the Chromium scenario passed. The unchanged manual imports took 126 and 121 ms, and the changed schema took 4.55 seconds on an isolated worker launch.

## Telegram delegation

The previous 35-second notice wait included the bots' poll cycles, cold OpenCode Main and specialist locations, and outbound notice delivery. The test now waits for both bots to enter `getUpdates` after initial startup and restart. It waits for the Main and specialist requests at the synthetic Gateway and observes actual sends from the synthetic Telegram API. Diagnostics use elapsed time from test start.

The loaded measurement queued both updates after poll readiness. The next poll saw both about 1.01 seconds later. The Main reached the Gateway 10.80 seconds after enqueue, the specialist reached it 7.07 seconds later, and the completion notice arrived 2.14 seconds after that. A preliminary eight-second Main budget failed under load even though both polls had run. The phase budgets are six seconds for both bots to poll, 15 seconds from enqueue to the Main Gateway request, 14 seconds from there to the specialist request, and eight seconds for each expected delivery.

Concurrent Web delegation runs also spent startup time polling the parent state and child detail endpoints. Those endpoints reconcile OpenCode messages through Windows listener and peer checks. The fixture now observes the durable run and receipt rows during the wait, then checks the same HTTP state and results once each is ready. It reports a terminal parent failure directly and keeps the existing Web deadlines.

| Telegram phase | Observed across the latest three loaded runs | Fixture deadline |
| --- | ---: | ---: |
| Runtime ready from test start | 4.59–4.75 s | Runtime startup settings |
| Both bots polling after adapter start | 0.77–0.79 s | 6 s |
| Queued update observed by the bots | 1.01 s | Included in the Main phase |
| Enqueue to Main Gateway request | 8.17–10.56 s | 15 s |
| Main to specialist Gateway request | 5.03–6.82 s | 14 s |
| Specialist request to delivery | 1.98–3.22 s | 8 s |
| Both bots polling after adapter restart | 0.49–0.76 s | 6 s |

## Verification environment

Windows x64 with Node 24.14.1, the verification Python virtual environment, pinned Phase 0 assets and source, and a fresh data directory under normal Windows TEMP for each command. The test runner cleared inherited OEP settings and selected `OEP_PYTHON` only for test processes. Gateway, Telegram, plugin sources and external helpers used the synthetic fixtures. The BI package was built before the BI gate. Per-run logs are under the worktree's ignored `.phase0` directory.

## Gate results

| Gate | Result |
| --- | --- |
| `lint` | Passed in 4.94 s |
| `typecheck` | Passed in 17.13 s |
| `npm test` | 155 passed in 78.07 s on the final code |
| `test:telegram` | 8 passed in 54.02 s |
| `build:release` | Passed in 29.18 s, including its archive scan |
| `scan` | 1,123 files and zero findings in 2.53 s |
| Phase 0 and merge-check contracts | 23 passed in 19.08 s |

### Initial repeated runs

The first browser run group executed five commands consecutively in Edge while the worktree also ran BI, delegation and focused probes. Four stopped in earlier browser scenarios. The fifth reached the model restart scenario and completed both browser suites.

| Browser run | Wall time | Result |
| --- | ---: | --- |
| 1 | 111.88 s | DevTools evaluation deadline in the turn-limit scenario |
| 2 | 473.59 s | DevTools keyboard deadline in the external-helper scenario |
| 3 | 194.26 s | DevTools evaluation deadline in workbook revision |
| 4 | 511.46 s | DevTools keyboard deadline in the external-helper scenario |
| 5 | 509.47 s | Passed |

The first BI run group took 431.92, 475.01 and 483.32 seconds. The first run exposed an invalid filename in the added changed-schema fixture. The next two reached all four manual import checks and timed out later at the English source-folder status. The fixture now waits for each source picker call to start and finish. The scoped worker-delay replay passed that full Chromium scenario with the revised synchronization.

The three delegation runs after switching the Web fixture to durable progress took 192.56, 180.80 and 210.53 seconds. The Telegram scenario passed in each. The second run passed all four cases. The first failed an SSE broker assertion and the third reached the separate 120-second deadline in the paired Web case.

### Final browser repeats

The five consecutive Chrome runs used separate profiles and data roots. Runs 2 and 3 overlapped the two additional parallel browser runs. Runs 4 and 5 overlapped BI verification.

| Workload | Wall times | Result |
| --- | --- | --- |
| Five consecutive `test:e2e:browser` runs | 374.20 s, 380.97 s, 343.13 s, 336.51 s, 321.54 s | 5 passed |
| Two additional `test:e2e:browser` runs under parallel load | 385.34 s, 339.19 s | 2 passed |

### Final BI repeats

`build:plugin:bi` passed before the three Chrome runs. Each `test:e2e:bi-plugin` command passed all six synthetic cases and skipped the owner-export case.

| Run | Wall time | Manual imports of unchanged schema | Changed schema |
| --- | ---: | ---: | ---: |
| 1 | 322.32 s | 117 and 120 ms | 3.13 s |
| 2 | 328.62 s | 107 and 121 ms | 3.19 s |
| 3 | 332.61 s | 107 and 110 ms | 3.72 s |

### Final delegation repeats

Three full `test:e2e:delegation` runs passed all four cases. The first overlapped other suites. The last two ran after the browser and BI suites finished.

| Run | Wall time | Enqueue to Main Gateway request | Main to specialist request | Specialist request to delivery |
| --- | ---: | ---: | ---: | ---: |
| Loaded | 180.80 s | 8.47 s | 6.82 s | 1.98 s |
| Separate run 1 | 101.53 s | 5.43 s | 2.47 s | 1.39 s |
| Separate run 2 | 94.61 s | 5.54 s | 2.60 s | 1.30 s |
