# OEP 核心開發計畫設計審查（Codex）

基準為本機 `main` `2a071e3`。依[開發計畫第 5 節](../plans/OEP-CORE-DEVELOPMENT-PLAN.md#5-claude-code-與-codex-的審查交接)，以程式與測試核對[交接](../HANDOFF.md)、[決策](../DECISIONS.md)、[任務](../TASKS.md)、[Phase 3 需求](../PHASE3_REQUIREMENTS.md)及[架構決策](../ARCHITECTURE_DECISIONS.md)。下文「**已驗證**」指有當前程式或測試斷言支持，實際重跑結果另列。「**需實機測試**」指現有證據尚無法確認的行為。各 Phase 的改動為提案。

## 四種操作情境

| 情境 | 已驗證的路徑與測試 | 缺口 |
| --- | --- | --- |
| 工程師在 Project 開發 | 助理設定已有 `projectFolder`，由 `ProjectFolders` 驗證 Windows 路徑、ACL、身分與綁定版本。`review` 先留差異再套用，`direct` 需 Git 根目錄與額外確認，遠端來源維持待審。`engineering/coding-change` 執行受限 Python 測試並產出可核對的差異。`DelegationService` 有專員交辦，外部 CLI 另經來源分級、檔案快照及隔離執行。`apps/adapter/src/http/agents.ts:154,215`、`apps/adapter/src/runs/assistant-project-folders.ts:149,301,342`、`apps/adapter/src/runs/workflow-coding.ts:16,35,55`、`apps/adapter/src/runs/delegation.ts:282,317`。現有測試 `tests/contract/assistant-project-folders.test.ts:25,110`、`tests/e2e/assistant-project-browser.test.ts:112`、`tests/e2e/capabilities.test.ts:566`、`tests/e2e/delegation.test.ts:453`、`tests/e2e/external-helpers.test.ts:66,121`。 | **已驗證**，`/api/projects/` 依舊有 `default`／`secondary` 查找，助理資料夾綁定以助理為鍵。Project 尚欠獨立 ID、Agent 名單、預設分支、測試命令及 Session 歸屬。同一助理的兩個 Session 尚無涵蓋整次寫入工作的 Project 租約。`apps/adapter/src/main.ts:1264–1295`、`apps/adapter/src/runs/agent-ledger.ts:9–19`。 |
| Sales 從 Telegram 收集資訊 | `TelegramRouter` 已分派 BI 收件、狀態與補件。BI 服務保存來源歸屬並移交人工 Review。另一條 `/run` 路徑已有表單、輸入確認與 checkpoint，目前由 `main` bot 分支接入。`apps/adapter/src/telegram/router.ts:45–91`、`apps/adapter/src/bi/service.ts:252–265`、`apps/adapter/src/telegram/workflow-flow.ts:167–209`。現有測試 `tests/integration/telegram.test.ts:283,535,647`、`tests/e2e/capabilities.test.ts:289`。 | **需實機測試**，一則合成訪談或連結由指定 Sales bot 固定觸發核准版本，回傳草稿、來源及待確認欄位，並在重啟、重送及回覆失敗後找回同一 Run。現有 `/run` 成功回覆大多只顯示完成訊息。 |
| 助理從首頁執行 workflow | Gateway 對話已有 `oep_workflow_run`，列出助理獲授權的 workflow。缺參數或有 checkpoint 時提供 `workflow_form` 卡轉入 Web 表單。`WorkflowService` 在建 Run 前驗證核准摘要與參數。表單已有進度、日誌、checkpoint、結果與下載。`apps/adapter/src/http/chat.ts:802–865`、`apps/adapter/src/http/capabilities.ts:135–177`、`apps/web/src/app.js:237–242`、`apps/web/src/capabilities.js:499–566`。現有測試 `tests/e2e/capabilities.test.ts:82,423,496,739`。 | **已驗證**，直接工具呼叫等待 `job.done`，表單開跑走 `owner` 授權路徑。**需實機測試**，同名版本選擇、首頁重新開啟後的執行狀態與下載，以及合成 RF log → 可開啟的 XLSX。現有合成 XLSX 驗收走獨立工作簿流程。`apps/adapter/src/http/chat.ts:850–852,934–944`、`apps/adapter/src/http/capabilities.ts:169–177`、`tests/e2e/web-http.ts:86–119`。 |
| 維護者由 Main Agent 管理能力 | 內建 `oep-skill-creator` 可引導起草、提供測試案例及人工匯入。能力頁已能匯入 ZIP／資料夾、逐助理啟用、檢查及核准已安裝 Skill 的文字修訂。Workflow 另有 SOP 轉草稿、試跑與核准。`apps/adapter/default-skills/oep-skill-creator/SKILL.md:8–13`、`apps/adapter/src/http/capabilities.ts:72–100,124–155`。現有測試 `tests/contract/capability-revisions.test.ts:20,53`、`tests/e2e/capabilities.test.ts:653,739,875`。 | **已驗證**，修訂可見 `previous`，恢復前版仍需新增 API 操作。既有 Skill 的 `check` 是解析與差異檢查。**需實機測試**，首裝前草稿隔離、樣本執行、核准後原有 Session 下一回合載入及恢復前版。`apps/adapter/src/runs/capability-library.ts:228–275`。 |

## OpenCode 執行合約

| 項目 | 已驗證（以 OEP 的實作為準） | 需實機測試 |
| --- | --- | --- |
| 啟動 | `Start-OEP.ps1` 起 Node 24 Web launcher。`supervise` 核對固定 `v2.3.2` 的 binary、OpenAPI、SDK 與 lockfile，再經每使用者 mutex／Windows Job 啟動 `serve --stdio --hostname 127.0.0.1 --port …`。啟動檢查 API 版本、Session 端點與未認證 401。`scripts/windows/Start-OEP.ps1:31–53`、`apps/launcher/src/supervisor.ts:46–105`、`scripts/windows/runtime-job.ps1:9–40`、`scripts/windows/runtime-worker.mjs:13–18`、`config/opencode.pin.json:2–17`。 | 1.0.10 乾淨 Windows 安裝的重開、單一 Job 與程序清理。現有測試 `tests/e2e/windows-launch.test.ts:64–97`。 |
| 工作目錄 | 程序 cwd 為 `server-*/workspace`，Web 的 OpenCode profile 固定於 `web/profile`。Session 的 `location.directory` 為相應 OEP 工作區的 `model-work/<session-id>`，附件在 `sessions/<session-id>/attachments`。受控回合檔案在 `model-work/<session-id>/generated/<run-id>`，已驗證下載再按產物類型查各自台帳。`apps/launcher/src/web.ts:52–69`、`apps/launcher/src/job-object.ts:9–14`、`apps/launcher/src/supervisor.ts:70–90`、`apps/adapter/src/http/chat.ts:183–205,306–321,998–1011`、`apps/adapter/src/runs/controlled-files.ts:51–56,84`。 | 兩個 Session 重開後能否保留各自工作內容及附件，並依授權讀取同一 Project 的最新檔案。 |
| Session | Gateway 路徑獨立保存 OEP UUID 與 OpenCode ID，從 OpenCode 取對話，從 OEP `web_turns` 取執行狀態。送出使用固定 submission ID，結果未知先查 inbox／訊息。外部模型來源另有外部執行及本機訊息投影。`apps/adapter/src/opencode/sessions.ts:13–25,43–62`、`apps/adapter/src/http/chat.ts:342–356,393–407,502–511`、`apps/adapter/src/runs/web-store.ts:1030–1058,1095–1120`。 | 1.0.10 升級後舊 Session 原路徑、已驗證產物與 SSE 重連。現有測試 `tests/e2e/sse-recovery.test.ts:60–80`。 |
| Agent | OpenCode template 只有 OEP 允許選用的 `inspector`／`workbook`，`Chat.create` 同時解析 OEP 台帳的助理及 workspace，依入口重算 grants。基礎政策拒絕原生任意 shell/edit，能力經 broker、回合票券及即時授權。Project 入口若沿用普通 Web 權限，開發必須經受控 worker 或 helper。`config/opencode.example.jsonc:2–21`、`apps/adapter/src/http/chat.ts:234–256,284–319,896–904`、`apps/adapter/src/opencode/permissions.ts:24–54`。 | Project 允許的 Agent、資料分級、CLI 選用與拒絕案例。合成首版用 Gateway 跑過一條固定開發流程。 |
| Skill | launcher 停用 project config 和 Claude Code 探索，指定 `./oep-skill-library`。建立 Session 與每個 Gateway 回合都投影已授權的 `SKILL.md`，異動時依 location 查 `skill.list`，再更新 Session permissions。資源另走受控 `oep_file_read`。目前就緒及在途權限檢查以名稱為基礎。資源讀取會查當前安裝資料，同名版本更新存在文字與資源混用的風險。`apps/launcher/src/supervisor.ts:29–43,83–90`、`apps/adapter/src/runs/capability-library.ts:378–392,521–547`、`apps/adapter/src/http/chat.ts:314–319,738–766,870–874`。 | 固定版 OpenCode 同名 Skill 變更、撤權與回復後的實際內容，涵蓋已開 Session、新 Session 與正在跑的回合。 |

## 1.0.10 接點

以下是本機各 branch tip 的**已驗證**範圍。合併後的組合行為皆**需實機測試**。

| 分支／證據 | 對核心計畫的影響 |
| --- | --- |
| `fix/bi-owner-feedback-1126`／`integ/1.0.10` 觀察時同為 `103f573`，BI 主要變更 `b37f790`。`tests/e2e/bi-plugin.test.ts:1713,2220,2430`（`b37f790`）。 | Phase 3 接既有 BI 來源、卡片與人工審查。BI 擷取 Skill 草稿有自己的外掛資料契約，Phase 4 的平台 Skill 要走 Capability Library。 |
| `feat/telegram-bi-without-plugin` `4bfe99d`，`apps/adapter/src/bi/service.ts:138,294`、`tests/e2e/bi-plugin.test.ts:1827`（該 ref）。 | 已有缺少或停用外掛的原文保留與 `pending_plugin`，可從 BI 頁恢復處理。Phase 3 接續同一來源及狀態。 |
| `feat/panel-pdf-html-preview` `e389e58`，`apps/web/src/document-preview.js:85,124–135`、`tests/e2e/document-previews-browser.ts`（該 ref）。 | Phase 1 的產物面板可沿用 PDF、sandboxed HTML 與外部 URL 閱讀入口。XLSX 驗收仍需查內容及下載收據。 |
| `feat/assistant-web-tools` `17fccbf`，`apps/adapter/migrations/023_web_tools.sql`、`apps/adapter/src/opencode/web-tools.ts:35`、`tests/e2e/web-tools.test.ts`（該 ref）。 | 逐助理授權的讀網頁與搜尋供首頁問答使用，包括本機瀏覽器搜尋。Sales 連結收件仍走 BI／通道授權。Phase 1–4 新增 Web schema 前，先按整合結果選擇 migration 編號。 |
| `fix/share-sign-in-feedback` 觀察時為 `a2dc281`，與 1.0.9 交接提交相同。現有表單見 `apps/web/src/share-platform.js:76–106,570–586`。 | 登入修正列為 1.0.10 的待整合介面。Phase 4 本機先行，市場匯入的唯讀來源仍遵守 `revision-source-readonly`。 |

## 分期交付、驗證與回退

下列命令採 repo 目前 `package.json`。預定的 Windows 驗收使用固定版資產、合成 gateway、假 bot 及獨立資料目錄。需要安裝／升級腳本的情境在乾淨 VM 用合成資料副本執行。命令中標「新增」的檔案待實作。

### Phase 0 — 凍結 1.0.10 基準

- **沿用介面與變更檔案。** 採用 `scripts/windows/Start-OEP.ps1`、`WebStore` 遷移、`tests/e2e/web-http.ts`、`web-browser.test.ts`、`sse-recovery.test.ts`、`upgrade-rollback.test.ts`。只補 `docs/validation/` 基準與缺少的驗收 fixture。
- **工作順序與相容性風險。** ① 固定 1.0.10 整合 SHA、資產及 schema ② 用合成資料記錄建立及重開 Session、上傳及下載、失敗與未知狀態 ③ 以合成 v22 副本核對升級前後 Session ID、歸屬、附件路徑及產物摘要。**已驗證**，legacy roots 仍用於定位舊 Session。**需實機測試**，舊資料經 1.0.10 升級仍能靠原 ID 開啟。`apps/adapter/src/runs/web-store.ts:188–218,661–669`、`docs/HANDOFF.md` 的 1.0.9 段落。
- **測試與回退。** 現有命令為 `npm run test:e2e:windows`、`npm run test:e2e:web`、`npm run test:upgrade`。新增基準斷言於 `tests/e2e/upgrade-rollback.test.ts`，以 `npm run test:upgrade` 執行。基準階段只有文件與 fixture，演練採維護工具成套復原舊程式及 Web／OpenCode profile 資料快照。

### Phase 1 — 首頁 workflow

- **沿用介面與變更檔案。** 採用 `oep_workflow_run`、`WorkflowService`、核准摘要、Workflow 產物下載與 AEP 表單／checkpoint。改 `http/chat.ts`、`http/capabilities.ts`、`runs/workflow-{service,store}.ts`（皆在 `apps/adapter/src/`）及 `apps/web/src/{app,capabilities,workflow-form}.js`。資料關聯用下一個可用 migration 附加欄位或關聯表。
- **工作順序與相容性風險。** ① 以 grant、完整 workflow ID 和版本摘要列候選，同名由使用者選定，缺參數沿用表單 ② 啟動時持久保存來源及 Run ID，首頁卡用該 ID 查狀態與下載，處理送出結果未知與雙擊 ③ 用合成 RF log 透過受控 worker 產 XLSX，核對 workbook 結構、欄位及雜湊後寫成功狀態。**已驗證**，現有 workflow 有步驟／輸出驗證及下載檔案核對，工作簿回合另有產物發布。**需實機測試**，RF fixture 損壞必須留固定失敗碼且無成功下載。表單接手後仍要重驗 grant、版本及來源工作區，避免 `owner` 路徑取得額外檔案授權。`apps/adapter/src/runs/workflow-service.ts:347–386,663–707`、`apps/adapter/src/runs/web-workbook.ts:13–27`。
- **測試與回退。** 現有命令為 `npm run test:e2e:capabilities`、`npm run test:e2e:excel:synthetic`、`npm run test:e2e:browser`。新增首頁的同名、缺參數不建 Run、重送、重開與壞 XLSX 案例至 `tests/e2e/capabilities.test.ts`，執行 `npm run test:e2e:capabilities`。停用新增首頁入口並核對已開始的 Run，沿用能力頁及舊下載。若需退 binary，用升級前成套快照。

### Phase 2 — Project 與開發 Session

- **沿用介面與變更檔案。** 採用 `ProjectFolders` 的 ACL、檔案身分、差異與回復、Coding Change 的 Python worker、既有 `DelegationService`。改 `apps/adapter/src/{main.ts,http/chat.ts,http/agents.ts,runs/web-store.ts,runs/assistant-project-folders.ts}`、`apps/web/src/{app,agents}.js`，新增 Project 台帳與向後相容的 Session 關聯 migration。
- **工作順序與相容性風險。** ① 記錄 Project ID、正規化 repo／資料夾身分、Agent grants、測試命令及預設分支，首頁與 Main Agent 共用需確認的綁定入口 ② Session 綁定 Project 與 Agent，先用固定 Python 測試及 staging，把 diff、測試結果與交接存於 Session ③ 以資料夾身分為鍵保留寫入工作租約，重啟先比對申請、測試及檔案收據再釋放，遠端與外部幫手沿用審查 ④ 利用現有交辦工具做一次唯讀 diff review。**已驗證**，現有寫入權為助理綁定，`busy` 保護 `applying`／`reverting`。保留 legacy Session 歸屬與舊資料夾綁定，避免換綁後原 Session 隱式取得另一個 repo 的寫入權。**需實機測試**，跨 Session、同一實體目錄的不同路徑，以及崩潰重啟的拒絕／排隊。`apps/adapter/src/runs/assistant-project-folders.ts:149–168,197–235,342–394`。
- **測試與回退。** 現有命令為 `node --test tests/contract/assistant-project-folders.test.ts`、`npm run test:e2e:browser`、`npm run test:e2e:delegation`、`npm run test:e2e:external-helpers`。新增 Atlas 類 fixture 的兩 Session、改綁、過期租約及唯讀委派檢查至 `tests/e2e/assistant-project-browser.test.ts`，執行 `npm run test:e2e:browser`。停止新綁定及新租約，既有差異先對帳，透過 `ProjectFolders.apply(..., 'revert')` 在基準雜湊相符時回復。Repo 自行備份，OEP 快照只負責平台資料。

### Phase 3 — Telegram 收件

- **沿用介面與變更檔案。** 採用 `ChannelSpool`、`agent_work_items`、Telegram router、`WorkflowService`、BI 來源歸屬及人工 Review。改 `apps/adapter/src/telegram/{router,dispatch,service,workflow-flow}.ts`、`apps/adapter/src/runs/{workflow-service,workflow-store}.ts`。接續 1.0.10 BI 的 `pending_plugin` 與恢復入口。
- **工作順序與相容性風險。** ① 決定 Sales 帳號／助理／核准版本的固定綁定，保留現行 `/run` 與補件 ② 以 `(account_id, event_key)` 加固定用途鍵讓 workflow 的建立與來源收據可重入，重啟由此找回 Run，保存綁定 revision 和原 topic ③ 產生欄位、原始來源與待確認事項，有 BI 目標時移交既有 Review ④ 狀態顯示執行與投遞結果，重送只觸發原 outbox。**已驗證**，通道去重與 work item 已持久化，但 `/run` 先寫表單 running，再建 Run，之後才保存 Run ID，通道去重與 checkpoint claim 涵蓋各自操作，跨步驟的建 Run／保存關聯仍缺持久對帳。429 有延後重送，未知投遞保留 `indeterminate`，現行 `resend` 僅對 legacy main／BI 帳號開放。**需實機測試**，建 Run 後、存關聯前與 Telegram 接受後中斷，專用 bot 各自恢復。`apps/adapter/src/channels/spool.ts:8–27,70–84,111–155`、`apps/adapter/src/telegram/dispatch.ts:111–129`、`apps/adapter/src/telegram/workflow-flow.ts:167–180`、`apps/adapter/src/telegram/poller.ts:135–150`、`apps/adapter/src/telegram/inbox.ts:169–177`。
- **測試與回退。** 現有命令為 `npm run test:telegram`、`npm run test:e2e:capabilities`、`npm run test:e2e:bi-plugin`。新增事件重送、同 update ID 不同 bot、回覆失敗及工作已完成後只重送 outbox 的案例至 `tests/integration/telegram.test.ts`，執行 `npm run test:telegram`。撤下固定觸發綁定後先對帳既有工作，保留 cursor、事件、原文與 outbox。未知送達由維護者確認再送。

### Phase 4 — Main Agent 草擬並啟用 Skill

- **沿用介面與變更檔案。** 採用 `oep-skill-creator`、`parseSkill`、Capability Library 修訂與逐助理 grant、`projectSkills` 及能力頁。改 `apps/adapter/src/{http/capabilities.ts,http/chat.ts,runs/capability-library.ts,runs/web-store.ts}`、`apps/web/src/skill-details.js` 與新增 migration。首版採純文字 Skill 與合成樣本。
- **工作順序與相容性風險。** ① 新 Skill 草稿放 OEP 所有的平台草稿區，授權 Main Agent 只提交提案 ② 對固定草稿摘要跑靜態檢查及隔離樣本測試 ③ 由擁有者核准同一摘要，交易內安裝及更新指定 grant，保存已安裝版本、資源摘要與測試收據 ④ 以受控操作恢復已驗證版本或撤銷第一次啟用，重算 grants、核驗實際載入文字，再重跑既有 workflow。**已驗證**，`skill_revisions.name` 外鍵要求已有 `installed_skills`，所以首裝前草稿需獨立狀態。既有 `previous` 保存 `SKILL.md`，現有修訂保持其餘資源。**需實機測試**，核准／投影中斷、同名快取與跨回合版本變更。第一版以回合邊界切換，正在執行的 Skill 資源與文字需固定同一版本，或於變更時中止後對帳。`apps/adapter/migrations/019_capability_revisions.sql:1–11`、`apps/adapter/src/runs/capability-library.ts:242–275,378–392`。
- **測試與回退。** 現有命令為 `node --test tests/contract/capability-revisions.test.ts`、`npm run test:e2e:capabilities`。新增「草稿無 grant、核准摘要改動、安裝失敗、同名版本更新及回復」至上述合約與 e2e 測試，執行同兩個命令。功能回退先恢復前版或關閉新 grant，保留草稿與審計收據。OEP 設定先開各既有設定入口，等首個 Skill 閉環通過，再定義哪些設定可由 Main Agent 提案。

### 本次重跑

Windows、Node `v24.14.1`，以合成暫存資料重跑三個合約檔，**6/6 通過**。

```powershell
node --test tests/contract/opencode.test.ts tests/contract/capability-revisions.test.ts
node --test tests/contract/assistant-project-folders.test.ts
```

Project 測試程序採環境變數允許清單。本次實機驗收範圍限上述六個合約案例。Windows launcher、瀏覽器、真 Gateway、Telegram 與 1.0.10 組合行為以原始碼和既有測試斷言核對。

## 與計畫的分歧與建議

1. **首頁直接沿用已核准的 workflow 路徑。** Phase 1 交付選版本、輸入銜接、Run 關聯及 XLSX 驗收即可。擁有者需確認首版是否接受先以 Web 表單接手含 checkpoint 的流程，以及是否要在首頁直接續填 checkpoint。
2. **Project 負責 repo，Main Agent 負責選擇與提案。** Session 保有現用 `model-work`、附件及對話，Project 綁定原 repo。平台草稿以提案 ID 定位，workflow 產物保存在 `<web-root>/workflow-output/<run-id>`。`apps/adapter/src/runs/workflow-service.ts:83,445–449`。首版建議用既有的審查後套用、固定測試和唯讀交辦。擁有者需確認 Atlas 類驗收接受先在受控 staging 開發再套用，以及是否納入既有 Git `direct` 模式。一般 shell、外部 CLI 和 worktree 牽涉不同的寫入與隔離範圍，可依首版結果再決定。
3. **Run 和 Session 維持不同生命週期。** 一個 Session 有多個回合 Run，一回合可發起多個 workflow Run，能力頁或 Telegram 也可建立沒有 Session 的 workflow Run。建議 workflow 台帳持久保存可空的 `sourceSessionId`、`sourceTurnRunId`、`projectId`，另記入口、來源事件或請求鍵及版本摘要。表單接手補來源關聯，checkpoint 續行保留原 Run ID，活動記錄重用兩種執行台帳。`apps/adapter/src/runs/web-store.ts:1095–1120`、`apps/adapter/src/runs/workflow-store.ts:11–13,106–108,129–147`。
4. **Telegram 驗收同時看工作與投遞。** 收件去重沿用原帳號與 event key，新增 workflow 來源對帳及專用 bot 的投遞狀態。擁有者需確認 Sales bot 固定版本是否先只回傳草稿與來源，BI 發布一律經現行人工 Review，以及未知送達是否採人工重送。
5. **Skill 首裝與修訂共用核准規則。** 先交付單一 Main Agent、純文字 Skill、固定樣本、明確 grant、恢復舊版本。擁有者需確認首批模板及其樣本驗收條件，並決定回復應套用於下一回合，或要求同時中止使用舊版本的在途工作。

建議先以 1.0.10 整合 SHA 凍結 Phase 0，再用 Phase 1 的合成 RF workflow 驗證 Run 關聯與產物契約。之後依 Phase 2 → 3 → 4 擴充，先與另一份獨立審查對齊上列五項，將仍有取捨的選項交擁有者決定。
