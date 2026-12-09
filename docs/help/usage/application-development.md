---
id: application-development
title:
  en: "Develop an OEP Application with the SDK"
  zh-TW: "使用 SDK 開發 OEP 應用程式"
tags: ["develop application","application SDK","oep-app","manifest","validate","pack","開發應用程式","製作應用程式","應用程式 SDK","打包","develop plugin","plugin SDK","開發外掛","製作外掛","外掛 SDK"]
applies-to: ">=1.0.57"
ui-paths: [["applications.capabilities","capabilities.applications","applications.install-file"]]
---

## en

The Application SDK ships inside OEP. You need no source checkout, no `npm ci` and no separate Node.js. The `oep-app` command runs on the Node runtime that OEP already includes. Run it in a project folder from the 終端機 (Terminal) tab. An agent runs it through `oep_terminal` with `cwd: "folder"`, program `oep-app` and the arguments below.
`oep-app info` shows the SDK version, the manifest formats this OEP accepts and where the SDK is. The SDK is read-only, inside the installation: `<OEP version folder>\sdk`, with the command in `sdk\bin\oep-app.cmd` (and `sdk\bin\oep-app` for Git Bash, which does not run a `.cmd` file by its short name) and the templates in `sdk\templates`. In a cmd tab, cmd looks in the current folder first, so do not name a project file `oep-app.cmd`. `oep-app new hello my-app` copies the `hello` template (a button page, a Python worker and an event) into `my-app` in the project. In `manifest.json`, use the `oep.app/v1` format and declare package identity, version, `oepCompatibility`, pages, workers, permissions and events. Use the Application ID as the prefix of component IDs and event types. Keep English and Traditional Chinese strings in the payload. Keep tests and samples outside the payload. Workers import the host's runtime services from `oep_app`.
`oep-app validate my-app` checks the folder with this OEP's own Application parser. `oep-app pack my-app` writes `dist\<id>-<version>-unsigned-dev.oepapp` in the project and never overwrites a file, so raise the version for each new package. `new` and `pack` refuse a target inside the OEP installation folder (every installed version). Other folders are not checked, so keep the target in your project. Install the file with **{{path:1}}**. Compare the SHA-256 that `pack` printed, review the permissions, then test both languages and any events. In a source checkout, `npm run oep-app -- info` runs the same SDK.

## zh-TW

應用程式 SDK 已內建於 OEP，不需另外取得原始碼、執行 `npm ci` 或安裝 Node.js；`oep-app` 指令使用 OEP 本身附帶的 Node 執行環境。在專案的「終端機」分頁中執行即可；智能體則透過 `oep_terminal`，以 `cwd: "folder"`、程式 `oep-app` 加上下列參數執行。
`oep-app info` 顯示 SDK 版本、此 OEP 接受的 manifest 格式及 SDK 位置。SDK 位於安裝資料夾內且為唯讀：`<OEP 版本資料夾>\sdk`，指令在 `sdk\bin\oep-app.cmd`（Git Bash 不會以短名稱執行 `.cmd`，改用 `sdk\bin\oep-app`），範本在 `sdk\templates`。在 cmd 分頁中，cmd 會先找目前資料夾，因此專案內請勿放名為 `oep-app.cmd` 的檔案。`oep-app new hello my-app` 會把 `hello` 範本（按鈕頁面、Python 工作程序與事件）複製到專案中的 `my-app`。在 `manifest.json` 使用 `oep.app/v1` 格式，宣告套件識別、版本、`oepCompatibility`、頁面、工作程序、權限與事件。元件識別碼及事件類型以應用程式 ID 為前綴。payload 放英文及繁體中文文字，測試與範例資料放在 payload 外。工作程序從 `oep_app` 取用主機的執行服務。
`oep-app validate my-app` 以此 OEP 自己的應用程式解析器檢查資料夾；`oep-app pack my-app` 在專案中產生 `dist\<id>-<version>-unsigned-dev.oepapp`，不會覆寫既有檔案，每次重新打包請提高版本號。`new` 與 `pack` 會拒絕寫入 OEP 安裝資料夾（含每個已安裝版本）；其他資料夾不檢查，請將目標放在專案內。開啟「{{path:1}}」安裝該檔，比對 `pack` 顯示的 SHA-256，審核權限，再測試兩種語言及事件。在原始碼環境可用 `npm run oep-app -- info` 執行同一套 SDK。
