# Test Solution 卡片 Application (`oep.testsolution` 1.0.0)

Design · 2026-12-18 · revision 1 (phase 1: design only, no product code) · branch `t3/testsolution-app` (from `main`
`e2081dc`) · target **OEP 1.0.67** with five small generic core changes (§11), a partial preview on 1.0.66. Next step: an
independent review, then implementation.

## 0. Summary

- The person hands the app test-solution material (PDF, PPT/PPTX, PNG, HTML). The app turns it into Markdown **cards**
  by following a company **ingest kit** the person loads into the app: agent instructions (`skills/<name>/SKILL.md`),
  Python tools (`tools/*.py`) and docs. The kit is company-internal; it is never in this repository. Everything here
  describes it generically, and every test uses a synthetic kit with invented types (§10).
- **Split of work (designer, §4).** The app converts every input to text itself. A helper (Claude Code or Codex,
  through the existing `helpers.run`) follows the chosen `SKILL.md` and **drafts**. The kit's own deterministic Python
  tools (ingest, link sources, check vault, type list and templates) run **inside the app's sandboxed worker**, not in
  the helper: today's helpers cannot run commands (§11 T2), and the worker can. The person approves the drafts before
  anything becomes a card.
- **Storage (§2).** One Git repository per **workspace**, laid out exactly like the export package (`tools/ sources/
  seed_draft/ seed/ docs/ BI/`, plus `skills/`). The kit lives *inside* the workspace, so a workspace is self-contained,
  versioned, and exported as it is. An existing package folder can be imported as a new workspace.
- **Gaps (§6).** Deterministic findings from generic, rule-driven checks (rules file from the kit), stored in the index
  and exposed through read-only agent tools; the agent reads findings and cards and explains in conversation what is
  missing.
- **Viewer (§8).** Card list | card in one split container (the Knowledge 1.0.7 `split.js` pattern), 預覽 / 原始碼,
  safe Markdown, clickable wikilinks, dead links styled.
- **Export (§9).** Folder or zip with the six top folders; sources excluded unless 「包含原始檔案」 is ticked; LLM
  config files never exported; consistency report and the kit's check-vault result shown, never blocking.

Terms: **app** = `oep.testsolution`; **core** = OEP; **kit** = the configured ingest kit; **workspace** = one card
collection (one repository); **worker** = the app's Python worker (per job, existing sandbox: AppContainer, Job object
with one process and 768 MB, no network); **helper** = Claude Code or Codex run through `helpers.run`; **run** = one
press of a stage's 執行, ending in at most one commit.

## 1. User flow and page stages

```text
┌ Test Solution 卡片 ──────────────────────────────────────── [? 說明] ┐
│ 工作區 [Example lab ▾] [+ 新增工作區] [匯入現有卡片包…]      [⚙ 設定] │
│ ① 原始資料 │ ② 執行工具包 │ ③ 檢視卡片 │ ④ 缺口 │ ⑤ 匯出             │
├──────────────────────────────────────────────────────────────────────┤
│ (stage content, same width on every stage; ③ and ④ use the split)    │
└──────────────────────────────────────────────────────────────────────┘
```

