> **OEP 1.0.57 起：** 應用程式 SDK 已內建於 OEP。在專案的「終端機」分頁執行 `oep-app info`、`oep-app new hello my-app`、`oep-app validate my-app` 與 `oep-app pack my-app` 即可，不需原始碼、`npm ci` 或另外安裝 Node.js；說明見 OEP 說明主題「使用 SDK 開發 OEP 應用程式」。以下保留原始碼環境的作法作參考。

# OEP 應用程式開發指南

如果目標是教智能體一套固定的工作方法，可以製作 Skill，直接到「能力 → Skill」安裝。如果需要新增頁面、按鈕，或在 Windows 隔離環境執行 Python 工作，可以從這份應用程式範本開始。

## 先讓 AI 開發工具讀規則

在 OEP 程式碼目錄開啟 Claude Code 或 Codex，請它閱讀 [應用程式開發 Skill](../../skills/oep-plugin-developer/SKILL.md)，再從 [Hello 應用程式範本](../../apps/app-sdk/templates/hello/README.md) 開始。可以直接交代這段需求：

> 請先讀 `skills/oep-plugin-developer/SKILL.md`。從 `apps/app-sdk/templates/hello` 做一個雙語 OEP 1.0.14 應用程式，讓我用按鈕執行一項工作，並在完成後收到信箱通知。請用合成資料測試，列出申請的權限、宣告的事件和測試結果。

也可以請 OEP 智能體幫忙規劃。下載 [應用程式開發 Skill ZIP](../../dist/skills/oep-plugin-developer.zip)，在「能力 → Skill → 從 ZIP 安裝 Skill」選檔，再為要使用的智能體啟用。從程式碼重建 ZIP 時，在專案目錄執行 `npm ci` 及 `npm run skill:pack:plugin-developer`。

## 做出第一個應用程式

1. 複製範本，換成自己團隊的應用程式識別碼及版本。範本有繁體中文與英文頁面、一個按鈕和簡單的 Python 程式。新功能先確認需要哪些權限，範本只要求執行自己的工作程序。
2. 在專案目錄使用 Node.js 24 安裝依賴，對應用程式目錄執行驗證及打包。先用原範本試跑，再把命令的路徑換成你的應用程式目錄。

   ```powershell
   npm ci
   npm run oep-app -- new hello my-app
   npm run oep-app -- validate my-app
   npm run oep-app -- pack my-app
   ```

3. 在獨立的 Windows 測試環境開啟 OEP 1.0.14。該環境需要 Python 3.12 及 OEP 提供的隔離支援。在「能力 → 應用程式」選擇 `dist/example.hello-1.0.0-unsigned-dev.oepapp`，核對發行者、版本、權限和事件後確認。到「主功能 → 應用程式範例」按「執行問候範例」，確認出現「工作程序已完成」，並在「事件信箱」查看並處理問候訊息。再切換英文，檢查按鈕、焦點和狀態提示。
4. 測試只使用虛構資料。用獨立的測試設定與儲存位置，避免使用日常的 OEP 資料。若要更新應用程式，先測試舊版本的合成資料能否繼續使用，再提高版本並重新打包。
5. 交給 OEP 維護者審查時，附上原始程式、套件、打包指令列印的 SHA-256 檔案指紋、適用版本、權限用途與測試結果。1.0.12 可以由擁有者明確同意安裝本機開發套件，發行者仍為自行填寫。若預定使用的環境要求正式簽章，請等維護者提供該環境接受的版本。

目前應用程式頁面只能用宿主提供的文字、按鈕及面板。Skill 和 Workflow 要各自從「能力」匯入。若需求涉及自訂表單、資料表、審核流程或資料格式遷移，可先查 [1.0.12 能力評估](../reviews/PLUGIN_SDK_ASSESSMENT.md)。

## 把工作結果送進事件信箱

在 `manifest.json` 最外層加入 `events`。每種事件用應用程式識別碼開頭，填寫中英文說明、重要程度和處理方式。安裝時擁有者會看到這份清單。

```json
{
  "events": [{
    "type": "example.hello.greeting",
    "description": { "en": "The greeting is ready", "zh-TW": "問候訊息已準備好" },
    "importance": "normal",
    "handler": { "kind": "owner" }
  }]
}
```

