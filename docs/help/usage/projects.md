---
id: projects
title:
  en: "Open a project, browse files and use the terminal"
  zh-TW: "開啟專案、瀏覽檔案與使用終端機"
tags: ["project","bind folder","git diff","terminal","writer lock","專案","綁定","終端機","寫入鎖","小程式"]
applies-to: ">=1.0.44"
ui-paths: [["project.sidebar","project.new"],["project.pick-folder"],["project.open"],["ui.assistant-settings","project.folder"],["project.show-files"],["project.files","project.diff"],["terminal.title","terminal.new"],["chat.stop-project-programs"],["chat.stop-project-terminal-command"],["projectPanel.title"]]
---

## en

Use **{{path:1}}** to create a project and its Coding assistant. Use **{{path:2}}** to bind an existing folder, enter a new project name to use the projects root, or provide a Git repository in the creation dialog. Return to an existing project with **{{path:3}}**. An existing specialist can also bind a folder under **{{path:4}}**.
Each card under Projects shows the project folder, its assistant and, with a small computer icon, the name of the computer the project was opened on, so you can tell which device a project belongs to. A long name is shortened; point at it to see the full name. If that computer cannot be used, the card adds *The selected computer is not available.* in red.
In project chat, open **{{path:5}}**. The file list refreshes as the folder changes. In a Git work tree, A (added) and U (untracked) use the addition colour, M (modified) uses amber, and D (deleted) uses the deletion colour. Open **{{path:6}}** to inspect the text changes. Binary and oversized files may have no text diff.
Use **{{path:7}}** for PowerShell, Command Prompt or Git Bash if installed. Ctrl+` switches between chat and the terminal. OEP grants one writer at a time per folder. If an assistant, a helper or a terminal program owns the folder, the next writer waits. Let it finish or use **{{path:8}}** for child programs and **{{path:9}}** for a command running inside the shell. OEP waits for the previous writer to settle before admitting another.

Open **{{path:10}}** with the ⋯ button in the conversation title row of project chat, just left of the folder button. **Host** shows the name of the computer the project was opened on and opens the project folder in Explorer. **Git** shows local and remote-tracking branches. Switching to a remote-only branch creates its local tracking branch. With uncommitted changes, choose **Carry changes**, **Stash and switch**, or **Cancel**. If Git refuses to carry the changes, you can stash or cancel. Stashed changes remain in Git stash for you to restore from the terminal when you are ready.

Select a line-count summary to inspect the working tree against HEAD or against the upstream or default branch, when available. **Commit and push** stages the project’s changes and asks for a commit message. **Push** sends the current branch to its upstream and sets tracking on the first push. **Pull** only fast-forwards. Ahead and behind counts use the latest locally known upstream. Git uses your usual credentials on this PC. With a writable project folder, use **Initialize Git** to turn a regular folder into a Git repository.

Review the file list before submitting the commit message. The panel asks you to review it again if the list changes. It flags filenames that may contain secrets and keeps `.oep/` out of the files it stages. Use **Cancel Git operation** to stop a queued or running operation and then check which steps completed.

The panel uses content filters configured in system or global Git settings. Use the terminal for signed commits, linked worktrees, repositories that depend on local hooks, and filters configured only in the repository. Initializing a folder inside another repository requires choosing **Initialize nested repository**.

**Sub-agents** shows live status for delegated runs and an elapsed time while they run. Select a run to open its result or transcript. Expand **Previous agents** to see older finished runs.

**Files outside the project.** When the main assistant or a company Gateway assistant needs a file or folder outside the project folder, the conversation shows a card such as *Coding wants to read C:\Shared\plan.txt. Allow?* with **Allow** and **Deny**, and the request also appears under Attention. Each card covers one path and either reading or writing; a read grant never allows writing. **Allow** lasts for the rest of that conversation and the assistant continues. **Deny** tells the assistant to continue without the file, and it does not ask for that path again in the conversation. In Telegram the same question arrives with Allow and Deny buttons under the reply. OEP never asks for its own data or installation folders, files whose names suggest secrets, or device paths. Short names such as `PROGRA~1`, names with a `:` or a trailing dot, network paths to this computer and administrative shares such as `c$` are refused too: name the ordinary drive path instead. A file that has more than one name on disk (a hard link) is neither read nor written. Confidential projects, scheduled runs and delegated runs still refuse outside paths, and another assistant's confidential project is never read. The project terminal does not use this card.

## zh-TW

從「{{path:1}}」建立專案與 Coding 智能體。用「{{path:2}}」綁定現有資料夾，也可輸入新專案名稱使用專案根目錄，或在建立視窗填入 Git 儲存庫。既有專案可用「{{path:3}}」返回。現有專職智能體也可在「{{path:4}}」綁定。
「專案」清單的每張卡片會顯示專案資料夾、它的智能體，以及在電腦圖示旁顯示開啟這個專案的電腦名稱，方便分辨專案屬於哪台電腦。名稱太長會被截短，將游標移到上面可看完整名稱。若那台電腦目前無法使用，卡片會以紅字加上「目前無法使用所選的執行電腦。」
在專案對話按「{{path:5}}」。資料夾有改動時，清單會自動更新。Git 工作目錄中，A（已新增）、U（未追蹤）用新增色，M（已修改）用琥珀色，D（已刪除）用刪除色。用「{{path:6}}」查看文字變更。二進位或過大的檔案可能無法顯示文字差異。
用「{{path:7}}」啟動 PowerShell、命令提示字元或已安裝的 Git Bash。Ctrl+` 在對話與終端機切換。同一資料夾一次只允許一個寫入者。其他智能體、外部幫手或終端機程式占用時，後續寫入會等待。可等工作結束，或對子程式按「{{path:8}}」，對在 shell 內執行的指令按「{{path:9}}」。OEP 確認前一個寫入者已結束後才放行。

