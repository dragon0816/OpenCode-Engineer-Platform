# Knowledge pipeline Application

Design · 2026-12-17 · revision 2 (owner answers Q1–Q4 and the Gemini review of `49ca1ca`) · branch
`t3/kb-independence-design` (based on `21875fc`) · no product code changes · target **OEP 1.0.66**, new Application
**Knowledge 1.0.0** (`oep.knowledge`). Replaces [KNOWLEDGE_APP_INDEPENDENCE](KNOWLEDGE_APP_INDEPENDENCE.md)
(superseded, kept as background and as the removal checklist for the legacy code).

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
  approval, publish, benchmark, AI repair, extraction-helper choice, the old knowledge-server sharing, the Telegram
  inbox, the old Q&A), and BI Knowledge 1.9.8. The step-3 commits (`f875e1e`, `16302f4`, `83bf261`) are not merged.
  **No migration and no export** of old data (owner Q2): legacy KBs stay as they are until the removal.
- **Boundary.** The Application shares only the communication interface and installation with OEP. Its Skills, prompts,
  UI, help, i18n, tests and build live in the Application. Every core change below is a generic call any Application
  could use; none names Knowledge, cards or the index.

Terms: **app** = the new Application `oep.knowledge`; **core** = OEP; **KB** = one knowledge base; **worker** = the
app's Python worker, run per job in OEP's existing sandbox; **helper** = an external agent CLI (Claude Code, Codex);
**knowledge service** = the KB server (`apps/kb-server`), which hosts Git repositories for signed-in members.

## 1. User flow

Two screens and one panel, all inside the app's page. Granting a KB to an agent uses the existing Agents page in core.

```text
┌ 知識庫 ─────────────────────────────────────────────────────────────┐
│ [+ 新增知識庫]  [從知識服務複製…]                                   │
│                                                                     │
│ 名稱                 卡片   原始資料   最後更新        狀態          │
│ Example instruments   128       34   2026-12-17 10:02  可查詢        │
│ Example procedures     41        9   2026-12-16 16:40  索引重建中…   │
└─────────────────────────────────────────────────────────────────────┘

┌ 新增知識庫 ───────────────────────────────────────┐
│ 名稱        [Example instruments              ]   │
│ 說明（給 AI）[Specifications of example instruments] │
│ 處理 Skill  [選擇 SKILL.md…]  ✓ 2 種標籤、2 個段落 │
│ 存放位置    (•) 這台電腦  ( ) 知識服務               │
│                                   [取消] [建立]   │
└───────────────────────────────────────────────────┘

┌ Example instruments ─────────────────────────────── [? 說明] [⋯] ┐
│ ① 加入原始資料   [選擇檔案或資料夾…]  用 [Claude Code ▾] 處理  [開始] │
│ ② 匯入已做好的卡片 [選擇卡片與原始資料…]                  [匯入] │
│                                                                   │
│ 上一次：12 張接受，2 張退回  [查看退回原因]   [撤銷上一次]        │
│   ✗ x100-noise.md  缺少必填標籤 topic                              │
│   ✗ x200-spec.md   引用的原始資料（SHA-256 9f3a…）不在這次的檔案裡  │
│                                                                   │
│ 標籤 [product: X100 ✕] [topic ▾]       搜尋標題 [          ]       │
│ X100 calibration interval      product: X100 · topic: calibration │
│ X100 front panel overview      product: X100 · topic: interface   │
└───────────────────────────────────────────────────────────────────┘
```

- **說明（給 AI）** is optional, one line, shown to agents by `oep_kb_list` so they can pick the right KB.
- Clicking a card opens a read-only side panel: header (id, title, tags, relations), sections, and its raw-data
  references, each opening the raw file in OEP's document preview (§6.2 `nav.open`).
- `⋯` holds: change Skill, rebuild index, open the repository folder, push to / pull from the knowledge service (only
  for a KB linked to it), delete the KB.
- `?` is the app's own help (inside the page, en and zh-TW).
- There is no review step: a card that passes the check is accepted and committed. A wrong card is fixed by importing a
  corrected card (②) or undone with 撤銷上一次 (§3.3).

## 2. Card format and Skill contract

### 2.1 Header syntax: a strict YAML subset

Python's standard library has no YAML parser and an Application with a Python worker may not ship compiled files
(`package.ts:466`). Vendoring a full pure-Python YAML library would also bring YAML 1.1 surprises (a tag value `no`
becomes `False`, `1.10` becomes a number). So card and Skill headers use a **strict subset** that the app parses with
its own small parser, and that any YAML reader also reads:

