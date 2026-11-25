# OEP 基本功能開發計畫：Claude Code 設計審查

2026-11-26｜審查對象 `docs/plans/OEP-CORE-DEVELOPMENT-PLAN.md`｜程式基準 main `2a071e3`｜審查者 Claude Code（與 Codex 獨立進行）

## 0. 結論摘要

1. **四個情境大多已有可用的程式路徑**，計畫不必新建平行機制。首頁執行 workflow（`oep_workflow_run`）、Telegram 去重與回覆外送箱、Skill 修訂草稿、專案資料夾審核後套用都已上線並有測試。計畫應改寫成「補缺口」，不要寫成「新建」。
2. **最大的落差在 Phase 2。** 計畫假設「Project 選 Agent、開 Session 用 OpenCode 開發」。實際上 OEP 的 OpenCode session 預設全部拒絕，只開放 `oep_*` 受控工具（`apps/adapter/src/opencode/permissions.ts:24-40`），不會直接改檔或跑測試。真正寫程式的是兩條路：外部 coding 幫手（Codex／Claude Code／Cursor，在暫存副本上工作），以及 `coding/change` workflow。產出一律先變成「提案」，再經審核套用到專案資料夾。另外，Project 在程式裡目前只是「助理的一個屬性」（每個助理最多一個資料夾），還不是獨立實體。
3. **Run 與 Session 的關聯是首頁 workflow 的主要缺口。** `workflow_runs` 沒有 session、turn 欄位，也沒有存輸入值（`apps/adapter/migrations/015_workflow_runs.sql:1-14`）。程式裡至少有 5 種「Run」概念，計畫第 4 節的 Run 合約需要先對應到它們。
4. **Skill 啟用與回復：** 草稿不可見、核准才生效、不需重啟，這三點已驗證。但沒有「回復上一版」的 API（舊版有保存，`previous` 狀態），沒有「從樣本產生 Skill」（R20 未做），而且「check」只做格式解析，不跑樣本測試。
5. **Telegram 發現一個實際缺陷：** 新增的 bot（`telegram-<uuid>`）在工作台按「重送」一定失敗（`apps/adapter/src/telegram/inbox.ts:170` 只接受 `main`／`bi`）。這直接影響 Phase 3 的驗收「回覆失敗可重送」。
6. **已執行的唯讀測試：** 7 個契約測試檔，32 項全數通過（細節見第 1 節）。e2e 測試需要 OpenCode 資產與獨占環境，本次沒有跑，相關結論標為「需實測」。

## 1. 審查範圍與方法

- 已讀：計畫全文、`docs/HANDOFF.md`、`docs/DECISIONS.md`（重點：2026-11-22 多助理、2026-11-23 能力集中、2026-11-24 Workflow 與專案資料夾）、`docs/TASKS.md`、`docs/design/ASSISTANT_PROJECT_FOLDER.md`、`docs/PHASE3_REQUIREMENTS.md` 4.9。`docs/REQUIREMENTS.md` 與 `docs/ARCHITECTURE.md` **不存在**，以 `PHASE3_REQUIREMENTS.md` 與 `ARCHITECTURE_DECISIONS.md` 代替。
- 程式證據：本人直接讀碼，加上 4 個唯讀探查子代理。子代理回報的關鍵行號都經本人抽查。
- 已執行的測試：在乾淨的 `OEP_DATA_DIR`（暫存目錄）下執行 `node --test`，涵蓋 `tests/contract/{workspace,opencode,capability-revisions,assistant-project-folders,dispatcher,telegram-setup,agent-ledger}.test.ts`。結果 **32 tests、32 pass、0 fail**。
- 進行中分支（視為近期狀態）：
  - `integ/1.0.10`（tip `40a477e`）已含 `feat/telegram-bi-without-plugin`、`feat/panel-pdf-html-preview`、`fix/bi-owner-feedback-1126`、`feat/assistant-web-tools`。
  - `t3/share-sign-in-feedback`（Marketplace 登入）沒有超出 main 的提交。

標記方式：**[已驗證]** 表示有 file:line 或測試證據；**[需實測]** 表示要在實機或 e2e 環境確認。

## 2. OpenCode 在 OEP 中的實際行為

