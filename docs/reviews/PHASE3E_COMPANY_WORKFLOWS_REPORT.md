# Phase 3E company Workflows

This is the verification record for the original Phase 3E branch. For the port to the 1.0.11 baseline, use the [current live test runbook](../design/COMPANY_WORKFLOWS_LIVE_TEST.md).

Branch `phase-3e/aep-company-workflows` merges the requested baseline `0c6b561` and uses Web schema v18. The schema reconciliation and rollback assertions come from that baseline.

## Installed AEP mapping

| Installed definition and stages | OEP implementation |
| --- | --- |
| `engineering/sde-weekly-report@1.0.0`. GitHub Projects, scratch-sheet read, report plan, Excel apply, Outlook draft | Same identity. GitHub Projects v2 and issue comments are the primary source. The week defaults to the current ISO week. `dry_run` defaults to true and `draft_mail` to false. Workbook and draft use different owner checkpoints and connector operations. |
| `engineering/sde-weekly-report-v2@1.0.0`. Repository Issues and report files | Same identity with required `week` and `github_repo`. A controlled GitHub connector loads the issue data. An approved run publishes XLSX and Markdown through Workflow downloads. |
| `engineering__release-package-preview__1.0.0` and `engineering__release-package-prepare__1.0.0` | `engineering/release-package-preview@1.0.0` plans from an existing checkout. `engineering/release-package-prepare@1.0.0` resolves versions and prepares a fresh isolated checkout after approval. Its dry run leaves the Git checkout and file system unchanged. |
| `engineering__release-package-apply-isolated__1.0.0` | `engineering/release-package-apply-isolated@1.0.0` applies files to a marked disposable checkout under the allowed root, then records the branch, changed files, and fingerprint. |
| `engineering__release-package-commit__1.0.0` and `engineering__release-package-push__1.0.0` | `engineering/release-package-commit@1.0.0` checks the branch, package hashes, and expected Git changes before creating a commit. `engineering/release-package-push@1.0.0` verifies the recorded commit and destination before its separate, non-force push. |
| `engineering/sales-to-chipset@1.0.0` and preview | Same general and preview identities. Preview reads owner-configured workbooks and rules and reports row counts, source diffs, and warnings. Approved apply keeps a backup and publishes the updated staging workbook and its source baseline. |

The fixed built-in definitions use the existing typed forms, installation approval, and durable Workflow checkpoints. OEP permits these connector operations only in the matching fixed graphs. Reimport replaces only the exact earlier weekly and sales drafts, preserves settings and run history, and requires a new installation approval. The previous combined release definition can remain in prior candidate data for its history.

## Connectors and verification

| Connector | Verification |
| --- | --- |
| GitHub Projects and repository Issues | Fake GraphQL and REST responses cover project pagination, field mapping, comment pagination, time-window filtering, issue allowlisting, and exclusion of pull requests from v2. The Windows User-scope secret reader supplies the configured credential. [GitHub Projects API](https://docs.github.com/en/issues/planning-and-tracking-with-projects/automating-your-project/using-the-api-to-manage-projects) |
| Jira and owner-managed HTTPS | Fake Jira and HTTPS transports cover paging, source normalization, configured destination pinning, conflict propagation, and the idempotency header. |
| Git and isolated release files | A fake Git transport and real synthetic directories exercise all five definitions. The tests verify a read-only plan, stale inbox rejection, path scoping, exact package files, commit rejection after an unrelated edit, and the exact non-force push refspec. |
| Excel, Outlook and v2 artifacts | Fake effects exercise workbook and Outlook decisions independently. The sales fixture reads an XLSX through the configured Office connector boundary. The original reports a scratch sheet and optional draft, and v2 offers both artifacts through the Workflow file API. The Office worker passed PowerShell parser validation. |

The [live test runbook](../design/COMPANY_WORKFLOWS_LIVE_TEST.md) lists the owner settings and sequence. The tests use temporary data directories and process-scoped Python configuration. Browser, capability, and plugin tests use their built-in temporary sandbox ACLs. The installed OEP and its owner data are outside verification.

## Gates

| Gate | Observed result |
| --- | --- |
| `lint` | Passed. |
| `typecheck` | Passed. |
| `npm test` | Passed 140 of 140. |
| `test:e2e:browser` | Failed. The first run and an isolated copy of baseline `0c6b561` both stopped at the synthetic delegation card check after the gateway rejected the tool completion. Later candidate runs stopped at the legacy synthetic workbook tool completion. |
| `test:e2e:capabilities` | Passed all 12 cases in the unfiltered serial rerun using the same test files. The default npm-script runs passed 11 of 12 and timed out in the legacy chat Workflow case. That case also passed in isolation on both the candidate and baseline. |
| `test:telegram` | Passed 8 of 8. |
| `test:plugins` | Passed 9 of 9, including the real temporary sandbox paths used by its synthetic workers. |
| `test:compliance` | Passed 2 of 2. |
| `build:release` | Passed, including the archive scan. |
| `test:release:determinism` | Passed. The two archives matched. |
| `scan` | Passed with zero hits. |

The focused company Chromium and Telegram scenarios passed 2 of 2. The four connector contracts passed as part of `npm test`. A disposable database also covered upgrading the previous company import and reimporting it. The expanded company E2E scenario uses a 180-second outer test budget to exercise the five release stages and multiple weekly decisions. The per-step readiness checks still use their 15–20 second limits.

The release ZIP SHA-256 is `98e85caddd96e91e13fd1e9d9f80c5e9e5bcd6a98093b94ec0ba0f0965b75605`. Logs are in `.phase0/company-gates/parity/` in this worktree.

## Remaining

The owner needs to validate GitHub board field names and workbook keys, the sales map, Git credentials and remote branch policy, and Excel and Outlook COM behavior using the disposable live test profiles. A partial Office or release operation requires inspection of its recorded effects before retrying.
