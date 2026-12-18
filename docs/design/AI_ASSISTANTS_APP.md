# 公司 AI 助理 `oep.aiassist`: ask the company's self-hosted AI assistants from OEP

Design · 2026-12-18 · revision 1 · branch `t3/ai-assistants-app-design` (based on `f0e8a43`) · no product code.
Owner decision of 2026-12-18: build this data/tool application in **OEP 1.0.68**. It is §5 (5) of
[DATA_APPLICATIONS](DATA_APPLICATIONS.md) and uses its core changes (A4, A5, C2, C3) plus one new one (A11, below).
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
reach the assistants through the main agent with no extra bot. Answers come back as text plus citations (title and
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
- **Error codes added to C3** (moved into 1.0.68 with it): today a DNS failure and a refused connection both surface as
  a generic network failure. C3 maps `ENOTFOUND`/`EAI_AGAIN` to `network-dns` and `ECONNREFUSED`, `EHOSTUNREACH`,
  `ENETUNREACH`, `ECONNRESET` to `network-unreachable`, so an app can say "you are off the company network" (§6). These
  are codes only; no new behaviour.

## 3. Settings page

One page, three cards. All platform calls run in a page job of the app's worker (the page cannot call
`network.request` itself); results are cached in the app's own data folder (`data/assistants.json`,
`data/settings.json`) so the agent tools answer without a 7 s platform call.

1. **連線** – status from `GET /api/me`: 已連線（顯示平台上的使用者名稱）, 未設定, or the §6 message. Buttons 設定連線,
   清除連線, 測試連線. The card states plainly: 「透過 OEP 提問都以您的帳號送出；回覆可能引用只有您能看的文件，能與主代理
   對話的人（含 Telegram）都看得到回覆。」 (information, not a gate).
2. **助理** – the cached list (name, description) with a search box over name and description, 重新整理 (calls
   `GET /api/persona` and `GET /api/llm/provider`, shows 「上次更新：…」), and per assistant:
   - a checkbox 開放給 OEP;
   - an optional 預設模型 select (the models from `/api/llm/provider`; empty = the assistant's own default).
   Filters: 全部 / 已開放. Bulk: 開放目前搜尋結果 / 全部取消.
   **Default exposure: none.** On first open the page says 「尚未開放任何助理給 OEP，請勾選要讓 AI 使用的助理」. The owner
   can tick a handful or press 開放目前搜尋結果 with an empty search to open all of them; nothing is chosen for them,
   because which ~150 assistants matter is company knowledge the public package cannot hold.
   An assistant that disappears from the platform on refresh stays in `settings.json` but is shown 「平台上已不存在」 and
   is no longer listed to the agent; ticking it again is possible when it returns.
3. **平台上的對話** – 「OEP 目前在平台上保留 N 個對話」 and 清除 (deletes them all, §5). Failed deletes are listed with
   their error and retried by the next 清除 or ask.

## 4. Agent tools (A4, A5, A11)

Both are worker-backed **read** tools (no `writes`, `readOnlyHint: true`), named by the A4 rule: the app id is
`oep.aiassist` (working name `oep.ai-assistants`, see open question 4), so the prefix is `oep_aiassist_`. On first install the main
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
  it for a new topic. A handle for another assistant, or one OEP has already deleted, starts a new session and says so
  in the result (`conversation_restarted: true`).
- The answer text is returned whole; if the result would pass the tool frame, the answer is cut at the frame and
  ends with 「（回覆過長，已截斷）」 rather than refused.

**Follow-up and cleanup (decision).** Keep the session for follow-ups, bounded by count, not by time:
- The worker keeps a ledger in `data/sessions.json`: `{ handle, session_id, persona_id, created_at, last_used_at }`.
  The handle is a random id, not the platform id, so a stale handle from another install cannot touch a session OEP
  did not create.
- At most **20** sessions are kept. Creating the 21st deletes the least recently used one first
  (`DELETE /api/chat/delete-chat-session/{id}`). A failed delete stays in the ledger marked `delete_failed` and is
  retried on the next ask or 清除; it never blocks the answer.
- 清除 on the settings page, 清除連線, and a change of base URL delete every ledger session (best effort, failures
  listed). A change of base URL empties the ledger after the attempt, since the old platform may be unreachable.
- Uninstall (A10) removes the data folder and the credential. Sessions still on the platform at that point are only
  visible in the owner's own platform chat history; the uninstall dialog's generic list adds 「平台上可能仍有 OEP 建立
  的對話，請先在設定按清除」 when the app declares connections.
- Why not a time-based expiry: the owner's no-time-guard policy; a count bound keeps the platform tidy with no clock.
- Why not one-shot plus delete: the platform's follow-up context (earlier retrieval, the assistant's own memory of the
  thread) would be lost, and the agent would have to restate every earlier turn. One-shot remains what happens when the
  agent omits `conversation`, except that the session is kept until it falls out of the 20.