| 項目 | 實際行為 | 證據 | 狀態 |
|---|---|---|---|
| 版本 | 釘選 `v2.3.2`，啟動時比對 binary、OpenAPI、client hash，並驗證 `--version` | `config/opencode.pin.json`；`apps/launcher/src/supervisor.ts:51-67` | [已驗證] |
| 啟動 | 每個使用者一個 runtime（mutex `Global\OEP.Runtime.<sid>`），在 Windows Job 內執行 `opencode serve --stdio --hostname 127.0.0.1 --port <隨機>` | `scripts/windows/runtime-job.ps1:9-27`；`runtime-worker.mjs:15`；`supervisor.ts:19-25,81-91` | [已驗證] |
| 設定 | 不寫檔，整份經 `OPENCODE_CONFIG_CONTENT` 傳入；專案層 `opencode.json` 停用（`OPENCODE_CONFIG_PROJECT_DISABLE=1`） | `supervisor.ts:29-44,83-91` | [已驗證] |
| 重啟 | 使用者觸發重啟會重新拉起；OpenCode 自行崩潰時 OEP 直接結束，不會自動重啟 | `apps/launcher/src/web.ts:56-99`（`:87` throw）；`apps/adapter/src/main.ts:275-290` | [已驗證] |
| 工作目錄 | 一個 server 服務全部 session。每個會話的 OpenCode `location.directory` = `<助理根>/model-work/<sessionId>`，附件放在 `<助理根>/sessions/<sessionId>`。主助理的根是 `web/`（舊版 `web/secondary`），其他助理是 `web/agents/<id>` | `apps/adapter/src/http/chat.ts:193-205,304-316`；`opencode/sessions.ts:13-19` | [已驗證] |
| Session | `web_sessions.upstream_id` 一對一對應 OpenCode session；重開時從 SQLite 重建對應表。重啟時進行中的回合標為 failed／indeterminate，不會重送 | `migrations/002_attachments.sql:1-7`；`main.ts:207-209`；`chat.ts:167-180` | [已驗證]；重開後續聊 [需實測]（沒有對應測試） |
| Agent | OpenCode 只有 `workbook`、`inspector` 兩個 agent。各助理的差異（名稱、指示、模型、權限）由 OEP 注入提示詞與 permission，而不是 OpenCode agent | `config/opencode.example.jsonc:9-20`；`chat.ts:245-257,789-808` | [已驗證] |
| 權限 | 預設全部拒絕，只開 `oep_*` 工具、`skill:<name>`、知識、workflow、交辦。工具票券一次性；只走 SSE | `permissions.ts:24-40`；`opencode/tool-tickets.ts`；DECISIONS 2026-11-22 | [已驗證] |
| Skill 載入 | 設定 `skills: ['./oep-skill-library']`。每次建 session、每回合前，把該助理已啟用的 Skill 寫到 `model-work/<sid>/oep-skill-library/<name>/SKILL.md`，未授權的刪除；有變動時等 `skill.list` 最多 3 秒。**不需重啟**（模型與自訂 MCP 才需要） | `supervisor.ts:38`；`runs/capability-library.ts:23,521-548`；`chat.ts:314-315,748-754`；`tests/e2e/capabilities.test.ts:875` | [已驗證] |

**對計畫的含義：**

- 「選擇 Agent」在 OEP 對應的是「選擇助理」，加上助理的模型來源（Gateway 或外部 CLI），而不是 OpenCode agent。
- 「Session 的工作目錄」永遠是 OEP 管理的目錄，不會是使用者的 repo。

## 3. 四個使用情境對照

