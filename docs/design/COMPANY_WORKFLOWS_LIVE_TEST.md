# Company Workflow live test

Use the candidate build with a separate OEP data directory on the company PC. The integrated 1.0.12 candidate uses Web schema 25 and Knowledge schema 6.

1. Open **Capabilities → Workflow → Add → Import AEP company Workflows** (**能力 → 工作流程 → 新增 → 匯入 AEP 公司工作流程**). The bundle adds two weekly reports, five release stages, two sales definitions, and the SDE weekly Skill.
2. Find the Workflow by name or ID under **Engineering**. Open its card, enter the local profile name under **Workflow settings**, and select **Save settings**.
3. Set the test inputs, select **Preview run**, and inspect the outputs in the run details. Select **Approve and install** for that definition, then **Run**. On write-enabled definitions choose **Apply after review** to receive the per-run approval form. Each release stage has its own definition and installation approval. The Preview stage is read-only.
4. Inspect **Run history** for effects and receipts. Download the weekly v2 report files from the completed run. Reimporting an exact earlier weekly or sales draft preserves its settings and history and requires a fresh installation approval.

## Owner settings

Create `company-workflows.json` in the candidate’s OEP data root. Each top-level key is a profile name that starts with a lowercase letter and contains only lowercase letters, digits, underscores, or hyphens. The keys inside it are literal dotted names such as `weekly.github`, `weekly.office`, `release.files`, and `chipset.office`. Select that profile in the Workflow settings. Keep profile files, workbooks, Git URLs, mapping rules, and outputs on the company PC. Connector credential fields contain Windows User-scope secret references. Store the actual Git credential in Windows Credential Manager or the Windows SSH agent used by Git.

A synthetic profile for the repository Issues report has this structure.

```json
{
  "weekly-test": {
    "weekly.github": {
      "credential": "OEP_COMPANY_WEEKLY_TEST",
      "repositories": ["example/synthetic-repository"]
    }
  }
}
```

### GitHub and weekly reports

| Setting | Enter on the company PC |
| --- | --- |
| `weekly.github.credential` | An `OEP_COMPANY_` credential name. Set a Windows User-scope environment variable with that name for OEP’s credential reader. Give it read access to the Project, linked repositories and comments, and the repository Issues used by v2. |
| `weekly.github.projectId` | The GraphQL node ID of the Projects v2 board. Required for the original report. |
| `weekly.github.repositories` | Allowlisted `owner/repository` identifiers. Required for v2. |
| `weekly.github.endpoint`, `weekly.github.graphqlEndpoint` | Optional HTTPS REST and GraphQL roots for the approved instance. Omit for GitHub.com. Include the enterprise API prefix in the REST root when applicable. |
| `weekly.github.offsetMinutes`, `weekly.github.fields` | Optional reporting time offset and board field names for `status`, `company`, `sales`, `account`, and `instruments`. The connector reads text, single-select, and user values. |
| `weekly.office.workbook`, `weekly.office.sheet`, `weekly.office.seedSheet`, `weekly.office.columns` | A disposable workbook, scratch sheet, optional seed sheet, and optional column aliases for `key`, `summary`, `company`, `status`, `assignee`, `sales`, and `comments`. For the GitHub source, match workbook keys by `owner/repository#number`. |
| `weekly.office.allowApply`, `weekly.office.output` | Enable workbook writing for the approved test and select the directory for the new workbook copy and receipt. |
| `weekly.office.recipients` | Optional draft recipients. Verify them before approving the draft. |
| `weekly.outlook.allowDraft`, `weekly.outlook.output` | Enable Outlook draft saving and select the directory for receipts and temporary chart files. Use a designated classic Outlook test profile. |

Put the marker file `oep-office-isolated.txt` with the text `OEP_OFFICE_ISOLATED_V1` in each writable Office directory. Use trusted workbook copies. Excel opens them with macros, link updates, and events disabled.

To use Jira for the original workflow, omit `weekly.github` and set `weekly.jira.endpoint`, `mode`, `jql`, and `credential`. Set `auth` for bearer or basic authentication. Optionally set `offsetMinutes` and `fields` for the Jira field IDs. A configured GitHub profile takes precedence.

