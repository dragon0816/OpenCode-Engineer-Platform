# OEP 核心開發計畫交叉審查（Codex 評閱 Claude Code）

兩份獨立審查以 `main` `2a071e3` 為準。Claude Code 報告取自 `448865d:docs/reviews/CORE_PLAN_REVIEW_CLAUDE.md`，Codex 報告為 [CORE_PLAN_REVIEW_CODEX.md](CORE_PLAN_REVIEW_CODEX.md)（`cdf72a3`）。下列行號以 `2a071e3` 為準，1.0.10 的證據另標 ref。五項對齊內容是提議，供擁有者確認首版範圍。

## 一致結論

- **首頁 workflow**可沿用 `oep_workflow_run`、AEP 表單與 checkpoint、版本核准和產物收據。Phase 1 要補從找到 workflow 到重開會話仍可找到該次執行的流程。`apps/adapter/src/http/chat.ts:832–865`、`apps/adapter/src/runs/workflow-store.ts:79–108,129–147`。
- **Project 開發**可沿用 `ProjectFolders`、受控的 Coding Change、外部幫手和單層委派。Web 的 OpenCode Session 權限以 deny-all 起始，按範圍開放 broker 與 Skill。工程師選的是 OEP 助理及其模型來源。一般檔案工具可以寫入受控產物，repo 變更經現有專案套用服務。`apps/adapter/src/opencode/permissions.ts:24–54`、`apps/adapter/src/http/chat.ts:284–319,621–627,774,831`、`apps/adapter/src/runs/workflow-service.ts:553–575,696–698`。
- **Telegram 去重與投遞**應沿用原 inbox／outbox。新增 bot 的手動重送確有缺陷，Codex 原審查已指出限制，Claude Code 把它追到工作台。狀態回傳去掉 `telegram-` 的 bot 值，UI 原樣送回 `resend`，`TelegramInbox` 只收 `main` 或 `bi`，因此 UUID bot 的 `indeterminate` 列按鈕會失敗。`apps/adapter/src/telegram/accounts.ts:254,345`、`apps/adapter/src/telegram/service.ts:150–167`、`apps/web/src/jobs.js:246–257`、`apps/adapter/src/telegram/inbox.ts:169–171`。
- **Skill 核准**已有 `draft`、`checked`、`installed`、`previous` 歷史。`check` 驗證套件文字、名稱與差異，樣本執行需新增。前版可查看，恢復仍缺 API。ZIP／資料夾匯入可供人工安裝，內建 `oep-skill-creator` 只提供起草指引。`apps/adapter/src/runs/capability-library.ts:184–186,219–275`、`apps/adapter/src/http/capabilities.ts:72–100`、`apps/adapter/default-skills/oep-skill-creator/SKILL.md:8–13`。

## Claude Code 補出的發現

