# OEP 交接

更新 2026-12-03 晚上（Asia/Taipei）。舊內容見 `git log -p docs/HANDOFF.md`。

## 最新：1.0.44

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
