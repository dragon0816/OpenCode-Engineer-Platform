---
id: assistants
title:
  en: "Create and manage assistants"
  zh-TW: "建立及管理助理"
tags: ["assistants", "specialist", "wizard", "助理", "專職"]
applies-to: ">=1.0.48"
ui-anchors: ["ui:agent-rail", "ui:agent-wizard", "ui:agent-detail", "ui:agent-review-source", "ui:settings-assistant-link", "ui:settings-assistant", "ui:settings-assistant-advanced"]
ui-paths: [["ui.settings","ui.assistant","agents.open-main"],["agents.create"],["ui.assistant-settings","agents.tab-basic"],["ui.assistant-settings","agents.tab-channel"]]
---

## en

Use the assistant list to choose a specialist for a conversation. Each row shows its avatar, name and status. Start a chat from the row, or use its menu to duplicate or delete the assistant. Restore a deleted assistant when that action is available.

Choose **{{path:2}}** when a task needs its own instructions, access, or channel. Follow the wizard through the profile and grants. To connect a Telegram bot during setup, add the bot, enter its token in the bot form, and confirm the Telegram account. Use Back and Next to check the steps, then create the assistant.

For Main, go to {{path:1}}. In {{path:3}}, edit the name, introduction or instructions and save. The Advanced section shows the unavailable delegation switch and its availability note. For a specialist, open its details from the assistant list. Use Basics, Model, Knowledge, Channels, Triggers or Capabilities to make the relevant change. In {{path:4}}, set the reply language or add a bot, and replace a configured token if needed. Save and check the result. Pending and historical review entries show the source assistant when one is recorded.

## zh-TW

從助理清單選擇專職助理進行對話。每一列會顯示頭像、名稱與狀態。可從該列開始對話，或從選單複製、刪除助理。有還原選項時可還原已刪除的助理。

工作需要獨立指示、授權或通道時，選擇 **{{path:2}}**。依精靈設定基本資料與授權。若要在建立時連接 Telegram，新增機器人，在表單輸入 token，並確認 Telegram 帳號。用上一步與下一步檢查各步驟，再建立助理。

若要編輯主助理，前往 {{path:1}}。在 {{path:3}} 編輯名稱、自我介紹或指示並儲存。「進階」顯示目前停用的委派開關與可用時程提示。專職助理可從助理清單開啟詳情，依需求切換基本、模型、知識庫、通道、觸發或能力。在 {{path:4}} 選擇回覆語言、新增機器人，或更換已設定的 token。儲存後查看狀態。待處理與歷史審核項目若有記錄來源助理，也會顯示助理名稱。