| 發現 | 複核結果與影響 |
| --- | --- |
| Workflow 目錄截斷 | **已驗證**。`grants()` 先按 ID 最多取 50 筆，`chat.ts` 再將序列化後的 JSON 截到 12,000 字元，可能切斷字串、物件或 ID。直接工具仍要求精確 ID，且第 51 筆以後也會被授權檢查拒絕。Phase 1 的候選查找應查經授權的目錄，將完整候選分頁並產生合法 JSON，避免候選被隱性省略。`apps/adapter/src/runs/workflow-store.ts:90–95`、`apps/adapter/src/http/chat.ts:802–807,832–839`。 |
| 回合內同步及預算 | **已驗證**。broker `await job.done` 並傳入 `toolSignal`。90 秒是 `WorkflowService` 的預設和上限，checkpoint 前已耗用的執行時間會從續行額度扣除。Web 回合另有可調上限，初值 105 秒，且 workflow 步驟計入該回合工具額度。較早耗盡的預算或取消訊號會先限制執行。**需實機測試**聊天、表單接手和取消的實際時間。`apps/adapter/src/http/chat.ts:722–745,839–852`、`apps/adapter/src/runs/workflow-service.ts:38–53,416–423,671–677`、`apps/adapter/src/opencode/turn-limits.ts:7`。 |
| `workflow_runs` 輸入的缺口 | **已驗證**。初始 Run 列只有 workflow ID、digest、助理、`origin` 與狀態欄位。一般執行缺少可查、可稽核的輸入摘要，也缺 Session／turn 關聯。等待 checkpoint 時另存 `workflow_inputs.continuation`，內含原始 `arguments` 和步驟結果，續行 claim 會刪除該列。它是恢復資料，常態執行歷史仍需輸入摘要。`apps/adapter/migrations/015_workflow_runs.sql:1–14`、`apps/adapter/migrations/016_workflow_forms.sql:6–11`、`apps/adapter/src/runs/workflow-service.ts:385,675–677`、`apps/adapter/src/runs/workflow-store.ts:129–146`。 |
| 五類執行紀錄 | **已驗證**，聊天與 workflow 以外還有派送、交辦及領域執行。派送是可指向 Run 的租約紀錄，交辦保存父子 Session／Run，外部聊天是 `RunRecord` 的 `external-chat` 模式並有來源快照，BI 擷取自己的 SQLite 也有 `runs` 表。五類適合作為合約對照。`apps/adapter/migrations/002_attachments.sql:18–24`、`apps/adapter/migrations/004_agent_work_items.sql:1–21`、`apps/adapter/migrations/005_delegations.sql:1–26`、`apps/adapter/migrations/006_external_helpers.sql:21–31`、`apps/adapter/src/http/chat.ts:502–511`、`apps/adapter/src/bi/document-extraction.ts:132–135`。 |
| `main` 能綁 repo | **已驗證**。原審查記載綁定是助理屬性，漏寫內建 `main` 也能保存設定。UI 的 `project` 分頁和 HTTP `edit` 都接受 `projectFolder`，同一資料夾的第一個綁定可取得寫入權。首頁目前的可用能力比計畫邊界更寬。`apps/web/src/agents.js:7–8,402–409`、`apps/adapter/src/http/agents.ts:214–223`、`apps/adapter/src/runs/assistant-project-folders.ts:149–168`。 |
| OpenCode 意外結束 | **已驗證**。受控設定 restart 會走 launcher 迴圈，`runtime.finished` 在運作途中結束則拋錯。重啟時，孤立的 active turn 會轉為 `failed` 或 `indeterminate`，有 work item 者另走對帳。Phase 0 需區分重開對話、受控重啟、程序崩潰。`apps/launcher/src/web.ts:56–99`、`apps/adapter/src/http/chat.ts:167–180`。 |

## 事實差異與裁定

