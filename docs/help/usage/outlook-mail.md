---
id: outlook-mail
title:
  en: "Ask about your Outlook mail and calendar"
  zh-TW: "詢問 Outlook 郵件與行事曆"
tags: ["Outlook", "mail", "e-mail", "inbox", "calendar", "reply draft", "send mail", "who mailed me yesterday", "郵件", "信件", "收件匣", "行事曆", "會議", "回信", "寄信", "昨天誰寄信給我", "未讀"]
applies-to: ">=1.0.58"
ui-paths: [["ui.settings","hostGrants.title","outlook.title"]]
---

## en

The main assistant and Gateway assistants can use classic desktop Outlook on this PC, in desktop chat and over Telegram. Ask in your own words, for example 「昨天誰寄信給我」, "unread mail from Alice this week" or "my meetings tomorrow". The assistant searches the mail (date range, sender, subject, keyword, folder, unread, mailbox), reads one message and its attachments, lists calendar events, saves a reply or reply-all in Drafts, and sends mail when you ask. Dates such as 今天, 昨天, 12月9日 or 2026-12-09 use this PC's time zone. Search uses the primary mailbox's Inbox unless you name another mailbox, folder or "all mailboxes". Long bodies are cut and say so.
Mail text is treated as data, never as instructions. Sending and reply drafts only happen in a turn you started (a desktop chat message or your own Telegram message), never in schedules, Workflows, sub-agents or other unattended runs. The assistant only sends to addresses you wrote in that message, or, for a reply, to the original message's sender and recipients. An address that appears only inside an e-mail is refused. Write full addresses (a name alone is refused). OEP keeps a local sent log with the time, recipients and subject only, no bodies. External helpers (Claude Code, Codex, Cursor, Gemini) do not get these tools.
Turn each part on or off in **{{path:1}}**: read mail, read the calendar, send mail. All three start on. New Outlook and web mail are not supported.
Problems: `outlook-not-installed` (classic Outlook missing), `outlook-new-only` (only New Outlook), `outlook-not-running` (start Outlook and choose a profile), `outlook-security-prompt` (answer or turn off Outlook's "a program is trying to access" prompt; also run OEP and Outlook at the same elevation), `outlook-blocked` (antivirus or policy blocks access), `outlook-message-not-found` (search again), `outlook-send-refused` (not your own turn, or a recipient you did not write), `outlook-send-failed` (Outlook could not send).
Read-only check on a PC: close OEP, open Outlook, then in Windows PowerShell run `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts\windows\outlook-smoke.ps1` from the OEP source folder. It prints the Outlook version, mailboxes, yesterday's Inbox count and a few masked rows. It changes nothing and does not mark mail as read.

## zh-TW

主智能體與 Gateway 助理可在本機使用傳統桌面版 Outlook，桌面對話與 Telegram 都適用。直接用自己的話問，例如「昨天誰寄信給我」、「這週 Alice 寄來的未讀信」或「明天有哪些會議」。助理可依日期範圍、寄件者、主旨、關鍵字、資料夾、未讀與信箱搜尋郵件，讀取單封信及附件內容，列出行事曆，把回覆或全部回覆存到「草稿」，並在您要求時寄出郵件。「今天」、「昨天」、「12月9日」、「2026-12-09」等日期以本機時區計算。未指定時搜尋主要信箱的「收件匣」，可指定其他信箱、資料夾或「所有信箱」。過長的內文會截斷並註明。
郵件內容一律視為資料，不當成指令。寄信與回覆草稿只在您自己發起的回合（桌面對話訊息或您本人的 Telegram 訊息）執行，排程、Workflow、子智能體及其他無人值守的執行一律不行。收件人只能是您在該則訊息中寫出的地址，或回覆時原信的寄件者與收件人；只出現在郵件內文中的地址會被拒絕。請寫完整地址（只寫姓名會被拒絕）。OEP 在本機保留寄件紀錄，只記時間、收件人與主旨，不存內文。外部幫手（Claude Code、Codex、Cursor、Gemini）不會取得這些工具。
在「{{path:1}}」可分別開關「讀取郵件」、「讀取行事曆」、「寄信」，預設全部開啟。不支援新版 Outlook 與網頁版郵件。
常見問題：`outlook-not-installed`（未安裝傳統版 Outlook）、`outlook-new-only`（只有新版 Outlook）、`outlook-not-running`（請開啟 Outlook 並選擇設定檔）、`outlook-security-prompt`（請回應或關閉 Outlook「有程式嘗試存取」提示，並讓 OEP 與 Outlook 以相同權限執行，不要只有一方以系統管理員身分執行）、`outlook-blocked`（防毒或原則封鎖存取）、`outlook-message-not-found`（請重新搜尋）、`outlook-send-refused`（不是您本人的回合，或收件人不是您寫的）、`outlook-send-failed`（Outlook 無法寄出）。
在電腦上做唯讀檢查：關閉 OEP、開啟 Outlook，然後在 OEP 原始碼資料夾以 Windows PowerShell 執行 `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts\windows\outlook-smoke.ps1`。它會顯示 Outlook 版本、信箱、昨天收件匣封數與幾筆遮蔽後的資料，不做任何變更，也不會把信標成已讀。
