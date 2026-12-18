# Knowledge pipeline Application

Design · 2026-12-17 · revision 3, final design round (owner answers Q1–Q8 and the Gemini re-check of `d3c4652`),
with the owner's confirmations C1 and C2 of 2026-12-17 (C2 adds OCR to 1.0.0, §2.4 and §6.2) ·
branch `t3/kb-independence-design` (based on `21875fc`) · no product code changes · target **OEP 1.0.66**, new
Application **Knowledge 1.0.0** (`oep.knowledge`). Replaces [KNOWLEDGE_APP_INDEPENDENCE](KNOWLEDGE_APP_INDEPENDENCE.md)
(superseded, kept as background and as the removal checklist for the legacy code). Remaining detail is left to code
review during implementation.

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
  converter, UI, help, i18n, tests and build live in the Application. Every core change below is a generic call any
  Application could use; none names Knowledge, cards or the index.
- **In 1.0.0 (owner C2):** scanned PDFs and images without a text layer, read with OCR through a generic core call
  (§2.4, §6.2).
- **Not in 1.0.0:** merge of diverged histories, automatic sync, multi-step undo.

Terms: **app** = the new Application `oep.knowledge`; **core** = OEP; **KB** = one knowledge base; **worker** = the
app's Python worker, run per job in OEP's existing sandbox; **helper** = an external agent CLI (Claude Code, Codex);
**knowledge service** = the KB server (`apps/kb-server`), which hosts Git repositories for signed-in members; **run** =
one press of 開始, 匯入, 更換 Skill or 取得更新, which ends in at most one commit.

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

- **Git missing.** If core finds no Git, the app shows one message instead of the KB screens: 「知識庫需要 Git。請先安裝
  Git for Windows（git-scm.com），安裝後重新開啟這個頁面。」 with a help link. Nothing else is gated (owner Q6).
- **說明（給 AI）** is optional, one line, shown to agents by `oep_kb_list` so they can pick the right KB.
- Clicking a card opens a read-only side panel: header (id, title, tags, relations), sections, and its raw-data
  references, each opening the raw file in OEP's document preview (§6.2).
- `⋯` holds: change Skill, rebuild index, open the repository folder, 推送 / 取得更新 (only for a KB linked to the
  knowledge service), delete the KB.
- `?` is the app's own help (inside the page, en and zh-TW).
- There is no review step: a card that passes the check is accepted and committed. A wrong card is fixed by importing a
  corrected card (②) or undone with 撤銷上一次 (§3.3).

## 2. Card format and Skill contract

### 2.1 Header syntax: a strict YAML subset

Python's standard library has no YAML parser and an Application with a Python worker may not ship compiled files
(`package.ts:466`). A full pure-Python YAML library would also bring YAML 1.1 surprises (a tag value `no` becomes
`False`). So card and Skill headers use a **strict subset** that the app parses with its own small parser and that any
YAML reader also reads:

- block mappings `key: value` and block lists `- item` / `- key: value`, indented by two spaces;
- inline lists of plain values `[a, b]`; values may be double-quoted; `#` starts a comment only after a space outside
  quotes;
- every value is a **string**; `true` and `false` are booleans only where §2.3 expects a boolean;
- nothing else: no flow mappings `{ }`, anchors, tags, multi-line scalars, tabs or duplicate keys. Anything outside the
  subset rejects the file with the line number.
- **When the app writes a header** (placement, §3.2), it double-quotes every value that is empty, has leading or
  trailing spaces, starts with a YAML indicator (`-?:,[]{}#&*!|>'"%@` and backquote), contains `: ` or ` #`, or is a
  YAML boolean or null word in any case (`yes`, `no`, `on`, `off`, `true`, `false`, `null`, `~`), so other YAML readers
  see the same strings.

### 2.2 Card format `oep.card/1`

A card is one UTF-8 Markdown file `cards/<id>.md`: the header between `---` lines, then fixed sections.

```markdown
---
format: oep.card/1
id: x100-calibration-interval
title: X100 calibration interval
origin: skill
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
| `origin` | written by the app on placement, never taken from input: `skill` (made by a Skill run, path ①) or `import` (path ②). Used only by 更換 Skill (§2.3) |
| `tags` | a map; each key is a tag the Skill declares; each value is a list of distinct strings (1–100 characters, one line, compared exactly after Unicode NFC and trimming). An omitted tag and `[]` mean the same: no value. A `required` tag has at least one value; a tag with `multiple: false` has at most one; a closed tag takes only its `values` |
| `relations` | optional list of `{ type, card }`; `type` declared by the Skill; `card` is an id other than the card's own; the same `{ type, card }` twice is rejected. The relation points **from** this card **to** `card`; `card` may name a card not yet imported (the index marks it unresolved) |
| `raw` | 1 or more `{ sha256, path?, locator? }`; `sha256` is 64 lowercase hex characters and names a raw file that is in the KB or in the same run. `path` is ignored on input and written on placement (§3.2). `locator` is free text, one line, at most 100 characters |
| Sections | a section starts at a line `## <name>` at column 0 outside fenced code blocks (```` ``` ```` or `~~~`); `###` and deeper are content. Order: `Summary`, `Evidence`, then the Skill's declared sections in its order; required ones present; no undeclared or repeated `##` section |
| `## Summary` | required, 1–2,000 characters |
| `## Evidence` | required; only quote blocks separated by blank lines, at least one. Each quote block's last line ends with `[raw <n>]` or `[raw <n>, <locator>]`, with `1 ≤ n ≤` the number of `raw` entries |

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

**更換 Skill (owner Q7: accept and redo).** Choosing a new valid Skill starts one run:

1. Every raw file listed in `kb.json` `skillRaw` (the SHA-256s that went through path ①, §3.1) is processed again with
   the new Skill by the processor the user picks, as in §2.4.
2. All `origin: skill` cards are replaced by the regenerated cards; regenerated cards are checked as usual and rejected
   ones are listed.
3. `origin: import` cards (path ②) cannot be regenerated. **Owner C1 (2026-12-17):** each is checked against the new
   Skill; those that pass stay; those that fail are removed in the same commit and listed with their reasons, so the
   user can fix and re-import them.
4. The new Skill, the regenerated cards and the removals are **one commit** (`Change Skill to <name>`, trailer
   `Run: <id>` and `Kind: skill`). Until it is committed, the KB keeps answering with the old Skill and cards; a
   cancelled or failed redo changes nothing.
5. **Undo is not allowed across a Skill change** (§3.3): the redo itself cannot be undone with 撤銷上一次, and runs
   before it cannot be undone either. A Skill is changed back by choosing the old Skill again, which is another redo.

### 2.4 How the app runs the Skill (path ① and the redo)

