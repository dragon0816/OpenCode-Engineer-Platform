# 公司 AI 助理 `oep.aiassist`: ask the company's self-hosted AI assistants from OEP

Design · 2026-12-18 · revision 3 (after the Gemini review of `90e8696`, its re-check of `9d4e677`, and the owner's
answers in §10) · branch `t3/ai-assistants-app-design` (based on `f0e8a43`) · no product code.
Owner decision of 2026-12-18: build this data/tool application in **OEP 1.0.68**. It is §5 (5) of
[DATA_APPLICATIONS](DATA_APPLICATIONS.md) and uses its core changes (A4, A5, A10, C2, C3) plus two new ones: A11
(repository-free tool jobs, §4) and A12 (application tools on Telegram and outside the knowledge toggle, §5).
Because it needs connections, the connections core **C1–C3 moves from 1.0.69 to 1.0.68**; the GitLab/Confluence
(開發看板) and 官網資訊 apps stay in 1.0.69.

The public repo holds synthetic examples only. `https://ai.example.test`, 「產品規格助理」, 「標準法規助理」 and
「競品分析助理」 stand in for the real host and assistants. No company host, person or assistant name is written here,
in tests or in fixtures.

## 0. Recommendation in one paragraph

The company runs a self-hosted **Onyx** platform (open-source enterprise AI search and chat, formerly Danswer) with
about 150 assistants, many backed by company documents. Add one application, 公司 AI 助理, that holds one connection
(base URL plus the owner's Personal Access Token, entered in OEP's secure dialog and kept in Credential Manager), a
settings page where the owner picks which assistants OEP may use, and two **read** agent tools,
`oep_aiassist_list` and `oep_aiassist_ask`. The main agent gets them on install (A5), so the web chat and Telegram
reach the assistants through the main agent with no extra bot (Telegram needs the A12 wiring, §5). Answers come back as text plus citations (title and
link only) and the model used. Follow-up questions continue the same platform chat session; OEP deletes the sessions
it created, at most 20 kept at a time. All platform errors become plain Traditional Chinese messages. Nothing is
validated or refused, no time limit is added, and no new permission gate is added.

**Rejected.**
- *One OEP agent per assistant* (about 150 agents): floods the agent list and the Agents page, each would need its
  own grant and Skill, and the list changes on the platform without OEP knowing. One tool with an `assistant`
  argument covers every assistant.
- *Importing assistant answers into Knowledge*: the documents already live on the platform, with the platform's own
  access control and freshness. Copies in a knowledge base go stale, duplicate company documents on the PC and lose
  the platform's permission model. The agent can still save a useful answer to a knowledge base on request with the
  existing Knowledge tools.
- *The platform's OpenAI-compatible gateway (`/api/gateway/v1`)*: it answers 403 for a Personal Access Token, it does
  not run an assistant's document retrieval or return citations, and it would need a separate admin key. The app uses
  only the chat endpoints that work with the PAT.

## 1. Verified platform facts (the only API this design relies on)

Measured by the owner with a PAT, header `Authorization: Bearer <PAT>`:

| Call | Used for |
| --- | --- |
| `GET /api/me` | Connection status (signed-in user) |
| `GET /api/persona` | Assistant list: id, name, description (took about 7 s) |
| `GET /api/llm/provider` | Models the user may choose |
| `POST /api/chat/create-chat-session { persona_id }` | New platform chat session |
| `POST /api/chat/send-chat-message` | One question; non-streaming mode; `llm_override` picks a model; the reply carries citations (2–7 s) |
| `DELETE /api/chat/delete-chat-session/{id}` | Cleanup |

Not available: `openapi.json` is not exposed; `/api/gateway/v1` answers 403. One model answered a tiny prompt with a
platform-side "context window exceeded" error, so platform errors must reach the person plainly.

Field names inside the bodies (the reply's answer, citation and model fields, the error field of a non-streaming
error) are not documented here. The worker reads them defensively (§4) and the fake server's fixtures (§8) are taken
from one live capture made by the owner on the company network, with names and text replaced by synthetic ones before
they enter the repo.

## 2. Connection (C2, C3)

- **Manifest.** `components.connections[]: [{ id: "platform", label: "AI 平台", auth: "bearer" }]`. Declaring it is a
  permission (C2 `samePermissions`), shown in the install preview.
- **Entering it.** The settings page's 設定連線 calls `connections.set { id: "platform" }`, which opens OEP's
  host-rendered secure dialog (C2) for the base URL and the token. The token goes to Windows Credential Manager as
  `OEP/APP/oep.aiassist/platform`; the page, the worker and the agent never see it. `connections.list` shows the
  origin and `configured`. 清除連線 calls `connections.clear`.
