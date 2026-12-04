---
id: projects
title:
  en: "Open a project, browse files and use the terminal"
  zh-TW: "開啟專案、瀏覽檔案與使用終端機"
tags: ["project","bind folder","git diff","terminal","writer lock","專案","綁定","終端機","寫入鎖","小程式"]
applies-to: ">=1.0.44"
ui-paths: [["project.sidebar","project.new"],["project.pick-folder"],["project.open"],["ui.assistant-settings","project.folder"],["project.show-files"],["project.files","project.diff"],["terminal.title","terminal.new"],["chat.stop-project-programs"],["chat.stop-project-terminal-command"]]
---

## en

Use **{{path:1}}** to create a project and its Coding assistant. Use **{{path:2}}** to bind an existing folder, enter a new project name to use the projects root, or provide a Git repository in the creation dialog. Return to an existing project with **{{path:3}}**. An existing specialist can also bind a folder under **{{path:4}}**.
In project chat, open **{{path:5}}**. The file list refreshes as the folder changes. In a Git work tree, A (added) and U (untracked) use the addition colour, M (modified) uses amber, and D (deleted) uses the deletion colour. Open **{{path:6}}** to inspect the text changes. Binary and oversized files may have no text diff.
Use **{{path:7}}** for PowerShell, Command Prompt or Git Bash if installed. Ctrl+` switches between chat and the terminal. OEP grants one writer at a time per folder. If an assistant, a helper or a terminal program owns the folder, the next writer waits. Let it finish or use **{{path:8}}** for child programs and **{{path:9}}** for a command running inside the shell. OEP waits for the previous writer to settle before admitting another.

## zh-TW

從「{{path:1}}」建立專案與 Coding 智能體。用「{{path:2}}」綁定現有資料夾，也可輸入新專案名稱使用專案根目錄，或在建立視窗填入 Git 儲存庫。既有專案可用「{{path:3}}」返回。現有專職智能體也可在「{{path:4}}」綁定。
在專案對話按「{{path:5}}」。資料夾有改動時，清單會自動更新。Git 工作目錄中，A（已新增）、U（未追蹤）用新增色，M（已修改）用琥珀色，D（已刪除）用刪除色。用「{{path:6}}」查看文字變更。二進位或過大的檔案可能無法顯示文字差異。
用「{{path:7}}」啟動 PowerShell、命令提示字元或已安裝的 Git Bash。Ctrl+` 在對話與終端機切換。同一資料夾一次只允許一個寫入者。其他智能體、外部幫手或終端機程式占用時，後續寫入會等待。可等工作結束，或對子程式按「{{path:8}}」，對在 shell 內執行的指令按「{{path:9}}」。OEP 確認前一個寫入者已結束後才放行。
