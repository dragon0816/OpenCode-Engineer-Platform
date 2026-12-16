---
id: settings-providers
title:
  en: "Model providers, external helpers and search"
  zh-TW: "模型供應商、外部幫手與搜尋"
tags: ["providers", "helpers", "web search", "Gateway", "模型", "幫手", "搜尋"]
applies-to: ">=1.0.48"
ui-anchors: ["ui:settings-model-controls", "ui:settings-model-status", "ui:settings-model-providers", "ui:settings-model-search"]
ui-paths: [["ui.settings","providers.title","providers.gateway"],["ui.settings","providers.title","externalHelpers.settings.title"],["web.audit"],["ui.chat","ui.model"],["ui.assistant-settings","agents.tab-model"],["ui.settings","providers.title","providers.recheck"]]
---

## en

Open {{path:1}} to choose which Gateway models OEP offers. Filter the list and check its count. Enable models individually or use the bulk disable action, then choose the default with the star or selector. Reorder rows or edit notes as needed. Save and apply the changes. Check credential status and the result shown for each model when diagnosing a connection.

Use {{path:2}} to enable a helper and sign in. Use **{{path:6}}** to refresh status and the model lists. Model discovery reads provider or CLI metadata without sending a conversation prompt.

### Choose a conversation model

Open **{{path:4}}** in the composer. Choose an enabled provider, then search by model name. A provider that needs sign-in shows a sign-in hint. Star a model to find it under **Favorites** in later conversations. Press **Ctrl+1** through **Ctrl+9** to choose a model from the filtered list. When the selected model advertises reasoning levels, choose the level in the same picker.

The picker applies to this conversation. You can choose before sending the first message. For future conversations, open **{{path:5}}** and save the assistant’s default model, provider and reasoning effort. Older conversations that have never had an explicit choice can still follow their assistant’s settings.

When you switch between the Gateway and a helper inside a conversation, the next model receives the earlier messages of that conversation, from every model that answered, so it knows what was said. A helper that answered earlier continues its own session and receives only the messages it missed. Only text is passed on, without tool details, attachments or saved secrets. Very long conversations pass on their most recent part and say how many earlier messages were left out. A helper's reply shows how many messages it received under **Advanced**.

### Gemini CLI

