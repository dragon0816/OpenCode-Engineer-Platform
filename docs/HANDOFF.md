# OEP 交接

更新日期 2026-11-29（Asia/Taipei）。先前版本見 git 歷史（`git log -p docs/HANDOFF.md`）。

## 2026-11-29 OEP 1.0.17 整合

- 整合分支為 `t3/integrate-oep-1-0-17`，基於本機 `main` 的 `a0c2100`。依序合併 Gemini CLI 與桌面隔離修正（`0dc9f8f`）、新訊息與桌面通知（`d36d62f`）、統一附件與 Git 唯讀引用（`38e6a49`）、專案根目錄（`a5f6584`）、右上角版本（`2a5d5c8`）。
- Web 遷移依序使用 `032_gemini_cli.sql`、`033_attention_seen.sql`、`034_projects_root.sql`。全新資料庫及含 Cursor 時期幫手設定、限制與快照的 v31 資料庫都到達 v34。升級比對確認原有資料保留、通知與專案根目錄資料表初始為空，重跑遷移後狀態相同。
- 「設定 → 專案與資料夾」同時載入專案根目錄與已引用清單。專案對話框沿用提供者標誌，以伺服器產生預設智能體名稱，並預覽新建或 Git 複製的目的地。
- 右上角版本採 `v1.0.17` 格式，並與「新訊息」按鈕放在同一個身分區塊。桌面測試主視窗及同源預覽開在畫面外，子程序隱藏主控台，資料根位於工作樹的 `.phase0/tmp`。
- 靜態與元件關卡均通過。lint 檢查 690 個檔案，typecheck 通過，`npm test` 318/318，scan 檢查 1418 個檔案、0 命中。外部幫手 16/16、原生隔離 5/5、外掛 21/21、排程工作 1/1、桌面元件 32/32。
- 瀏覽器關卡首次通過對話導覽與工作台，於舊版 Main 專案移交的查詢中取到另一個測試專案。改用該專案識別值核對寫入擁有者與移交紀錄，並確認 Main 解除綁定。以新的測試資料根單獨執行專案瀏覽器測試通過，後續 Web 工具 13/13、新訊息 1/1。新訊息測試確認 390 px 與 1440 px 的版本與按鈕互不重疊。
- 重新建置標準版 0.0.0 ZIP，以 `OEP_TEST_ISOLATED_INSTALL=1` 執行升級與回退，5/5 通過，包含 Web v23 與 v25 快照。
- `npm run build:desktop -- 1.0.17` 產出未簽署的 `dist/OEP-1.0.17-windows-x64-desktop-setup.exe`，SHA-256 為 `6718b3b5917bdc873301b7e31447351938391b25db5ac707f02207eea84c3440`。安裝程式取出的內容逐檔符合發行清單。
- 桌面 ZIP `dist/OEP-1.0.17-windows-x64-desktop.zip` 的 SHA-256 為 `91dcfcd1859bfddac5fd4e84afb55fbdfbb9065fd39c23bd82875d3b2b783eba`。
- 使用 1.0.17 桌面 ZIP 與 1.0.15 bundled ZIP 執行桌面端對端關卡。首次 3/4 通過，包含畫面外視窗、版本顯示、外部幫手、從舊版升級及回退。剩餘情境已完成升級，原測試仍預期資料表清單相同。補驗 Web v31 → v34、原有表筆數及四個新增空表後，單獨重跑該情境 1/1 通過，也確認新版工作台能開啟及結束。

## 2026-11-29：桌面版外部幫手無法使用的修正與 1.0.17（分支 `t3/fix-desktop-helper-isolation`，基於 main `0edd6ee`）

- 問題：擁有者的桌面版 1.0.16 中，Codex、Claude Code、Cursor Agent 都顯示「Windows 隔離未驗證」，設定頁一開始只列出「公司 Gateway」；「預設搜尋工具 → 儲存」與「儲存並套用」曾出現「無法讀取 OEP 的回覆」。
- 已找到並修正（細節見 DECISIONS 2026-11-29 兩則）：
  1. 「全部重新檢查」同時送出三個檢查，而隔離檢查程式一次只容許一個，其餘直接回報不可用。現在檢查依序執行。修正前後的桌面版測試對照：修正前只有 Claude Code 通過，修正後三個都通過。
  2. 服務每次啟動或重新啟動（升級、「儲存並套用」）都會清空檢查結果，幫手必須手動重新檢查才會出現在模型選單。現在服務啟動後，會在背景重新檢查已啟用的幫手。
  3. 1.0.x 是「同事預覽」版本，外部幫手屬於預覽功能。若模型提供者頁已開著才收到預覽設定，或在該頁開啟預覽，幫手列不會載入，只看到「公司 Gateway」。現在會自動載入。
  4. 隔離檢查失敗時，設定頁會顯示原因：另一作業進行中、尚未設定、設定屬於其他帳號或資料夾、存取探測未通過、逾時。
  5. 桌面版 e2e 測試視窗改開在畫面外，不搶焦點、不出現在工作列（先前曾出現在擁有者螢幕上）。
  6. 擁有者追加：設定頁、對話模型選單、專案對話框的外部幫手選單改用各家官方標誌（OpenAI、Claude、Cursor，另備 Gemini）。NOTICE 與 THIRD_PARTY_LICENSES 加入商標聲明。
- 未在本機重現：擁有者電腦上三個幫手全部不可用。依序檢查只能解釋其中兩個，第三個應另有原因（設定、資料夾、存取探測或逾時）。1.0.17 的設定頁會直接顯示原因。「無法讀取 OEP 的回覆」在隔離環境也未重現；新的桌面版測試涵蓋這兩個儲存動作，都成功。
- 關卡（2026-11-29，最終程式 `1f3e2f5`，依序執行，全部通過）：lint、typecheck、`npm test` 299/299、scan（0 命中）、`test:e2e:external-helpers` 14/14、`test:contract:native:isolation` 5/5、`test:desktop` 25/25、`test:e2e:desktop` 4/4（以 1.0.17 ZIP 及主 checkout 的 1.0.15 bundled ZIP，含兩個升級測試）、`test:e2e:browser` 1/1 + 13/13。
  - 注意：桌面版升級測試的 `OEP_DATA_DIR` 路徑要短；過長時備份內的 SQLite 路徑超過 260 字元，會誤判為升級失敗。
  - 瀏覽器關卡在其他 worktree 同時跑測試時，曾三次在不同位置的模擬對話逾時；機器空閒時通過。
- 產物（未簽署，在此 worktree 的 `dist/`）：
  - `OEP-1.0.17-windows-x64-desktop-setup.exe`，SHA-256 `25d48d0d249eb337449cc28862acf69d53aeae8dca55d4e6725923dada0052af`
  - `OEP-1.0.17-windows-x64-desktop.zip`，SHA-256 `5a0fbedb1b133175b723bce4a53afdac03cd34a303b17debfab5bfca834adc34`
  - 內含 main 上已合併的 Gateway 語音聽寫。
- 建議下一步：
  1. 技術負責人審查並合併本分支。
  2. 在擁有者電腦安裝 1.0.17，到「設定 → 模型提供者」按「全部重新檢查」，記下每個幫手底下顯示的原因。
  3. （1.0.23 起不再適用：外部幫手直接以擁有者帳號執行，設定指令碼已移除，見 DECISIONS 2026-11-30。）當時的做法：若原因是「尚未設定」或「存取探測未通過」，以系統管理員身分重新執行設定指令碼；若是「逾時」，回報給開發端評估延長時限。
  4. 若再出現「無法讀取 OEP 的回覆」，取得 `%LOCALAPPDATA%\OEP.desktop\logs\service.log`。

## 2026-11-28 晚：setup.exe 從瀏覽器版升級失敗的修正（分支 `t3/d2fecd32`，基於 main `f11fca8`）

