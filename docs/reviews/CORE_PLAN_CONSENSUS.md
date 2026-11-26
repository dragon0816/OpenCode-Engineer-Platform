# OEP 基本功能開發計畫：審查共識

2026-11-26｜實作依據文件｜對象 [開發計畫](../plans/OEP-CORE-DEVELOPMENT-PLAN.md)

**來源文件：**

- 獨立審查：[Claude Code](CORE_PLAN_REVIEW_CLAUDE.md)、[Codex](CORE_PLAN_REVIEW_CODEX.md)
- 交叉審查：[Claude 評 Codex](CORE_PLAN_CROSS_CLAUDE_ON_CODEX.md)、[Codex 評 Claude](CORE_PLAN_CROSS_CODEX_ON_CLAUDE.md)

**程式基準：** 行號以 main `2a071e3` 為準。進行中的工作以 `integ/1.0.10` `40a477e` 為準，已含 BI 收件 `4bfe99d`、PDF／HTML 預覽 `e389e58`、web-tools `13ef208`。web-tools 已佔用 migration `023`。

本文是實作唯一依據。兩份審查有歧見的地方，以本文為準；若本文與程式不符，先回報再修改。標記方式：**[已驗證]** 表示有 file:line 或測試斷言；**[需實測]** 列在第 4 節。

## 1. 已議定的決策

| 主題 | 決策 | 證據 | 理由 |
|---|---|---|---|
| 首頁與 Project 的邊界 | 首頁的 Main Agent（`main`）負責對話、執行已授權的 workflow、單層交辦，以及**提出**能力變更。Project 首版 = **綁了專案資料夾的專職助理**，沿用 `ProjectFolders` 的 ACL、單一寫入者與審核後套用。Main Agent 不再取得新的 repo 寫入路徑，由**伺服器端**擋住，不能只藏 UI。既有的 `main` 綁定提供明確的移交流程，並對帳 ACL。新 Project 路由不得使用 `/api/projects/`，那是舊的 `default`／`secondary` 路由 | `migrations/022_assistant_project_folders.sql:1-11`；`runs/assistant-project-folders.ts:149-168`；`http/agents.ts:212-233`；`apps/web/src/agents.js:7,477`；`main.ts:1278-1284` | 寫入權、ACL 授予與收回都以助理為鍵。改成 Project→多 Agent 要重做 ACL 歸屬。同一資料夾一寫多讀現在已可做到（`assistant-project-folders.ts:166-167`）。只藏 UI 會留下舊的寫入路徑 |
| Workspace 歸屬 | 會話：`web/[agents/<id>/]{sessions,model-work,artifacts}/<sid>`。回合產物：`model-work/<sid>/generated/<turnRun>`。Workflow 產物：`web/workflow-output/<workflowRun>`。外部幫手：`%ProgramData%\OEP-ExternalHelper\runs\<run>`。Repo：使用者的資料夾，只由 apply 服務寫入。**平台草稿存在 SQLite**：修訂沿用 `skill_revisions`；新 Skill 用新表 `skill_drafts`（不設外鍵）。樣本驗證在獨立暫存工作區執行 | `http/chat.ts:193-205,306-313,998-1005`；`runs/controlled-files.ts:51-56,84`；`runs/workflow-service.ts:83`；`main.ts:216`；`runs/external-copy.ts:55-63`；`migrations/019_capability_revisions.sql:2` | 全部沿用既有布局與備份範圍。`skill_revisions.name` 外鍵指向 `installed_skills`，首次安裝前的草稿放不進去 |
| Run 與 Session | 五類執行紀錄（聊天回合 `RunRecord`、`workflow_runs`、`agent_work_items`、`delegations`、外部與 BI run）**維持各自的生命週期，不合併**。新增附表 `workflow_run_sources`，記錄 `entry`（`web-chat`／`web-capabilities`／`telegram`）、可空的 `source_session_id`、`source_turn_run_id`、`project_agent_id`、可空且唯一的 `request_key`、`input_digest`、遮罩後的 `input_summary`。由伺服器從已授權的來源填寫，與建立 Run **同一個交易**寫入。`entry` 與既有授權欄位 `origin`（`owner`／`chat`）分開。checkpoint 續行保留原 Run ID | `migrations/015_workflow_runs.sql:1-14`；`migrations/016_workflow_forms.sql:6-11`；`migrations/002_attachments.sql:18-21`；`http/chat.ts:839,851-852`；`http/capabilities.ts:169-177`；`telegram/workflow-flow.ts:169-179`；`runs/workflow-service.ts:389-414` | 目前 `workflow_runs` 沒有會話關聯，也不存輸入。從聊天卡片接手的 run 被記成 `owner`，看不出來自聊天。Telegram `/run` 在建 Run 與存 Run ID 之間崩潰，會遺失關聯 |
| Skill 啟用與回復 | **回復**：把 `previous` 複製成一筆新的 installed 修訂，保留歷史；首次啟用可撤銷 grant。**新 Skill**：Main Agent 只能用 `oep-skill-creator` 起草，再以提案工具寫入 `skill_drafts`。格式檢查與隔離樣本驗證都針對同一個 digest，擁有者核准同一個 digest 後才安裝並授權給指定助理。**生效時機**：回合邊界（現況），記錄實際使用的 Skill digest。Telegram 與 Main Agent 都不能核准 | `runs/capability-library.ts:184-186,228-277,378-381,521-548`；`http/capabilities.ts:83-100`；`http/chat.ts:748-754,870-874`；`default-skills/oep-skill-creator/SKILL.md:1-15`；`tests/contract/capability-revisions.test.ts:41-50` | 草稿不可見、核准才生效已驗證；缺回復 API 和樣本驗證。上傳的新 Skill 現在會跳過草稿階段 |
| Telegram 去重與失敗回報 | 收件去重沿用 `(account_id, event_key=update_id)`。計畫中「訊息識別碼」的說法修正為 `update_id`。回覆沿用獨立外送箱：429 自動延後；網路錯誤或 5xx 轉 `indeterminate`，由擁有者確認後重送。**先修**新增 bot 無法重送的缺陷（以完整 `accountId` 加 `effectKey` 對帳原外送箱）。工作台分別顯示「處理」與「投遞」狀態，並附 Run ID。BI 發布一律經人工審核 | `telegram/inbox.ts:47,169-171`；`channels/spool.ts:8-28,70-86,111-155`；`telegram/service.ts:150-167`；`telegram/accounts.ts:254,345`；`apps/web/src/jobs.js:246-257`；`telegram/poller.ts:135-148`；`tests/integration/telegram.test.ts:283` | 去重與外送箱已持久化，也有測試。`resend` 只接受 `main`／`bi`，新 bot（`telegram-<uuid>`）的重送必定失敗 |

