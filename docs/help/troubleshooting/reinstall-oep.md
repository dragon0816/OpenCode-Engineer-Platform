---
id: reinstall-oep
title:
  en: "Reinstall OEP when the shortcut does not open it"
  zh-TW: "捷徑打不開 OEP 時重新安裝"
tags: ["reinstall","install","setup","shortcut","desktop shortcut","administrator","run as administrator","already installed","重新安裝","安裝","捷徑","桌面捷徑","系統管理員","以系統管理員身分執行","已安裝","打不開"]
applies-to: ">=1.0.65"
ui-paths: []
---

## en

OEP installs for your own Windows account and needs no administrator rights. Double-click the installer to run it. Do not use **Run as administrator**. If setup is started that way anyway, it warns you first, and **Cancel** is the default. Programs that setup starts while elevated keep running elevated. If the administrator is a different account, OEP is installed in that account's profile, so it does not open for you.

To reinstall after the shortcut stops working:

1. Close OEP: right-click its icon in the notification area and choose to stop the service and quit.
2. Run the same installer again by double-clicking it. You do not need to delete any folder first.
3. Setup checks the version folder that the installation record (`current.json`) names. If that folder is missing or fails verification, setup installs it again as a first installation. It also recreates the Start menu shortcut and, when the option is selected, the desktop shortcut. The setup log records this as `current.json names <version> but its folder is missing; reinstalling`.

Your data and settings in `%LOCALAPPDATA%\OEP` are never changed by a reinstall. When the version folder is intact, setup still reports that OEP is already installed. To replace altered program files of the same version, run the installer with `/REPAIR`.

## zh-TW

OEP 安裝在你自己的 Windows 帳號下，不需要系統管理員權限。請直接雙擊安裝檔執行，不要使用「以系統管理員身分執行」。若仍以系統管理員身分啟動，安裝程式會先提出警告，預設按鈕是「取消」。以系統管理員身分安裝時，安裝程式啟動的程式也會以系統管理員權限持續執行。如果系統管理員是另一個帳號，OEP 會裝在那個帳號的設定檔中，你自己的帳號就打不開。

捷徑打不開 OEP 時，請依下列步驟重新安裝：

1. 關閉 OEP：在通知區域的 OEP 圖示上按右鍵，選擇停止服務並結束。
2. 直接雙擊同一個安裝檔重新執行，不需要先刪除任何資料夾。
3. 安裝程式會檢查安裝紀錄（`current.json`）所指的版本資料夾。若資料夾不見或驗證失敗，就視為首次安裝重新安裝，並重新建立開始功能表捷徑；勾選桌面捷徑選項時，也會建立桌面捷徑。安裝紀錄會寫 `current.json names <版本> but its folder is missing; reinstalling`。

重新安裝不會更動 `%LOCALAPPDATA%\OEP` 中的資料與設定。版本資料夾完整時，安裝程式仍會顯示「已安裝相同版本」。若同版本的程式檔被改動，可用 `/REPAIR` 參數執行安裝檔來修復。
