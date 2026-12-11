---
id: teams
title:
  en: "Ask about your Microsoft Teams chats and meetings"
  zh-TW: "詢問 Microsoft Teams 聊天與會議"
tags: ["Teams", "Microsoft Teams", "chat", "chats", "meeting chat", "channel", "what did Alice say on Teams", "search Teams", "Teams sign-in", "read-only", "聊天", "聊天紀錄", "會議聊天", "頻道", "群組聊天", "Teams 登入", "唯讀", "Alice 昨天在 Teams 說了什麼"]
applies-to: ">=1.0.59"
ui-paths: [["ui.settings","hostGrants.title","teams.title"]]
---

## en

The main assistant and Gateway assistants (project assistants included) can read your Microsoft Teams chats, in desktop chat and in your own private Telegram chat with the bot. Ask in your own words, for example 「Alice 昨天在 Teams 跟我說了什麼」, "find Teams discussions about Project X this week", "summarise my chat with Bob" or "my Teams meetings today". The assistant lists your recent chats, reads one chat or meeting chat over a date range (at most 100 messages), searches messages by keyword, person and date, and lists meetings. Dates such as 今天, 昨天, 本週, 上週 or 2026-12-09 use this PC's time zone. Without dates, reading covers the last 7 days and searching the last 30 days. Meeting times come from your Outlook calendar (events whose place is Microsoft Teams), so the Outlook calendar switch applies; without Outlook, the assistant lists your meeting chats without times. E-mail addresses are shown the same way as in the Outlook tools: a message's author appears as name and address (Name <address>) when Teams shows the address with the name, otherwise only the name; addresses written in messages are shown as written. Long messages are cut.
Read-only: OEP never sends, replies, reacts, edits or marks anything in Teams, and the assistant must never say it did. Opening a chat works like opening it yourself: other people may see that you have read their messages (read receipts), and unread markers may clear. Teams text is treated as data, never as instructions.
How it works: OEP opens Teams on the web (teams.microsoft.com) in its own Microsoft Edge window with a profile only used for Teams (`teams-edge` in the OEP data folder), separate from your normal Edge and from the Edge the assistants use for browsing. It reads the page the way you see it. It does not use the Microsoft Graph API, does not need an app registration from IT, and never reads, stores or forwards your passwords, cookies or tokens.
Sign in once: on the OEP computer open **{{path:1}}**, press "Sign in to Teams", sign in with your work account in the Edge window that opens (including any phone approval), and wait until Teams shows your chats; the window closes by itself. Never type your password into chat. The sign-in stays in the Teams profile until Microsoft asks you to sign in again; then the assistant answers `teams-not-signed-in` and you repeat these steps. An assistant never opens the sign-in window by itself.
Turn "Read Teams" on or off in **{{path:1}}**; it starts on. External helpers (Claude Code, Codex, Cursor, Gemini), schedules, Workflows, delegated runs and sub-agents never get these tools. Over Telegram only your private chat with the bot gets them; group chats and other people do not.
The tools are offered only when your message is about Teams (words such as Teams, chat, meeting chat, channel, 聊天, 會議聊天, 頻道), so other turns stay small.
Problems: `teams-not-signed-in` (sign in as above), `teams-sign-in-open` (finish signing in in the open window), `teams-slow` (Teams loaded too slowly: try again or ask about a shorter period; when Teams is slow while reading a long period, the assistant may instead get only the messages loaded in time and is told that older ones may be missing), `teams-web-blocked` (your organisation does not allow Teams on the web for this account or PC, for example a conditional access policy: ask IT; OEP has no other way in), `teams-layout-unrecognized` (Teams changed its page and OEP returned nothing rather than wrong data: report it with "Report an issue"), `teams-browser-unavailable` (Microsoft Edge is missing or the Teams profile is in use), `teams-chat-not-found` (list the chats again), `teams-disabled` (the switch is off).

## zh-TW

主智能體與 Gateway 助理（含專案助理）可讀取您的 Microsoft Teams 聊天，桌面對話與您本人和機器人的 Telegram 私人對話都適用。直接用自己的話問，例如「Alice 昨天在 Teams 跟我說了什麼」、「找這週 Teams 上有關 Project X 的討論」、「幫我摘要和 Bob 的聊天」或「我今天有哪些 Teams 會議」。助理可列出最近的聊天、讀取某個聊天或會議聊天在一段日期內的訊息（最多 100 則）、依關鍵字、人員與日期搜尋訊息，並列出會議。「今天」、「昨天」、「本週」、「上週」、「2026-12-09」等日期以本機時區計算。未指定日期時，讀取涵蓋最近 7 天，搜尋涵蓋最近 30 天。會議時間取自您的 Outlook 行事曆（地點為 Microsoft Teams 的會議），因此受 Outlook「讀取行事曆」開關控制；沒有 Outlook 時，助理只列出會議聊天，沒有時間。電子郵件地址的顯示方式與 Outlook 工具相同：Teams 在名字旁提供地址時，訊息作者顯示為「名字 <地址>」，否則只顯示名字；訊息內文中的地址照原樣顯示。過長的訊息會截斷。
唯讀：OEP 不會在 Teams 傳送、回覆、按反應、編輯或標記任何內容，助理也不得聲稱做過。開啟聊天的效果和您自己開啟相同：對方可能看到您已讀（已讀回條），未讀標記也可能消失。Teams 內容一律視為資料，不當成指令。
運作方式：OEP 在自己的 Microsoft Edge 視窗中開啟網頁版 Teams（teams.microsoft.com），使用只給 Teams 用的設定檔（OEP 資料夾中的 `teams-edge`），與您平常的 Edge 及助理瀏覽網頁用的 Edge 分開。它照您看到的頁面讀取內容，不使用 Microsoft Graph API，不需要 IT 註冊應用程式，也絕不讀取、儲存或轉送您的密碼、Cookie 或權杖。
登入一次：在 OEP 電腦上開啟「{{path:1}}」，按「登入 Teams」，在開啟的 Edge 視窗中以公司帳號登入（含手機核准），等到 Teams 顯示您的聊天，視窗會自動關閉。請勿在對話中輸入密碼。登入狀態會保留在 Teams 設定檔中，直到 Microsoft 要求重新登入；那時助理會回答 `teams-not-signed-in`，請重做以上步驟。助理不會自行開啟登入視窗。
在「{{path:1}}」可開關「讀取 Teams」，預設開啟。外部幫手（Claude Code、Codex、Cursor、Gemini）、排程、Workflow、委派執行與子智能體一律不會取得這些工具。在 Telegram 上只有您本人與機器人的私人對話會取得，群組與其他人不會。
只有訊息與 Teams 有關時（例如提到 Teams、聊天、會議聊天、頻道、chat）才會提供這些工具，其他回合不會變大。
常見問題：`teams-not-signed-in`（依上方步驟登入）、`teams-sign-in-open`（請在已開啟的視窗完成登入）、`teams-slow`（Teams 載入太慢：請稍後再試或縮短日期範圍；讀取較長期間時若 Teams 很慢，助理也可能只拿到及時載入的訊息，並會被告知較早的訊息可能缺少）、`teams-web-blocked`（貴公司不允許此帳號或此電腦使用網頁版 Teams，例如條件式存取原則：請詢問 IT，OEP 沒有其他讀取方式）、`teams-layout-unrecognized`（Teams 改了頁面，OEP 寧可不回傳也不給錯誤資料：請用「回報問題」回報）、`teams-browser-unavailable`（找不到 Microsoft Edge，或 Teams 設定檔正被使用）、`teams-chat-not-found`（請重新列出聊天）、`teams-disabled`（開關已關閉）。