## 2. 實作待辦

### 共通規則

- **關卡**：每個項目合併前都要跑 `HANDOFF.md`「驗證流程」的完整清單（`/tmp/oep-gates.sh`，每個指令用新的 `OEP_DATA_DIR`），外加 guard 關卡。下文「關卡」欄只列與該項直接相關的指令，**不代表可以省略其他關卡**。
- **遷移**：整合版已使用 `024` 及 `025`，後續從 `026` 起依序編號；若落地時基準已有更高編號，就順延。提高 `user_version` 後舊版 binary 會拒絕開啟資料庫（`runs/ledger.ts:45-53`），所以降版一律還原升級前的成套快照。升級前用擁有者資料的暫存複本試跑遷移。
- **語言**：新字串同時交付繁中與英文。表單與 checkpoint 沿用 AEP 的設計（DECISIONS 2026-11-24）。

### Wave A：不需擁有者決定（依序執行；C1 與 C2 可並行）

#### C1：凍結 1.0.10 基準（Phase 0）

- **範圍**：
  - 以 `integ/1.0.10` 合併後的 SHA 記錄 schema 版本、已知缺陷與基準結果。基準涵蓋：建立與重開會話、附件、產物下載、受控重啟、OpenCode 程序崩潰、v22→1.0.10 的前向遷移與回復。
  - 補三個缺少的測試：OpenCode 重啟後重開會話繼續對話；`chat.ts:167-180` 的重啟標記；`projectSkills` 單元測試。
