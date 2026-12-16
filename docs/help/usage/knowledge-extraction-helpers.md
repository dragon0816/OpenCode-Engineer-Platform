---
id: knowledge-extraction-helpers
title:
  en: "Extract knowledge with an external helper (Codex, Claude Code, Cursor)"
  zh-TW: "用外部幫手（Codex、Claude Code、Cursor）擷取知識"
tags: ["extraction method", "external helper", "Codex", "Claude Code", "Cursor", "confidential", "擷取方法", "外部幫手", "機密", "助理擷取"]
applies-to: ">=1.0.64"
ui-paths: []
---

## en

In the Knowledge Base Application, **Extraction method** in the extraction settings lists each external helper set up under Agents (Codex, Claude Code or Cursor) next to **Gateway extraction** and **Field-label rules**. With a helper chosen, the note beside it, a line on the extraction stage and a line next to **Convert** and **Run automatically** on **Data input** name the external service that receives the converted text, the fields and the extraction Skill; text labelled confidential is sent too. The helper's results must pass the same verbatim-quote checks. The benchmark and **Ask AI to fix** still use the Gateway model. Choose the method before converting: a run keeps the settings saved when its conversion started. If the helper cannot run (not installed, disabled or signed out), the stage says why when the run starts. A run whose extraction failed is not continued: open **Settings → External Helpers**, choose **Check status**, or set the method to **Gateway extraction**, then go back to **Data input** and convert the file again. If the content holds a key or token, or is larger than a helper can take, it is not sent: remove the key or split the file, or use **Gateway extraction**, and convert again. If the chosen helper is removed or archived under Agents, **Extraction method** shows it as no longer available; choose another method or helper and save.

## zh-TW

在知識庫應用程式的擷取設定中，**擷取方法** 會列出在「智能體」設定的每個外部幫手（Codex、Claude Code 或 Cursor），與 **Gateway 模型擷取**、**欄位標籤規則** 並列。選擇外部幫手後，旁邊的說明、擷取階段上的一行文字，以及 **輸入與轉檔** 中 **轉檔** 與 **自動執行** 旁的一行文字，會寫出接收轉換後文字、欄位與擷取技能的外部服務；標為機密的資料也會傳送。外部幫手的結果仍須通過相同的逐字引文檢查。基準測試與 **請 AI 幫我修** 仍使用 Gateway 模型。請在轉檔前選好擷取方法：每次執行會沿用轉檔開始時已儲存的設定。外部幫手無法執行時（未安裝、未啟用或未登入），開始執行時此階段會說明原因。擷取失敗的執行無法接續：請到 **設定 → 外部幫手** 按 **重新檢查狀態**，或把擷取方法改為 **Gateway 模型擷取**，然後回到 **輸入與轉檔** 重新轉檔。內容含有金鑰或權杖，或超過外部幫手可接收的大小時，不會傳送：請移除金鑰或拆分檔案，或改用 **Gateway 模型擷取**，再重新轉檔。選定的外部幫手在「智能體」被移除或封存時，**擷取方法** 會顯示它已無法使用；請改選其他擷取方法或外部幫手並儲存。
