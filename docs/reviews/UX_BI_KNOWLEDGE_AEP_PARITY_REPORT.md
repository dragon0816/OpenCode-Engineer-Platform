# BI Knowledge 1.2.3

The BI page follows AEP's persistent knowledge-base selector and its Build and import, Dashboard and Cards views. Build and import shows three checkpoints, a separate automatic-run action and a shared progress row. Each checkpoint opens its settings in a side panel. Sources keeps the create and working-draft import actions, and the export path opens the native folder picker. Review and Publish remain available beside the knowledge-base selector. Closing the review side panel refreshes the page with the decision or the published revision. [AEP mapping](../design/BI_KNOWLEDGE_AEP_UX_MAPPING.md)

The 1.0.1-compatible candidate host ships the layout, both locales and a read-only inspection operation over existing BI snapshots. Plugin 1.2.3 uses the existing workspace, run and publication formats. The Chromium upgrade uses a 1.2.2 package reconstructed from the identical payload and verified byte for byte against a package built from `37b092e`. It reopens the existing knowledge base and confirms the original conversion report and Ingest checkpoint after the file update.

## 繁中操作流程

| 階段 | 操作與畫面 |
| --- | --- |
| 來源 | 輸入名稱，按 **建立知識庫**。要從匯出建置時，先點路徑欄位選取資料夾。要調整現有卡片時，按 **匯入維護／草稿資料庫**。 [來源與建立結果](../validation/bi-ux/zh-TW-1.png) |
| 輸入與轉檔 | 選取合成校準 PDF，按 **轉檔**。從來源與預覽區查看頁面辨識和轉換段落，再執行擷取入庫。按導覽列的 **自動執行** 可連續跑完三個建置階段。 [已完成轉檔](../validation/bi-ux/zh-TW-2.png) |
| 擷取入庫 | 查看候選卡片和第二頁原文引文。**類別與規則** 提供擷取設定。匯入的工作草稿可從這裡編輯卡片。 [候選卡片及引文](../validation/bi-ux/zh-TW-3.png) |
| 基準測試 | 執行題組，檢查通過門檻。範例用 `13 mm` 驗證一題，通過後按 **下一步：審核**。工作草稿也可在此準備送審。 [1/1 題通過](../validation/bi-ux/zh-TW-4.png) |
| 審核 | 送審後開啟側欄，核對卡片和證據，按 **核准**。 [已送審](../validation/bi-ux/zh-TW-5.png) |
| 發布 | 核准後在側欄另按 **發布**，關閉側欄即可看到版本、卡片、來源和證據統計。 [發布結果](../validation/bi-ux/zh-TW-6.png) |

發布後可在 **Dashboard** 切換工作草稿或發布版，查看來源與證據統計。在 **卡片** 搜尋 `SYN-ALPHA`，可查到第二頁引文和 `13 mm` 的欄位值。 [Dashboard](../validation/bi-ux/zh-TW-dashboard.png) · [卡片與證據](../validation/bi-ux/zh-TW-cards.png)

## Chromium changes

- `test:e2e:bi-plugin` checks the three build checkpoints, three view tabs, one visible workflow panel, two primary source actions, and the native-picker broker's click, Enter and Space paths with the exact synthetic path and locale. It opens settings in the side panel. The zh-TW PDF uses manual checkpoints and the narrow English HTTPS case uses automatic execution. It checks the converted excerpt, candidate evidence, a passing benchmark and exact locators. Dashboard and Cards assertions check the published edition and retrieve the same citation by searching for the card. The repository checksum, citation, assistant binding, revision, uninstall, and restart checks remain. Submission, approval and publication have separate assertions. Closing the review side panel verifies the new publication summary. The upgrade checks both plugin versions and a resumable pre-update draft.
- `test:bi-parity` uses the three-step navigator, side settings and separate automatic action. It retains keyboard activation, persisted settings, the 50% pass and 100% fail, review gating, large working export import, editing, publication, Telegram intake and assistant citations. It also checks the attention and retry states, and opens the draft edition in Cards to verify the original working citation before editing.
- `test:bi-ocr` verifies that the conversion control opens OCR settings beside Data input. It follows the stages and conversion preview to verify the Windows and Gateway page states, OCR engine and locator, rejected quotation, exact probe and image counts, submission, and audit redaction.

## Verification

Verification used Windows, Node 24.14.1, npm 11.11.0, and Python 3.12.7. Setup ran `npm ci`, copied the pinned Phase 0 assets and source cache, and activated the repository hooks for this worktree. Each gate used a fresh temporary `OEP_DATA_DIR`. The verification venv was first on PATH and only test processes set `OEP_PYTHON`. The BI package was built before the BI gates. A broker fixture recorded folder-picker requests. The owner-export case was skipped and Gateway replies were synthetic.

| Gate | Result | Observed output |
| --- | --- | --- |
| `npm run lint` | Pass | 463 source and configuration files |
| `npm run typecheck` | Pass | TypeScript completed |
| `npm test` | Pass | 136 passed |
| `npm run build:plugin:bi` | Pass | BI Knowledge 1.2.3 package |
| `npm run test:e2e:bi-plugin` | Pass | 3 passed, 1 optional owner-export case skipped |
| `npm run test:bi-parity` | Pass | 2 passed |
| `npm run test:bi-extraction` | Pass | 1 passed |
| `npm run test:bi-ocr` | Pass | 3 passed |
| `npm run test:plugins` | Pass | 9 passed |
| `npm run test:e2e:browser` | Fail | Synthetic XLSX completion timeout, reproduced on the base commit |
| `npm run build:release` | Pass | Windows ZIP containing BI Knowledge 1.2.3 |
| `npm run scan` | Pass | 0 findings |

The general browser gate timed out waiting for the tool-completion card. Both the candidate and the unchanged `37b092e` baseline received HTTP 422 `invalid-completion` for the synthetic XLSX request and timed out at the same assertion (`tests/e2e/web-browser.test.ts:560`). Both runs reported zero orphan processes.

The initial `npm test` and `test:plugins` runs exposed a setup error. The runner allocated a fresh path before creating the parent test directory. Both commands were rerun with an existing, empty root. A concurrent `npm test` retry hit the 35-second synthetic subscription timeout. The isolated run passed all 136 tests. The first Chromium run with Dashboard and Cards exposed a missing static route for the inspection module. The route was added and Chromium was rerun.

The Windows colleague-preview ZIP is `dist/OEP-1.0.1-windows-x64.zip`, SHA-256 `73e1878c2bb052543fdfb77a22dbabf36015f9c8747e6403077a1901758a0a78`. The ZIP has the 1.0.1 colleague-preview manifest and contains the 1.2.3 plugin and all eleven revised host files byte for byte. The standalone BI plugin SHA-256 is `99ad60d09fc69ff1695c901755221945d17ff78808aa6cf9340570422f0f074d`.

Worktree logs are in `.phase0/bi-ux-gates/` and the separate base browser log is in `.phase0/bi-ux-baseline/base/.phase0/bi-ux-gates/`.
