---
id: architecture
title:
  en: "How the OEP desktop app works"
  zh-TW: "OEP 桌面應用程式的運作方式"
tags: ["architecture","adapter","OpenCode","gateway","writer lock","application host","plugin host","data locations","架構","資料夾位置","應用程式主機","外掛主機"]
applies-to: ">=1.0.44"
ui-paths: []
---

## en

The Electron desktop app opens the local web workbench. The Node adapter owns assistant and project settings, conversations, tools and permissions. It uses OpenCode to run Gateway-model turns. The built-in Python Gateway can connect to configured model services. Claude Code, Codex and Cursor Agent run as separate CLI helpers with their own sign-ins. In project chat they work on a copy of the bound project folder, subject to file exclusions and size limits.
OEP coordinates access to each project folder with a writer lock shared by terminal jobs, assistant commands and write or apply operations. Applications run through the OEP host with manifest-declared permissions and event handling.
On a standard Windows desktop installation, program files are under `%LOCALAPPDATA%\Programs\OEP`, user settings and conversation data under `%LOCALAPPDATA%\OEP`, and the built-in Gateway has its own `%LOCALAPPDATA%\oep-gateway` directory. An isolated instance can set `OEP_DATA_DIR` to an absolute data folder. A bound project stays in its chosen directory.

## zh-TW

Electron 桌面程式開啟本機網頁工作台。Node adapter 管理智能體、專案、對話、工具及授權，並透過 OpenCode 執行 Gateway 模型的回合。內建 Python Gateway 連到設定的模型服務。Claude Code、Codex 和 Cursor Agent 是使用各自帳號的外部 CLI。在專案對話中，外部幫手會使用綁定專案資料夾的副本，副本受檔案排除規則及大小限制約束。
每個專案資料夾的寫入鎖協調終端機工作、智能體指令與套用變更。應用程式主機按照資訊清單管理權限與事件。
標準 Windows 桌面安裝的程式在 `%LOCALAPPDATA%\Programs\OEP`，設定與對話在 `%LOCALAPPDATA%\OEP`，內建 Gateway 使用自己的 `%LOCALAPPDATA%\oep-gateway`。隔離測試可設定 `OEP_DATA_DIR` 為絕對路徑。專案檔案留在綁定的資料夾。
