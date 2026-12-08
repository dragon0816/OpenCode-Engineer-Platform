# OEP 交接

更新 2026-12-04（Asia/Taipei）。舊內容見 `git log -p docs/HANDOFF.md`。

## 專案文件第一階段（`t3/project-memory`）

- 從 1.0.47 候選版 `a09f5a5` 開發。專案設定及專案列提供「專案文件」與「繼續未完成工作」。預設文件資料夾為 `.oep/`，可在交接頁籤切換。舊文件保留於原處。
- 五份 Markdown 各自儲存與檢查版本。助理可透過 `oep_file_read` 查閱文件及歷史，並用 `oep_project_docs_update` 登錄待核實的文件變更。已驗證的回合更新交接與月檔。對話的變更對照使用附加資料面板。
- 驗證全部使用合成資料。完整合約在 `.phase0/` 內以獨立安裝根與測試設定檔重跑，併行度 6，共 916 通過、1 略過。Chromium 驗證包含繁中 390 px 與英文 1440 px 的更新對照、儲存衝突和續做流程。
- [格式、容量與保留規則](DECISIONS.md#2026-12-04-use-the-standard-project-document-set-for-project-memory) · [任務與驗證](TASKS.md#專案文件第一階段2026-12-04)

## 1.0.47 整合候選版

- 本機分支 `t3/integrate-1047` 從已發行 1.0.46 的 main 建立，依序合併 `t3/integrate-1046`、`t3/orchestration-phase1-fixes` 和 `t3/chat-workflow-test-run`。
- Web 資料庫從 38 升至 40。遷移 039 加入智能體協調設定，040 將 Workflow 試跑連到 Web 對話。Gateway runtime 沿用 main 的分段置換與 Python 輔助程式。
- 公開版已建置。ZIP 與安裝程式位於 `dist/`。128 個二進位檔皆通過允許清單檢查，安裝程式內容與發行清單相符。驗證結果見 [TASKS.md](TASKS.md) 的 1.0.47 整合項目。

## 分支 `t3/no-unsigned-helpers`（2026-12-04 下午，未合併、未 push）

給接手整合的人。這條分支從 main `d6386bd`（1.0.45）開出，目的只有一個：**OEP 不再出貨或建置任何自己的執行檔與程式庫**，因為公司防毒（Symantec Endpoint Protection）隔離了 `oep-job-helper.exe`，升級因此中止。

- **做了什麼。** 原本由 `oep-job-helper.exe`、`oep-system-proxy.exe` 以及會編譯 C# 的 PowerShell 指令碼做的事，全部改成「用 OEP 隨附的 Python（`vendor/python/python.exe`，Python 基金會簽章）執行 `scripts/windows/*.py`，以 ctypes 直接呼叫 Windows」。五個指令碼：`oep_job.py`（專案指令、終端機、外部幫手的 Windows Job）、`runtime-job.py`（啟動 OpenCode 的監督程式）、`plugin-job.py`（外掛沙盒）、`system-proxy-helper.py`（系統 Proxy 與登入）、`oep_credentials.py`（Windows 認證管理員）。完整說明與允許清單在 `docs/DECISIONS.md` 最後一節「No programs or libraries of OEP's own」。
- **發行建置多了一道檢查。** `scripts/release/binary-allowlist.mjs` 會列出封存檔內每個執行檔與程式庫，只要有一個不是已固定雜湊的第三方檔案，建置就失敗。1.0.46 桌面版共 128 個，全部在清單內。
- **驗證狀態**見 `docs/TASKS.md`「移除 OEP 自建的未簽章程式」一節與分支最後一個 commit 的說明。完整 `npm test` 本輪依指示未跑，由技術負責人執行。
- **已知未做。**
  1. 安裝程式仍有三處、附加資料夾對話框一處用 `Add-Type` 編譯 C#（都由擁有者手動啟動，1.0.45 在公司電腦未被警告）。清單在 `tests/contract/no-unsigned-code.test.ts`。
  2. `OEP.exe` 與安裝程式本身沒有簽章，需程式碼簽章憑證。
  3. 尚未在公司電腦確認防毒對「python.exe 呼叫 Job／認證管理員」的判定。若被擋，第一個症狀是 OpenCode 無法啟動，OEP 記錄檔會有 `OEP job helper did not answer: ...`。
- **與其他分支的關係。** `t3/hotfix-signin-redirect` 讓「安裝時缺少幫手程式」不致命；合併本分支後那個檔案根本不存在，兩者不衝突但該容錯不再需要。`windows-job-helper.ts`、`project-writer-jobs.ts`、`system-proxy.ts`、`build-release.mjs` 改動較大，合併時以本分支為準。
- **建議下一步。** (1) 技術負責人跑完整 `npm test`；(2) 合併進 `t3/integrate-1046` 後重建公開版與公司版；(3) 在 TP401555 安裝並看防毒紀錄；(4) 再決定是否處理安裝程式的 `Add-Type`。

## 1.0.46 候選版紀錄

更新 2026-12-04 下午（Asia/Taipei）。

**目標與範圍**

- 把三條開發線整合成 1.0.46 候選版並讓驗證全部通過：既有的 `t3/integrate-1045`（main `d6386bd` 加上安裝與啟動修正、OEP 說明知識庫、1.0.44 對話與交辦修正）、`t3/orchestration-phase1`（多家 AI 幫手在同一專案協作的第一階段）、`t3/bi-convert-mvp`（BI 知識庫的文件轉換可自選 Skill 與助理）。
- 整合分支是 `t3/integrate-1046`，只在本機，沒有 push，也沒有合併到 main。技術負責人審查後再把 main 快轉（fast-forward）過去。

**已完成（皆已驗證）**

- 兩次合併的衝突都已解決，兩邊的決策與任務紀錄完整保留。細節見 `docs/DECISIONS.md` 2026-12-04「Integrate 1.0.46」。
- 修正「兩個交辦同時開始時其中一個失敗」：OEP 每次連到 OpenCode（OEP 內部執行模型對話的引擎）都會先確認對方是自己啟動的程序，電腦忙碌時這個確認會超時。超時發生在送出任何內容之前，所以重送是安全的；原本「建立對話」與「停止」沒有重送，現在會重送。
- 修正專案終端機的瀏覽器測試：專案路徑很長時 PowerShell 提示字元會換行，測試原本沒有考慮；另外綁定專案資料夾在電腦忙碌時會超過瀏覽器指令的 10 秒，測試改為等 OEP 自己的回應。產品行為沒有改。
- 查清楚先前被當成「環境問題」的失敗各自需要什麼環境（見下方「驗證方式」）。

**驗證結果（Windows、合成資料、每個測試套件單獨依序執行）**

- 程式檢查：lint 1,011 檔、typecheck、build 通過；敏感資料掃描 1,887 檔 0 筆。
- `npm test`：913 項中 909 過、1 略過（需手動開啟的桌面登入測試）、3 失敗。3 項失敗都是「測試用的檔案放在程式資料夾內會被產品拒絕」，改放 `C:oep-td-1046x` 後該三個檔案 54 項全過。
- Gateway：合約 83 項中 82 過 1 略過、Python 56/56、端對端 7/7。桌面合約 72/72、原生安裝精靈 10/10。
- 發行檔：1.0.46 ZIP 建置成功，隔離安裝 1/1、備份與還原 1/1、升級與回復 7/7。
- 說明知識庫：合約（含文件與介面文字是否一致的檢查）12/12、瀏覽器 1/1。
- 交辦與幫手：提示字數預算 1/1、交辦端對端 4/4（跑三次）、多幫手協作第一階段 1/1、幫手安裝 8/8、外部幫手 26 項中 25 過（剩下 1 項同樣是檔案位置問題，放到程式資料夾外即通過）。
- BI：合約 91/91、轉換品質 6/6、擷取 7/7、OCR 6/6、瀏覽器 15/15。
- 其他瀏覽器測試：訊息路由 1/1、專案終端機 5/5、助理專案（全部段落）、專案封存 5/5、專案檔案與 Git 1/1、Sales 筆記 1/1。

**驗證方式（下次照做可避免誤判）**

- 測試資料放在分支資料夾內的 `.phase0/r/<名稱>/d`，暫存資料夾設為 `.phase0/tmp/<名稱>`。暫存資料夾若放在程式資料夾內的其他位置，建立專案的測試會被拒絕。
- 會啟動沙箱工作程序的測試（Workflow、沙箱 Python、BI）以前必須使用真正的 `LOCALAPPDATA`，否則沙箱的自我檢查會回報「無法驗證隔離」。2026-12-08 起工作程序改用自己 AppContainer 設定檔的資料夾（commit `af90a57`），把 `LOCALAPPDATA` 改指到暫存資料夾也能通過（`builder-sandbox.test.ts` 6/6 已驗證）。
- 本機檔案參考與主機授權的測試需要程式資料夾以外的位置，使用 `C:oep-td-1046x`。
- BI 的 OCR 與瀏覽器測試需要先執行 `npm run build:plugin:bi`。

**尚未完成與風險**

- 桌面版 ZIP 與安裝程式（`npm run build:desktop`）、公司版安裝程式、打包後的桌面端對端測試都還沒做。
- 需要公司電腦的項目都未驗證：實際網域登入、公司 Gateway、Codex 與 Cursor 在公司電腦失敗的原因。
- 「連線確認超時就重送」目前只補在建立對話與停止。讀取對話狀態、切換模型等其他請求仍未補，電腦很忙時仍可能出現一次性的錯誤（清單在 `docs/TASKS.md` 2026-12-04「Integrate and stabilise」）。
- 綁定專案資料夾時會依序啟動數個 Windows 程式，期間 OEP 無法回應其他請求（平時約 1 秒）。

**建議下一步**

1. 技術負責人審查 `t3/integrate-1046`，通過後把 main 快轉到該分支。
2. 建置桌面版與公司版安裝程式，執行打包後的桌面端對端測試。
3. 取得擁有者同意後在 TP401555 驗收（多幫手協作、說明知識庫的自助診斷、BI 轉換）。

## 1.0.44 紀錄

- main = `4e451c5`（未 push）：合併 `t3/fix-1043-terminal`（Fable：Job 輔助程式 `oep-job-helper.exe` 只編譯一次並驗證資料夾權限與雜湊，失敗退回 PowerShell；時間上限從指令真正開始算；印字迴圈提供「停止終端機中的指令」；cmd.exe 引號；讀檔重試與 `project-file-busy`/`project-file-denied`；`cmd /c` 套用既有拒絕清單）與 `t3/fix-1043-installer-gateway`（Codex：精靈第 2 頁競態、preflight 分段計時、沿用有效 token 且剩 7 天內才更新、gateway 啟動前不改接其他 gateway、啟動即檢查、助手模型設定套用到既有對話、steer 轉為下一輪的標籤、工作台在對話載入完才顯示助手與專案按鈕）。兩條線都經 Opus 審查並修完。
- 驗證：`npm test` 817 項中 811 過、1 略過、5 失敗（4 項單獨重跑通過＝負載；1 項是測試資料放在 `C:\` 下使 Job 輔助程式的私有檢查不過，放 repo 內 `.phase0/` 即過）；打包後 e2e：助手專案 1、多訊息 1、封存 5、終端機 5、專案檔案 1、外部幫手 24、Sales 1、升級與回復 7 全過；scan 0 筆。e2e 一律把 `OEP_DATA_DIR` 放 repo 內 `.phase0/`。
- 公開版 SHA-256 `edea8d3892a80b4418b6f9735598c35beced1793b31e0ab5447daace64e5b64a`（OEP-share）；公司版 `5ac1d38b13dfdcff86aa8589b926a6e3b8bd3c09e40ce451ff7d0a7ddd68cf0c`（只在 `OEP-ops\company`）。1.0.43 移到 `OEP-ops\archive\share-1.0.43`。
- TP401555 驗收進行中。
- 公司 LiteLLM（qual）評估：連得上，但帳號沒有模型權限、使用者不能自建 key，需管理員發 `sk-` key 後才能繼續（證據在 TP401555 `Downloads\OEP-test\company-litellm\`）。

## 1.0.43 紀錄

- main = `3e30c7e`（未 push）：合併 `t3/no-firewall-prompt`（連接埠檢查不再對外開放，避免 Windows 防火牆詢問）、`t3/fix-1042-field`（Fable：Stop 在 OpenCode 無回應時 4 秒內結束、終端機逾時／停止結果、「停止這些程式」加輸出安靜條件、草稿提示會清除）、`t3/fix-1042-installer-sales`（Codex：Sales 不確定字留空、安裝精靈只由 Install 鍵開始、安裝提速、gateway 晚啟動自動接上與模型清單刷新、監看節流、Kerberos 用系統 klist、首啟動需 `ours`）、`t3/project-files-git-diff`（Codex：專案檔案自動更新、Git 顏色與字母、差異檢視；git 設定以 GIT_CONFIG_* 環境變數傳遞）。每條線都經 Opus 獨立審查，阻擋項已修。
- 驗證：`npm test` 807/808（1 項需手動開啟的略過，0 失敗），scan 1,812 檔 0 筆；打包後 e2e：多訊息 1、封存 5、終端機 5、專案檔案 1、外部幫手 24、Sales 1、升級與回復 7 全過；助手專案 e2e 需把 `OEP_DATA_DIR` 放在 repo 內 `.phase0/`（放在 repo 外會因 workflow 隔離不可用而失敗），放 repo 內通過。
- 公開版 SHA-256 `8b5bc7d4a4bd24367774f99e04cc1529b2523ba3ebf4b96628ceb17b7e531db1`（450 MB，OEP-share）；公司版 `bb28af87392b7030e5bf1baec1e48c5676c9652c85a9bb4b47a4270e9c653708`（只在 `OEP-ops\company`）。1.0.42 移到 `OEP-ops\archive\share-1.0.42`。
- TP401555 驗收進行中（Claude Opus，Codex 在 TP401555 的 ChatGPT 登入過期）。
- 未決：瀏覽器 OIDC 登入備援需公司 IT 確認是否支援；知識庫儀表板外掛的 BI 卡轉換、審核回流、下載鈕待排程。

## 1.0.42 紀錄

- main = `94f3352`（未 push）：合併 `t3/fix-1041-field-routing-2`（Fable：P4 送錯對話、P5 卡在核對、P6 終端機寫入鎖、停止鈕對比、P9 計時列，加上 Opus 審查 F1–F10）與 `t3/fix-1041-installer-sales-2`（Codex：安裝預設選項、UAC 等待、Sales 照片逾時與卡片欄位），再補兩個審查小修正（建立途中切換不回傳對話、等待所有晚到的停止）。
- 驗證：`npm test` 769/770（1 項需手動開啟的略過）、scan 1,801 檔 0 筆；打包後多訊息 1、封存 5、終端機 5、外部幫手 24、Sales 筆記 1、升級與回復 7 全過（`OEP_DATA_DIR=C:\oep-td-1042`，`OEP_TEST_RELEASE=dist/OEP-1.0.42-windows-x64-desktop.zip`）。
- 公開版 SHA-256 `46cf19685418b6fa567cfa6c25b5ef4d971446e22d712a12922a349059743933`（OEP-share；1.0.41 移到 `OEP-ops\archive\share-1.0.41`）；公司版 `90dd952e397ecbc77e352e207ba3f77d315df37055e84c5735a729f1477e5895`（只在 `OEP-ops\company`）。
- TP401555 驗收進行中（擁有者已同意升級）。TP401555 的 Codex ChatGPT 登入過期，測試改用 Claude。
- 已知未做：Git Bash 慢機器上的 shell 偵測（審查 #3）、單次「?」報告的空基準（#5）、follow-up 列還原缺保護（#6b）等 P3，見 DECISIONS 2026-12-03。
- 知識庫儀表板外掛：已在隔離 OEP 端對端跑通（合成資料），真實 BI 卡需轉換、審核回流與下載鈕待開發；修補在 OEP-plugin 本機分支 `t3/dashboard-e2e` `196f2ff`（未 push）。

## 1.0.41 紀錄


- **1.0.41 已打包、已放上分享資料夾，尚未安裝到任何電腦。** 升級 TP401555 或 OpenLab01 前需擁有者同意。
  - 公開版 `OEP-1.0.41-windows-x64-desktop-setup.exe`，SHA-256 `66e226897a024fd65cc3b3691e2331831d4921a990974a71c219addd8b9e573d`，在分享資料夾 `C:\Users\OpenLab\Documents\OEP-share`（舊的 1.0.40 移到 `OEP-ops\archive\share-1.0.40`）。
  - 公司版 `OEP-1.0.41-windows-x64-desktop-company-setup.exe`，SHA-256 `fd1b03818106457dc7d942cae503b118d2d50d61559575d25f3eeca8e4430c4c`，只放在 `C:\Users\OpenLab\Documents\OEP-ops\company\`（不進公開分享、不進 repo）。
  - 先前不含多訊息處理的備用 1.0.41 已作廢，移到 `OEP-ops\archive\candidates\1.0.41-main-57f939a-SUPERSEDED`。
- main = `6a2910a`（fast-forward 合併 `t3/repair-turn-routing-7`），本機未 push。

## 1.0.41 內容

- 多訊息處理（照 Codex/Hermes）：預設插入目前工作；送出選單「插入目前工作／排在後面／另開對話／中斷並改做這則」；設定選預設；Tab 排隊、Esc 停止、Alt+↑ 拉回；排隊訊息可改／刪／調順序（版本檢查）；不設預設同時件數上限，429/503 退避顯示「排隊中（模型忙碌）」；每個專案資料夾的寫入鎖（Windows Job、只在確認結束後放開、停止一定能結束對話）。設計與七輪審查紀錄見 `docs/DECISIONS.md` 2026-12-02、2026-12-03。
- 也包含：Office／Google 檔案預覽、50 MB 預覽、專案封存、Sales 筆記 Workflow、幫手網路搜尋、1.0.40 現場問題修正。

## 驗證（main 6a2910a）

- lint 939 檔、typecheck、`npm test` 723/724（1 項需手動開啟的略過，0 失敗）、scan 1,796 檔 0 筆。測試資料用短路徑 `C:\oep-td-1041`；長路徑會讓 gateway bytecode 測試因 Windows 路徑長度上限失敗（環境問題，非產品問題）。
- 打包後：多訊息瀏覽器 1、專案封存 5、專案終端機 5、外部幫手 24、升級與回復 7（需 `OEP_TEST_RELEASE=dist/OEP-1.0.41-windows-x64-desktop.zip`；預設的 `dist/OEP-0.0.0-windows-x64.zip` 是舊檔，沒有 037 遷移會失敗）。
- 未做：TP401555 實機驗收（公司網路、真實 gateway、IME、Office 預覽、Sales 照片）。

## 已知小問題（最後一輪審查，不擋發布）

1. 擁有者自填含 `%` 或 `\u` 的密鑰，被截斷的回覆可能多露 1–3 字元。
2. 同一回合兩個請求重疊時插入訊息可能被誤判已送達（目前 OEP 設定每回合只有一個請求，碰不到）。
3. 很短的常見字密鑰（如 `Welcome2026!`）會誤遮一般回答結尾。

## 建議下一步

1. 取得擁有者同意後，把 TP401555 升級到 1.0.41 公司版（Cursor 額度用完，改用 Codex），驗收清單：安裝完成頁與 gateway 自動重啟、搜尋、幫手搜尋（只用小提示）、PPT／Excel／Google 預覽、專案封存、Sales 筆記、多訊息四種模式與快捷鍵（含中文輸入法）、時間。資料分析類驗證用 gateway 模型。
2. 修上面 3 個小問題（新任務，先給 Codex）。
3. Knowledge Dashboard 外掛仍等擁有者提供真實產品卡與 Cloudflare 測試專案。