在專案對話標題列按資料夾按鈕左邊的 ⋯，開啟「{{path:10}}」。「主機」顯示開啟這個專案的電腦名稱，可在檔案總管開啟專案資料夾。「Git」列出本機分支及遠端追蹤分支。切換至僅有遠端的分支時，Git 會建立本機追蹤分支。若有未提交的變更，可選擇「帶著變更切換」、「暫存後切換」或「取消」。若 Git 無法安全地保留變更並切換，可暫存或取消。暫存的變更保留在 Git stash，可在適當時機從終端機取回。

選取行數摘要可查看工作目錄與 HEAD 的差異，或與可用的上游或預設分支比較。「提交並推送」會將專案變更加到暫存區，並請你填寫提交訊息。「推送」會將目前分支送到上游，第一次推送時會設定上游。「拉取」僅能快轉。領先及落後數量依本機已知的最近上游狀態計算。Git 使用你在這台電腦上原有的憑證。若有寫入權限，可用「初始化 Git」將一般資料夾設為 Git 儲存庫。

送出提交訊息前，請先查看檔案清單。清單若有變更，面板會請你重新確認。面板會標示可能含有敏感資料的檔名，並排除 `.oep/` 狀態資料。按「取消 Git 操作」可停止排隊中或正在執行的工作，之後請查看哪些步驟已完成。

面板使用 Git 系統或全域設定的內容篩選器。如需簽署提交、操作連結的工作目錄，或儲存庫依賴本機掛鉤或只在該儲存庫設定的篩選器，請使用專案終端機。若資料夾位於另一個儲存庫內，請選擇「初始化巢狀儲存庫」。

「子智能體」即時顯示委派狀態，執行中的項目會顯示經過時間。選取項目可開啟結果或對話紀錄。展開「先前的子智能體」可查看較早完成的項目。

**專案外的檔案。** 主智能體或公司 Gateway 智能體需要專案資料夾以外的檔案或資料夾時，對話會出現一張卡片，例如「Coding 要讀取 C:\Shared\plan.txt，是否允許？」，附「允許」與「拒絕」，同一件事也會出現在「待處理」。每張卡片只針對一個路徑，並分成讀取或寫入；允許讀取不代表允許寫入。按「允許」後，這個對話接下來都可使用該路徑，智能體會接著做。按「拒絕」後，智能體會在沒有這個檔案的情況下繼續，同一對話不會再問同一路徑。在 Telegram，同樣的問題會以回覆下方的「允許」「拒絕」按鈕出現。OEP 不會為自己的資料資料夾、安裝資料夾、名稱看似含密鑰的檔案或裝置路徑詢問。短檔名（例如 `PROGRA~1`）、含 `:` 或以句點結尾的名稱、指向本機的網路路徑，以及 `c$` 這類系統管理共用也會被拒絕，請改用一般的磁碟路徑。在磁碟上有多個名稱的檔案（硬連結）不會被讀取或寫入。機密專案、排程與委派執行仍一律拒絕專案外路徑，其他智能體的機密專案也不會被讀取。專案終端機不使用這張卡片。
