# Company Workflow live test

Use the candidate build with a separate OEP data directory on the company PC. The integrated 1.0.12 candidate uses Web schema 25 and Knowledge schema 6.

1. Open **Capabilities → Workflow → Add → Import AEP company Workflows** (**能力 → 工作流程 → 新增 → 匯入 AEP 公司工作流程**). The bundle adds two weekly reports, five release stages, two sales definitions, the sales orders report, and the SDE weekly Skill.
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

## Sales orders report

`engineering/sap-sales-orders-report@1.0.0` is the OEP port of AEP's `engineering/sap-sales-orders-report@1.0.9` ("Sales OI 樞紐分析"). It has no run-time form. It reads the CRM Sales Orders table for one fixed date range in OEP's own Edge, maps each Owner to a Sub-Dept, converts Net Value to EUR at fixed rates, and writes a new workbook with AEP's 8 sheets. Every company value lives in the profile on the company PC. The repository has only a [synthetic profile](../../config/company-workflows.synthetic-sales-orders.json) for a fake site.

### Profile keys

Add a profile, for example `sales-oi`, to `company-workflows.json` in the candidate's OEP data root. It has two keys.

`sales.browser` is the browser script.

| Key | Enter on the company PC |
| --- | --- |
| `allowedOrigins` | The exact `https://host` origin of the CRM tenant, taken from the URL of the `open` action in the AEP Workflow's browser step. OEP never accepts `*`. Actions run only on these origins. |
| `identityOrigins` | The exact origins of the company sign-in pages that the tenant redirects through. OEP tolerates them only while a page loads or a wait runs. Integrated Windows sign-in is allowed only for these hosts and the CRM hosts. See "First preview" for how to find them. |
| `headless` | `true` for normal runs. Use `false` once to watch the first sign-in. |
| `actionTimeoutSeconds` | Optional. The default is 30, like AEP's `web.timeout_seconds`. Allowed: 5–300. |
| `actions` | Copy the AEP browser step's actions in order (see the next table). |

Copy each AEP action as follows. The verbs, CSS selectors, labels and kinds are the same.

| AEP action field | OEP action field |
| --- | --- |
| `do`, `target.css`, `target.label`, `target.kind`, `trigger` | Same names and values. |
| `open.url` | Same value. Its origin must be in `allowedOrigins`. |
| A `fill.value` that holds the start or end date | `{from}` or `{to}`. OEP fills them as `dd.mm.yyyy` from `sales.report`. |
| A `wait_for.value` that echoes the dates with escaped dots | Replace each escaped date with `{from}` or `{to}`. OEP escapes them. Keep the rest of the pattern, including a leading `(?s)`. |
| `read_table.table`, `header_table`, `pagination.current`, `total`, `next`, `max_pages` | Same values. |
| `read_table.pagination.key_columns: ["ID"]` | `"key_column": "ID"` |
| `read_table.save_as` | Must be `sales_orders_all_pages`. |

Remove AEP fields that OEP does not use, such as `workspace`. Any other field makes the profile invalid. The script must start with `open` and has at most 50 actions. OEP has no `evaluate` action and never runs caller JavaScript.

`sales.report` holds the fixed report settings.

| Key | Enter on the company PC |
| --- | --- |
| `dateFrom`, `dateTo` | The fiscal year as `YYYY-MM-DD`, 1 July to 30 June. Use the dates hardcoded in AEP's browser step. |
| `rates` | Currency code to EUR rate, as text, for example `{"EUR": "1", "USD": "…", "TWD": "…"}`. Copy the constants from the AEP script. `EUR` must be `1`. A currency without a rate becomes `待確認 - Unsupported Currency`. |
| `mapping` | Absolute path of the mapping `.xlsx`, for example the Downloads file AEP uses. OEP reads only its first sheet, with headers on row 1, and finds `Sales Name / Owner` and `Sub-Dept.` case-insensitively. The sheet may have up to 499 data rows and 50 columns, and those two columns must hold values, not formulas. |
| `output` | An existing folder for the reports. Each run creates `sap_sales_orders_report_YYYYMMDD-HHMMSS.xlsx` and never replaces a file. |

OEP keeps its own sign-in in a dedicated Edge profile at `<OEP data root>\browser-operate\profile`. It is separate from the throwaway web-search profile and from the user's Edge profile. OEP closes it with `Browser.close`, so cookies are saved.

