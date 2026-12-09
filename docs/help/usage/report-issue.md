---
id: report-issue
title:
  en: "Report a bug or request a feature on GitHub"
  zh-TW: "回報問題或建議新功能到 GitHub"
tags: ["report an issue", "bug report", "feature request", "GitHub issue", "device code", "回報問題", "錯誤回報", "新功能建議", "GitHub 登入", "裝置代碼"]
applies-to: ">=1.0.58"
ui-paths: [["ui.more-workbench-options","issueReport.title"],["ui.settings","ui.about","issueReport.title"],["doctor.title","issueReport.title"],["issueReport.sign-in"],["issueReport.make-preview"],["issueReport.send"],["issueReport.sign-out"],["issueReport.my-reports"]]
---

## en

Open **{{path:1}}**, **{{path:2}}** or **{{path:3}}**. Choose Bug or Feature request and describe it in a few sentences, then select **{{path:5}}**.
- OEP adds its version, edition, Windows version and app language, and rewrites the text into a title and sections with the configured model. Without a model it uses a fixed template and keeps your text as written.
- For a bug, a de-identified Doctor summary is attached: version, error codes, failure classes, recent step names and counts. The full Doctor report stays on this computer. Feature requests carry no diagnostics.
- OEP masks the paths, account and computer names, URLs, IPs, emails, secrets and credential names it can find, and the names it knows from this computer (Gateway, knowledge bases, projects, assistants, Windows domain). It cannot find everything.
- The repository is public. Check every word of the title and body before sending, especially customer, product and project names and internal host names, and delete or reword them. Nothing is sent until you select **{{path:6}}**.
- Screenshots: GitHub's issue API cannot take image uploads, so OEP attaches none. Drag them into the issue page on GitHub after sending.
- Sign-in: select **{{path:4}}**, open github.com/login/device, enter the code shown and approve. The issue is created as your GitHub account. The sign-in is kept in Windows Credential Manager for your Windows account; **{{path:7}}** removes it (revoke the app on GitHub under Settings → Applications to cancel it there too). **{{path:8}}** lists the issue links filed from this computer.

| Code | Meaning |
| --- | --- |
| `issue-report-not-configured` / `issue-report-device-flow-disabled` | This OEP has no GitHub OAuth App client ID, or its Device Flow is off. The administrator sets it up (below). |
| `issue-report-not-signed-in` / `issue-report-token-expired` | Sign in to GitHub (again). |
| `issue-report-issues-disabled` | The repository has issues turned off. |
| `issue-report-rate-limited` | GitHub limits requests for now. Try later. |
| `issue-report-offline` | GitHub cannot be reached. Check the network. |
| `issue-report-diagnostics-blocked` | The diagnostics summary looked like it contained an address, a path or a secret, so no preview was made. Choose Feature request to send only the description. |

Administrator setup (once): GitHub → Settings → Developer settings → OAuth Apps → New OAuth App; any homepage and callback URL; tick **Enable Device Flow**; copy the Client ID (public, no client secret) into `config/issue-report.json` before building the release. OEP asks for the `public_repo` scope.

## zh-TW

從「{{path:1}}」、「{{path:2}}」或「{{path:3}}」開啟。選擇「問題」或「新功能」，用幾句話描述，再按「{{path:5}}」。
- OEP 會加上版本、版本別（公開版或公司版）、Windows 版本與介面語言，並用目前設定的模型整理成標題與段落；沒有可用模型時改用固定範本，保留你的原文。
- 回報問題時會附上去識別化的診斷摘要：版本、錯誤代碼、失敗類別、最近步驟名稱與數量。完整的診斷回報包留在這台電腦。新功能建議不附診斷資料。
- OEP 會盡量遮蔽找得到的路徑、帳號與電腦名稱、網址、IP、電子郵件、密鑰與憑證名稱，以及這台電腦上已知的名稱（閘道、知識庫、專案、助理、Windows 網域），但無法保證找出全部。
- 儲存庫是公開的。送出前請逐字檢查標題與內容，特別是客戶、產品與專案名稱，以及公司內部的主機名稱，看到就刪掉或改寫。按「{{path:6}}」之前不會送出任何資料。
- 截圖：GitHub 的 issue API 不接受直接上傳圖片，所以 OEP 不會附上；送出後在 GitHub 的 issue 頁面拖曳加入。
- 登入：按「{{path:4}}」，開啟 github.com/login/device，輸入畫面上的代碼並授權。issue 會以你的 GitHub 帳號建立。登入資料存在你 Windows 帳號的「認證管理員」；「{{path:7}}」會移除它（若要在 GitHub 端一併撤銷，到 GitHub 的 Settings → Applications 撤銷授權）。「{{path:8}}」列出從這台電腦送出的 issue 連結。

| 代碼 | 含義 |
| --- | --- |
| `issue-report-not-configured`／`issue-report-device-flow-disabled` | 這個 OEP 沒有 GitHub OAuth App 用戶端 ID，或未啟用 Device Flow，需由管理者設定（見下方）。 |
| `issue-report-not-signed-in`／`issue-report-token-expired` | 請（重新）登入 GitHub。 |
| `issue-report-issues-disabled` | 儲存庫已關閉 issue 功能。 |
| `issue-report-rate-limited` | GitHub 暫時限制要求次數，請稍後再試。 |
| `issue-report-offline` | 無法連線到 GitHub，請檢查網路。 |
| `issue-report-diagnostics-blocked` | 診斷摘要中出現可能是網址、路徑或密鑰的內容，所以沒有產生預覽。請改選「新功能」只送出描述。 |

管理者設定（一次）：GitHub → Settings → Developer settings → OAuth Apps → New OAuth App；首頁與回呼網址可填任意網址；勾選 **Enable Device Flow**；把 Client ID（公開資訊，不需要 client secret）填入 `config/issue-report.json` 後再建置安裝檔。OEP 申請的權限範圍是 `public_repo`。
