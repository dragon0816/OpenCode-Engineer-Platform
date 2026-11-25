# 交叉審查：Claude Code 對 Codex 審查的意見

2026-11-26｜對象 `docs/reviews/CORE_PLAN_REVIEW_CODEX.md`（`review/core-plan-codex` `cdf72a3`）｜對照本人審查 `docs/reviews/CORE_PLAN_REVIEW_CLAUDE.md`（`448865d`）｜程式基準 main `2a071e3`，進行中分支以 `integ/1.0.10` tip `40a477e` 為準

本文所有新引用都由本人重新讀碼確認。**[已驗證]** = 有 file:line；**[需實測]** = 要靠 e2e 或實機確認。

## 1. 同意的部分

兩份審查在以下各點結論一致，且證據互相吻合：

- **OpenCode 執行方式**
  - 釘選 `v2.3.2` 並核對 hash。
  - 每個使用者只有一個 runtime，跑在 mutex 與 Windows Job 內。
  - 每個會話的 `location.directory` 是 `model-work/<sid>`。
  - 只有 `inspector`／`workbook` 兩個 agent。
  - 權限預設全部拒絕，能力經 broker 與票券提供。
  - Skill 在建 session 和每回合前寫入 `oep-skill-library`。
- **首頁 workflow**：已有 `oep_workflow_run`、`workflow_form` 卡片，建立 Run 前先驗證核准與參數。工具呼叫會同步等待 `job.done`（`apps/adapter/src/http/chat.ts:850-852`）。
- **工程師情境**：專案資料夾以助理為鍵，有審核後套用、直接寫入加還原、`busy` 保護。Project 還缺獨立 ID、測試指令與預設分支。
- **Skill**
  - `check` 只解析與比對差異。
  - 有 `previous` 狀態，但沒有回復 API。
  - 核准後，下一回合就影響已開啟的 session。
- **Telegram**
  - 去重鍵是 `(account_id, event_key)`。
  - 回覆走獨立外送箱。
  - 429 自動延後；`indeterminate` 需人工重送。
  - `resend` 只對舊的 main／bi 帳號開放（`apps/adapter/src/telegram/inbox.ts:169-171`）。
- **Run 與 Session 是不同生命週期**，不要合併。只在 workflow 台帳加可空的來源關聯。
- **migration 編號**：`023` 已被 `feat/assistant-web-tools` 使用，新遷移排在其後。
- **Git worktree**：首版不需要。

## 2. Codex 找到、我遺漏的部分（已逐項核對）

