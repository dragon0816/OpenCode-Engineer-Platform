---
id: settings-integrations
title:
  en: "Settings → Integrations and Atlas"
  zh-TW: "設定 → 整合與 Atlas"
tags: ["Atlas", "integrations", "整合", "知識庫設定"]
applies-to: ">=1.0.48"
ui-anchors: ["ui:settings-integration", "ui:settings-integration-advanced", "ui:settings-integration-status"]
ui-paths: [["ui.settings","ui.integrations"],["ui.enable-knowledge-base-queries-in-new-sessions"],["ui.atlas-url-optional"],["ui.save-knowledge-base-settings"],["ui.open-atlas"],["ui.integrations","ui.advanced","ui.integration-details"]]
---

## en

Use {{path:1}} to manage the built-in Knowledge Base query tool for new sessions, set an optional Atlas shortcut, and check integration status.

Select or clear **{{path:2}}**, then choose **{{path:4}}**. Check the save message. The status rows show whether the Knowledge Base, Telegram assistant bot, and Telegram Knowledge Base bot are configured.

In OEP, Atlas is an external site you can open from this page. It appears under Integrations because OEP can remember its address and open it for you. Enter the HTTPS address in **{{path:3}}**, choose **{{path:4}}**, and then choose **{{path:5}}** and confirm to open it in a new tab. Leave the field blank if you do not need the shortcut. The Atlas shortcut, Knowledge Base queries and Telegram status are separate controls.

Open {{path:6}} for Telegram integration status and the integration notes. OEP uses local pairing. Organization sign-in, bridging and credential trust depend on organization services. SSH decisions need a dedicated service, and shared databases and asset subscriptions need organization services and permissions. Those SSH and shared-data integrations are unavailable. External operators maintain the model gateway and its credentials.

## zh-TW

在 {{path:1}} 管理新會話的內建知識庫查詢工具、設定選用的 Atlas 捷徑，以及查看整合狀態。

勾選或取消 **{{path:2}}**，再按 **{{path:4}}** 並查看儲存結果。狀態列分別顯示知識庫、Telegram 助理機器人及 Telegram 知識庫機器人是否已設定。

在 OEP 裡，Atlas 是可從這一頁開啟的外部網站。它放在「整合」，是因為 OEP 可以記住它的網址，讓你直接開啟。在 **{{path:3}}** 輸入 HTTPS 網址，按 **{{path:4}}**，再按 **{{path:5}}** 並確認，就會在新分頁開啟。不需要捷徑時可以留白。Atlas 捷徑、知識庫查詢和 Telegram 狀態各有獨立用途。

展開 {{path:6}} 看 Telegram 整合狀態及整合說明。OEP 使用本機配對。組織登入、橋接及憑證信任仰賴組織服務。SSH 決策需要專用服務，共用資料庫與資產訂閱需要組織服務及權限，這些 SSH 與共用資料整合目前無法使用。模型閘道及其憑證由外部營運人員維護。
