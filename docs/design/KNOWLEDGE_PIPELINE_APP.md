# Knowledge pipeline Application

Design · 2026-12-17 · branch `t3/kb-independence-design` (based on `21875fc`) · no product code changes · target
**OEP 1.0.66**, new Application **Knowledge 1.0.0** (`oep.knowledge`). Replaces
[KNOWLEDGE_APP_INDEPENDENCE](KNOWLEDGE_APP_INDEPENDENCE.md) (superseded, kept as background and as the removal
checklist for the legacy code).

## 0. Goal and scope (owner, 2026-12-17)

- The Application's job is the **pipeline**, not answer quality. How good the answers are depends on the
  data-processing Skill and the question Skill; both are out of scope for this phase.
- **Simplicity first.** Users found the current Knowledge-Base too complex.
- The pipeline:
  1. take raw data plus a domain data-processing Skill, or cards that were already made plus the raw data they cite;
  2. put raw data and cards at fixed places;
  3. check every card against one fixed format and the Skill's tags and sections, and reject a card that does not
     conform, with a clear reason;
  4. build a relational SQLite database from the cards;
  5. give agents retrieval tools: find cards by tag or relation, read a card, read its raw data. They only retrieve.
- **Frozen as legacy, removed later:** Knowledge-Base 1.2.x and everything it does beyond this pipeline (review and
  approval, publish, benchmark, AI repair, extraction-helper choice, knowledge server and Git sharing, the Telegram
  inbox, the old Q&A), and BI Knowledge 1.9.8. The step-3 commits (`f875e1e`, `16302f4`, `83bf261`) are not merged.
- **Boundary.** The Application shares only the communication interface and installation with OEP. Its Skills, prompts,
  UI, help, i18n, tests and build live in the Application.

Terms: **app** = the new Application `oep.knowledge`; **core** = OEP; **KB** = one knowledge base; **worker** = the
app's Python worker, run per job in OEP's existing sandbox; **helper** = an external agent CLI (Claude Code, Codex).

## 1. User flow

Two screens and one panel, all inside the app's page. Granting a KB to an agent uses the existing Agents page in core.

```text
┌ 知識庫 ─────────────────────────────────────────────────────────────┐
│ [+ 新增知識庫]                                                      │
│                                                                     │
│ 名稱                 卡片   原始資料   最後更新        狀態          │
│ Example instruments   128       34   2026-12-17 10:02  可查詢        │
│ Example procedures     41        9   2026-12-16 16:40  索引重建中…   │
└─────────────────────────────────────────────────────────────────────┘

┌ 新增知識庫 ───────────────────────────────┐
│ 名稱      [Example instruments        ]   │
│ 處理 Skill [選擇 SKILL.md…]  ✓ 3 種標籤、2 個段落 │
│                           [取消] [建立]   │
└───────────────────────────────────────────┘

┌ Example instruments ─────────────────────────────── [? 說明] [⋯] ┐
│ ① 加入原始資料   [選擇檔案或資料夾…]  用 [Claude Code ▾] 處理  [開始] │
│ ② 匯入已做好的卡片 [選擇卡片與原始資料…]                  [匯入] │
│                                                                   │
│ 上一次：12 張接受，2 張退回  [查看退回原因]   [撤銷上一次]        │
│   ✗ x100-noise.md  缺少必填標籤 topic                              │
│   ✗ x200-spec.md   引用的原始資料 raw/9f3a…-x200.pdf 不存在         │
│                                                                   │
│ 標籤 [product: X100 ✕] [topic ▾]       搜尋標題 [          ]       │
│ X100 calibration interval      product: X100 · topic: calibration │
│ X100 front panel overview      product: X100 · topic: interface   │
└───────────────────────────────────────────────────────────────────┘
```

- Clicking a card opens a read-only side panel: header (id, title, tags, relations), sections, and its raw-data
  references, each opening the raw file in OEP's reader.
- `⋯` holds: change Skill, rebuild index, open the repository folder, delete the KB.
- `?` is the app's own help (inside the page, en and zh-TW).
- There is no review step: a card that passes the check is accepted and committed. A wrong card is fixed by importing a
  corrected card (②) or undone with 撤銷上一次.

## 2. Card format and Skill contract

### 2.1 Card format `oep.card/1`

A card is one UTF-8 Markdown file `cards/<id>.md`: YAML front matter, then fixed sections.