| 爭點 | 程式裁定 |
| --- | --- |
| 核准同名 Skill 後，現有 Session 下一回合一定讀到新版 | **已驗證**的是每回合重新投影文字並依名稱查 `skill.list`。Claude Code 引用的 e2e 驗證既有 Session 啟用新名稱，合約測試驗證同名修訂寫入台帳。**需實機測試**的是固定版 OpenCode 是否重新讀取同名內容、還原後是否讀回舊文字。`checkScope` 比對權限與 workflow ID，broker 票券另比較完整 scope。Workflow 的 Skill 步驟仍查當下 grant，啟用與回復須處理執行中版本變更。`apps/adapter/src/http/chat.ts:748–767`、`apps/adapter/src/opencode/tool-tickets.ts:50–68`、`apps/adapter/src/runs/workflow-service.ts:537–541`、`tests/e2e/capabilities.test.ts:945–960`、`tests/contract/capability-revisions.test.ts:41–50`。 |
| repo 產出一律要人工再次核准，兩 Session 的重疊工作已完整序列化 | `review` 與遠端變更待審。Git `direct` 已獲額外同意時，本機有寫權的變更會在 `stage()` 後自動套用，仍有差異與回復紀錄。`WorkItems` 排同一助理的寫入工作或相同 `serialKey`，Project 機制限制資料夾寫入權並序列化套用／復原。這些契約分別涵蓋助理和套用階段，完整的跨 Session staging／測試／寫入序列仍待驗收。首版先讓寫入工作沿用現有 dispatcher，跨入口仍可繞過序列時才加資料夾層級的租約。既有 Gateway 工作流程全名為 `engineering/coding-change@1.1.0`，以選定檔案及 Python `unittest` 驗收。外部回合僅在選取 Project 檔案或開啟逐次確認時必須確認。`apps/adapter/src/runs/assistant-project-folders.ts:149–168,197–199,338–369`、`apps/adapter/src/runs/work-items.ts:115–121`、`apps/adapter/src/runs/workflow-coding.ts:19–29,55–89`、`apps/adapter/src/http/chat.ts:459–469`。 |
| Telegram 一個 update 已保證只建一筆 workflow Run | 去重鍵確實是 `(account_id, event_key)`，Telegram 的 `event_key` 是 `update_id`，同內容另發一則就是新事件。Spool 和 work item 各自保證同鍵入列。現有 `/run` 先標表單為 `running`，再呼叫 `start()`，之後才把 Run ID 存回表單。復原可查聊天回合或 BI 來源，固定 Sales workflow 仍須證明能跨這個中斷點找回 Run。另釐清 `row.bot === 'main'` 是 `chat` handler 的內部標籤，新增的 chat bot 也走這個分支。`apps/adapter/src/telegram/inbox.ts:39–55`、`apps/adapter/src/channels/spool.ts:8–18,70–86`、`apps/adapter/src/telegram/dispatch.ts:77–98,119–126`、`apps/adapter/src/telegram/workflow-flow.ts:167–180`、`apps/adapter/src/telegram/accounts.ts:26,128–129`、`apps/adapter/src/telegram/router.ts:49–60`。 |
| BI 收件一律到 `awaiting_review`，失敗都能用同一個重送入口 | BI 有阻擋、排程及待審狀態，1.0.10 另有 `pending_plugin`。429 按 `retry_after` 排程，網路錯誤或 5xx 轉 `indeterminate`，其他拒絕轉 `failed`。現有 `retryOutbound` 只把 `indeterminate` 重排。`bi_intake` 的 schema 綁定 `bi`，專用 Sales 助理需獨立的明確路由。`apps/adapter/src/bi/service.ts:193–195,252–265`、`40a477e:apps/adapter/src/bi/service.ts:138,294`、`apps/adapter/src/telegram/poller.ts:135–148`、`apps/adapter/src/channels/spool.ts:151–155`、`apps/adapter/src/channels/accounts.ts:25–37`。 |
| Workflow 或 Session 產物都有同一類路徑 | 附件為 `sessions/<sessionId>/attachments`，回合受控檔案為 `model-work/<sessionId>/generated/<turnRunId>`，已發布的 workbook 為 `artifacts/<turnRunId>`，獨立 workflow 產物為 `workflow-output/<workflowRunId>`。回合內 workflow 的文字寫入可委派給該回合的 writer，該路徑不會登錄成 workflow 的下載收據。結果卡需使用對應的產物驗證與下載介面。`apps/adapter/src/http/chat.ts:306–313,774,844,998–1005`、`apps/adapter/src/runs/controlled-files.ts:84`、`apps/adapter/src/runs/workflow-service.ts:83,347–357,519–534`。 |
| 1.0.10 集成位置及降版方式 | 原審查觀察到 `103f573`，本次 `integ/1.0.10` 為 `40a477e`，含 `103f573`、BI 收件 `4bfe99d`、PDF／HTML 預覽 `e389e58`，及本機 Edge 搜尋 `13ef208`。Marketplace 登入兩個 refs 仍在 `a2dc281`。新增 bot 的 resend 限制仍在整合版。`023` 已由 web-tools 使用，下一個編號依落地時基準決定。加表並提高 `user_version` 後舊 binary 會拒開，降版要還原對應快照。`40a477e:apps/adapter/src/runs/ledger.ts:29–30`、`40a477e:apps/adapter/src/telegram/service.ts:206`、`apps/adapter/src/runs/ledger.ts:45–53`。 |

## 分歧與五項對齊提案

