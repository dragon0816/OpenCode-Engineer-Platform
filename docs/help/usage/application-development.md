---
id: application-development
title:
  en: "Develop an OEP Application with the SDK"
  zh-TW: "使用 SDK 開發 OEP 應用程式"
tags: ["develop application","application SDK","manifest","validate","pack","開發應用程式","製作應用程式","應用程式 SDK","打包","develop plugin","plugin SDK","開發外掛","製作外掛","外掛 SDK"]
applies-to: ">=1.0.55"
ui-paths: [["applications.capabilities","capabilities.applications","applications.install-file"]]
---

## en

In a separate OEP-plugin SDK checkout, read `docs/getting-started.md` and `docs/install-in-oep.md`. Use Node.js 24, Python 3.12 and Git. Run `npm ci`, then `npm run oep-plugin -- info` to check the SDK and supported OEP versions.
Copy `templates/hello` for a button and worker, or `templates/knowledge` for knowledge card proposals. In `manifest.json`, use the `oep.app/v1` format and declare package identity, version, `oepCompatibility`, pages, workers, permissions and events. Use the Application ID as the prefix of component IDs and event types. Keep English and Traditional Chinese strings in the payload. Keep tests and samples outside the payload. The host supplies bounded worker inputs and runtime services under the approved contract; workers import them from `oep_app`. A worker can emit its declared events and submit knowledge for review through the granted interfaces.
Run `npm run oep-plugin -- validate plugins/<name>` and `npm run oep-plugin -- pack plugins/<name>` to produce an `.oepapp` file. In a disposable OEP profile, use **{{path:1}}**. Compare the SHA-256 to the package output, review permissions, then test both languages and any events. The templates and developer Skill are available in the SDK checkout.

## zh-TW

先取得獨立的 OEP-plugin SDK 原始碼，在該專案中閱讀 `docs/getting-started.md` 與 `docs/install-in-oep.md`。準備 Node.js 24、Python 3.12 與 Git，執行 `npm ci`，再用 `npm run oep-plugin -- info` 核對 SDK 與相容的 OEP 版本。
按鈕與工作程序可用 `templates/hello`，知識卡片提案可用 `templates/knowledge`。在 `manifest.json` 使用 `oep.app/v1` 格式，宣告套件識別、版本、`oepCompatibility`、頁面、工作程序、權限與事件。元件識別碼及事件類型以應用程式 ID 為前綴。payload 放英文及繁體中文文字，測試與範例資料放在 payload 外。主機依核准的合約提供受限輸入與執行服務，工作程序從 `oep_app` 取用。工作程序透過獲准介面發出已宣告事件或將知識送審。
執行 `npm run oep-plugin -- validate plugins/<name>` 與 `npm run oep-plugin -- pack plugins/<name>` 產生 `.oepapp` 檔。使用獨立測試設定檔並開啟「{{path:1}}」，比對 SHA-256，審核權限，再測試兩種語言及事件。範本與開發 Skill 在 SDK 原始碼內。