1. **Conversion.** A worker job converts each raw file to text with the app's **own** converter, shipped in the
   payload: text, Markdown, HTML, Office (`docx`, `xlsx`, `pptx`), PDF, and PNG and JPEG images. The legacy
   `kb-sources` `document.py` is not reused (the app owns its converter, §0).
   - **Scanned PDFs and images (owner C2, 2026-12-17: in 1.0.0).** A PDF page without usable text in its text layer is
     rendered to PNG in the worker (`pypdfium2`, declared as a worker dependency the way Knowledge-Base declares it
     today; the app's own small renderer, not the legacy `raster.py`) and read with the generic core call
     `documents.ocr` (§6.2). A PNG or JPEG raw file is sent as it is. Mixed PDFs are read page by page. The rendition
     marks every OCR page with its page number and the engine (`[OCR: Windows.Media.Ocr (zh-Hant-TW)]` or the model
     alias), so a card's `locator` and the agent can tell OCR text from a text layer.
   - Other image formats (TIFF, BMP, GIF, WebP, HEIC) are rejected with 「請先把圖片轉成 PNG 或 JPEG」: the OCR call
     takes PNG and JPEG only, and converting them would need a compiled imaging library, which an Application may not
     ship (`package.ts:466`).
   - A file that still yields no text (blank pages, OCR found nothing) is rejected with 「這個檔案沒有可讀的文字」 and
     the OCR warning (for example `local-unavailable` when Windows has no OCR language installed).
   - OCR pages follow the existing per-job bounds of the OCR call (§6.2): the app counts its OCR pages and, as at a file
     boundary, ends the job at a page boundary when it nears them and continues in the next job (§6.3).

   The job keeps the **text rendition** (§3.1) for the next steps and for `oep_kb_read_raw`.
2. **Processing.** The app's runner prompt (in the payload), the card format spec, the Skill, a text rendition and its
   SHA-256 go to the chosen processor:
   - **Helper** (Claude Code or Codex): the page calls `helpers.run` once per raw file with **staged inputs only**
     (the Skill and the rendition as repository paths or job-output handles, §6.2). The existing
     `maxExternalInput` and `blockedExternalText` checks stay; a rendition larger than the input limit is sent in
     consecutive parts, each part its own helper run. The helper writes `.md` card files into its output folder.
   - **Gateway model**: the worker calls `models.generate` per chunk of text and writes the card files. If the Gateway
     answers `context-too-long` or `finish: length`, the app halves the chunk at a paragraph boundary and tries again.
     A chunk is never split below one paragraph: a single paragraph that is still too long rejects that raw file with
     the reason. This bounds the retries by the text itself, so no numeric chunk or depth limit is added.
3. **Placement.** A final worker job checks every produced card exactly as an imported card (§2.2), places the
   accepted ones with their raw files, commits once for the whole run (§3.3), and lists the rejected ones with reasons.

Path ② (cards handed in) is step 3 alone.

## 3. Repository

### 3.1 Layout

One Git repository per KB, by default on this computer in the app's data folder:
`<DATA>/plugin-data/oep.knowledge/repos/<kb-id>/` (core's generic location for an app's repositories, §6.2).

```text
kb.json                 { "format": "oep.kb/1", "id", "title", "about", "created", "skillRaw": [sha256, …] }
.gitignore              .index/
skill/SKILL.md
raw/<sha256 first 12>[-<stem>].<ext>        e.g. raw/9f3a2c71d0b4-x100-user-manual.pdf
cards/<id>.md
.index/index.sqlite     not committed (§4)
.index/summary.json     not committed: declared vocabulary and counts, for oep_kb_list (§5)
.index/text/<sha256>.txt   text rendition of each raw file, not committed
```

Text renditions are made once, when a raw file is first imported, and again by a rebuild, a clone or a pull that brings
raw files without one (§3.5). They are derived from committed files, so like the index they are not committed.
`oep_kb_read_raw` reads them and never converts a file during a tool call.

### 3.2 Placement and raw names

- **Raw files are identified by SHA-256.** A raw file whose SHA-256 is already in the KB is not stored again, whatever
  its name; the existing path is used.
- **New raw names.** `raw/<first 12 hex of SHA-256>[-<stem>].<ext>`: `<ext>` is the last extension, lowercased, kept
  only if it matches `[a-z0-9]{1,10}`, else `bin`; `<stem>` is the rest of the name, lowercased, every run of
  characters outside `a-z0-9` replaced by one `-`, trimmed of `-`, cut to 60 characters, and left out when empty (a
  name in Chinese becomes `raw/9f3a2c71d0b4.pdf`). `x100.Manual.v2.PDF` becomes `raw/…-x100-manual-v2.pdf`. If the
  12-character prefix is taken by a different SHA-256, the prefix grows to 16, then 20 characters. The original names
  of a run are listed in its commit message.
- **Cards made elsewhere (path ②)** cannot know the stored path. The importer matches each `raw[].sha256` against the
  KB and the raw files handed in, and writes the stored `path`. A SHA-256 found nowhere rejects the card. This is the
  required input format: cards plus the raw files they cite, matched by SHA-256.
- **Card ids** are the file names; a card imported with an existing id replaces that card (「更新」 in the result).

### 3.3 Commits and undo

- **Core runs Git** (the app has no Git and no folder access, §6). **One run, one commit.** A long run spans several
  worker jobs and helper runs (§6.3); their outputs wait as job-output folders in core (§6.2) until the run's final
  placing job commits them together. Commit trailers: `Run: <id>` and `Kind: import | skill | undo | pull`. Author
  `OEP Knowledge <knowledge@oep.invalid>`. Nothing rejected is committed; a run that accepts nothing makes no commit.
  History is never rewritten.
- **撤銷上一次** reverts the current HEAD commit, and only when HEAD is a `Kind: import` commit. So it is available once
  after an import run and never after a Skill change, an undo, a pull or a clone (any of them moves HEAD past the
  latest import). Nothing extra is stored: the state comes from Git, so it survives reloads and restarts. Undo is one
  `git revert --no-edit HEAD` (`Kind: undo`); if it fails, core runs `git revert --abort` and reports the reason.
- **Manual edits.** 「開啟資料夾」 is for looking and copying. Before every commit, undo and pull, core checks that
  tracked files are unchanged (`git status --porcelain`, ignoring `.index/`). If someone edited them by hand, the
  action is refused with `repo-dirty`, and the page offers 「捨棄資料夾中的手動修改」 after a confirmation.
- **Concurrent changes.** Core serialises changes per repository, and every change names the commit it expects as
  HEAD; a mismatch refuses with `repo-changed` and the page reloads. Reads (tool jobs) work on staged copies and are
  not blocked.

### 3.4 Git (owner Q6: required, not bundled)

Core uses Git through the existing `GitRunner`, which finds system Git (`OEP_GIT`, `PATH`, Program Files;
`knowledge-git/git.ts:23-36`). OEP does not bundle Git. `repo.list` reports `git: missing` when none is found, and the
page shows the install message of §1. That message is the only consequence; there is no other gate.

### 3.5 Knowledge service (owner Q3 and Q5)

A KB lives on this computer by default and can also be created on, cloned from, pushed to and pulled from the
knowledge service. Push and pull are manual; pull is fast-forward only; there is no merge and no automatic sync.

> **Superseded for pull from OEP 1.0.67 / Knowledge 1.0.8 (owner, 2026-12-18):** several people may maintain one KB.
> A diverged pull merges (file-level three-way merge, card conflicts merged by AI with a merge Skill, `Kind: merge`)
> instead of refusing with `repo-diverged`, and a refused push offers 「先取得更新再推送」. See
> [KNOWLEDGE_MULTI_MAINTAINER](KNOWLEDGE_MULTI_MAINTAINER.md). Push stays manual and fast-forward only; the service is
> unchanged. One KB per domain remains the simple option (that design §1).

- **Additive service change** (the KB server is shared with the frozen legacy app, so nothing existing changes):
  `POST /v1/kbs` accepts a new `kind: "repo"` (today only `bi` and `document`, `repositories.ts:221-263`). For
  `repo`, the server creates an **empty** repository (no `auto_init`, no `manifest.json` commit), so the local root
  commit pushes as a fast-forward. `GET /v1/kbs` lists `repo` KBs only when asked with `?kind=repo` (S6), so legacy
  repositories never appear in the app and legacy listings, including those of older OEP clients, are unchanged.
- **建立在知識服務**: `repo.remote { id, action: create }` creates the service repository, sets `origin` and pushes.
- **從知識服務複製**: `repo.serviceList` lists the member's `repo` repositories; `repo.clone { repositoryId }` clones
  one into `repos/<id>`. Core refuses a clone whose `kb.json` is not `oep.kb/1` with a matching id and deletes the
  partial folder. There is one knowledge-service connection per OEP, as today, so no service id is needed.
- **推送 / 取得更新**: `repo.remote { id, action: push | pull, expectedHead }`. A push the service refuses
  (non-fast-forward, secret scan, size) is reported with the service's reason; a diverged pull is refused with
  `repo-diverged`.
- **After clone and pull**, core copies `title` and `about` from `kb.json` into its record `repos/<id>.oep.json`
  (§6.2), and the app runs one job that creates missing text renditions and rebuilds the index.
- **Connection and credentials stay in core, in a neutral place.** Today the service connection state
  (`plugin-data/oep.kb-sources/…`, `knowledge-sources/service.ts:143`), its start (only when `kb-sources` is enabled,
  `main.ts:761-766`) and the TLS-trust confirmation (`app-frame.js:272-286`, `app-bridge-host.js:104-132`) belong to
  the frozen legacy app. S6 moves the connection (address, sign-in through the Marketplace, member token, trusted
  certificate) into a neutral core module that starts when either app is enabled; the legacy app reads it through the
  same functions, unchanged in behaviour and proven by its existing tests. The new app reaches it only through
  `repo.service { action: status | connect | disconnect }`, which uses the same host-side trust confirmation. The app
  never sees an address secret, token or certificate key.

## 4. SQLite index

**Decision: rebuildable, not committed.** It is derived from `cards/` and `raw/`, so it carries no information of its
own; committing a binary that changes on every import bloats history and produces unreadable diffs; and a rebuild of a
few thousand cards takes seconds.

```sql
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
  -- format 'oep.kb-index/1', built_from (commit id), skill_sha256, built_at
CREATE TABLE cards (id TEXT PRIMARY KEY, format TEXT NOT NULL, origin TEXT NOT NULL, title TEXT NOT NULL,
  path TEXT NOT NULL, sha256 TEXT NOT NULL, summary TEXT NOT NULL, body TEXT NOT NULL) STRICT;
CREATE TABLE sections (card_id TEXT NOT NULL REFERENCES cards(id), ord INTEGER NOT NULL, name TEXT NOT NULL,
  body TEXT NOT NULL, PRIMARY KEY (card_id, ord)) STRICT;
CREATE TABLE vocabulary (kind TEXT NOT NULL, name TEXT NOT NULL, value TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (kind, name, value)) STRICT;
  -- declared by the Skill: kind 'tag' (value = a closed value, or '' for the tag itself), 'relation', 'section'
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
  `.index/summary.json` (title, about, declared vocabulary with counts, `built_from`) is written with it.
- **When.** The job that commits a run (import, undo, Skill change) builds the new index in the same job, after core
  returns the new commit id, and writes it with `repo.apply` (§6.2); clone and pull trigger one rebuild job (§3.5).
  「重建索引」 forces a rebuild.
- **Staleness is the app's business.** Core never opens `index.sqlite` or `summary.json`. A tool job compares
  `meta.built_from` with the HEAD core passes in; if they differ (a crash between commit and index write), the answer
  says which commit it reflects, and the page rebuilds the next time it is opened.
- **Failure.** A failed build writes nothing and shows the reason; the old index keeps answering for its `built_from`
  commit. With no index at all, tools answer `index-unavailable` with the reason.

## 5. Agent query tools

| Tool | Input | Output |
| --- | --- | --- |
| `oep_kb_list` | optional `cursor` | the KBs granted to this agent: `id`, `title`, `about`, card count, and the Skill's **declared** tags (with closed values), relation types and sections, each with how many cards use it |
| `oep_kb_find` | `kb`; `tags` `{ name: [values] }` (all names must match, any value per name); optional `related: { card, type? }`; optional `title` (words in the title); optional `cursor` | cards: `id`, `title`, `tags`, `summary`, and for `related` the direction (`out`: this card points to `card`; `in`: `card` points to it); `next` when more remain |
| `oep_kb_read_card` | `kb`, `id`, optional `cursor` | the card text, its parsed header, the ids and titles of related cards both ways; `next` if longer than one page |
| `oep_kb_read_raw` | `kb`, `sha256` or `path`, optional `cursor` | the raw file's text rendition from that position; `next` when more remains |

- **Paging, not limits.** Every answer is cut into pages that fit the existing worker frame (256 KiB) and the existing
  tool-result size; the agent asks for more with `next`. No count or size limit is added.
- **Who gets them (owner Q8).** Gateway conversations (as legacy knowledge tools today, `chat.ts:1312`) **and** Claude
  Code and Codex helpers, through the existing per-run helper MCP bridge (`helper-mcp.ts`, today only `oep_help`),
  which offers the four tools when the agent holds a grant. Gemini CLI and Antigravity get no tools (they have no MCP).
  The workbench tools badge (`app.js:1240`, today only `oep_knowledge_ask`) also lights up for `oep_kb_*`.
- **How a call runs.** The manifest declares the tools (`components.agentTools`: name, input schema, description,
  worker). For a tool with a `kb` argument, core first checks the agent's grant for that KB (refused calls never start a
  job), then starts a **read-only tool job** with input `{ tool, args, kb, head }` and that KB's `.index/index.sqlite`
  staged read-only. `oep_kb_list` stages only the `.index/summary.json` of every granted KB. `oep_kb_read_raw` reads one
  page of a text rendition with `repo.read` (byte range). No Git, no conversion and no write happen in a tool job.
- **Grants: a separate table.** App grants are not stored in `agent_knowledge_reads`: at startup `verifyAgentLedger`
  (`agent-ledger.ts:204-210`) checks every row there against legacy `knowledge.sqlite` and stops OEP on an unknown id,
  and `executionKnowledgeReads` (`web-store.ts:1113-1118`) feeds the legacy tools. A new table
  `agent_app_reads (agent_id, plugin_id, repo_id, PRIMARY KEY (agent_id, plugin_id, repo_id))` holds app grants; legacy
  code never reads it. The Agents page lists the repositories of **enabled** apps from core's records (§6.2) next to
  legacy vaults, and grants of disabled apps are kept but not offered or used. The grant list survives restarts without
  the page being open. Tool descriptions say the tools only retrieve.

## 6. Runtime and the OEP interface

### 6.1 Runtime: the existing Python worker plus the page

No long-lived service. The page (sandboxed frame, bridge 1.0) holds the UI and flow; the worker (per job, existing
sandbox: AppContainer, Job object, no network) does conversion, checking, placement, index builds and tool answers.
Files move by **staging into the job's folder**, never through JSON-RPC frames: the 256 KiB frame and 512-call
limits (`python.ts:104-105`) then only carry small requests. Core keeps Git, the data folder, the helpers, the
knowledge-service connection and the Gateway behind the calls below. A worker start per tool call costs the sandbox
set-up; S0 measures it (risk in §10).

### 6.2 Interface calls

Existing calls kept as they are: page `jobs.status/cancel`, `viewer.*`, `settings.*`, `notify.*`; worker
`progress.emit`. Failures of every new call are `PluginError` codes added to `pluginErrors` and `WebMessageCode`
(`plugins/http.ts:14-40`), so the page sees `helper-missing`, `helper-signed-out`, `helper-failed`, `git-missing`,
`repo-dirty`, `repo-changed`, `repo-diverged`, `service-refused`, `service-signed-out`, `service-unreachable`,
`service-unavailable` and `index-unavailable` instead of the generic
`plugin-runtime-failed` (`http.ts:218`).

| Call | Side | What it does |
| --- | --- | --- |
| `files.pick { kind: file\|folder }` | page → core | the native dialog `bi.picksources` already uses, without the BI gate. Files: multi-select. Folders: one folder per pick, as the existing picker allows (`Pick-OEPLocalReference.ps1`); the page may pick again to add more. Returns a handle with names and count; the page never holds the bytes |
| `jobs.start { …, picks, outputs, repo: { id, stage } }` | page → core | extends the existing call. Core copies each pick to `in/picks/<handle>/`, each earlier job output or helper output to `in/outputs/<handle>/`, and the named paths of one of the app's repositories (`cards/`, `skill/`, `.index/text/`, …) to `in/repo/`, read-only, and passes HEAD. Picked folders are walked without following reparse points (junctions, symbolic links); such entries are skipped and listed. The 30 s start timer (`runtime.ts:358`) starts **after** staging, so a large staging does not count as a slow start; only the named paths are staged. A finished job's `out/files/` becomes an output handle that later jobs may stage |
| `repo.list`, `repo.create { id, title, about }`, `repo.update { id, title, about }`, `repo.delete { id }` | page → core | one Git repository per id under `plugin-data/<app>/repos/`; core keeps `title`, `about` and the remote in its record `repos/<id>.oep.json`; `repo.list` also reports whether Git is found |
| `repo.read { path, offset }` | worker → core | one byte range of a file of the job's own repository (the id comes from the job, not the call); `.git/` refused |
| `repo.apply { message?, expectedHead }` | worker → core | moves the job's `out/repo/` tree and the removals in `out/repo.remove` into the repository. Every path goes through `scopedPath` and a reparse-point check; `.git/` is refused. With `message` it commits the tracked paths and returns the new commit id; if the commit fails, the working tree is restored to HEAD. Without `message`, only paths under `.index/` may be written. Serialised per repository, refused on `repo-dirty` or `repo-changed` |
| `repo.revert { id, expectedHead }`, `repo.discard { id }` | page → core | the undo of §3.3 (HEAD only, `--abort` on failure) and discarding manual edits |
| `repo.service { action: status\|connect\|disconnect }`, `repo.serviceList`, `repo.clone { repositoryId }`, `repo.remote { id, action: create\|push\|pull, expectedHead }` | page → core | the knowledge service of §3.5; core holds the connection and credentials |
| `nav.open { target: 'repo-file', id, path }`, `nav.open { target: 'repo-folder', id }` | page → core | open one of the app's own repository files in a dedicated read-only preview endpoint that refuses `.git/` and sends `Content-Security-Policy: default-src 'none'` for HTML and SVG; or the folder in Explorer |
| `helpers.list`, `helpers.run { helper, prompt, inputs }` | page → core | run Claude Code or Codex. `inputs` are repository paths or output handles only (never page bytes); the existing `maxExternalInput` and `blockedExternalText` checks apply. Returns an output handle of the helper's `.md` files. Reuses the staged run behind `biHelperRun` (which today reads one JSON file, `external-delegations.ts:217-224`) with its existing ten-minute cap, plus the step-3 requirements R1 and R2 of the superseded design |
| `models.generate { system, user }` | worker → core | below |
| `documents.ocr { page, mime, base64, chart? }` | worker → core | OCR of one PNG or JPEG image, available to the normal jobs of every Application (owner C2); below |
| `components.agentTools` (manifest) and tool jobs | installation, core → worker | §5 |

**`helpers.list` and `helpers.run` in detail (core B, S4).**

- `helpers.list { recheck? }` returns `{ helpers: [{ id, label, provider, ready, reason? }] }`: the active Claude Code and
  Codex assistants. `reason` (R1) is `disabled`, `missing`, `signed-out`, `checking` (only while a check is queued or
  running), `probe-failed`, `probe-timeout` or `unavailable`. `recheck: true` probes every listed helper again.
- `helpers.run { helper, prompt, inputs: { repo?: { id, paths }, outputs?: [handle | { handle, paths }] } }`. `helper`
  is an id from `helpers.list`; `paths` are files or folders of that repository (walked without following links; `.git`
  refused). An output given as `{ handle, paths }` stages only those files of it (at most 256, same path rules), so one
  helper run gets one part of a rendition and stays under the helper input limit (S14).
  Inputs are staged read-only in the helper's `oep-inputs/` as `repo/<path>` and `outputs/<handle>/<path>`; a name
  segment's leading dot becomes `dot-` (`repo/.index/text/<sha>.txt` is `repo/dot-index/text/<sha>.txt`), because the
  helper copy takes no dot names. Core appends the staged names to the prompt and tells the helper to write each result
  as one `.md` file under `output/` of its working copy.
- Success: `{ output: <handle>, files: [{ path, bytes }] }`, the `.md` files under `output/` (other files are dropped).
  Helper failures are typed error codes (R2), each with `params { helper, failure, reason? }`: `helper-missing`
  (`failure: 'unavailable'`, `reason: 'missing'`), `helper-signed-out` (`reason: 'signed-out'`), and `helper-failed`
  for the rest: `failure: 'unavailable'` with another `helpers.list` reason (`disabled`, `checking`, `probe-failed`,
  `probe-timeout`, `unavailable`), or `failure` `secret`, `input-limit`, `stop-unverified`, `timeout` (the existing
  ten-minute cap), `output-missing`, `output-invalid`, `cancelled` (the page went away) or `failed`. Input and scope
  errors are `runtime-input` and `runtime-forbidden`. (Revised to the page's codes, KNOWLEDGE_PIPELINE_PAGE §5
  question 7; the first draft returned `{ failure }` as a result.)

**The knowledge-service calls in detail (core B, S6).** All four are page calls with the same scope as the other
`repo.*` calls (`dataScope: plugin-workspace`); a worker job cannot reach them, and no address secret, token or
certificate reaches the page or a worker.

- `repo.service { action: 'status' }` → `{ connection: null | { serviceId, origin, username, auth, actor, fingerprint } }`.
  `{ action: 'connect', url }` signs in with OEP's Marketplace account (no operator token from a page). A new address is
  trusted on first use (`trustedNow: true`); a changed or system-trusted certificate comes back as
  `{ connection: null, issue: 'service-pin-changed' | 'service-use-system-trust' | 'service-trust', origin, fingerprint,
  previous?, issuer? }`, and the host (`app-frame.js` `repo.service`, the same `serviceCall` as `sources.service`)
  shows OEP's own trust dialog and sends `fingerprint` (and `useSystemTrust`) only after the person trusted it. Other
  sign-in failures come back as `{ connection: null, issue, … }` with the legacy broker's issue codes.
  `{ action: 'disconnect' }` deletes the stored token and keeps the address and trusted certificate.
- `repo.serviceList` → `{ repositories: [{ repositoryId, kbId, name, local }] }`, `local` being the id of this app's
  copy or `null`.
- `repo.clone { repositoryId }` → the `repo.list` view of the new repository. Its id, `title` and `about` come from the
  clone's `kb.json`; a missing or invalid `kb.json` (including a KB nobody pushed to yet) is `repo-invalid`, an id that
  exists here is `repo-exists`, and the partial folder is deleted in both cases.
- `repo.remote { id, action, expectedHead }`: `create` → `{ head, remote: { repositoryId, kbId }, pushed: true }` (needs a
  first commit; the request key is derived from the local repository, so a retry reuses the same service KB); `push` →
  `{ head, pushed: true }`; `pull` → `{ head, updated, ahead? }` (refused with `repo-dirty` on manual edits and
  `repo-diverged` when not a fast-forward). Core's record keeps `remote: { serviceId, repositoryId, kbId }`.
  From 1.0.67, `pull` with `merge: true` merges instead, and `repo.resolve`, `repo.mergeStatus`, `repo.mergeCommit`
  and `repo.mergeAbort` are added ([KNOWLEDGE_MULTI_MAINTAINER](KNOWLEDGE_MULTI_MAINTAINER.md) §9).
- Failures: `service-refused` carries `params.reason`: `non-fast-forward`, `secret` (the service's secret scan),
  `too-large` (HTTP 413: one Git request is limited to 95,000,000 bytes, S0), `service-outdated` (a server from before
  `kind: "repo"` answers 400; the page shows 「知識服務版本太舊」) or `refused`; `too-large` also carries `params.limit` (95000000, bytes). Connection problems keep the
  legacy broker's issue in `params.issue`: `service-signed-out` when a sign-in is needed (`service-connect`,
  `service-auth`, `git-auth`, `service-marketplace-sign-in`), `service-unreachable` when the service cannot be reached
  (`service-offline`, `service-timeout`, `service-dns`, `service-refused`, `git-offline`, `service-marketplace-offline`),
  and `service-unavailable` for anything else (for example `service-pin-changed`, `service-certificate`). (Codes as
  asked in KNOWLEDGE_PIPELINE_PAGE §5 question 6.)
- **Contract change to §3.5:** `GET /v1/kbs` lists `repo` KBs only with `?kind=repo`, and without it keeps listing only
  `bi` and `document`. The legacy client (OEP 1.0.65 and older, still in use) refuses a listing with an unknown kind,
  so filtering on the client alone would break their listings as soon as a member creates a `repo` KB.

`models.generate`, `documents.ocr`, `repo.read` and `repo.apply` are worker-only: they join the `reserved` set of
`app-bridge-host.js:11-12`, so a page frame cannot call them. Nothing else is added: no `net.request`, no signing, no
schedules, no credential calls.

**`models.generate` (owner Q1: the model's own limits).** The legacy `models.complete` keeps its caps for the frozen
apps (8 calls per job, 4,000-character prompt, 24 KB in and out, `runtime.ts:1142-1150`) and its route through
`packages/knowledge` (`max_tokens` 1024 and a 37 s timeout, `knowledge-model.ts:14-24`). The new call:

- goes to the Gateway through an **unscoped** relay path, like the one the launcher starts for knowledge
  (`launcher/knowledge.ts:75`), because the main relay is scoped to conversation turns (`opencode/gateway.ts:460-468`);
  it imports nothing from `packages/knowledge`;
- sends no `max_tokens` (the model's own output limit applies), has no call count and no own timeout (the job's
  `timeoutMs` and cancel apply);
- returns `{ content, finish: 'stop' | 'length' }`;
- classifies upstream failures. Today the relay keeps the status but drops the upstream 4xx body
  (`opencode/gateway.ts:642-647`, `720-722`); the new path reads it and returns `context-too-long` for the providers'
  context-length errors, `model-unavailable` for the rest. The app's split rule is in §2.4.

Permission: the existing `modelBroker: "approved-gateway"`. OEP keeps no table of Gateway context sizes.

**`documents.ocr` for every Application (owner C2).** Today the call (and its older BI name `bi.ocr`) reaches only the
legacy document-conversion jobs, because core passes a recognizer to a job only for them (`runtime.ts:369`); the
builder sandbox (`python-sandbox.ts`, `document-recognition.ts:114`) and Workflow authoring use the same code. The
change makes it a generic call:

- core gives every normal worker job of every Application a recognizer, built lazily on the job's first OCR call with
  the existing `documentOcr` (`bi/document-ocr.ts`) and its options from `jobs.start { ocr: { language, mode } }`
  (parsed by the existing `parseOcr`; default `language: auto`, `mode: auto`). The job's frames for this method get the
  existing OCR frame size (`ocrFrameLimit`, an image of up to 10 MB). Tool jobs (§5) do not get it;
- the reading is the existing one: Windows OCR on the host first (`windows-ocr.ts`, `scripts/windows/bi-ocr.ps1`), and
  the Gateway image model only when the local result is insufficient, `mode` allows it and the Application holds the
  existing `modelBroker: "approved-gateway"` permission; without that permission only Windows OCR runs. The reply is
  today's page shape (`status`, `text`, `lines`, `ocr` provenance, `warning`);
- **no new gate or limit.** The existing bounds of the call stay as they are and apply per job: PNG or JPEG of at most
  10 MB, page numbers counting up to at most 120, at most 8 image-model pages per job (further pages keep the local
  reading with the warning `vision-budget`), 8 s per local reading; plus the job's 600 s and 512 calls. The app splits
  long scans across jobs at page boundaries (§2.4, §6.3). No new permission, consent text or classification;
- the name stays `documents.ocr` (already the general name, `document-ocr.ts:6`); `bi.ocr` stays an alias for the
  frozen apps. Nothing in the call names Knowledge.

#### 6.2.1 Call details as implemented (core A, S1–S2, 2026-12-17)

Exact shapes for the app agents. Where this differs from the table above, this section is the contract.

- **Errors.** The page sees `error.detail.code` = `plugin-<code>`: `plugin-git-missing` (424), `plugin-repo-dirty`,
  `plugin-repo-changed`, `plugin-repo-diverged`, `plugin-repo-exists`, `plugin-repo-undo-unavailable` (409),
  `plugin-repo-failed` (422, the change was rolled back), `plugin-file-not-found` (404), `plugin-service-refused`,
  `plugin-service-signed-out` (409), `plugin-service-unreachable`, `plugin-service-unavailable` (503),
  `plugin-repo-invalid` (422), `plugin-index-unavailable`, `plugin-helper-missing`, `plugin-helper-signed-out`,
  `plugin-helper-failed`. A worker call that fails raises `BrokerError` with the bare code (`repo-changed`,
  `runtime-forbidden`, …). A core error may carry details in `error.detail.params` (`PluginError(code, params)`):
  `helpers.run` failures use `{ helper, failure, reason }`, service failures `{ issue }` and `service-refused`
  `{ reason, limit? }`.
- **Permissions (existing ones, no new gate).** `repo.*` need `dataScope: "plugin-workspace"` (the repositories live in
  the app's data folder); `files.pick` needs `sourceBroker: "approved-sources"`.
- **`files.pick { kind: 'file' | 'folder', locale? }`** → `{ handle, kind, count, names }` or `{ cancelled: true }`.
  The handle is a UUID, valid for this page grant.
- **`jobs.start { worker, input, picks?: [handle], outputs?: [handle], repo?: { id, stage?: [path] } }`.** A job that
  names any of `picks`, `outputs` or `repo` (an empty list is enough) gets two folders; other jobs run as before:
  - `in/` = `<runtime>/workspace/input/` (read-only), where `<runtime>` is `Path(__file__).resolve().parent.parent` of
    the worker entry: `in/picks/<handle>/` (picked files by their names; a picked folder's contents directly, walked
    without links or junctions), `in/outputs/<handle>/`, `in/repo/<path>` (the named paths; a path ending in `/` is a
    folder), and `in/staging.json` = `{ picks: { <handle>: { kind, files, skipped: [names] } }, outputs: [handle],
    repo?: { id, head, skipped } }` (`head` is `null` before the first commit). Job folders nest deep
    (`in/outputs/<handle>/cards/<sha256>/<n>/<card>.md`) and pass 260 characters under a normal data folder: the worker
    keeps the `\?` long-path prefix of its runtime path for file access and gives SQLite the plain form (S14).
  - `out/` = `<runtime>/workspace/output/` (writable). After the job **succeeds**, `out/files/` becomes an output handle,
    reported as `output` in the job's status update. A staged output is released when a job that staged it commits
    (`repo.apply` with `committed: true`); outputs of runs that never finish are removed at OEP start after 7 days
    (housekeeping). Core B's `helpers.run` registers its output through the same `JobOutputs` store.
  - Staging a path with a `.git` part is refused (`runtime-forbidden`); `repo` binds the job to that repository for
    `repo.read` and `repo.apply`.
- **`repo.list`** → `{ git: 'found' | 'missing', repos: [{ id, title, about, created, updated, remote, head }] }`
  (the shape the page assumes, page contract question 3). `remote` is the record's remote or `null` (core B fills it).
  `head` is `null` before the first commit, else `{ id, time, kind, undoable }`: the commit id, its committer time
  (ISO 8601), its `Kind` trailer (or `null`) and whether undo is available. Core computes `undoable`: true only when
  HEAD is a `Kind: import` commit that this OEP made with `repo.apply` (core records its id in the repository record),
  so an import commit that arrived with a clone or a pull is never undoable.
  `repo.create { id, title, about? }` (id `^[a-z0-9]+(-[a-z0-9]+)*$`, at most 64, not a Windows device name; title one
  line ≤ 200; about one line ≤ 500) and `repo.update { id, title?, about? }` return one such entry; `repo.delete { id }`
  → `{ deleted: id }` and also removes the repository's grant rows; it needs no commit, HEAD or clean tree, so the
  page can delete a repository whose first `create` run failed. A new repository is empty on branch `main`.
- **`repo.read { path, offset?, length? }`** (worker) → `{ path, offset, size, base64, next? }`; `length` at most
  131,072 bytes (default), so a page always fits the 256 KiB frame; `next` is the offset of the following range.
- **`repo.apply { expectedHead, message? }`** (worker; `expectedHead` is `null` before the first commit) →
  `{ head }` without a message, `{ head, committed: true | false }` with one (`false`: nothing changed, no commit).
  `out/repo.remove` lists one repository path per line (a folder path removes the folder). On success `out/repo/` and
  `out/repo.remove` are consumed (deleted), so the job can write the index next and apply again without a message.
  `.index/` is never committed. Commit author: the app's English name and `<app id>@oep.invalid` (core does not name
  the app; for this app that is `Knowledge <oep.knowledge@oep.invalid>`).
- **`repo.revert { id, expectedHead }`** → `{ head }`, only when `head.undoable` holds (as above); the commit is
  `Revert "<subject>"` with trailers `Run: <new id>` and `Kind: undo`. **`repo.discard { id }`** → `{ head }`.
- **`nav.open { target: 'repo-file', id, path }`** opens the file in a same-origin OEP window through the runtime method
  `repo.preview { id, path }` → `{ url, name }` (a link for this workbench session, valid 10 minutes); HTML and SVG get
  `Content-Security-Policy: default-src 'none'; sandbox`, unknown types download. **`nav.open { target: 'repo-folder',
  id }`** calls `repo.reveal { id }` and opens Explorer.

#### 6.2.2 Agent tools as implemented (core A, S3 and S7, 2026-12-17)

Exact shapes for the app agents. Where this differs from §5, this section is the contract. Core names no tool: it
serves whatever an enabled Application declares.

- **Manifest `components.agentTools`** (only `format: "oep.app/v1"` with `dataScope: "plugin-workspace"`; at most 16):
  `{ name, description, inputSchema, worker, repository, stage }`.
  - `name`: `oep_` plus 2 to 7 lowercase words joined by `_` (`^oep_[a-z\d]+(?:_[a-z\d]+){1,6}$`, ≤ 64), unique, and
    not starting with `oep_custom`, `oep_knowledge`, `oep_help`, `oep_file`, `oep_web`, `oep_browser`, `oep_build` or
    `oep_capability`. The broker also never lets one replace a tool OEP or a custom MCP server already serves; a name
    two enabled apps declare is offered from the first app by id.
  - `description` ≤ 1,024 characters; say the tool only retrieves.
  - `inputSchema`: JSON Schema of `type: "object"`, ≤ 8 KiB as JSON. Core validates every call with it (Ajv) and
    refuses `tool-input` before any job; arguments over 16,000 bytes are refused the same way.
  - `worker`: one of the app's `permissions.workers`.
  - `repository`: `{ argument: "<property>" }` (the property is listed and required in the schema; the call names one
    repository) or `{ granted: true }` (the call covers every repository granted to the assistant).
  - `stage`: up to 16 repository paths to stage read-only (a path ending in `/` is a folder; no `.git`, `.` or `..`).
- **Grants.** Table `agent_app_reads (agent_id, plugin_id, repo_id)`, web schema 52 (`migrations/052_agent_app_reads.sql`);
  legacy `agent_knowledge_reads` and `verifyAgentLedger` are untouched. Agents page: `GET /api/agents` and
  `GET /api/agents/<id>` return `appRepos: [{ key, plugin, app, id, title }]` (`key` = `<app id>/<repository id>`) for
  enabled apps that declare agent tools, from the repository record files; an agent's settings carry
  `appReads: [key]`, saved with `POST /api/agents/<id> { action: 'edit', revision, appReads }`. A key that is not
  listed is refused (400) unless the agent already holds it. `repo.delete` drops that repository's rows; uninstall drops
  the app's rows (and its job outputs). Disabling the app keeps the rows but offers no tools.
- **Which assistant sees which tools.** An assistant gets an app's tools when the app is enabled and the assistant holds
  at least one grant for one of its existing repositories. Gateway turns: the broker lists the tools (read-only
  annotation) and the session permissions allow them; not for task turns or when the conversation turned knowledge
  off. Helper turns (S7): Claude Code and Codex get them through the per-run help bridge (`oep_help` server, so Claude
  sees `mcp__oep_help__<name>`), even when the turn asks no help question; Gemini CLI, Antigravity, Copilot and Cursor
  get none. The workbench tools panel lists them.
- **Tool job input** (contract change from §5: `repository` instead of `kb`, and a `format` field):
  `{ format: 'oep.app.tool/v1', tool, args, repository, head }` for `{ argument }` tools, with `in/repo/<stage paths>`;
  `{ format: 'oep.app.tool/v1', tool, args, repositories: [{ id, title, about, head }] }` for `{ granted: true }` tools,
  with `in/repos/<id>/<stage paths>` for each granted repository. `in/staging.json` gains `repos: [{ id, head,
  skipped }]` for the latter. The worker's return value is the tool result.
- **Read-only tool jobs.** A tool job may call only `repo.read` (its `{ argument }` repository) and `progress.emit`;
  every other call is `runtime-forbidden`. It gets no picks, outputs, OCR or `out/files/` handle.
- **Refusals before any job** (the tool result is `{ isError: true, error: <code> }`): `tool-unavailable` (the tool is
  not offered to this assistant now), `tool-input`, `not-granted` (the named repository is not granted or does not
  exist). Worker failures return the job's error code.
- **Queueing.** A tool job that finds no free slot (one per app plus the dashboard-read class, fewer than three overall)
  waits for one instead of failing with `runtime-busy`; the wait counts against the caller's tool budget (Gateway: the
  broker budget; helpers: the same 79 s, with Codex's MCP tool timeout raised to match).

### 6.3 Long runs and concurrency (no new limits)

- **Batching.** A worker job may run at most 600 s (`package.ts:323`) and make at most 512 calls to core
  (`python.ts:105`; `progress.emit` counts). `progress.emit { percent }` takes a whole percent from 0 to 99 that never
  goes down within a job (`runtime-input` otherwise; core reports 100 when the job ends); the app sends only rising
  values and never fails a run over progress (S14). Helper runs are started by the page, outside worker jobs, so they never
  count against a job. A worker job stops at a file boundary (or, in a long scan, an OCR page boundary, §6.2) when
  it nears either bound (the app counts its own calls and time), writes what it has to `out/files/`, and returns the
  files left; the page starts the next job with that output staged. Only the run's last job commits. Jobs last
  minutes, so the bridge's `jobs.start` rate (20 per minute, `app-bridge-host.js:17`) is not reached.
- **Tool jobs beside other jobs.** Today a plugin may run one job plus one dashboard-read job, and OEP runs fewer than
  three jobs at once across all apps (`runtime.ts:345-346`). Tool jobs join the dashboard-read class, and core
  **queues** a tool job that finds no slot, per plugin and globally, instead of failing it with `runtime-busy`. The
  wait is part of the existing tool budget (the broker's MCP timeout less up to one second, at least 79 s,
  `opencode/tool-budget.ts`). No count, rate or time limit is added.

### 6.4 Install, uninstall, security, versions

- **Uninstall** (`registry.ts:315`) keeps the app's data folder, as for every Application today, so repositories
  survive and come back on reinstall. Core deletes the app's `agent_app_reads` rows in the uninstall. Disabling the app
  hides its KBs from the Agents page and the tools. Deleting one KB deletes its folder, record and grant rows.
- **No new permission, approval or classification gate:** `agentTools` appears in the existing install consent;
  granting a KB uses the existing grant UI; the Git message of §1 is a missing-prerequisite notice, not a gate. All new
  calls act only on the calling app's own repositories, picks and outputs.
- **No new time, turn, count or rate limit:** §2.4 and §6.3.
- The app never sees credentials; it has no network; it reads and writes only its own repositories through core.
- Helper runs follow the owner's 2026-12-16 Knowledge exception (confidential text may go to the chosen helper); the
  secret check and input limit stay. Pushes to the knowledge service go through the service's own secret scan.
- **Versions:** `oep.knowledge` 1.0.0, `format: "oep.app/v1"`, `oepCompatibility: "0.0.0 || >=1.0.66 <2.0.0"`. OEP
  1.0.65 and older refuse it at preview (unknown `agentTools` key and the range). The KB server change (§3.5) ships with
  the server and is additive; an older server answers `kind: "repo"` with 400, which the app shows as 「知識服務版本太舊」.
- **Build and release:** the app has its own build script and is bundled like the other first-party apps:
  `scripts/release/build-release.mjs` and the determinism check get an `oep.knowledge` entry.

## 7. Legacy

- **Knowledge-Base 1.2.x (`oep.kb-sources`) and BI Knowledge 1.9.8 stay installed and working, side by side** with the
  new app (a different id, separate data). Their core code stays untouched except the neutral service-connection move
  of §3.5, which keeps their behaviour and tests.
- **Frozen** means: no new features, no version bumps; only fixes for data loss or security, each with the owner's OK.
  Knowledge-Base rounds stop at 1.2.20. The legacy apps are labelled 「舊版」 in Applications, and new users are sent to
  the new app. No migration or export (owner Q2).
- **Removal, later and separate:** after the owner's OK, one release removes both legacy apps and their core code, using
  the inventory of the superseded design (§1 there) as the checklist and its boundary check. Added to that checklist:
  `models.complete` (routes through `packages/knowledge`); `agent_knowledge_reads`, `verifyAgentLedger`'s vault check
  and `executionKnowledgeReads`; the legacy `kind: bi | document` paths of the KB server; the service connection's
  legacy readers. The new app's pieces (`agent_app_reads`, `models.generate`, the neutral service connection,
  `repo.*`) do not depend on any of them.
- **OCR stays in core.** `documents.ocr`, `documentOcr`, `windows-ocr.ts`, `scripts/windows/bi-ocr.ps1` and the image
  model reader `ocrVision` serve the new app, the builder sandbox and Workflows, so the removal keeps them. It moves
  them out of the legacy places they live in today: the `bi/` folder, the `bi-ocr.ps1` name, `ocrVision`'s
  construction in `launcher/knowledge.ts`, and its relay through `knowledge-model.ts`. Only the `bi.ocr` alias goes
  with the frozen apps.

## 8. Tests and release gates

- **App tests** (in the app's tree, run by its build): header subset parser and writer (each refused construct, quoting
  of indicator and boolean-like values, round trip); card check (every rule of §2.2, Evidence `n` out of range, code
  fences, Windows reserved ids, duplicate relations); Skill parsing and defaults; Skill redo with skill and import
  cards; raw naming and SHA-256 dedupe; path ② path rewriting; converter (each format; a scanned PDF, a mixed PDF and
  a PNG and a JPEG read through a fake `documents.ocr` with OCR markers in the rendition; a long scan split across jobs
  at a page boundary; TIFF refused; a blank scan rejected with the OCR warning);
  chunk splitting down to one paragraph; index build and staleness; each tool's paging.
- **Core contract tests:** `files.pick` (file multi-select, folder picks, reparse points skipped, `in/` namespaced by
  handle); job outputs as handles; start timer after staging; `repo.*` (scope, `.git/` refused, symlink refused,
  message-less apply only under `.index/`, rollback on commit failure, `expectedHead`, `repo-dirty`, undo only on an
  import HEAD, `revert --abort`); reserved worker-only methods refused from a page; error codes reach the page;
  `models.generate` (no `max_tokens`, `finish`, `context-too-long` classified, fake relay); `documents.ocr` from a
  normal job of a non-legacy test Application (local reading, the image model only with `modelBroker`, the OCR frame
  size, today's bounds unchanged, refused from a page and from a tool job, `bi.ocr` for the frozen apps unchanged);
  `agentTools` offering on
  Gateway turns and through the helper bridge with a grant, grant checked before a job, `agent_app_reads` never seen by
  `verifyAgentLedger`, disabled app hidden, uninstall clears grants; preview endpoint CSP and `.git/` refusal; Git
  missing reported.
- **Knowledge service:** KB server `kind: "repo"` creates an empty repository, legacy kinds unchanged; create, clone
  (bad `kb.json` refused), push, fast-forward pull, diverged refusal against a local test server; metadata synced after
  clone and pull; no credential reaches the worker; the legacy service tests stay green after the connection move.
- **Concurrency:** a tool call during an import, two tool calls at once, and a tool call while two other apps run jobs
  all answer (queued, not `runtime-busy`); a commit racing an undo gets `repo-changed`.
- **End to end:** install, create a KB, import synthetic cards and raw data (path ②), undo, change Skill (redo with a
  fake helper over two jobs, one commit, undo then disabled); the main assistant (fake Gateway model) and a fake
  Claude Code helper each retrieve a card with `oep_kb_find` and `oep_kb_read_raw`.
- **Browser:** the two screens, the card panel and the Git-missing message in en and zh-TW; the import-only update test.
- **Real OCR (Windows):** one app end-to-end run that imports a synthetic scanned PDF through the real Windows OCR, next
  to the existing `test:bi-ocr`; it reports `local-unavailable` instead of failing where Windows has no OCR language.
- **Legacy stays green:** `test:e2e:kb-sources`, `test:e2e:bi-plugin`, `test:e2e:kb-inbox`,
  `test:e2e:application-builders`, `test:knowledge`, and `tests/contract/frozen-applications.test.ts` (in `npm test`).
- **Release gates:** `test:plugins` (with the new app), `test:upgrade` (OEP 1.0.65 → 1.0.66 leaves legacy apps and
  data untouched), `npm run scan` 0 hits, `lint`, `typecheck`, `npm test`.

## 9. Estimate and step order

Agent-hours at AI-agent speed, sized from the work, no buffers. Revision 2 said 49 h; this adds the helper bridge (Q8),
the Skill redo (Q7), the separate grants table, the KB server change and the neutral service connection, the error
codes, the global queue, the security hardening and the app's own converter. Git bundling (Q6) is not done. Owner C2
(2026-12-17) adds OCR: S15 in core and more work in S11 and S13 (+5.5 h).

| Step | Work | Code h | Test h |
| --- | --- | --- | --- |
| S0 | Spike: tool-job start time and staging speed; `kind: "repo"` push of a local root commit to a test KB server | 1 | 0.5 |
| S1 | Core `repo.*` with Git: records, apply with scope and rollback, read, revert, discard, dirty and HEAD checks, lock, Git-missing report | 4 | 2.5 |
| S2 | Core `files.pick`, job staging and output handles, start timer after staging, `nav.open` targets with the preview endpoint, reserved methods, error codes | 2.5 | 1.5 |
| S3 | Core `agentTools`: `agent_app_reads`, Gateway offering, grant check, tool jobs with global queueing, summary staging, enabled-app filter, uninstall cleanup, tools badge | 4.5 | 2.5 |
| S4 | Core `helpers.run` for pages with handles and output folder, R1 and R2 | 2 | 1 |
| S5 | Core `models.generate` on an unscoped relay path with error classification | 1.5 | 1 |
| S6 | Core neutral service connection, `repo.service/serviceList/clone/remote`; KB server `kind: "repo"` | 4.5 | 2.5 |
| S7 | Core helper MCP bridge offers `oep_kb_*` to Claude Code and Codex (Q8) | 2.5 | 1.5 |
| S8 | Release: `build-release.mjs` and determinism entries, npm script for the app's tests | 1 | 0.5 |
| S9 | App header parser and writer, card check, Skill parsing | 2.5 | 2 |
| S10 | App placement, one-commit runs, path ②, undo state, Skill redo | 3 | 2 |
| S11 | App converter (with scanned PDFs and images through `documents.ocr`: page rendering, mixed PDFs, OCR markers, page-boundary job splits), runner (helper and Gateway), multi-job runs, chunk splitting | 5.5 | 3 |
| S12 | App index builder, summary, the four tools with paging | 2 | 1 |
| S13 | App page: two screens, card panel, service actions, Git message, help (including OCR and its reasons), en/zh-TW strings | 4.5 | 1.5 |
| S14 | End-to-end and concurrency tests, legacy labels, independent review round and fixes | 1 | 3 |
| S15 | Core `documents.ocr` for every Application's normal jobs (owner C2): lazy recognizer per job, `jobs.start { ocr }`, OCR frame size, image model only with `modelBroker`, worker-only method, not in tool jobs | 1.5 | 1 |
| **Total** | | **44** | **27** |

**71 agent-hours** (65.5 before C2). Order: S0 first (1.5 h; done on `t3/kb-pipeline-s0`,
result: go). Then four agents in parallel: core A S1 → S2 → S3 → S7 (21.5 h); core B S5 → S15 → S4 → S6 → S8 (18 h;
S15 early so app A can switch from a fake to the real call); app A S9 → S10 → S11 → S12 (21 h); app B S13 (6 h,
against the call list of §6.2 with a fake bridge). Then S14 (4 h). Critical path still about 27 hours (S0, core A,
S14), with app A now only 0.5 h shorter than core A; the owner's field test follows.

## 10. Owner decisions

Answered 2026-12-17 (recorded in DECISIONS): **Q1** Gateway caps lifted to the model's own limits
(`models.generate`); **Q2** no migration and no export; **Q3/Q5** knowledge service as create, clone, manual push and
fast-forward pull; **Q4** `oep_kb_*`; **Q6** Git required, not bundled, with an install message; **Q7** 更換 Skill
accepts the Skill and redoes all cards in one run and one commit, with no undo across it; **Q8** tools for Gateway
conversations and for Claude Code and Codex through the helper MCP bridge.

Confirmations, 2026-12-17:

- **C1 — Imported cards on 更換 Skill: as recommended.** Path-② cards that pass the new Skill stay; those that fail are
  removed in the redo commit and listed with their reasons for re-import (§2.3).
- **C2 — Scanned PDFs and images: changed from the recommendation.** They are supported in 1.0.0 through the generic
  core call `documents.ocr`, which every Application's normal jobs may use. It is built on the existing OCR without new
  gates or limits (§2.4, §6.2, S15). Images other than PNG and JPEG are refused with a reason (§2.4).

**OCR risks.** Reading quality is Windows OCR's. Traditional Chinese needs the Windows OCR language installed, or the
page falls back to the image model (with `mode: auto` and `modelBroker`) or is rejected with `local-unavailable`. The
existing per-job bound of 8 image-model pages means a scan whose local reading is poor gets the image model on 8 pages
per job, and only the local reading on the pages after them in that job, marked `vision-budget`. Lifting that bound
would be a new owner decision like Q1; it is not done here.

**Risk (resolved by S0).** A worker start per tool call could have been slow. S0 measured about 1.4 s to the first RPC
(p95 under 1.7 s), so tool calls stay worker jobs; the fallback (core answering index queries with declared SQL) is
not needed.
