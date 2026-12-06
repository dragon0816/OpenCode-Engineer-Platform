---
id: settings-providers
title:
  en: "Model providers, external helpers and search"
  zh-TW: "模型供應商、外部幫手與搜尋"
tags: ["providers", "helpers", "web search", "Gateway", "模型", "幫手", "搜尋"]
applies-to: ">=1.0.48"
ui-anchors: ["ui:settings-model-controls", "ui:settings-model-status", "ui:settings-model-providers", "ui:settings-model-search"]
ui-paths: [["ui.settings","providers.title","providers.gateway"],["ui.settings","providers.title","externalHelpers.settings.title"],["web.audit"]]
---

## en

Open {{path:1}} to choose which Gateway models OEP offers. Filter the list and check its count. Enable models individually or use the bulk disable action, then choose the default with the star or selector. Reorder rows or edit notes as needed. Save and apply the changes. Check credential status and the result shown for each model when diagnosing a connection.

Use {{path:2}} to select a provider, enable its helper, sign in or recheck status. The helper settings show the available isolation, execution and strict-mode controls. Review the provider’s status before using it in a conversation.

### Gemini CLI

Personal Google sign-in for Gemini CLI has been discontinued. Sign in to [Google AI Studio](https://aistudio.google.com/apikey), open **API keys**, choose **Create API key**, and select or create a project when prompted. Copy the key. In {{path:2}}, open **Gemini CLI → Manage sign-in**, paste the key into **Gemini API key**, and select **Save key**. The card shows **Using Gemini API key**. To rotate it, paste the new key and select **Replace key**.

OEP saves the key in Windows Credential Manager. It uses the saved key first, then the Windows environment value from `GEMINI_API_KEY` or `GOOGLE_API_KEY` in that order, then Google sign-in. **Remove key** deletes the saved key and the card shows the available fallback. The status check does not make a model request.

In the provider’s search settings, choose the Gateway search option and local search fallback as needed. Test search there and open **{{path:3}}** to inspect recorded lookups.

## zh-TW

在 {{path:1}} 選擇 OEP 提供的 Gateway 模型。可篩選清單並查看筆數。逐列啟用模型，或使用全部停用，再用星號或選單指定預設。視需要調整順序或備註，然後儲存並套用。排查連線時查看憑證狀態與各模型的檢查結果。

在 {{path:2}} 選擇供應商、啟用幫手、登入或重新檢查狀態。幫手設定顯示可用的隔離、執行及嚴格模式控制。開始對話前可先確認該供應商的狀態。

### Gemini CLI

Gemini CLI 已停止支援個人 Google 帳號登入。請登入 [Google AI Studio](https://aistudio.google.com/apikey)，在 **API 金鑰** 頁面選擇 **建立 API 金鑰**，並依提示選擇或建立專案。複製金鑰後，在 {{path:2}} 開啟 **Gemini CLI → 管理登入**，貼到 **Gemini API 金鑰** 欄位，再選擇 **儲存金鑰**。卡片會顯示 **使用 Gemini API 金鑰**。需要輪替時，貼上新金鑰並選擇 **更換金鑰**。

OEP 將金鑰存於 Windows 認證管理員。使用順序為儲存的金鑰、Windows 環境變數 `GEMINI_API_KEY`、`GOOGLE_API_KEY`，最後是 Google 帳號登入。選擇 **移除金鑰** 後，已儲存的金鑰會被刪除，卡片會顯示可用的備援方式。狀態檢查不會呼叫模型。

在供應商的搜尋設定依需求選擇 Gateway 搜尋與本機搜尋備援。可在此測試搜尋，也可開啟 **{{path:3}}** 查看查詢紀錄。