```markdown
---
format: oep.card/1
id: x100-calibration-interval
title: X100 calibration interval
tags:
  product: [X100]
  topic: [calibration]
relations:
  - type: part-of
    card: x100-overview
raw:
  - path: raw/9f3a2c71d0b4-x100-user-manual.pdf
    sha256: 9f3a2c71d0b4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0
    locator: p. 12
---

## Summary
The X100 is calibrated every 18 months.

## Evidence
> Recommended calibration interval: 18 months. [raw 1, p. 12]

## Specifications
| Property | Value |
| --- | --- |
| Calibration interval | 18 months |
```

| Part | Rule |
| --- | --- |
| `format` | exactly `oep.card/1` |
| `id` | lowercase ASCII `a-z0-9-`, 1–80 characters, unique in the KB, equal to the file name |
| `title` | 1–200 characters, one line |
| `tags` | a map: each key is a tag the Skill declares; each value is a list of strings; required tags present; closed-vocabulary values from the Skill's list; `multiple: false` tags have one value |
| `relations` | optional list of `{ type, card }`; `type` declared by the Skill; `card` is an id (it may name a card not yet imported; the index marks it unresolved) |
| `raw` | 1 or more `{ path, sha256, locator? }`; the file exists under `raw/` and its SHA-256 matches |
| `## Summary` | required, first section, 1–2,000 characters |
| `## Evidence` | required, second section; each quote ends with `[raw <n>…]` naming an entry of `raw` |
| Skill sections | then the Skill's declared sections, in its order; required ones present; no undeclared `##` section |

The format is the app's own contract; a later `oep.card/2` gets its own validator and the index records which format
each card has.

### 2.2 The data-processing Skill

The user supplies one `SKILL.md` per KB, stored in the KB at `skill/SKILL.md`. Its front matter is the machine part,
the body is the instructions.

```markdown
---
name: example-instrument-specs
description: Turns example instrument manuals into one card per specification topic.
card-format: oep.card/1
tags:
  product: { required: true, multiple: true }
  topic: { required: true, values: [calibration, interface, safety, specifications] }
relations: [part-of, replaces, see-also]
sections:
  - { name: Specifications, required: false }
  - { name: Procedure, required: false }
---
Make one card per product and topic. Quote the manual word for word in Evidence …
```

- `tags` declares the vocabulary: open (any value) or closed (`values`), `required`, `multiple`.
- `relations` declares relation types; `sections` declares the domain sections after Summary and Evidence.
- The app checks the Skill when it is chosen (parse, names valid, no reserved section names) and shows 「✓ 3 種標籤、2
  個段落」 or the reason it cannot be used.

### 2.3 How the app runs the Skill (path ① only)

1. The worker converts each raw file to text with its existing converters (`document.py`: PDF, Office, HTML, text).
2. The app's runner prompt (app-owned, in the payload) plus the card format spec, the Skill, the converted text and the
   raw file's path and SHA-256 go to the chosen processor:
   - **Helper** (Claude Code or Codex): one `helpers.run` per raw file; the helper writes card files into its output
     folder.
   - **Gateway model**: `models.complete` per chunk of converted text; the worker assembles card files (Q1).
3. Every produced card goes through the same check as an imported card (§2.1). Accepted cards and their raw files are
   committed (§3); rejected ones are listed with reasons and not stored.

Path ② (cards handed in) skips steps 1–2.

## 3. Repository layout and commit policy

One Git repository per KB, in the app's data folder: `<DATA>/plugin-data/oep.knowledge/kb/<kb-id>/`.

```text
kb.json                 { "format": "oep.kb/1", "id", "title", "about", "created" }
.gitignore              .index/
skill/SKILL.md
raw/<sha256 first 12>-<safe name>.<ext>     e.g. raw/9f3a2c71d0b4-x100-user-manual.pdf
cards/<id>.md
.index/index.sqlite     not committed (§4)
```

- **Raw names.** `<safe name>` is the original file name lowercased, non `a-z0-9.-` characters replaced by `-`, at most
  80 characters. The hash prefix makes names unique and stops duplicates: the same content imported twice maps to the
  same file. Cards cite raw data by this path **and** the full SHA-256; the check compares both.
- **Card ids** are the file names; a card imported with an existing id replaces that card (shown as 「更新」 in the
  result).