### Release package

| Setting | Enter on the company PC |
| --- | --- |
| `release.files.previewCheckout` | Existing checkout with the approved base `release.yaml`. For Prepare, its clean checked-out commit must match the remote’s default branch tip. |
| `release.files.inbox` | Directory holding approved test plans, configurations, and overlays. |
| `release.files.assets` | Selected filenames under `test_plans`, `configurations`, and `overlays`. Use plain filenames. |
| `release.files.cmpOptions` | Approved CMP option values. Enter an exact configured value in the typed field. The Web form suggests these values. |
| `release.files.packages` | Entries keyed by chipset ID with package `name`, published `versions`, and optional `readinessVersion`. |
| `release.files.testcasePackage`, `release.files.testcaseVersions` | General testcase package name and published versions. |
| `release.files.include`, `release.files.os`, `release.files.python`, `release.files.arch` | Packaging include globs and optional platform overrides. |
| `release.files.allowedRoot`, `release.files.workRoot` | Approved disposable root and a work directory strictly inside it. The preview checkout and inbox go outside the disposable root. Required for the four write-enabled release definitions. |
| `release.files.repoUrl` | Approved test repository HTTPS or SSH URL. Configure the Git CLI’s authentication and commit identity outside OEP. Use the same URL in the Workflow and for both directions of the isolated checkout’s `origin`. |

Put the marker `oep-release-isolated.txt` with the text `OEP_RELEASE_ISOLATED_V1` in `allowedRoot`. Prepare creates `workRoot/<branch>` as a fresh checkout and marks it as isolated. To test Apply Isolated independently, provision an ordinary disposable clone at `workRoot/<branch>` on the derived branch and put `oep-release-checkout.txt` with the same text in its `.git` directory. Prepare and Apply Isolated return the checkout, changed files, branch, and fingerprint. Commit and Push take the four matching path and repository values plus the branch and respectively the fingerprint and commit. Use the receipt from the previous stage.

### Sales OI and chipset requirements

AEP Workflow 10 groups sales opportunity rows by mapped chipset and technology. The staging sheet includes the summed units, brands, manufacturers, and project references. The AEP writer publishes that staging sheet. Confirm that this matches the intended Sales OI report using a disposable input with a known result.

| Setting | Enter on the company PC |
| --- | --- |
| `chipset.office.sources` | List of source `workbook`, `sheet`, and optional `columns` mappings. Map `opp_id`, `project_name`, `brand`, `mfg`, `chipset_models`, `end_products`, `purpose`, `units`, `schedule`, `priority`, and `status` as needed. |
| `chipset.office.workbook`, `chipset.office.targetSheet`, `chipset.office.sheet`, `chipset.office.baselineSheet` | Target workbook, existing requirements sheet, staging sheet, and hidden snapshot sheet. Use distinct sheet names. The source and target may be different sheets of a single disposable workbook. |
| `chipset.office.columns` | Optional header aliases keyed by `chipset`, `technology`, `vendor`, `status`, `priority`, `units`, `schedule`, `dri`, `brands`, `manufacturers`, `projects`, and `match`. |
| `chipset.office.allowApply`, `chipset.office.backup`, `chipset.office.output` | Enable apply and select separate marked directories for the untouched backup and the published workbook with the updated staging sheet. |
| `company-workflows/<profile>.chipset-map.json` | Local conversion rules for `split`, `vendors`, `chipsetAliases`, `technology`, `brand`, `mfg`, `priority`, `status`, `dri`, and `output`. Start with the [synthetic map](../../config/company-workflows.synthetic-chipset-map.json) for the test workbook. |

### Optional HTTPS operations

The owner may configure `endpoint` and an optional `credential` under `weekly.issues`, `weekly.workbook`, `weekly.apply`, `weekly.mail`, `chipset.snapshot`, or `chipset.apply` to route those operations to a managed service. OEP sends JSON POSTs with `version` and `operation`. Replies are JSON, limited to 2 MiB. A writer receives its approved payload and a run-scoped `Idempotency-Key`. Return HTTP 409 on a stale revision and return the original receipt on an identical retry. Namespace the key by operation.

