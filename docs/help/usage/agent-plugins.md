---
id: agent-plugins
title:
  en: "Package an MCP server with its data as a plugin, export it and install it on another PC"
  zh-TW: "把 MCP 伺服器連同資料打包成外掛、匯出並安裝到另一台電腦"
tags: ["plugin","agent plugin","plugin ZIP","export plugin","MCP server","data files","userConfig","CLAUDE_PLUGIN_ROOT",".mcp.json","外掛","外掛 ZIP","匯出外掛","安裝外掛","資料檔","大型外掛","搬到另一台電腦"]
applies-to: ">=1.0.59"
ui-paths: [["applications.capabilities","agentPlugins.tab","agentPlugins.install","agentPlugins.choose-zip"],["agentPlugins.export"],["agentPlugins.settings"],["agentPlugins.update"]]
---

## en

A plugin in the Claude Code format can carry an MCP server together with the data files it reads, so a colleague installs it in one step from one ZIP file. Put the server and its data in one folder: `.claude-plugin/plugin.json`, `.mcp.json`, for example `bin/server.mjs`, and a `data/` folder. In `.mcp.json`, start the server from the plugin's own folder with `${CLAUDE_PLUGIN_ROOT}` and pass settings as `${user_config.<key>}`, for example `{"lookup": {"command": "node", "args": ["${CLAUDE_PLUGIN_ROOT}/bin/server.mjs"], "env": {"LOOKUP_TOKEN": "${user_config.token}"}}}`. The server finds its data next to itself, for example `../data` from `bin/server.mjs`; the data is never put into a prompt.
Declare each setting in `plugin.json` under `userConfig`, for example `"userConfig": {"label": {"type": "string", "title": "Label"}, "token": {"type": "string", "title": "Token", "sensitive": true}}`. A `sensitive` value is kept in Windows Credential Manager, never in the plugin. Zip the folder and install it with **{{path:1}}**. A plugin can be up to 512 MiB, and so can its ZIP file, with at most 5000 files; a larger file is refused with the limit named, before it is uploaded. The upload and the install show their progress. Then enter the settings in **{{path:3}}** and turn the plugin on in each agent's settings.
**{{path:2}}** on a plugin's card saves its stored files as a ZIP file (the desktop app asks where to save it). The file holds only the plugin's own files: no setting values, no secrets and no OEP records, so the same plugin exported twice gives the same file. On the other PC, install that file with **{{path:1}}**, or with **{{path:4}}** to replace an installed copy, and enter the settings again. OEP checks every stored file at start-up and in the background; a plugin whose files changed is turned off, and its MCP server does not start, until you trust it again or reinstall it.

## zh-TW

採用 Claude Code 格式的外掛可以把 MCP 伺服器和它讀取的資料檔放在一起，同事用一個 ZIP 檔一次就能裝好。把伺服器和資料放在同一個資料夾：`.claude-plugin/plugin.json`、`.mcp.json`、例如 `bin/server.mjs`，以及 `data/` 資料夾。在 `.mcp.json` 用 `${CLAUDE_PLUGIN_ROOT}` 從外掛本身的資料夾啟動伺服器，設定值以 `${user_config.<key>}` 傳入，例如 `{"lookup": {"command": "node", "args": ["${CLAUDE_PLUGIN_ROOT}/bin/server.mjs"], "env": {"LOOKUP_TOKEN": "${user_config.token}"}}}`。伺服器在自己旁邊找資料，例如從 `bin/server.mjs` 找 `../data`；資料不會放進提示詞。
在 `plugin.json` 的 `userConfig` 宣告每個設定，例如 `"userConfig": {"label": {"type": "string", "title": "Label"}, "token": {"type": "string", "title": "Token", "sensitive": true}}`。標為 `sensitive` 的值存放在 Windows 認證管理員，不會留在外掛裡。把資料夾壓成 ZIP，從「{{path:1}}」安裝。外掛安裝後最大 512 MiB，ZIP 檔也是 512 MiB，最多 5000 個檔案；超過的檔案在上傳前就會被拒絕，並寫出上限。上傳與安裝會顯示進度。裝好後在「{{path:3}}」填寫設定，再到各智能體的設定中啟用。
外掛卡片上的「{{path:2}}」會把外掛儲存的檔案存成一個 ZIP 檔（桌面版會詢問存放位置）。檔案只含外掛本身的檔案：沒有設定值、密鑰或 OEP 紀錄，同一個外掛匯出兩次會得到相同的檔案。在另一台電腦用「{{path:1}}」安裝該檔，或用「{{path:4}}」取代已安裝的版本，然後重新填寫設定。OEP 在啟動時與背景中檢查每個儲存的檔案；檔案被改過的外掛會停用，它的 MCP 伺服器也不會啟動，直到你再次信任或重新安裝。