**Core change A11 (new, 1.0.68): repository-free tool jobs with connections.** Today `runTool`
(`plugins/runtime.ts:600-648`) requires every worker tool to be tied to a repository (`tool.repository`), and a tool
job may only call `repo.read` and `progress.emit` (`runtime.ts:1403`). A11:
- `agentTools[].repository` becomes optional. A tool without it gets input `{ format: "oep.app.tool/v1", tool, args }`
  with no repositories and no staging.
- A tool job of an app that declares `connections` may call `network.request` with a `connection` (C3; never the
  `outboundHosts` form) and `data.read`/`data.write` on the app's own data folder. These are not record writes, so the
  tool stays a read tool for grants (A5 `can_write` not needed) and MCP hints. Still no `records.*` writes, Git,
  `models.generate` or events.
- Like unattended jobs, a tool job arms no `worker.timeoutMs` and passes `OEP_PLUGIN_TIMEOUT=0`; its only bound is the
  tool call's `signal` (the agent turn's stop, Telegram's cancel, shutdown), which aborts the running
  `network.request`. The existing agent-runtime tool budgets are open question 1.
- Ledger writes: the app's single job slot serializes tool jobs (`slotFree`), so two asks never write `sessions.json`
  at once. A page job (清除) waits for the same slot.

## 5. Telegram

**Through the main agent (default, no setup).** A Telegram user who may already talk to the main agent asks 「請產品規格
助理說明 X 型號的頻寬」; the main agent calls `oep_aiassist_ask` and replies with the answer and the citation links. The
agent keeps the returned `conversation` handle in its own context for the follow-ups of that chat. Who may reach the
main agent is unchanged (existing account binding and allowlist).

**Bound bot (optional, default off).** Proposed for later, not built in 1.0.68 unless the owner asks: a bot template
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
| Assistant missing | name not among exposed ones; or platform 404 / "persona not found" on create | 找不到「X」助理，或它沒有開放給 OEP。可用的助理：…（最多 10 個）。若平台上剛新增，請到設定按「重新整理」並勾選。 |
| Context window | platform error text containing "context window" / "context length" / "maximum context" | 這個模型的內容長度上限不足以處理這次提問（平台回覆：…）。請改用其他模型（model 參數或設定中的預設模型），或縮短問題。 |
| Other platform error | an error field in a 200 reply, or HTTP 4xx other than above | AI 平台回覆錯誤：…（平台原文）。 |
| Platform down | HTTP 5xx | AI 平台暫時發生錯誤（HTTP 502）。請稍後再試，或請平台管理員確認。 |
| Rate limited | HTTP 429 | AI 平台目前請求過多，請稍後再試。 |
| Off the company network | C3 `network-dns`, `network-unreachable` | 連不到 AI 平台（ai.example.test）。平台若只在公司網路內，請確認這台電腦已連上公司網路或 VPN。 |
| Redirected elsewhere | C3 `connection-redirect` | AI 平台把要求轉到其他網址（常見於登入頁），OEP 已拒絕以保護權杖。請確認設定的網址是平台本身的網址。 |
| Certificate | C3 `connection-certificate-untrusted` | 無法確認 AI 平台的憑證。請請 IT 把公司憑證安裝到 Windows。 |
| Too large | C3 `network-response-limit` | AI 平台的回覆超過 8 MiB，無法讀取。 |
| Cancelled | the job's signal | 已取消。 |

The host name in the network message is the configured origin, read from `connections.list` at run time.

## 7. Owner policies, as applied

