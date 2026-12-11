---
id: agent-commands
title:
  en: "Let an assistant run commands on this PC"
  zh-TW: "讓助理在本機執行指令"
tags: ["terminal", "commands", "PowerShell", "script", "oep_terminal", "work folder", "Outlook fallback", "Telegram", "終端機", "指令", "腳本", "工作資料夾", "以擁有者身分執行"]
applies-to: ">=1.0.59"
ui-paths: []
---

## en

In your own conversations the assistant can run programs on this PC as you, the way you would in a terminal. This works in desktop chat and in your own Telegram messages to the main assistant or a project assistant.

- **Main assistant.** Commands run in a work folder that belongs to the conversation, inside OEP's data folder. Files made there stay for the conversation and are removed when you delete it. In desktop chat the main assistant can also run Python in an isolated copy, as before.
- **Project assistant.** Commands run in the project folder and follow its writer lock. Python in the isolated copy follows the project's change setting.
- **Over Telegram** commands run in the same folders. The isolated Python copy is only available in desktop chat.
- **From a terminal card.** From 1.0.60, the 「Run」 button on a PowerShell block in a reply runs it in the same folder, with the same rules, and shows the output in the card. Your click is the go-ahead. See the help topic "Read code, run commands and see files as cards in a conversation".
- **Never:** scheduled runs, delegated work, sub-agents and other unattended runs have no such commands (delegated project work keeps the isolated copy only). Elevated commands (`runas`, `sudo`, `-Verb RunAs`), `Invoke-Expression`/`iex`, encoded PowerShell (`-EncodedCommand`) and a download piped to a shell are always refused. A command stops after at most 75 seconds and its arguments hold about 12 KB.

When the Outlook tools fail or cannot do a task, for example "attach the latest mail of each thread about X to a new draft to Y", the main assistant can finish it with a PowerShell script that saves a draft and never sends. The Office automation Skill explains how. Classification labels do not change any of this.

## zh-TW

在您自己的對話中，助理可以用您的身分在本機執行程式，就像您在終端機裡執行一樣。桌面對話及您本人傳給主智能體或專案助理的 Telegram 訊息都適用。

- **主智能體。** 指令在這個對話專屬的工作資料夾中執行，資料夾位於 OEP 資料夾內。產生的檔案在對話期間保留，刪除對話時一併移除。桌面對話中，主智能體仍可像以前一樣在隔離副本中執行 Python。
- **專案助理。** 指令在專案資料夾中執行，遵守該資料夾的寫入鎖。隔離副本中的 Python 變更依專案的變更設定處理。
- **Telegram** 的指令在相同資料夾中執行。隔離副本中的 Python 只在桌面對話可用。
- **從終端機卡片執行。** 自 1.0.60 起，回覆中 PowerShell 程式碼區塊的「執行」按鈕會在相同資料夾、依相同規則執行，並在卡片中顯示輸出。您按下按鈕就是同意。請參閱說明主題「在對話中以卡片檢視程式碼、執行指令與預覽檔案」。
- **一律不行：** 排程、交辦的工作、子智能體及其他無人值守的執行都沒有這項功能（交辦的專案工作仍只能用隔離副本）。系統管理員權限的指令（`runas`、`sudo`、`-Verb RunAs`）、`Invoke-Expression`／`iex`、編碼的 PowerShell（`-EncodedCommand`）以及下載後直接交給 shell 執行，一律拒絕。每個指令最多執行 75 秒，參數合計約 12 KB。

Outlook 工具失敗或做不到時，例如「把關於 X 的每串郵件的最後一封附在一封寄給 Y 的新草稿」，主智能體可以用 PowerShell 腳本完成，只存草稿、絕不寄出。做法寫在 Office 自動化 Skill 中。機密分類標籤不影響以上規則。
