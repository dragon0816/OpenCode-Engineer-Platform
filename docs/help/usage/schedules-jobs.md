---
id: schedules-jobs
title:
  en: "Schedule jobs and check run history"
  zh-TW: "設定排程與查看工作執行紀錄"
tags: ["schedule", "jobs", "run history", "daily", "排程", "工作", "執行紀錄"]
applies-to: ">=1.0.48"
ui-anchors: ["ui:feature-jobs-toolbar", "ui:feature-jobs-work", "ui:feature-jobs-schedule", "ui:feature-jobs-editor", "ui:feature-jobs-history"]
ui-paths: [["ui.schedules-jobs"],["ui.schedules-jobs","jobs.new-schedule"],["ui.schedules-jobs","jobs.run-history"]]
---

## en

Open {{path:1}} to monitor work. Refresh the list and check the operation status. Select a job to see its status and identifier. For an unfinished job, look in its More menu for Run now.

When work should recur daily, use {{path:2}}. Enter its name, local time and time zone. Expand advanced settings if the job needs parameters, and resolve any validation messages. Save for approval or submit the job immediately using the corresponding action. Select a schedule row to see its status and next run. Use its More menu for available actions such as edit, approve, reject, pause, resume, remove or run now.

Open {{path:3}} to see runs across schedules, or open run history from the details of a single schedule. Check the status, execution time and advanced time zone details.

The Telegram inbox has one schedule. It belongs to the Application that owns its target knowledge base (Knowledge Base (multi-source) or BI Knowledge). While that Application is enabled, only its page can change or pause the schedule; the other one shows who holds it. Disable or remove the owner to set the schedule from the other Application. Intakes already saved for a knowledge base stay with it.

## zh-TW

開啟 {{path:1}} 追蹤工作。重新整理清單並查看操作狀態。點選工作可查看狀態及工作代號。未完成的工作可在「更多」尋找「立即執行」。

工作需要每天重複時，使用 {{path:2}}。輸入名稱、當地時間與時區。需要工作參數時展開進階設定，並依驗證訊息處理欄位。依需求儲存為待核准排程，或使用立即送出工作。點選排程列可查看狀態及下次執行時間。「更多」會提供適用的編輯、核准、拒絕、暫停、恢復、移除或立即執行等動作。

使用 {{path:3}} 查看各排程的執行結果，或從單一排程的詳情開啟該排程的紀錄。檢查狀態、執行時間及進階時區資料。

Telegram 收件只有一個排程，屬於其目標知識庫所在的應用程式（「知識庫（多來源）」或 BI 知識庫）。該應用程式啟用時，只有它的頁面可以變更或暫停排程，另一個應用程式會顯示排程屬於誰。要改由另一個應用程式設定，請先停用或移除原本的應用程式。已為某個知識庫保存的收件會留在該知識庫。
