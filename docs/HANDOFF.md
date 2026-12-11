# OEP 交接

更新 2026-12-11（Asia/Taipei），分支 `t3/marketplace-client-v2`（worktree `t3-1bcc819d-bcc219317381adaa`）。舊內容見 `git log -p docs/HANDOFF.md`。

## 目前目標

市集 v2「套件上傳」的 OEP 用戶端（設計說明 `docs/design/MARKETPLACE_PACKAGES_DESIGN.md`、線路契約 `docs/design/MARKETPLACE_PACKAGES_V2_CONTRACT.md`，OEP 工作項 O0–O7）。外掛（`agent_plugin`）、技能套件（`skill_package`）、應用程式、MCP 與工作流程可從各能力頁「上傳到市集」，分段上傳（每段與整檔 SHA-256）、中斷或重新啟動後續傳、顯示市集檢查與審核結果；從市集安裝時分段續傳下載並核對摘要，安裝走與離線匯入相同的同意流程，需要設定的外掛裝好後直接開啟設定。AEP 伺服器端（A1–A7）不在這個 repo。

## 已完成

- O0–O7 全部完成，狀態與檔案見 `docs/TASKS.md`「OEP track」；決策與 7 個契約模糊處見 `docs/DECISIONS.md` 2026-12-11「Marketplace v2 client」條目。
- 已合併：`t3/marketplace-package-uploads`、`t3/offline-capability-file-sharing`、`t3/stream-large-mcp-plugin-export`、`t3/offline-capability-file-sharing-fixes`（到 `0b2ea5a`）。最後一次合併的衝突：保留串流版 `centralDirectory`（`ZipSource`）並匯出，`readSkillZip` 與 `zipNames` 透過 `bufferSource` 使用；市集所有讀 ZIP 的路徑都經過 `centralDirectory`／`readSkillZip`／`previewZipFile`。
- 測試：合成市集 `tests/fixtures/marketplace/synthetic-marketplace.ts`；`tests/contract/share-package-transfers.test.ts`（在 `npm test`）；`tests/e2e/share-packages.test.ts`（在 `test:share-platform`）；中英文 Chromium 測試 `npm run test:share-packages-browser`（也在 `test:e2e:browser`）。
- 使用說明：新增 `marketplace-upload`，更新 `marketplace-install`、`marketplace-publish`（中英文）。
- 驗證結果見本檔最後的「驗證狀態」。

## 未完成與已知問題

- 尚未對真正的 AEP 測試伺服器（18775／18776）聯測；目前只對合成市集驗證。
- `tests/e2e/prompt-budget.test.ts` 失敗（system 3459 tokens，上限 2972），在分支起點 `4f3313b` 也一樣失敗，與本工作無關。
- 已知既有失敗：`test:e2e:capabilities`（2 項）與 `test:e2e:mcp`（「No turn or reconciliation deadline is armed」），本次未重跑。
- 外掛匯出尚未加入 `test:capability-files` 的往返測試（由 `test:e2e:agent-plugins-large` 涵蓋可重現性）。
- 上傳清單與外掛同意視窗的截圖尚未放進 `docs/validation/`。

## 建議下一步

1. 由獨立代理審查本分支（重點：`share-platform/uploads.ts`、`downloads.ts`、`install.ts`、`items.ts`、`http/share-platform.ts`、`apps/web/src/share-platform.js`）。
2. AEP 端 A1–A6 有測試伺服器後，在 18775／18776 聯測（設計說明 §5.3）：上傳中斷續傳、檢查報告、第二位管理員核准、Range 下載、停止提供。
3. 聯測通過後才合併到 main；合併前依常設發行關卡跑完整驗證。

## 限制

不 push；不用 `--no-verify`；不碰 `%LOCALAPPDATA%\Programs\OEP`、`%LOCALAPPDATA%\OEP`、`%LOCALAPPDATA%\oep-gateway`、`C:\OEPKB`、真實認證管理員項目、port 8776、真實 `~/.claude`／`~/.codex`；repo 公開，只用合成資料。測試時取消 `ELECTRON_RUN_AS_NODE`，`OEP_DATA_DIR` 設為 `%TEMP%` 下已存在的短資料夾。

## 驗證狀態

（待填）