Stage tabs follow Knowledge 1.0.1+ (a stage row that is also the tab navigation; each stage has its own 執行; a
separate ⚙ 設定 button in the header). Every stage shows progress (`progress.emit` percent and a line of text), a log
(the last run's log lines, kept in `.index/runs/<run>.log`), and 停止 while anything runs. **No time limit anywhere**
(owner policy): every wait takes the cancel signal and nothing times out (core change T5, §11).

| Stage | What the person does | What happens |
| --- | --- | --- |
| ① 原始資料 | 選擇檔案… / 選擇資料夾… (`files.pick`), list of sources with type, size, conversion state, 移除 | A worker run stores each file as `sources/<hash8>-<name>.<ext>`, updates `sources/_map.csv`, converts it to text (§4.1) and commits once (`Kind: import`, undoable) |
| ② 執行工具包 | Choose sources (default: not yet drafted), the helper, 執行; then review the drafts and 核准全部 / 核准選取 / 捨棄; then 匯入卡片 | Helper drafts (§4.2) → review (§4.3) → promote, ingest, link sources, check vault through the kit tools in the worker (§4.4), one commit |
| ③ 檢視卡片 | Filter by type, search, pick a card; 預覽 / 原始碼 | §7 |
| ④ 缺口 | Findings grouped by rule and type, fill-rate table per type; clicking a finding opens the card in the split | §6; 重新檢查 rebuilds the index and findings |
| ⑤ 匯出 | Folder or zip, 「包含原始檔案」 (unchecked), 匯出 | §9 |
| ⚙ 設定 | Kit, Skill, tool steps, gap rules, helper, conversion | §3 |

Other actions in a `⋯` menu: 撤銷上一次 (core `repo.revert`, only while HEAD is this OEP's import commit), 重建索引,
開啟資料夾 (`nav.open` repo-folder), 重新命名, 刪除工作區.

**Nothing is refused (owner policy, 2026-12-18).** Inputs of any type are stored; a file the app cannot convert is kept
with an empty rendition and a note. A malformed card, rules file or Skill is used as far as it parses, with defaults for
the rest; problems become gap findings or log lines, never a blocked stage.

## 2. Storage

### 2.1 Decision: one app repository per workspace

Core's `repo.*` (OEP 1.0.66, `plugins/repositories.ts`) gives each app Git repositories under
`<DATA>/plugin-data/oep.testsolution/repos/<id>/`, with one-commit runs, undo of the last import, manual-edit
detection, staging into jobs and read-only preview. The 1.0.66 agent tools are **repository-based** (`agentTools[]
.repository` is required today, `package.ts:432-445`; grants are per repository, `agent_app_reads`), so the cards must be
in a repository for the agent to read them. Plain app data (`data.read/write`) is rejected: no history, no undo, no
agent tools, and a 128 KiB value cap (DATA_APPLICATIONS A7).

Multiple workspaces = multiple repositories (`repo.list`). Each appears on the Agents page as one grantable item.

### 2.2 Layout (= the export package plus derived files)

```text
testsolution.json          app settings for this workspace (§3), committed
skills/<name>/SKILL.md     the kit's agent instructions (one or more)
tools/*.py                 the kit's Python tools (LLM config files are not imported, §3.1)
docs/                      the kit's human docs; the gap rules file usually lives here (§6.1)
sources/<hash8>-<file>.<ext>   original inputs, flat
sources/_map.csv           token,file
seed_draft/<hash8>/<type>.csv  drafts proposed by the helper (§4.2)
seed_draft/batch_manifest.csv  hash8,file,type,domain,action,rows,output,reason
seed/<batch>/<type>_<hash8>.csv  approved drafts (§4.3)
BI/<TypeFolder>/<name>.md  the cards
BI/_Templates/             optional, from the kit
.index/                    never committed (core rule): index.sqlite, summary.json, text/<hash8>.md,
                           schema/ (type list and templates from the kit), runs/<run>.log
```

- **Sources in Git.** About 730 MB of binaries is fine for a local repository (stored once, deduplicated by content,
  never pushed: this app has no knowledge-service sync in 1.0.0). S0 measures `repo.apply` and a commit of a
  700 MB synthetic tree (§12).
- **hash8.** For a new file, `hash8` is the first 8 hex characters of a hash of its bytes. The kit defines which hash;
  `testsolution.json` `hash` holds it (`sha256` default, also `sha1`, `md5`). On package import the app recomputes the
  three for the sources and keeps the one that matches the existing names (deterministic auto-detection; no question).
  Existing names are never rewritten.
- **Name sanitising** for new source names follows the kit rule (`\ / : * ? " < > | # ^ [ ]` → `-`), which is the
  default of the configurable `forbiddenNameChars` (§6.1).

### 2.3 Workspaces: create, import, delete

- **新增工作區**: name and 說明（給 AI）; then 「工具包從哪裡來」: 選擇工具包資料夾… (`files.pick { kind: folder }`) or
  從工作區複製 (another workspace's `skills/ tools/ docs/ BI/_Templates/` and `testsolution.json`). One run copies them in
  and commits (`Kind: kit`).
- **匯入現有卡片包…**: pick a folder with the package layout (the example layout). The app copies every top folder it
  finds into a new workspace in one commit (`Kind: import`), derives `testsolution.json` defaults (§3.2), detects
  `hash`, builds the index and findings. Partial packages (cards only, no tools) are accepted: stages that need the kit
  then say 「這個工作區還沒有工具包」 with a button to load one.
- **更新工具包**: same pick, replaces `skills/ tools/ docs/` in one commit (`Kind: kit`); cards are untouched.
- **刪除工作區**: `repo.delete` (removes its grants too).

Large picks: `jobs.start` copies a picked folder into the job's `in/picks/` (Knowledge design §6.2.1), and the worker
writes it to `out/repo/` for `repo.apply`. Each job copies at most as much as fits its run; the import continues in
the next job with the rest (the Knowledge chain pattern, `next`), and only the last job commits.

## 3. Settings (⚙ 設定)

### 3.1 What is configured, and where it is kept

| Setting | Kept in | Notes |
| --- | --- | --- |
| Kit (load / update / copy from workspace) | the workspace (`skills/ tools/ docs/`) | §2.3. Files whose name matches `excludeAlways` (default `*llm_config*`, `*.env`, `*secret*`) are not copied in |
| Skill to follow | `testsolution.json` `skill` | dropdown of `skills/*/SKILL.md`; default the only one, or the first alphabetically |
| Schema tool | `schemaTool` | the tool that answers `--list-types` and `--emit-templates DIR`; default: the first `tools/*.py` whose `--help` text (run in the worker) mentions both options |
| Tool steps | `steps[]` | below |
| Gap rules file | `gapRules` | default: the first of `docs/gap-rules.{yaml,yml,json}`, `gap-rules.*` at the root; none = built-in defaults (§6.1) |
| Hash for new sources | `hash` | §2.2 |
| Helper | page viewer value (per computer) | `helpers.list`; like Knowledge's 預設處理方式 |
| Conversion | `convert` | OCR language and mode for `documents.ocr` (`auto` default) |

`testsolution.json` (format `oep.testsolution/1`) is committed so a workspace and its export carry their own pipeline;
the helper choice is per computer because helpers are signed in per computer.

### 3.2 Tool steps

```json
{ "format": "oep.testsolution/1", "skill": "skills/example/SKILL.md", "schemaTool": "tools/schema.py",
  "hash": "sha256", "gapRules": "docs/gap-rules.yaml",
  "steps": [
    { "role": "promote", "script": "tools/promote.py", "args": ["--batch", "{batch}"], "enabled": false },
    { "role": "ingest",  "script": "tools/ingest.py",  "args": ["--seed", "seed/{batch}", "--vault", "BI"] },
    { "role": "link",    "script": "tools/link_sources.py", "args": ["--vault", "BI", "--sources", "sources"] },
    { "role": "check",   "script": "tools/check_vault.py", "args": ["BI"] } ] }
```

- Roles: `promote` (optional; when disabled the app writes `seed/<batch>/` itself, §4.3), `ingest`, `link`, `check`.
  (The kit's `convert` and `triage` steps are replaced by the app's conversion and the helper, §4.)
- `args` placeholders: `{root}` (the working tree), `{batch}` (the batch id, `YYYYMMDD-HHMM`), `{templates}`
  (`.index/schema/templates`). Paths are relative to `{root}`, which is also the working directory.
- **Defaults on load** (no question asked): each `tools/*.py` whose file name contains a role word (`promote`, `ingest`,
  `link`, `check`/`lint`) fills that role with no arguments; the person adjusts in 設定. 測試此步驟 runs one step on a
  copy and shows its exit code and log, without committing.

## 4. Ingest flow

### 4.1 Conversion (stage ①, the app's own code)

The worker converts each source to `.index/text/<hash8>.md` with a converter copied from Knowledge
(`plugins/knowledge/payload/kbapp/convert/`: PDF text layer with `pypdfium2`, OCR fallback per page through
`documents.ocr`; PPTX/DOCX/XLSX with the standard library; HTML with `html.parser`; PNG/JPEG through `documents.ocr`).
Apps are self-contained, so the code is copied into this app's payload, not imported across apps.

- Every input gets text: HTML (the kit has no HTML reader), images (the kit's vision module is missing) and also PDF
  and PPTX. The kit's convert tool is **not** run: it calls the external `pdftotext` program, and a worker may not start
  a second process (`scripts/windows/plugin-job.py:287-288`, one process per Job).
- Legacy `.ppt` (binary) has no standard-library reader: stored, rendition empty with the note 「舊版 PPT 請另存為 PPTX」;
  the helper still gets the file name. Nothing refused.
- OCR follows the call's per-job bounds (120 pages, 8 image-model pages, Knowledge §6.2); long scans continue in the next
  job at a page boundary.
- The rendition starts with a header line (`<!-- source: sources/<hash8>-<file> · pages: n · ocr: k -->`) so the
  helper can cite the source file name the cards will link to.

### 4.2 Drafting (stage ②, helper)

For each selected source, the page calls `helpers.run`:

- **Prompt** (the app's `prompts/draft.md`, English): follow `SKILL.md`; you cannot run commands, the app has already
  run the tools the Skill names and their results are attached (type list, templates); write the drafts the Skill
  describes for this one source; write CSV files only as `seed_draft/<hash8>/<type>.csv.md` and one
  `manifest.csv.md` with the `batch_manifest.csv` rows for this source; leave fields you cannot fill from the source
  empty (the gap checks find them).
- **Inputs** (repository paths and output handles only, existing rules): `skills/<chosen>/` (whole folder), `docs/`
  except the gap rules file and large binaries, `.index/schema/` (type list and templates, produced by a worker job that
  runs `schemaTool --list-types` and `--emit-templates`), and `.index/text/<hash8>.md` (staged as
  `repo/dot-index/text/<hash8>.md`, helper copies take no dot names). Never `tools/` (not needed; and an LLM config
  with a key would trip the secret check `blockedExternalText`, `runs/external-sources.ts:23`).
- **Size.** One run's inputs stay under the helper input limit (40 MiB, `runs/external-sources.ts:27`); a rendition that
  does not fit is sent in consecutive parts, one run each (Knowledge §2.4), and their outputs are merged per type.
- **Output.** `helpers.run` returns only `.md` files today (`runs/external-delegations.ts:316-318`). On 1.0.66 the app
  asks for `<name>.csv.md` and strips the `.md`; with core T1 (§11) it asks for `.csv` directly. A following worker job
  writes them to `seed_draft/<hash8>/` and merges the manifest rows into `seed_draft/batch_manifest.csv` (rows of that
  `hash8` replaced). Drafts are committed at once (`Kind: draft`), so nothing is lost if the page closes.
- Helper failures use the existing typed codes (`helper-missing`, `helper-signed-out`, `helper-failed` with `failure`);
  the stage shows them per source and continues with the next. 停止 cancels the current run (the page's client signal).
- Background drafting without the page (APP_INTAKE I7 `next.helpers`) is possible later; 1.0.0 drafts from the page.

### 4.3 Review and approve (stage ②)

The kit has a human approve step; the app makes it a review list:

- One row per draft file (`hash8`, source name, type, rows, the manifest's `action` and `reason`), opening a table view
  of the CSV in the split (list | table). Rows have checkboxes, all ticked by default.
- **核准全部**, **核准選取** (the ticked files and, inside them, the ticked rows), **捨棄** (moves drafts out of
  `seed_draft/` in the commit; undoable).
- Approval creates batch `{batch}` and writes `seed/{batch}/<type>_<hash8>.csv` with the approved rows. If the
  `promote` step is enabled, the kit tool does this instead (with the kit's own guards) on a working tree containing
  only the approved drafts.
- No validation of the drafts by the app; the kit's tools guard what becomes a card (schema fields only, enums, numbers
  verbatim, evidence grade cap) in the next step.

### 4.4 Kit tools in the worker (stage ②, 匯入卡片)

One worker run, `op: kit`, for the approved batch:

1. **Working tree.** The job stages `testsolution.json`, `tools/`, `docs/`, `skills/`, `BI/`, `seed/{batch}/`,
   `seed_draft/batch_manifest.csv` and `sources/` (`jobs.start { repo: { id, stage } }`); the worker copies them to
   `out/work/` (staged inputs are read-only; the kit writes in place).
2. **Each enabled step in order** (`promote` if enabled, `ingest`, `link`, `check`): the worker runs
   `runpy.run_path(script, run_name="__main__")` with `sys.argv = [script, *args]`, the working directory and
   `sys.path[0]` set to the working tree, `sys.stdout`/`sys.stderr` redirected to the run log, `SystemExit` caught (its
   code is the step's exit code), and any other exception logged with its traceback. A non-zero exit of `ingest` or
   `link` stops the run (the log says why; nothing is committed); `check` exiting 1 is a **result**, not a failure:
   its log and exit code are saved to `.index/check.json` and shown in ② and ⑤ (owner: shown, never blocking).
3. **Commit.** The worker compares `out/work/` with the staged tree and writes changed and new files to `out/repo/`
   and removals to `out/repo.remove`, then `repo.apply { expectedHead, message }` (`Kind: import`, so 撤銷上一次
   works). Then it builds the index and findings (§5, §6) and writes them with a message-less `repo.apply` (only
   `.index/` may change).

- **Libraries.** The kit's tools need YAML, Excel, Word and PowerPoint libraries. A worker sees only dependencies its
  manifest declares, copied from OEP's Python 3.12 (`plugins/python.ts:22-60`), and a missing one today fails the
  install (`validatePythonDependencies`, `python.ts:63-66`). The app therefore has **two workers**: `oep.testsolution.
  worker` (no dependency besides `pypdfium2`, as Knowledge) for everything else, and `oep.testsolution.kit` that runs
  steps and declares the kit libraries as **optional** (core T4, §11). A missing library becomes the step log line
  「工具包需要 Python 套件 yaml：請在 OEP 使用的 Python 安裝 PyYAML」, never an install failure.
- **UTF-8.** The kit needs `PYTHONUTF8=1` on Windows. UTF-8 mode cannot be switched on inside a running interpreter;
  core T7 (§11) starts the kit worker in UTF-8 mode. On 1.0.66 the runner falls back to patching `open`'s default
  encoding for the step (best effort, logged).
- **One process.** A kit tool that starts a subprocess fails in the worker (one process per Job); the step log shows
  the Python error. This is why conversion is the app's (§4.1).
- **Time.** The kit tools are opaque, so a step cannot be split across jobs. The kit worker declares no timeout
  (core T5, §11); 停止 (`jobs.cancel`) ends it.
- **Sandbox.** The kit's code runs with exactly the worker sandbox: no network, no files outside its job folder, one
  process, 768 MB. It is the person's own code running on their computer with less access than they have.

## 5. Card model and index

### 5.1 Reading a card (lenient)

- Front matter between `---` lines; the app's own parser (from Knowledge `kbapp/header.py`) extended for the kit's
  forms: flow lists `[a, b]`, quoted strings, wikilinks `"[[name]]"` and link lists `["[[a]]","[[b]]"]`, dates
  `YYYY-MM-DD` kept as strings. Nothing outside the subset is refused: an unparsed line is kept as raw text and becomes
  a `front-matter` finding.
- `type` = the `type` key (expected first; a card without it gets the folder name as type and a finding).
- **Primary key = basename** (`BI/<Folder>/<name>.md` → `name`); duplicates across folders are kept and reported
  (`duplicate-name`).
- Body: `## ` sections by line (outside code fences). Wikilinks are found in front matter values and body text
  (`[[name]]`, `[[name|label]]`, `[[name#section]]` → `name`).
- `source_docs` entries resolve against `sources/` by exact file name (extension included).

### 5.2 `.index/index.sqlite` (derived, rebuilt after every commit; never committed)

```sql
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT; -- format oep.ts-index/1, built_from, rules_sha256
CREATE TABLE cards (name TEXT NOT NULL, path TEXT PRIMARY KEY, type TEXT NOT NULL, folder TEXT NOT NULL,
  updated TEXT, confidence TEXT, bytes INTEGER NOT NULL, front TEXT NOT NULL, body TEXT NOT NULL) STRICT;
CREATE TABLE fields (path TEXT NOT NULL, key TEXT NOT NULL, ord INTEGER NOT NULL, value TEXT NOT NULL,
  PRIMARY KEY (path, key, ord)) STRICT;            -- list values one row each; links without the brackets
CREATE TABLE links (path TEXT NOT NULL, target TEXT NOT NULL, place TEXT NOT NULL, resolved INTEGER NOT NULL) STRICT;
CREATE TABLE sources (file TEXT PRIMARY KEY, hash8 TEXT, bytes INTEGER, text_chars INTEGER) STRICT;
CREATE TABLE card_sources (path TEXT NOT NULL, file TEXT NOT NULL, resolved INTEGER NOT NULL) STRICT;
CREATE TABLE types (type TEXT PRIMARY KEY, folder TEXT, cards INTEGER NOT NULL, declared TEXT NOT NULL) STRICT;
CREATE TABLE fill (type TEXT NOT NULL, field TEXT NOT NULL, filled INTEGER NOT NULL, total INTEGER NOT NULL,
  PRIMARY KEY (type, field)) STRICT;
CREATE TABLE findings (id INTEGER PRIMARY KEY, rule TEXT NOT NULL, severity TEXT NOT NULL, path TEXT,
  type TEXT, field TEXT, detail TEXT NOT NULL) STRICT;
CREATE VIRTUAL TABLE card_text USING fts5(name, body);   -- when the worker's SQLite has FTS5, else LIKE
```

`types.declared` holds the fields the kit's templates declare for the type (from `.index/schema/`), so fill rates count
declared fields that no card uses yet. Scale: about 1,200 cards and 5 MB build in seconds (Knowledge measured a few
thousand cards). `summary.json` (title, about, types with counts, finding counts by rule, `built_from`) feeds the list
tool. Staleness: tools compare `built_from` with HEAD and say which commit they answer for (Knowledge §4).

## 6. Gaps

### 6.1 The gap rules file (from the kit; never in this repository)

A YAML-subset or JSON file; every key optional; unknown keys ignored; unparsed parts become a `rules` finding.

```yaml
format: oep.ts-gaps/1
placeholders: ["TBD", "TODO", "???", "待補"]     # default: TBD, TODO, FIXME, ???, 待補, 待確認
staleDays: 365                                  # default 365; 0 turns the check off
forbiddenNameChars: '\/:*?"<>|#^[]'            # default: the kit's sanitising set
sourceField: source_docs                         # default source_docs
updatedField: updated                            # default updated
severity: { required: high, dead-link: high, placeholder: medium, no-source: medium, stale: low }
types:
  widget:                                        # synthetic example type
    required: [vendor, interface]
    sections: [Overview, Limits]                 # required ## sections (optional)
    placeholdersIn: [body, fields]
```

### 6.2 Built-in checks (generic, deterministic)

| Rule id | Finding |
| --- | --- |
| `required` | a field listed as required for the card's type is missing, empty, `[]` or `""` |
| `section` | a required `## ` section is missing or empty |
| `placeholder` | a placeholder marker in the body or a field value (case-insensitive, whole token) |
| `no-source` | `sourceField` missing or empty |
| `source-missing` | a `sourceField` entry names no file in `sources/` (only when the workspace has sources) |
| `dead-link` | a wikilink whose target basename is no card |
| `name-chars` | the basename contains a `forbiddenNameChars` character |
| `stale` | `updatedField` older than `staleDays` before the index build date, or not a date |
| `duplicate-name` | the same basename in two folders |
| `front-matter` / `no-type` / `rules` | parse leniency notes (§5.1, §6.1) |

Plus **statistics**: per type, card count and per declared or observed field the fill rate (`filled/total`).

Findings are computed during the index build (§4.4 step 3, 重新檢查, and after import), in the same job, and stored
in `findings`; they are data, never a gate.

### 6.3 AI judgement in conversation

The agent calls `oep_testsolution_gaps` and `oep_testsolution_stats`, reads the cards concerned with
`oep_testsolution_read`, and explains in its own words what is missing and what to add (for example: three cards of a
type lack the interface field, and the source deck on page 4 seems to state it). The tool descriptions say so; the app
adds no model call of its own for gaps.

## 7. Agent tools (read-only)

Names follow the 1.0.68 rule `oep_<last segment of the app id>_*` (DATA_APPLICATIONS A4), so they need no rename
later; 1.0.66 accepts them too (`^oep_[a-z\d]+(?:_[a-z\d]+){1,6}$`). The owner's example names (`oep_ts_*`) would have
to be renamed in 1.0.68 (open question Q2).

| Tool | Repository | Stage | Input | Output |
| --- | --- | --- | --- | --- |
| `oep_testsolution_list` | `{ granted: true }` | `.index/summary.json` | `cursor?` | workspaces: `id, title, about, cards, types: [{ type, cards }], findings: { <rule>: n }, built_from` |
| `oep_testsolution_search` | `{ argument: "workspace" }` | `.index/index.sqlite` | `workspace`, `type?`, `fields?: { <key>: [values] }` (all keys match, any value), `text?` (words in name or body), `cursor?` | cards: `name, type, path, updated`, the matching field values, a 200-character snippet |
| `oep_testsolution_read` | `{ argument: "workspace" }` | `.index/index.sqlite` | `workspace`, `name` or `path`, `cursor?` | front matter (parsed), body page, links out (resolved or not), links in, its findings |
| `oep_testsolution_gaps` | `{ argument: "workspace" }` | `.index/index.sqlite` | `workspace`, `type?`, `rule?`, `card?`, `cursor?` | findings `{ rule, severity, card, type, field, detail }` plus counts by rule and type |
| `oep_testsolution_stats` | `{ argument: "workspace" }` | `.index/index.sqlite` | `workspace`, `type?` | per type: cards, fields with `filled/total`, lowest-filled fields first |

- Every schema has `additionalProperties: false`; core validates it (Ajv) before any job.
- **Size limits are bytes, never time or count.** Each answer's JSON is at most **64 KiB** (as the worker frame encodes
  it, the Knowledge `PAGE_BYTES`), well under the 256 KiB frame; anything longer comes in pages with `next`. A card body
  longer than a page is cut at a line boundary. No row or call count limit.
- Tool jobs only read: they may call `repo.read` and `progress.emit` (core rule, `runtime.ts:1403`).
- **Who gets them.** Any assistant granted a workspace on the Agents page: Gateway conversations (main agent included)
  and Claude Code / Codex helper turns through the helper MCP bridge (OEP 1.0.66). A **dedicated bot**: on the web, an
  assistant with a grant works on 1.0.66; on Telegram it needs A12 (1.0.68, application tools on Telegram); creating
  it from the app needs A6 bot templates (1.0.68) (§11).

## 8. Viewer (stage ③, also used by ④)

- **One split container** (Knowledge 1.0.7 `ui/split.js` and its CSS on `t3/knowledge-107-ui`, copied): card list on
  the left (type filter, search, name and type per row, finding badge), the selected card on the right; a vertical
  splitter (`role="separator"`, arrow keys 2 %, Shift 10 %, Home/End, `aria-valuenow`), ratio kept in the page's viewer
  value `layout` per stage; both panes the same height, filling the frame below the header (minimum 360 px), each
  scrolling on its own; with nothing selected the list takes the full width.
- The right pane has **預覽 | 原始碼** (a two-button segmented control; the choice is remembered). 原始碼 shows the file
  text in a `<pre>` (text nodes only).
- **Rendering is safe**: Knowledge's `markdown.js` (DOM nodes and text only, no HTML strings; raw HTML in a card shows
  as text). Front matter is shown as a field table above the body.
- **Wikilinks** become buttons that open the target card in the same pane (history: Alt+← returns); a dead link is
  styled as dead (dashed underline, 「找不到卡片」 tooltip) and is not a button. Links in front matter values work the same.
- **Dataview blocks** (` ```dataview `) render as code blocks, never executed.
- `source_docs` entries open the source in OEP's read-only preview (`nav.open { target: 'repo-file' }`, CSP
  `default-src 'none'; sandbox` for HTML), and missing ones are styled dead.
- Performance: the list is virtualised over 1,200+ rows (only visible rows drawn); a card is read on selection with a
  `read` worker job from the index (no full reload).

## 9. Export (stage ⑤)

- **Format: both.** 匯出到資料夾 (a new folder named `<workspace>-<date>`) or 匯出為 ZIP (one file, same layout inside).
  Folder is the default (the kit works on folders; a zip of 730 MB of sources is slow to open on Windows).
- **Layout:** `tools/ sources/ seed_draft/ seed/ docs/ BI/`, plus `skills/` and `testsolution.json` (needed to run the
  kit again; open question Q4). `.index/` and `.git/` never.
- **「包含原始檔案」, unchecked by default.** Unticked: `sources/` holds only `_map.csv`. Ticked: all sources.
- **Never exported:** files matching the exclusion list (default `*llm_config*`, `*.env`, `*secret*`, editable in ⚙),
  even if the import skipped nothing (a file added by hand in the folder).
- **Consistency report** (computed from the index and shown in ⑤ before and after export; never blocking): every
  card's `source_docs` resolves in `sources/` (only when sources are included); `batch_manifest.csv` rows match the
  drafts in `seed_draft/` both ways; the latest check-vault result (§4.4) with 重新執行檢查.
- **How the bytes move:** core T6 (§11): the page calls `files.export`, core shows the save dialog and copies straight
  from the repository (no frame, no worker staging), with progress and 停止. On 1.0.66 the only route is
  `ui.download` of bytes the page holds (16 MiB per message, `apps/web/src/app-bridge-host.js:6`): the preview offers a
  zip without sources when it fits, and says 「含原始檔案的匯出需要 OEP 1.0.67」 otherwise.

## 10. Security

- **Public repository.** The real kit, its schema values, card types, rules file and output never enter this
  repository. Fixtures (`plugins/testsolution/tests/fixtures/`) are a synthetic kit: invented types (`widget`,
  `fixture-plan`, `test-step`), invented fields and names, a tiny `tools/schema.py` with `--list-types` and
  `--emit-templates`, `ingest.py`, `link_sources.py`, `check_vault.py` written for the tests, `skills/example/SKILL.md`,
  `docs/gap-rules.yaml`, and generated PDF/PPTX/PNG/HTML samples. `npm run scan` stays at 0 hits.
- **Sandboxing as core provides it.** Kit tools and all app code run in the worker sandbox (§4.4); helpers run in their
  existing sandboxed copy with only staged inputs, no MCP and no search (`runs/external-delegations.ts:208-212`), and
  their output is limited to the files they write under `output/`. The app holds no network permission
  (`modelBroker` for the OCR image-model fallback only, as Knowledge).
- **Secrets.** LLM config files are not imported, never staged for helpers, never exported; the helper secret check
  stays. The app never sees credentials.
- **HTML sources** are converted as text (`html.parser`, no script execution) and previewed only through core's
  sandboxed preview endpoint.
- **No new gate.** Install consent lists the agent tools as for Knowledge; grants use the Agents page.

## 11. Core gaps and the version plan

What works on **OEP 1.0.66 as is**: workspaces as repositories (`repo.*`), picks and staging, conversion with
`documents.ocr`, helper drafting (with the `.csv.md` workaround), one-commit runs and undo, read-only agent tools for
Gateway and helper turns, the split viewer, the read-only preview, `ui.download` for small exports.

| # | Gap (today, file:line) | Proposed core change | OEP | Needed for |
| --- | --- | --- | --- | --- |
| T1 | `helpers.run` keeps only `output/**/*.md` (`runs/external-delegations.ts:316-318`; prompt at `:311-312`) | `helpers.run { outputTypes?: ['md','csv','json','txt'] }`, default `['md']`; the prompt names the allowed types | 1.0.67 | clean CSV drafts (workaround exists) |
| T2 | Helpers cannot run commands: Claude Code gets `--disallowedTools Bash PowerShell` (`runs/external-cli.ts:455`); Codex runs `--sandbox workspace-write` with no promise of Python or the kit libraries (`:435`) | **None proposed**: kit tools run in the worker (§4.4). A helper "may run `python tools/*.py`" mode would be a new security surface (open question Q1) | — | — |
| T3 | Worker Job allows one process (`scripts/windows/plugin-job.py:287-288`) | None: the app converts itself (§4.1) | — | — |
| T4 | Worker dependencies are all required: checked at install (`plugins/python.ts:63-66`), and a missing one fails every job (`python.ts:51-60`, `python-dependencies`) | `pythonWorkers[].dependencies[].optional: true`: skipped at install and staging when absent; `in/staging.json` gains `missingDependencies`. Also drop the 12 s `timeout` of the dependency inspection (`python.ts:54`, owner time-guard policy) | 1.0.67 | kit tools that import YAML/Excel/Word/PowerPoint libraries |
| T5 | Page jobs have a manifest timeout of 1–600 s (`plugins/package.ts:322-323`, armed at `plugins/runtime.ts:481`); the 2026-12-18 decision removed it only for apps with connections, and `helpers.run`'s 600 s cap (`runs/external-delegations.ts:36,304-306`) is already planned for removal in 1.0.67 | `timeoutMs: 0` (or omitted with a new manifest flag) = no timer, `OEP_PLUGIN_TIMEOUT=0`, for any app's page jobs; `jobs.cancel` ends them (owner: 「時間的限制都拿掉」) | 1.0.67 | opaque kit steps, large imports and exports |
| T6 | No way to save a large result: `ui.download` takes bytes from the page, at most 16 MiB per message (`apps/web/src/app-bridge-host.js:6`, `apps/web/src/app-frame.js:182-190`) | Page call `files.export { repo: { id, paths, exclude? }, outputs?, format: 'folder' \| 'zip', name }`: host save dialog, core copies or zips from the app's own repository and output handles, `.git` refused, progress events, cancellable, no time limit | 1.0.67 | export with sources |
| T7 | Workers do not run in Python UTF-8 mode (no `-X utf8` / `PYTHONUTF8` in `plugins/python.ts` or `scripts/windows/plugin-job.py`) | `pythonWorkers[].utf8: true` starts that worker with `-X utf8` | 1.0.67 | kit tools on Windows |
| T8 | Telegram turns get no application tools (`telegram/service.ts:48`, `main.ts:824`) | **A12**, already planned | 1.0.68 | dedicated bot on Telegram |
| T9 | No way for an app to create its own bot | **A6** bot templates, already planned (Skill: 「Test Solution 缺口顧問」) | 1.0.68 | one-click dedicated bot |
| — | `files.pick` handles live only for the page grant (`plugins/runtime.ts:1559-1561`) | None: the kit is copied into the workspace (§2.3) | — | — |
| — | Tool-call wait of about 79 s on the agent bridges (`opencode/broker-mcp.ts:184`) | None here; its planned removal after 1.0.68 also covers these tools | later | — |

**Plan.** Ship `oep.testsolution` 1.0.0 with `oepCompatibility: ">=1.0.67 <2.0.0"` once T1, T4–T7 are in 1.0.67
(core ≈ 8.5 h, §12). A preview build for 1.0.66 is possible with: drafts via `.csv.md`, kit steps limited to tools that
need only the standard library, a 600 s limit per kit step, and exports without sources under 16 MiB. The dedicated
Telegram bot and its template follow in 1.0.68 (A12, A6), with no app change beyond a `botTemplates` entry.

## 12. Tests and estimate

**App tests** (Python, in `plugins/testsolution/tests/`, run by the app's build; fake core as Knowledge's
`fakecore.py`): front matter parser on every kit form (flow lists, quoted wikilinks, link lists, dates, unparsed lines
kept); basename keys and duplicates; wikilink extraction (`|label`, `#section`); every gap rule with and without a rules
file, defaults, unknown keys ignored; fill rates with declared-but-unused fields; index build and staleness; each tool's
paging at the 64 KiB boundary; converter (PDF text layer, scanned PDF and PNG through a fake `documents.ocr`, PPTX,
HTML with scripts as text, `.ppt` kept with a note); hash detection on import; tool runner (`argv`, working directory,
stdout capture, `SystemExit` codes, exception tracebacks, missing optional library message, check exit 1 is a result);
diff to `out/repo/` and `repo.remove`; draft merge and manifest row replacement; approve all and some rows; export
inclusion and exclusion lists and the consistency report.

**Core tests** (T1, T4–T7): `outputTypes` filter and default; optional dependency absent at install and in a job, present
case unchanged; no timer with `timeoutMs: 0` on a fake clock and cancel ending the job; `files.export` folder and zip,
`.git` refused, exclusions, cancel mid-copy, no frame bytes; worker started with `-X utf8` reads a UTF-8 file with the
default encoding.

**End to end** (synthetic kit, real core): create a workspace from the fixture kit, add one source of each type, draft
with a fake helper, approve some rows, run the kit steps, see cards, findings and stats; the main agent (fake Gateway
model) and a fake Claude Code helper call the five tools with a grant; import the synthetic package folder; export with
and without sources and check that `tools/llm_config.yaml` is absent; undo the last import. **Browser:** the stage tabs,
the split (drag, keys, persisted ratio, equal heights), 預覽/原始碼, wikilink click and dead link style, in en and zh-TW.
**Release gates:** `test:plugins`, the app's tests, `lint`, `typecheck`, `npm test`, `npm run scan` 0 hits.

**Estimate** (AI-agent hours, no buffers):

| Step | Work | Code h | Test h |
| --- | --- | --- | --- |
| S0 | Spike: stage and `repo.apply` 700 MB of synthetic sources; a synthetic kit tool via `runpy` in the sandbox | 0.5 | 0.5 |
| C1 | Core T1, T4, T5, T7 | 2 | 1.5 |
| C2 | Core T6 `files.export` | 2 | 1 |
| A1 | Front matter parser, card model, index, summary | 2 | 1 |
| A2 | Gap rules and checks, fill rates | 1.5 | 1 |
| A3 | Converter (copied) plus HTML/PNG/`.ppt` notes, hash detection, workspace import, kit load | 1.5 | 1 |
| A4 | Kit tool runner and the `op: kit` run (working tree, steps, diff, commit) | 2 | 1 |
| A5 | Helper drafting, draft merge, review and approve, promote | 2 | 1 |
| A6 | Five agent tools with paging | 1 | 1 |
| A7 | Page: stages, ⚙ 設定, split viewer, safe Markdown with wikilinks, gaps view, export view, help, en/zh-TW | 5 | 1.5 |
| A8 | Synthetic kit fixtures, end to end, independent review round and fixes, build entry | 1 | 2.5 |
| **Total** | | **20.5** | **13** |

**≈ 33.5 agent-hours** (core ≈ 8.5 h, app ≈ 25 h). Order: S0 first; then core (C1, C2) and app (A1–A6) in parallel,
A7 against a fake core; then A8. Critical path ≈ 15 h.

## 13. Open questions for the owner (each with a recommendation)

- **Q1. Who runs the kit's Python tools?** The owner asked for the helper to run them. Today's helpers cannot run
  commands (T2). *Recommended:* the app's worker runs them (deterministic, sandboxed, works for Claude Code and Codex
  alike, no new security surface); the helper only drafts. *Alternative:* a new core helper mode that allows
  `python tools/*.py` (security review, and the helper's own Python would need the kit libraries).
- **Q2. Tool names.** *Recommended:* `oep_testsolution_*` (matches the 1.0.68 naming rule; no rename later).
  *Alternative:* `oep_ts_*` as in the request, renamed or grandfathered in 1.0.68.
- **Q3. Conversion of PDF and PPTX.** *Recommended:* the app converts all four types (the kit's converter needs
  `pdftotext`, a second process the worker may not start). *Alternative:* none practical in the sandbox.
- **Q4. Export contents beyond the six folders.** *Recommended:* also export `skills/` and `testsolution.json`, so the
  package can be imported again and the kit re-run. *Alternative:* the six folders only.
- **Q5. Target version.** *Recommended:* app 1.0.0 on OEP 1.0.67 with T1, T4–T7 (≈ 8.5 h core), dedicated Telegram bot
  in 1.0.68. *Alternative:* a limited preview on 1.0.66 first (§11).
- **Q6. Gateway model as a drafting processor.** *Recommended:* not in 1.0.0 (the owner chose helpers); add it later
  with `models.generate` like Knowledge if helpers are unavailable on some PCs.