- **檔案**：`docs/validation/`（新增基準紀錄）、`tests/e2e/sse-recovery.test.ts`、`tests/e2e/upgrade-rollback.test.ts`、新增 `tests/contract/skill-projection.test.ts`。
- **遷移**：無。
- **測試與關卡**：`npm run test:e2e:windows`、`npm run test:e2e:web`、`npm run test:upgrade`、`npm test`。
- **驗收（計畫 Phase 0）**：擁有者能看出每條使用路徑的最小改動範圍；基準結果有具體通過數。
- **回退**：只新增文件與測試，直接還原即可。

#### C2：修正新增 bot 的 Telegram 重送

- **範圍**：
  - `/api/jobs` 回傳完整的 `accountId`。
  - `resend` 改用 `accountId` 加 `effectKey`，並查核原目的地與綁定授權。
  - UI 原樣帶回 `accountId`。
- **檔案**：`apps/adapter/src/telegram/inbox.ts`、`telegram/service.ts`、`apps/web/src/jobs.js`。
- **遷移**：無。
- **測試與關卡**：在 `tests/integration/telegram.test.ts` 新增兩個案例：新 bot 的 `indeterminate` 回覆可以重送；重送後 work item 與 run 的數量不變。執行 `npm run test:telegram`、`npm run test:e2e:browser`。
- **驗收（計畫 Phase 3）**：回覆失敗可以重送，不必重跑 workflow。
- **回退**：只改程式，還原提交即可。

#### C3：記錄 Run 的來源

- **範圍**：
  - 新增 `workflow_run_sources`（欄位見第 1 節），與 `workflow_runs` 在同一個交易寫入。
  - 三個入口都要填寫：聊天工具、能力頁、Telegram。
  - 會話重開後，可依會話查到它的 workflow run。
- **檔案**：`apps/adapter/src/runs/{workflow-store,workflow-service,ledger,web-store}.ts`、`http/chat.ts`、`http/capabilities.ts`、`telegram/workflow-flow.ts`。
- **遷移**：`026_workflow_run_sources.sql`。
- **測試與關卡**：
  - 契約測試：同交易寫入、`request_key` 唯一、`input_summary` 不含遮罩前的值。
  - `tests/contract/upgrade-allowlist.test.ts` 加入新表。
  - 執行 `npm test`、`npm run test:e2e:capabilities`、`npm run test:upgrade`、`npm run test:backup`。
- **驗收（計畫第 4 節）**：Run 紀錄含 Run ID、入口、會話關聯、workflow 與版本、狀態、產物或錯誤，服務重啟後可追溯。
- **回退**：新表只做附加。降版時還原快照。

#### C4：首頁候選選擇與合成 RF log 轉 XLSX（Phase 1）

- **範圍**：
  1. 修正 workflow 清單截斷：目前先限 50 筆（`workflow-store.ts:90-95`），再把 JSON 字串截到 12,000 字元（`chat.ts:802-807`）。改為合法 JSON 並分頁，不得在沒有提示的情況下省略候選。
  2. 有多個同名或用途相近的候選時，回傳選擇卡片，沿用 `workflow_form` 卡片機制，不讓模型自行猜測。
  3. 缺必填參數時不建立 Run。
  4. 新增合成 RF log fixture，以及使用 `coding/run-python` 加 `file_exists *.xlsx` 檢查的 workflow。測試另外用 openpyxl 核對工作表結構與內容，再核對下載摘要。
  5. 長時間任務先由既有的 Web Run 面板承接。實測 workflow 的 90 秒上限與回合的 105 秒上限（`opencode/turn-limits.ts:7`）之後，再決定是否改為背景通知。
