---
id: agent-commands
title:
  en: "Let an assistant run commands on this PC"
  zh-TW: "讓助理在本機執行指令"
tags: ["terminal", "commands", "PowerShell", "cmd", "npm", "subfolder", "approval card", "script", "oep_terminal", "work folder", "Outlook fallback", "Telegram", "終端機", "指令", "腳本", "子資料夾", "同意卡片", "工作資料夾", "以擁有者身分執行"]
applies-to: ">=1.0.59"
ui-paths: []
---

## en

In your own conversations the assistant can run programs on this PC as you, the way you would in a terminal. This works in desktop chat and in your own Telegram messages to the main assistant or a project assistant.

- **Main assistant.** Commands run in a work folder that belongs to the conversation, inside OEP's data folder. Files made there stay for the conversation and are removed when you delete it. In desktop chat the main assistant can also run Python in an isolated copy, as before.
- **Project assistant.** Commands run in the project folder and follow its writer lock. Python in the isolated copy follows the project's change setting.
- **Over Telegram** commands run in the same folders. The isolated Python copy is only available in desktop chat.
- **From a terminal card.** From 1.0.60, the 「Run」 button on a PowerShell block in a reply runs it in the same folder, with the same rules, and shows the output in the card. Your click is the go-ahead. See the help topic "Read code, run commands and see files as cards in a conversation".
- **In a subfolder.** From 1.0.65 the assistant can run a command in a folder inside the project (for example `web`), without `cd`. The folder must exist and stay inside the project; paths that leave it are refused.
- **Long commands.** From 1.0.65 a command may run up to 300 seconds (5 minutes), for example `npm install` on a new project. While it runs, the assistant keeps waiting for it and sees what it printed so far. After a timeout or a failure it gets the output so far and is told to check the folder before running the command again.
- **cmd command lines need your OK past a set scope.** From 1.0.65, a `cmd /c` line runs without asking only when every part of it is: changing folder (`cd`, `pushd`, `popd`) or making a folder inside the project; `echo`, `dir`, `type`, `where`, or `set` to read a variable; or `npm`, `npx`, `pnpm`, `yarn`, `node`, `corepack`, `git`, `python`, `py`, `pip`, `dotnet` or `oep-app`, joined with `&&`, `||` or `&`. Anything else shows you a card with the exact command, its folder and the reason, for example deleting, moving or renaming files (`del`, `rmdir`, `move`, `ren`), writing output to a file (`>`), pipes (`|`), `%variables%`, `^`, `start`, `call`, `for`, another shell such as PowerShell or bash inside the line, or a path outside the project. 「Allow once」 runs exactly that command one time; 「Deny」 does not run it, and the assistant does not ask again in that conversation. Over Telegram the same question comes with Allow once and Deny buttons under the reply. There is no "always allow".
- **PowerShell and other shells always ask.** From 1.0.65, when the assistant runs PowerShell (`powershell`, `pwsh`), another shell, or a Windows program that runs other commands (such as `bash`, `wsl`, `cscript`, `schtasks`, `msbuild`) directly, you get the same card every time, however the name is written. The one exception is the Outlook helper `oep-outlook-draft.ps1` that OEP puts in the main assistant's work folder, run exactly the way the Office automation Skill describes; it runs without asking, and OEP always starts its own installed copy of it. A script the assistant wrote itself asks.
- **Never:** scheduled runs, delegated work, sub-agents and other unattended runs have no such commands and no card (delegated project work keeps the isolated copy only). Elevated commands (`runas`, `sudo`, `-Verb RunAs`), `Invoke-Expression`/`iex`, encoded PowerShell (`-EncodedCommand`) and a download piped to a shell are always refused, also with a card. A command's arguments hold about 12 KB. Python in the isolated copy still stops after 75 seconds.

When the Outlook tools fail or cannot do a task, for example "attach the latest mail of each thread about X to a new draft to Y", the main assistant can finish it with a PowerShell script that saves a draft and never sends. The Office automation Skill explains how. OEP's own helper script runs without a card; a script the assistant writes itself shows the card first. Classification labels do not change any of this.

## zh-TW

在您自己的對話中，助理可以用您的身分在本機執行程式，就像您在終端機裡執行一樣。桌面對話及您本人傳給主智能體或專案助理的 Telegram 訊息都適用。