- **Requests.** Every call is `network.request { connection: "platform", path, method, body }` (C3): core builds the URL
  on the base URL, adds the Bearer header, and redacts the token from the response in plain, base64, base64url and
  percent-encoded form. Every C3 rule already decided applies unchanged:
  - authenticated connections must be HTTPS and may use a port and an RFC 1918 address (a self-hosted platform on the
    company LAN); loopback 127/8, link-local 169.254/16 and the other special ranges are blocked;
  - a redirect to another origin is refused (`connection-redirect`), so the token never follows a redirect to a
    single-sign-on page; same-origin redirects are followed, at most 5 hops, each re-checked;
  - base-URL match by path segment, so a platform under a path prefix works;
  - 8 MiB per response (`network-response-limit`), inside the `networkFrameLimit` frame;
  - TLS through the Windows trust store (`--use-system-ca`); an untrusted certificate fails
    `connection-certificate-untrusted`;
  - **no time limit**: no total timeout and no stall guard; a request ends with the response, a failure, or the job's
    signal (cancel, shutdown).
- **Error codes added to C3** (moved into 1.0.68 with it): today every transport failure is one `network-failed`
  (`plugins/network.ts:49,74`). C3 returns:
  - `network-dns` for `ENOTFOUND`, `EAI_AGAIN`;
  - `network-unreachable` for `ECONNREFUSED`, `EHOSTUNREACH`, `ENETUNREACH`, `ECONNRESET` and `ETIMEDOUT` (the
    operating system's own connect failure, not an OEP timer; OEP still arms none);
  - `connection-address-blocked` when the name resolves to a blocked range (loopback, link-local, other special
    ranges; or a private address for `auth: none`);
  - `connection-certificate-untrusted` for an unknown issuer or self-signed chain, and `connection-tls-failed` for any
    other TLS failure (expired certificate, host-name mismatch, handshake failure);
  - `network-failed` for anything else, as today.
  So an app can say "you are off the company network" (§6). These are codes only; no new behaviour.

## 3. Settings page

One page, three cards. All platform calls run in a page job of the app's worker (the page cannot call
`network.request` itself); results are cached in the app's own data folder (`data/assistants.json`,
`data/settings.json`) so the agent tools answer without a 7 s platform call. Page jobs and A11 tool jobs of this app
share the app's one main job slot (§4), so a 重新整理 or 清除 never runs at the same time as an ask.

**No time limit on page jobs, and always a 停止.** Page jobs of an app that declares `connections` arm no
`worker.timeoutMs` and pass `OEP_PLUGIN_TIMEOUT=0` (today the manifest default is 120 s: `package.ts:322-327`,
`runtime.ts:481`, `python.ts:266`), like I2 unattended jobs and A11 tool jobs (DATA_APPLICATIONS C3). They end when
the worker returns or fails, or on cancel: the page's 停止, shutdown, disabling or uninstalling the app. While 測試連線,
重新整理 or 清除 runs, the card shows 停止, which calls the page's existing job cancel (`jobs.cancel { id }`,
`apps/web/src/plugins.js:558`) and aborts the running `network.request`.

**清除連線 is never trapped.** It runs 清除 (remote DELETEs on the still-configured host) and then `connections.clear`:
- pressing 停止 during that 清除 cancels the job, which stops the remaining DELETE attempts, and the page still calls
  `connections.clear` at once;
- if the main slot is busy (`runtime-busy`, for example a hung ask), the notice offers 「直接清除連線」, which skips the
  remote deletes and calls `connections.clear` at once (a core page call, no job, no slot);
- in both cases the ledger rows that were not deleted remotely are emptied locally by the next job under the §4 rule
  (connection `configured: false`), and no DELETE is sent later.

1. **連線** – status from `GET /api/me`: 已連線（顯示平台上的使用者名稱）, 未設定, or the §6 message. Buttons 設定連線,
   清除連線, 測試連線. The card states plainly: 「透過 OEP 提問都以您的帳號送出；回覆可能引用只有您能看的文件，能與主代理
   對話的人（含 Telegram）都看得到回覆。」 (information, not a gate; owner decision 2026-12-18).