- **檔案**：`http/chat.ts`、`runs/workflow-store.ts`、`runs/workflow-service.ts`、`apps/web/src/{app,capabilities,workflow-form}.js`、`tests/fixtures/workflows/`（新增）。
- **遷移**：無（依賴 C3）。
- **測試與關卡**：在 `tests/e2e/capabilities.test.ts` 新增：多個候選的選擇、缺輸入時沒有 `workflow_runs` 列、XLSX 可開啟且內容正確、損壞的 RF log 產生固定失敗碼且沒有可下載檔、重開會話後仍可查看結果。執行 `npm run test:e2e:capabilities`、`npm run test:e2e:browser`、`npm run test:e2e:web`。
- **驗收（計畫 Phase 1）**：
  - 合成 RF log 轉出的 Excel 存在且可開啟。
  - 缺少輸入時不開始執行。
  - 產物驗證失敗時顯示失敗與原因。
  - 既有會話與附件的操作通過基準測試。
- **回退**：新入口放在 workflow preview 開關之後（`main.ts:357-358`），可以關閉；已開始的 Run 照常在能力頁查看。

#### C5：標記聊天卡片接手的來源

- **範圍**：
  - 從聊天卡片送出的表單（`fromChat`）寫入 `entry='web-chat'` 與來源會話。
  - 接手時重新檢查原 scope、grant 與核准 digest。
  - `origin` 維持擁有者授權語意。
- **檔案**：`http/capabilities.ts:169-177`、`apps/web/src/capabilities.js:341`。
- **遷移**：無（依賴 C3）。
- **測試與關卡**：在 `tests/e2e/capabilities.test.ts` 新增兩個案例：卡片接手的 run 能查到來源會話；接手前撤銷 grant 會被拒絕。執行 `npm run test:e2e:capabilities`。
- **驗收**：從首頁看到實際執行的 workflow、輸入狀態與產物，且能追溯到原對話。
- **回退**：還原程式即可；資料欄位為可空，不必回退。

#### C6：Telegram `/run` 崩潰對帳

- **範圍**：
  - 由 `(account_id, update_id)` 導出 `request_key`，在 `start()` 時與 Run 同一個交易寫入。
  - 重啟後若表單處於 `running` 卻沒有 Run ID，依 `request_key` 找回 Run。
- **檔案**：`telegram/workflow-flow.ts:167-180`、`runs/workflow-service.ts`、`runs/workflow-store.ts`。
- **遷移**：無（依賴 C3）。
- **測試與關卡**：在 `tests/integration/telegram.test.ts` 或 `tests/e2e/capabilities.test.ts:289` 注入兩種中斷：建立 Run 後、存 Run ID 前；以及 Telegram 已接受回覆之後。執行 `npm run test:telegram`、`npm run test:e2e:capabilities`。
- **驗收（計畫 Phase 3）**：重送同一事件只形成一次有效執行；處理失敗時查得到狀態。
- **回退**：還原程式即可。

#### C7：Skill 回復與新 Skill 草稿表（Phase 4 前半）

- **範圍**：
  1. 新增 `restore` 動作。
  2. 新增 `skill_drafts`（欄位：`id`、`name`、`files`、`digest`、`state` 為 `draft|checked|approved|discarded`、`sample_receipt`、`created_by`）。
  3. 核准時在同一個交易內安裝並授權給指定助理。
  4. 聊天回合與 workflow run 記錄所使用的 Skill digest。
  5. 上傳 ZIP 的流程維持不變；Share Platform 安裝路徑也不變（`revision-source-readonly`）。
- **檔案**：`runs/capability-library.ts`、`http/capabilities.ts`、`apps/web/src/skill-details.js`、`runs/ledger.ts`、`runs/web-store.ts`。
- **遷移**：`027_skill_drafts.sql`。
- **測試與關卡**：
  - 在 `tests/contract/capability-revisions.test.ts` 新增：回復後下一回合使用舊文字、草稿沒有 grant、核准時 digest 改動被拒、安裝失敗時回滾。
  - 執行 `npm test`、`npm run test:e2e:capabilities`、`npm run test:share-platform`、`npm run test:upgrade`。
- **驗收（計畫 Phase 4）**：
  - 無效版本無法啟用。
  - 套用失敗時可保留或回復到先前可用的狀態。
  - 回復後能重新執行既有 workflow。
- **回退**：`restore` 本身就是功能回退的手段；資料庫還原快照。

#### C8：Main Agent 的「只提案」工具（Phase 4 後半）

