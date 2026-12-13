---
id: connectors-admin
title:
  en: "Set up the Google and GitHub connectors (administrators)"
  zh-TW: "設定 Google 與 GitHub 連接器（管理員）"
tags: ["connectors", "administrator", "Google Cloud", "OAuth client", "Gmail MCP", "Calendar MCP", "GitHub OAuth App", "device flow", "oep-gateway.json", "company config", "連接器", "管理員", "公司設定檔", "用戶端"]
applies-to: ">=1.0.63"
ui-paths: [["applications.capabilities","connectors.tab"],["connectors.connect"]]
---

## en

Gmail and Google Calendar need one Google OAuth client for the whole company, because Google does not let apps register themselves. GitHub needs OEP's own GitHub OAuth App. Jira, Confluence and Notion register automatically and need no setup here. Until a client is set, its cards in **{{path:1}}** say Not set up.

### Google: one OAuth client for Gmail and Calendar

1. In the Google Cloud console, sign in with a company administrator account and create a project for OEP (for example “OEP connectors”) inside the company organization. If creating projects is blocked, ask for the Project Creator role.
2. Enable four APIs in that project (APIs & Services → Library): **Gmail API** (`gmail.googleapis.com`), **Gmail MCP API** (`gmailmcp.googleapis.com`), **Google Calendar API** (`calendar-json.googleapis.com`) and **Calendar MCP API** (`calendarmcp.googleapis.com`). With the gcloud CLI: `gcloud services enable gmail.googleapis.com gmailmcp.googleapis.com calendar-json.googleapis.com calendarmcp.googleapis.com`.
3. Set up the OAuth consent screen (Google Auth Platform): app name “OEP”, a support e-mail, and audience **Internal**, so only company accounts can sign in and no Google verification is needed. Under Data access, add the scopes OEP requests: `openid`, `email`, `https://www.googleapis.com/auth/gmail.readonly`, `https://www.googleapis.com/auth/gmail.compose`, `https://www.googleapis.com/auth/calendar.calendarlist.readonly`, `https://www.googleapis.com/auth/calendar.events` and `https://www.googleapis.com/auth/calendar.events.freebusy`.
4. Create the client (Google Auth Platform → Clients → Create client) with application type **Desktop app** and the name “OEP”. If Google offers “Use this client for an AI-powered agent”, tick it. You do not enter a redirect URI: OEP receives the sign-in on `http://127.0.0.1:<port>/oauth/callback` with a new free port each time, and Google accepts any such loopback port for Desktop app clients. (Google's MCP guide shows Web application clients for hosted agents; those need fixed redirect addresses, which a desktop app on many computers cannot provide.)
5. Copy the **Client ID** and **Client secret**. For a Desktop app client Google does not treat the secret as confidential, but keep the company config file internal and never put it in the public OEP repository.
6. Add the values to the company config `oep-gateway.json`, the same file that carries the company Gateway settings, at the top level:

   ```json
   "connectors": {
     "google": { "clientId": "<client ID>.apps.googleusercontent.com", "clientSecret": "<client secret>" }
   }
   ```

   Build the company installer with `npm run build:desktop -- <version> --company-config <absolute path of oep-gateway.json>`, or place `oep-gateway.json` next to the setup file. Setup checks the file strictly and saves the `connectors` part in the OEP data folder as `connector-clients.json`. Run the company setup again on computers that already have OEP (an upgrade or repair is enough). A setup without the field keeps the saved values.
7. On one computer, open **{{path:1}}**, press **{{path:2}}** on the Gmail card and sign in with a company account. The card should say Connected as that account.

To change the client later, update the file and run setup again; colleagues then sign in again on the next connection. To stop the connectors, delete or disable the client in Google Cloud.

### GitHub: OEP's GitHub OAuth App

The remote GitHub MCP server does not let apps register themselves, and an OAuth App's client secret must never be in the public repository. OEP therefore signs in with the GitHub device flow, which needs only the public client ID.

1. On GitHub, open Settings → Developer settings → OAuth Apps → New OAuth App (for an organization-owned app: the organization's Settings → Developer settings → OAuth Apps).
2. Enter the name “OEP”, the OEP repository address as Homepage URL and the same address as Authorization callback URL (the device flow does not use it). Register the app.
3. Tick **Enable Device Flow** and save. Copy the **Client ID**. Do not generate a client secret: OEP does not use one.
4. Put the client ID in `config/connectors.json` (`github.clientId`) before building an OEP release, or in the company config as `"connectors": { "github": { "clientId": "<client ID>" } }`. The company config wins when both are set. The same OAuth App as the issue report sign-in (`config/issue-report.json`) may be used.
5. If your GitHub organization restricts OAuth App access, approve the OEP app in the organization settings (Third-party access → OAuth application policy). Organizations on Copilot Business or Enterprise must also allow MCP servers in Copilot for the remote GitHub MCP server.

GitHub has announced that OAuth Apps registered from 5 January 2027 only issue tokens that expire after 8 hours. OEP tries to renew such a token without a secret; if GitHub refuses, the card says Sign-in expired and the person signs in again with a new code.

### Jira, Confluence and Notion

No client is needed: OEP registers itself with the official Atlassian and Notion MCP servers when a person connects. An Atlassian organization admin can limit the Rovo MCP server to listed domains; its defaults include `http://localhost:*` and `127.0.0.1`, which OEP's sign-in uses. A Notion workspace admin can restrict which MCP clients may connect, and guest accounts cannot connect.

## zh-TW

Gmail 與 Google 日曆需要全公司共用一個 Google OAuth 用戶端，因為 Google 不允許應用程式自行註冊。GitHub 需要 OEP 自己的 GitHub OAuth App。Jira、Confluence 與 Notion 會自動註冊，這裡不需要設定。用戶端設定好之前，「{{path:1}}」中對應的卡片會顯示「尚未設定」。

### Google：Gmail 與日曆共用一個 OAuth 用戶端

1. 以公司管理員帳號登入 Google Cloud 主控台，在公司的組織下為 OEP 建立專案（例如「OEP connectors」）。若無法建立專案，請申請「專案建立者」角色。
2. 在該專案啟用四個 API（API 和服務 → 程式庫）：**Gmail API**（`gmail.googleapis.com`）、**Gmail MCP API**（`gmailmcp.googleapis.com`）、**Google Calendar API**（`calendar-json.googleapis.com`）與 **Calendar MCP API**（`calendarmcp.googleapis.com`）。用 gcloud 指令：`gcloud services enable gmail.googleapis.com gmailmcp.googleapis.com calendar-json.googleapis.com calendarmcp.googleapis.com`。
3. 設定 OAuth 同意畫面（Google Auth Platform）：應用程式名稱「OEP」、支援電子郵件，對象選 **內部**，只有公司帳號能登入，也不需要 Google 審查。在「資料存取」加入 OEP 要求的範圍：`openid`、`email`、`https://www.googleapis.com/auth/gmail.readonly`、`https://www.googleapis.com/auth/gmail.compose`、`https://www.googleapis.com/auth/calendar.calendarlist.readonly`、`https://www.googleapis.com/auth/calendar.events` 與 `https://www.googleapis.com/auth/calendar.events.freebusy`。
4. 建立用戶端（Google Auth Platform → 用戶端 → 建立用戶端），應用程式類型選 **電腦版應用程式**（Desktop app），名稱「OEP」。如果 Google 顯示「Use this client for an AI-powered agent」，請勾選。不需要填重新導向 URI：OEP 每次用一個新的空閒連接埠在 `http://127.0.0.1:<連接埠>/oauth/callback` 接收登入結果，而 Google 對電腦版用戶端接受任何本機連接埠。（Google 的 MCP 指南為雲端代理示範的是網頁應用程式用戶端；那種用戶端需要固定的重新導向網址，裝在多台電腦上的桌面程式無法提供。）
5. 複製 **用戶端 ID** 與 **用戶端密鑰**。Google 不把電腦版用戶端的密鑰視為機密，但公司設定檔仍應只在公司內部流通，絕不可放進公開的 OEP repo。
6. 把值加入公司設定檔 `oep-gateway.json`（也就是帶公司 Gateway 設定的同一個檔案）的最上層：

   ```json
   "connectors": {
     "google": { "clientId": "<用戶端 ID>.apps.googleusercontent.com", "clientSecret": "<用戶端密鑰>" }
   }
   ```

   用 `npm run build:desktop -- <版本> --company-config <oep-gateway.json 的完整路徑>` 建置公司版安裝程式，或把 `oep-gateway.json` 放在安裝程式旁邊。安裝程式會嚴格檢查檔案，並把 `connectors` 部分存到 OEP 資料資料夾的 `connector-clients.json`。已安裝 OEP 的電腦要再執行一次公司版安裝程式（升級或修復都可以）。沒有這個欄位的安裝會保留已存的值。
7. 在一台電腦打開「{{path:1}}」，在 Gmail 卡片按「{{path:2}}」並用公司帳號登入。卡片應顯示「已連線：」加上該帳號。

日後要更換用戶端，更新檔案後再執行安裝程式；同事下次連線時會重新登入。要停用連接器，在 Google Cloud 刪除或停用該用戶端。

### GitHub：OEP 的 GitHub OAuth App

遠端 GitHub MCP 伺服器不允許應用程式自行註冊，而 OAuth App 的用戶端密鑰絕不能放進公開 repo。因此 OEP 使用 GitHub 裝置登入（device flow），只需要公開的用戶端 ID。

1. 在 GitHub 打開 Settings → Developer settings → OAuth Apps → New OAuth App（若由組織擁有：組織的 Settings → Developer settings → OAuth Apps）。
2. 名稱填「OEP」，Homepage URL 與 Authorization callback URL 都填 OEP repo 的網址（裝置登入不會用到 callback）。按註冊。
3. 勾選 **Enable Device Flow** 並儲存。複製 **Client ID**。不要產生用戶端密鑰，OEP 不使用它。
4. 建置 OEP 發行版前，把用戶端 ID 填入 `config/connectors.json` 的 `github.clientId`，或填入公司設定檔：`"connectors": { "github": { "clientId": "<用戶端 ID>" } }`。兩者都有時以公司設定檔為準。可以和「回報問題」登入使用同一個 OAuth App（`config/issue-report.json`）。
5. 若貴公司的 GitHub 組織限制 OAuth App 存取，請在組織設定核准 OEP（Third-party access → OAuth application policy）。使用 Copilot Business 或 Enterprise 的組織，還需要允許 Copilot 使用 MCP 伺服器，才能使用遠端 GitHub MCP 伺服器。

GitHub 已公告：2027 年 1 月 5 日起新註冊的 OAuth App 只會發出 8 小時後到期的權杖。OEP 會嘗試在沒有密鑰的情況下更新權杖；若 GitHub 拒絕，卡片會顯示「登入已過期」，使用者用新代碼重新登入即可。

### Jira、Confluence 與 Notion

不需要用戶端：使用者連線時，OEP 會向官方 Atlassian 與 Notion MCP 伺服器自動註冊。Atlassian 組織管理員可以限制 Rovo MCP 伺服器只接受清單中的網域；預設已包含 OEP 登入使用的 `http://localhost:*` 與 `127.0.0.1`。Notion 工作區管理員可以限制哪些 MCP 用戶端能連線，訪客帳號無法連線。
