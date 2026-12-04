---
id: mcp
title:
  en: "Connect a local MCP executable"
  zh-TW: "設定本機 MCP 執行檔"
tags: ["MCP","stdio","exe","local tool","設定","執行檔","工具授權"]
applies-to: ">=1.0.44"
ui-paths: [["plugins.capabilities","capabilities.mcp","ui.add-server"],["plugins.capabilities","capabilities.mcp","capabilities.mcp-grants"],["ui.local-program"],["ui.executable"],["ui.arguments-one-per-line"],["ui.working-folder"],["capabilities.mcp-retrust"],["tools.enable"]]
---

## en

1. Open **{{path:1}}**. Name the server and select **{{path:3}}** for stdio. Under **{{path:4}}**, enter the absolute path to your installed MCP server, for example `C:\Tools\sample-mcp.exe`. In **{{path:5}}**, put one argument on each line, such as `--stdio` if the server documents that option. **{{path:6}}** defaults to the executable's directory.
2. Save and confirm trust after verifying the executable and publisher. If the executable changes, inspect it and use **{{path:7}}**. Use **{{path:8}}** if the server is off. Test its connection from the server card and check that the expected tools appear.
3. Open **{{path:2}}** on the card. Grant the server to the chosen assistant and workspace, and enable any individual tool it needs. Open that assistant's Gateway chat and ask a specific question that uses the tool, such as “Use the sample MCP to list its example records.” Check the tool call shown in the turn. Custom MCP grants apply to Gateway assistants.

## zh-TW

1. 打開「{{path:1}}」。輸入名稱，選「{{path:3}}」使用 stdio。在「{{path:4}}」填入已安裝的 MCP 伺服器完整路徑，例如 `C:\Tools\sample-mcp.exe`。在「{{path:5}}」每行填一個參數。如果伺服器文件要求，可填 `--stdio`。「{{path:6}}」留空時使用執行檔所在資料夾。
2. 核對程式與發行者後儲存並確認信任。執行檔有變更時，核對後按「{{path:7}}」。伺服器停用時按「{{path:8}}」。在伺服器卡片測試連線，確認顯示預期的工具。
3. 在卡片打開「{{path:2}}」，勾選目標智能體與工作區，並開啟需要的個別工具。打開該智能體的 Gateway 對話，例如詢問「用範例 MCP 列出測試紀錄」，再查看回合中的工具呼叫。自訂 MCP 授權適用於 Gateway 智能體。