| 情境 | 目前路徑（證據） | 缺口 |
|---|---|---|
| 工程師 Project 開發 | 為助理設定專案資料夾（`runs/assistant-project-folders.ts:149-187`），模型來源選外部 CLI。回合需逐次確認（`chat.ts:464-467`），CLI 在副本上執行（`runs/external-copy.ts:55-63`）。變更經 `assistantProjects.stage(..., 'helper')` 變成提案（`chat.ts:621-627`），擁有者看差異後套用或退回（`assistant-project-folders.ts:342-396`）。Gateway 路徑則只有 `coding/change` workflow（`workflow-service.ts:553-575`，限 Python `unittest`） | Project 不是獨立實體；沒有測試指令與預設分支欄位；單一提案上限 48 檔、2 MiB（`:26-27,306`）；外部 CLI 正式啟用需擁有者完成專用帳號與 CLI 登入（TASKS P1）[需實測] |
| Sales 經 Telegram | BI bot：來源存入 `bi_sources`，最後一律進入 `awaiting_review`；Telegram 不可發布（`bi/service.ts:94-97,305-347`；`telegram/router.ts:86`）。聊天 bot：`/run ns/name@ver` 會帶出表單與檢查點（`telegram/workflow-flow.ts:63-64,173-178`；`tests/e2e/capabilities.test.ts:289`） | 純文字或連結**不會**自動建立 workflow Run，必須用 `/run`；新增 bot 無法重送；BI bot 綁死 `agent_id='bi'`（`channels/accounts.ts:37`） |
| 助理在首頁跑 workflow | 主助理有 `oep_workflow_run`（`permissions.ts:9`；`opencode/broker-mcp.ts:27-28,58-61`；`chat.ts:832-866`）。缺參數時回傳 `workflow_form` 卡片（`chat.ts:854-862`），送出後走 `fromChat`（`apps/web/src/capabilities.js:341`）。輸出可下載（`main.ts:359-364`） | 只能用精確 ID 呼叫，沒有名稱查找與同名選擇；workflow metadata 用字串截斷到 12,000 字元，可能截出無效 JSON（`chat.ts:802-807`）；run 不記錄 session／turn；在回合內同步執行，預設 90 秒預算（`workflow-service.ts:38`）；從聊天啟動不能有檢查點（`:371`） |
| 維護者請 Main Agent 管能力 | 擁有者可在「能力」頁做 Skill 修訂：draft→checked→installed，舊版轉 previous（`capability-library.ts:228-277`）；Workflow 草稿→預覽→以 digest 核准（`workflow-store.ts:79-88`）；SOP→Workflow 草稿（`workflow-authoring.ts:98-144`） | Main Agent **沒有**任何能力管理工具，所有操作都是擁有者的 HTTP API；沒有 R20；沒有回復 API；check 不跑樣本；上傳的新 Skill 直接安裝，沒有草稿（`capability-library.ts:184-186`） |

## 4. 對齊主題

### 4.1 首頁 Main Agent 與 Project 的邊界

- **[已驗證]** Main Agent = 內建 `main`，角色是 orchestrator，唯一且不可刪除（`migrations/003_agent_ledger.sql:19-25`）。首頁預設開啟它最近的會話（`apps/web/src/app.js:2964-2966`）。它可以交辦給專職助理，只有一層（`runs/delegation.ts:252-266`；DECISIONS 2026-11-22）。
- **[已驗證]** 主助理的設定頁也有「專案資料夾」分頁（`apps/web/src/agents.js:7,477`，未排除 builtin）。也就是說，**主助理本身目前就能綁 repo**，與計畫「改 repo 要進 Project」的邊界衝突。
- **命名衝突：** 程式裡的 `ProjectID`（`web-store.ts:36`）是舊版「日常／獨立資料夾」（`default`／`secondary`），`projectFolder` 則是助理屬性。計畫的「Project」若成為新實體，需要先統一名詞。
- **建議：** 首版把「Project」定義為「綁了專案資料夾的專職助理」。Main Agent 不綁資料夾（在 UI 隱藏或停用），改 repo 時交辦或引導使用者切換到該助理。這樣能沿用現有的單一寫入者、ACL、審核套用與交辦機制，不必新建資料表。缺點：一個 Project 只能對應一種模型來源與一組設定；若要「同一 repo 多個 Agent」，可以多建幾個助理，其中一個寫入、其他唯讀，現行機制已支援（`assistant-project-folders.ts:166-167`）。

### 4.2 Workspace 歸屬（實際路徑）