- **範圍**：
  - 新增 `oep_skill_propose`（寫入 `skill_drafts`）與 `oep_skill_proposal_status`，只開放給 `main`，並由 `oep-skill-creator` 引導使用。
  - 樣本驗證在隔離暫存工作區載入草稿文字執行，結果存成 `sample_receipt`。
  - 核准只能由擁有者在 UI 操作。
  - 第一個閉環通過前，不開放 workflow 或設定類的提案。
- **檔案**：`opencode/permissions.ts`、`opencode/broker-mcp.ts`、`http/chat.ts`、`runs/capability-library.ts`、`apps/web/src/skill-details.js`。
- **遷移**：無（依賴 C7）。
- **測試與關卡**：
  - `tests/contract/permissions.test.ts`：非 `main` 拿不到這兩個工具。
  - `tests/e2e/capabilities.test.ts`：提案在核准前不會出現在 `skill.list`；核准後新會話可以使用；再回復一次。
  - 執行 `npm test`、`npm run test:e2e:capabilities`。
- **驗收（計畫 Phase 4）**：
  - 草稿期間無法當作已啟用的 Skill 呼叫。
  - 確認後能選到新版本。
  - 確認回復後能重新執行既有 workflow。
- **回退**：關閉工具授權；保留草稿與稽核紀錄。

### Wave B：依擁有者決定（第 3 節）

#### C9：Project 入口（Phase 2；依 D1、D2、D5）

- **範圍**：
  - 首頁加入「Project」入口，列出綁了資料夾的專職助理。
  - 綁定加上測試指令與預設分支（附加欄位）。
  - 伺服器端拒絕 `main` 新增綁定；既有 `main` 綁定提供移交給專職助理的流程，並做 ACL 對帳。
  - 提案衝突以 UI 說明並可重新產生。
  - 由 `main` 完成一次唯讀交辦（`oep_delegate_to_specialist`）。
  - 自動驗收使用 `engineering/coding-change`（選定檔案加 Python `unittest`）；外部 CLI 等擁有者完成帳號設定後再實測。
- **檔案**：`runs/assistant-project-folders.ts`、`http/agents.ts`、`main.ts`、`apps/web/src/{app,agents}.js`、`runs/external-turn.ts`。
- **遷移**：`028_project_settings.sql`（測試指令、預設分支、移交紀錄）。
- **測試與關卡**：
  - `tests/contract/assistant-project-folders.test.ts`：`main` 新綁定被拒、移交後 ACL 正確。
  - `tests/e2e/assistant-project-browser.test.ts`：合成 Atlas 類 repo 開兩個會話，各自保留 diff 與測試紀錄，重疊時排隊或拒絕，重開後可繼續。
  - 執行 `npm test`、`npm run test:e2e:browser`、`npm run test:e2e:delegation`、`npm run test:e2e:external-helpers`、`npm run test:upgrade`。
- **驗收（計畫 Phase 2）**：
  - 兩個會話保留各自的對話與測試紀錄。
  - 變更位於指定的 workspace。
  - 重開後可以繼續。
  - 重疊寫入被拒絕或排隊。
  - 至少展示一次子任務交接。
- **回退**：
  - 停止新綁定。
  - 移除綁定時收回 ACL（`http/agents.ts:212,226-227`）。
  - 直接寫入可用 `apply(..., 'revert')` 退回（`assistant-project-folders.ts:342-396`）。
  - 資料庫還原快照；repo 由使用者自行備份。

#### C10：Sales 的 Telegram 情境（Phase 3；依 D3）

- **範圍，選 A（BI 收件）**：
  - 沿用 BI bot、`pending_plugin` 與人工審核。
  - 補上「草稿、來源、待確認欄位」的回覆格式。
  - 回覆附工作台 ID。
- **範圍，選 B（專職助理加固定 workflow）**：
  - bot 綁定核准的 workflow ID 與 digest。
  - 純文字或連結直接建立 Run（使用 C6 的 `request_key`），**不改寫成多步驟的 `/run` 指令**。
  - 停用或重新綁定時，沿用 `binding_revision` 並先排空既有事件。