| # | Codex 的發現 | 核對結果 | 對計畫的影響 |
|---|---|---|---|
| C1 | 內建 Skill `oep-skill-creator` 已能引導起草 Skill、產生測試案例，最後由擁有者手動匯入 | [已驗證] `apps/adapter/default-skills/oep-skill-creator/SKILL.md:1-15`（需求、草稿、合成範例、交擁有者核准） | Phase 4 不必從零做「樣本草擬」。Main Agent 已能起草，缺的只是「把草稿交進平台」這一步，也就是提案工具 |
| C2 | `skill_revisions.name` 有外鍵指向 `installed_skills`，所以首次安裝前的草稿無法放進現有修訂表 | [已驗證] `apps/adapter/migrations/019_capability_revisions.sql:2` `REFERENCES installed_skills(name)` | 我原先說「平台草稿區沿用 SQLite 修訂表」，**只對修訂成立**。新 Skill 的草稿需要獨立的表或狀態 |
| C3 | Telegram `/run` 先存 form `running`，再 `start`，最後才存 Run ID，三步之間沒有持久對帳 | [已驗證] `apps/adapter/src/telegram/workflow-flow.ts:169,173-178,179`。若在 `start` 之後、`:179` 之前崩潰，`workflow_runs` 會被 `recover()` 標成 `interrupted`（`apps/adapter/src/runs/workflow-store.ts:62-66`），但 form 記錄裡沒有 Run ID | Phase 3 要讓「重啟後找回同一 Run」成立，需在 start 時以 `(account_id, event_key)` 導出的冪等鍵建立 Run 並回寫 |
| C4 | 從聊天卡片送出的表單以 `owner` origin 啟動 | [已驗證] `apps/adapter/src/http/capabilities.ts:169-177`：`fromChat` 會重查 grant（`:176`），但 `origin` 固定是 `'owner'`。因此 run 紀錄失去「來自聊天」的出處，也能使用只有 owner 才能用的 checkpoint（對照 `workflow-service.ts:371`） | Phase 1 的 Run↔Session 連結必須在這條路徑補上來源；並決定聊天卡片接手的 run 是否允許 checkpoint |
| C5 | 首頁已有獨立的 XLSX 產物路徑：`workbook` agent 加上 `publishWorkbook` | [已驗證] `apps/adapter/src/runs/web-workbook.ts:13-27`、`apps/adapter/src/http/chat.ts:102`；`npm run test:e2e:excel:synthetic`（`package.json:33`） | Phase 1 的 RF log 轉 Excel 有兩條可選路徑：workflow 的 Python 步驟，或聊天的 workbook。計畫要求「workflow」，所以驗收應走 workflow；workbook 的寫檔與核對元件（`controlled-files.ts:51-56`）可以重用 |
| C6 | Skill 資源由 `oep_file_read` 即時讀「目前安裝」的資料，可能與回合開始時寫入的文字版本不一致 | [已驗證、範圍較窄] `apps/adapter/src/http/chat.ts:870-874`。修訂只替換 `SKILL.md`，資源保持不變（`capability-library.ts:266-268`），所以**一般修訂不會混用**；只有移除後重裝或 Share 更新同名 Skill 時才會 | Phase 4 的 restore 和重裝要在回合邊界生效；或讓資源讀取帶上 digest |
| C7 | `/api/projects/<default\|secondary>/sessions` 仍在使用 | [已驗證] `apps/adapter/src/main.ts:1278-1284` | 新的 Project 路由不能用 `/api/projects/`，否則與舊路由衝突。這補強了我提出的命名衝突問題 |

## 3. 不同意的部分（附證據）

**D1：Phase 2 是否要新建 Project 台帳**

- Codex 建議新增「Project 台帳與 Session 關聯 migration」，Project 記錄 Agent grants、測試命令、預設分支。
- 我仍建議**首版不建新實體**，原因如下：
  1. 寫入權、ACL 與收回都以助理為鍵：`assistant_project_folders` 主鍵是 `agent_id`，另有唯一寫入索引（`migrations/022_assistant_project_folders.sql:1-11`）；收回寫在 `http/agents.ts:212,226-227`。
  2. 一旦改成 Project→多個 Agent，就得重做 ACL 與寫入保留的歸屬。這正是 Codex 自己點出的風險：「避免換綁後原 Session 隱式取得另一個 repo 的寫入權」。
  3. 「同一 repo 多個 Agent」現在已可做到：一個助理寫入，其他助理唯讀（`assistant-project-folders.ts:166-167`）。
- **折衷**：把測試命令與預設分支作為附加欄位放進現有綁定。首頁「Project」入口列出綁了資料夾的助理。等擁有者確認需要「一個 Project 對多個寫入 Agent」時，再升級成獨立實體。

**D2：「同一助理兩個 Session 沒有寫入租約」的程度**

- Codex 說目前沒有涵蓋整次寫入工作的租約。這點正確，但不完整。
- [已驗證] 每個聊天回合都以 `effectClass: 'write'` 進派送器（`apps/adapter/src/http/chat.ts:510`）。派送器保證**同一助理同時只有一個 write 工作**（`apps/adapter/src/runs/work-items.ts:119-121`）。
- 所以回合層級**已經是排隊**。跨回合的修改則靠提案的基準雜湊，在 stage 或 apply 時拒絕（`assistant-project-folders.ts:324-325,355-360`）。
- **結論**：計畫的驗收「相同目錄的重疊寫入會被拒絕或排隊」現況已滿足。缺的是「整個任務」的租約，首版可以不做，先以 UI 呈現衝突。另一面是：同一助理的兩個 Session **無法平行執行**，這是現有限制，應寫進計畫。

**D3：Phase 2 首版的開發路徑**