### First preview

1. Install the candidate OEP with a separate data root. Fill in both keys with `"headless": false` and `"actionTimeoutSeconds": 120`.
2. Open **Capabilities → Workflow → Add → Import AEP company Workflows** (**能力 → 工作流程 → 新增 → 匯入 AEP 公司工作流程**). Open **engineering/sap-sales-orders-report**, enter the profile name under **Workflow settings**, and select **Save settings**.
3. Select **Preview run**. An Edge window opens. Watch the address bar during sign-in, and note every host other than the CRM host. If the run stops with reason code `browser_origin_not_allowed`, add the sign-in origins you saw to `identityOrigins` and repeat. If the company sign-in asks for a password, enter it in that window before the timeout. OEP never types or stores it.
4. When the preview succeeds, check **Output**: `rows`, `counts`, `grandTotal`, `checks` and the Owner × month `summary`. A preview writes no workbook, and the raw rows are not saved anywhere.
5. Set `"headless": true` and `"actionTimeoutSeconds": 30`, run the preview again, and select **Approve and install**. Then select **Run**. The workbook appears in `output`.

A failed step shows a reason code in the run log, with the action number after `#`. Common codes:

| Reason code | Meaning and fix |
| --- | --- |
| `browser_sign_in_required` | The page stayed on a sign-in origin. Run once with `"headless": false` and sign in. |
| `browser_origin_not_allowed` | The page reached an origin in neither list. Check `allowedOrigins` and `identityOrigins`. |
| `browser_target_missing`, `browser_target_ambiguous`, `browser_wait_timeout` | The page changed or a generated element ID changed. Compare that action with the current AEP Workflow. |
| `browser_pagination_not_at_start`, `browser_pagination_did_not_advance`, `browser_duplicate_keys` | The table did not settle. Rows are never dropped. Run the preview again. |
| `browser_dialog_opened`, `browser_popup_opened` | The site opened a dialog or a window. OEP stops instead of waiting. |
| `sales-mapping-unavailable`, `sales-mapping-columns`, `sales-mapping-formula` | Check the mapping path, its two headers, and that they hold values. |
| `sales-report-check-failed` | A critical check failed, for example a Document Date outside `dateFrom`–`dateTo` or duplicate IDs. Nothing was written. |
| `sales-output-unavailable` | The output folder is missing or a file with the same name exists. |

### Cell-by-cell comparison with AEP's last accepted run

Use the same fiscal year, rates and mapping workbook as AEP's last accepted run (run-015 at the time of the study). CRM data changes over time, so run the AEP Workflow again in AEP first, then the OEP Workflow right after it, and compare the two new files.

1. Compare the OEP preview **Output** with the AEP run's JSON result: `rows` with `row_count`, `counts.uniqueIds` with `unique_id_count`, `counts.unmatchedOwners`, `counts.blankOwners` and `counts.unsupportedCurrency` with the matching AEP counts, and `counts.owners` and `counts.months` with `monthly_owner_count` and `monthly_month_count`. They must be equal.
2. Open both workbooks with the Python that runs AEP's Workflows (it has `openpyxl`). For each of the 8 sheets, compare the sheet name, the header row and the row count, then every cell. Treat an empty cell and `""` as equal. Compare numbers as decimals rounded to the cent. Ignore styles and column widths.
3. These differences are expected. Record them; any other difference is a defect.
   - `Enriched Detail` → `待確認` also flags `待確認 - Unmatched Owner`, `待確認 - Unparsable Document Date` and `待確認 - Unparsable Net Value`. Rows with the last two flags are the ones AEP dropped silently from the summary.
   - `Enriched Detail` → `Mapping Method` holds `exact` or `reversed`. AEP may add more text after the word.
   - `Checks` has OEP's 14 evaluated checks. AEP's check IDs differ, and several of its rows were constant `True`.
   - `Unmatched Owners` → `待確認` reads `待確認 - Unmatched Owner`.
4. If the `Monthly Owner Summary` differs, compare `Enriched Detail` → `EUR Net Value` row by row first. Then check how that row's Net Value text was parsed and which rate was used.

This script prints up to 20 differences per sheet. Run it on the company PC with the AEP file path and then the OEP file path.

