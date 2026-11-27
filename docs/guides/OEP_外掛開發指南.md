# OEP 外掛開發指南

如果目標是教助理一套固定的工作方法，可以製作 Skill，直接到「能力 → Skill」安裝。如果需要新增頁面、按鈕，或在 Windows 隔離環境執行 Python 工作，可以從這份外掛範本開始。

## 先讓 AI 開發工具讀規則

在 OEP 程式碼目錄開啟 Claude Code 或 Codex，請它閱讀 [外掛開發 Skill](../../skills/oep-plugin-developer/SKILL.md)，再從 [Hello 外掛範本](../../templates/oep-plugin-hello/README.md) 開始。可以直接交代這段需求：

> 請先讀 `skills/oep-plugin-developer/SKILL.md`。從 `templates/oep-plugin-hello` 做一個雙語 OEP 1.0.12 外掛，讓我用按鈕執行一項工作。請用合成資料測試，列出申請的權限和測試結果。

也可以請 OEP 助理幫忙規劃。下載 [外掛開發 Skill ZIP](../../dist/skills/oep-plugin-developer.zip)，在「能力 → Skill → 從 ZIP 安裝 Skill」選檔，再為要使用的助理啟用。從程式碼重建 ZIP 時，在專案目錄執行 `npm ci` 及 `npm run skill:pack:plugin-developer`。

## 做出第一個外掛

1. 複製範本，換成自己團隊的外掛識別碼及版本。範本有繁體中文與英文頁面、一個按鈕和簡單的 Python 程式。新功能先確認需要哪些權限，範本只要求執行自己的工作程序。
2. 在專案目錄使用 Node.js 24 安裝依賴，對外掛目錄執行驗證及打包。先用原範本試跑，再把命令的路徑換成你的外掛目錄。

   ```powershell
   npm ci
   npm run plugin:validate -- templates/oep-plugin-hello
   npm run plugin:pack -- templates/oep-plugin-hello
   ```

3. 在獨立的 Windows 測試環境開啟 OEP 1.0.12。該環境需要 Python 3.12 及 OEP 提供的隔離支援。在「能力 → 外掛」選擇 `dist/plugins/example.hello-1.0.0-unsigned-dev.oepplugin`，核對發行者、版本與權限後確認。到「主功能 → 外掛範例」按「執行問候範例」，確認出現「工作程序已完成」。再切換英文，檢查按鈕、焦點和狀態提示。
4. 測試只使用虛構資料。用獨立的測試設定與儲存位置，避免使用日常的 OEP 資料。若要更新外掛，先測試舊版本的合成資料能否繼續使用，再提高版本並重新打包。
5. 交給 OEP 維護者審查時，附上原始程式、套件、打包指令列印的 SHA-256 檔案指紋、適用版本、權限用途與測試結果。1.0.12 可以由擁有者明確同意安裝本機開發套件，發行者仍為自行填寫。若預定使用的環境要求正式簽章，請等維護者提供該環境接受的版本。

目前外掛頁面只能用宿主提供的文字、按鈕及面板。Skill 和 Workflow 要各自從「能力」匯入。若需求涉及自訂表單、資料表、審核流程或資料格式遷移，可先查 [1.0.12 能力評估](../reviews/PLUGIN_SDK_ASSESSMENT.md)。