- **Commits.** Core runs Git (the app has no Git and no folder access, §6). One commit per accepted batch, made only
  after the whole batch is checked: `Add 12 cards, update 1, from 3 raw files`; a Skill change is its own commit.
  Author `OEP Knowledge <knowledge@oep.invalid>`. Nothing rejected is committed. History is never rewritten;
  「撤銷上一次」 makes a revert commit. No remotes in this phase (sharing is a frozen legacy feature).
- **Why the KB lives in the app's data folder** and not in a folder the user picks: no ACL grants or grant ledger are
  needed, and deleting the app's data deletes the KBs (Q3). 「開啟資料夾」 opens it read-only in Explorer for people who
  want to look at the files or copy the repository.

## 4. SQLite index

**Decision: rebuildable, not committed.** It is derived from `cards/` and `raw/`, so it carries no information of its
own; committing a binary that changes on every import bloats history and produces unreadable diffs; and a rebuild of a
few thousand cards takes seconds. The index records the commit it was built from.

```sql
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
  -- format 'oep.kb-index/1', card_format, built_from (commit id), skill_sha256, built_at
CREATE TABLE cards (id TEXT PRIMARY KEY, title TEXT NOT NULL, path TEXT NOT NULL, sha256 TEXT NOT NULL,
  summary TEXT NOT NULL) STRICT;
CREATE TABLE sections (card_id TEXT NOT NULL REFERENCES cards(id), ord INTEGER NOT NULL, name TEXT NOT NULL,
  body TEXT NOT NULL, PRIMARY KEY (card_id, ord)) STRICT;
CREATE TABLE tags (id INTEGER PRIMARY KEY, name TEXT NOT NULL, value TEXT NOT NULL, UNIQUE (name, value)) STRICT;
CREATE TABLE card_tags (card_id TEXT NOT NULL REFERENCES cards(id), tag_id INTEGER NOT NULL REFERENCES tags(id),
  PRIMARY KEY (card_id, tag_id)) STRICT;
CREATE TABLE relations (from_id TEXT NOT NULL REFERENCES cards(id), type TEXT NOT NULL, to_id TEXT NOT NULL,
  resolved INTEGER NOT NULL, PRIMARY KEY (from_id, type, to_id)) STRICT;
CREATE TABLE raw (path TEXT PRIMARY KEY, sha256 TEXT NOT NULL, bytes INTEGER NOT NULL, media_type TEXT NOT NULL) STRICT;
CREATE TABLE card_raw (card_id TEXT NOT NULL REFERENCES cards(id), n INTEGER NOT NULL, raw_path TEXT NOT NULL
  REFERENCES raw(path), locator TEXT, PRIMARY KEY (card_id, n)) STRICT;
CREATE INDEX card_tags_tag ON card_tags (tag_id);
CREATE INDEX relations_to ON relations (to_id);
```

- **When.** After every commit (import, undo, Skill change), and whenever `meta.built_from` differs from the
  repository's current commit (checked by core before a tool call, §5). A button 「重建索引」 forces it.
- **How.** A worker job reads the committed cards and raw list, builds `index.sqlite.new` from scratch, and core
  renames it over the old file. A failed build keeps the old index and shows the reason; tools keep answering from the
  old index and say which commit it reflects.

## 5. Agent query tools

| Tool | Input | Output |
| --- | --- | --- |
| `oep_kb_list` | — | the KBs granted to this agent: `id`, `title`, `about`, tag names with their values and card counts, relation types |
| `oep_kb_find` | `kb`; `tags` `{ name: [values] }` (all names must match, any value per name); optional `related: { type?, card }`; optional `title` (words in the title); `limit` (default 20) | cards: `id`, `title`, `tags`, `summary` |
| `oep_kb_read_card` | `kb`, `id` | the card file, its parsed header, and the ids and titles of related cards both ways |
| `oep_kb_read_raw` | `kb`, `path`, optional `locator` or `offset` | the raw file's text (converted as in §2.3) from that position, paged, with `next` when more remains |

- Outputs stay within the existing tool-result size limit of the agent runtime; long text is paged with `next`, so no
  new limit is added.
- **How they reach agents.** The manifest declares them (`components.agentTools`: name, input schema, description, the
  worker that answers). Core offers them on the broker MCP to agents that have a grant for one of the app's KBs, the
  same way knowledge tools are offered today, including external helpers through the per-run helper bridge. A call
  becomes a worker job `{ tool, args, grantedKbs }`; core stages that KB's `index.sqlite` (rebuilt first if stale)
  and answers `repo.read` from the job for cards and raw files.