- Codex 建議首版先走 Gateway 加固定 Python 測試（`coding/change`），一般 shell、外部 CLI 留待後續。
- 我同意把它當作**可自動化的驗收路徑**，因為不依賴擁有者完成帳號設定。
- 但要明確告知擁有者：`coding/change` 只允許指定來源檔與 Python `unittest`（DECISIONS 2026-11-24「工作流程核准與執行」），無法代表一般 Atlas 類 repo（非 Python、需要建置）。真正的工程師情境仍取決於外部 CLI。
- 建議兩條路都列入，標示「首版驗收 = coding/change；實際使用 = 外部 CLI（需擁有者設定）」。

## 4. 兩份審查的事實衝突與裁定

| # | 衝突 | 裁定（核對結果） |
|---|---|---|
| F1 | `integ/1.0.10` 的 tip：Codex 寫 `103f573`，我寫 `40a477e` | 兩者都是觀察當下的值。**目前是 `40a477e`**，已合入 `feat/assistant-web-tools`。`git ls-tree integ/1.0.10 apps/adapter/migrations/` 的最後一筆是 `023_web_tools.sql`。Phase 0 應凍結合併後的 SHA |
| F2 | web-tools 的 SHA：Codex 引用 `17fccbf` | 分支 tip 是 `13ef208`（3 個提交，最後一個是 Edge 本機搜尋備援）。`17fccbf` 是中間提交，結論不受影響 |
| F3 | 重疊寫入：我寫「已驗證會拒絕」，Codex 寫「需實機測試」 | 見 D2：回合排隊與 apply 拒絕都已驗證（契約測試 `assistant-project-folders.test.ts:25` 本次通過）。「同一實體目錄、不同路徑寫法」與崩潰重啟仍屬 **[需實測]**，這部分採 Codex 的標記 |
| F4 | 平台草稿區：我寫「沿用 SQLite 修訂表」，Codex 寫「OEP 擁有的平台草稿區」 | 依 C2 修正：修訂沿用 `skill_revisions`；**新 Skill 的草稿要另建表**（例如 `skill_drafts`，不設外鍵）。兩方合併後的結論是：草稿存在 SQLite，不另開檔案目錄 |
| F5 | Workflow 輸出位置：我寫 `web/workflow-output`，Codex 寫 `<web-root>/workflow-output` | 相同。`new WorkflowService(store, root, …)`（`apps/adapter/src/main.ts:216`）加上 `join(root,'workflow-output')`（`workflow-service.ts:83`） |
| F6 | 計畫寫「以訊息識別碼去重」 | 兩方都核對為 `update_id`（`telegram/inbox.ts:47`）。計畫文字需要修正 |

本次沒有發現 OpenCode 行為或「功能是否存在」上的實質衝突。

## 5. 各對齊主題的共識提案

### 5.1 首頁與 Project 的邊界

- Main Agent（`main`）負責對話、執行已授權的 workflow、交辦，以及**提出**能力或 Project 變更；它本身**不綁 repo**。目前 UI 允許主助理綁定（`apps/web/src/agents.js:7,477`），應該停用。
- Project 首版 = 綁了專案資料夾的專職助理，加上測試命令與預設分支的附加欄位。路由不能用 `/api/projects/`（C7）。
- Main Agent 可以引導建立 Project，但綁定仍由擁有者確認（沿用 `parseProjectFolder` 的 `confirm`，`assistant-project-folders.ts:40-50`）。
- **待擁有者決定**：是否需要「一個 Project 對多個寫入 Agent」。若需要，再升級為獨立實體（Codex 的方案）。

### 5.2 Workspace 歸屬

| 用途 | 位置 | 狀態 |
|---|---|---|
| Session | `web/[agents/<id>/]{sessions,model-work,artifacts}/<sid>` | 沿用 |
| 回合產物 | `model-work/<sid>/generated/<run>`（`controlled-files.ts:51-56`） | 沿用 |
| Workflow Run | `web/workflow-output/<runId>` | 沿用 |
| 外部幫手 | `%ProgramData%\OEP-ExternalHelper\runs\<runId>` | 沿用 |
| 平台草稿 | SQLite：修訂用 `skill_revisions`，新 Skill 用新表 | 新表 |
| Project | 使用者資料夾，只由 apply 服務寫入 | 沿用 |