- **檔案**：
  - A：`bi/service.ts`、`telegram/router.ts`。
  - B：`telegram/{router,dispatch,accounts}.ts`、`channels/accounts.ts`。
- **遷移**：
  - A：無。
  - B：若要放寬 `channels/accounts.ts:25-37` 的 handler 限制，編號接在既有之後。
- **測試與關卡**：
  - 在 `tests/integration/telegram.test.ts` 新增：合成訪談收到草稿與來源；同一 update 只形成一筆執行；回覆失敗只重送原外送箱。
  - 執行 `npm run test:telegram`、`npm run test:e2e:bi-plugin`、`npm run test:e2e:capabilities`。
- **驗收（計畫 Phase 3）**：
  - 傳入一則訪談，收到草稿與來源。
  - 重送同一事件只形成一次有效執行。
  - 處理失敗能查到狀態。
  - 回覆失敗可以重送，不必重跑。
- **回退**：撤下綁定（以 revision 回到舊版），保留 cursor、事件、原文與外送箱；未知送達由擁有者確認後再送。

## 3. 請擁有者決定（每題一行即可回答）

1. **D1 Project 要做成什麼形式？**
   - A（**建議**）「一個專職助理＋一個資料夾」：沿用現有權限與審核機制，最快、風險最低。
   - B 獨立的「專案」，可掛多個助理同時寫入：工作量大，需要重做權限。
2. **D2 首頁主助理還能不能綁專案資料夾？**
   - A（**建議**）不能新綁；已綁的資料夾移交給一個專職助理。這樣首頁只負責對話與派工，改程式一律進 Project，邊界清楚。
   - B 保留現狀。
3. **D3 Sales 用 Telegram 傳訪談時走哪條路？**
   - A（**建議**）用現有的 BI 收件 bot：已有去重、來源保存與人工審核，只需補回覆格式。
   - B 為 Sales 建一個專用助理，收到訊息就自動跑指定的整理流程：比較彈性，但要新開發。
4. **D4 核准的新版 Skill 要不要立刻套用到已經開著的對話？**
   - A（**建議**）要，從下一則訊息起所有對話都換新版：這是現況，最簡單，出問題可一鍵回復。
   - B 每個對話固定使用開啟時的版本：較一致，但要額外開發，舊對話也不會自動修正。
5. **D5 同一個助理一次只做一件事、其餘排隊，可以接受嗎？**
   - A（**建議**）可以：這是現況，能避免同一份程式被同時修改；需要平行時，多建一個助理即可。
   - B 要能平行處理：需要新增資料夾層級的鎖定機制，工作量大。

## 4. 仍需實測的項目

| # | 項目 | 對應 |
|---|---|---|
| T1 | 固定版 OpenCode（`v2.3.2`）對**同名** Skill 改版或回復後，已開啟的會話、新會話與進行中回合實際讀到的內容 | C7、D4 |
| T2 | workflow 的 Python worker（AppContainer）是否可用 openpyxl 產出 xlsx | C4 |
| T3 | 聊天內的 workflow 在 90 秒與 105 秒上限下的實際耗時；取消與表單接手的時序 | C4 |
| T4 | OpenCode 程序崩潰或受控重啟後，重開會話能否繼續；SSE 重連 | C1 |
| T5 | v22 資料經 1.0.10 升級後，舊會話依原 ID 開啟，附件與產物路徑不變 | C1 |
| T6 | Telegram 在建立 Run 後、存 Run ID 前中斷，以及 Telegram 已接受回覆後中斷，各只留下一筆執行 | C6 |
| T7 | 同一實體資料夾用不同路徑寫法綁定、崩潰重啟時的拒絕或排隊 | C9 |
| T8 | 外部 CLI（Codex／Claude Code／Cursor）在副本內跑專案測試並回報結果；需擁有者先完成專用帳號與 CLI 登入 | C9 |
| T9 | `test:telegram`「paired channel settings … third bot」偶發 Probe deadline 的根因（TASKS 已列） | C2、C6 |
| T10 | 1.0.10 組合版在乾淨 Windows VM 上的安裝、重開與程序清理 | C1 |
