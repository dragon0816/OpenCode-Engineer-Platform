---
id: connectors
title:
  en: "Connect Gmail, Google Calendar, GitHub, Jira, Confluence or Notion"
  zh-TW: "連接 Gmail、Google 日曆、GitHub、Jira、Confluence 或 Notion"
tags: ["connectors", "connector", "Gmail", "Google Calendar", "GitHub", "Jira", "Confluence", "Atlassian", "Notion", "OAuth", "連接器", "連線", "日曆", "登入"]
applies-to: ">=1.0.63"
ui-paths: [["applications.capabilities","connectors.tab"],["connectors.connect"],["connectors.grants"],["connectors.reconnect"],["connectors.disconnect"],["applications.capabilities","capabilities.mcp"]]
---

## en

1. Open **{{path:1}}**. Each card names a service, what its tools can and cannot do, and the permissions OEP asks for.
2. Press **{{path:2}}** on the card and sign in in the browser that opens. For GitHub, OEP shows a short code: type it on the GitHub page, then approve. The card changes to Connected (with the account when the service reports it).
3. Under **{{path:3}}**, tick the assistants and workspaces that may use the service. A newly connected service follows the same rule as a new remote MCP server for the main assistant. Then ask that assistant, for example: “List my unread mail from today” or “Find the Jira issues assigned to me”.

If you cancel the sign-in or close the service's page, the card says Not connected and offers only Connect; disconnecting and choosing assistants are offered once the service is connected. When the card says Sign-in expired, press **{{path:4}}**. **{{path:5}}** signs OEP out of the service and removes the connector; connect again to use it later. To revoke OEP's access at the service itself, use your account settings there (Google Account → Security → Third-party connections, GitHub → Settings → Applications, Atlassian or Notion connected apps).

A card that says Not set up needs your administrator first: Gmail and Google Calendar need the company Google OAuth client, and GitHub needs OEP's GitHub OAuth App. The administrator steps are in the help topic `connectors-admin`. Jira, Confluence and Notion need no administrator setup, unless your organization restricts which apps may connect.

Each connector is a remote MCP server. It also appears in **{{path:6}}**, where you can turn single tools off and test the connection. What each connector can do:

- Gmail: search and read mail, threads and labels; create and edit drafts. It cannot send, reply or forward; send drafts yourself in Gmail.
- Google Calendar: list calendars and events, find free time, create and update events, answer invitations. It cannot delete events.
- GitHub: read repositories, code, issues and pull requests; create issues, comments and pull requests as you. It cannot delete repositories or change organization settings.
- Atlassian: search, read, create and update Jira work items and Confluence pages. It cannot delete work items or manage projects.
- Notion: search and read the pages you share on Notion's consent page; create and edit pages and comments.

## zh-TW

1. 打開「{{path:1}}」。每張卡片列出服務名稱、它的工具能做和不能做的事，以及 OEP 要求的權限。
2. 在卡片按「{{path:2}}」，在開啟的瀏覽器登入。GitHub 會在卡片顯示一組短代碼：在 GitHub 頁面輸入後按同意。完成後卡片顯示「已連線」（服務有提供時會顯示帳號）。
3. 在「{{path:3}}」勾選可以使用此服務的智能體與工作區。新連線的服務對主智能體的預設與新增遠端 MCP 伺服器相同。接著可以問該智能體，例如「列出我今天的未讀郵件」或「找出指派給我的 Jira 議題」。

若取消登入或關閉服務的登入頁，卡片會顯示「未連線」，只提供「連線」；連線完成後才會出現中斷連線與可使用的智能體。卡片顯示「登入已過期」時，按「{{path:4}}」。「{{path:5}}」會讓 OEP 登出此服務並移除連接器；之後要用時再連線即可。若要在服務端撤銷 OEP 的存取權，請到該服務的帳號設定（Google 帳戶 → 安全性 → 第三方連線、GitHub → Settings → Applications、Atlassian 或 Notion 的已連線應用程式）。

卡片顯示「尚未設定」時，需要系統管理員先處理：Gmail 與 Google 日曆需要公司的 Google OAuth 用戶端，GitHub 需要 OEP 的 GitHub OAuth App。管理員步驟在說明主題 `connectors-admin`。Jira、Confluence 與 Notion 不需要管理員設定，除非貴公司限制可連線的應用程式。

每個連接器都是一個遠端 MCP 伺服器，也會出現在「{{path:6}}」，可以在那裡關閉個別工具或測試連線。各連接器能做的事：

- Gmail：搜尋與閱讀郵件、討論串與標籤；建立與修改草稿。不能寄出、回覆或轉寄，草稿請自行在 Gmail 寄出。
- Google 日曆：查看行事曆與活動、找空檔、建立與修改活動、回覆邀請。不能刪除活動。
- GitHub：讀取存放庫、程式碼、議題與 PR；以你的身分建立議題、留言與 PR。不能刪除存放庫或變更組織設定。
- Atlassian：搜尋、閱讀、建立與更新 Jira 工作項目與 Confluence 頁面。不能刪除工作項目或管理專案。
- Notion：搜尋與閱讀你在 Notion 授權頁分享的頁面；建立與編輯頁面與留言。