| 計畫用語 | 實際落點 | 證據 |
|---|---|---|
| Session 工作區 | `web/[agents/<id>/]{sessions,model-work,artifacts}/<sessionId>` | `chat.ts:193-205,306-313`；`main.ts:1388-1393` |
| Run 工作目錄 | Workflow：`web/workflow-output/<runId>/`（預覽不寫檔）；Excel D08：`mkdtemp work-*`；外部幫手：`%ProgramData%\OEP-ExternalHelper\runs\<runId>`（備援為 `web/agents/<id>/external/<runId>`）；交辦檔案：`web/delegation-handoff/<id>` | `workflow-service.ts:83,445-452`；`runs/excel.ts:21-25`；`external-copy.ts:55-63`；`delegation-handoff.ts:21` |
| 平台草稿區 | **沒有目錄**。Skill 草稿存在 SQLite `skill_revisions.source_md`，Workflow 草稿存在 `imported_workflows`／`workflow_revisions` | `migrations/019_capability_revisions.sql:1-19` |
| Project 工作區 | 使用者自己的資料夾。只有 owner 端的套用服務會寫入，OpenCode 與幫手只讀副本 | `ASSISTANT_PROJECT_FOLDER.md:3,19`；`assistant-project-folders.ts:263-271,342-396` |

**建議：** 計畫的「平台草稿區」沿用 SQLite 修訂表，不另開檔案目錄。樣本測試在臨時 session 或 workflow 預覽中執行（預覽本來就不寫檔）。這樣備份、遷移、回復都沿用既有機制。

### 4.3 Run 與 Session 的關係

**[已驗證]** 程式中至少有 5 種「Run」：

1. 聊天回合的 `RunRecord`，經 `web_turns(session_id, run_id)` 連到 session（`packages/contracts/src/run.ts:1-54`；`migrations/002_attachments.sql:18-21`）。
2. `WorkflowRun`（`workflow-store.ts:7-13`），**沒有 session 連結，也沒存輸入值**。
3. 派送器的 `agent_work_items`，可選欄位 `run_store/run_id` 指回第 1 種（`runs/work-items.ts:22-38`）。
4. 交辦 `delegations`（`migrations/005_delegations.sql`）。
5. 外部幫手與 BI 擷取各自的 run 表。

聊天啟動的 workflow 只把 `{run, status, outputs, error}` 當作工具結果寫回對話（`chat.ts:851-852`）。

**建議：** 不要統一成一張大表。只新增一張可附加的連結表，例如 `workflow_run_links(run_id, session_id, turn_id, entry)`，再加一個輸入值摘要欄（只存雜湊與遮罩後的值）。計畫第 4 節的 Run 合約改寫成「各 run 表各自滿足的欄位對照」。注意：`feat/assistant-web-tools` 已佔用 migration `023`，新遷移要排在其後。

### 4.4 Skill 啟用與回復

- **[已驗證]** 草稿對聊天不可見：`grants()` 只讀 `installed_skills`（`capability-library.ts:378-381`），測試在 `tests/contract/capability-revisions.test.ts:41-43`。
- **[已驗證]** 核准時要求已 check、digest 一致、名稱不變、內容有變動（`:246-277`）。核准後下一回合就換成新文字（`chat.ts:748-754`），**包含已開啟的 session**。計畫寫的是「新 Run 選到新版本」，需要明確規定舊 session 是否跟著換版。
- **缺口：**
  - 沒有 `restore`（回復）動作（`http/capabilities.ts:83-100`）。
  - check 只解析 frontmatter。
  - 上傳新 Skill 跳過草稿，靠「逐助理啟用」充當上線閘門。
  - run 紀錄不記 Skill 版本。
  - Main Agent 沒有提案工具。

### 4.5 Telegram 去重與失敗回報

- **[已驗證] 去重：** `channel_inbound` 主鍵為 `(account_id, event_key=update_id)`，重複時 `ON CONFLICT DO NOTHING`（`channels/spool.ts:8-18,74-76`；`telegram/inbox.ts:47`）。offset 與訊息在同一交易寫入（`spool.ts:70-86`）。回合 ID 由 (account, update_id) 推導，重試時沿用同一個（`telegram/router.ts:15-18`）。
- **與計畫的差異：** 計畫寫「以訊息識別碼去重」，實際用 `update_id`。只收 `message`／`callback_query`（`poller.ts:109-112`），所以編輯訊息不會進來。使用者手動再傳一次同樣內容，會被視為新事件。
- **[已驗證] 失敗回報：**
  - 處理逾時 120 秒、最多 20 次，之後標記 `failed/intake-deadline` 並回覆使用者（`poller.ts:7-8`；`spool.ts:111-120`）。
  - 回覆走獨立外送箱 `channel_outbound`，**重送不會重跑 workflow**（`spool.ts:21-28,151-156`）。
  - 429 會自動重試；網路錯誤或 5xx 標為 `indeterminate`，需要人工重送（`poller.ts:143-148`），符合計畫「先對帳再重試」。
  - 工作台在 `/api/jobs` 列出 `failedIntakes`、`unresolvedDelivery`（`telegram/service.ts:144-158`）。