Python 工作程序用 `oep_app.post_event("example.hello.greeting", {"message": "Hello"})` 送出事件。資料必須是 8 KiB 以內的 JSON 物件，請避免傳送機密。應用程式不能藉由事件資料指定處理人或附帶指令。若要由智能體處理，設定 `kind` 為 `assistant` 並填寫 `assistantId`。若要使用已啟用的 Skill 或已核准的工作流程，選用 `skill` 或 `workflow` 並填寫對應的識別碼。填上 `important` 可以保留待確認的工作與故障通知。

每個應用程式預設保留 20 則事件、每分鐘可收 10 則、每天可派 20 件工作。擁有者可在「事件信箱 → 信箱設定」調整。一般事件超過容量時會略過最舊的事件。重要事件會保留到擁有者處理或忽略。請用合成資料同時驗證已宣告及未宣告的事件。 [完整事件契約](../../skills/oep-plugin-developer/references/events.md)

## 宣告收件規則

OEP 1.0.14 起，應用程式可以在 `manifest.json` 宣告收件規則。以下範例把 Telegram 私人 bot 或應用程式頁收到的 HTTPS 網址交給同套件的 `example.intake.summary-worker`。把下列欄位併入現有的 `oep.app/v1` 清單（舊的 `oep.plugin/v1` 清單請改用 `oep.plugin.intake/v1`），並在 `components.pythonWorkers` 和 `permissions.workers` 宣告該 worker，在 `components.pages` 宣告應用程式頁。智能體識別碼使用工作台實際綁定的值。

```json
{
  "permissions": {
    "intakeSources": ["telegram", "web"],
    "operations": ["worker.run", "progress.emit"],
    "dataScope": "none",
    "workers": ["example.intake.summary-worker"],
    "sourceBroker": "approved-sources",
    "modelBroker": "none"
  },
  "components": {
    "intake": [
      {
        "format": "oep.app.intake/v1",
        "id": "example.intake.summarize",
        "description": { "en": "Summarize a URL", "zh-TW": "摘要網址" },
        "sources": [
          { "type": "telegram", "assistant": "agent-example" },
          { "type": "web", "page": "example.intake.page" }
        ],
        "match": { "kinds": ["url"], "schemes": ["https"], "hosts": ["*.example.test"], "maxBytes": 2048 },
        "handler": { "worker": "example.intake.summary-worker" },
        "settings": [
          { "key": "language", "label": { "en": "Language", "zh-TW": "語言" }, "required": true, "default": "zh-TW" }
        ],
        "priority": 10
      }
    ]
  }
}
```

- 檔案入口用 `"match": { "kinds": ["file"], "extensions": [".csv"], "mimeTypes": ["text/csv"], "maxBytes": 1048576 }`。若來源可能沒有 MIME，且工作能處理該情況，可省略 `mimeTypes`。副檔名和 MIME 是分類線索，worker 仍須驗證內容。
- Telegram 可加 `"account": "telegram-…"` 限定 bot 帳號。主智能體交辦用 `{"type":"delegation","assistant":"agent-example"}`，並加 `delegation` 來源權限。現有 `schedule` 生產者是 BI 收件排程，由宿主轉送已收件的資料。
- 系統優先採用最高優先層。同層只有一條 `"default": true` 時採用該條，否則請擁有者選擇。缺少必要設定時，擁有者從應用程式頁補齊並續行。停用應用程式期間保留匹配的收件，啟用後重新核對規則與來源。

### 收件工作程序

Worker 的 `run(request)` 會收到 `format`（`oep.plugin.intake.work/v1`）、`kind`、`source` 和 `settings`。用 `read_source` 取得經核准的內容。網址收件的來源內容為 HTTPS 網址字串。worker 仍在無網路的隔離環境中執行；Telegram 沿用宿主的帳號驗證與檔案下載規則。對機密來源，宿主會拒絕模型 broker 請求。

```python
from oep_app import progress, read_source


def run(request):
    url = read_source(request["source"]).decode("utf-8")
    assert request["kind"] == "url"
    progress(50)
    return {"url_length": len(url), "language": request["settings"]["language"]}
```

在隔離測試資料根用合成檔案驗證後，執行 `node scripts/plugins/package.mjs <source-directory> <output.oepapp>`。此命令同時使用宿主的套件驗證。從「能力 → 應用程式」預覽，確認規則描述、來源、細節和 worker 都符合預期，再由擁有者同意。測試含兩條規則、Telegram 按鈕、Web 選擇、缺設定和停用續行。 [合成規則](../../tests/fixtures/plugins/intake/rules.json) · [完整契約](../design/PLUGIN_INTAKE_RULES.md)