- block mappings `key: value` and block lists `- item` / `- key: value`, indented by two spaces;
- inline lists of plain values `[a, b]`; values may be double-quoted (`"a: b"`); `#` starts a comment only after a
  space outside quotes;
- every value is a **string**; `true` and `false` are booleans only where §2.3 expects a boolean;
- nothing else: no flow mappings `{ }`, anchors, tags, multi-line scalars, tabs or duplicate keys. Anything outside the
  subset rejects the file with the line number.

### 2.2 Card format `oep.card/1`

A card is one UTF-8 Markdown file `cards/<id>.md`: the header between `---` lines, then fixed sections.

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
  - sha256: 9f3a2c71d0b4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0
    path: raw/9f3a2c71d0b4-x100-user-manual.pdf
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
| `id` | `^[a-z0-9]+(-[a-z0-9]+)*$`, 1–80 characters, not a Windows reserved name (`con`, `prn`, `aux`, `nul`, `com1`–`com9`, `lpt1`–`lpt9`), unique in the KB, equal to the file name |
| `title` | 1–200 characters, one line |
| `tags` | a map; each key is a tag the Skill declares; each value is a list of distinct strings (1–100 characters, one line, compared exactly after Unicode NFC and trimming). An omitted tag and `[]` mean the same: no value. A `required` tag has at least one value; a tag with `multiple: false` has at most one; a closed tag takes only its `values` |
| `relations` | optional list of `{ type, card }`; `type` declared by the Skill; `card` is an id other than the card's own; the same `{ type, card }` twice is rejected. The relation points **from** this card **to** `card`; `card` may name a card not yet imported (the index marks it unresolved) |
| `raw` | 1 or more `{ sha256, path?, locator? }`; `sha256` is 64 lowercase hex characters and names a raw file that is in the KB or in the same import. `path` is optional on input: the app writes the stored path on placement (§3.2). `locator` is free text, one line, at most 100 characters |
| Sections | a section starts at a line `## <name>` at column 0 outside fenced code blocks (```` ``` ```` or `~~~`); `###` and deeper are content. Order: `Summary`, `Evidence`, then the Skill's declared sections in its order; required ones present; no undeclared or repeated `##` section |
| `## Summary` | required, 1–2,000 characters |
| `## Evidence` | required; only quote blocks separated by blank lines, at least one. Each quote block's last line ends with `[raw <n>]` or `[raw <n>, <locator>]`, where `<n>` is the 1-based position in `raw` |

The format is the app's own contract; a later `oep.card/2` gets its own validator and the index records each card's
format (§4).

### 2.3 The data-processing Skill

The user supplies one `SKILL.md` per KB, stored at `skill/SKILL.md`. Its header (same subset) is the machine part, the
body is the instructions.

```markdown
---
name: example-instrument-specs
description: Turns example instrument manuals into one card per specification topic.
card-format: oep.card/1
tags:
  product:
    required: true
  topic:
    required: true
    multiple: false
    values: [calibration, interface, safety, specifications]
relations: [part-of, replaces, see-also]
sections:
  - name: Specifications
  - name: Procedure
---
Make one card per product and topic. Quote the manual word for word in Evidence …
```

- `tags`: names match `^[a-z][a-z0-9-]{0,39}$`. Defaults: `required: false`, `multiple: true`, open vocabulary (no
  `values`).
- `relations`: relation type names, same pattern. `sections`: names 1–60 characters; `required` defaults to `false`;
  `Summary` and `Evidence` are reserved.
- The app checks the Skill when it is chosen and shows 「✓ 2 種標籤、2 個段落」 or the reason it cannot be used.
- **更換 Skill** (`⋯`). The app checks every committed card against the new Skill. If all pass, the new Skill is
  committed on its own (`Change Skill to example-instrument-specs`). If any fail, nothing changes and the page lists
  the failing cards and reasons; the user imports corrected cards first. So every committed card always conforms to the
  KB's current Skill (owner question Q7).

### 2.4 How the app runs the Skill (path ① only)

1. A worker job converts each picked raw file to text with its existing converters (`document.py`: PDF, Office, HTML,
   text) and keeps that **text rendition** (§3.1) for the next steps and for `oep_kb_read_raw`.
2. The app's runner prompt (in the payload) plus the card format spec, the Skill, a raw file's text rendition and its
   SHA-256 go to the chosen processor:
   - **Helper** (Claude Code or Codex): the page calls `helpers.run` once per raw file; the helper writes `.md` card
     files into its output folder (§6.2).
   - **Gateway model**: the worker calls `models.generate` per chunk of text and writes the card files (§6.2, owner
     Q1).
3. A worker job checks every produced card exactly as an imported card (§2.2), places and commits the accepted ones
   with their raw files, and lists the rejected ones with reasons (§3).

Path ② (cards handed in) is step 3 alone.

## 3. Repository

### 3.1 Layout

One Git repository per KB, by default on this computer in the app's data folder:
`<DATA>/plugin-data/oep.knowledge/repos/<kb-id>/` (core's generic location for an app's repositories, §6.2).

```text
kb.json                 { "format": "oep.kb/1", "id", "title", "about", "created" }
.gitignore              .index/
skill/SKILL.md
raw/<sha256 first 12>[-<stem>].<ext>        e.g. raw/9f3a2c71d0b4-x100-user-manual.pdf
cards/<id>.md
.index/index.sqlite     not committed (§4)
.index/text/<sha256>.txt   text rendition of each raw file, not committed
```

Text renditions are made once, when the raw file is imported (path ① already converts it; path ② converts in the
placing job), and again only by a rebuild. They are derived from committed files, so like the index they are rebuilt
rather than committed. `oep_kb_read_raw` reads them and never converts a file during a tool call.

### 3.2 Placement and raw names

- **Raw files are identified by SHA-256.** A raw file whose SHA-256 is already in the KB is not stored again, whatever
  its name; the existing path is used. (Revision 1 said the same content imported twice maps to the same file; that was
  wrong when the names differ, and is fixed by this rule.)
- **New raw names.** `raw/<first 12 hex of SHA-256>[-<stem>].<ext>`: `<ext>` is the last extension, lowercased, kept
  only if it matches `[a-z0-9]{1,10}`, else `bin`; `<stem>` is the rest of the name, lowercased, every run of
  characters outside `a-z0-9` replaced by one `-`, trimmed of `-`, cut to 60 characters, and left out when empty (so a
  name in Chinese becomes `raw/9f3a2c71d0b4.pdf`). `x100.Manual.v2.PDF` becomes `raw/…-x100-manual-v2.pdf`. If the
  12-character prefix is taken by a different SHA-256, the prefix grows to 16, then 20 characters. The original names
  of a batch are listed in its commit message.
- **Cards made elsewhere (path ②)** cannot know the stored path. The importer matches each `raw[].sha256` against the
  KB and the raw files handed in, and writes the stored `path` into the card before committing. A `path` given on
  input is ignored. A SHA-256 found nowhere rejects the card (「引用的原始資料不在這次的檔案裡」). This is the required
  input format: cards plus the raw files they cite, matched by SHA-256.
- **Card ids** are the file names; a card imported with an existing id replaces that card (「更新」 in the result).

### 3.3 Commits and undo

- **Core runs Git** (the app has no Git and no folder access, §6). One commit per placing job, made only after the
  job's whole batch is checked: `Add 12 cards, update 1, from 3 raw files` with a `Run: <run-id>` trailer. A long run
  spread over several jobs (§6.3) makes several commits with the same trailer. Author
  `OEP Knowledge <knowledge@oep.invalid>`. Nothing rejected is committed. History is never rewritten.
- **撤銷上一次** reverts every commit of the latest run (one revert commit, `Undo run <run-id>`). It is offered only
  for the latest run that changed something and only once: after an undo the button is disabled until the next run (no
  multi-step undo, no redo). A run that accepted nothing makes no commit and leaves the previous undo state as it is.
  The KB's first commit (creation) and Skill changes are not runs and are never undone this way; a Skill is changed
  back with 更換 Skill.
- **Manual edits.** 「開啟資料夾」 is for looking and copying. Before every commit and undo, core checks that tracked
  files are unchanged (`git status --porcelain`, ignoring `.index/`). If someone edited them by hand, the action is
  refused with `repo-dirty`, and the page offers 「捨棄資料夾中的手動修改」 after a confirmation.
- **Concurrent changes.** Core serialises changes per repository, and every change names the commit it expects as the
  current one; a mismatch refuses with `repo-changed` and the page reloads. Reads (tool calls) work on a staged copy
  and are not blocked.

### 3.4 Git

Core uses Git through the existing `GitRunner`, which finds **system Git** (`OEP_GIT`, `PATH`, Program Files;
`knowledge-git/git.ts:23-36`); OEP does not bundle Git today. The app is unusable without Git, and most of its users are
not engineers. *Recommended:* bundle a portable Git with OEP Desktop and point `OEP_GIT` at it (about 50 MB more in the
installer, a GPLv2 notice and source offer; legacy Knowledge also benefits). Alternative: require system Git and show
「需要先安裝 Git」 with a help link. A JavaScript Git library is not recommended: it adds a second Git implementation
next to `GitRunner`, and its push and revert support is weaker. Owner question Q6.

### 3.5 Knowledge service (owner Q3)

**Interpretation** (to be confirmed, Q5): the default home stays this computer; a KB can **also** live on the
knowledge service, which already hosts Git repositories for signed-in members. The simplest form reuses that hosting:

- **建立在知識服務**: core creates a repository through the service's existing `POST /v1/kbs`, sets it as `origin`
  and pushes the first commit.
- **從知識服務複製**: core lists the member's repositories (`GET /v1/kbs`) and clones the chosen one into
  `repos/<id>`; the app then rebuilds the index and text renditions.
- **推送 / 取得更新** (`⋯`): core pushes, or pulls fast-forward only. A diverged history is refused with
  `repo-diverged`; there is no merge in this phase.
- **Credentials stay in core**: core uses the member sign-in it already holds for the service; the app sees only
  repository ids and outcomes. The service's existing push checks (secret scan, size limits) apply unchanged.

To be checked in S0: that the service accepts a repository tree of this layout (its push check looks at refs, sizes and
secrets, not layout), and that the client code used for it is not part of the legacy code to be removed (it is in
`knowledge-sources` today, so S6 moves the generic part out).

## 4. SQLite index

**Decision: rebuildable, not committed.** It is derived from `cards/` and `raw/`, so it carries no information of its
own; committing a binary that changes on every import bloats history and produces unreadable diffs; and a rebuild of a
few thousand cards takes seconds.

```sql
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
  -- format 'oep.kb-index/1', built_from (commit id), skill_sha256, built_at
CREATE TABLE cards (id TEXT PRIMARY KEY, format TEXT NOT NULL, title TEXT NOT NULL, path TEXT NOT NULL,
  sha256 TEXT NOT NULL, summary TEXT NOT NULL, body TEXT NOT NULL) STRICT;
CREATE TABLE sections (card_id TEXT NOT NULL REFERENCES cards(id), ord INTEGER NOT NULL, name TEXT NOT NULL,
  body TEXT NOT NULL, PRIMARY KEY (card_id, ord)) STRICT;
CREATE TABLE vocabulary (kind TEXT NOT NULL, name TEXT NOT NULL, value TEXT, PRIMARY KEY (kind, name, value)) STRICT;
  -- declared by the Skill: kind 'tag' (value = a closed value, or NULL), 'relation', 'section'
CREATE TABLE tags (id INTEGER PRIMARY KEY, name TEXT NOT NULL, value TEXT NOT NULL, UNIQUE (name, value)) STRICT;
CREATE TABLE card_tags (card_id TEXT NOT NULL REFERENCES cards(id), tag_id INTEGER NOT NULL REFERENCES tags(id),
  PRIMARY KEY (card_id, tag_id)) STRICT;
CREATE TABLE relations (from_id TEXT NOT NULL REFERENCES cards(id), type TEXT NOT NULL, to_id TEXT NOT NULL,
  resolved INTEGER NOT NULL, PRIMARY KEY (from_id, type, to_id)) STRICT;
CREATE TABLE raw (path TEXT PRIMARY KEY, sha256 TEXT NOT NULL UNIQUE, bytes INTEGER NOT NULL,
  media_type TEXT NOT NULL, text_chars INTEGER) STRICT;
CREATE TABLE card_raw (card_id TEXT NOT NULL REFERENCES cards(id), n INTEGER NOT NULL, raw_path TEXT NOT NULL
  REFERENCES raw(path), locator TEXT, PRIMARY KEY (card_id, n)) STRICT;
CREATE INDEX card_tags_tag ON card_tags (tag_id);
CREATE INDEX relations_to ON relations (to_id);
```

- The index holds each card's full text (`cards.body`), so a tool answer always matches one commit.
- **When.** The job that commits (import, undo, Skill change, pull, clone) builds the new index in the same job, after
  core returns the new commit id, and writes it with `repo.apply` (§6.2). 「重建索引」 forces a rebuild.
- **Staleness is the app's business.** Core never opens `index.sqlite` and never reads `meta`. A tool job compares
  `meta.built_from` with the repository head that core passes in every job (`repo.head`); if they differ (a crash
  between commit and index write), the answer says which commit it reflects, and the page rebuilds the next time it is
  opened.
- **Failure.** A failed build writes nothing (`index.sqlite.new` is discarded) and shows the reason; the old index
  keeps answering for its `built_from` commit. With no index at all, tools answer `index-unavailable` with the reason.

## 5. Agent query tools

| Tool | Input | Output |
| --- | --- | --- |
| `oep_kb_list` | optional `cursor` | the KBs granted to this agent: `id`, `title`, `about`, card count, and the Skill's **declared** tags (with closed values), relation types and sections, each with how many cards use it |
| `oep_kb_find` | `kb`; `tags` `{ name: [values] }` (all names must match, any value per name); optional `related: { card, type? }`; optional `title` (words in the title); optional `cursor` | cards: `id`, `title`, `tags`, `summary`, and for `related` the direction (`out`: this card points to `card`; `in`: `card` points to it); `next` when more remain |
| `oep_kb_read_card` | `kb`, `id`, optional `cursor` | the card text, its parsed header, the ids and titles of related cards both ways; `next` if the card is longer than one page |
| `oep_kb_read_raw` | `kb`, `sha256` or `path`, optional `cursor` | the raw file's text rendition from that position; `next` when more remains |

- **Paging, not limits.** Every answer is cut into pages that fit the existing worker frame (256 KiB) and the existing
  tool-result size; the agent asks for more with `next`. No count or size limit is added.
- **Who gets them (owner question Q8).** Knowledge tools reach only **Gateway** conversations today (`chat.ts:1312`);
  external helpers get only `oep_help` through `helper-mcp.ts`, and Gemini CLI and Antigravity get no MCP at all.
  Revision 1 wrongly said external helpers would get them. *Recommended for 1.0.66:* Gateway conversations only, the
  same as legacy knowledge. Alternative: also add the four tools to the helper MCP bridge for Claude Code and Codex
  (+4 h); Gemini CLI and Antigravity would still have none.
- **How a call runs.** The manifest declares the tools (`components.agentTools`: name, input schema, description,
  worker). Core turns a call into a **read-only tool job** with input `{ tool, args, kb, head }` and the KB's
  `.index/index.sqlite` staged read-only into the job. `oep_kb_read_raw` reads one page of a text rendition with
  `repo.read` (byte range). No Git, no conversion and no write happen in a tool job.
- **Grants.** The KBs an agent may read are the app's repositories, listed by core from its own repository records
  (§6.2), so the grant list survives restarts without the page being open (Gemini's point: a `catalog.publish` from the
  page would not). Revision 1's `catalog.publish` is dropped. The Agents page shows them next to legacy
  vaults under ids `app:oep.knowledge/<kb-id>`, and `agents.ts:273` accepts those ids. Deleting a KB or uninstalling
  the app removes its rows from `agent_knowledge_reads` (§6.4). Tool descriptions say the tools only retrieve.

## 6. Runtime and the OEP interface

### 6.1 Runtime: the existing Python worker plus the page

No long-lived service. The page (sandboxed frame, bridge 1.0) holds the UI and flow; the worker (per job, existing
sandbox: AppContainer, Job object, no network) does conversion, checking, placement, index builds and tool answers.
Files move by **staging into the job's folder**, never through JSON-RPC frames: the 256 KiB frame and 512-call
limits (`python.ts:104-105`) then only carry small requests. Core keeps Git, the data folder, the helpers and the
Gateway behind the calls below. A worker start per tool call costs the sandbox set-up (Python staging, AppContainer);
S0 measures it (risk in §10).

### 6.2 Interface calls

Existing calls kept as they are: page `jobs.start/status/cancel`, `viewer.*`, `settings.*`, `notify.*`; worker
`progress.emit`. Revision 1 listed `sources.pick` and a usable reader target as existing; **they are not**: only the
BI-only `bi.picksources` and `sources.add` exist (`sources.add` carries the bytes through the page, 16 MiB in total,
`runtime.ts:289`), and `nav.open` `reader` is builder-only and http(s)-only (`app-frame.js:209-214`). They are new
generic calls below.

| Call | Side | What it does, and why it cannot be in the app |
| --- | --- | --- |
| `files.pick { kind: file\|folder, multiple }` | page → core | the native dialog that `bi.picksources` already uses, without the BI gate; returns a pick handle with names and count. The page never holds the bytes and no size cap applies, since files are not streamed |
| `jobs.start { …, picks, helperOutputs, repo: { id, stage } }` | page → core | extends the existing call: core copies picked files, helper output folders and the named paths of one of the app's repositories (`cards/`, `skill/`, `.index/text/`, …) read-only into the job's `in/` folder, and passes `repo.head` |
| `repo.list`, `repo.create { id, title, about }`, `repo.update { id, title, about }`, `repo.delete { id }` | page → core | one Git repository per id under `plugin-data/<app>/repos/`; core keeps `title`, `about` and the remote in its own record file `repos/<id>.oep.json` next to the repository, which is the grant list (§5) |
| `repo.read { id, path, offset }` | worker → core | one byte range of a file of the job's repository, within the frame size |
| `repo.apply { message?, expectedHead }` | worker → core | core moves the job's `out/repo/` tree (and the removals listed in `out/repo.remove`) into the repository; with `message` it commits the tracked paths and returns the new commit id; without, it only writes ignored paths (`.index/`). Serialised per repository, refused on `repo-dirty` or `repo-changed` (§3.3) |
| `repo.revert { id, commits, expectedHead }`, `repo.discard { id }` | page → core | the undo of §3.3 and discarding manual edits |
| `repo.remote { id, action: create\|push\|pull }`, `repo.clone { serviceId }`, `repo.serviceList` | page → core | the knowledge service of §3.5; core holds the credentials |
| `nav.open { target: 'repo-file', id, path }`, `nav.open { target: 'repo-folder', id }` | page → core | open one of the app's own repository files in OEP's existing document preview, or the folder in Explorer; the app has no file access |
| `helpers.list`, `helpers.run { helper, prompt, inputs }` | page → core | run Claude Code or Codex on staged inputs (the Skill, the runner prompt, one text rendition) and return a handle to its **output folder** of `.md` files for the next `jobs.start`. Reuses the staged run behind `biHelperRun`, which today reads one JSON file (`external-delegations.ts:217-224`); collecting the folder uses the change list that run already verifies. Each run keeps its existing ten-minute cap. Includes the step-3 requirements R1 and R2 of the superseded design (§3.4 there) |
| `models.generate { system, user }` | worker → core | owner Q1, below |
| `components.agentTools` (manifest) and tool jobs | installation, core → worker | agents run in core (§5) |

Nothing else: no service channel, no `net.request`, no signing, no schedules, no credential calls.

**`models.generate` (owner Q1: the model's own limits).** The existing `models.complete` keeps its caps for the frozen
legacy apps (8 calls per job, a 4,000-character prompt, 24 KB in and out, `runtime.ts:1142-1150`) and its route through
`packages/knowledge` (`knowledgeCompletion`: `max_tokens` 1024 and a 37 s timeout, `knowledge-model.ts:14-24`). The new
call has none of these: it sends the request to the Gateway relay through core's own Gateway module (no
`packages/knowledge` import), without `max_tokens` (the model's own output limit applies), without a call count, and
without its own timeout (the job's `timeoutMs` and cancel still apply). OEP does not track Gateway context sizes and
this adds no table of them: when the Gateway reports the input too long, or the answer ends with `finish: length`, the
app splits the chunk and tries again. Only the existing 256 KiB worker frame bounds one request; the app keeps chunks
well below it. Permission: the existing `modelBroker: "approved-gateway"`.

Typed failures: Gemini said R1 and R2 need `python.ts:328` to pass structured errors. **Not needed**: that line already
passes any `PluginError` code to the worker as the message (`error instanceof PluginError ? error.code : …`), so typed
failures are `PluginError` codes such as `helper-missing`, `helper-signed-out`, `helper-failed`.

### 6.3 Long runs and concurrency (no new limits)

- **Batching.** A worker job may run at most 600 s (`package.ts:323`). Helper runs are started by the page, not inside a
  worker job, so they keep their own cap and never count against a job. The page drives a run as a loop: one
  conversion job, then per raw file one `helpers.run`, then a placing job for the outputs gathered so far. A worker job
  that nears its own `timeoutMs` stops at a file boundary, commits what it has (§3.3) and returns the files left; the
  page starts the next job. Jobs last minutes, so the bridge's existing `jobs.start` rate (20 per minute,
  `app-bridge-host.js:17`) is not reached. The Gateway processor works the same way, with `models.generate` inside the
  job.
- **Tool jobs beside an import.** Today a plugin may run one job at a time, plus one dashboard-read job, and OEP runs
  fewer than three at once (`runtime.ts:345-346`), so a tool call during an import, or two tool calls at once, would
  fail with `runtime-busy`. Tool jobs join the existing dashboard-read class (read-only, may run beside the app's one
  working job), and core **queues** a tool job that finds its slot taken instead of failing it. Waiting is part of the
  existing tool budget (the broker's MCP timeout less up to one second, at least 79 s, `opencode/tool-budget.ts`); no
  count, rate or time limit is added. Note: Gemini placed this budget in `runs/tool-budget.ts`; it is in
  `apps/adapter/src/opencode/tool-budget.ts` and follows the configured MCP timeout rather than a fixed 79 s.

### 6.4 Install, uninstall, security, versions

- **Uninstall** (`registry.ts:315`) removes the installation and package files but, as for every Application today,
  keeps the app's data folder, so the repositories survive an uninstall and come back on reinstall. Gemini asked that
  uninstall clear the grants and the catalog: core deletes the app's `agent_knowledge_reads` rows in the uninstall,
  and the grant list shows repositories only of installed apps, so nothing stale is offered. Deleting one KB deletes
  its folder, its record and its grant rows.
- **No new permission, approval or classification gate:** the new manifest part (`agentTools`) appears in the existing
  install consent; granting a KB uses the existing grant UI; `files.pick`, `repo.*`, `helpers.*` and `models.generate`
  apply only to the calling app's own repositories and existing permissions.
- **No new time or turn limit:** §6.3.
- The app never sees credentials; it has no network; it reads and writes only its own repositories through core.
- Helper runs follow the owner's 2026-12-16 Knowledge exception (confidential text may go to the chosen helper); the
  secret check and input limit stay. Pushing to the knowledge service goes through the service's own secret scan.
- **Versions:** `oep.knowledge` 1.0.0, `format: "oep.app/v1"`, `oepCompatibility: "0.0.0 || >=1.0.66 <2.0.0"`. OEP
  1.0.65 and older refuse it at preview (unknown `agentTools` key and the range). The card and index formats carry their
  own version (§2.2, §4).
- **Build and release:** the app is built by its own build script and bundled like the other first-party apps:
  `scripts/release/build-release.mjs` and the determinism check get an `oep.knowledge` entry (S7).

## 7. Legacy

- **Knowledge-Base 1.2.x (`oep.kb-sources`) and BI Knowledge 1.9.8 stay installed and working, side by side** with the
  new app (a different id, separate data). Their core code stays untouched: `apps/adapter/src/bi/*`,
  `packages/knowledge`, `knowledge-sources`, `knowledge-git`, `knowledge-attachments`, the `bi.*` runtime methods, the
  Telegram inbox, `oep_knowledge_ask`/`oep_bi_query`, the review page, the knowledge server client.
- **Frozen** means: no new features, no version bumps; only fixes for data loss or security, each with the owner's OK.
  Knowledge-Base rounds stop at 1.2.20 (1.2.21 is not built). The legacy apps are labelled 「舊版」 in Applications, as
  BI is today, and new users are sent to the new app. No migration or export (owner Q2).
- **Removal, later and separate:** after the owner's OK, one release removes both legacy apps and their core code, using
  the inventory of the superseded design (§1 there) as the checklist and its boundary check (core imports no Knowledge
  module). Shared pieces must be decoupled from `packages/knowledge` first, and are added to that checklist:
  - `models.complete` (routes through `runtime.knowledge.propose`): removed with the legacy apps, or rerouted like
    `models.generate`;
  - the agent grant list and `agents.ts:273` validation (today `runtime.knowledge.overview()`): keep only the
    repository records of §5;
  - `agent_knowledge_reads` legacy rows: deleted;
  - the knowledge-service client used by `repo.remote` (§3.5): kept outside `knowledge-sources`.

## 8. Tests and release gates

- **App tests** (in the app's tree, run by its build): header subset parser (each refused construct); card check (every
  rule of §2.2, one synthetic file per rejection reason, code fences, Windows reserved ids, duplicate relations,
  Evidence grammar); Skill parsing and defaults; 更換 Skill with passing and failing cards; raw naming (double
  extensions, non-ASCII names, prefix growth) and SHA-256 dedupe; path ② path rewriting; index build (schema,
  vocabulary, tag and relation queries both directions, staleness); each tool's paging on a synthetic KB.
- **Core contract tests:** `files.pick` handles and staging into jobs; `repo.*` (stays inside the app's `repos/`, one
  commit per `repo.apply`, `.index/` uncommitted, `expectedHead`, `repo-dirty`, revert of a run, path escapes refused);
  `repo.remote` and `repo.clone` against a local test service (create, clone, push, fast-forward pull, diverged
  refusal; no credential reaches the worker); `nav.open` repository targets; `helpers.run` output folder and R1/R2
  codes; `models.generate` (no `max_tokens`, no call count, length split path with a fake relay); `agentTools`
  parsing, offering only on Gateway turns with a grant; grants survive a restart without the page; uninstall and KB
  delete clear grants.
- **Concurrency:** a tool call during an import job, and two tool calls at once, both answer (queued, not
  `runtime-busy`); a commit racing an undo gets `repo-changed`.
- **End to end:** install the app, create a KB with a synthetic Skill, import synthetic cards and raw data (path ②),
  see accepted and rejected cards, undo, and have the main assistant (fake Gateway model) call `oep_kb_find` and
  `oep_kb_read_raw`. Path ① with a fake helper over two jobs. If Q8 adds the helper bridge: a fake external helper
  retrieves a card.
- **Browser:** the two screens and the card panel in en and zh-TW; the import-only update test (a patched app build
  changes UI and worker code, imported without an OEP rebuild).
- **Legacy stays green unchanged:** `test:e2e:kb-sources`, `test:e2e:bi-plugin`, `test:e2e:kb-inbox`,
  `test:e2e:application-builders`, `test:knowledge`, and `tests/contract/frozen-applications.test.ts` (it has no npm
  script of its own; it runs in `npm test`).
- **Release gates:** `test:plugins` (with the new app), `test:upgrade` (OEP 1.0.65 → 1.0.66 leaves legacy apps and
  data untouched), `npm run scan` 0 hits, `lint`, `typecheck`, `npm test`.

## 9. Estimate

Agent-hours at AI-agent speed, sized from the work, no buffers. Revision 1 (34 h) left out the page and job staging
calls, the concurrency change, grant persistence, the knowledge service, `models.generate` and release bundling.

| Step | Work | Code h | Test h |
| --- | --- | --- | --- |
| S0 | Spike: tool-job start time; staging speed of a large index; knowledge service accepts this layout | 1 | 0.5 |
| S1 | Core `repo.*` with Git: records, `repo.apply`, read, revert, discard, dirty and head checks, per-repo lock | 3.5 | 2 |
| S2 | Core `files.pick`, job staging (`picks`, `helperOutputs`, `repo.stage`), `nav.open` repository targets | 1.5 | 1 |
| S3 | Core `agentTools`: manifest, Gateway offering by grant, tool jobs in the read class with queueing, grant list from repository records, `agents.ts` ids, uninstall and delete cleanup | 3.5 | 2 |
| S4 | Core `helpers.*` for pages with an output folder, R1 and R2 | 2 | 1 |
| S5 | Core `models.generate` through the Gateway module | 1 | 0.5 |
| S6 | Core knowledge-service remote: create, clone, push, fast-forward pull; client moved out of `knowledge-sources` | 2.5 | 1.5 |
| S7 | Release: `build-release.mjs` and determinism entries, npm script for the app's tests | 1 | 0.5 |
| S8 | App header parser, card check, Skill parsing, 更換 Skill check | 2.5 | 2 |
| S9 | App placement (SHA-256 matching, naming), batch commit, path ②, undo | 2 | 1.5 |
| S10 | App runner: conversion and text renditions, helper and Gateway processors, multi-job runs | 3 | 1.5 |
| S11 | App index builder and the four tools with paging | 2 | 1 |
| S12 | App page: two screens, card panel, service actions, help, en/zh-TW strings | 3.5 | 1.5 |
| S13 | E2E and concurrency tests, legacy labels, independent review round and fixes | 1 | 2.5 |
| **Total** | | **30** | **19** |

**49 agent-hours.** Add 4 h if Q8 adds the helper MCP bridge, and 2.5 h if Q6 bundles Git. Core (S1–S7) and app
(S8–S12) run in parallel after S0; with one core and one app agent the critical path is about 18 hours (S0, the app
chain S8–S11, then S13); the owner's field test follows.

## 10. Owner questions

Answered 2026-12-17 (recorded in DECISIONS): **Q1** lift the Gateway caps to the model's own limits for this app's
processing (`models.generate`, §6.2); **Q2** no migration and no export; **Q3** support the knowledge service (§3.5);
**Q4** tool names `oep_kb_*`.

Open:

5. **Q5 — Knowledge service, confirm the reading.** A KB lives on this computer by default and can also be created on,
   cloned from, pushed to and pulled from (fast-forward only) the knowledge service, using the service's existing Git
   hosting and the sign-in core already holds. *Recommended:* yes, exactly this, no merge and no automatic sync in this
   phase.
6. **Q6 — Git.** OEP uses system Git and does not bundle it. *Recommended:* bundle a portable Git with OEP Desktop
   (+2.5 h, about 50 MB). Alternative: require Git and tell the user to install it.
7. **Q7 — 更換 Skill.** *Recommended:* the new Skill is accepted only when every committed card passes it; otherwise
   nothing changes and the failing cards are listed. Alternatives: accept it and delete failing cards (data loss), or
   accept it and keep failing cards marked (breaks the rule that every card conforms).
8. **Q8 — Which agents get the tools.** *Recommended:* Gateway conversations only in 1.0.66, as legacy knowledge
   today. Alternative: also Claude Code and Codex helpers through the helper MCP bridge (+4 h); Gemini CLI and
   Antigravity have no MCP either way.

**Risk.** A worker start per tool call may be slow (the sandbox stages Python and sets up the AppContainer for every
job). If S0 measures more than a few seconds per call, the fallback is to let core answer the two index queries
directly from `index.sqlite` with read-only SQL that the app declares in its manifest; that breaks the rule that core
never opens the index, so it is decided with the owner then.