- **[已驗證] 缺陷：** `resend` 只接受 `main`／`bi`（`inbox.ts:169-171`），新 bot 的 account_id 是 `telegram-<uuid>`（`telegram/accounts.ts:254,345`），所以新 bot 的重送必定失敗。沒有測試涵蓋這條路徑。

## 5. 各 Phase 審查

### Phase 0：盤點與凍結

- **可重用：** 本文件與 Codex 的審查；`HANDOFF.md` 的完整關卡清單（23 項＋guard 7 項）。
- **需改檔案：** 只有文件：新增名詞對照表與基準結果紀錄。
- **相容風險：** 無。
- **最小工作項：**
  1. 合併兩份審查成共識版，請擁有者確認 4.1 的 Project 定義。
  2. 在 main 上跑一次基準並記錄通過數：`test:e2e:web`、`test:e2e:browser`、`test:e2e:capabilities`、`test:telegram`、`test:e2e:delegation`、`test:e2e:external-helpers`。
  3. 補 3 個缺少的測試：OpenCode 重啟後重開 session 繼續對話；`chat.ts:176-178` 重啟標記；`projectSkills` 單元測試。
- **測試命令：** `npm test`、`npm run test:contract`，以及上列 e2e。
- **回退：** 文件可直接還原；新增的測試只讀。

### Phase 1：首頁 workflow 執行

- **可重用：**
  - `oep_workflow_run` 與 broker（`broker-mcp.ts:27-61`）。
  - `workflow_form` 卡片（`chat.ts:66-77,854-862`）。
  - 授權（`workflow-store.ts:90-96`）、核准 digest（`:79-88`）、參數綁定（`workflow-definition.ts:256-269`）、完成檢查 `data_nonempty`／`files_nonempty`／`file_exists`（`:230-245`；`workflow-service.ts:681-695`）。
  - `coding/run-python` 步驟（`workflow-python.ts:12`），可用來產生 xlsx。
- **需改檔案：** `http/chat.ts`（查找與選擇、metadata 改成先 JSON 再截斷）、`runs/workflow-service.ts`、`runs/workflow-store.ts`、新 migration（≥024）、`apps/web/src/app.js`／`capabilities.js`（聊天內進度與結果卡）、`tests/e2e/capabilities.test.ts`。
- **相容風險：**
  - migration 編號與 web-tools 的 023 衝突。
  - Workflow 路由受 preview 開關控制（`main.ts:357-358`）。
  - 工具只在 `runtime.toolTickets` 開啟時提供（`chat.ts:251`）。
  - 回合內同步執行受 90 秒預算限制，長時間的 workflow 會逾時 [需實測]。
- **最小工作項：**
  1. 新增合成 RF log 轉 Excel 的 workflow fixture（Python 步驟，加上 `file_exists *.xlsx` 檢查）。
  2. 新增 run↔session 連結表與輸入摘要。
  3. 聊天啟動時遇到多個候選 workflow，回傳選擇卡片（沿用 `workflow_form` 卡片機制），不讓模型自行猜測。
  4. 修正 metadata 截斷問題。
  5. 聊天內顯示進度與失敗原因（錯誤碼對應 i18n 文案）。
  6. 評估改為非同步：先回「已開始」，完成後通知，可沿用交辦通知模式。
- **測試命令：** 既有的有 `npm run test:e2e:capabilities`（`:739` 聊天執行、表單、取消、預算）、`test:e2e:browser`、`test:e2e:web`、`npm test`。新增 3 項 e2e：缺少輸入時沒有 `workflow_runs` 列；xlsx 可用 openpyxl 開啟；檢查失敗時顯示 `workflow-check-failed`。
- **回退：** 新表只做附加，降版時忽略即可；功能放在 preview 開關後面；資料庫以 `test:upgrade` 的備份與還原流程回復。
- **假設：**
  - 「缺輸入時不開始」：[已驗證]，`bindWorkflowParameters` 在建立 run 之前就拋錯（`workflow-service.ts:368`）。
  - workflow 用的 Python 環境有 openpyxl：[需實測]。`tests/oracles/requirements.txt:3` 有列，但 AppContainer worker 的環境需要確認。

