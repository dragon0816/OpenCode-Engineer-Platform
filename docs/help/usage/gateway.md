---
id: gateway
title:
  en: "Configure and check the Gateway and model list"
  zh-TW: "設定 Gateway 並檢查模型清單"
tags: ["gateway","LLM provider","model list","sign in and start","refresh","recheck","模型提供者","內建","重新整理","重新檢查"]
applies-to: ">=1.0.44"
ui-anchors: ["ui:settings-model-gateway"]
ui-paths: [["ui.settings","providers.title","providers.gateway"],["llmGateway.title","llmGateway.sign-in"],["llmGateway.refresh"],["llmGateway.start"],["model.refresh"],["providers.recheck"],["gateway.edit-connection"],["ui.settings","providers.title"],["ui.chat","ui.model"],["ui.settings","ui.about","doctor.title"]]
---

## en

Open **{{path:1}}**. For a configured built-in Gateway, use **{{path:2}}** when sign-in is pending. Windows managed sign-in needs the organization network or VPN. Use **{{path:3}}** for an expired sign-in and **{{path:4}}** if an already configured Gateway is stopped. Wait for it to serve.
For a separately provided Gateway, use **{{path:7}}** and enter the address and credentials provided by your administrator in the settings form. Test and save the connection. Back on the provider page, use **{{path:5}}** to fetch the catalog, select enabled models and the default, then **{{path:6}}** to verify providers.

### Using OEP without the Gateway

You can open OEP and use Settings, project folders, Doctor and bundled help while the Gateway is stopped or before you configure it. On **{{path:8}}**, enable an external helper and sign in with its provider account. The Gateway connection form is available from **{{path:1}}**.

When the conversation uses an unavailable Gateway, the composer offers to switch to an enabled, signed-in helper. If none is ready, the same action opens the providers page. You can also choose a helper under **{{path:9}}**, including before sending the first message in Main. Save future defaults in Assistant settings.

Open **{{path:10}}** to check Gateway, helper and settings status. Ask your helper about OEP setup or troubleshooting to use the public help it receives. Codex, Claude Code and Cursor can query OEP status. Gemini and Antigravity receive a status snapshot with troubleshooting questions.

## zh-TW

打開「{{path:1}}」。在已設定的內建 Gateway，尚未登入時用「{{path:2}}」。受管理的 Windows 登入需連上組織網路或 VPN。登入過期時用「{{path:3}}」，已設定但已停止時按「{{path:4}}」，等待 Gateway 運作。
使用另外提供的 Gateway 時，按「{{path:7}}」，在設定填入管理員提供的連線資訊及憑證，測試後儲存。回提供者頁面按「{{path:5}}」取得最新目錄，選擇啟用及預設的模型，再用「{{path:6}}」檢查提供者。

### 沒有 Gateway 時使用 OEP

Gateway 停止或尚未設定時，仍可開啟 OEP，使用設定、專案資料夾、Doctor 和內建說明。到「{{path:8}}」啟用外部幫手，再用該提供者的帳號登入。需要設定 Gateway 時，可從「{{path:1}}」開啟連線表單。

如果目前對話使用的 Gateway 無法連線，輸入區會提供按鈕，將對話切換為已啟用且登入的外部幫手。若目前沒有可用的幫手，按鈕會開啟模型提供者。也可以從「{{path:9}}」選擇幫手，包含尚未送出第一則訊息的 Main 對話。日後新對話的預設值可從助理設定儲存。

到「{{path:10}}」查看 Gateway、外部幫手及設定的狀態。也可向幫手詢問 OEP 的設定或故障排除，使用它取得的公開說明。Codex、Claude Code 和 Cursor 可以查詢 OEP 即時狀態。向 Gemini 或 Antigravity 詢問故障排除時，OEP 會提供當時的狀態摘要。