- **主智能體。** 指令在這個對話專屬的工作資料夾中執行，資料夾位於 OEP 資料夾內。產生的檔案在對話期間保留，刪除對話時一併移除。桌面對話中，主智能體仍可像以前一樣在隔離副本中執行 Python。
- **專案助理。** 指令在專案資料夾中執行，遵守該資料夾的寫入鎖。隔離副本中的 Python 變更依專案的變更設定處理。
- **Telegram** 的指令在相同資料夾中執行。隔離副本中的 Python 只在桌面對話可用。
- **從終端機卡片執行。** 自 1.0.60 起，回覆中 PowerShell 程式碼區塊的「執行」按鈕會在相同資料夾、依相同規則執行，並在卡片中顯示輸出。您按下按鈕就是同意。請參閱說明主題「在對話中以卡片檢視程式碼、執行指令與預覽檔案」。
- **在子資料夾中執行。** 自 1.0.65 起，助理可以直接在專案內的子資料夾（例如 `web`）執行指令，不必先 `cd`。子資料夾必須存在且位於專案內；離開專案的路徑一律拒絕。
- **較久的指令。** 自 1.0.65 起，每個指令最多可執行 300 秒（5 分鐘），例如新專案的 `npm install`。執行期間助理會繼續等待，並看到目前為止的輸出。逾時或失敗時，助理會收到目前為止的輸出，並被提醒先檢查資料夾再重新執行。
- **cmd 指令超出範圍時需要您同意。** 自 1.0.65 起，`cmd /c` 的指令只有在每一段都屬於以下項目時才會直接執行：切換資料夾（`cd`、`pushd`、`popd`）或在專案內建立資料夾；`echo`、`dir`、`type`、`where`，或用 `set` 讀取變數；或 `npm`、`npx`、`pnpm`、`yarn`、`node`、`corepack`、`git`、`python`、`py`、`pip`、`dotnet`、`oep-app`，並以 `&&`、`||` 或 `&` 串接。其他情況會跳出卡片，顯示完整指令、執行的資料夾與原因，例如刪除、移動或重新命名檔案（`del`、`rmdir`、`move`、`ren`）、把輸出寫入檔案（`>`）、管線（`|`）、`%變數%`、`^`、`start`、`call`、`for`、指令中呼叫 PowerShell 或 bash 等其他 shell，或用到專案以外的路徑。按「允許一次」只會執行這個指令一次；按「拒絕」則不執行，這段對話中助理也不會再問同一個指令。Telegram 上會在回覆下方提供「允許一次」與「拒絕」按鈕。沒有「永遠允許」。
- **PowerShell 與其他 shell 一律需要您同意。** 自 1.0.65 起，助理直接執行 PowerShell（`powershell`、`pwsh`）、其他 shell 或會執行其他指令的 Windows 程式（例如 `bash`、`wsl`、`cscript`、`schtasks`、`msbuild`）時，不論名稱怎麼寫，每次都會跳出同一種卡片。唯一的例外是 OEP 放在主智能體工作資料夾中的 Outlook 輔助腳本 `oep-outlook-draft.ps1`：照 Office 自動化 Skill 的寫法執行時不需要卡片，而且 OEP 一律執行自己安裝的那一份。助理自己寫的腳本仍會詢問您。
- **一律不行：** 排程、交辦的工作、子智能體及其他無人值守的執行都沒有這項功能，也不會跳出卡片（交辦的專案工作仍只能用隔離副本）。系統管理員權限的指令（`runas`、`sudo`、`-Verb RunAs`）、`Invoke-Expression`／`iex`、編碼的 PowerShell（`-EncodedCommand`）以及下載後直接交給 shell 執行，一律拒絕，有卡片也一樣。參數合計約 12 KB。隔離副本中的 Python 仍是最多 75 秒。

Outlook 工具失敗或做不到時，例如「把關於 X 的每串郵件的最後一封附在一封寄給 Y 的新草稿」，主智能體可以用 PowerShell 腳本完成，只存草稿、絕不寄出。做法寫在 Office 自動化 Skill 中。OEP 提供的輔助腳本不需卡片；助理自己寫的腳本會先跳出卡片。機密分類標籤不影響以上規則。
