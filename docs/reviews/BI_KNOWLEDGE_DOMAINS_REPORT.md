# BI knowledge domains and HTML conversion

BI Knowledge 1.3.0 adds a domain registry per knowledge base. Owners can define domains at creation, import AEP schema and working-home definitions, and rename a domain while keeping its ID. New knowledge bases without supplied domains start with AEP's four default working domains. Existing cards without domain metadata appear under **未分類 / Unclassified**. Existing drafts keep their saved work and evidence.

**輸入與轉檔 / Data input** supports a source-level hint or automatic assignment. Automatic ingest uses the card's verified quotes and records the reason for a single match, multiple matches, or no match. An owner can change an accepted candidate in Ingest or in a pending review. Dashboard and Cards can filter by domain. Domain labels in verified assistant citations come from the published card revision.

HTML conversion prefers the article within the main region and keeps its headings and paragraphs as Markdown. It suppresses common article controls and page chrome. The synthetic news fixture yields three titled segments and retains `#limit` and `#measurements` as citation locators. Fresh HTML conversions use the new cache format. Saved conversion checkpoints continue to use their original projections.

Selecting an export in **來源 / Sources** adopts its referenced or latest supported schema template. The knowledge base keeps that default for later sources. **類別與規則 / Schema and rules** shows the adopted filename, version, card type, fields, and editable rules. Owners can import and choose another template. The manual import picker accepts the export root or its `schemas` directory, names both locations, and explains the expected selection when no supported definitions are found.

The main workflow shows the effective domain and run results. Domain management, source hints, schema selection, and candidate domain edits use the right-hand attachment panel. An ingest override made after automatic validation reruns the benchmark before submission. Selecting a different imported template for later builds preserves the existing review's template and evidence. A newer revision of the same template, a vault-wide schema change, or a different published base invalidates a stale decision.

The [design](../design/BI_KNOWLEDGE_DOMAINS.md) maps the AEP implementation to OEP. The domain registry uses the existing plugin workspace database. The 1.3.0 package also needs the host changes in this branch for the domain controls. The upgrade test builds the actual 1.2.3 package from the starting Git revision, opens a conversion checkpoint after a consented upgrade, and resumes ingestion. The working-export case checks an AEP home label alongside its original draft card and evidence.

## Gate follow-up

- The saved-schema lookup added for BI template defaults also let legacy drafts publish under a superseded schema. Approval and publication now check the active base and schema in the same transaction as the state change. The historical lookup still supports comparison, and an independent imported template remains usable when the owner switches defaults. The tests exercise stale decisions, stale publications, and a superseded template followed by a default switch.
- The reported standard-root browser failure reached review for the PDF. An already owner-assigned card could satisfy the domain check immediately after changing the picker. Approve could then send the previous edit revision while the domain save was in flight. The review panel disables all mutation buttons through the save and refresh. The browser test verifies that Approve is disabled during the edit and checks approval, publication, and citations.
- The 120-character Windows data root exposed a separate PDF conversion failure. Node staged `pypdf` successfully. With Windows long paths disabled, the worker's standard import failed on a module at 262 characters. A direct import succeeded using the same files with the Windows extended-length prefix. The worker bootstrap now uses extended-length paths for staged package and dependency imports, including workers installed from the previous BI package.
- The original Telegram failure stack ended at `JSON.parse` in the synthetic provider, which predates this branch. Rebinding and shutting down a poll can leave the fixture with an incomplete HTTP request. The fixture ignores cancelled, incomplete requests and still parses every complete request. A loopback probe confirmed that cancelling after the headers arrived left an incomplete request with zero body bytes.

## Verification

Verification used Windows x64, Node 24.14.1, npm 11.11.0, and a Python 3.12.7 verification venv. Each command received a fresh `OEP_DATA_DIR` from `mktemp -d` under the normal Windows `%TEMP%`. For the long-path run, a nested directory extended the data root to 120 characters while Windows long paths were disabled. The test processes put the venv first on `PATH` and set `OEP_PYTHON`. Chromium covered zh-TW and en, and tested the picker's purpose and selected paths through the picker broker. Gateway, HTTPS source, working export, and Telegram data were synthetic.

| Gate | Result |
| --- | --- |
| `lint`, `typecheck` | Passed |
| `npm test` | 144 passed |
| `test:ingest` | 16 passed |
| `test:telegram` | 8 passed on each of two post-fix runs |
| `test:knowledge` | 15 passed |
| `test:e2e:knowledge` | 1 passed |
| `build:plugin:bi` | Built BI Knowledge 1.3.0 |
| `test:e2e:bi-plugin` | 3 passed in each of two standard-root runs and in the 120-character-root run. The optional owner-export case was skipped in all three. |
| `test:bi-parity` | 2 passed, including scheduled Telegram intake |
| `test:bi-extraction` | 3 passed, including HTML, AEP field rules, and both import paths |
| `test:bi-ocr` | 3 passed at both root lengths, including PDF OCR in the installed plugin |
| `test:plugins` | 9 passed |
| `test:e2e:browser` | Passed |
| `build:release` | Built the Windows x64 release archive |
| `scan` | Passed with zero findings |

## Chromium walkthrough

| View | zh-TW | en |
| --- | --- | --- |
| Knowledge-base domains | [Sources](../validation/bi-ux/zh-TW-1.png) | [Sources](../validation/bi-ux/en-1.png) |
| Source hint and conversion | [Data input](../validation/bi-ux/zh-TW-2.png) | [Data input](../validation/bi-ux/en-2.png) |
| Candidate domain and evidence | [Ingest](../validation/bi-ux/zh-TW-3.png) | [Ingest](../validation/bi-ux/en-3.png) |
| Adopted structure and field rules | [Schema and rules](../validation/bi-ux/zh-TW-schema.png) | [Schema and rules with folder guidance](../validation/bi-ux/en-schema.png) |
| Benchmark results | [Benchmark](../validation/bi-ux/zh-TW-4.png) | [Benchmark](../validation/bi-ux/en-4.png) |
| Domain changed in review | [Review](../validation/bi-ux/zh-TW-5.png) | [Review](../validation/bi-ux/en-5.png) |
| Published result | [Publish](../validation/bi-ux/zh-TW-6.png) | [Publish](../validation/bi-ux/en-6.png) |
| Domain counts and cards | [Dashboard](../validation/bi-ux/zh-TW-dashboard.png), [Cards](../validation/bi-ux/zh-TW-cards.png) | [Dashboard](../validation/bi-ux/en-dashboard.png), [Cards](../validation/bi-ux/en-cards.png) |
