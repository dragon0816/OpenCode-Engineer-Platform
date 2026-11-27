# 外掛收件規則 / Plugin intake rules

2026-11-27 · OEP 1.0.14

## 給擁有者的摘要

同事在外掛清單宣告能接收的來源、檔案或網址條件，以及收到後要執行的工作。安裝確認畫面會顯示規則、來源及處理方式。Telegram 仍使用擁有者已驗證的私人聊天室和助理綁定，外掛只取得該筆工作所需的內容。網頁收件從外掛頁選擇檔案或輸入網址。排程和主助理交辦沿用既有的入口及授權。

如果有數條適用規則，OEP 先依優先順序與預設規則選擇，仍無法判斷就請擁有者選擇。如果缺少設定或外掛暫停，OEP 會保留該筆資料供續行。BI 知識庫沿用原有目標、補件、排程、進度和人工審核。擁有者在私人 BI bot 傳入的完整公開 HTTPS 網址仍只授權該次收件。

## Manifest contract

`oep.plugin/v1` accepts an optional `components.intake` array. Each entry uses the `oep.plugin.intake/v1` format and an ID under the plugin's namespace. The optional `permissions.intakeSources` list grants the corresponding sources. Package validation checks both the operation and the specific worker grant, requires `sourceBroker: "approved-sources"`, and rejects unsupported sources, selectors, matchers, settings and handlers. Install and update previews expose the rules on the existing archive-digest-bound consent screen. Older manifests are valid without the optional fields.

| Field | Contract |
| --- | --- |
| `format`, `id`, `description` | Format above, distinct namespaced ID and plain-text `en` / `zh-TW` descriptions. |
| `sources` | Nonempty list of `telegram`, `web`, `schedule`, `delegation`. `telegram` and `delegation` select the receiving `assistant`. Telegram can also specify an exact `account`. `web` selects a declared `page`. `schedule` represents an existing authorized schedule that submits a normalized item with an explicit plugin target. |
| `match` | `kinds` contains one or more of `url`, `file`, `text`. Optional `schemes` and `hosts` apply to URLs, and `extensions` and `mimeTypes` apply to files. Host patterns use exact DNS names or `*.example.test` for subdomains. Explicit matcher dimensions combine with AND, values within one dimension combine with OR. `maxBytes` may lower the host limit. An unknown MIME fails a MIME-restricted rule. |
| `handler` | Same-plugin declared Python `worker`. The bundled BI document worker can additionally select the host's `bi` pipeline to preserve its ledger, progress, review and extraction path. |
| `settings` | Optional array of bounded string settings with `key`, localized `label`, `required` and optional `default`. Persisted owner settings override defaults. The BI pipeline obtains existing target and domain settings from the host. |
| `priority`, `default` | Priority is an integer from −1000 through 1000, defaulting to zero. The highest priority tier wins. Its sole default wins a tie. Otherwise the owner chooses among the tied rules. |

## Host routing and lifecycle

- The adapter makes the intake envelope from an authenticated entry point. Telegram uses the verified account, assistant, binding revision and conversation from the channel spool. Web uses an owner-authenticated plugin page grant. Schedules use the existing configured target and work receipt. Delegation uses the authorized main-to-assistant work item and existing handoff restrictions. A manifest cannot create accounts, source grants, a filesystem watcher or a network schedule. The current scheduled BI inbox drains sources already collected by Telegram. Folder and URL producers can submit through the same dispatcher where an authorized host scheduler provides them.
- The dispatcher records event identity, source provenance, candidate or selected rule, settings state, job outcome and reason in the workbench database. BI continues to use its existing intake and document ledgers. Deduplication uses the producer's stable event key. Settings and choice submissions are scoped to the pending receipt and its original audience. Telegram choice buttons carry an opaque receipt and a candidate index. Web shows the same candidates on the plugin page. The first version uses deterministic choices. An optional host-provided AI selector may later recommend a candidate from eligible rule descriptions, with owner confirmation for uncertain choices and no disclosure of confidential content.
- Missing settings park a receipt and prompt the owner. The owner can provide settings in the workbench and resume. Disabled or unavailable handlers park eligible receipts. A resumed receipt rechecks the original binding, current owner consent, selected rule, handler and limits. Work interrupted after dispatch requires reconciliation before a retry to avoid duplicating effects. BI keeps its existing receipt and resume controls, including stable review IDs and target selection.
- Generic workers receive a versioned work request with an opaque selected-source handle, input kind and resolved settings. For a URL that handle refers to the normalized HTTPS URL string. A worker can use its approved write or review brokers to leave an output for the owner. Workers run through the existing bounded Python runtime and source broker. Worker progress updates feed Telegram's existing typing and progress projection or the Web intake receipt. Broker permissions and confidential source restrictions apply to each job. The host retains Telegram credentials and callback and binding details.
- Treat filenames, URLs, text, media types and rule descriptions as untrusted. Normalize identifier and URL metadata, enforce byte bounds at admission and during download, and validate HTTPS origins through the existing source policy before a host fetch. URL matching alone confers no fetch authorization. Keep input bodies within the host's approved-source pipeline. Audit identifiers, rule decisions and safe status codes. Owner approval and publication remain separate operations.

See [Knowledge plugin design](PHASE3G_KNOWLEDGE_PLUGIN_DESIGN.md) and [owner decisions](../DECISIONS.md).