新增的只有「新 Skill 草稿表」。

### 5.3 Run 與 Session

- 不統一成一張表。在 `workflow_runs` 的附加關聯表或欄位中記錄以下可空欄位：`source_session_id`、`source_turn_run_id`、`project_agent_id`（依 5.1）、`entry`（`chat|card|capabilities|telegram`）、`request_key`（冪等用）、`digest`。
- 三條入口都要寫入：聊天工具（`chat.ts:839`）、卡片接手（`capabilities.ts:172`，補 C4 的出處）、Telegram（`workflow-flow.ts:173-178`，用 `request_key` 修 C3）。
- checkpoint 續行保留原 Run ID（現況如此，`workflow-service.ts:389-414`）。
- 計畫第 4 節的 Run 合約改寫成「workflow run、聊天回合 run、work item 各自滿足的欄位對照」。

### 5.4 Skill 啟用與回復

- 新 Skill：Main Agent 用 `oep-skill-creator` 起草（C1），透過新工具 `oep_skill_propose` 寫入草稿表（C2），對固定 digest 跑格式檢查加合成樣本，擁有者核准後才安裝並啟用到指定助理。
- 修訂：沿用 `skill_revisions`。新增 `restore`：把 `previous` 複製成新的 installed 修訂，保留歷史。
- 生效時機：**回合邊界**（現況）。在計畫中明寫「核准或回復後，所有 session 的下一回合生效」。在途回合要保持文字與資源一致；首版可接受「資源只在重裝時變動」的限制（C6）。
- Telegram 與 Main Agent 都不能核准，只有擁有者在 UI 核准。

### 5.5 Telegram 去重與失敗回報

- 收件去重沿用 `(account_id, update_id)`。workflow 建立改為以 `(account_id, update_id)` 導出的 `request_key` 冪等寫入（修 C3）。
- **先修**新 bot 重送缺陷（`inbox.ts:170`、`service.ts:150-153` 的 `substr` 呈現），並補測試。
- 失敗呈現：工作台同時顯示處理狀態（`failedIntakes`）與投遞狀態（`unresolvedDelivery`），並帶 Run ID。`indeterminate` 維持人工重送（兩方一致，符合「先對帳再重試」）。
- Sales 情境：首版走 BI 收件（已有審核與來源保存），還是「專職助理＋預設 workflow」，**交擁有者決定**。兩方都建議 BI 發布一律經人工審核。

## 6. 最小的首批實作順序（Phase 0–4）

1. **P0-a 凍結基準**：以 `integ/1.0.10` 合併後的 SHA 跑完整關卡；記錄 Session、附件、產物、Telegram 的基準結果；補「OpenCode 重啟後重開 session」測試。
2. **P3-hotfix 修新 bot 重送**：小分支加 `tests/integration/telegram.test.ts` 案例。不依賴其他項目，可與 P0 並行。
3. **P1-a Run 來源關聯**：新 migration（≥024），三條入口寫入（5.3），包含 Telegram `request_key`。
4. **P1-b 首頁候選選擇與合成 RF log 轉 XLSX**：選擇卡片、修 metadata 截斷（`chat.ts:802-807`）、缺輸入時不建 Run、檢查失敗呈現；驗證 90 秒預算，必要時改成非同步通知。
5. **P4-a Skill `restore` 與草稿表**：最小可回復閉環，先由擁有者 UI 操作。
6. **P4-b Main Agent `oep_skill_propose`**：搭配 `oep-skill-creator`，加上樣本檢查。
7. **P2-a Project 入口**：附加測試命令與預設分支、首頁入口、主助理停用綁定、衝突 UI；以 `coding/change` 做自動驗收，外部 CLI 等擁有者完成設定後實測。
8. **P3-b Sales 情境**：依擁有者的選擇實作預設 workflow 或 BI 路徑。

**順序理由：**

- P1 的 Run 關聯是 P3（找回 Run）與 P4（記錄 Skill 版本）的共同前提，所以排在前面。
- P4 排在 P2 之前，因為改動小、可回復，而且不依賴擁有者的外部帳號設定。
- P2、P3-b 都有待擁有者決定的事項，放在最後；決策可與前面的實作並行。
