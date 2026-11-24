# OEP 1.0.1-preview verification

The release candidate is on `release/1.0.1-preview`, based on `0c6b561`. The package source is `0305b6c6f72cb987158ca9c9af0abce40e4968a9`.

## Candidate

- Both ZIP variants use numeric version `1.0.1` for upgrade ordering and the `colleague-preview` channel for preview defaults and the version label. The builder applies the channel to numeric `1.0.x` versions.
- The ZIPs contain both colleague guides, the 1.0.1 release notes and BI Knowledge 1.2.2. The plugin declares compatibility through OEP 1.0.1 and uses a new patch version so existing 1.2.1 installations can update through the file picker. The archive test checks the exact documentation bytes and verifies that every relative guide and release-note link resolves inside the ZIP. The 1.0.0 notes remain in the repository as release history.
- The guides describe first-run Gateway setup for HTTP and HTTPS. Workflows are available by default. Share Platform, external coding agents and self-growth default to off. An existing preview selection takes precedence over these defaults. Business-card reviews follow the Workflows switch in the Review page and the adapter.
- The plugin permissions dialog states the five-minute validity window in English and Traditional Chinese. An expired preview shows an alert next to the controls and focuses the file picker action. Chromium advances the adapter clock, checks the alert and disabled confirmation, selects the same fixture again and completes installation after renewed consent.

## Release artifacts

| File | SHA-256 |
| --- | --- |
| `dist/OEP-1.0.1-windows-x64.zip` | `f20e406be15b7c290362f3b6fb06eeee15fc2cf70af824ae9c949458a9e7b6bb` |
| `dist/OEP-1.0.1-windows-x64-bundled.zip` | `366f2a39c4327e779785555e4d84c64a50e248cca5ed20afac94a4da9072ffe8` |
| `dist/plugins/BI-Knowledge.oepplugin` | `a9c9521f06268e11a6917e17cefa7ed2a5d79071c86401e9c2f8dd82e1341c37` |

## Verification environment

Windows x64 with Node 24.14.1 and npm 11.11.0. Setup used `npm ci`, copied the pinned Phase 0 assets and source, and enabled the repository hooks for the release worktree. Every gate used a fresh temporary OEP data directory. Test processes used verification Python 3.12.7 on `PATH` and through `OEP_PYTHON`. The tests used synthetic services and fixtures, with ACL operations scoped to temporary test sandboxes.

## Verification results

Command logs are in `.phase0/release-1.0.1-gates/` in the release worktree.

| Gate | Result |
| --- | --- |
| `npm run lint` | Passed. |
| `npm run typecheck` | Passed. |
| `npm test` | 136 passed, 0 failed or skipped. |
| `npm run test:e2e:browser` | Passed on the isolated rerun in 314.7 seconds with zero supervisor orphans. |
| `npm run test:plugins` | 9 passed, including the Chromium install and worker cases. |
| `npm run test:e2e:capabilities` | 9 passed, 1 failed. The colleague-mode Chromium case ran the bundled business-card and NCC workflows with typed forms, checkpoints, and review. The existing Workflow chat case timed out. |
| `npm run test:compliance` | 2 passed. |
| `npm run build:release -- 1.0.1` | Passed, including the archive scan. |
| `npm run build:release -- 1.0.1 --bundled` | Passed, including the archive scan. |
| `npm run test:release:determinism`, standard | Passed at `OEP_TEST_RELEASE_VERSION=1.0.1`. Both ZIPs matched the candidate file SHA-256. |
| `npm run test:release:determinism`, bundled | Passed with `OEP_TEST_BUNDLED=1` and version 1.0.1. Both ZIPs matched the candidate file SHA-256. |
| `npm run scan` | Passed with zero hits. |

The focused colleague Chromium case passed with Workflows as the only checked default. It also verified the three other switches, saved settings across the Gateway restart, and an explicit Workflow opt-out after reload.

The first `npm test` run used the host's default parallelism and encountered Windows subprocess timeouts. The full suite passed when the test process was restricted to four processors.

The first browser run checked Capabilities tabs after opening Review. The test now checks those tabs while Capabilities is open. Subsequent attempts encountered the existing workbook and delegation fixture failures before the successful isolated run.

The Workflow chat test timed out in the full capability suite and in a focused candidate rerun. A fresh local snapshot of `0c6b561` had the same timeout in the focused case. Both databases showed successful owner previews and execution, the expected owner cancellation, and a chat-triggered run cancelled during teardown before its first logged step. Original assertions and timeouts were retained.

The initial determinism checks found the BI Knowledge 1.2.1 compatibility ceiling at OEP 1.0.0. A temporary registry smoke test installed 1.2.1 under OEP 1.0.0, then updated from the candidate's 1.2.2 artifact under OEP 1.0.1. The new version was compatible and retained 1.2.1 as the previous version.

The tech lead owns the install, upgrade, backup, web, Excel and bundled installer gates.
