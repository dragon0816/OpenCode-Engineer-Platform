---
id: marketplace-install
title:
  en: "Find and install Marketplace items"
  zh-TW: "在市集尋找並安裝項目"
tags: ["marketplace install","install plugin","skill package","resume download","catalog","download","市集安裝","安裝市集項目","目錄","下載","安裝外掛","技能套件","續傳下載"]
applies-to: ">=1.0.44"
ui-paths: [["applications.capabilities","share.title","share.catalog","share.refresh"],["share.details"],["share.install"],["share.update"],["applications.capabilities","capabilities.skills"],["applications.capabilities","capabilities.mcp"],["agentPlugins.settings"]]
---

## en

Sign in and link the device, then open **{{path:1}}**. Search or filter by item type. Use **{{path:2}}** to check the publisher, version, requirements and permissions. Choose **{{path:3}}** or **{{path:4}}** for the compatible version. The platform must advertise support for Application and MCP installation. Review and confirm their permission dialogs if offered.
After installation, grant a Skill to the intended assistant in **{{path:5}}**. An installed Workflow may need local validation and approval. An imported MCP setup starts disabled. Open **{{path:6}}** to verify trust, provide any required credentials, enable it and grant it to the intended assistant.
A plugin or Skill package is downloaded first. A dropped download continues where it stopped, and the file is installed only if it matches the digest the Marketplace lists; otherwise nothing is installed. A plugin then shows what it contains (Skills, commands, MCP servers, hooks, settings) for you to confirm. If it needs settings, **{{path:7}}** opens right after the install; it is turned on only on the assistants you choose.

## zh-TW

登入並連結本機後，開啟「{{path:1}}」，搜尋或依類型篩選。用「{{path:2}}」核對發行者、版本、相依項目及權限。「{{path:3}}」或「{{path:4}}」會使用相容的版本。應用程式與 MCP 必須由市集提供安裝支援，溝通視窗出現時請檢查權限再確認。
Skill 裝好後，到「{{path:5}}」授權需要的智能體。工作流程可能需要在本機驗證與核准。匯入的 MCP 設定預設停用。到「{{path:6}}」核對信任、填寫必要憑證、開啟並授權。
外掛與技能套件會先下載。下載中斷時會從中斷處接著下載，檔案與市集列出的摘要值（核對檔案是否完整未被改動的指紋）相符才會安裝，不符就不安裝。外掛會先列出內容（Skill、指令、MCP 伺服器、掛鉤、設定）讓你確認。需要設定時，安裝完會直接打開「{{path:7}}」；外掛只會在你選擇的智能體上啟用。