```python
import sys
from decimal import Decimal
from openpyxl import load_workbook

def norm(value):
    if value in (None, ""):
        return ""
    if isinstance(value, (int, float, Decimal)) and not isinstance(value, bool):
        return Decimal(str(value)).quantize(Decimal("0.01"))
    return str(value).strip()

aep, oep = (load_workbook(path, read_only=True, data_only=True) for path in sys.argv[1:3])
assert aep.sheetnames == oep.sheetnames, (aep.sheetnames, oep.sheetnames)
for name in aep.sheetnames:
    left = [[norm(cell) for cell in row] for row in aep[name].iter_rows(values_only=True)]
    right = [[norm(cell) for cell in row] for row in oep[name].iter_rows(values_only=True)]
    print(name, "rows", len(left), len(right))
    shown = 0
    for index, (a, b) in enumerate(zip(left, right), start=1):
        width = max(len(a), len(b))
        a, b = a + [""] * (width - len(a)), b + [""] * (width - len(b))
        for column, (x, y) in enumerate(zip(a, b), start=1):
            if x != y and shown < 20:
                print(f"  {name}!R{index}C{column}: AEP={x!r} OEP={y!r}")
                shown += 1
```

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

## 1.0.22 由 SOP 產生 Sales OI 工作流程的實機驗收

1. 在公司測試電腦開啟本機 OEP，確認主智能體啟用工作流程建構技能，且使用公司核准的模型。到「設定 → 主機權限」為專用測試輸出資料夾建立讀寫授權。記下授權 ID。
2. 將真實的 Word SOP 和人員對照活頁簿拖到同一個本機對話，確認兩個檔案都已成為對話附件。要求建立可重複執行的 Sales OI 工作流程。提供會計年度的起訖日（7 月 1 日至次年 6 月 30 日）、SOP 未記載的 USD/TWD 對 EUR 匯率，以及輸出資料夾授權 ID。對照檔應為 `.xlsx`，第一張工作表須包含 `Sales Name / Owner` 與 `Sub-Dept.`。試跑另外附上合成對照檔，並用同一期間的合成訂單列。
3. 檢查草稿的 CRM 與登入來源清單，以及 Sales → Sales Order → All → Advanced Search → Document Date → OK → Go 的操作順序。確認分頁控制項、日期格式與目前畫面一致。SOP 的圖片若沒有替代文字，補充畫面上的欄位名稱或提供已去識別的截圖。實際公司網址和授權 ID 僅保存在本機草稿。若草稿檢查拒絕私有 IP 或內部主機名稱，記錄該項阻礙。
4. 開啟對話的審核卡，檢查試跑證據後，在「能力 → 工作流程」選擇合成對照檔並執行預覽。在確認關卡選擇繼續，使用合成訂單列驗證報表規則。核對沒有送出 CRM 查詢，也沒有產生 XLSX。勾選同意的主機權限，再核准這個版本。
5. 執行已核准的工作流程，選擇真實對照檔並核對日期與匯率。在確認關卡先選擇不同意一次，核對 CRM 查詢及輸出資料夾。再開始一次新的執行並同意。若 OEP 專用 Edge 顯示公司登入畫面，在該視窗完成 SSO，交還控制後重新執行。若出現定位或分頁錯誤，記錄錯誤代碼及動作序號，修正草稿後重新審核。
6. 用相同日期、匯率及對照檔緊接著執行手寫的 `engineering/sap-sales-orders-report@1.0.0`。核對兩份活頁簿的 8 張工作表名稱、欄位、訂單 ID 與筆數。逐格比較 `Monthly Owner Summary` 的業務員 × 月份、各列合計、各月合計與總計，金額四捨五入至分。依訂單 ID 比較 `Enriched Detail` 的分部門與 EUR 金額，並比較 `Unmatched Owners`、`Blank Owner 待確認`、`Unsupported Currency 待確認` 和 `Checks`。未支援幣別的 EUR 欄應空白，且不計入彙總。
7. 記下核准版本、試跑及兩次執行的結果、差異與錯誤代碼。資料內容相同時，兩種 OEP 工作流程應有相同的 8 張工作表及金額。兩者的檔名與執行參數來源不同。若有金額差異，先依訂單 ID 判斷兩次查詢之間的資料變動，再檢查日期、匯率與對照檔。