- **Grants.** The app publishes its KB list to core (`catalog.publish`) whenever it changes; the existing per-agent
  knowledge grant UI on the Agents page lists them. Tool descriptions say the tools only retrieve; there is no
  knowledge-first guidance or answer model in this phase.

## 6. Runtime and the OEP interface

### 6.1 Runtime: the existing Python worker plus the page

No long-lived service. The page (sandboxed frame, existing bridge 1.0) holds the UI and flow; the worker (per job,
existing sandbox: AppContainer, Job object, no network, staged inputs and outputs) does conversion, Skill runs,
checking, index builds and tool calls. Core keeps Git and file storage for the app's repositories behind the calls
below. This needs none of the sandbox changes the superseded design required (persistent profile, child processes,
folder ACLs). The cost is a worker start per tool call; S0 measures it (risk in §10).

### 6.2 Interface calls

Existing calls kept as they are: page `jobs.*`, `sources.pick` (native file and folder dialog; core stages the picked
files into the job), `viewer.*`, `nav.open` (OEP reader for raw files), `notify.*`; worker `progress.emit`.

New or changed, each the minimum this pipeline needs:

| Call | Side | Why it cannot be in the app |
| --- | --- | --- |
| `repo.list`, `repo.read` | worker → core | read files of the app's own KB repositories; the worker has no persistent folder access |
| `repo.stage` (write or remove files in the job's change set), `repo.commit { message }`, `repo.revert { commit }` | worker → core | store files and commit them with Git; Git and the data folder are core. Applies only to `plugin-data/oep.knowledge/kb/*`, `.index/` written without a commit |
| `helpers.list`, `helpers.run` | worker → core | run Claude Code or Codex on staged inputs with the Skill and runner prompt, collect an output folder; the CLIs, their sign-in and sandbox profiles are core. Reuses the staged run behind `biHelperRun` (no Knowledge code), with the step-3 review requirements R1 and R2 of the superseded design (§3.4 there): distinct probe-failure reasons and typed failures |
| `models.complete` | worker → core | Gateway model for the Gateway processor; existing call. Its per-job caps (8 calls, 4,000-character prompt, 24 KB in and out) cannot hold a Skill and a document chunk: Q1 |
| `catalog.publish` | page → core | tell core which KBs exist (id, title, about) for the agent grant list |
| `components.agentTools` (manifest) and tool calls as worker jobs | installation, core → worker | agents run in core |

Nothing else: no service channel, no `net.request`, no `git.remote`, no signing, no schedules, no channels, no
credential calls.

### 6.3 Security and rules

- No new permission, approval or classification gate: the new manifest parts (`agentTools`) appear in the existing
  install consent; granting a KB to an agent uses the existing grant UI.
- No new time or turn limit: worker jobs keep the manifest's `timeoutMs`; helper runs keep their existing limits and
  ten-minute cap; tool outputs use paging within the existing tool-result limit.
- The app never sees credentials; it has no network; it reads and writes only its own repositories through core.
- Helper runs follow the owner's 2026-12-16 Knowledge exception (confidential text may go to the chosen helper); the
  secret check and input limit stay.

### 6.4 Versions

`oep.knowledge` 1.0.0, `format: "oep.app/v1"`, `oepCompatibility: "0.0.0 || >=1.0.66 <2.0.0"`. OEP 1.0.65 and older
refuse it at preview (unknown `agentTools` key and the range). Later versions of the app are imported like any
Application; the card and index formats carry their own version (§2.1, §4).

## 7. Legacy

- **Knowledge-Base 1.2.x (`oep.kb-sources`) and BI Knowledge 1.9.8 stay installed and working, side by side** with the
  new app (a different id, separate data). Their core code stays untouched: `apps/adapter/src/bi/*`,
  `packages/knowledge`, `knowledge-sources`, `knowledge-git`, `knowledge-attachments`, the `bi.*` runtime methods, the
  Telegram inbox, `oep_knowledge_ask`/`oep_bi_query`, the review page, the knowledge server client.
- **Frozen** means: no new features, no version bumps; only fixes for data loss or security, each with the owner's OK.
  Knowledge-Base rounds stop at 1.2.20 (1.2.21 is not built). The legacy apps are labelled 「舊版」 in Applications, as
  BI is today, and new users are sent to the new app.
- **Removal, later and separate:** after the owner's OK, one release removes both legacy apps and their core code, using
  the inventory of the superseded design (§1 there) as the checklist and its boundary check (core imports no Knowledge
  module). Before that, old KBs need a way out: Q2.

## 8. Tests and release gates

- **App tests** (in the app's tree, run by the app's build): card check (every rule of §2.1, one synthetic file per
  rejection reason), Skill parsing, raw naming and duplicates, index build (schema, tag and relation queries, stale
  detection), each tool's output on a synthetic KB.
- **Core contract tests:** `repo.*` (stays inside `kb/*`, one commit per batch, revert, `.index/` uncommitted, path
  escapes refused); `agentTools` parsing and offering only with a grant; tool call → worker job → result; `helpers.*`
  for apps including R1 and R2; `catalog.publish`.
- **End to end:** install the app, create a KB with a synthetic Skill, import synthetic cards and raw data (path ②),
  see accepted and rejected cards, and have the main assistant (fake model) call `oep_kb_find` and `oep_kb_read_card`.
  Path ① with a fake helper.
- **Browser:** the two screens and the card panel in en and zh-TW; the import-only update test (a patched app build
  changes UI and worker code, imported without an OEP rebuild).
- **Legacy stays green unchanged:** `test:e2e:kb-sources`, `test:e2e:bi-plugin`, `test:e2e:kb-inbox`,
  `test:e2e:application-builders`, `frozen-applications`, `test:knowledge`.
- **Release gates:** `test:plugins` (with the new app), `test:upgrade` (OEP 1.0.65 → 1.0.66 leaves legacy apps and
  data untouched), `npm run scan` 0 hits, `lint`, `typecheck`, `npm test`.

## 9. Estimate

Agent-hours at AI-agent speed, sized from the work, no buffers. Bottlenecks: the full suite run and the owner's field
test.

| Step | Work | Code h | Test h |
| --- | --- | --- | --- |
| S0 | Spike: worker start time for a tool call; `sources.pick` staging of large raw files; Git commit from core in the app's data folder | 1 | 0.5 |
| S1 | Core `repo.*` worker calls with Git | 2.5 | 1.5 |
| S2 | Core `agentTools`: manifest, offering by grant, tool call as worker job, `catalog.publish`, grant list | 2.5 | 1.5 |
| S3 | Core `helpers.*` for app jobs with an output folder, R1 and R2 | 2 | 1 |
| S4 | Core `models.complete` per Q1 | 0.5 | 0.5 |
| S5 | App card check and Skill parsing | 2 | 1.5 |
| S6 | App placement, batch commit, path ②, undo | 1.5 | 1 |
| S7 | App Skill runner (helper and Gateway processors, conversion reuse) | 2.5 | 1.5 |
| S8 | App index builder and the four tools | 2 | 1 |
| S9 | App page: two screens, card panel, help, en/zh-TW strings, build script | 3 | 1.5 |
| S10 | Legacy labels, release integration, independent review round and fixes | 1 | 2 |
| **Total** | | **20.5** | **13.5** |

**34 agent-hours.** Core (S1–S4) and app (S5–S9) run in parallel after S0; the critical path is about 15 hours.

## 10. Open questions for the owner

1. **Q1 — Gateway processing.** The worker's Gateway call is capped at 8 calls per job, a 4,000-character prompt and
   24 KB in and out, too small for a Skill plus a document chunk. *Recommended:* for this app's processing jobs, use the
   Gateway model's own context size instead of those caps (a limit removed, not added), so users without a helper can
   build KBs. Alternative: helpers only (Claude Code, Codex) in this phase.
2. **Q2 — Old knowledge bases.** *Recommended:* before the legacy removal, add a one-way 「匯出為卡片」 in the legacy
   app's last fix release that writes old cards in `oep.card/1` with their raw data, so users import them through path ②.
   No automatic migration.
3. **Q3 — Where KBs live.** *Recommended:* in the app's data folder (no folder permissions to manage; 「開啟資料夾」 for
   looking). Alternative: a folder the user picks, which needs the ACL grant ledger of the superseded design.
4. **Q4 — Tool names.** *Recommended:* new names `oep_kb_list`, `oep_kb_find`, `oep_kb_read_card`, `oep_kb_read_raw`,
   next to the frozen `oep_knowledge_ask`/`oep_bi_query` until the legacy removal, so neither breaks the other.

**Risk.** A worker start per tool call may be slow (the sandbox stages Python for every job). If S0 measures more than
a few seconds, the fallback is to let core answer the two index queries directly from `index.sqlite` with read-only
SQL that the app declares in its manifest; that adds core code and is decided with the owner then.
