# OEP 1.0.7 integration verification

Integration started at `48b52d2` on `integ/wave-107`, with the hook and flake fixes, portable knowledge export and sharing, and BI AI assistance merged. The merged domain assignment retains its classification field.

## Root causes and fixes

- **Knowledge review** (`0b9a1a6`). The first integration run failed at the BI approval check after completing the Wiki approval. The card decision disables its action while the request is pending and keeps it disabled once the card is accepted. The fixture read that single disabled state immediately after Apply, then clicked Approve while it was still disabled. It now waits for Approve to become enabled while Apply remains disabled. The same scenario still verifies approval, publication, citation retrieval, and rollback.
- **Side panel resizing** (`8e30235`). The DevTools drag supplied the pressed-button mask as `buttons: 1` and left the event’s `button` field at its default of `none`. Blink can release mouse capture on that move. A focused Edge run recorded `gotpointercapture` and `lostpointercapture` before the move reached the document. The panel stayed at 330 px and the fixture timed out waiting for 426 px. Sending `button: 'left'` with the same pressed-button mask passed 40 repeated drag and double-click reset cycles in Edge. The full test retains its exact width, keyboard, viewport, and reload persistence assertions. [DevTools Input protocol](https://chromedevtools.github.io/devtools-protocol/tot/Input/#method-dispatchMouseEvent), [Blink mouse-move handler](https://chromium.googlesource.com/chromium/src/+/4849af4790babb032dcd87718f41782272004559/third_party/blink/renderer/core/input/event_handler.cc#881)
- **Portable BI provenance** (`a5bda63`). The export assertion carried forward 1.5.0 from the portable knowledge branch, while the integration built and installed 1.6.0. The export now checks provenance against the installed version after explicitly checking the upgrade to 1.6.0. The original conversion scenario still builds 1.2.3 from Git and checks the restored workspace. The AI assistance scenario builds the actual 1.5.0 package from `cdacc07`, verifies the 1.6.0 upgrade, and compares the saved draft and pending review across it.

## Verification environment

Windows x64, Node 24.14.1, npm 11.11.0, and Python 3.12.7. The documented `/tmp/oep-gates.sh` ran the npm scripts with a fresh `OEP_DATA_DIR` under normal Windows TEMP for each command, the verification venv first on PATH, and its Python interpreter selected by `OEP_PYTHON`. The wrapper supplied a process environment without inherited OEP settings. Chromium selected Edge 158.0.4370.33 through the repository’s default path. The BI package build ran before the BI gates. The tests used synthetic services and fixtures.

## BI source action timing

The initial 435-second BI run timed out waiting for the Traditional Chinese workspace creation message. In the 452-second repeat, the English picker reached the broker and its control stayed disabled past the 12-second Chromium readiness window. The picker had returned and the application was still processing the selected export. Folder selection and workspace creation both await isolated Python work. A successful trace recorded the create action starting, returning HTTP 200 in 5.2 seconds, and reporting the expected workspace name.

Commit `d50f3c0` checks that clicking the enabled create control starts the action, then waits for idle before asserting the localized result. It uses the same completion check after each English keyboard picker invocation. The next full run passed in 434 seconds. The 404-second repeat reached the still-short wait in the first Chinese folder selection. Commit `7959a07` applies the same start-and-settle checks to the two Chinese folder selections and aligns schema import's completion wait with the suite's existing 60-second budget for worker-backed actions. The picker counts, selected paths, localized results and schema contents are all asserted. General Chromium readiness remains 12 seconds.

A focused Edge replay delayed the first Chinese folder selection, unnamed workspace creation, and first English folder selection requests by 13 seconds each. It verified that all three delays fired and passed the full document publishing and citation scenario in 151 seconds.

## Gate results

| Gate | Result | Time | Detail |
| --- | --- | ---: | --- |
| `lint` | Passed | 3 s |  |
| `typecheck` | Passed | 9 s |  |
| `npm test` | Passed | 81 s | 158 cases passed |
| `test:ingest` | Passed | 5 s | 16 cases passed |
| `test:telegram` | Passed | 45 s | 8 cases passed |
| `test:knowledge` | Passed | 3 s | 18 cases passed |
| `test:e2e:knowledge` | Passed | 56 s | 2 cases passed |
| `test:e2e:browser` (run 1) | Passed | 307 s | zero orphaned runtime processes |
| `test:e2e:browser` (run 2) | Passed | 310 s | zero orphaned runtime processes |
| `test:e2e:mcp` | Passed | 122 s |  |
| `test:compliance` | Passed | 1 s | 2 cases passed |
| `test:contract:native:isolation` | Passed | 41 s | 5 cases passed |
| `test:e2e:delegation` | Passed | 94 s | 4 cases passed |
| `test:e2e:external-helpers` | Passed | 117 s | 12 cases passed |
| `test:e2e:capabilities` | Passed | 461 s | 11 case passed |
| `test:share-platform` | Passed | 47 s | 2 cases passed |
| `build:plugin:bi` | Passed | 2 s | BI Knowledge 1.6.0 |
| `test:bi-extraction` | Passed | 21 s | 4 cases passed |
| `test:bi-ocr` | Passed | 52 s | 3 cases passed |
| `test:bi-parity` | Passed | 93 s | 2 cases passed |
| `test:e2e:bi-plugin` (run 1) | Passed | 405 s | 7 cases passed, 1 skipped |
| `test:e2e:bi-plugin` (run 2) | Passed | 416 s | 7 cases passed, 1 skipped |
| `test:plugins` | Passed | 74 s | 9 cases passed |
| `build:release` | Passed | 27 s |  |
| `test:release:determinism` | Passed | 63 s | 1 case passed |
| `scan` | Passed | 2 s | zero findings |

The final fixture commit changed only `tests/e2e/bi-plugin.test.ts`. Lint, typecheck, BI parity, both full BI plugin runs, and the scan were repeated after that commit. The opt-in owner-data case was skipped on each full BI invocation. The intermediate recheck logs are under `.phase0/integ-107-final-gates/`. Per-gate logs for the results above are under `.phase0/integ-107-standard/` and `.phase0/integ-107-finalized/`.
