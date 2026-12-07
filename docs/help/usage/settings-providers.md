---
id: settings-providers
title:
  en: "Model providers, external helpers and search"
  zh-TW: "模型供應商、外部幫手與搜尋"
tags: ["providers", "helpers", "web search", "Gateway", "模型", "幫手", "搜尋"]
applies-to: ">=1.0.48"
ui-anchors: ["ui:settings-model-controls", "ui:settings-model-status", "ui:settings-model-providers", "ui:settings-model-search"]
ui-paths: [["ui.settings","providers.title","providers.gateway"],["ui.settings","providers.title","externalHelpers.settings.title"],["web.audit"]]
---

## en

Open {{path:1}} to choose which Gateway models OEP offers. Filter the list and check its count. Enable models individually or use the bulk disable action, then choose the default with the star or selector. Reorder rows or edit notes as needed. Save and apply the changes. Check credential status and the result shown for each model when diagnosing a connection.

Use {{path:2}} to select a provider, enable its helper, sign in or recheck status. The helper settings show the available isolation, execution and strict-mode controls. Review the provider’s status before using it in a conversation.

### Gemini CLI

Personal Google sign-in for Gemini CLI has been discontinued. Sign in to [Google AI Studio](https://aistudio.google.com/apikey), open **API keys**, choose **Create API key**, and select or create a project when prompted. Copy the key. In {{path:2}}, open **Gemini CLI → Manage sign-in**, paste the key into **Gemini API key**, and select **Save key**. The card shows **Using Gemini API key**. To rotate it, paste the new key and select **Replace key**.

The Gemini CLI card also links to [Google’s Antigravity migration guide](https://antigravity.google/docs/cli/gcli-migration/) when it detects the retirement error.

OEP saves the key in Windows Credential Manager when key storage is available. It uses the saved key first, then `GEMINI_API_KEY` from the environment, then an existing Google sign-in. `GOOGLE_API_KEY` is a fallback when no Google sign-in is present. A saved key or `GEMINI_API_KEY` takes precedence over Google sign-in and hides **Sign out**. Select **Remove key** and confirm to delete the saved key. Changes apply from the next turn. The status check does not make a model request.

If OEP reports that it could not clear the Gemini working copy, retry after the file is released or start a new chat for a clean copy. To reset the same chat, select **Quit OEP** from the notification-area icon. Move the affected session’s `.gemini` folder out of `web/agents/external-gemini-cli/external-sessions/<session ID>` under OEP’s data folder. Reopen OEP and retry the turn.

### Antigravity

Install [Google’s Windows CLI](https://antigravity.google/docs/getting-started/?tab=cli). OEP checks the absolute path in `OEP_ANTIGRAVITY_CLI_PATH`, then `%LOCALAPPDATA%\agy\bin\agy.exe`, then `PATH`. In {{path:2}}, open **Antigravity → Manage sign-in → Open sign-in terminal**. On the computer running OEP, open the Google link shown in the terminal and paste the returned code into that same terminal. Wait for **Signed in**, enable Antigravity, and select it as the assistant’s model source.

Sign-in is specific to the OEP data folder. Antigravity CLI manages the credentials for that profile. Settings and Doctor check sign-in without opening a browser or making a model request. Each message starts a fresh ACP session. The Antigravity CLI keeps its own runtime state under `web/antigravity-profile` in the OEP data folder.

OEP asks Antigravity to allow edits inside the working copy and deny shell commands, MCP, URL reads, browser execution, and URL downloads. OEP supplies an empty MCP list and declines ACP permission requests. Antigravity’s tool policy determines what the runtime permits. The Windows Job cleans up processes and provides no filesystem sandbox. OEP still verifies changes to the copy before offering them back.

In the provider’s search settings, choose the Gateway search option and local search fallback as needed. Test search there and open **{{path:3}}** to inspect recorded lookups.

## zh-TW

在 {{path:1}} 選擇 OEP 提供的 Gateway 模型。可篩選清單並查看筆數。逐列啟用模型，或使用全部停用，再用星號或選單指定預設。視需要調整順序或備註，然後儲存並套用。排查連線時查看憑證狀態與各模型的檢查結果。

在 {{path:2}} 選擇供應商、啟用幫手、登入或重新檢查狀態。幫手設定顯示可用的隔離、執行及嚴格模式控制。開始對話前可先確認該供應商的狀態。

### Gemini CLI

Gemini CLI 已停止支援個人 Google 帳號登入。請登入 [Google AI Studio](https://aistudio.google.com/apikey)，在 **API 金鑰** 頁面選擇 **建立 API 金鑰**，並依提示選擇或建立專案。複製金鑰後，在 {{path:2}} 開啟 **Gemini CLI → 管理登入**，貼到 **Gemini API 金鑰** 欄位，再選擇 **儲存金鑰**。卡片會顯示 **使用 Gemini API 金鑰**。需要輪替時，貼上新金鑰並選擇 **更換金鑰**。

Gemini CLI 卡片偵測到這項停用錯誤時，也會提供 [Google 的 Antigravity 移轉說明](https://antigravity.google/docs/cli/gcli-migration/)。

支援金鑰儲存時，OEP 將金鑰存於 Windows 認證管理員。OEP 依序使用已儲存的金鑰、環境變數 `GEMINI_API_KEY` 和現有的 Google 帳號登入。只有未登入 Google 時，才使用 `GOOGLE_API_KEY` 作為備援。已儲存的金鑰或 `GEMINI_API_KEY` 會優先於 Google 帳號登入，並隱藏 **登出**。選擇 **移除金鑰** 並確認即可刪除已儲存的金鑰。變更自下一個回合起生效。狀態檢查不會呼叫模型。

如果 OEP 無法清除 Gemini 的工作副本，請等檔案解除使用後重試，或開始新對話以建立乾淨的副本。若要重設同一個對話，請從系統匣的 OEP 圖示選擇 **結束 OEP**，再從 OEP 資料目錄下的 `web/agents/external-gemini-cli/external-sessions/<對話 ID>` 移出該對話的 `.gemini` 資料夾。重新開啟 OEP 後重試該回合。

### Antigravity

安裝 [Google 的 Windows CLI](https://antigravity.google/docs/getting-started/?tab=cli)。OEP 依序檢查 `OEP_ANTIGRAVITY_CLI_PATH` 指定的絕對路徑、`%LOCALAPPDATA%\agy\bin\agy.exe` 及 `PATH`。在 {{path:2}} 開啟 **Antigravity → 管理登入 → 開啟登入終端機**。在執行 OEP 的電腦上開啟終端機顯示的 Google 連結，並將取得的代碼貼回同一個終端機。顯示 **已登入** 後，啟用 Antigravity，並將助理的模型來源設為 Antigravity。

登入狀態屬於目前的 OEP 資料目錄。Antigravity CLI 管理此設定檔的憑證。設定和 Doctor 檢查登入狀態時不會開啟瀏覽器或呼叫模型。每則訊息會建立新的 ACP 工作階段。Antigravity CLI 的執行狀態儲存在 OEP 資料目錄下的 `web/antigravity-profile`。

OEP 要求 Antigravity 允許編輯工作副本，並封鎖 shell 命令、MCP、讀取網址、操作瀏覽器與下載。OEP 傳入空白的 MCP 清單並拒絕 ACP 權限要求。實際限制由 Antigravity 的工具規則執行。Windows Job 負責清理程序，並不提供檔案系統沙箱。OEP 會先驗證副本中的變更，再提供給使用者。

在供應商的搜尋設定依需求選擇 Gateway 搜尋與本機搜尋備援。可在此測試搜尋，也可開啟 **{{path:3}}** 查看查詢紀錄。