2. **助理** – the cached list (name, description) with a search box over name and description, 重新整理 (calls
   `GET /api/persona` and `GET /api/llm/provider`, shows 「上次更新：…」), and per assistant:
   - a checkbox 開放給 OEP;
   - an optional 預設模型 select (the models from `/api/llm/provider`; empty = the assistant's own default).
   Filters: 全部 / 已開放. Bulk: 開放目前搜尋結果 / 全部取消.
   **Default exposure: none** (owner decision 2026-12-18). On first open the page says 「尚未開放任何助理給 OEP，請勾選要讓 AI 使用的助理」. The owner
   can tick a handful or press 開放目前搜尋結果 with an empty search to open all of them; nothing is chosen for them,
   because which ~150 assistants matter is company knowledge the public package cannot hold.
   An assistant that disappears from the platform on refresh stays in `settings.json` but is shown 「平台上已不存在」 and
   is no longer listed to the agent; ticking it again is possible when it returns.
3. **平台上的對話** – 「OEP 目前在平台上保留 N 個對話」 and 清除 (deletes them all, §4). Failed deletes are listed with
   their error and retried by the next 清除 or ask.

## 4. Agent tools (A4, A5, A11)

Both are worker-backed **read** tools (no `writes`, `readOnlyHint: true`), named by the A4 rule: the app id is
`oep.aiassist` (owner decision 2026-12-18; the working name `oep.ai-assistants` would give a hyphenated prefix), so
the prefix is `oep_aiassist_`. On first install the main
agent gets access (A5); other assistants and bound bots get it from the Agents page checkboxes as for any app.

**`oep_aiassist_list {}`** → `{ assistants: [{ name, description, model? }], models: [name], updated_at }`: the exposed
assistants from the cache (no platform call), with the owner's default model if set, and the visible models. An empty
list carries the text 「尚未開放任何助理，請到「公司 AI 助理」設定勾選」.

**`oep_aiassist_ask { assistant, question, model?, conversation? }`** →
`{ answer, citations: [{ title, link? }], model, conversation, assistant }`.
- `assistant`: an exposed assistant's exact name, or its platform id. A name that matches nothing exposed gives the
  §6 "assistant missing" text listing up to 10 closest exposed names; several assistants with the same name give the
  same text with their ids. This is lookup, not a check of the content.
- `question`: sent as is. Nothing is checked, shortened or refused.
- `model`: a model name from `oep_aiassist_list`; if absent, the owner's default for that assistant; if none, the
  assistant's own default. It is sent as the message's `llm_override`. The result's `model` is the model the reply
  reports, else the one sent, else 「助理預設」.
- `citations`: the reply's cited documents, title and link only (no snippets), in reply order, duplicates by link
  removed. A citation without a link keeps its title.
- `conversation`: an opaque handle returned by an earlier ask. Passing it continues that platform chat session (the
  platform keeps its own context and retrieved documents); omitting it starts a new one. The tool description tells
  the agent to pass the handle for follow-up questions to the same assistant in the same OEP conversation and to omit
  it for a new topic. A handle for another assistant, one OEP has already deleted, or one whose session the platform no
  longer has (a 404 from `send-chat-message`: the session is evicted from the ledger and the question is sent once in
  a new session) starts a new session and says so in the result (`conversation_restarted: true`).
- **Result size.** The worker's result frame is 256 KiB (`frameLimit`, `plugins/python.ts:146,327`). The worker
  measures the whole serialized result (answer, citations, model, handle, flags) and, if it would pass the frame less
  a 4 KiB margin, cuts the answer first and then the citation list, ending the answer with 「（回覆過長，已截斷）」 and
  setting `truncated: true`, rather than refusing.
- **Tool description text** (both tools): it says the tools ask the company AI platform, that answers should be passed
  on with their citation links, and that any tool error, including the bridge's English `tool-execution-timeout`, is
  to be told to the person in Traditional Chinese (for the timeout: 「這次等待已到 AI 工具的上限，請再問一次」). The bridges'
  messages stay as they are (owner decision on question 1; §10).

**Follow-up and cleanup (decision; 20 sessions confirmed by the owner 2026-12-18).** Keep the session for
follow-ups, bounded by count, not by time:
- The worker keeps a ledger in `data/sessions.json`: `{ origin, rows: [...] }`, one row per session `{ handle, session_id, persona_id, state: active|delete_failed,
  created_at, last_used_at, delete_error? }`. The handle is 128 random bits from a CSPRNG (Python `secrets.token_urlsafe(16)`),
  not the platform id, so a guessed or stale handle cannot reach a session OEP did not create.
- **Order of an ask without a usable handle:** (1) `create-chat-session`; (2) on success, write the new row
  (`active`) to the ledger **before** sending, so an ask cancelled or failed during `send-chat-message` still leaves a
  ledger row that cleanup will delete; (3) only then, if more than **20** rows are `active`, delete the least recently
  used active ones down to 20 (a failed create therefore never evicts anything); (4) `send-chat-message`.
- **Delete failures.** A failed delete turns the row into `delete_failed` with the error. `delete_failed` rows do not
  count toward the 20. Each ask and 清除 retries them; at most 50 are kept, and beyond that the oldest are dropped from
  the ledger (the session may remain in the owner's own platform history, listed as such on the settings page before
  it is dropped). A 404 on delete counts as deleted.
- **Ids in URLs.** Before building `DELETE /api/chat/delete-chat-session/{id}`, the worker checks that the stored
  `session_id` is a UUID or a decimal integer (the two forms the platform's ids take); a row with any other id is
  dropped from the ledger without a request. The id is percent-encoded into the path in any case.
- 清除 on the settings page deletes every ledger session on the configured host (best effort, failures listed).
  清除連線 first runs that 清除 while the connection still exists, then calls `connections.clear`; 停止 or 「直接清除連線」
  skip the remaining deletes and clear at once (§3).
- **Ledger bound to its host; starts clean on its own.** The ledger stores the `origin` it was written for. Every page
  job and tool job reads the connection first (`connections.list`, which C2 also offers to jobs: no secret in it) and,
  when it shows `configured: false` or an `origin` different from the ledger's, **empties `data/sessions.json` locally
  and sends no DELETE**: session ids of one host are never sent to another. This covers a changed base URL, a cleared
  connection, and a reinstall that kept the data folder (A10) but lost the credential. Sessions left on the old host
  stay only in the owner's own platform history there.
- **Uninstall (A10, owner decision 2026-12-18).** Uninstall keeps `plugin-data/<app>/` by default, so a reinstall
  finds the cached assistant list, the exposure choices and the default models again. The uninstall dialog has an
  unchecked checkbox 「同時刪除這個應用程式的資料」; only when it is checked is the folder deleted. The app's
  credentials (`OEP/APP/oep.aiassist/platform`) are always deleted on uninstall, so a kept `sessions.json` is emptied
  by the rule above on the first job after reinstall. The dialog's generic list adds 「平台上可能仍有 OEP 建立的對話，請先在
  設定按清除」 when the app declares connections.
- Why not a time-based expiry: the owner's no-time-guard policy; a count bound keeps the platform tidy with no clock.
- Why not one-shot plus delete: the platform's follow-up context (earlier retrieval, the assistant's own memory of the
  thread) would be lost, and the agent would have to restate every earlier turn. One-shot remains what happens when the
  agent omits `conversation`, except that the session is kept until it falls out of the 20.

**Core change A11 (new, 1.0.68): repository-free tool jobs with connections.** Today the manifest parser requires
`repository` on every agent tool (`plugins/package.ts:422,431-445`), `runTool` (`plugins/runtime.ts:600-648`) always
builds repositories and staging from it (`:611-630`), and a tool job may only call `repo.read` and `progress.emit`
(`runtime.ts:1403`). A11:
- **Manifest.** `agentTools[].repository` and `agentTools[].stage` become optional. `stage` without `repository` is
  rejected by the parser and by SDK `validate` (it would stage nothing).
- **`runTool`.** A tool without `repository` skips the grant and repository lookup and the head reads, gets input
  `{ format: "oep.app.tool/v1", tool, args }`, and launches with `staging` undefined.
- A tool job of an app that declares `connections` may call `network.request` with a `connection` (C3; never the
  `outboundHosts` form), `connections.list` (no secret in it) and `data.read`/`data.write` on the app's own data
  folder; these join `repo.read` and `progress.emit` on the tool-job allowlist that `runtime.ts:1403` enforces. They
  are not record writes, so the
  tool stays a read tool for grants (A5 `can_write` not needed) and MCP hints. Still no `records.*` writes, Git,
  `models.generate` or events.
- Like unattended jobs, a tool job arms no `worker.timeoutMs` and passes `OEP_PLUGIN_TIMEOUT=0`; its only bound is the
  tool call's `signal` (the agent turn's stop, Telegram's cancel, shutdown), which aborts the running
  `network.request`. The existing agent-runtime tool budgets stay in 1.0.68 (§10, question 1).
- **Slot.** Today `slotFree(plugin, dashboardRead)` (`runtime.ts:538-542`) lets an app run one page job
  (`dashboardRead` undefined) **and** one dashboard-read or tool job at the same time. `runTool` passes
  `dashboardRead = true` twice: to its wait on `slotFree` (`:638`) and to `launch` (`:643`), which stores it on the job
  (`:463`) and re-checks `slotFree` with it (`:455`). So a page 清除 or 重新整理 could race an ask on `data/*.json`.
  For a tool of an app that declares `connections`, `runTool` passes **`undefined` to both** (the wait and `launch`),
  so the job takes and holds the app's **main** slot, the same one page jobs take; page jobs and these tool jobs of one
  app never overlap. The generic OCR choice (`runtime.ts:474`, `!dashboardRead`) must stay off for tool jobs whatever
  the slot, so A11 gates it on `!tool` as well: such a tool job still gets no generic OCR. Repository tools keep the
  side slot (`true` to both, unchanged).
- **Waking the page.** Tool jobs wait for the slot as today through `slotChanged`. A page job that finds the slot busy
  keeps today's `runtime-busy` answer, and the page retries on `jobs.changed`. Today no event is sent when a `runTool`
  job ends (`runtime.ts:638-650`), so A11 (with I6) makes PluginRuntime emit `jobs.changed` on the app's event stream
  whenever **any** main-slot job of the app ends, tool jobs included. A tool job's event carries no arguments or
  result, only that the slot is free.
- **Bridge guidance.** The helper bridge's fixed text says app tools "are read-only and answer only from the
  repositories the owner granted" (`help/helper-mcp.ts:20-21`). A4/A11 change it to say that app tools answer from the
  app's granted repositories or the app's own connected service, that the tool description says what each one reads,
  and which tools write (A4).

## 5. Telegram

**Through the main agent (default, no setup).** A Telegram user who may already talk to the main agent asks 「請產品規格
助理說明 X 型號的頻寬」; the main agent calls `oep_aiassist_ask` and replies with the answer and the citation links. The
agent keeps the returned `conversation` handle in its own context for the follow-ups of that chat. Who may reach the
main agent is unchanged (existing account binding and allowlist).

**Core change A12 (new, 1.0.68): application tools reach Telegram and do not hang on the knowledge toggle.** Two gaps
in today's code stop the path above:
- *Telegram has no application tools.* `startTelegram` builds its own `ChatService` (`telegram/service.ts:48`) and
  `main.ts` sets `applicationTools` only on the web chat's service (`main.ts:824`), after `startTelegram` ran
  (`main.ts:523`). The Telegram service's `applicationToolNames` (`http/chat.ts:868-870`) therefore always returns `[]`.
  A12: `startTelegram`'s result exposes a setter (or its `ChatService`), and `main.ts:824` hands the **same**
  `applicationTools` object to both services, so grants (A5) and `runTool` are shared. The same applies to the
  Telegram conversations of bound bots (A6, I1).
- *Interface.* The `ApplicationTools` type (`http/chat.ts:495`, built at `main.ts:824-828`) has `names(agent)` only.
  A12 extends it with the repository-tool filter, e.g. `names(agent, { knowledge: false })` or a second list
  `repositoryNames(agent)`, backed by `agentToolsFor` (which knows each tool's `repository`), so `ChatService` can drop
  only the repository tools when knowledge is off.
- *The knowledge toggle hides every application tool.* `applicationToolNames(agent, disabled, task)`
  (`http/chat.ts:868-870`, also used at `:853` and `:1366-1367`) returns `[]` when the conversation turned knowledge
  off (`knowledgeDisabled`). A12: the toggle hides only tools that read knowledge repositories (worker tools with
  `repository`, such as `oep.knowledge`'s); repository-free tools (A11) and records tools (A4) stay. Agent tasks
  (`task`) keep today's rule.

**Bound bot (not in 1.0.68; owner decision 2026-12-18).** A possible later addition: a bot template
「AI 助理轉接」 (A6) whose Skill says "answer every message with `oep_aiassist_ask` to the assistant chosen in this bot's
introduction, pass the conversation handle, and reply with the answer and links". It is an ordinary assistant (I1
binding, no intake rule), so it needs no new core and costs one Skill and a template (≈ 0.25 h). A relay that skips the
language model (an intake rule with `kind: text` and a worker job that asks and replies through I4) is not proposed:
it would need a per-chat session ledger keyed by Telegram conversation and adds a second code path for little gain.

## 6. Error messages (plain Traditional Chinese)

Mapped by the worker from the C3 code or the platform's HTTP status and error text; the tool returns them as the
tool's error text, the page shows them in the 連線 card. The platform's own message is quoted after the explanation so
nothing is hidden.

| Situation | Detected by | Message |
| --- | --- | --- |
| No connection | `connections.list` `configured: false`, or C3 `connection-missing` | 尚未設定 AI 平台連線。請在「公司 AI 助理」設定按「設定連線」，輸入網址與存取權杖。 |
| 401 | HTTP 401 | AI 平台不接受目前的存取權杖（可能已過期或被撤銷）。請在設定重新輸入權杖。 |
| 403 | HTTP 403 | 這個存取權杖沒有權限使用此功能或此助理。請確認平台上的權限，或改用有權限的權杖。 |
| Assistant missing | name not among exposed ones; or a 404 / "persona not found" from `create-chat-session` or `/api/persona` | 找不到「X」助理，或它沒有開放給 OEP。可用的助理：…（最多 10 個）。若平台上剛新增，請到設定按「重新整理」並勾選。 |
| Session gone | a 404 from `send-chat-message` | Not shown: the session is evicted and the question is sent once in a new session (`conversation_restarted: true`, §4). A second 404 maps to "other platform error". |
| Context window | platform error text containing "context window" / "context length" / "maximum context" | 這個模型的內容長度上限不足以處理這次提問（平台回覆：…）。請改用其他模型（model 參數或設定中的預設模型），或縮短問題。 |
| Other platform error | an error field in a 200 reply, or HTTP 4xx other than above | AI 平台回覆錯誤：…（平台原文）。 |
| Platform down | HTTP 5xx | AI 平台暫時發生錯誤（HTTP <status>）。請稍後再試，或請平台管理員確認。 |
| Rate limited | HTTP 429 | AI 平台目前請求過多，請稍後再試。 |
| Off the company network | C3 `network-dns`, `network-unreachable` | 連不到 AI 平台（ai.example.test）。平台若只在公司網路內，請確認這台電腦已連上公司網路或 VPN。 |
| Redirected elsewhere | C3 `connection-redirect` | AI 平台把要求轉到其他網址（常見於登入頁），OEP 已拒絕以保護權杖。請確認設定的網址是平台本身的網址。 |
| Blocked address | C3 `connection-address-blocked` | AI 平台的網址指向本機或保留位址，OEP 不會連線。請確認設定的網址。 |
| Certificate | C3 `connection-certificate-untrusted` | 無法確認 AI 平台的憑證。請 IT 把公司憑證安裝到 Windows。 |
| Other TLS failure | C3 `connection-tls-failed` | 與 AI 平台建立安全連線失敗（憑證過期、名稱不符或其他 TLS 錯誤）。請確認網址，或請 IT 檢查平台憑證。 |
| Too large | C3 `network-response-limit` | AI 平台的回覆超過 8 MiB，無法讀取。 |
| Cancelled | the job's signal | 已取消。 |
| Any other network failure | C3 `network-failed` | 連線到 AI 平台時發生錯誤。請稍後再試；若持續發生，請確認網路與設定的網址。 |
| Bridge budget reached | the agent bridge's own `tool-execution-timeout` (not produced by the app) | Relayed by the agent per the tool description (§4): 這次等待已到 AI 工具的上限，請再問一次。 |

The host name in the network message is the configured origin, read from `connections.list` at run time.

## 7. Owner policies, as applied

- **No time limits.** C3 has none; A11 tool jobs and this app's page jobs arm none (no `worker.timeoutMs`,
  `OEP_PLUGIN_TIMEOUT=0`); the only ends are the response, cancel (including the page's 停止), disable or uninstall,
  and shutdown. The
  session cleanup is count-based. The agent runtimes' existing MCP tool budgets (about 79 s) stay in 1.0.68 by owner
  decision and are removed later as a separate core change (§10, question 1).
- **No validation or refusal of content.** Questions are sent as typed; answers are returned whole (cut only at the
  frame, with a note); assistant lookup and the error mapping judge nothing.
- **No new gates.** Install preview (C2 permission), A5 grants and the Agents page checkboxes are the only controls.
  The 連線 card's notice about whose identity is used is information.
- **Public repo.** Synthetic host, assistant names and fixtures only. Live captures for the fixtures are anonymized
  before they are committed, and `npm run scan` must stay at 0 hits.

## 8. Tests (synthetic data only)

A **fake Onyx server** (Node `http` behind the C3 fake transport, origin `https://ai.example.test`) serves `/api/me`,
`/api/persona` (three synthetic assistants: 產品規格助理, 標準法規助理, 競品分析助理), `/api/llm/provider` (two fake models),
`create-chat-session`, `send-chat-message` and `delete-chat-session`, records every request, and can be told to answer
with a status, an error body, a delay that never ends, or a token echo.

- **List.** Refresh caches three assistants; exposing two makes `oep_aiassist_list` return exactly those two with
  descriptions and the default model, without a platform request.
- **Ask.** A question to 產品規格助理 creates one session and sends one message; the result has the answer, two
  citations (title and link; a third without link keeps its title; a duplicate link appears once) and the model.
- **Model override.** `model: "fake-model-b"` sends `llm_override` with that model; the owner's default is used when
  `model` is absent; neither is sent when both are absent.
- **Follow-up.** A second ask with the returned `conversation` sends to the same session id; a handle for another
  assistant starts a new session with `conversation_restarted: true`; a `send-chat-message` 404 on a known handle evicts
  it and answers from a new session with `conversation_restarted: true`, while a `create-chat-session` 404 gives the
  assistant-missing text.
- **401 and 403.** Each maps to its §6 text; the token does not appear in the text.
- **Platform error.** A reply with a "context window exceeded" error maps to the context-window text quoting the
  platform message; another error body maps to the generic platform text; 502 and 429 map to theirs.
- **Assistant missing.** An unexposed name, and a persona the platform answers 404 for, give the missing text with
  the exposed names.
- **Network.** A DNS failure, a refused connection and an OS `ETIMEDOUT` on the fake transport give `network-dns` /
  `network-unreachable` and the off-network text with the configured host; a name resolving to 127.0.0.1 gives
  `connection-address-blocked`; an expired test certificate gives `connection-tls-failed`; any other socket error gives
  `network-failed` and its text; a cross-origin redirect is refused and the fake second origin receives no request.
- **Cancel.** On a fake clock advanced by 24 h an ask to a server that never answers is still pending (no timeout);
  aborting the tool call's signal aborts the request at once, and the tool returns 已取消.
- **Session cleanup.** 21 asks without `conversation` leave 20 sessions on the fake server and delete the least
  recently used one; a failing `create-chat-session` evicts nothing; a delete that fails with 500 becomes
  `delete_failed`, does not count toward 20 (21 active-plus-failed rows still allow 20 active) and is retried on the
  next ask; more than 50 failed rows drop the oldest; an ask cancelled during `send-chat-message` leaves its session in
  the ledger and 清除 deletes it on the fake server; 清除 deletes all and empties the ledger; a stale or guessed handle
  never deletes a session the ledger does not hold; a ledger row whose `session_id` is `../x` or `1/2` is dropped
  without any request; handles of 1 000 asks are distinct and 22 URL-safe characters long.
- **Result size.** A fake answer of 300 KiB returns a result whose serialized size is under 256 KiB, with
  `truncated: true` and the 「（回覆過長，已截斷）」 ending; a small answer is returned whole.
- **Slot.** While a page 清除 job runs, an ask waits and starts after it; while an ask runs, a page 重新整理 is answered
  `runtime-busy`, and the page gets `jobs.changed` when the ask ends and its retry succeeds; the ask's job is stored
  with `dashboardRead` undefined and gets no generic OCR; a repository tool still runs beside a page job (side slot
  unchanged).
- **Page jobs and 停止.** On a fake clock advanced past 120 s (and then 24 h) a 重新整理 against a server that never
  answers is still running; 停止 ends it at once with 已取消. With ledger rows and an old host that hangs on DELETE,
  清除連線 then 停止 ends the 清除 job, `connections.clear` is still called, no further DELETE is sent, and the next job
  empties `sessions.json`. With a hung ask holding the main slot, 清除連線 gets `runtime-busy`, the notice offers
  「直接清除連線」, and pressing it clears the connection without any DELETE; the ledger is emptied by the next job.
- **Host change.** With ledger rows for `https://ai.example.test`, changing the base URL to a second fake origin, or
  clearing the connection, empties `sessions.json` on the next job, and neither fake server receives a DELETE.
- **Uninstall (A10).** Box unchecked: `plugin-data/oep.aiassist/` stays, a reinstall sees the cached assistants and
  exposure choices, and its first job empties `sessions.json` (no credential, no DELETE sent). Box checked: the folder
  is deleted and a reinstall starts empty. In both cases `OEP/APP/oep.aiassist/platform` is deleted.
- **Secret redaction.** With the fake token `tok-SYNTHETIC-0000`, a server that echoes it in the answer text, in a
  citation link, base64-encoded and percent-encoded returns `[redacted]` in all four places; the token never appears in
  worker env, frames, tool results, page data, `data/*.json`, logs or the §6 messages.
- **Grants and names.** The main agent gets both tools on first install; an agent without an `agent_app_access` row is
  not offered them; both carry `readOnlyHint: true`; `pack` accepts `oep_aiassist_*` for `oep.aiassist`.
- **A11.** A repository-free tool runs with no repositories in its input and no staging; the parser rejects `stage`
  without `repository` and still accepts existing repository tools unchanged; a tool job of an app without
  connections that calls `network.request` or `data.write` gets `runtime-forbidden`; `records.put` from a tool job
  without `writes: true` stays `runtime-forbidden`; the helper bridge's guidance no longer says app tools read only
  repositories.
- **A12.** Over the fake Telegram transport the main agent's turn is offered `oep_aiassist_list` and
  `oep_aiassist_ask` (today `[]`) and a call runs through the shared `runTool`; in a web or Telegram conversation with
  knowledge turned off, `oep_aiassist_*` are still offered and `oep_kb_*` are not.
- **End to end**, isolated OEP profile, fake Telegram transport and fake server: install, set the connection through
  the secure-dialog test hook, refresh, expose two assistants, ask from the web chat and from the main chat over fake
  Telegram (answer with links), ask a follow-up, uninstall with the box unchecked (credential gone, data kept),
  reinstall, uninstall with the box checked (data gone).
- **Owner acceptance** (company network, real platform, never recorded in the repo): ask three exposed assistants a
  question each from Telegram, one follow-up, one model override, and one ask off the company network; record the
  failure codes only.

## 9. Estimate (AI-agent time, no human buffers)

| Step | Time |
| --- | --- |
| A11 repository-free tool jobs with `network.request`/`data.*`, no tool-job timeout, tests | 1 h |
| C3 error codes (`network-dns`, `network-unreachable`, `connection-address-blocked`, TLS codes), on top of the 3 h moved C2–C3 line | 0.5 h |
| App worker: client, ledger and cleanup, error mapping | 1 h |
| Settings page: connection card, list with search, checkboxes, default model, refresh, 清除 | 1 h |
| Fake Onyx server and app tests | 1 h |
| End-to-end run (web chat and fake Telegram) | 0.5 h |
| A12 Telegram wiring of application tools and the knowledge-toggle fix, tests | 0.5 h |
| Extra review and fixes for this app in the 1.0.68 round | 0.5 h |
| **This app on top of the moved C1–C3** | **≈ 6 h** (revision 1: 5.5 h; A12 added) |

The revision-2 review fixes (slot, ledger order, error codes, result size, A11 manifest and `runTool` details) fit
inside the lines above. Moved from 1.0.69 to 1.0.68 without change: C1 schedules 1 h and C2–C3 connections 3 h (4 h
in all). So 1.0.68 grows by 10 h over revision 3 of DATA_APPLICATIONS (4 h moved plus these 6 h), from ≈ 16 h to
≈ 26 h, and 1.0.69 shrinks from ≈ 9 h to ≈ 5 h; totals in DATA_APPLICATIONS §7. No bound bot in 1.0.68 (owner).

## 10. Owner decisions (2026-12-18)

All six questions of revision 1 are answered (DECISIONS 2026-12-18 「公司 AI 助理 review fixes and owner answers」).

1. **Agent-runtime tool budgets.** The OpenCode broker (`opencode/broker-mcp.ts:184`) and the helper bridge
   (`help/helper-mcp.ts:18,79`, about 79 s) end any app tool call after a fixed budget and answer it themselves with an
   English `tool-execution-timeout` (`broker-mcp.ts:205-206`, `helper-mcp.ts:85-87`). **Decided:** keep them unchanged
   in 1.0.68; remove them later as a separate core change tested across helpers. Because the app cannot word that
   message, the tool description tells the agent to relay it in Traditional Chinese (§4); the bridge text is not
   localized. **For the later removal:** a chat or Telegram ask that hangs holds the app's main slot (A11). It can be
   cancelled from chat Stop, Telegram cancel, disabling or uninstalling the app, and shutdown, but not from the page:
   `jobs.cancel` checks the job's owner, and tool jobs are owned by `agent-tool`. While the ~79 s budget exists it ends
   such a wait; once it is removed, the same change must give the page a cancel path. No time limit may be added for
   this (owner policy). For example, the page's busy notice names the blocking job (「AI 正在詢問產品規格助理」) and
   offers 停止, which cancels that tool job through a page-owned call on the app's own main-slot job.
2. **Default exposure.** **Decided:** none, with 開放目前搜尋結果 for bulk exposure.
3. **Session cap.** **Decided:** 20 active sessions, count-based, no clock; 清除 on demand.
4. **App id.** **Decided:** `oep.aiassist` (display name 公司 AI 助理), tools `oep_aiassist_*`.
5. **Bound bot.** **Decided:** none in 1.0.68; the Skill-only 「AI 助理轉接」 template stays a possible later addition.
6. **Whose identity.** **Decided:** accepted with the connection card's notice only; no new gate.

7. **Uninstall and app data (A10).** **Decided (replaces revision 2's proposal to always delete it):** uninstall keeps
   `plugin-data/<app>/` by default, as the registry does today (`registry.ts:64`). The uninstall dialog
   (`apps/web/src/plugins.js:886-889`) adds an unchecked checkbox 「同時刪除這個應用程式的資料」, and only when it is
   checked is the folder deleted; a reinstall otherwise sees the data. Credentials of the app's connections are always
   deleted. `applications.uninstall-help` keeps saying the data is kept, adding "unless you tick the box". This app
   starts clean on its own after such a reinstall (§4, ledger bound to its host).
