---
id: mcp
title:
  en: "Connect a local MCP executable"
  zh-TW: "設定本機 MCP 執行檔"
tags: ["MCP","stdio","exe","local tool","設定","執行檔","工具授權"]
applies-to: ">=1.0.44"
ui-anchors: ["ui:capabilities-mcp", "ui:settings-mcp-knowledge", "ui:settings-mcp-link", "ui:settings-mcp-list", "ui:settings-mcp-tools", "ui:settings-mcp-restart", "ui:settings-mcp-connection", "ui:settings-mcp-credentials", "ui:settings-mcp-access", "ui:settings-mcp-timeouts"]
ui-paths: [["applications.capabilities","capabilities.mcp","ui.add-server"],["applications.capabilities","capabilities.mcp","capabilities.mcp-grants"],["ui.local-program"],["ui.executable"],["ui.arguments-one-per-line"],["ui.working-folder"],["capabilities.mcp-retrust"],["tools.enable"],["ui.settings","ui.external-tools"],["ui.restart-runtime"]]
---

## en

1. Open **{{path:1}}**. Name the server and select **{{path:3}}** for stdio. Under **{{path:4}}**, enter the absolute path to your installed MCP server, for example `C:\Tools\sample-mcp.exe`. In **{{path:5}}**, put one argument on each line, such as `--stdio` if the server documents that option. **{{path:6}}** defaults to the executable's directory.
2. Save and confirm trust after verifying the executable and publisher. If the executable changes, inspect it and use **{{path:7}}**. Use **{{path:8}}** if the server is off. Test its connection from the server card and check that the expected tools appear.
3. Open **{{path:2}}** on the card. Grant the server to the chosen assistant and workspace, and enable any individual tool it needs. Open that assistant's Gateway chat and ask a specific question that uses the tool, such as “Use the sample MCP to list its example records.” Check the tool call shown in the turn. Custom MCP grants apply to Gateway assistants.

Use {{path:9}} to check the built-in Knowledge Base connection and tool summary. Follow its link to Integrations to manage Knowledge Base queries or the Capabilities link to manage custom servers.

In Capabilities → MCP, use the server list to check connectivity, enabled state, projects and data scope. Add, edit or remove a server, or use JSON import to fill the editor from an existing configuration. For a remote server, enter its URL and select the authentication method. Allow local or private network access only if your server needs it. Add or remove credential fields as needed and explicitly choose to enter a new value when replacing a saved credential. For OAuth, supply the client registration details and scopes that the service requires. After saving, use the server card to sign in, cancel sign-in or sign out.

Check the allowed projects, data scope and enabled state before saving. Use the editor’s advanced timeouts only when the server needs different startup, list or execution tolerances. After Test connection, inspect the tool names and descriptions and enable or disable individual tools. Choose **{{path:10}}** when OEP prompts you to apply saved settings, and check the restart status.

## zh-TW

1. 打開「{{path:1}}」。輸入名稱，選「{{path:3}}」使用 stdio。在「{{path:4}}」填入已安裝的 MCP 伺服器完整路徑，例如 `C:\Tools\sample-mcp.exe`。在「{{path:5}}」每行填一個參數。如果伺服器文件要求，可填 `--stdio`。「{{path:6}}」留空時使用執行檔所在資料夾。
2. 核對程式與發行者後儲存並確認信任。執行檔有變更時，核對後按「{{path:7}}」。伺服器停用時按「{{path:8}}」。在伺服器卡片測試連線，確認顯示預期的工具。
3. 在卡片打開「{{path:2}}」，勾選目標智能體與工作區，並開啟需要的個別工具。打開該智能體的 Gateway 對話，例如詢問「用範例 MCP 列出測試紀錄」，再查看回合中的工具呼叫。自訂 MCP 授權適用於 Gateway 智能體。

在 {{path:9}} 查看內建知識庫的連線與工具摘要。依頁面連結前往「整合」管理知識庫查詢，或前往「能力」管理自訂伺服器。

在能力 → MCP 的伺服器清單查看連線、啟用狀態、適用專案及資料範圍。可新增、編輯或移除伺服器，也可匯入 JSON 將已有設定填入編輯器。遠端伺服器需填網址並選擇驗證方式。只有伺服器需要時才允許本機或私人網路。依需要新增或移除憑證欄位，更換已儲存值時勾選輸入新憑證。使用 OAuth 時，填寫服務要求的用戶端註冊資料與權限範圍。儲存後可從卡片登入、取消登入或登出。

儲存前檢查允許的專案、資料範圍與啟用狀態。若啟動、列出工具或執行需要不同的等待時間，可調整編輯器的進階逾時值。測試連線後，查看工具名稱與說明，並逐一啟用或停用工具。OEP 提示套用儲存的設定時，按 **{{path:10}}** 並查看重新啟動狀態。