### Phase 2：Project 與開發 Session

- **可重用：**
  - 專案資料夾：綁定、ACL、單一寫入者、審核套用、git 直接寫入與還原、基準雜湊衝突偵測、中斷復原（`assistant-project-folders.ts:149-237,285-396`）。
  - 外部幫手的副本執行（`external-copy.ts`、`external-turn.ts:70-87`）。
  - 派送器：每個助理同時只有一個寫入工作（`work-items.ts:119-121`）。
  - 交辦（`delegation.ts:142-144`）。
- **需改檔案：** `assistant-project-folders.ts`（加測試指令與預設分支）、`migrations/022` 之後的新遷移、`http/agents.ts`、`apps/web/src/agents.js`（Project 入口）、`app.js`（首頁「進入 Project」）、`external-turn.ts`（把測試指令傳給幫手）。
- **相容風險：**
  - 若改成獨立的 Project 實體，會牽動 ACL 授予與收回的歸屬，以及 `assistant_project_folder_writer` 唯一索引（`migrations/022:11`）。風險高。
  - 提案上限（48 檔／2 MiB）不夠真實 repo 使用。
  - OpenCode 本身不能跑專案測試（權限全部拒絕）。Gateway 模型只能用 `coding/change`（Python `unittest`）。
- **最小工作項（假設採 4.1 的建議）：**
  1. 首頁加入「Project」入口，列出綁了資料夾的助理。
  2. 綁定時加上測試指令與預設分支欄位（只做附加）。
  3. 同一資料夾兩個 session 的提案衝突以 409 呈現並可重新產生。現行機制已拒絕，需要補 UI 說明。
  4. 決定是否放寬提案上限。
  5. 子任務交接：沿用 `oep_delegate_to_specialist`，限「查規格／分析測試／review diff」的唯讀任務。
- **測試命令：** 既有的有 `npm test`（`assistant-project-folders.test.ts:25,110`，限 win32）、`npm run test:e2e:browser`（`assistant-project-browser.test.ts:109-120`）、`test:e2e:external-helpers`、`test:e2e:delegation`。新增：同一 repo 兩個 session 的提案衝突 e2e；重開 session 後繼續並保留各自紀錄。
- **回退：**
  - 移除綁定時會收回 ACL（`http/agents.ts:212,226-227`）。
  - 直接寫入可退回（`:342-396`）。
  - 遷移比照 `v20→22` 的回滾測試模式。
  - 專案檔案不在 OEP 備份範圍內，升級不會動到。
- **假設：**
  - 「重疊寫入被拒或排隊」：[已驗證]（`:197-199,324-325,355-360`）。
  - 外部 CLI 能在副本內跑專案測試並回報結果：[需實測]，需要擁有者完成專用帳號設定。
  - Git worktree 首版不需要：[已驗證]，`apps/` 沒有使用 worktree，與計畫一致。

### Phase 3：Telegram 資訊收集

- **可重用：** 幾乎全部：spool 入站與出站、派送器、BI 審核邊界、`/run` 表單與檢查點、`/status`、`/supplement`、發布通知（`inbox.ts:149-161`）。
- **需改檔案：** `telegram/inbox.ts`（`resend` 改用 accountId）、`telegram/service.ts`（status 回傳完整 accountId）、`apps/web/src/jobs.js`、`telegram/router.ts`（每個 bot 可設定預設 workflow）、`channels/accounts.ts`。
- **相容風險：**
  - 須先合併 `feat/telegram-bi-without-plugin`。它改了 `router.ts`、`service.ts`、`dispatch.ts`、`bi/service.ts`，新增 `pending_plugin` 狀態，但 `telegramInboxVersion` 仍為 2。
  - 若要放寬 `bi_intake` 只能綁 `bi` 的 CHECK（`channels/accounts.ts:37`），需要 schema 遷移。
- **最小工作項：**
  1. 修正新 bot 無法重送，並補測試。
  2. 決定 Sales 情境走哪一條：BI 收件（已有審核），或專職助理加預設 workflow（新）。
  3. 若選後者，讓 bot 綁定的「預設 workflow」把純文字或連結轉成 `/run`，並沿用 `sourceKey ['telegram', accountId, update_id]` 去重。
  4. 失敗訊息附上可在工作台查到的 ID。
