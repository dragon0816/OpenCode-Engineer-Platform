---
id: telegram-intake
title:
  en: "Review Telegram intake and notification delivery"
  zh-TW: "查看 Telegram 收件與通知投遞"
tags: ["Telegram", "inbox", "notifications", "BI intake", "收件", "通知", "重送"]
applies-to: ">=1.0.48"
ui-anchors: ["ui:feature-jobs-inbox", "ui:feature-jobs-source", "ui:feature-jobs-delivery"]
ui-paths: [["ui.schedules-jobs","ui.more","jobs.telegram-intake"],["jobs.save-intake-settings"],["jobs.submit-for-review"],["jobs.notification-history"]]
---

## en

Open {{path:1}} to check the two bot configuration states and locate a BI intake item. Filter by status and check the matching count, then open an item. Use the advanced intake settings to select a domain, approved source or target Knowledge Base when appropriate, then choose **{{path:2}}**.

In an item’s details, check its status and expand the advanced source, target and reason fields. Download the source when you need to inspect it. If more information is needed, enter the supplementary text and choose **{{path:3}}**.

Open {{path:4}} to see bot and notification counts by status, unconfirmed deliveries and attempt counts. Use the advanced identifier and failed intake timestamp to find the affected item. When manually resending an unconfirmed notification, check the duplicate-delivery confirmation.

Which Application processes the BI bot's intake: a knowledge base built in Knowledge Base (multi-source) 1.2.9 or later is processed there, and every other knowledge base in BI Knowledge (now marked Legacy). Intake without a target goes to Knowledge Base (multi-source) when it is installed and enabled, otherwise to BI Knowledge. When neither is available, OEP saves the original and continues once one of them is installed or enabled. When both are installed, the message names the one to install or enable.

Knowledge Base (multi-source) 1.2.9 and later has the **Telegram inbox schedule** in the conversion settings, as BI Knowledge had. Choose a working knowledge base, a time and a time zone, then save. Scheduled Telegram intakes for that knowledge base are converted and ingested with its settings and arrive in Review. BI Knowledge stays at 1.9.8 and is marked Legacy: installed copies keep working, and new knowledge bases are built in Knowledge Base (multi-source).

## zh-TW

開啟 {{path:1}} 檢查兩個機器人的設定狀態及找出 BI 收件。可依狀態篩選、查看符合筆數，再開啟單筆。需要調整領域、核准來源或目標知識庫時，使用進階收件設定並按 **{{path:2}}**。

在單筆詳情查看收件狀態，並展開進階的來源、目標與原因。需要檢查原始內容時可下載來源。需要補件時輸入文字，再按 **{{path:3}}**。

開啟 {{path:4}} 查看機器人、各狀態的通知筆數、需核對的通知及嘗試次數。可用進階代號與失敗收件時間定位。手動重送需核對的通知時，請核對可能重複投遞的確認訊息。

BI 機器人的收件由哪個應用程式處理：在「知識庫（多來源）」1.2.9 以後建立的知識庫由它處理，其他知識庫由 BI 知識庫（已標示「舊版」）處理。沒有指定目標的收件，安裝並啟用「知識庫（多來源）」時交給它，否則交給 BI 知識庫。兩者都無法使用時，OEP 先保存原始資料，安裝或啟用其中一個後再繼續處理。兩個都已安裝時，訊息會寫出要安裝或啟用的是哪一個應用程式。

「知識庫（多來源）」1.2.9 以後在轉換設定中也有 **Telegram 收件排程**，與 BI 知識庫相同。選擇工作知識庫、時間與時區後儲存。排定給該知識庫的 Telegram 收件會依其設定轉換及擷取，再送到審核。BI 知識庫停在 1.9.8 並標示「舊版」：已安裝的照常運作，新的知識庫請用「知識庫（多來源）」建立。
