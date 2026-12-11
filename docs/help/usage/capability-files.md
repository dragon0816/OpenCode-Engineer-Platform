---
id: capability-files
title:
  en: "Share capabilities as files (offline)"
  zh-TW: "用檔案分享能力（離線）"
tags: ["share file","export","import","offline","USB","mail","skill zip","oepflow.json","oepmcp.json","oepapp","從檔案匯入","匯出成檔案","離線分享","檔案分享","匯出","匯入","隨身碟","郵件"]
applies-to: ">=1.0.60"
ui-paths: [["applications.capabilities","capabilities.skills","capabilityFiles.import"],["applications.capabilities","capabilities.workflows","capabilityFiles.import"],["applications.capabilities","capabilities.mcp","capabilityFiles.import"],["applications.capabilities","capabilities.applications","applications.install-file"],["applications.capabilities","agentPlugins.tab","agentPlugins.install","agentPlugins.choose-zip"],["capabilityFiles.export"],["capabilities.mcp-trust"]]
---

## en

You can pass a capability to a colleague as a file, by USB, mail or a shared folder, without the Marketplace or a network. Press **{{path:6}}** on an installed item; the colleague imports the file on the same page. The file is the same package the Marketplace uses, so OEP checks it the same way and still asks for the usual approval. You can also upload the same file to the Marketplace later. Exporting the same item twice gives the same file.
- Skill: `<name>.zip`, the Skill folder with its `SKILL.md` and reference files (`.skill` also works). Import with **{{path:1}}**, then turn the Skill on for the agents that need it. Built-in Skills are on every OEP and are not exported.
- Workflow: `<name>-<version>.oepflow.json`, the Workflow manifest (`.json` also works). Import with **{{path:2}}**. It arrives as a draft: review, preview and approve it before agents can use it. Saved settings and run history stay on your computer.
- MCP server: `<name>.oepmcp.json`, an `oep.mcp/v1` setup up to 64 KiB. Import with **{{path:3}}**. The file names the program and the secret names, never secret values or folders. Pick the program on this computer and enter the secrets in the dialog (they go to Windows Credential Manager). The server arrives off and untrusted: press **{{path:7}}** to trust its program, then enable it. If OEP cannot find the program, install it first or ask for a plugin instead.
- Application: `.oepapp` (older `.oepplugin` also works), the exact package it was installed from. Import with **{{path:4}}** and confirm the permission dialog. Its settings and data are not exported.
- Plugin (Claude Code format): `<name>-<version>.zip`. Install with **{{path:5}}**. Use a plugin when the MCP server needs its own programs or data files.
Only open files from people you trust. OEP refuses a damaged or changed file, a file of another kind (it names the right page), unsafe ZIP paths and files over the size limits.

## zh-TW

不用市集也不用網路，就能把能力用檔案交給同事（隨身碟、郵件或共用資料夾）。在已安裝項目上按「{{path:6}}」，同事在同一頁匯入。檔案和市集用的是同一種套件，OEP 會用同樣的方式檢查，也一樣需要平常的核准。同一個檔案之後也可以直接上傳到市集；同一個項目匯出兩次會得到完全相同的檔案。
- Skill：`<名稱>.zip`，就是含 `SKILL.md` 與參考檔案的 Skill 資料夾（`.skill` 也可以）。用「{{path:1}}」匯入，再為需要的智能體開啟。內建 Skill 每台 OEP 都有，不會匯出。
- Workflow：`<名稱>-<版本>.oepflow.json`，Workflow 清單（`.json` 也可以）。用「{{path:2}}」匯入，進來時是草稿：檢視、預覽並核准後智能體才能使用。您儲存的設定與執行紀錄不會被匯出。
- MCP 伺服器：`<名稱>.oepmcp.json`，`oep.mcp/v1` 設定，最多 64 KiB。用「{{path:3}}」匯入。檔案只記錄程式名稱和密鑰名稱，不含密鑰的值或資料夾。請在對話框選擇這台電腦上的程式並輸入密鑰（存在 Windows 認證管理員）。匯入的伺服器是關閉且未信任的：按「{{path:7}}」信任程式後再啟用。OEP 找不到程式時，請先安裝它，或請對方改用外掛分享。
- 應用程式：`.oepapp`（舊的 `.oepplugin` 也可以），就是當初安裝的那個套件。用「{{path:4}}」匯入並確認權限畫面。它的設定和資料不會被匯出。
- 外掛（Claude Code 格式）：`<名稱>-<版本>.zip`。用「{{path:5}}」安裝。MCP 伺服器需要自己的程式或資料檔時，請改用外掛分享。
只開啟您信任的人給的檔案。檔案損壞或被修改、種類不對（會告訴您該到哪一頁）、ZIP 路徑不安全或超過大小上限時，OEP 會拒絕匯入。