- **測試命令：** 既有的有 `npm run test:telegram`（`telegram.test.ts:283` 重複 update、崩潰、429；`:604` 外送獨立）、`test:e2e:capabilities`（`:289`）、`test:e2e:delegation`、`npm test`（dispatcher）。新增：新 bot 重送；同一 update 重送只產生 1 筆 `workflow_runs`；回覆失敗重送後 run 數不變。
- **回退：** 綁定有 `binding_revision`，改回舊版即可；修正 resend 屬純程式變更。
- **假設：**
  - 重送同一事件只形成一次執行：[已驗證]（`spool.ts:74-76`；`telegram.test.ts:283`）。
  - `test:telegram` 偶發 Probe deadline：[需實測]，TASKS 已列。

### Phase 4：Main Agent 管理 OEP 能力

- **可重用：** Skill 修訂狀態機與唯一索引（`migrations/019:10-11`）、草稿不可見、逐助理啟用、不需重啟、Shared Skill 唯讀（`capability-library.ts:231`）、Workflow 的 digest 核准、SOP 轉草稿。
- **需改檔案：**
  - `runs/capability-library.ts`：新增 `restoreSkill(name, revision)`、從樣本建立草稿 Skill。
  - `http/capabilities.ts`：`restore` 動作。
  - `opencode/permissions.ts` 與 `broker-mcp.ts`：Main Agent 的「提案」工具，只寫草稿。
  - `apps/web/src/skill-details.js`：回復按鈕與差異顯示。
  - `tests/contract/capability-revisions.test.ts`。
- **相容風險：**
  - 新 Skill 目前上傳即安裝。若改成先草稿，需要新的修訂狀態或「未啟用的 installed」語意，會影響 Share Platform 安裝流程（`share-platform/install.ts`）。
  - 核准後已開啟的 session 下一回合就換版（4.4）。
- **最小工作項：**
  1. 實作 `restore`：把 `previous` 複製成新的 installed 修訂，保留歷史。
  2. Main Agent 新增 `oep_skill_propose`，只產生 draft，核准仍由擁有者在 UI 操作。可參考 AEP 的 `aep_submit_skill`，經擁有者核准的模式。
  3. 樣本驗證：在臨時 session 載入草稿文字跑樣本，結果附在修訂上。
  4. run 紀錄寫入使用的 Skill 名稱與 digest。
- **測試命令：** 既有的有 `npm test`（`capability-revisions.test.ts:20,53`）、`npm run test:e2e:capabilities`（`:58` 修訂、`:875` 只載入已啟用的 Skill）、`test:share-platform`。新增：restore 後下一回合使用舊文字；Main Agent 提案在核准前不出現在 `skill.list`；無效 frontmatter 無法核准。
- **回退：** `restore` 本身就是回退機制；資料庫備份。
- **假設：**
  - 無效版本無法啟用：[已驗證]（`parseSkill` `:42-64`；`skill-revision-check-required` `:265`）。
  - 回復後既有 workflow 能重跑：[需實測]，因為 workflow 的 `oep/skill-instructions` 步驟讀的是目前安裝的文字。

## 6. 既有功能涵蓋、重複與衝突

| 既有功能 | 涵蓋的 Phase | 與計畫的關係 |
|---|---|---|
| 助理專案資料夾（審核後套用／直接寫入＋還原） | 2 | 已涵蓋寫入隔離與序列化。計畫的「Project 實體」與它**重疊且模型相反**（計畫是 Project→多個 Agent，現況是助理→一個資料夾） |
| Workflow 執行、表單、檢查點（移植自 AEP） | 1、3 | 已涵蓋。計畫要求的「由使用者選擇同名 workflow」需新增；DECISIONS 2026-11-24 規定表單須沿用 AEP 設計，新卡片也要遵守 |
| 能力修訂（Skill、Workflow） | 4 | 已涵蓋草稿與核准；缺回復與樣本驗證 |
| Telegram spool 去重與外送箱 | 3 | 已涵蓋，比計畫描述更完整（含 indeterminate）。缺新 bot 重送 |
| 外部幫手與交辦 | 2 | 已涵蓋子任務交接與機密閘門（`external-sources.ts:21-25`）。交辦只有一層，計畫的「Agent 委派」不應超出這個範圍 |
| 派送器（`agent_work_items`） | 1–3 | 已涵蓋優先順序、租約、indeterminate 對帳（`tests/contract/dispatcher.test.ts:125,245`），與計畫第 4 節的「重試」合約一致 |

