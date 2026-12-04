---
id: diagnose-oep
title:
  en: "Diagnose OEP errors and recover a message"
  zh-TW: "診斷 OEP 錯誤與還原未送出的訊息"
tags: ["diagnosis","check failed","gateway stopped","no_kerberos_ticket","terminal-timeout","project-file-busy","project-file-denied","antivirus","診斷","故障","無法通過檢查","憑證未設定","尚未登入","無法使用","未送出","沒反應"]
applies-to: ">=1.0.44"
ui-paths: [["ui.settings","providers.title","providers.gateway"],["llmGateway.sign-in"],["providers.recheck"],["chat.message-not-sent","routed.restore-to-draft"],["doctor.title"]]
---

## en

Ask the assistant to check live OEP status when it can respond. Open **{{path:5}}** for the full observations or problem report. Use **{{path:1}}** for Gateway settings.
| Code or label | Meaning and recovery |
| --- | --- |
| `no_kerberos_ticket` | Windows has no organization-domain sign-in ticket. Connect to the organization network or VPN, lock with Win+L, sign in to Windows again and select **{{path:2}}**. |
| `token-missing` / `token-expired`, Credentials not configured / sign-in pending | Set the Gateway connection or renew sign-in. If stopped, start the built-in Gateway and wait for it to serve. |
| `check-failed` / Unable to pass check | Configured provider or default model failed a probe. Check credentials and connectivity, refresh the model list and use **{{path:3}}**. |
| `terminal-timeout` | OEP stopped a command that exceeded its limit. Inspect its output and split a long command into shorter steps. |
| `project-file-busy` / `project-file-denied` | The file is changing, locked or access was denied. Wait for the writer, retry, and check read permission if the denial persists. |
| Job helper fallback / suspected security block | OEP can use PowerShell when the Windows Job helper cannot start. A fallback alone does not identify antivirus. Check security history with your administrator if the operating system reported a block. |
| `turn-not-sent` / `turn-stopped-not-sent` | OpenCode did not receive the message. Use **{{path:4}}**, check the recovered text and send it again. If still unconfirmed, wait for OEP to reconcile before sending a duplicate. |

## zh-TW

智能體仍能回覆時，請它檢查 OEP 即時狀態。從「{{path:5}}」可查看觀察結果或製作問題回報包。Gateway 設定在「{{path:1}}」。
| 代碼或畫面文字 | 含義與處理方式 |
| --- | --- |
| `no_kerberos_ticket` | Windows 缺少組織網域登入票證。連上組織網路或 VPN，按 Win+L 鎖定後重新登入 Windows，再按「{{path:2}}」。 |
| `token-missing`／`token-expired`，憑證未設定／尚未登入 | 設定 Gateway 連線或重新取得登入憑證。內建 Gateway 若已停止，啟動後等待運作。 |
| `check-failed`／無法通過檢查 | 設定的提供者或預設模型檢查失敗。確認憑證與連線，重新整理模型清單，再按「{{path:3}}」。 |
| `terminal-timeout` | 指令超過時間上限，OEP 已停止指令。查看輸出，再把長指令分成較短步驟。 |
| `project-file-busy`／`project-file-denied` | 檔案正在變更、被鎖定或 Windows 拒絕讀取。等寫入者結束後重試，若持續被拒，請檢查讀取權限。 |
| Job 輔助程式改用 PowerShell／疑似安全軟體封鎖 | Windows Job 輔助程式不能啟動時，OEP 可改用 PowerShell。單憑改用 PowerShell 無法判定防毒封鎖。如系統有封鎖紀錄，請與管理員查看安全性歷程。 |
| `turn-not-sent`／`turn-stopped-not-sent` | OpenCode 未收到訊息，按「{{path:4}}」，檢查草稿後再送出。如果結果仍待核對，請等 OEP 確認後再決定是否重送。 |
