---
id: chat-cards
title:
  en: "Read code, run commands and see files as cards in a conversation"
  zh-TW: "在對話中以卡片檢視程式碼、執行指令與預覽檔案"
tags: ["code card", "terminal card", "PowerShell", "run command", "syntax highlighting", "image preview", "PDF preview", "tool call", "Workflow", "程式碼卡片", "終端機卡片", "執行指令", "語法標示", "圖片預覽", "PDF 預覽", "工具呼叫"]
applies-to: ">=1.0.60"
ui-paths: [["chat.command-execute"], ["chat.command-stop"], ["chat.code-download"]]
---

## en

A conversation shows some parts of a reply as cards.

- **Your messages** are cards of their own, on the right, with the same actions as before.
- **Code** in Markdown, HTML, YAML, Python, JavaScript, TypeScript or JSON is a code card: syntax colors, line numbers, the file name when the reply names one, Copy and {{path:3}}. A block of more than 30 lines starts collapsed; choose "Expand all" to read the rest. Long lines scroll sideways instead of wrapping. HTML is shown as code and never runs.
- **Commands** in PowerShell, cmd or bash are terminal cards. {{path:1}} runs a PowerShell block (or a one-line cmd block) on this PC as you, without another question: your click is the go-ahead. It runs in the project folder in a project conversation and in the conversation's own work folder otherwise, the same folders as in the help topic "Let an assistant run commands on this PC". The output appears in the card with the exit code, and {{path:2}} ends a command that is still running. The rules of assistant commands still apply: administrator commands, `Invoke-Expression`, encoded PowerShell and download-and-run are refused, and the card says so. A command stops after at most 75 seconds.
- When the reply read outside content to answer (a web page, mail, Teams, a file, knowledge or Marketplace content, or a helper's reply), the card shows a yellow note: "This command comes from a reply that read external content. Check it before running." Read the command before you run it; Run still asks nothing more.
- A bash block has no Run button, because OEP runs PowerShell. Copy it into Git Bash, or use "Run in terminal" in a project conversation.
- Run is not offered in read-only conversations, in a conversation an agent task, plugin event or scheduled run opened, in delegated work, or over Telegram.
- **Images and PDFs** you attach show as thumbnails under the message you sent with them, and files a helper produced show under its reply. Select an image to see it larger, or a PDF to open it in the preview panel.
- **Tool calls** are one short line each (tool, status, time); select the line to see the input and output. A Workflow keeps its full card.

## zh-TW

對話中，回覆的部分內容會以卡片顯示。

- **您的訊息**是獨立的卡片，靠右顯示，操作與以前相同。
- **程式碼**為 Markdown、HTML、YAML、Python、JavaScript、TypeScript 或 JSON 時顯示為程式碼卡片：語法上色、行號、回覆有寫檔名時顯示檔名，以及「複製」和「{{path:3}}」。超過 30 行的程式碼先收合，按「展開全部」看完整內容。過長的行左右捲動，不會換行。HTML 只顯示原始碼，不會執行。
- **指令**為 PowerShell、cmd 或 bash 時顯示為終端機卡片。「{{path:1}}」會以您的身分在本機執行 PowerShell 程式碼區塊（或單行的 cmd），不會再詢問一次：您按下按鈕就是同意。專案對話在專案資料夾中執行，其他對話在該對話自己的工作資料夾中執行，與說明主題「讓助理在本機執行指令」相同。輸出和結束代碼顯示在卡片中，指令還在執行時可按「{{path:2}}」結束。助理指令的規則照樣適用：系統管理員權限的指令、`Invoke-Expression`、編碼的 PowerShell 以及下載後直接執行會被拒絕，卡片會說明原因。每個指令最多執行 75 秒。
- 回覆是讀取外部內容後寫出的（網頁、郵件、Teams、檔案、知識庫或 Marketplace 內容，或幫手的回覆）時，卡片會顯示黃色提醒：「這段指令出自讀取外部內容的回覆，執行前請確認內容」。執行前請先看過指令內容；「執行」仍不會再詢問。
- bash 程式碼區塊沒有「執行」按鈕，因為 OEP 執行的是 PowerShell。請複製到 Git Bash，或在專案對話中使用「在終端機執行」。
- 唯讀對話、智能體任務、外掛事件或排程執行開啟的對話、交辦的工作以及 Telegram 都沒有「執行」。
- **您附加的圖片和 PDF** 以縮圖顯示在您一併送出的訊息下方，幫手產生的檔案則顯示在它的回覆下方。選擇圖片可放大檢視，選擇 PDF 會在預覽面板中開啟。
- **工具呼叫**每個只佔一行（工具、狀態、時間），選擇該行可看輸入和輸出。Workflow 仍顯示完整的卡片。