## 7. 假設總表

| # | 假設 | 狀態 |
|---|---|---|
| A1 | 單一 OpenCode server，每個會話各自一個目錄 | [已驗證] `chat.ts:304-316`；`tests/e2e/native-contract.ts:17-21,85-92` |
| A2 | Skill 變更不需重啟 | [已驗證] `capabilities.test.ts:944-960` |
| A3 | 重開 session 後能繼續對話（含 OpenCode 重啟） | [需實測]（沒有測試） |
| A4 | 首頁可用 workflow 並在缺參數時改用表單 | [已驗證] `chat.ts:854-862`；`capabilities.test.ts:739` |
| A5 | RF log 轉 Excel 可用現有 Python 步驟完成 | [需實測] |
| A6 | 同一資料夾的重疊寫入會被拒 | [已驗證] 契約測試 `assistant-project-folders.test.ts:25`（本次通過） |
| A7 | 外部 CLI 能跑專案測試 | [需實測]（需擁有者完成帳號設定） |
| A8 | Telegram 同一 update 只執行一次 | [已驗證] `telegram.test.ts:283` |
| A9 | 回覆失敗可重送而不重跑 | 原始 bot [已驗證]；新增 bot [已驗證為失敗] |
| A10 | Skill 草稿不可呼叫、可回復上一版 | 不可呼叫 [已驗證]；回復 [已驗證為不存在] |

## 與計畫的分歧與建議

**具體建議（依優先順序）：**

1. **先修 Telegram 重送缺陷**（`inbox.ts:170`），獨立成小分支並附測試。不必等 Phase 3。
2. **把計畫第 4 節的「Run 紀錄」改成對照表**，對應現有 5 種 run，只新增 `workflow_run_links` 與輸入摘要，不建統一 Run 表。migration 編號排在 web-tools 的 023 之後。
3. **Phase 1 先做「候選選擇」與「run↔session 連結」**，修正 metadata 截斷問題，再用合成 RF log 驗收。在回合內同步執行的 90 秒預算要先實測，必要時改成非同步加通知。
4. **Phase 2 首版的 Project = 綁專案資料夾的專職助理**，不新建實體。Main Agent 不綁資料夾。開發 Session 的「Agent」= 助理的模型來源；需要寫 repo 的工作走外部幫手或 `coding/change`，經審核後套用。計畫中「OpenCode 在 Project 目錄開發」的描述應修正。
5. **平台草稿區沿用 SQLite 修訂表**，不另開目錄；樣本測試在臨時 session 或 workflow 預覽中跑。
6. **Phase 4 先做 `restore` 與 Main Agent「只提案」工具**，核准仍限擁有者在 UI 操作，Telegram 不得核准（沿用 `router.ts:86` 的原則）。
7. **計畫文字修正：**
   - 去重鍵是 `update_id`，不是訊息 ID。
   - 「新 Run 選到新版本」應改為「核准後下一回合（含既有 session）即使用新版本」，或者明確要求鎖定版本。
8. **整合順序：** 先 `integ/1.0.10`（含 telegram-bi-without-plugin、web-tools 的 ledger 23），再開始本計畫的任何遷移。

**請擁有者決定的開放問題：**

1. Project 要做成「專職助理＋資料夾」（建議，改動小），還是獨立的 Project 實體（支援一個 repo 對多個 Agent，但需要重做 ACL 與寫入保留）？
2. 主助理是否保留綁專案資料夾的能力？建議移除，以維持邊界。
3. Sales 的 Telegram 情境要走 BI 收件（已有審核流程），還是「專職助理＋預設 workflow」（需要新開發）？
4. 已核准的新版 Skill 是否立即套用到已開啟的會話？還是每個會話鎖定開啟時的版本？
5. 工程師情境的首版是否接受「只有外部 CLI 能跑專案測試」？這需要擁有者先完成專用帳號與 CLI 登入，Gateway 路徑則只支援 Python `unittest`。
6. 提案上限（48 檔、2 MiB）是否要為 Project 開發放寬？