- **No time limits.** C3 has none; A11 tool jobs arm none; the only ends are the response, cancel and shutdown. The
  session cleanup is count-based. (The agent runtimes' existing MCP tool budgets are open question 1.)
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
  assistant starts a new session with `conversation_restarted: true`.
- **401 and 403.** Each maps to its §6 text; the token does not appear in the text.
- **Platform error.** A reply with a "context window exceeded" error maps to the context-window text quoting the
  platform message; another error body maps to the generic platform text; 502 and 429 map to theirs.
- **Assistant missing.** An unexposed name, and a persona the platform answers 404 for, give the missing text with
  the exposed names.
- **Network.** A DNS failure and a refused connection on the fake transport give `network-dns` /
  `network-unreachable` and the off-network text with the configured host; a cross-origin redirect is refused and the
  fake second origin receives no request.
- **Cancel.** On a fake clock advanced by 24 h an ask to a server that never answers is still pending (no timeout);
  aborting the tool call's signal aborts the request at once, and the tool returns 已取消.
- **Session cleanup.** 21 asks without `conversation` leave 20 sessions on the fake server and delete the least
  recently used one; a delete that fails with 500 is marked and retried on the next ask; 清除 deletes all and empties
  the ledger; a stale handle never deletes a session the ledger does not hold.
- **Secret redaction.** With the fake token `tok-SYNTHETIC-0000`, a server that echoes it in the answer text, in a
  citation link, base64-encoded and percent-encoded returns `[redacted]` in all four places; the token never appears in
  worker env, frames, tool results, page data, `data/*.json`, logs or the §6 messages.
- **Grants and names.** The main agent gets both tools on first install; an agent without an `agent_app_access` row is
  not offered them; both carry `readOnlyHint: true`; `pack` accepts `oep_aiassist_*` for `oep.aiassist`.
- **A11.** A repository-free tool runs with no repositories in its input; a tool job of an app without connections
  that calls `network.request` or `data.write` gets `runtime-forbidden`; `records.put` from a tool job without
  `writes: true` stays `runtime-forbidden`.
- **End to end**, isolated OEP profile, fake Telegram transport and fake server: install, set the connection through
  the secure-dialog test hook, refresh, expose two assistants, ask from the web chat and from the main chat over fake
  Telegram (answer with links), ask a follow-up, uninstall (credential and data gone).
- **Owner acceptance** (company network, real platform, never recorded in the repo): ask three exposed assistants a
  question each from Telegram, one follow-up, one model override, and one ask off the company network; record the
  failure codes only.

## 9. Estimate (AI-agent time, no human buffers)

| Step | Time |
| --- | --- |
| A11 repository-free tool jobs with `network.request`/`data.*`, no tool-job timeout, tests | 1 h |
| C3 `network-dns` / `network-unreachable` codes (inside the moved C2–C3 line) | 0.5 h |
| App worker: client, ledger and cleanup, error mapping | 1 h |
| Settings page: connection card, list with search, checkboxes, default model, refresh, 清除 | 1 h |
| Fake Onyx server and app tests | 1 h |
| End-to-end run (web chat and fake Telegram) | 0.5 h |
| Extra review and fixes for this app in the 1.0.68 round | 0.5 h |
| **This app on top of the moved C1–C3** | **≈ 5.5 h** |

Moved from 1.0.69 to 1.0.68 without change: C1 schedules 1 h, C2–C3 connections 3 h. Release totals are in
DATA_APPLICATIONS §7: 1.0.68 ≈ 25.5 h, 1.0.69 ≈ 5 h. Optional bound bot (§5): +0.25 h, not in the totals.

## 10. Open questions for the owner

1. **Agent-runtime tool budgets.** The OpenCode broker (`opencode/broker-mcp.ts:184`) and the helper bridge
   (`help/helper-mcp.ts:18,79`, about 79 s) still end any app tool call after a fixed budget. A 2–7 s answer is far
   inside it, but a slow platform answer would end as `tool-execution-timeout`. *Recommendation:* keep them unchanged in
   1.0.68 (the broker note says raising its budget once broke external-helper delegation turns) and have this app
   report a budget hit as 「這次等待已到 AI 工具的上限，請再問一次」; removing them for app tools is a separate core
   change to test across helpers.
2. **Default exposure.** *Recommendation:* none, with 開放目前搜尋結果 for bulk; the owner ticks what OEP may use.
3. **Session cap.** *Recommendation:* 20 kept sessions, count-based, no clock; 清除 on demand.
4. **App id.** The A4 rule derives the tool prefix from the id's last segment; the working id `oep.ai-assistants`
   would give `oep_ai-assistants_*`, which has a hyphen and does not match the requested `oep_aiassist_*`.
   *Recommendation:* use the id `oep.aiassist` (display name 公司 AI 助理), so the rule gives `oep_aiassist_*` with no
   exception; the id is internal and never shown.
5. **Bound bot.** *Recommendation:* not in 1.0.68; add the Skill-only 「AI 助理轉接」 template later if Telegram users want
   a direct line to one assistant.
6. **Whose identity.** Every ask uses the owner's PAT, so answers may cite documents only the owner may see, and
   anyone allowed to chat with the main agent (including on Telegram) sees them. *Recommendation:* accept with the
   connection card's notice and the existing allowlist and A5 grants; no new gate.
