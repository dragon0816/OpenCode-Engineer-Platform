---
id: applications
title:
  en: "Install and use OEP Applications"
  zh-TW: "安裝與使用 OEP 應用程式"
tags: ["application","applications","install application","capabilities","Knowledge Dashboard","應用程式","安裝應用程式","知識庫儀表板","安裝","用途","plugin","install plugin","外掛","插件"]
applies-to: ">=1.0.55"
ui-anchors: ["ui:capabilities-plugins"]
ui-paths: [["applications.capabilities","capabilities.applications","applications.install-file"],["applications.install"],["ui.main-features","applications.nav-title"],["applications.mailbox"]]
---

## en

An OEP Application is a package with a manifest and declared capabilities. It can add pages, workers and events. What OEP used to call a plugin is now called an Application; installed ones keep working. OEP verifies the package and applies its approved permissions. An MCP server supplies callable tools to an assistant.
Open **{{path:1}}** and choose the trusted `.oepapp` file (the older `.oepplugin` file also works), or drop the file onto the Applications tab. Review the publisher, version, compatibility, permissions, events and digest, then choose **{{path:2}}**. Check the installed list for its status. Open its pages under **{{path:3}}**. Manage updates or disable it on the same Capabilities tab.
Example: The Knowledge Dashboard Application exposes pages for viewing connected knowledge and running its declared operations. Follow the page instructions to configure a knowledge source, then inspect results and review any requested action in **{{path:4}}**.

BI Knowledge is marked **Legacy** in the Applications list and navigation. It is no longer offered for new installs; installed copies keep working, and `plugins/BI-Knowledge.oepapp` in the release can still be installed by file. Build new knowledge bases with Knowledge Base (multi-source).

## zh-TW

OEP 應用程式是具有資訊清單與宣告能力的套件，可新增頁面、工作程序及事件。原本的「外掛」已改名為「應用程式」，已安裝的會照常運作。OEP 驗證套件並套用核准的權限。MCP 伺服器則提供智能體可呼叫的工具。
前往「{{path:1}}」選擇可信的 `.oepapp`（舊的 `.oepplugin` 也可以），也可將檔案拖放到應用程式頁籤。確認發行者、版本、相容性、權限、事件與檔案指紋，再按「{{path:2}}」。從已安裝清單查看狀態，再到「{{path:3}}」開啟應用程式頁面。更新或停用可回能力的同一分頁處理。
例如知識庫儀表板應用程式可查看已連接的知識並執行其宣告操作。依頁面指示設定知識來源，再查看結果，並在「{{path:4}}」審閱需要確認的操作。

BI 知識庫在應用程式清單與左欄會標示 **舊版**。新安裝不再提供；已安裝的照常運作，仍可從發行檔中的 `plugins/BI-Knowledge.oepapp` 以檔案安裝。新的知識庫請用「知識庫（多來源）」建立。