1. **首頁與 Project。** 同意先用「專職助理＋既有資料夾綁定」交付工程師路徑，修正 Codex 原案直接建立完整 Project 台帳的順序。這個過渡入口以資料夾身分及綁定 revision 固定 Session 的 repo 授權，明示首版每個入口只有一個寫入助理。若擁有者要求 Project 可獨立保存多個 Agent、各自可選，就要有獨立 Project ID 與 Agent membership，底層仍沿用 `ProjectFolders` 與審查套用。Claude Code 建議從 Main Agent 移除資料夾設定，我建議先停止首頁取得新 repo 寫入路徑，由伺服器檢查新 Project 開發入口，對舊 `main` 綁定提供明確移交及 ACL 對帳。單藏 UI 會留下舊寫入路徑。`apps/adapter/migrations/022_assistant_project_folders.sql:1–19`、`apps/adapter/src/http/agents.ts:214–233`。
2. **Workspace 歸屬。** repo 歸 Project，Session 仍使用 OEP 管理的工作與附件路徑，Run 保存產物、收據及暫存 worker 的結果。接受 SQLite 做平台草稿的持久儲存，樣本執行使用獨立暫存工作區。既有 `skill_revisions` 外鍵要求已有 `installed_skills`，首裝前提案需可獨立存在，才能把安裝與逐助理 grant 留到核准階段。`apps/adapter/src/http/chat.ts:183–205,306–321`、`apps/adapter/migrations/019_capability_revisions.sql:1–11`。
3. **Run ↔ Session。** 保留五類紀錄各自的生命週期，以可空來源欄位或附表將 workflow Run 連到 Session、parent turn 和適用的 Project。入口另存 `web-chat`、`web-capabilities` 或 `telegram`，與既有 `owner`／`chat` 執行授權分開。由伺服器從已授權來源建立關聯，與 Run 同交易持久化。可重送來源用穩定請求鍵及輸入摘要對帳，歷史只留允許顯示的欄位與必要摘要，續行保留原 Run ID。缺參數或同名由表單接手，接手應重新檢查原 scope、grant 與核准版本。首版用既有 Web Run 面板承接長任務，實測後決定是否加入背景通知。`apps/adapter/src/http/capabilities.ts:136–177`、`apps/adapter/src/runs/workflow-service.ts:360–413`。
4. **Skill 啟用及回復。** 接受把上一個已驗證的版本恢復成新的 revision，保留歷史，第一次啟用則可撤銷 grant。Main Agent 只能建立提案。隔離樣本驗證及人工核准共用同一摘要，啟用以回合為切換邊界，記下實際 Skill digest。執行中由同一版本提供文字和資源，若無法保持一致就中止對帳。先證明同名改版、回復與 Workflow 重跑，再開放一般首頁提案。`apps/adapter/src/runs/capability-library.ts:242–275,378–392,521–547`、`apps/adapter/src/runs/workflow-service.ts:537–541`。
5. **Telegram 去重及失敗回報。** 接受把 resend 修正做成獨立小切片，先在 1.0.10 基準上驗證，再交付 Sales 自動流程。用完整 `accountId` 和 `effectKey` 對帳原 outbox，查核原目的地和綁定授權，由擁有者確認未知送達後重送。正式拒絕要呈現原因，待原因修正後決定是否開放重排。執行與投遞各自顯示狀態。若首版目標是 BI 收件，沿用 `pending_plugin` 與人工 Review。若要指定助理自動跑 workflow，使用核准 workflow ID、版本和固定用途鍵直接建立持久關聯，避免把每則純文字改寫成有多步狀態的 `/run` 指令。停用或重新綁定沿用 revision 檢查與排空既有事件。`apps/adapter/src/telegram/accounts.ts:243–254,268–276`、`apps/adapter/src/channels/spool.ts:111–155`。

## 最小首版順序

| 階段 | 第一個可驗收切片 |
| --- | --- |
| **0 基準** | 記錄最終 1.0.10 ref、web schema 和已知缺陷。用合成資料過 Windows 重開 Session、附件與產物、受控重啟與舊 schema 前向遷移及配對回復。另開修正新 bot resend 的小切片，以假 bot 證明工作數量維持不變。 |
| **1 首頁 workflow** | 修正候選目錄截斷並用既有表單完成選擇與必填驗證。持久記錄來源、版本及輸入摘要，重開會話仍可查看執行。合成 RF log 的 XLSX 驗收需能開檔並核對表格內容，再核對下載摘要。`file_exists *.xlsx` 可沿用作存在檢查，結構及內容仍需獨立驗證。`apps/adapter/src/runs/workflow-service.ts:680–698`。 |
| **2 Project** | 以既有助理資料夾提供首頁 Project 入口，採 `review`、指定 Git 分支資料與固定 Python 測試。兩個 Session 各自留 diff／測試紀錄並按資料夾身分序列化會修改 repo 的操作，由 Main Agent 完成一次唯讀交辦，現行 `oep_delegate_to_specialist` 的發起權限限於 `main`。多 Agent membership 視擁有者的首版決定。 |
| **3 Telegram** | 使用 Phase 0 的重送修正。選一組 bot、助理及收集流程，交付來源、草稿與待確認欄位。優先驗證重送及建 Run 後中斷，只留一筆執行，回覆失敗能從原 outbox 恢復。BI 發布維持人工 Review。 |
| **4 Skill** | 先補前版回復，用既有安裝 Skill 實測回復與同名 reload，再做 Main Agent 的純文字首裝提案、樣本收據、人工核准及一次回復。其餘能力或設定的管理入口待首個閉環通過後再納入。 |

本次重跑 `node --test tests/contract/opencode.test.ts tests/contract/capability-revisions.test.ts`，4/4 通過。首次審查的 6/6 和 Claude Code 報告的 32/32 分屬各自驗證範圍。上述臨界點、1.0.10 組合行為和新首版流程仍需實機測試。
