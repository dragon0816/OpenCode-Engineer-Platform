---
id: sales-interview
title:
  en: "Record customer interviews with the Sales interview assistant"
  zh-TW: "用業務訪談助手記錄客戶訪談"
tags: ["sales interview", "customer interview", "interview record", "Sales notes", "meeting notes", "end customer", "decision maker", "budget", "業務訪談", "客戶訪談", "訪談紀錄", "Sales 筆記", "終端客戶", "決策者", "預算", "新增業務訪談助手", "請業務訪談", "交給業務訪談", "Workflow 不能問問題"]
applies-to: ">=1.0.60"
ui-paths: [["agents.create","agents.template-sales-interview"]]
---

## en

The **Sales interview** assistant (業務訪談) helps a salesperson record a customer interview by chatting. Create it once: open **{{path:1}}**. OEP creates a Gateway assistant named "Sales interview" with only the `sales-interview` Skill enabled, so it does not pick another Skill by mistake. You can rename it, change its model or connect a Telegram bot to it in its Channel tab like any other assistant.
Then tell it about the interview in your own words: paste your notes or a transcript, or send bits over several messages. It fills five required fields: Application (what the customer wants to do), Budget, End customer (who the customer's customer is), Decision (who decides) and Time (when it happens). It also keeps Competitor, Customer/company, Contact and Date (the interview date, today when you give none) when you mention them.
Every reply starts with a short Have / Missing status and asks for only one or two missing fields. It never invents values: it copies your wording, currency and qualifiers. If you don't know a field, say so: it marks the field 待確認 (to be confirmed) and stops asking about it.
When all required fields are filled or 待確認, it shows the complete record and asks whether to save it. Nothing is saved until you say yes; say no to keep the draft and change it. After saving it confirms with the card's title and ID. Saved records are cards in the **Sales 筆記** knowledge vault, next to the Telegram photo notes: search them, list them in Knowledge, or ask an assistant that reads that vault.
Asking the main assistant: from 1.0.62, when you ask 主智能體 (Main) to have the Sales interview assistant do something (for example "ask Sales interview to record today's visit"), Main does not run the interview itself and does not hand it over in the background. It replies with a link that opens the Sales interview conversation, because the interview asks you follow-up questions and saves only after your yes there. Main does the same for any assistant whose "Accept work delegated by the main assistant or a project orchestrator" setting (Triggers tab) is off; an assistant that can take delegated work gets the task from Main as before.
Why not a Workflow? A Workflow is a fixed pipeline: its forms appear only when you run it on the web, and its field extraction reads OCR output from photos. A task that has to converse and ask for missing information belongs to an assistant with a Skill. For other topics, create an assistant and give it its own Skill.

## zh-TW

**業務訪談**助手用對話幫業務記錄客戶訪談。只需建立一次：開啟「{{path:1}}」，OEP 會建立名為「業務訪談」的 Gateway 助理，只啟用 `sales-interview` Skill，避免選錯 Skill。之後可以像其他助理一樣改名、換模型，或在「通道」分頁連接 Telegram 機器人。
接著用自己的話描述訪談：貼上筆記或逐字稿，或分幾則訊息陸續傳。助理會填好五個必填欄位：應用（客戶想做什麼）、預算、終端客戶（客戶的客戶是誰）、決策（誰決定）、時程（什麼時候）。您提到競爭對手、客戶／公司、聯絡人與日期（訪談日期，未提供時為今天）時也會一併記錄。
每次回覆開頭都會列出簡短的「已有／還缺」，一次只問一兩個缺少的欄位。助理不會編造任何值，會照抄您的用詞、幣別與限定語。不知道某個欄位時直接說，助理會標為「待確認」並不再追問。
必填欄位都填好或標為待確認後，助理會列出完整紀錄並問「要儲存這筆訪談紀錄嗎？」。您說「要」之前不會儲存；說「不要」會保留草稿讓您修改。儲存後助理會回覆卡片標題與 ID。紀錄存為「Sales 筆記」知識庫中的卡片，和 Telegram 照片筆記放在一起：可搜尋、在知識頁列出，或詢問能讀取該知識庫的助理。
請主智能體轉交：從 1.0.62 起，您請主智能體讓業務訪談處理某件事（例如「請業務訪談幫我記錄今天的拜訪」）時，主智能體不會自己進行訪談，也不會在背景轉交，而是回覆一個連結，點一下就會開啟業務訪談的對話；因為訪談需要追問您，並在您於該對話說「要」之後才儲存。對其他關閉「接受主智能體或專案協調者交辦的工作」（觸發分頁）的助理也一樣；可接受委派的助理則照舊由主智能體轉交工作。
為什麼不用 Workflow？Workflow 是固定流程：表單只在網頁上執行時出現，欄位擷取只讀照片的 OCR 結果。需要對話並追問缺少資訊的工作，適合用助理加 Skill。其他主題可以建立新助理並給它專屬的 Skill。
