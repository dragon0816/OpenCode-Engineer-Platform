# Browser relay 422 flake

Branch `fix/browser-relay-422-flake`, based on `3cfe219`. Verification ran on Windows x64 with Node 24.14.1, npm 11.11.0, verification Python 3.12.7, and OpenCode 2.3.2.

## Root cause and reproduction

OpenCode starts its MCP connections asynchronously for each location. The tool registry gives a pending connection up to two seconds from the start of its attempt and then builds the model request from the tools it has discovered. OEP could submit a turn while its built-in `oep` broker was still starting in that session's model-work directory. When discovery finished after the grace period, OpenCode sent a valid model request without the broker tools. The synthetic model still emitted the scripted tool call, and the relay correctly rejected a call absent from the request's authorized tool list. [OpenCode startup grace](https://raw.githubusercontent.com/anomalyco/opencode/c0ad18b402eb2827fc1ee71c171b1177b3fc02d1/packages/core/src/mcp/index.ts) · [OpenCode tool registry refresh](https://raw.githubusercontent.com/anomalyco/opencode/c0ad18b402eb2827fc1ee71c171b1177b3fc02d1/packages/core/src/tool/mcp.ts)

- In a baseline Chromium run overlapping another browser run and the capabilities suite, the workbook's request offered only `skill`. OpenCode logged 2.318 seconds between location boot and broker connection. The relay received HTTP 200 from the synthetic model and returned 422 `invalid-completion` after 5 ms. The workbook reported `matched:false` and `toolEvents:false`, then Chromium timed out waiting for the completed tool card.
- To control the ordering, add a temporary 2,800 ms delay before the `tools/list` response in `apps/adapter/src/opencode/loopback-mcp.ts`. Run `npm run test:e2e:browser` and the `the paired Web adapter delivers` case in `tests/e2e/delegation.test.ts` with separate temporary data roots. A synthetic-only diagnostic at the relay's authorization catch recorded the rejection reason and the advertised tool names. The baseline workbook again offered only `skill` and returned 422. The paired Web delegation scenario showed the same tool list and relay status before timing out on the first three delegation records.
- With readiness enabled and the same delay, the focused Chromium attachment run verified all three fixtures, observed the workbook tool completion, and matched the downloaded workbook against the oracle. The focused paired Web delegation run verified the parent and found the three durable delegation records. The instrumentation and artificial delay were removed before the full gates.

## Changes

- Before submitting a managed turn, the adapter checks the built-in broker at that specific OpenCode location. It waits while the broker is unlisted or pending, admits the turn after it connects, and fails before admission on a terminal broker state. Location validation, the active turn signal, and the existing bounded polling helper govern the readiness check. The relay continues to enforce the advertised tool list and per-turn tickets. A contract test covers discovery through unlisted, pending, and connected states, plus a disabled broker.
- An early loaded browser run reached the five-second turn deadline before its scripted tool call could exercise the zero-tool cap. The browser test now saves and reloads each limit with the other at its default, then asserts the original cancellation message. The time-limit case uses five seconds. The synthetic slow turn now waits for cancellation, so the elapsed-time and cancel-button assertions have a stable pending turn to observe.
- A loaded workbook revision completed both Gateway calls, but a ten-second DevTools evaluation deadline interrupted the artifact check during export. Readiness evaluations now share the condition's existing deadline. Direct DevTools commands retain their own ten-second deadline.
- The agent-workbench fixture waits for the Telegram recheck button to be enabled before sending Escape. The dialog shows its success message before the asynchronous account reload completes, and Escape is suppressed while that reload is in progress.
- The capabilities test polled `/state` while the Workflow's Python runtime was staging. Each active state read made four guarded OpenCode calls. In a focused probe with polling, chat worker staging reached 33.26 seconds before cancellation. Waiting for session refresh events reduced state reads from 41 in the failing run to 23 across the passing case. Chat worker staging completed in 3.76 seconds. The case kept its original 38-second wait and its state and transcript assertions.
- The subscription contract made 119 process launches on its serial path. Forty launches ran only version, status, or logout in a second Node process under the synthetic supervisor. Those commands now emit the same receipts from the supervisor, which checks the expected binary pin and exact arguments. The seven interactive CLI children use their own pipes and exercise callback, device approval, private stdin, failure, timeout, and cancellation.

## Subscription measurements

| Workload | Baseline | Fixed |
| --- | ---: | ---: |
| Instrumented process launches | 119 (72 supervisors, 47 CLI children) | 79 (72 supervisors, 7 CLI children) |
| Focused pair sharing six logical CPUs with five busy workers | 31.90 s | 26.46 s |
| Focused pair sharing six logical CPUs with six busy workers | Hit the 35 s limit | Hit the 35 s limit |

The five-worker pair completed both contracts. A six-worker saturation probe exceeded the test deadline in both variants, including a slower cleanup after cancellation. The requested workload for the repeated full test gates used the capabilities suite as concurrent load. The subscription contract used its 35-second deadline for both variants.

## Gate results

Setup used `npm ci`, the pinned `.phase0/assets` and `.phase0/source` copied from the main checkout, and `node scripts/phase0/install-hooks.mjs`. The linked worktree inherited a hook snapshot outside its Git directory. Setting its worktree-local hook path to `.githooks` let the installer activate the repository hooks. Each gate had a fresh temporary `OEP_DATA_DIR`. Test children used the verification venv first on `PATH` and selected it with process-local `OEP_PYTHON`. The release cache came from the verified Phase 0 assets. Tests used synthetic services and disposable sandboxes.

| Loaded `npm test` run | Suite elapsed | Result | Subscription contract |
| --- | ---: | --- | ---: |
| 1 | 99.11 s | 137/137 passed | 25.35 s |
| 2 | 81.59 s | 137/137 passed | 28.50 s |
| 3 | 75.26 s | 137/137 passed | 24.41 s |

All three unit runs overlapped the capabilities suite and at least one browser suite. Browser wall times and first failures from the earlier verification are recorded below.

| Browser trial | Elapsed | Result |
| --- | ---: | --- |
| First ordered run | 362.88 s | Core workbook and delegation passed. Timed out waiting for the busy turn in the later model-settings scenario. The model-settings scenario passed when run independently. |
| Second ordered run | 167.45 s | Workbook passed. An image DevTools command and the slow-turn elapsed-label assertion timed out. |
| Third ordered run | 379.54 s | Passed while the capabilities suite was active. |
| Fourth ordered run | 193.18 s | Workbook passed. The later Telegram dialog close and focus assertion timed out after Escape was sent at the success message, which appears before recheck completes. |
| Fifth ordered run | 307.21 s | Passed while the final capabilities suite was active. |
| First loaded run | 193.63 s | Workbook passed. A DevTools evaluation interrupted the revised workbook's artifact check after both Gateway calls returned 200. |
| Second loaded run | 385.59 s | Passed while the capabilities suite was active. |

| Additional gate | Result |
| --- | --- |
| `npm run lint` | Passed in 1.98 s |
| `npm run typecheck` | Passed in 10.20 s |
| `npm run test:e2e:delegation` | 4/4 passed in 128.41 s |
| `npm run test:e2e:capabilities` | 10/10 passed in 407.57 s with browser verification active in a separate data root. The Workflow case completed in 47.30 s. |
| `npm run build:release` | Passed in 20.06 s |
| `npm run scan` | Passed with zero findings |

### Final browser confirmation

Five consecutive `npm run test:e2e:browser` commands passed at `3ef718f`. Each began after the previous command exited, with a fresh data root and without concurrent verification suites from this worktree. Earlier browser verification recorded three successful runs while the capabilities suite was active in a separate data root.

| Run | Suite elapsed | Initial workbook case | Result |
| --- | ---: | ---: | --- |
| 1 | 298.82 s | 8.82 s | Passed |
| 2 | 304.08 s | 8.89 s | Passed |
| 3 | 306.30 s | 8.35 s | Passed |
| 4 | 328.86 s | 9.50 s | Passed |
| 5 | 273.83 s | 8.16 s | Passed |

The original workbook and its revision produced two verified artifacts in each run. All 20 Gateway calls for those workbook turns returned HTTP 200. The browser exercised the delegation cards, result downloads, cancellation, and reload in each full pass. Local gate logs are under `.phase0/relay-flake` in the verification worktree.
