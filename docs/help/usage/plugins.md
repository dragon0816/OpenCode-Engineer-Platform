---
id: plugins
title:
  en: "Install and use OEP plugins"
  zh-TW: "安裝與使用 OEP 外掛"
tags: ["plugin","install plugin","capabilities","Knowledge Dashboard","外掛","插件","知識庫儀表板","安裝","用途"]
applies-to: ">=1.0.44"
ui-anchors: ["ui:capabilities-plugins"]
ui-paths: [["plugins.capabilities","capabilities.plugins","plugins.install-file"],["plugins.install"],["ui.main-features","plugins.nav-title"],["plugins.mailbox"]]
---

## en

An OEP plugin is a package with a manifest and declared capabilities. It can add pages, workers and events. The OEP plugin host verifies the package and applies its approved permissions. An MCP server supplies callable tools to an assistant.
Open **{{path:1}}** and choose the trusted `.oepplugin` file, or drop the file onto the Plugins tab. Review the publisher, version, compatibility, permissions, events and digest, then choose **{{path:2}}**. Check the installed list for its status. Open its pages under **{{path:3}}**. Manage updates or disable it on the same Capabilities tab.
Example: The Knowledge Dashboard plugin exposes pages for viewing connected knowledge and running its declared operations. Follow the page instructions to configure a knowledge source, then inspect results and review any requested action in **{{path:4}}**.

## zh-TW

OEP 外掛是具有資訊清單與宣告能力的套件，可新增頁面、工作程序及事件。OEP 的外掛主機驗證套件並套用核准的權限。MCP 伺服器則提供智能體可呼叫的工具。
前往「{{path:1}}」選擇可信的 `.oepplugin`，也可將檔案拖放到外掛頁籤。確認發行者、版本、相容性、權限、事件與檔案指紋，再按「{{path:2}}」。從已安裝清單查看狀態，再到「{{path:3}}」開啟外掛頁面。更新或停用可回能力的同一分頁處理。
例如知識庫儀表板外掛可查看已連接的知識並執行其宣告操作。依頁面指示設定知識來源，再查看結果，並在「{{path:4}}」審閱需要確認的操作。