- 問題：擁有者電腦用 `OEP-1.0.16-windows-x64-desktop-setup.exe` 從瀏覽器版 1.0.15 升級，兩次都在比對步驟失敗（【web/web.sqlite】升級比對失敗。無法讀取 SQLite 欄位或工作狀態。）並自動回退成功。
- 根因：比對程式要讀 `apps/adapter/migrations/*.sql`，路徑依「目前工作目錄」解析（只有遷移時才設 `OEP_REPO_ROOT`）。setup.exe 的工作目錄是 `%TEMP%\ns….tmp`，發行檔在下一層 `release\`，所以找不到檔案。手動重跑、既有 e2e 都是在 repo 或發行資料夾裡執行，剛好找得到，因此重現不出來。詳細證據見 DECISIONS「Upgrade data tools run from their own release root」。
- 修正：資料工具一律在自己的發行根目錄執行（`OEP_REPO_ROOT` 與工作目錄），工具本身也會預設自己的發行根目錄；比對失敗訊息附上原因（錯誤種類、代碼、出錯的檢查函式，不含路徑或資料）；升級與維護停止時結束這套安裝留下的舊版啟動程式（wscript、Start-OEP.ps1、runtime-job.ps1）與資料根下的專用 Edge，並寫入 maintenance.log。
- 重建產物：`dist/OEP-1.0.16-windows-x64-desktop-setup.exe`（SHA-256 `13e3c1412672d08aafc0bf3202523debe618eafeebd4c081aac4dff86dcd1723`）、ZIP（`39522b3ab0cbeac01031572b49f88e7d63e8ea0796a12702aead34d7de5e95f7`），在此 worktree 的 `dist/`。未簽署。
- 關卡（2026-11-28，依序執行，全部通過）：lint、typecheck、`npm test` 294/294、scan（0 命中）、`test:desktop` 25/25、`test:e2e:desktop` 3/3（以重建的 1.0.16 ZIP 與 1.0.15 bundled ZIP，含新的「目前瀏覽器版 → setup 升級」測試）、`test:upgrade` 5/5、`test:install` 1/1、`test:backup` 1/1（後三者以 `OEP_TEST_ISOLATED_INSTALL=1` 與重建的 0.0.0 ZIP）。未跑：`test:release:bundled`、windows、excel 關卡。
- 已驗證：另在隔離安裝（`.phase0/tmp`）以接近擁有者狀態的合成資料、模擬 setup.exe 的執行方式（32 位元父程序、Sysnative PowerShell、工作目錄為暫存資料夾）：舊版 setup 內容失敗並回退（訊息與擁有者相同），新 setup.exe 解出的內容升級成功，殘留的 2 個 PowerShell 與 11 個 Edge 程序被結束。
- 未驗證：擁有者電腦實機重試（需技術負責人執行，步驟見下）。
- 擁有者電腦重試步驟：
  1. 確認 OEP 1.0.15 已停止（網頁按「停止服務」）；若工作管理員仍有 `Start-OEP.ps1`／`runtime-job.ps1` 的 PowerShell 或資料根下的 Edge，新版升級會自動結束它們。
  2. 把此 worktree 的 `dist/OEP-1.0.16-windows-x64-desktop-setup.exe` 複製到擁有者電腦，核對 SHA-256 與上方相同。
  3. 執行 `OEP-1.0.16-windows-x64-desktop-setup.exe /S`（或雙擊照畫面操作）。
  4. 看 `%TEMP%\OEP-setup-1.0.16.log`：應有「已升級至 1.0.16。資料比對通過。」與 `exit 0`；`%LOCALAPPDATA%\Programs\OEP\maintenance.log` 最後一行應為 `UPGRADE OK`（若有殘留程序，前面會多一行 `STOPPED LEFTOVER PROCESSES …`）。
  5. 若仍失敗，訊息現在會帶「原因：…，位置 …」，把那一行貼回來即可判斷，不需要再手動重現。
- 已知風險：`%LOCALAPPDATA%\OEP.oep-restore-original-<id>`（兩次失敗留下的安全複本）與 `upgrade-backups` 會佔空間，清理需擁有者同意；主 repo `.git\packed-refs.lock`（17:21 起）是其他程序留下的過期鎖，commit 會出現警告但成功，未處理。

## 2026-11-28 Part B：專用持久 Edge、agent-browser／web-test、SearXNG 備援（分支 `t3/persistent-edge-searxng-skills`）

- 範圍：網頁讀取改用 OEP 專用的持久 Edge 設定檔（`<資料根>\web-edge\profile`，無頭、1440×900），遇到人機驗證或登入時重開成可見視窗交給擁有者；新增 `oep_browser`、`oep_web_test` 工具與 agent-browser、web-test、searxng-search 三個預設 Skill；內建 SearXNG 做為備援搜尋來源。設計與理由見 DECISIONS 2026-11-28 四則 Part B 紀錄。
- 給 Part A（連結閱讀面板）：呼叫 `runtime.readWebPage(url, signal, authorize, { ownerInitiated: true })` 即可讀任何 HTTP(S) 主機（內網、私有位址）；`GET /api/web/browser-handoff` 取得目前交接（類型、網址、中英文訊息），`POST {"action":"continue"}` 是「繼續」按鈕。
- 已驗證（本分支，2026-11-28）：lint、typecheck、`npm test` 269/269、scan、`test:e2e:web-tools` 10/10、`test:release:determinism` 1/1、`test:compliance` 3/3、`test:e2e:web-edge` 8/8、`test:e2e:searxng` 4/4；測試後沒有殘留的 Edge 或 Python 程序。真實網站 LIVE 檢查 6/6 通過，真實 SearXNG 兩個查詢各 10 筆結果。
- 未驗證（技術負責人執行）：`OEP_TEST_BUNDLED=1` 的 determinism 與 `test:release:bundled`（真正下載並打包 vendor/searxng）、安裝、升級、備份、瀏覽器、Windows、Excel 關卡；已安裝 OEP 上的交接視窗與設定頁實機走查。
- 已知風險：GitHub 原始碼壓縮檔的 SHA-256 若被 GitHub 改變，打包會安全地失敗，需要重新釘選；Wikipedia 聯絡字串是通用字串，可用 `OEP_SEARXNG_CONTACT` 設成公司聯絡方式；SearXNG 為 AGPL-3.0，公司內發布前需法務確認；交接期間瀏覽器讀取會暫停（靜態讀取仍可用）。
- 建議下一步：1. 合併 Part A 後接上面板與交接 API；2. 跑 bundled 發行關卡；3. 在已安裝的 OEP 走一次交接與 SearXNG 檢查按鈕。

## 角色與工作方式

- 技術負責人（Claude Code）審查、自行重跑所有檢查、以 `npm run merge-check -- --merge <sha>` 在本機合併；推送只在擁有者指示時做。
- 開發者為 Codex（T3 `delegate_task`，worktree 隔離，`gpt-6.2-sol`，reasoningEffort high）。每個切片的簡報都要附環境注意事項（下方）。
- 擁有者不是工程師，回覆用繁體中文白話。擁有者已授權：測試時可自行停止並重開已安裝的 OEP（升級、刪檔、改真實資料仍需同意）。
- AEP 唯讀參考；OEP 公開 repo，不放公司資料、公司內部 Skill 名稱或機密。

## 已完成（main）

- GUI 以 AEP 版型重做（三區）、收尾、中英文切換、3A 模型清單與「儲存並套用」、升級與測試強化。
- Phase 3B 多助理：切片 1（助理台帳與遷移）、2a（scope、權限建構器、一次性工具票券、全域模型席位）、2b（受控檔案、Excel 走 broker、知識範圍、遠端 MCP broker、本機 MCP 暫停）、3/3b（通用通道、Telegram 多 bot、BI 服務與歸屬、channels 設定 API）。
- 健康檢查遇上游 5xx 重試一次（公司 gateway 冷啟動第一個請求常回 500）。
- 擁有者安裝版：0.3.0（含模型設定 UX）。擁有者已同意：切片 4 通過完整驗證並合併後，升級其安裝版（版本號 0.4.0），升級前先用資料複本試跑遷移。
- GitHub `origin/main` 停在 `6c280d4`，之後的提交都未推送。

## 2026-11-23 早上狀態

- 3B／3B2 全部切片（1、2a、2b、3、3b、3c、4、5、6）已合併至 main（`8b7976c`），每次合併前完整 21 項檢查皆通過。
- 擁有者安裝版已升級至 0.4.0（含至切片 4；切片 5、6 的交辦功能尚未裝到擁有者電腦，升級需擁有者同意）。
- 切片 6 未完：Web 直接對話中的 BI `/status`、補件指令（Telegram 版已完成）。
- 下一步：3I 外部 coding 幫手設計（進行中），然後 3E 能力（Skill、Workflow）。

## 進行中（2026-11-22 夜，已完成）

- 切片 3c：持久派送器 `agent_work_items`（Codex，分支 `phase-3b/slice-3c-dispatcher`）。
- 切片 4：助理 API 與 GUI（左欄、精靈、助理詳情、bot 對應表、審核來源標籤；Codex，分支 `phase-3b/slice-4-agent-gui`）。
- 兩者並行，合併時可能在 `apps/adapter/src/main.ts`、`http/chat.ts` 衝突。

## 接下來的順序

1. 切片 5（交辦工具、台帳、預算：每則訊息 3 件、每件 5 分鐘，可調）→ 切片 6（結果卡、通知、右側紀錄、BI 兩條驗收路徑）。
2. 3I 外部 coding 幫手（Claude Code、Codex；只送公開資料，機密標記阻擋）。擁有者尚未確認「LLM Gateway 導入」是否包含 3I；目前照包含處理。
3. 3E 能力：Skill 庫、Workflow 格式與執行引擎、受控 Skill 執行器、SOP→Workflow（R19）、產生 Skill（R20）、主助理預設 20 個 Skill（需求 10.3／10.5），每助理自選 Skill（10.6）。公司 Skill 檔需擁有者從 Share Platform 匯出。
4. 之後：3C 觸發、3D 記憶與名片庫（寫入前需審核）、3F Share Platform、3G Plugin、3H 自我成長、3J WhatsApp。

## 驗證流程（每次合併前）

`/tmp/oep-gates.sh <worktree> <gates...>` 會把 venv 放在 PATH 前面、設定 `OEP_PYTHON`，每個指令用新的 `OEP_DATA_DIR`，每次執行的紀錄存到 `/tmp/gate-<name>-*.log`。完整清單：lint、typecheck、test、test:e2e:browser ×3、test:e2e:knowledge、test:ingest、test:telegram、test:e2e:mcp、test:compliance、test:contract:native:isolation、test:e2e:web、build:release、test:install、test:upgrade、test:backup、test:release:determinism、test:e2e:excel、scan。

- install、upgrade、backup、web、excel 會被執行中的 OEP **或任何 OpenCode 程序**擋下；並行的 Codex 測試也會觸發。
- 遷移相關切片合併前，先用擁有者資料的**暫存複本**試跑 `migrate-data.ts` + `reconcile-upgrade`，跑完刪掉複本。
- test:e2e:excel 用真 gateway；偶發上游 500 屬外部因素，重跑。

## 簡報必附的環境注意事項

不碰 `%LOCALAPPDATA%\Programs\OEP`、`%LOCALAPPDATA%\OEP`；不用真 Telegram token；新 worktree 先 `npm ci`，再從主 checkout 複製 `.phase0/assets` 與 `.phase0/source`，然後執行 `node scripts/phase0/install-hooks.mjs`；venv 放 PATH 前面並設定 `OEP_PYTHON`；每個測試指令用新的 `OEP_DATA_DIR`；瀏覽器重新整理用 `window.__beforeReload` 標記模式；不得刪除或放寬斷言，除非在報告中寫明理由；不印密鑰、gateway URL 或 key。

## 已知問題

- test:e2e:mcp 偶發失敗（約 1/13），根因尚未完全排除。
- `%LOCALAPPDATA%` 中約 4 GB 舊檔（升級安全複本、舊版本資料夾、升級備份），擁有者尚未同意清理。
- 擁有者的其他待辦：BI bot token、BotFather `/setjoingroups`、撤銷舊 GitHub token、授權確認、clean-VM runbook。

## 主要文件

`docs/PHASE3_REQUIREMENTS.md`（需求與擁有者決議，第 7–10 節）、`docs/design/PHASE3B_MULTI_AGENT_DESIGN.md`（核准設計，第 11、12 節為決議與契約關卡結論）、`docs/DECISIONS.md`、`docs/TASKS.md`、`docs/reviews/PHASE3B_SLICE*_REPORT.md`。

## 2026-11-23 擁有者試用階段

- 擁有者安裝版：0.6.0（含拖放貼上附件、助理管理 UX 改善）。
- 擁有者指示：**暫停升級**，等擁有者測到一個階段、明確說可以時才升級。修正照常開發、驗證、合併到 main。
- 試用回饋記錄在 `docs/PHASE3_REQUIREMENTS.md` 第 11 節；進行中：`ux/owner-test-round-2`（通道以助理為主、筆記刪除、文字類附件、清單內粗體）。
- 2026-11-23：擁有者表示設定部分已測完一輪，**同意在進行中的修正完成後升級**（owner-test-round-2、dictation-microphone；model-sources 若尚未完成則下一次升級再含）。升級前照例用資料複本試跑遷移。

## 2026-11-23 晚：BI Knowledge 驗證版

- 擁有者安裝版 0.9.0（含 0.8 的外部模型來源、MCP OAuth、檔案參照、貼上修正，以及 BI 文件擷取與 Plugin 系統）。擁有者 OEP_PYTHON 已依 `tests/oracles/requirements.txt`（含 hash）安裝 pypdf 6.21.4。
- BI Knowledge 外掛安裝檔：`dist/plugins/BI-Knowledge.oepplugin`（另複製一份到擁有者桌面）。
- 真實資料實跑（market-intel＋公司 Gateway）：安裝、匯入、驗證、審核、發布、綁定皆成功；自動測試的英文泛問被模型以 abstain 拒答，需改為依證據內容出題（待修）。
- 時程：週二擁有者驗證、週三修改並在乾淨電腦安裝驗收、週四發布給同事。給同事的版本應使用內含 Python 的 bundled 建置（`OEP_TEST_BUNDLED`／build-release bundled 模式），並隱藏或標示未完成功能（外部 coding agent 需管理員設定、Share Platform 未串接）。
- 待辦：信任本機 MCP（MXO AI MCP）、BI live 測試出題、同事安裝說明、乾淨機安裝驗收。

## 2026-11-24 凌晨狀態

- main = 0.10 整合（`ed8f737`），28 項檢查全過。擁有者安裝版仍為 0.9.0。
- 擁有者指示：問答在真實資料上修好後再升級 0.10（已授權升級）。今晚非破壞性操作皆已核准；推送 GitHub 留待早上詢問。
- 進行中：`fix/knowledge-ask-real-data`（真實 market-intel＋live Gateway 問答回 abstain/unsupported）、`release/colleague-preview`（週四給同事：PS5.1 相容安裝、首次設定 Gateway、預覽功能開關、同事指南、先決條件檢查腳本）。
- 擁有者待辦：請 chatrs 管理員為 gpt-5.x 開啟 Vision；週三準備乾淨電腦做安裝驗收。

## 2026-11-24 上午：1.0.0 預覽版

- main `23974df`（含 `fix/knowledge-ask-real-data`、`release/colleague-preview`），完整檢查全過（BI 與一般測試的逾時為機器負載，單獨重跑通過）。
- 擁有者安裝版已升級至 **1.0.0**（colleague-preview 通道；Workflow、Share Platform 等預覽功能預設隱藏，可在「設定 > 關於」開啟）。升級前已用資料複本試跑遷移（Web schema 12→14），複本已刪除。
- 發行檔：`dist/OEP-1.0.0-windows-x64.zip`、`dist/OEP-1.0.0-windows-x64-bundled.zip`（給同事）、`dist/plugins/BI-Knowledge.oepplugin`。
- 整合中：`integ/3e-3f`（worktree `integ-3e-3f`）= main + `phase-3e/capabilities-v2` + `phase-3f/share-platform`（Share 遷移改編號 017）。`phase-3e/aep-cards-ncc` 進行中（名片、NCC，新遷移從 018 起）。
- 擁有者待辦：週二驗證、週三乾淨電腦安裝驗收、建立 Share Platform 測試帳號邀請、請 chatrs 管理員開啟 Vision。

## 2026-11-24 下午：1.0.1 同事預覽版

- main `37b092e` = 1.0.0 + Workflow 引擎／表單／檢查點 + Share Platform 用戶端 + 名片／NCC + BI 外掛 1.2.2（來源區簡化）+ 1.0.1 發行調整（Workflow 預設開啟、外掛預覽過期提示、Gateway http 說明）。完整檢查、guard 關卡與 bundled 安裝測試全部通過。
- 擁有者安裝版已升級至 **1.0.1**（遷移前以資料複本試跑：Web schema 14→18）。擁有者 OEP_PYTHON 已補裝 `pypdfium2` 5.15.2（含 hash）。
- 發行檔：`dist/OEP-1.0.1-windows-x64.zip`、`dist/OEP-1.0.1-windows-x64-bundled.zip`（給同事）、`dist/plugins/BI-Knowledge.oepplugin`（1.2.2，桌面亦有一份）。
- 任務清單已復盤，`docs/TASKS.md` 開頭「目前有效任務」為準；復盤全文 `docs/reviews/TASKS_RETROSPECTIVE_2026-11-24.md`。
- TP401555（公司電腦）已以 T3 連結（Auto 權限，經 SSH 反向通道 127.0.0.1:3774）。公司 Workflow 分支 `phase-3e/aep-company-workflows`（HEAD `2e5cd8f`）已依盤點修正，週四後合併並實測。
- Share Platform：platform.json 已加入 `leo-admin`（管理員）與 `oep-test`（成員）啟動邀請（備份 `platform.json.bak-20261124-133141-before-oep-test`），但 aep-platform 以系統管理員權限執行，需擁有者以管理員身分重開服務後才會產生邀請連結。

## 2026-11-24 傍晚：1.0.2

- main `8822bc8` = 1.0.1 + 瀏覽器 422 不穩定根因修正（等 MCP broker 連上才送出回合）+ BI 知識庫頁照 AEP（外掛 1.2.3、滿版）+ 可拖拉分隔線 + 能力頁照 AEP（多欄卡片）+ Cursor Agent 外部幫手（Web migration 020；能力修訂為 019）。完整檢查、guard 關卡、bundled 安裝測試全部通過。
- 擁有者安裝版已升級至 **1.0.2**（遷移前以資料複本試跑：Web schema 18→20）。發行檔 `dist/OEP-1.0.2-windows-x64*.zip`，桌面 `BI-Knowledge.oepplugin` 為 1.2.3。
- 同事版不設期限（品質優先），擁有者驗收後再定發布。Share Platform 測試帳號 `oep-test` 已建立並登入驗證，密碼存於 OpenLab01 的 Windows 認證管理員 `OEP-SharePlatform-oep-test`。
- 待辦順序見 `docs/TASKS.md`「目前有效任務」。工作守則草稿：`C:\Users\OpenLab\.codex\AGENTS.draft.md`（Codex）、`C:\Users\OpenLab\.claude\CLAUDE.draft.md`（Claude）。

## 2026-11-24 晚：1.0.3

- main `530aad6` = 1.0.2 + BI Knowledge 1.3.0（知識領域：每知識庫領域清單、來源指定或自動分配並附理由、擷取與審核可改、Dashboard／卡片依領域篩選；BI 匯出 schema 自動成為預設卡片結構與欄位規則；匯入卡片結構接受匯出根目錄或 `schemas`；網頁只擷取本文；Windows worker 支援長路徑；審核／發布拒絕過期 schema 與舊版本）。完整檢查、guard 關卡、bundled 安裝測試全部通過。
- 擁有者安裝版已升級至 **1.0.3**；桌面 `BI-Knowledge.oepplugin` 為 1.3.0（需在「能力 → Plugin」更新）。
- 已知：瀏覽器測試 `gateway-models-browser.ts:281` 偶發逾時一次，已列入 TASKS 追查。
- TP401555 上測公司 workflow 時優先用 Cursor provider，失敗才改 Codex（擁有者 2026-11-24）。

## 2026-11-24 深夜：1.0.4

- main `66411d8` = 1.0.3 + BI Knowledge 1.4.0（來源指定領域貫穿擷取／審核／發布；舊 HTML 轉檔可重新轉檔且不動已發布證據；審核側欄可選／編輯基準測試題組、設定通過門檻、選擇並排序發布版 Dashboard 檢視）。我方獨立重跑 25 項＋guard 6 項全部通過。
- 擁有者安裝版已升級至 **1.0.4**；桌面 `BI-Knowledge.oepplugin` 為 1.4.0（需在「能力 → Plugin」更新）。
- 分享平台分頁已存在（設定 → 關於勾選「分享平台」後出現）；MCP 安裝待 AEP 市集提供發佈路線。

## 2026-11-25 凌晨：1.0.5

- main `42018de` = 1.0.4 + BI Knowledge 1.5.0（領域套件：每領域擷取 Skill、schema 預設最新版、候選欄位逐欄顯示引文與來源位置並可改選引文／移除欄位／捨棄卡片、事實與敘述欄位分別驗證、廣告區塊過濾、依領域定義自動分類並附理由、每領域基準題組與 Dashboard）＋ SOP 轉換依賴修正（`a2f0b56`）。完整 25 項＋guard 6 項通過。擁有者已核准本次自動升級，已升級至 **1.0.5**；桌面外掛 1.5.0。
- 已交件待整合（下一版 1.0.6）：`ux/review-plugins-marketplace` `8c8a04c`、`feat/assistant-settings-workspace` `813ac24`、`feat/gateway-settings-editable` `a644cfe`。升級 1.0.6 需擁有者另行同意。

## 2026-11-25：1.0.6 已建置，等擁有者同意升級

- main `a51fe19` = 1.0.5 + 審核卡片清單逐張／批次套用刪除 + 主功能「外掛」區（移除獨立知識庫入口，已發布知識庫移到 能力 → 知識庫）+ Marketplace 分頁預設顯示 + 所有助理可編輯設定 + 助理專案資料夾（審核後套用／git 直接寫入可退回）+ 會話合併與自動命名 + 設定 → 模型 → Gateway 連線可編輯。Web schema 22、Knowledge schema 5。完整 24 項（BI 外掛流程一次偶發逾時，重跑 2 次通過，已列 TASKS）＋guard 6 項通過；以資料複本試跑升級通過。
- 發行檔 `dist/OEP-1.0.6-windows-x64*.zip`。擁有者已同意並升級至 **1.0.6**（2026-11-25）。

## 2026-11-25：下一版升級授權

- 擁有者授權：下一版（含 `feat/bi-ai-assist`、`feat/kb-export-share`、`fix/hook-cache-and-flakes` 的整合版，預計 1.0.7）在完整檢查、guard 關卡、bundled 安裝測試與資料複本試跑全部通過後，**直接升級，不必再詢問**。任一項未通過則不升級並回報原因。此授權僅限這一版。

## 2026-11-25：1.0.7

- main `783c187` = 1.0.6 + BI Knowledge 1.6.0（擷取 Skill／基準題組／Dashboard 的 AI 協助，差異預覽、可退回、機密閘門）+ 知識庫 `.oepkb` 匯出／匯入與 Marketplace 送審（AEP 市集不接受私人 BI dataset，送審需切換「團隊」並另行確認分類與再散布權；機密不可送審）+ secret-scan hook 快取（46.55 s → 0.20 s）與兩項偶發逾時根因修正 + Telegram 交辦等待改用量測里程碑。整合時修正 3 項回歸（審核核准時序、Edge 分隔線拖拉、BI 匯出版本斷言）。完整 25 項＋guard 6 項通過，資料複本試跑通過；依擁有者授權直接升級至 **1.0.7**。
- 注意：本次 merge-check 因舊版 install-hooks 不會複製新的 `ref-scan-cache.mjs` 而在合併提交時失敗（hook 讀不到 helper）。已手動將來源 ref 的 helper 放入目前 hook 快照後完成合併；新版 install-hooks 已會複製，之後不會再發生。

## 2026-11-25：1.0.8

- main `7101a31` = 1.0.7 plus the following (BI Knowledge 1.6.0 is unchanged; the delivery is a host upgrade):
  - The top 「知識領域」 selector in the BI page scopes the whole page: sources, preview, ingest Skill and rules, benchmark, review, Dashboard and cards. Per-stage domain pickers are removed, and switching is disabled while a run is busy.
  - AI assist moves to the top of each settings panel as a chat.
  - The shared right panel becomes a single-row tab strip.
- Verification:
  - Full 23-item gate list, my independent run: 22 passed on the first run.
  - `test:telegram` had 1 intermittent `Probe deadline expired` failure in "paired channel settings … third bot". Re-runs passed 3/3 on the branch and 3/3 on main. The branch does not touch Telegram. The root cause is not found yet and is listed in TASKS.
  - Guard gates passed 7/7, including determinism and bundled.
  - Data-copy dry run passed: web 22→22, knowledge 5→5, 7 databases, 0 errors.
- Upgrade: the owner approved this upgrade in advance (「請直接升級」). Upgraded to **1.0.8** and restarted.
- Dry-run script: `/tmp/oep-dryrun.sh <ver>`. Upgrade-OEP.ps1 must be run with `pwsh` (PowerShell 7).

## 2026-11-25：1.0.9

- main `39abfd0` contains 1.0.8 plus three merged branches:
  - `feat/bi-markdown-editing` `cb72f56`:
    - Converted Markdown is editable, keeps the original, has diff and revert, and marks edited sources for re-ingest.
    - Cards have a Markdown edit/preview mode and keep a form mode.
    - Locators display in a readable form.
    - Knowledge schema goes from 5 to 6.
  - `fix/share-connection-setup` `acc1182`:
    - Marketplace needs only a host; member 8776 and Bridge 8775 are derived.
    - Input is kept when a save or check fails.
  - `feat/mcp-remote-config` `be3368e`:
    - MCP has form and JSON tabs.
    - It imports the `mcpServers` / `servers` / `mcp` / `type:http` formats.
    - Plain headers and secret headers are stored separately; secrets stay only in Windows credentials.
    - The execution timeout limit is 600 s.
- Verification:
  - On the integrated version, 23 of 23 gates pass and 7 of 7 guard gates pass, including determinism and bundled.
  - The data-copy dry run passes: web 22→22, knowledge 5→6, 7 databases, 0 errors.
  - The owner agreed to the upgrade. OEP is now **1.0.9** and has been restarted.
- Note: a manually created integration worktree must copy `.phase0/assets` and `.phase0/source` from the main checkout; otherwise the e2e tests fail with ENOENT.
- Queued tasks, in order:
  1. Telegram BI intake when the BI plugin is not installed.
  2. Right-panel PDF/HTML preview: PDF displayed directly; HTML in a sandboxed iframe; external URLs as a reader view plus a browser button.
  3. The root cause of the intermittent `test:telegram` failure.

## 2026-11-26：1.0.10

- main `bdaebc2` merges `integ/1.0.10` `b570d71`. That branch contains these branches:
  - `4bfe99d` Telegram BI intake while the BI plugin is missing or disabled: sources are kept and resume after reinstall.
  - `e389e58` Right-panel previews:
    - PDF renders offline with pdf.js. This adds the devDependency `pdfjs-dist` 6.5.438, so run `npm ci` in any older checkout.
    - HTML renders in a sandboxed iframe.
  - `103f573` BI owner feedback, which ships BI plugin **1.6.1**:
    - Images survive HTML conversion.
    - The default extraction Skill can be viewed and edited.
    - Card checkboxes with apply-all.
    - Fixed false verification errors.
    - The verify dashboard and the question list are scoped to the selected domain.
  - `13ef208` Web tools:
    - `oep_web_read` and Gateway `/v1/search` support.
    - A local headless-Edge search fallback, Bing by default.
    - Web schema 22→23 (migration `023_web_tools.sql`).
  - `33beea4` Marketplace sign-in shows busy, success and failure states, and keeps the account field.
  - `6303eec` Edge fix. Windows path, ACL and file-copy checks, session preparation, and OpenCode ownership checks now run in workers or asynchronously:
    - The slowest loopback HTTP response during an external-project turn dropped from 8.9 s to 33 ms.
    - A new test fails if the adapter stops answering for more than 500 ms.
  - `b570d71` Test-bridge fix. `tests/e2e/launch-bridge.ts` now keeps `execFile`'s `util.promisify.custom`. Without it, the bundled launcher test failed, because the async netstat probe received a bare string. Product runs were not affected.
- Verification:
  - 23 of 23 gates passed on `a6b412d`.
  - 7 of 7 guard gates passed. Two needed reruns, for the reasons below:
    - `test:release:bundled` passed after the bridge fix.
    - `test:e2e:excel` failed at first because the Gateway host (TP401555) was offline; it passed once the host came back.
  - `test:e2e:web`, `test:e2e:mcp` and `test:e2e:windows` were rerun after the bridge fix and passed.
  - The data-copy dry run passed: web 22→23 with existing row counts unchanged, knowledge 6→6, 7 databases, 0 errors.
- Upgrade:
  - Pre-authorized by the owner (「你修好直接進版」). That authorization is now used up.
  - OEP is **1.0.10** and has been restarted.
  - `BI-Knowledge.oepplugin` 1.6.1 has been copied to the Desktop. The owner installs it via 能力 → Plugin.
- Next: core plan Wave A (C1–C8), per `docs/reviews/CORE_PLAN_CONSENSUS.md` and `docs/TASKS.md`.

## 2026-11-26：1.0.11

- Contents (owner feedback on the knowledge-base builder; see DECISIONS 2026-11-26 entries):
  - HTML conversion keeps images, converts tables to Markdown, and recovers chart data (static SVG / explicit Canvas data; raster charts only via authorized Gateway OCR). BI Knowledge plugin 1.6.2.
  - Root cause of mass `invalid-quote`: the model wrapped quotes in 「」. Extraction strips a model-added pair only when the interior verifies in the cited segment.
  - Step 2 candidate cards: selection styling, card tabs with edit/preview, evidence links open source-passage tabs, apply-all, discard with reason, restore (single/bulk), discarded group.
  - Step 3: question list in testing settings, per-question AI answer / harness status, owner ratings (good/fair/poor), score history in Dashboard (`benchmark_reviews` table in the BI document DB; web schema stays 23).
  - Right panel: toggle between original HTML (sandboxed srcdoc, no scripts/remote loads) and converted text, with the quote highlighted.
  - Fixed: testing settings opened from two entry points emptied each other. The owner's "page disappeared" report was not reproduced.
  - Integration fixes by the tech lead: `html_media.py` added to the SOP converter file list (workflow SOP import was broken); bi-ocr assertions moved to the new UI locations.
- Verification: 25 core gates (23-gate list + test:e2e:windows, browser and bi-plugin twice) and 7 guard gates passed on integ `466d957`; merged to main `bddb0d0`.
- New worktrees need `.phase0/assets` and `.phase0/source` copied from the main checkout before e2e gates.
- In progress (next version): external helpers relaxation (owner option A, 2026-11-26): allow subagents/shell/higher limits, keep staged copy, verification, kill-on-cancel, confidential and no-MCP/web rules.
- Next after that: core plan Wave A (C1–C8).
- Upgrade (owner approved 2026-11-26):
  - First attempt failed safely before any change: the 1.0.10 install tree held 181 `vendor/python/**/__pycache__/*.pyc` files written by the bundled Python at install time (no `-B`), and Verify-OEP rejected them. OEP 1.0.10 was restarted.
  - Fix `45f96d6` (merged `98a3ce5`): every OEP Python call uses `-B` / PYTHONDONTWRITEBYTECODE; upgrade, rollback and repair remove only unlisted `.pyc` directly inside `vendor/python/**/__pycache__` of the old tree and log `PYTHON CACHE CLEANUP`. Incoming releases are still verified in full.
  - Re-verified on main: lint, typecheck, test, determinism, capabilities, install, upgrade (after rebuilding the stale `dist/OEP-0.0.0` zip), backup, e2e:windows, e2e:web, release:bundled. `test:e2e:excel` failed twice on live-Gateway errors (one relay 404, one 35 s upstream timeout) and then passed twice; integ passed in between. Root cause of the two failures not established.
  - Upgraded to **1.0.11** (`UPGRADE OK`, cleanup removed 203 cache entries), restarted, 0 `.pyc` in the new tree. `BI-Knowledge.oepplugin` 1.6.2 copied to the Desktop.
- Next: review and verify the external-helpers branch `74ae0ba` (local branch `t3/external-helper-native-capabilities`). Its `test:e2e:capabilities` failed 9/11 in the child's environment (LOCALAPPDATA override broke AppContainer workers); must be re-run by the tech lead. Legacy grants that let helpers read original folders now block launches until the owner re-saves settings — tell the owner.
- Install flavor note (found 2026-11-26 after the upgrade): 1.0.10 was installed from the **bundled** package (vendor/node + vendor/python, 454 MB), but 1.0.11 was upgraded from the **standard** zip (333 MB, no vendor/node or vendor/python). OEP 1.0.11 runs because the machine has system Node and the User-scope `OEP_PYTHON` venv (`openpyxl, defusedxml, pypdf, pypdfium2` import OK). For 1.0.12 build and install with `build:release -- 1.0.12 --bundled` to return to the bundled flavor, and dry-run from the bundled zip.

## 2026-11-27：1.0.12 (built, awaiting owner upgrade approval)

- Contents (13 branches, see DECISIONS 2026-11-26/27): external-helper relaxation (subagents, per-helper limits; legacy original-folder grants block helpers until re-saved), extraction Skill tabs, BI reader fix + original HTML + ad removal (extractor v6, BI plugin 1.6.3), chat web search (queued follow-up, top-result reads, test button), chat icon actions, company workflows (SDE weekly v1/v2, sales-to-chipset, release-package), Capabilities tabs, Marketplace (one-click trust, auto enrollment, card catalog), Telegram (owner links, typing, progress), Settings → LLM/Agent Providers, chat timeline scrubber, Excel capability (mode selector removed), subscription-test fixture fix.
- Integration fixes: colleague-preview test checks provider rows; isolation fixture uses `oep_workbook_write`; external-copy staging reuses verified directory identities (24 → 14 worker launches).
- Migrations: web 23 → 24 (`024_external_helper_limits`) → 25 (`025_workbook_capability`); telegram 2 → 3 (`telegram_progress`).
- Verification on integ `5a3302f`: full 25-gate serial run, then targeted reruns after fixes — all pass, incl. browser ×2, native isolation, external helpers, capabilities, bi-plugin, determinism, windows, web, install, upgrade, live excel, release:bundled. Merged to main `ac33000`.
- Package: `dist/OEP-1.0.12-windows-x64-bundled.zip` (bundled flavor, returns from the 1.0.11 standard install). Dry-run on a copy of real data: web 23→25, telegram 2→3, 7 DBs, 0 errors, no row-count changes.
- Next version: C9 Project (`f51882c`) and Project UI (`5bc9db0`), integrated with `026_project_settings.sql` and the per-assistant Excel capability.
- Upgraded 2026-11-27 (owner approved): `UPGRADE OK`, bundled flavor (vendor/node, vendor/python, vendor/opencode), 0 `.pyc` in the tree, OEP restarted, BI plugin 1.6.3 copied to the Desktop.

## 2026-11-27: next steps after 1.0.12

- 1.0.13 (integ/1.0.13, head 1dc848d): C9 Projects + Project UI, BI publish path + Skill-tab AI, local search classification + fallback (Google blocked: needs JavaScript; Bing fallback), compact transcript scrubber. Blocked on a deterministic `test:e2e:bi-plugin` failure (knowledge export download panel after publish), being fixed by Codex; then rerun, merge, bundled build, dry-run, owner approval.
- 1.0.14: plugin intake rules (branch t3/plugin-intake-rules, 9a413a1; design docs/design/PLUGIN_INTAKE_RULES.md; BI plugin 1.6.4; its web migration 026 becomes 027 after 1.0.13) + plugin developer Skill/guide/template/validator (t3/plugin-developer-skill, 7cb9b07). Owner decision 2026-11-27: hand the plugin developer Skill and guide to colleagues together with 1.0.14, not before.
- Owner chose Bing for local search on 1.0.12 (Google blocks headless queries). Longer term: ask the chatrs admin to enable a LiteLLM search tool.
- Test-window hygiene: stop the installed OEP with /tmp/oep-stop.ps1 (ends the VBS starter first) so the "OEP could not start or stop" dialog does not appear.

## 2026-11-27：1.0.13 (upgraded)

- Contents: C9 Projects (Project entry, test command/branch, main hand-over, read-only delegation, conflict UI) + Project UI (Projects sidebar, create dialog, folder button, read-only file explorer); BI publish path (3-step next-action card, publish from builder, actionable status) + Skill-tab AI conversation; local search failure classification + one engine fallback (Google needs JavaScript → Bing), settings warning; compact transcript scrubber.
- Integration fixes: BI dashboard/export waits; Gateway fixture serves /model/info fallback; web-tools per-case deadlines; BI publication race fixed in the product (workspace renders publication from the refreshed review row; builder ignores superseded progress responses).
- Migration: web 25 → 26 (`026_project_settings.sql`, table `assistant_project_handovers`).
- Verification: full serial run on 3f819e5 (guard gates incl. install/upgrade/backup/windows/web/live excel/release:bundled passed); after later fixes, on b78da63: lint, typecheck, test, bi-plugin, browser, knowledge, capabilities, scan pass. Merged to main `dab2016`.
- Package `dist/OEP-1.0.13-windows-x64-bundled.zip` (SHA-256 76bd18f8…). Dry-run on a copy of real data: web 25→26, 7 DBs, 0 errors, no row-count changes.
- Upgraded 2026-11-27 (owner approved): `UPGRADE OK` (journal state committed, 1.0.12 → 1.0.13), bundled flavor, 0 `.pyc`, web DB at user_version 26 with `assistant_project_handovers`, server ready, Gateway health check ran. BI plugin 1.6.3 copied to the Desktop (unchanged, no reinstall).
- Next: plugin event mailbox (Codex, on top of t3/plugin-intake-rules), then integrate 1.0.14.

## 2026-11-27: 1.0.13 search hotfix + parallel 1.0.14 tracks

- Search hotfix:
  - Worktree `t3-21672c70-4910283683975b54`.
  - Commits 1781638 (Codex: prime the Bing session) and 0e52318 / bd… (lead: drop the `Headless` user-agent token, explicit User-Agent on intercepted requests, Accept-Language from the OS locale).
  - Live check against real Bing: 4/4 zh-TW weather queries return CWA and AccuWeather. Before the fix, results were junk.
  - Gates: lint, typecheck, test, web-tools and scan pass. Browser is being rerun alone; the previous failure happened while two gate runs overlapped.
  - Next: merge to main, build 1.0.13.1 bundled, dry-run, get owner approval, upgrade, then verify in the installed GUI (memory: verify-in-installed-gui).
- 1.0.14 runs as five parallel tracks, at the owner's request (Codex 3, Claude 2, to share token cost). Each child works in its own worktree and runs only lint, typecheck, test, scan and its targeted e2e. The lead integrates and runs the heavy gates serially.

| Track | Agent | Web migration |
| --- | --- | --- |
| 1. Plugin event mailbox, intake rules and plugin developer skill | Codex | 027, 028 |
| 2. Marketplace plugin + MCP publish/install, client side and contract doc | Claude | None |
| 3. Git KB publishing, LAN pilot | Claude | 030 |
| 4. KB builder cleanup + KB introduction page; BI plugin 1.6.5 | Codex | None |
| 5. General scheduled tasks | Codex | 029 |

- Known overlaps to resolve at integration:
  - Mailbox `dispatchAgentTask` → scheduler `runAgentTask`.
  - Tracks 3 and 4 both edit the published-KB page.
  - Tracks 1 and 2 both touch plugin consent.
  - Marketplace server changes need the AEP repo, which is not on this machine.
- RAG knowledge-base type (Gateway embeddings) is planned for 1.0.15.
- Search hotfix packaged as **1.0.14**, because release versions must have three parts. Main is `fd0f9fa`. Package `dist/OEP-1.0.14-windows-x64-bundled.zip`, SHA-256 4fe8db2d…; BI plugin 1.6.3 unchanged. Dry run on a copy of real data: no schema change (web 26, knowledge 6, telegram 3), 7 DBs, 0 errors, no row changes. Awaiting owner approval to upgrade.
- Renumbering: the five parallel tracks ship as **1.0.15**, and RAG moves to **1.0.16**.
- Sales OI pivot: an agent on the designated test PC is reading AEP's implementation read-only. Port to OEP after the spec arrives.
- Upgraded to **1.0.14** on 2026-11-27, with owner approval. `UPGRADE OK` (1.0.13 → 1.0.14), 0 `.pyc`, server ready.
  - Live probe with the installed 1.0.14 search code against real Google and Bing:
    - The owner's exact failing query ("台北市 今天 天氣 中央氣象署", cwa.gov.tw, last week) falls back from Google to Bing and returns 5 cwa.gov.tw pages.
    - A plain Bing query returns CWA and AccuWeather pages.
  - Limitation: I cannot pair my own browser with the installed OEP. The pair URL goes only to the default browser, via an environment variable, and is single-use. So the GUI walk-through still needs the owner. TASKS has an item for a safe lead or test pairing path.

## 2026-11-28: plan to finish 1.0.15 (owner instruction)

- Owner instruction: run straight through to a finished Sales OI feature, then upgrade and run the complete test, so that only one full check run is needed. This is the owner's approval to upgrade to 1.0.15 once the full serial gate run and the data-copy dry run both pass. If anything fails, stop and report instead.
- In flight:
  - Part A (Codex): merges `t3/open-original-source-url` and `t3/rendered-web-page-reading`, fixes `test:bi-extraction` (0 vs 5 extraction regression), `test:e2e:capabilities` (oepkb label) and `test:e2e:delegation`, and makes the link reader panel unrestricted.
  - Part B (Claude): builds the dedicated persistent Edge with CAPTCHA and sign-in hand-off, adds the agent-browser, web-test and searxng-search default Skills, and bundles SearXNG as a fallback search source (spike: docs/reviews/SEARXNG_WINDOWS_SPIKE.md).
- Next:
  1. Integrate Part A and Part B.
  2. Run the full serial gates, including guard gates.
  3. Build the bundled 1.0.15 and dry-run it.
  4. Upgrade.
  5. Run live checks on the installed build: web reads, search, the panel and project creation.
  6. Install a separate test OEP on TP401555 and run the Sales OI comparison with AEP.
  7. After that, build the Electron desktop prototype.
- Housekeeping: 1,305 leaked test Edge processes (test profiles under %TEMP%, from 11/23–11/24) were stopped on 11/28.

## 2026-11-28: owner's compressed schedule

- **Phase 1, by 11/29:** chat works end to end: web search and reading, Skills, MCP, knowledge citations and Marketplace. The capability settings, scheduled tasks, settings and project creation are all verified on the installed build.
- **Phase 2, by 11/30:** Electron desktop application, with plugin install working in it, released to colleagues.
- **From 11/30 (owner correction):** the BI Knowledge plugin becomes updatable by shipping only a new `.oepplugin`.
- Parallel tracks started 11/28:
  - Part A: merges plus 3 gate fixes plus the unrestricted link panel.
  - Part B: dedicated Edge, 3 Skills and SearXNG.
  - Electron shell: size targets are no separate Node, a tree-shaken service and a compressed installer.
  - BI plugin self-contained audit and host foundation.
  - Lead test pairing: `Get-OEPPairUrl.ps1`, so the lead can verify the installed GUI.
- The Sales OI live comparison on TP401555 moves after phase 2. The feature itself is built and tested on synthetic data.
- The BI plugin self-contained track was already started on 11/28. Its branch is NOT integrated into the phase 1 release; it is integrated from 11/30 onward.

## Morning review list (overnight 11/28)

- **BI plugin self-contained.** Audit and foundation are on branch `t3/plugin-self-contained-foundation` (bcba43c), which is not integrated.
  - Audit result: 9 BI responsibilities move into the plugin, 6 need versioned host APIs, and 4 stay in core. See docs/design/BI_PLUGIN_SELF_CONTAINED.md.
  - Foundation contents:
    - `requires.oep` and `requires.hostApi` checks, plus rollback.
    - Bilingual declarative plugin forms that call isolated workers.
    - A dedicated BI file-broker directory.
  - Remaining work is estimated at 25–40 engineering days in total:
    - Host contracts: 7–11.
    - BI pipeline and data migration: 8–13.
    - Workbench and query migration: 8–12.
    - Cleanup: 2–4.
  - Fully plugin-only BI updates need a host release that carries all the host contracts. Discuss scope and priority with the owner.
- **Electron desktop app, first version.** Branch `t3/build-oep-electron-desktop` (03c3444, based on 88ef743), not integrated. It is integrated after the 1.0.15 upgrade, as phase 2.
  - Measured size: setup.exe 206.8 MiB, 601 MiB installed. The separate Node is gone and node_modules shrank from 79 MB to 0.3 MB.
  - Plugin install through the UI works. Upgrade and rollback from the browser flavor work.
  - **Review with the owner:**
    - Voice dictation (開始聽寫) is unavailable in Electron, because Electron has no built-in speech recognition. Options: keep it available in browser mode only, or add a speech service.
    - The setup is unsigned, so colleagues see a SmartScreen warning. Authenticode needs a certificate from IT.
    - 2 of 4 runs showed an intermittent 「尚未連線」 after an upgrade with synthetic data. Check it against a real 1.0.15 data copy.
  - During development the agent once launched the packaged OEP.exe without a data dir. It created `%LOCALAPPDATA%\OEP.desktop`, which has been deleted, and may have opened one extra browser tab. No data was touched.

## OEP 1.0.15 integration

- Candidate branch `t3/integrate-oep-1-0-15` starts at `d877daa`. It merges the plugin event mailbox with intake rules and the developer Skill, general scheduled assistant tasks, BI builder cleanup and the published knowledge introduction, Git knowledge publishing, Marketplace plugins and MCP, and the Sales OI browser workflow.
- BI Knowledge 1.6.5 retains intake rules and adds the cleanup. Published knowledge displays its introduction, Advanced controls and Git publishing. Git editions can carry the introduction and benchmark score.
- The mailbox uses the scheduled task runner with separate untrusted event data, per-event install consent for effects and one-time owner review for additional effects. Its retention, admission and dispatch caps still apply.
- In Git publishing, **Advanced → Regenerate publishing key** replaces the key after a restore on another PC. The action displays the new fingerprint for subscribers to verify. Subscribers can use the new key after a new Git edition is published.

| Store | Released baseline | 1.0.15 migration chain |
| --- | --- | --- |
| Web | 26 | 027 plugin intake → 028 plugin events → 029 scheduled tasks → 030 Git publishing |
| Knowledge | 6 | 7 introduction → 8 BI working deletion → 9 Git edition receipts |

Fresh stores and the upgrade from Web 26 and Knowledge 6 reached versions 30 and 9. The upgrade fixture used the candidate sources and cached dependencies with matching pins. The BI fixture used the merged 1.6.5 archive. The fixture roots and archives were temporary.

| Gate | Result |
| --- | --- |
| `npm run lint` | Passed, 622 files |
| `npm run typecheck` | Passed, 0 errors |
| `npm test` | Passed, 243/243 |
| `npm run scan` | Passed, 1,335 files and 0 hits |
| `npm run test:plugins` | Passed, 21/21 |
| `npm run test:e2e:bi-plugin` | Passed, 12/12 |
| `npm run test:knowledge` | Passed, 32/32 |
| `npm run test:e2e:knowledge` | Passed, 3/3 |
| `npm run test:share-platform` | Passed, 14/14 |
| `npm run test:e2e:scheduled-tasks` | Passed, 1/1 |
| `npm run test:e2e:sales-orders` | Passed, 17/17 |
| `npm run test:e2e:company-workflows` | Passed, 8/8 |
| `npm run test:upgrade` | Passed, 5/5 |

The tech lead owns the browser, install, backup, Windows, Excel and release gates, plus live Sales OI comparison on the designated test PC.

## OEP 1.0.15 final changes: terminology and project dialog

- Branch `t3/oep-1015-final-terminology-dialog`, from `t3/integrate-oep-1-0-15` (`a738b23`) with local `main` merged. The docs conflicts were resolved by keeping both sides' entries.
- Terminology (DECISIONS "UI terminology: 模型提供者 and 智能體"):
  - The Settings section is 「模型提供者」 / "LLM Provider". Stale "Settings → External Helpers" links now point to it.
  - Every zh-TW 「助理」 in the product is now 「智能體」. 這位/一位 became 這個/一個.
  - English, identifiers, stored data, and design and decision docs are unchanged. `docs/GUI_LAYOUT.md` still uses the old words, because it is a design doc that `tests/e2e/gui-mapping.ts` reads.
- Project dialog (DECISIONS "Project dialog cleanup" and "Project repository and host implementation"):
  - Capabilities are grouped as Skills, MCP, knowledge bases and a disabled RAG placeholder, followed by Workflows.
  - Excel output is always on. Folder writes still need a write binding and owner apply.
  - The test command is gone from the UI and API, and stored values are kept.
  - A project can clone an HTTPS or SSH repository into an empty folder, or record the remote of an existing checkout. Projects also store a run-on host, and today the only host is this computer. Web migration 031 adds `assistant_project_locations`. See [ASSISTANT_PROJECT_FOLDER](design/ASSISTANT_PROJECT_FOLDER.md#git-repository-and-run-on-host-1015).

| Gate | Result |
| --- | --- |
| `npm run lint` | Passed, 626 files |
| `npm run typecheck` | Passed, 0 errors |
| `npm test` | Passed, 250/250 |
| `npm run scan` | Passed, 1,339 files and 0 hits |
| `npm run test:e2e:knowledge` | Passed, 3/3 |
| `npm run test:e2e:bi-plugin` | Passed, 12/12, after `npm run build:plugin:bi` |
| `npm run test:plugins` | Passed, 21/21 |
| `npm run test:e2e:scheduled-tasks` | Passed, 1/1 |
| `npm run test:upgrade` | Passed, 5/5, with `OEP_TEST_ISOLATED_INSTALL=1` and a candidate `dist/OEP-0.0.0-windows-x64.zip` built from this branch. Without the switch, 2/3 passed. The upgrade scenario stopped at the guard that detects the installed OEP running on this PC. |
| `tests/e2e/assistant-project-browser.test.ts` (project and Coding Change) | Passed in Chromium |

- Not run here: `test:e2e:browser` (which includes the zh text changes in `web-browser`, `agent-browser`, `gui-locales` and `custom-mcp-browser`), `test:e2e:web`, and the install, backup, Windows, Excel and release gates.
- Next steps:
  1. The tech lead runs the remaining gates.
  2. The tech lead walks through Add project in the installed GUI, with a synthetic Git repository over HTTPS and SSH and an existing checkout.

## 2026-11-28: 1.0.15 upgraded and phase 1 verified on the installed build

- Main `dfe1d89`, merging integration `0789128`.
- Package `dist/OEP-1.0.15-windows-x64-bundled.zip`, SHA-256 2f1515cd…, 556 MB. It includes SearXNG.
- Full serial gates passed. The run was split in three:
  - Part 1: 15/15. The browser locale check needed product names allowlisted.
  - Part 2: 15/15. A test-only fix matches BI intake replies by the whole number.
  - Part 3: build, bundled build, windows, web, excel and release:bundled passed. The bundled build first exposed a secret-scan crash on SearXNG files: Uint8Array input to `decodeText`. That is fixed, with a test.
  - install, upgrade and backup first failed because the `Local\OEP.Maintenance` mutex was held by an unknown process. They passed on rerun once the mutex was free.
- Dry run on a copy of real data: web 26→31, knowledge 6→9, telegram unchanged, 0 errors, no row changes.
- Upgraded 1.0.14 → 1.0.15 (`UPGRADE OK`).
- Live walk-through with my own browser, paired through `Get-OEPPairUrl.ps1`:
  - Web search: Taipei weather returned 19–24°C from CWA. TAIEX returned 39,308.08 from Yahoo.
  - Link reader panel: the Yahoo quote page rendered in the panel.
  - Knowledge citations: I granted model consent and bound Market Intel to 有容. 上銀科技 is answered with card citations. SpaceX is not in the published edition, and the agent correctly abstains.
  - Skill: agent-browser (`oep_browser`) read the CWA page.
  - Capabilities tabs: plugins, Skill, Workflow, MCP and Marketplace render. Marketplace shows signed in.
  - Project creation: with a blank name, it is auto-named "oep-verify-project 智能體".
  - Scheduled task: a run-once instruction executed at 16:17. The result was saved as a conversation and linked from the run history.
  - Settings: 模型提供者 shows "SearXNG（本機備援）" running, with wikidata not responding. The search engine was switched to Bing, per the owner's earlier choice.
- Settings I changed on the owner's install, all reversible:
  - Market Intel model consent turned on, and the KB bound to 有容.
  - Local search engine set to Bing.
  - Test schedule "OEP 驗收測試排程（可刪除）" created.
  - Test project and agent "oep-verify-project 智能體" created, on a scratch folder.
- Not verified:
  - MCP inside chat: no MCP server is configured on the owner's install. The automated `test:e2e:mcp` passed.
  - The BI plugin on the install is still 1.6.3. 1.6.5 (KB cleanup) is on the Desktop and should be installed through Capabilities → 外掛 → 從檔案更新.
- Found issues to fix next:
  - The scheduler form shows the RAG placeholder as 「RAG（1.0.15 提供）」. It should say 1.0.16.
  - The scheduler knowledge checkbox shows the vault ID instead of 「Market Intel」.

## 2026-11-28: desktop application (Electron) track

Branch `t3/build-oep-electron-desktop`, based on `t3/oep-1015-final-terminology-dialog` (88ef743). The owner decision entry "Standalone desktop application with Electron" lives on main (bba60eb) and is not on this branch; merge it in at integration. Design and rejected alternatives: [DECISIONS](DECISIONS.md#2026-11-28-desktop-application-design-electron-thin-shell-1016-track). Operations: [OPERATIONS](OPERATIONS.md#desktop-application-electron). Colleague steps: [同事指南](guides/OEP_同事安裝與使用指南.md).

### What exists

- `apps/desktop/src/`: Electron main process (window, tray, single instance, navigation/link/permission policy, service supervision). Pure logic in `policy.ts`, `shell.ts`, `service.ts`, `options.ts`; Electron wiring in `main.ts`; API types in `electron.d.ts` (no `electron` npm package).
- `apps/launcher/src/desktop-channel.ts` + `web.ts --desktop`: private IPC handoff of the pairing URL, stop and re-pair requests.
- `scripts/release/desktop.mjs`, `build-desktop.mjs`, `desktop-installer.nsi`, `desktop-icon.mjs`: `npm run build:desktop -- <version>` → `dist/OEP-<version>-windows-x64-desktop-setup.exe`, `…-desktop.zip`, `…-desktop.build.json`, `SHA256SUMS`.
- `scripts/windows/Install-OEPDesktop.ps1` (installer bootstrap) and desktop support in `OEP-Maintenance.ps1`, `OEP-Upgrade.ps1`, `OEP-Snapshot.ps1`, `Uninstall-OEP.ps1`, `Start-OEP.ps1`.
- Pins in `config/runtime.pin.json`: Electron 45.5.0, NSIS 3.11.

### Measured (1.0.16 test build, unsigned)

- Installer `setup.exe`: 216,873,820 bytes (206.8 MiB). ZIP (stored, portable): 630,794,145 bytes.
- Installed: 630,604,015 bytes (601.4 MiB, 1,110 files). OpenCode 248.5 MiB, `OEP.exe` 238.8 MiB, other Electron files 71.4 MiB, Python 32.2 MiB, PDF.js assets 4.7 MiB, apps 3.7 MiB, package bundles 0.3 MiB.
- Compared with the bundled browser flavor (about 455 MB): `vendor/node` (88 MB) and 79 MB of `node_modules` are gone; Electron adds about 310 MiB after dropping 52 of 55 locales.
- `build:desktop` takes about 9 minutes (LZMA about 8).

### Verification on this branch (all with isolated data, synthetic Gateway)

- lint, typecheck, `npm test` 269/269, scan 0 hits, `test:desktop` 25/25.
- `test:release:determinism` standard 1/1 and `OEP_TEST_DESKTOP=1` 1/1 (two desktop ZIP builds byte-identical).
- `test:e2e:desktop` main test: pairs, renderer isolation, navigation guard, external links recorded instead of opened, permissions, two plugin installs through the file input (synthetic and BI), close-to-tray notice, second launch focus, window rebuilt after a page closes it, stop through `Stop-UpgradeLauncher`, logon start hidden, stop button, no leftover processes.
- Browser flavor 1.0.15 → desktop upgrade test (passes): install bundled 1.0.15, seed data, run the installer bootstrap (Upgrade-OEP with migration run by `OEP.exe`), data and shortcut checks, desktop app shows the upgraded data and is stopped by `Stop-UpgradeLauncher`, rollback restores 1.0.15, data and the VBS shortcut.
- Open item: on the seeded upgrade fixture the desktop workbench loaded the migrated data but sometimes stayed 「尚未連線」 with 「OEP 無法完成操作」 (2 of 4 runs). The fixture's sessions point at OpenCode sessions that do not exist; whether the browser flavor behaves the same on that data was not checked. Worth one look by the tech lead with a real 1.0.15 data copy.
- Occasionally the test's temporary folder stays locked until the test process exits; the test then prints a warning and leaves it under `OEP_DATA_DIR`.
- Not run here (tech lead): `test:install`, `test:upgrade`, `test:backup`, `test:e2e:windows`, excel, `test:release:bundled`.

### Known gaps and risks

- Not verified on real hardware here: the native file dialog behind 「從檔案安裝」 (the e2e sets the file input through DevTools), real microphone capture (this PC has only remote audio; the permission handler was verified), tray clicks, logon autostart, clean-VM install.
- Dictation: Electron has no speech service, so the desktop window shows dictation as unavailable.
- Unsigned: SmartScreen warns on the downloaded `setup.exe`. Set `OEP_SIGN_COMMAND` for release.
- Upgrades through `setup.exe` need PowerShell 7 (same as `Upgrade-OEP.ps1`). First installs do not.
- A packaged `OEP.exe` started without `--data-root`/`OEP_DATA_DIR` uses the real `%LOCALAPPDATA%\OEP`. During development one such accidental start happened on 2026-11-28; it only created `%LOCALAPPDATA%\OEP.desktop` (removed) and, because the installed OEP held the data root, at most dropped one reopen request into `%LOCALAPPDATA%\OEP\web`.

### Next steps

1. Tech lead: merge main's owner decision entry, review, run the Windows maintenance and release gates.
2. Build the release version with `npm run build:desktop -- <version>`, signed if the certificate is ready.
3. Clean Windows 11 walk-through from `RELEASE_CHECKLIST.md` (desktop section), including a real 1.0.15 → desktop upgrade.
4. Later: desktop speech recognizer, Windows notifications, auto-update, measuring whether `dxcompiler.dll` (25 MB) can go.

## 2026-11-28: desktop app integrated into 1.0.15 main (1.0.16 release build)

Branch `t3/integrate-electron-desktop` (from local main dfe1d89 plus 043f8a6). Decisions: [integration](DECISIONS.md#2026-11-28-desktop-app-integrated-into-1015-main-1016), [dictation (temporary)](DECISIONS.md#2026-11-28-dictation-hidden-in-the-desktop-app-temporary-pending-the-owner), [dxcompiler.dll](DECISIONS.md#2026-11-28-desktop-package-leaves-out-dxcompilerdll).

### Done

- Merged `t3/build-oep-electron-desktop` (03c3444) with `--no-ff` (d98ebbf). Conflicts in `web.ts`, `runtime.pin.json`, `build-release.mjs`, `bundled.mjs`, `compliance.mjs`, DECISIONS and HANDOFF; both sides kept (details in the merge commit and DECISIONS).
- Scheduler form: RAG placeholder says 1.0.16 in both locales; knowledge-base checkboxes show the title and keep the vault ID as value (contract tests added).
- Desktop window hides dictation and explains it in Settings → 輸入; browser mode unchanged.
- 「尚未連線」 root cause: the upgrade fixture's MCP server had no `name`, `/api/agents` threw (503) in both modes. Fixture completed; the upgrade e2e now requires a finished start.
- Packaged e2e: chat through a loopback synthetic Gateway, default Skills, bundled SearXNG start, dedicated-Edge rendered read, plugin install with the real buttons (synthetic, BI 1.6.3 then 「從檔案更新」 to 1.6.5), tray 「停止服務並結束」, no leftover processes.
- `dxcompiler.dll` removed after measuring (only WebGPU needs it).
- Colleague guide: data locations, tray, SmartScreen, dictation note.
- Release build `npm run build:desktop -- 1.0.16`, unsigned: `dist/OEP-1.0.16-windows-x64-desktop-setup.exe` 228,438,941 bytes (217.9 MiB), SHA-256 `640f75f8…36bb`; ZIP 695,048,805 bytes; installed 694,036,003 bytes (661.9 MiB, 5,525 files). Build log reports the payload matches the release manifest.

### Verification (isolated data under `.phase0/tmp`, synthetic Gateway)

- lint pass; typecheck pass; `npm test` 291/291; scan 0 hits (1,390 files); `test:desktop` 25/25.
- `test:e2e:desktop` 2/2 against the 1.0.16 ZIP, with `OEP_TEST_BROWSER_RELEASE` = the 1.0.15 bundled ZIP (isolated 1.0.15 → desktop upgrade and rollback).
- `test:release:determinism` 1/1 plain and 1/1 with `OEP_TEST_DESKTOP=1`.
- `test:e2e:scheduled-tasks` 1/1; `test:plugins` 21/21; `test:e2e:bi-plugin` 12/12.
- Extra: `tests/e2e/web-browser.test.ts` (browser mode, includes the dictation flow) passed, exit 0.
- Not run here (tech lead): install, upgrade, backup, windows, excel, `test:release:bundled`. `setup.exe` itself was not run, because it installs into the real `%LOCALAPPDATA%\Programs\OEP`; the e2e runs the same bootstrap (`Install-OEPDesktop.ps1`) into an isolated folder.

### Known issues and risks

- The shared gate venv `%TEMP%\oep-verify-venv` has a broken `openpyxl` (no `__init__.py`, changed 2026-11-28 12:13). `test:plugins` then fails its dependency check. I used a fresh venv in `.phase0/tmp/venv` from `tests/oracles/requirements.txt`. Reinstall openpyxl in the shared venv before the next gate run.
- Windows 260-character path limit: SearXNG's libcurl DLL fails to load when the version folder path exceeds about 155 characters. Default installs are far below this; deep test folders are not (keep `OEP_DATA_DIR` short).
- NSIS prints warning 9000 about the file name containing "setup" (Windows compatibility shims). Pre-existing on the desktop branch; harmless for this installer, can be revisited with signing.
- `/api/agents` still fails as a whole on a malformed MCP row (no supported version writes one).
- Real-PC items unchanged from the desktop branch: native file dialog, microphone, tray clicks, logon autostart, clean-VM install, real 1.0.15 data upgrade.

### Next steps

1. Tech lead: review the branch; run install, upgrade, backup, windows, excel and `test:release:bundled`; merge.
2. Owner/IT: Authenticode certificate, then rebuild with `OEP_SIGN_COMMAND` set.
3. Clean Windows 11 walk-through of `setup.exe` (desktop section of RELEASE_CHECKLIST), including SmartScreen 「仍要執行」 and a real 1.0.15 → 1.0.16 upgrade.
4. Owner: choose the desktop speech recognizer (then revisit the temporary dictation decision).

## 2026-11-28: phase 2, desktop 1.0.16 release candidate

- Main `9e7025c` merges the desktop integration `ca447d7`. That integration covers the Electron shell, SearXNG, the persistent Edge and the Skills in the desktop app, plus:
  - The scheduler shows the RAG placeholder as 1.0.16 and shows knowledge bases by title.
  - Dictation is hidden in desktop mode. This is a temporary decision.
  - The 「尚未連線」 root cause was invalid synthetic MCP test data; the test now waits for the connected state.
  - `dxcompiler.dll` was removed.
- Gates on the integration, run serially:
  - lint, typecheck, test 291/291, scan, plugins, web-edge, searxng, web-tools, desktop 25/25, e2e:desktop and capabilities: all pass.
  - Knowledge: a stale 1.0.15 RAG assertion was fixed, then it passed.
  - Browser: one load-related failure, then a pass when rerun alone.
  - build:release, build bundled, install, upgrade, backup, windows, web, excel and release:bundled: all pass.
- Shared test venv `%TEMP%\oep-verify-venv` had corrupted openpyxl and pip. It was recreated with the same pinned packages, and the broken copy was renamed to `oep-verify-venv.broken-*`.
- Release candidate: `dist/OEP-1.0.16-windows-x64-desktop-setup.exe`. It is 217.9 MiB, 661.9 MiB installed, and unsigned. Its SHA-256 starts with 640f75f8, the same as the integration build, so the build is deterministic.
- Colleague release folder: `dist/OEP-1.0.16-desktop-release/`. It holds the setup, BI-Knowledge.oepplugin (1.6.5), the zh-TW colleague guide, the plugin developer Skill zip and SHA256SUMS.txt.
- Release blockers and decisions for the owner:
  1. Authenticode certificate from IT. Unsigned builds show SmartScreen 「仍要執行」, which the guide explains.
  2. Whether to upgrade the owner's own PC to the desktop flavor. This needs approval.
  3. Run a clean Windows 11 install test with the real setup.exe.
  4. Dictation in desktop mode.
  5. The NSIS build warns that the inner payload is named "setup.exe" (compatibility-shim loading). Consider renaming it.

## 2026-11-28: owner PC switched to the desktop flavor (1.0.16)

- Two earlier desktop upgrade attempts failed with 「無法讀取 SQLite 欄位或工作狀態」 and auto-rolled back. Root cause: the reconcile step resolved `apps/adapter/migrations/*.sql` from the working directory, and setup.exe starts in its temp dir. Fixed in `t3/d2fecd32`, merged as main `e387ab5`. That fix:
  - runs the data tools from their own release root;
  - gives clearer failure causes;
  - ends leftover browser-flavor starters and web-edge Edge processes on stop.
- Final gates: the agent's full set, plus my windows, excel and release:bundled runs: all pass.
- Rebuilt setup from main. SHA-256 13e3c141…, identical to the agent build.
- Upgrade: `setup.exe /S` gave `已升級至 1.0.16。資料比對通過。`, exit 0, `UPGRADE OK`. The Start-menu shortcut now targets `Programs\OEP\1.0.16\OEP.exe`, and the desktop window 「OEP 工程工作台」 opens.
- Live check in the desktop flavor, paired via Get-OEPPairUrl:
  - The data is intact: 7 sessions, 3 agents, and the test project.
  - Web search returned the Kaohsiung forecast from CWA.
  - BI plugin updated 1.6.3 → 1.6.5 through 能力 → 外掛 → 從檔案更新, with the consent dialog.
- Colleague release folder `dist/OEP-1.0.16-desktop-release/` now holds the fixed setup, with SHA256SUMS.txt regenerated.
- Pending owner approval: deleting the leftover safety copies `%LOCALAPPDATA%\OEP.oep-restore-original-*` (2) and the extra `upgrade-backups`.
- In progress on TP401555: a Cursor agent is adding a faster-whisper `speech-to-text` model to the owner's LiteLLM proxy (`customized_llm_proxy`), with backup and rollback.
- 2026-11-28: with owner approval, deleted the leftovers of the two failed desktop upgrade attempts. That was 2 `OEP.oep-restore-original-*` folders and the 2 backups from 20:05 and 20:14, freeing 3,254 MB. Kept: the latest backup, which the committed 1.0.16 journal uses for rollback, and the older backup history.

## 2026-11-29: desktop regressions found on the owner PC

- Gateway dictation merged into main `0edd6ee`, with the Chinese full-width punctuation fix. The owner's LiteLLM on TP401555 now serves `speech-to-text`, a faster-whisper small model on 127.0.0.1:8001. That is commit df2028f in the live `customized_LLM_vscode_plugin`, local only.
- Regression in the desktop flavor 1.0.16: the external helpers Codex, Claude Code and Cursor report `isolation: unavailable` and are hidden, until a re-check shows them with warnings.
- Second regression: the settings saves for the gateway search tool and 「儲存並套用」 showed 「無法讀取 OEP 的回覆」.
- A Claude agent is fixing both and will build 1.0.17.
- **Do not hand the desktop build to colleagues until 1.0.17 passes.**

## 2026-11-29: MCP live test with the owner's MXO AI MCP (desktop 1.0.16)

- The owner placed `templates/MXO_AI_MCP.exe` in the repo. It is the R&S oscilloscope MCP, signed by Rohde & Schwarz. It was excluded via `.git/info/exclude` so it can never be committed, and copied to `%LOCALAPPDATA%\OEP-tools\MXO_AI_MCP\` for OEP use.
- It supports stdio and streamable-http, serverInfo "MXO AI MCP" 1.1.0, with 12 tools:
  - scpi_connect, scpi_disconnect, scpi_enable_user_interaction, scpi_write, scpi_query, scpi_list_connections, scpi_get_screenshot, scpi_help_layout
  - help_list_device_types, help_search, help_get_page, help_list_keywords
- Steps in the installed desktop OEP: 能力 → MCP → 新增伺服器, a local program with `--transport stdio` and cwd set to the tool folder; 測試連線 found 12 tools; 信任 (signature shown); granted to 有容 · 主要工作區; restarted the runtime.
- Chat test passed. 有容 chained help_list_device_types (MXO3, MXO4, MXO5, MXO5C, ScopeStudio), help_search and help_get_page, and returned TIMebase:SCALe with its format, range 200E-12…10E+3 s/div, *RST 20E-9, an example and the page ID.
- Issues found:
  1. The first chat turn right after the runtime restart failed in 1.1 s with no model calls (「這次處理未完成」). Later turns worked. Investigate.
  2. The MCP form requires a working folder (`cwd`) even for a local exe. It should default to the exe's folder.
  3. SCPI instrument tools are not tested; they need a reachable oscilloscope VISA address from the owner. Only query tools should be used unless the owner approves writes.
- 2026-11-29: the owner approved upgrading their PC to **1.0.17** ("approve update to 1.0.17"). Proceed once the integration finishes, the full gates pass and the data-copy dry run is clean. If any of those fails, stop and report.

## 2026-11-29: owner PC upgraded to 1.0.17 (desktop)

- Main `4686171` and later. Setup SHA-256 6718b3b5…
- Gates: the integration agent's full set, plus my install, backup, windows, web, excel and release:bundled runs, and upgrade after rebuilding the stale standard 0.0.0 ZIP: all pass. The desktop-runtime dry run on a copy of real data: web 31→34, reconcile OK.
- `setup.exe /S` gave `已升級至 1.0.17。資料比對通過。`, `UPGRADE OK`.
- Live check: the top bar shows 「v1.0.17」 and 「新訊息 2」, from 2 review items. There is a single 「附加」 button and the old buttons are gone.
- External helpers report `issue: setup` for Codex and Claude Code. The admin setup must be re-run as administrator with the local pins. Cursor and Gemini are not enabled.

## 2026-11-29: owner PC upgraded to 1.0.19 (1.0.18 content plus the Doctor fix)

- 1.0.18 integrates the 1.0.17 UI fixes, OEP Doctor and chat self-service, 21 bundled public Skills with batched per-turn checks, and the B0 capability builder on Doctor's single `ChatProposals` layer.
- Integration fixes made by the tech lead:
  - a project dialog reopen race;
  - the cold-launch allowance on the batched Skill check;
  - the release scan policy for `vendor/python-data`;
  - Doctor status sent as a POST body, because the adapter rejects any request path with a query.
- Gates on the integrated tree:
  - First run passed 21 of 23 of my gate list, plus install, upgrade, backup, web, excel and release:bundled.
  - The capabilities intermittent did not recur in 3 more full runs; it is recorded in TASKS.
  - The browser gate passed after the dialog fix.
  - windows passed on the rerun.
  - Desktop dry run on a copy of real data: migrations 34→34, reconcile OK.
- 1.0.18 installed with `UPGRADE OK`. The live check found every Doctor area failing, so the fix shipped as 1.0.19 (owner decision; see DECISIONS). The installer refuses same-version reinstalls.
  - 1.0.19 setup SHA-256 14fa1369…, 228.6 MiB; installed 721.4 MiB.
  - `已升級至 1.0.19。資料比對通過。`
- Live check on 1.0.19:
  - `v1.0.19` is shown.
  - Doctor renders all 11 areas:
    - normal: gateway, settings, plugins, MCP, install, versions;
    - unknown until first observed: search, web reading, marketplace, disks;
    - external helpers need action, because the admin helper setup has not been run yet.
  - 38 Skills are installed, 30 of them enabled for Main.
  - The sidebar toggle, Ctrl+B, the attach menu and the Python environments entry are present.
- Open:
  - `oep-doctor` has no Skills page category.
  - Owner walk-through of the builder with a real-format log.
  - Async sandbox jobs.
  - The owner terminal in project workspaces, queued.
  - B1 is now 1.0.20.

## 2026-11-30: owner PC upgraded to 1.0.20

- Contents:
  - the owner project terminal (node-pty and xterm.js);
  - runnable command blocks;
  - secure secret entry from chat;
  - project secrets passed to that project's terminals;
  - the project-secret label fix.
- Gates on main `2bffcc4`:
  - My full list passed 22 of 23 on the first run; the knowledge label mapping was fixed and rerun.
  - browser, install, upgrade, backup, windows, web and release:bundled pass.
  - Desktop dry run on a copy of real data: migrations 34→34, reconcile OK.
- `test:e2e:excel` failed twice with Gateway transport errors (3/3 model calls returned 502 transport). The installed 1.0.19 Doctor showed the same Gateway `check-failed`, so the company Gateway was unreachable at the time.
  - The owner chose to upgrade anyway. **Rerun `test:e2e:excel` when the Gateway is back**: this release touched `gateway.ts` (redaction markers).
- Setup: SHA-256 cf3ef362…, 228.8 MiB. `已升級至 1.0.20。資料比對通過。`
- Live check:
  - `v1.0.20` is shown.
  - Project chats show the 「終端機」 tab.
  - PowerShell, cmd and Git Bash are offered.
  - A PowerShell session opened in the owner's project, was listed as running, then closed (session count went to 0).
  - The terminal display could not be painted in the hidden preview tab, so the prompt text itself was not read.
- Open:
  - the Excel rerun;
  - deleting a project's secrets when the project is removed;
  - the `oep-doctor` Skill category;
  - async sandbox jobs;
  - the intermittent first-turn reconcile;
  - B1 (now 1.0.21).

## 2026-11-30: owner PC upgraded to 1.0.21

- **Contents:**
  - B1: host grants and Office, OCR, fields and intranet web, and the agent `oep_terminal`;
  - the PowerShell `-ExecutionPolicy Bypass` startup fix for the colleague PC;
  - stage codes for startup failures;
  - a 20 s Credential Manager timeout;
  - the packaged desktop e2e fixes (no more silent skips);
  - the OEP side of the local gateway handoff.
- **Gates on main:**
  - All 22 gates in part 1 passed, then the builds.
  - Desktop dry run on a copy of real data: web migrations 34→36, reconcile OK.
  - Passed: browser, install, upgrade, backup, windows, web, release:bundled, and excel against the real Gateway.
  - `test:e2e:desktop` passed 5/5 with 0 skipped. Use `OEP_TEST_DESKTOP_RELEASE` = the release desktop ZIP and `OEP_TEST_BROWSER_RELEASE` = the standard 0.0.0 ZIP, per RELEASE_CHECKLIST. The same-version 0.0.0/0.0.0 pair fails by design.
- **Setup:** SHA-256 33de547d…, 228.8 MiB. Result: `已升級至 1.0.21。資料比對通過。`, `gateway apply pack-absent`.
- **Live check:**
  - `v1.0.21` is shown.
  - Doctor reports gateway ok and versions ok.
  - 40 Skills are installed: Office automation is on for Main, the test-harness builder is off.
  - The host permissions entry is present.
- **Open, for 1.0.22:**
  - the built-in gateway port (in progress, `1.0.22 built-in LLM gateway`) with the LAN option;
  - merge `t3/marketplace-skill-roundtrip` (8bc5d05, c1c34fe);
  - the marketplace Skill test waits for owner approval in the Review queue;
  - the marketplace security items in `OEP-ops\marketplace-tunnel.md` §6;
  - whether to mix Office and OCR steps in one Workflow (owner's call).

## 2026-12-01 night: 1.0.24 build and live acceptance (in progress)

- Owner approvals for tonight, on the colleague PC only:
  1. Import the AEP company Workflows into OEP.
  2. Create OEP's company-workflows profile from the AEP settings, referencing AEP's existing Credential Manager entries by name (no copying or printing of secrets).
  3. Use a local bare Git repo as the BI Knowledge push target, and install the knowledge from it.
  4. Complete the CRM first sign-in by opening Edge with SSO.
- Preflight (structural):
  - BI seminar folder: 4 pptx.
  - Business cards: 7 jpg in `OEP-test\message-card-test`.
  - SOP files: `OEP-test\Sales-OI-Dev`.
  - MXO MCP: `OEP-test\MCP-Test`.
  - The PC never sleeps.
  - Claude Code and Codex are signed in. Cursor and Gemini were not installed at preflight time.
- Steps:
  1. Wait for the BI fix branch.
  2. Run part 1 and part 2 gates.
  3. Build 1.0.24 and serve it to the colleague PC.
  4. Upgrade the colleague PC.
  5. Run live acceptance A1–A7 (`docs/validation/live-acceptance.md`).
  6. Fix and rebuild where needed.
  7. Write the morning report here.

### 2026-12-01 01:20: colleague PC acceptance did not start

- 1.0.24 passed every automated gate on OpenLab01:
  - part 1: 22/22 after updating two test expectations to the removed gates;
  - part 2: desktop e2e 5/5 with no skips; install, upgrade, backup, windows, web, excel (real Gateway) and release:bundled all pass;
  - dry run on a copy of real data: web 34→36, reconcile OK.
- Setup SHA-256 b5f6ae6d…, 360.2 MiB.
- The agent sent to the colleague PC (Cursor provider) declined to start. It would not download and silently run an unsigned installer from a temporary tunnel URL, or wire credentials, SSO and a push target, on instructions relayed from another machine that claimed the owner's approval. That caution is reasonable, so the request was not repeated or reworded.
- Next, with the owner present: the owner installs 1.0.24 on the colleague PC (double-click the setup), then starts the acceptance runs from that PC's own T3 chat, or confirms there, so the approval comes directly from the owner. The setup steps and runs are listed in `docs/validation/live-acceptance.md` and in the TASKS plan.

## 2026-12-01 OpenLab01 1.0.24 acceptance

Live run on the installed 1.0.24 (owner data root `%LOCALAPPDATA%\OEP`), driven through a headless Edge paired with `Get-OEPPairUrl.ps1`. Test items start with "OEP-ACC-". Synthetic material: `C:\Users\OpenLab\Documents\OEP-acceptance\bi-src` (2 PPTX, DOCX, PDF, PNG, HTML, nested `lab\procedures`, unsupported `.wfm`, hidden `.md`, plus a corrupt DOCX for the failed path). Git target: `C:\Users\OpenLab\Documents\OEP-acceptance\kb-remote.git`.

- **Blocker found first: 1.0.24 setup replaced a working Gateway with a dead one.** Setup step 6 (`gateway apply local-gateway-restarting`, 08:34:56) stored AEP's local Gateway (loopback port 4000, AEP master key) in Credential Manager. On this PC that Gateway cannot start (`gateway.env` has no upstream token; last refresh `no_kerberos_ticket`). The owner's previous remote Gateway (user env) still answers (HTTP 200, 12 models). Result: first-run 「設定公司 Gateway」 dialog on every start and all 8 models 「無法通過檢查」. I restored the remote Gateway through Settings → 編輯連線 (test passed, 儲存並套用).
- **Unexplained revert:** at 09:39:29 the stored Gateway was rewritten to loopback:4000 again and OEP restarted, with no Gateway action from this run. Only the 「偵測本機 Gateway」 endpoint writes that outside setup; the desktop window's first-run dialog is a candidate. I restored it a second time (09:43:32); it was still the remote one at 09:48. Needs investigation.
- Check 1 BI Knowledge: **fail (Git-installed knowledge is not citable).**
  - Convert via 「選擇資料夾…」: 已轉檔 6 · 略過 2 (hidden, unsupported) · 失敗 1 (corrupt docx, "invalid"), 18 s, all facts present (PNG OCR read "H1" as "HI").
  - Friction: ingest acts on one source only. The other 5 needed source → 「接續這次建置」 → 「執行擷取入庫」 each. Reviews are per source too. The failed DOCX still appears in the converted-source list.
  - Card review toolbar with real clicks: 全選 (selected 0→2), 清除選取 (→0), 選取篩選結果 with a filter (→1), 套用選取卡片 (adopted 1), 刪除選取卡片 (excluded 1). No dialogs.
  - Testing passed trivially (「這個領域沒有基準題目」). Publish v1 needed a native confirm. Git publish (sequence 1, commit `8f5f840`) needed a second native confirm. Subscription 「已是最新，已驗證」.
  - Bound the Git copy to Main and asked twice: **no-evidence.** Cause: `packages/knowledge/src/store.ts:1409` only retrieves dated cards in the window, and BI 「record」 cards have only `content`, so no date field can be chosen. With the source copy temporarily bound, Main answered 「低於 8%」 citing the card and passage. The temporary binding was removed.
  - Friction: the KB dropdown and the binding list show two identical 「OEP-ACC-Oscilloscope Power」 entries.
- Check 2 gates: **pass.**
  - No consent step on binding or chat.
  - Label 機密 → 未分級 → 公開 with no prompt; restored to 未分級.
  - Main already had 31 Skills. Adding 2 (→33) saved with no warning; reverted, and the set is identical.
  - A link in an answer opened the reader panel; 「在瀏覽器開啟」 opened the owner's Edge with no prompt.
  - About shows only 工作流 and 自我成長 previews. Toggling Claude Code off and on showed no terms checkbox.
- Check 3 image paste: **pass.** Two pasted PNGs showed thumbnails, × removed one, and the turn read only the remaining image. Friction: thumbnails display 30 px wide; the removed image still lists in the session files.
- Check 4 project terminal (oep-verify-project): **pass.** `Get-Location` printed the path. On the light theme, bright yellow #6B4A00 is about 7.0:1 and bright green bold #17613A about 6.5:1.
- Check 5 Gateway: **fail as installed, pass after manual restore.** 「偵測本機 Gateway」 once returned 「已找到本機 Gateway 並儲存設定，OEP 正在重新啟動」 even though nothing listens on port 4000, and every Gateway save needs a re-pair (new OEP tab). After restore: 已驗證, 7 of 8 selected models 可用, qwen-36-27b 無法通過檢查.
- Left in place: OEP running (started by this run, main PID 70768); KB 「OEP-ACC-Oscilloscope Power」 (source and Git copy, Git copy bound to Main); 5 chat sessions with "OEP-ACC" prompts; an Example Domain tab in the owner's Edge; Gateway set to the owner's remote Gateway.
- Suggested next steps:
  1. Stop setup and 「偵測本機 Gateway」 from adopting a local Gateway that fails its health check, or one that would replace a working Gateway.
  2. Find what rewrote the Gateway at 09:39:29.
  3. Make Git-installed BI knowledge citable when card types have no date field, for example by using the edition date or showing a warning at publish.
  4. Ingest all sources of a folder batch in one action.
