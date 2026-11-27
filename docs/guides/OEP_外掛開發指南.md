# OEP 外掛開發指南

OEP 1.0.14 起，外掛可以在 `manifest.json` 宣告收件規則。以下範例把 Telegram 私人 bot 或外掛頁收到的 HTTPS 網址交給同套件的 `example.intake.summary-worker`。把下列欄位併入現有的 `oep.plugin/v1` 清單，並在 `components.pythonWorkers` 和 `permissions.workers` 宣告該 worker，在 `components.pages` 宣告外掛頁。助理識別碼使用工作台實際綁定的值。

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
        "format": "oep.plugin.intake/v1",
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
- Telegram 可加 `"account": "telegram-…"` 限定 bot 帳號。主助理交辦用 `{"type":"delegation","assistant":"agent-example"}`，並加 `delegation` 來源權限。現有 `schedule` 生產者是 BI 收件排程，由宿主轉送已收件的資料。
- 系統優先採用最高優先層。同層只有一條 `"default": true` 時採用該條，否則請擁有者選擇。缺少必要設定時，擁有者從外掛頁補齊並續行。停用外掛期間保留匹配的收件，啟用後重新核對規則與來源。

## Worker

Worker 的 `run(request)` 會收到 `format`（`oep.plugin.intake.work/v1`）、`kind`、`source` 和 `settings`。用 `read_source` 取得經核准的內容。網址收件的來源內容為 HTTPS 網址字串。worker 仍在無網路的隔離環境中執行；Telegram 沿用宿主的帳號驗證與檔案下載規則。對機密來源，宿主會拒絕模型 broker 請求。

```python
from oep_plugin import progress, read_source


def run(request):
    url = read_source(request["source"]).decode("utf-8")
    assert request["kind"] == "url"
    progress(50)
    return {"url_length": len(url), "language": request["settings"]["language"]}
```

在隔離測試資料根用合成檔案驗證後，執行 `node scripts/plugins/package.mjs <source-directory> <output.oepplugin>`。此命令同時使用宿主的套件驗證。從「能力 → 外掛」預覽，確認規則描述、來源、細節和 worker 都符合預期，再由擁有者同意。測試含兩條規則、Telegram 按鈕、Web 選擇、缺設定和停用續行。 [合成規則](../../tests/fixtures/plugins/intake/rules.json) · [完整契約](../design/PLUGIN_INTAKE_RULES.md)