Personal Google sign-in for Gemini CLI has been discontinued. Sign in to [Google AI Studio](https://aistudio.google.com/apikey), open **API keys**, choose **Create API key**, and select or create a project when prompted. Copy the key. In {{path:2}}, open **Gemini CLI → Manage sign-in**, paste the key into **Gemini API key**, and select **Save key**. The card shows **Using Gemini API key**. To rotate it, paste the new key and select **Replace key**.

The Gemini CLI card also links to [Google’s Antigravity migration guide](https://antigravity.google/docs/cli/gcli-migration/) when it detects the retirement error.

OEP saves the key in Windows Credential Manager when key storage is available. It uses the saved key first, then `GEMINI_API_KEY` from the environment, then an existing Google sign-in. `GOOGLE_API_KEY` is a fallback when no Google sign-in is present. A saved key or `GEMINI_API_KEY` takes precedence over Google sign-in and hides **Sign out**. Select **Remove key** and confirm to delete the saved key. Changes apply from the next turn. The status check does not make a model request.

If OEP reports that it could not clear the Gemini working copy, retry after the file is released or start a new chat for a clean copy. To reset the same chat, select **Quit OEP** from the notification-area icon. Move the affected session’s `.gemini` folder out of `web/agents/external-gemini-cli/external-sessions/<session ID>` under OEP’s data folder. Reopen OEP and retry the turn.

### Antigravity

Install [Google’s Windows CLI](https://antigravity.google/docs/getting-started/?tab=cli). OEP checks the absolute path in `OEP_ANTIGRAVITY_CLI_PATH`, then `%LOCALAPPDATA%\agy\bin\agy.exe`, then `PATH`. In {{path:2}}, open **Antigravity → Manage sign-in → Open sign-in terminal**. Open the Google link shown in the black sign-in window. When Google gives you a code, return to that window, right-click to paste the code, then press Enter. The sign-in window may be behind your browser. If it closes before OEP shows **Signed in**, open it again. After signing in, enable Antigravity and select it as the assistant’s model source.

Sign-in is specific to the OEP data folder. Settings and Doctor check sign-in without opening a browser or making a model request. In **Manage sign-in**, choose **Reset Antigravity profile** to sign out locally. OEP waits for running Antigravity work, retires the profile, and retries removing locked files at startup. Google’s CLI manages the OAuth token in Windows Credential Manager. To revoke Google access, find Antigravity in your Google Account’s third-party connections and remove its access. [Google Account Help](https://support.google.com/accounts/answer/13533235)

Each message starts a fresh ACP session. Assistants and projects in the same OEP data folder share an Antigravity profile, so the CLI may retain state or memory across projects. OEP disables CLI prompt history where supported. Google’s published CLI settings provide no switch for all native memory or knowledge features. [CLI settings](https://antigravity.google/docs/cli-settings/)

OEP asks Antigravity to allow edits inside the working copy and deny shell commands, MCP, URL reads, browser execution, URL downloads and tool access to the profile subtree. OEP supplies an empty MCP list and selects the rejection option for permission requests. When the runtime rejects its settings, OEP retries with the workspace access restriction and tool deny rules. The runtime enforces those rules. Windows Jobs handle process cleanup, and OEP verifies changes to the copy.

### Copilot

Copilot uses your own GitHub account, which needs a GitHub Copilot subscription. In {{path:2}}, open **Copilot** and choose **Install** if OEP does not find it. OEP installs GitHub’s official Copilot CLI, version 1.0.119, with npm, which needs Node.js. You can also [install it yourself](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli). OEP checks the absolute path in `OEP_COPILOT_CLI_PATH`, then the npm install folder, then `PATH`. Then open **Manage sign-in** and choose **Sign in with GitHub**. Approve OEP’s sign-in in the browser on this computer. On another computer, choose **Use a GitHub device code**, open the page shown and enter the code. Under **Advanced** you can paste a fine-grained personal access token that has the Copilot Requests permission. Classic tokens (`ghp_`) do not work. After signing in, enable Copilot and select it as the assistant’s model source. Copilot is off until you enable it.

When the account has no Copilot subscription, or your organization does not allow Copilot CLI, the reply says that the account cannot use Copilot. Check the subscription or ask your GitHub organization administrator. [Copilot CLI sign-in help](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/troubleshoot-copilot-cli-auth)

Sign-in belongs to the OEP data folder. OEP gives Copilot its own settings folder, so your `~/.copilot` settings, instructions, skills, agents, plugins and MCP servers are not used. Settings and Doctor read the sign-in without making a model request. **Sign out** starts a new OEP Copilot profile after running Copilot work ends. Copilot keeps the token in Windows Credential Manager, which Copilot in your own terminal uses too: signing in or out there can affect OEP, and OEP’s **Sign out** does not delete the token. To revoke it, remove the authorization in your GitHub settings.

Each message starts a new Copilot session. On a normal turn Copilot can view and edit files in the working copy only. On a project turn it reads the bound project folders in place and cannot change files. A project or allowed folder that contains Copilot Skills or agents (`.github/skills`, `.github/agents`, `.agents`, `.claude/skills`, `.claude/agents`, `.claude/commands` or `.copilot`) is refused, because Copilot would load them as trusted settings. Use another helper or the Gateway for such a folder. OEP also tells Copilot to skip Skill folders anywhere else on disk, so the Skills in your own folders are not used either. A single allowed file is named in the message, and Copilot cannot open it. OEP turns off shell commands, web fetch, memory, GitHub’s built-in MCP servers, custom instructions and any process Copilot would start. Copilot cannot use web search, plugins or subagents in OEP. Choose **Auto** as the model, or keep the account default.

In the provider’s search settings, choose the Gateway search option and local search fallback as needed. Test search there and open **{{path:3}}** to inspect recorded lookups.

## zh-TW

在 {{path:1}} 選擇 OEP 提供的 Gateway 模型。可篩選清單並查看筆數。逐列啟用模型，或使用全部停用，再用星號或選單指定預設。視需要調整順序或備註，然後儲存並套用。排查連線時查看憑證狀態與各模型的檢查結果。

在 {{path:2}} 啟用幫手並登入。使用「{{path:6}}」更新狀態及模型清單。OEP 讀取提供者或命令列程式的模型資料，不會送出對話提示。

### 選擇對話模型

在輸入區開啟「{{path:4}}」，選擇已啟用的提供者，再依模型名稱搜尋。需要登入時，提供者圖示會顯示登入提示。按模型旁的星號即可收藏，之後從「收藏」快速找到。按 **Ctrl+1** 到 **Ctrl+9** 可以選取篩選後的模型。模型有支援的推理強度時，可在同一個選單調整。

模型選單的變更套用至目前對話。也可以在送出第一則訊息前選擇。若要指定日後新對話的提供者、模型和推理強度，請到「{{path:5}}」儲存助理的預設值。先前未個別設定模型的對話仍可沿用助理設定。

在同一個對話中切換 Gateway 和幫手時，接手的模型會收到這個對話先前的訊息，包含其他模型的回覆，因此知道之前談過什麼。先前回答過的幫手會接續自己的工作階段，只收到它沒看過的訊息。只傳文字，不含工具細節、附件或已儲存的密鑰。對話很長時只傳最近的部分，並註明有幾則較早的訊息未帶入。幫手回覆的「進階」會顯示帶入了幾則訊息。

### Gemini CLI

Gemini CLI 已停止支援個人 Google 帳號登入。請登入 [Google AI Studio](https://aistudio.google.com/apikey)，在 **API 金鑰** 頁面選擇 **建立 API 金鑰**，並依提示選擇或建立專案。複製金鑰後，在 {{path:2}} 開啟 **Gemini CLI → 管理登入**，貼到 **Gemini API 金鑰** 欄位，再選擇 **儲存金鑰**。卡片會顯示 **使用 Gemini API 金鑰**。需要輪替時，貼上新金鑰並選擇 **更換金鑰**。

Gemini CLI 卡片偵測到這項停用錯誤時，也會提供 [Google 的 Antigravity 移轉說明](https://antigravity.google/docs/cli/gcli-migration/)。

支援金鑰儲存時，OEP 將金鑰存於 Windows 認證管理員。OEP 依序使用已儲存的金鑰、環境變數 `GEMINI_API_KEY` 和現有的 Google 帳號登入。只有未登入 Google 時，才使用 `GOOGLE_API_KEY` 作為備援。已儲存的金鑰或 `GEMINI_API_KEY` 會優先於 Google 帳號登入，並隱藏 **登出**。選擇 **移除金鑰** 並確認即可刪除已儲存的金鑰。變更自下一個回合起生效。狀態檢查不會呼叫模型。

如果 OEP 無法清除 Gemini 的工作副本，請等檔案解除使用後重試，或開始新對話以建立乾淨的副本。若要重設同一個對話，請從系統匣的 OEP 圖示選擇 **結束 OEP**，再從 OEP 資料目錄下的 `web/agents/external-gemini-cli/external-sessions/<對話 ID>` 移出該對話的 `.gemini` 資料夾。重新開啟 OEP 後重試該回合。

### Antigravity

安裝 [Google 的 Windows CLI](https://antigravity.google/docs/getting-started/?tab=cli)。OEP 依序檢查 `OEP_ANTIGRAVITY_CLI_PATH` 指定的絕對路徑、`%LOCALAPPDATA%\agy\bin\agy.exe` 及 `PATH`。在 {{path:2}} 開啟 **Antigravity → 管理登入 → 開啟登入終端機**。開啟黑色登入視窗內顯示的 Google 連結。取得 Google 代碼後，回到該視窗，按滑鼠右鍵貼上代碼，再按 Enter。登入視窗可能在瀏覽器後方。如果視窗關閉時 OEP 尚未顯示 **已登入**，請重新開啟登入視窗。登入完成後啟用 Antigravity，並將助理的模型來源設為 Antigravity。

登入狀態屬於目前的 OEP 資料目錄。設定和 Doctor 檢查登入狀態時不會開啟瀏覽器或呼叫模型。在 **管理登入** 選擇 **重設 Antigravity 設定檔**，即可在 OEP 中登出。OEP 會等執行中的 Antigravity 工作結束後停用設定檔，並在下次啟動時重試刪除遭鎖定的檔案。Windows 認證管理員中的 OAuth 權杖由 Google 的 CLI 管理。若要撤銷 Google 存取權，請到 Google 帳戶的第三方連結中找到 Antigravity 並移除存取權。 [Google 帳戶說明](https://support.google.com/accounts/answer/13533235?hl=zh-Hant)

每則訊息會建立新的 ACP 工作階段。同一個 OEP 資料目錄中的助理和專案共用 Antigravity 設定檔，因此 CLI 可能在專案之間保留狀態或記憶。支援時，OEP 會停用 CLI 提示歷史記錄。Google 公布的 CLI 設定未提供停用所有原生記憶或知識功能的開關。 [CLI 設定](https://antigravity.google/docs/cli-settings/)

OEP 要求 Antigravity 允許編輯工作副本，封鎖 shell 命令、MCP、讀取網址、操作瀏覽器、下載和工具存取設定檔目錄。OEP 傳入空白的 MCP 清單，並在 ACP 權限要求中選取拒絕。如果 CLI 拒絕設定，OEP 會保留工作區存取限制與工具封鎖規則後重試。實際限制由 Antigravity CLI 執行。Windows Job 負責清理程序，OEP 會驗證副本中的變更。

### Copilot

Copilot 使用你自己的 GitHub 帳號，該帳號需有 GitHub Copilot 訂閱。在 {{path:2}} 開啟 **Copilot**，若 OEP 找不到程式，按 **安裝**。OEP 會用 npm 安裝 GitHub 官方 Copilot CLI 1.0.119 版，需要 Node.js。也可以[自行安裝](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli)。OEP 依序檢查 `OEP_COPILOT_CLI_PATH` 指定的絕對路徑、npm 安裝資料夾及 `PATH`。接著開啟 **管理登入**，選擇 **使用 GitHub 帳號登入**，在這台電腦的瀏覽器核准登入。若要在其他電腦核准，選擇 **使用 GitHub 裝置代碼**，開啟顯示的網頁並輸入代碼。也可以在 **進階** 貼上具有 Copilot Requests 權限的細粒度個人存取權杖；傳統權杖（`ghp_` 開頭）無法使用。登入後啟用 Copilot，並將助理的模型來源設為 Copilot。啟用前 Copilot 不會執行。

帳號沒有 Copilot 訂閱，或所屬組織不允許使用 Copilot CLI 時，回覆會說明此帳號無法使用 Copilot。請確認訂閱，或洽詢 GitHub 組織管理員。 [Copilot CLI 登入說明](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/troubleshoot-copilot-cli-auth)

登入狀態屬於目前的 OEP 資料目錄。OEP 給 Copilot 獨立的設定資料夾，不會使用你 `~/.copilot` 裡的設定、指示、技能、代理、外掛或 MCP 伺服器。設定和 Doctor 讀取登入狀態時不會呼叫模型。**登出** 會在執行中的 Copilot 工作結束後改用新的 OEP Copilot 設定檔。權杖由 Copilot 存在 Windows 認證管理員，你自己終端機裡的 Copilot 也使用同一處：在那裡登入或登出可能影響 OEP，而 OEP 的 **登出** 不會刪除權杖。若要撤銷，請到 GitHub 設定中移除授權。

每則訊息都會建立新的 Copilot 工作階段。一般對話中，Copilot 只能檢視和編輯工作副本內的檔案。專案對話中，Copilot 直接讀取綁定的專案資料夾，但不能修改檔案。專案或允許的資料夾若含有 Copilot 技能或代理（`.github/skills`、`.github/agents`、`.agents`、`.claude/skills`、`.claude/agents`、`.claude/commands` 或 `.copilot`），Copilot 會把它們當成可信任設定載入，因此會被拒絕；這類資料夾請改用其他幫手或 Gateway。OEP 也會讓 Copilot 略過磁碟上其他位置的技能資料夾，因此你自己資料夾中的技能也不會被使用。個別允許的單一檔案只會在訊息中列出名稱，Copilot 無法開啟。OEP 會關閉 shell 命令、網頁讀取、記憶、GitHub 內建 MCP 伺服器、自訂指示，以及 Copilot 自行啟動的任何程序。在 OEP 中 Copilot 無法使用網路搜尋、外掛或子代理。模型可選 **Auto**，或沿用帳號預設值。

在供應商的搜尋設定依需求選擇 Gateway 搜尋與本機搜尋備援。可在此測試搜尋，也可開啟 **{{path:3}}** 查看查詢紀錄。
