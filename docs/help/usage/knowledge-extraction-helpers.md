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

In the Knowledge Base Application, **Extraction method** in the extraction settings lists each external helper set up under Agents (Codex, Claude Code or Cursor) next to **Gateway extraction** and **Field-label rules**. With a helper chosen, the note beside it and a line on the extraction stage name the external service that receives the converted text, the fields and the extraction Skill; text labelled confidential is sent too. The helper's results must pass the same verbatim-quote checks. The benchmark and **Ask AI to fix** still use the Gateway model. If the helper cannot run (not installed, disabled or signed out), the stage says why when the run starts: open **Settings → External Helpers**, choose **Check status**, then run the extraction again, or switch back to **Gateway extraction**. Choose the method before converting: a run keeps the settings saved when its conversion started.

## zh-TW

在知識庫應用程式的擷取設定中，**擷取方法** 會列出在「智能體」設定的每個外部幫手（Codex、Claude Code 或 Cursor），與 **Gateway 模型擷取**、**欄位標籤規則** 並列。選擇外部幫手後，旁邊的說明與擷取階段上的一行文字會寫出接收轉換後文字、欄位與擷取技能的外部服務；標為機密的資料也會傳送。外部幫手的結果仍須通過相同的逐字引文檢查。基準測試與 **請 AI 幫我修** 仍使用 Gateway 模型。外部幫手無法執行時（未安裝、未啟用或未登入），開始執行時此階段會說明原因：請到 **設定 → 外部幫手** 按 **重新檢查狀態**，再執行擷取，或改回 **Gateway 模型擷取**。請在轉檔前選好擷取方法：每次執行會沿用轉檔開始時已儲存的設定。