| Operation | Reply or effect |
| --- | --- |
| `weekly.issues` | Return `capped`, optional `offsetMinutes`, and `items` with keys, text fields and comments as ISO `created` and `body`. |
| `weekly.workbook` | Return `revision`, `sheet`, optional `seedSheet`, rows with `key` and `comments`, and optional `draftRecipients`. |
| `weekly.apply` | Apply reviewed rows to the designated scratch sheet. Return `applied`, `receipt`, and optional `workbook`. |
| `weekly.mail` | Save the approved HTML and inline chart draft. Return `applied` and `receipt`. |
| `chipset.snapshot` | Return `revision`, `targetSheet`, `sheet`, `capped`, source `rows`, optional `previous` baseline, and tracked `existing` entries. |
| `chipset.apply` | Back up the target and update the staging copy and source snapshot. Return `applied`, `receipt`, and optional `workbook`. |

## Live test order

1. **Release preview.** Use `engineering/release-package-preview@1.0.0` on the existing checkout and test inbox. Review the branch, resolved versions, YAML, requirements, and input hashes. Compare the checkout’s status and file timestamps. Preview Prepare with `dry_run=true` and confirm the intended checkout directory is absent.
2. **Sales preview.** Use `engineering/sales-to-chipset-preview@1.0.0` on the disposable workbook and rules profile. Check source and result row counts, known aliases, warnings, tracked rows, and the diff from the prior snapshot. Compare workbook hashes before and after.
3. **Original weekly preview.** Use `engineering/sde-weekly-report@1.0.0` with `dry_run=true` and `draft_mail=false`. Compare board items and dated comment sections with a known week. Check deduplication, the workbook hash, and the Outlook Drafts count. Omitting `week` uses the current ISO week.
4. **Weekly v2 preview.** Use `engineering/sde-weekly-report-v2@1.0.0` with a fixed test week and an allowlisted test repository with known issues and comments. Verify the issue list and report filenames.
5. **Disposable write approvals.** Enable the required writers. For release, separately review and approve Prepare and an independent Apply Isolated run. Check package files, fingerprints, and Git status. For sales, approve the staging update, compare the untouched backup, and preview the new copy and baseline. For the original weekly report, approve a workbook update with `draft_mail=false`. For v2, approve the export and check the XLSX and Markdown.
6. **Outlook draft approval.** Run the original weekly workflow against a disposable workbook with `draft_mail=true`. Decline the separate draft prompt once and verify the workbook can still be published. Then approve both prompts and verify the saved draft, recipients, chart images, and unchanged Sent folder.
7. **Git commit approval.** Start Commit with the exact branch and fingerprint. While it waits, change a reviewed file and verify approval rejects the stale plan. Restore the file and approve a fresh plan. Verify the commit receipt and the remote branch at its starting state.
8. **Git push approval.** Preview and run Push with the returned commit and branch. Decline once and verify the remote is unchanged. Approve a fresh review and verify the remote points to the commit. Use a diverged test branch to check that a non-fast-forward push is rejected.

A capped source or plan that exceeds the checkpoint’s review limit cannot be applied. Narrow the reporting interval or use a smaller disposable workbook if needed. After an interrupted Office operation, reconcile the workbook, backup, or Outlook journal before retrying. Inspect a partial release checkout before reuse. If necessary, retire it and repeat the test in a fresh checkout.

## Telegram

After Web installation and profile setup, select the assistant on the Workflow card and enable **Allow this assistant to run the Workflow in chat**. In that assistant’s bound owner bot conversation, send `/run engineering/sde-weekly-report@1.0.0` or `/run` followed by another installed identity. For a write-enabled Workflow, choose **Preview only** first. Then start a new run, choose **Apply after review**, confirm the parameters, and review the checkpoint before approving or declining. For the original weekly report, use the Web form if you need the optional Outlook draft. For weekly v2, use the returned run ID to download the files from Capabilities. If Telegram directs you to Capabilities because the plan exceeds its message limit, start a fresh local run there and review the full plan.
