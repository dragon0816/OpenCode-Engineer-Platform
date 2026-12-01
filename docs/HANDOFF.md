# OEP 交接

更新 2026-12-02 清晨（Asia/Taipei）。舊內容見 `git log -p docs/HANDOFF.md`。

## 目前狀態

- **OpenLab01 已安裝 1.0.35**（2026-12-02 05:2x 以 `setup.exe /S` 升級，120 秒，資料比對通過；啟動約 20 秒，Gateway 6 個模型健康）。
- **TP401555**：1.0.34 執行中；1.0.35 升級與驗證已委派 Cursor 測試助手（T3 任務「TP401555: upgrade to 1.0.35 and verify」），結果待讀。
- **1.0.36 已打包未安裝**：`dist/OEP-1.0.36-windows-x64-desktop-setup.exe`，SHA-256 `beeac46b7302f138f1d651498f4cc8c40b2ac483f42d91bc5dc85a06137805bf`，已放在分享資料夾。內容 = 1.0.35 + A4 第二輪修正。**升級任何電腦前需擁有者同意**（1.0.35 已獲「測完直接更新」授權，1.0.36 尚未）。
- 分享資料夾 `C:\Users\OpenLab\Documents\OEP-share`（cloudflared quick tunnel，網址在對話中）目前有 1.0.35、1.0.36 與 SHA256SUMS.txt。

## 1.0.35 內容與驗證

內容：知識庫「在這台 OEP 使用／匯出離線檔／匯入」（DECISIONS 2026-12-01 local knowledge）、本機 Gateway 不需存取金鑰（區網共用仍需）、安裝時 Gateway 選擇視窗修正（STA、記錄例外、NSIS 後備對話框）、新增 MCP 連線重試與狀態更新、OEP-plugin SDK 約定測試、舊外掛資料指向 OEP-plugin，以及 1.0.27–1.0.34 的所有修正（單一雜湊驗證安裝、Gateway 三選一與 plan A、自動帶入上游設定、回合上限移除、外部幫手自動安裝、A4 第一輪等）。

驗證（main，產品程式自 01:40 打包後未變，只改測試）：
- 第一段 22 關：通過；`npm test` 首輪 527/531（負載），補跑後 530/531，最後 1 項（Explorer 重開測試清理 EPERM）修測試等待後通過。
- 能力 e2e：MCP 測試改為等待「連線中→已連線」後通過；委派 e2e：偽造欄位改為回傳 `tool-arguments-invalid`（不執行）後通過。
- 打包、真實資料副本試升級（reconcile 0）、瀏覽器、Windows、網頁、Excel、內建版發佈：通過。
- 桌面 e2e、安裝、升級、備份：通過（前兩輪失敗是 `/tmp/stop-installed.ps1` 正規表示式錯誤導致已安裝 OEP 沒被停止；已修）。
- 已知未解：凌晨 02:44 已安裝 OEP 曾被未知來源重開一次，之後未再發生。

## 1.0.36（A4 第二輪）

`oep_build_from_template` + `oep_build_patch`、截斷兩次的明確指引、附件整段對話有效、草稿瀏覽器步驟用 A5 的已登入 profile、擁有者執行的瀏覽器 Workflow 預算 600 秒／16 MiB、失敗細節。快速關卡：lint、typecheck、`npm test` 535/535、scan、builder e2e 通過。需在 TP401555 用真實模型與 CRM 重跑 A4 並與 A5 報表比對。

## 待擁有者決定／檢視

1. 是否升級 TP401555（及其他電腦）到 1.0.36 以重測 A4。
2. 提案：`docs/design/PROPOSAL_SOP_PLAN_THEN_BUILD.md`（SOP 先確認計畫再建置）。
3. 提案：OEP-plugin `docs/proposals/knowledge-dashboard-plugin.md`（知識庫儀表板外掛；含 Cloudflare Access 存取控制）。
4. 同事電腦：需在 OEP 的上游表單填入公司聊天服務網址與模型（無本機可帶入設定時）。
5. TP401555 測試助手曾誤貼內容到 Teams（已清除），請擁有者確認。

## 下一步建議順序

1. 讀 TP401555 1.0.35 驗證結果，修正問題。
2. 取得同意後升級 TP401555 到 1.0.36，重跑 A4（不給額外提示），比對 A5。
3. 依擁有者對兩份提案的意見排開發。
4. 跑 1.0.36 完整關卡（目前只跑快速關卡）。注意背景指令 2 小時上限：完整關卡要拆成多段執行，每段前用 `/tmp/stop-installed.ps1` 停止已安裝 OEP。
