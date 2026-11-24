# Resizable details panel

The desktop splitter between the work area and the details panel applies to workflow JSON, run parameters, and file previews. The panel defaults to 330 px, has a 280 px minimum, and reserves 360 px for the center at the desktop breakpoint. Double-click resets the width. Left and Right move the boundary in 24 px steps. Home sets the panel to its minimum and End sets it to its current maximum.

The browser saves the chosen width in `localStorage`. A narrower window clamps the displayed width and the wider window restores the saved choice. At 900 px and below, the panel uses the existing full-screen drawer layout. Focus moves into the drawer when the desktop splitter had focus during the transition. The splitter uses the app’s light and dark theme colors and has English and Traditional Chinese labels.

## Chromium coverage

The browser suite exercises live CDP mouse dragging in both directions, clamps at both ends and at the 901 px desktop edge, uses the keyboard controls, and resets with a double-click. It reopens the panel after a marker-verified reload and checks the saved width. It also checks both labels, splitter visibility, and horizontal overflow at 390, 768, and 1440 px with the panel open. Separate Chromium smoke checks exercised simulated touch and pen drags and checked the grip’s hover and keyboard focus in light and dark mode.

## Release archive

The five updated Web files match their entries in `OEP-1.0.1-windows-x64.zip` byte for byte. Its SHA-256 is `7ee7f57ec96a0bb158474a7a2843fc6c0b6bfddff88700bdf2a90b66c5d55415`.

## Verification environment

Verification ran on Windows x64 with Node 24.14.1, npm 11.11.0, and Python 3.12.7. Setup ran `npm ci`, copied the pinned `.phase0/assets` and `.phase0/source`, and enabled the Phase 0 hooks for this worktree. Every gate received a fresh temporary `OEP_DATA_DIR`. Test processes used the verification Python venv and synthetic providers. The unit suite ran with four logical processors. Logs are in `.phase0/ux-resizable-side-panel-gates/`.

## Gate results

| Command | Result |
| --- | --- |
| `npm run lint` | Passed. Checked 462 source and configuration files. |
| `npm run typecheck` | Passed. |
| `npm test` | Passed. 136 tests. |
| `npm run test:e2e:browser` (two final runs) | Both passed the splitter assertions and the workbook fixture. Both suites later timed out waiting for the synthetic delegation cards. The supervisors reported zero orphans. |
| `npm run test:e2e:capabilities` | Passed. 10 tests. |
| `npm run build:release -- 1.0.1` | Passed, including the archive scan. |
| `npm run scan` | Passed. Zero hits. |

In both final runs, the adapter recorded a failed delegation turn with HTTP 422 `invalid-completion` before the card assertion timed out. The isolated delegation scenario passed on both `37b092e` and the candidate when run with the full suite’s saved model and turn limits. An earlier full run stopped at the synthetic workbook's completed tool card after a separate relay rejection. The full browser suite on `37b092e` reproduced the workbook failure.
