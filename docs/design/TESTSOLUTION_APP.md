# Test Solution 卡片 Application (`oep.testsolution` 1.0.0)

Design · 2026-12-18 · revision 5 (owner decisions of 2026-12-18, the Gemini review of `bbb6478` and its re-checks of
`140c7a0`, `f955085` and `b3b5ee7`; phase 1: design only, no product code) · branch `t3/testsolution-app` (from `main` `e2081dc`) · target
**OEP 1.0.67** with generic core changes T1, T4–T7 and T11 (§11); no 1.0.66 preview (owner). Next step: a re-check, then
implementation.

## 0. Summary

- The person hands the app test-solution material (PDF, PPT/PPTX, PNG, HTML). The app turns it into Markdown **cards**
  by following a company **ingest kit** the person loads into the app: agent instructions (`skills/<name>/SKILL.md`),
  Python tools (`tools/*.py`) and docs. The kit is company-internal; it is never in this repository. Everything here
  describes it generically, and every test uses a synthetic kit with invented types (§10).
- **Split of work (owner, 2026-12-18).** The app converts every input to text itself. A helper (Claude Code or Codex,
  through the existing `helpers.run`) follows the chosen `SKILL.md` and **drafts the CSVs**. The kit's own
  deterministic Python tools (ingest, link sources, check vault, type list and templates) run **inside the app's
  sandboxed worker with `runpy`**. The person approves the drafts before anything becomes a card.
- **Storage (§2).** One Git repository per **workspace**, laid out like the export package (`tools/ sources/
  seed_draft/ seed/ docs/ BI/`, plus `skills/` and `testsolution.json`). The kit lives inside the workspace, so a
  workspace is self-contained and exported as it is. An existing package folder can be imported as a new workspace.
- **Gaps (§6, owner).** Built-in generic rule checks (rules file from the kit) stored in the index and exposed through
  read-only agent tools, plus AI judgement in conversation.
- **Viewer (§8).** Card list | card in one split container (the Knowledge 1.0.7 `split.js` pattern), 預覽 / 原始碼,
  safe Markdown, clickable wikilinks, dead links styled.
- **Export (§9, owner).** Folder or zip with the six top folders plus `skills/` and `testsolution.json`; sources
  excluded unless 「包含原始檔案」 is ticked; LLM config files never exported; consistency report and the kit's
  check-vault result shown, never blocking.
- **Owner policy applied throughout.** No time limit anywhere (the only time limits in OEP stay the 2 s launcher
  force-exit and the 180 s Antigravity download stall guard); cancel and shutdown always abort a wait; no user content
  is validated or refused; no new gate.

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
(the run's log, kept in `.index/runs/<run>.log`, also for failed runs, §4.4), and 停止 while anything runs. No wait
has a timer (core T5, T6, §11); every wait takes the cancel signal.

| Stage | What the person does | What happens |
| --- | --- | --- |
| ① 原始資料 | 選擇檔案… / 選擇資料夾… (`files.pick`), list of sources with type, size, conversion state, 移除 | A worker run stores each file as `sources/<hash8>-<name>.<ext>`, updates `sources/_map.csv`, converts it to text (§4.1) and commits once (`Kind: import`, undoable) |
| ② 執行工具包 | Choose sources (default: not yet drafted), the helper, 執行; then review the drafts and 核准全部 / 核准選取 / 捨棄; then 匯入卡片 | Helper drafts (§4.2) → review (§4.3) → promote, ingest, link sources, check vault through the kit tools in the worker (§4.4), one commit |
| ③ 檢視卡片 | Filter by type, search, pick a card; 預覽 / 原始碼 | §8 |
| ④ 缺口 | Findings grouped by rule and type, fill-rate table per type; clicking a finding opens the card in the split | §6; 重新檢查 rebuilds the index and findings |
| ⑤ 匯出 | Folder or zip, 「包含原始檔案」 (unchecked), 匯出, 停止 | §9 |
| ⚙ 設定 | Kit, Skill, tool steps, gap rules, helper, conversion | §3 |

Other actions in a `⋯` menu: 撤銷上一次 (core `repo.revert`, only while HEAD is this OEP's import commit), 重建索引,
開啟資料夾 (`nav.open` repo-folder), 重新命名, 刪除工作區.

**Index freshness (Knowledge 1.0.7 auto-index rule).** The page compares `summary.json` `built_from` with HEAD from
`repo.list` and starts an index rebuild job by itself when they differ: after 撤銷上一次 (`repo.revert`), when a
workspace is opened, and when ③, ④ or ⑤ is entered. This also repairs an index left behind by a run interrupted between
its commit and its index write (§4.4 step 3). While it runs, the stage shows 「索引更新中…」 and the old index keeps
answering.

**Nothing is refused (owner policy).** Inputs of any type are stored; a file the app cannot convert is kept with an
empty rendition and a note. A malformed card, rules file or Skill is used as far as it parses, with defaults for the
rest; problems become gap findings or log lines, never a blocked stage. The only things not stored are those core
cannot physically store (a file name Git or Windows cannot hold, §4.4), and those are listed, not silently dropped.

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
                           schema/ (type list and templates from the kit), runs/<run>.log, check.json
```

- **Sources in Git.** About 730 MB of binaries is fine for a local repository (stored once, deduplicated by content,
  never pushed: this app has no knowledge-service sync in 1.0.0). S0 measures `repo.apply` and a commit of a 700 MB
  synthetic tree (§12).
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
- **匯入現有卡片包…**: pick a folder with the package layout. The app copies every top folder it finds into a new
  workspace in one commit (`Kind: import`), derives `testsolution.json` defaults (§3.2), detects `hash`, builds the index
  and findings. Partial packages (cards only, no tools) are accepted: stages that need the kit then say
  「這個工作區還沒有工具包」 with a button to load one.
- **`excludeAlways` applies to every copy into a workspace**: kit load, 更新工具包, 從工作區複製 and 匯入現有卡片包
  (default `*llm_config*`, `*.env`, `*secret*`, matched case-insensitively on the file name; §9.2 glob rules). Skipped
  files are listed in the run log. *Why:* such a file may hold a key, the worker has no network so the kit's own model
  calls cannot work anyway, and a stored key would trip the helper secret check later.
- **更新工具包**: same pick, replaces `skills/ tools/ docs/` in one commit (`Kind: kit`); cards are untouched.
- **刪除工作區**: `repo.delete` (removes its grants too).

Large picks: `jobs.start` copies a picked folder into the job's `in/picks/` (Knowledge design §6.2.1), and the worker
writes it to `out/repo/` for `repo.apply`. With no job timer (T5) one job may copy everything; the worker still reports
progress per file and stops at a file boundary on cancel.

## 3. Settings (⚙ 設定)

### 3.1 What is configured, and where it is kept

| Setting | Kept in | Notes |
| --- | --- | --- |
| Kit (load / update / copy from workspace) | the workspace (`skills/ tools/ docs/`) | §2.3, with `excludeAlways` |
| Skill to follow | `testsolution.json` `skill` | dropdown of `skills/*/SKILL.md`; default the only one, or the first alphabetically |
| Schema tool | `schemaTool` | the tool that answers `--list-types` and `--emit-templates DIR`; default: the first `tools/*.py` whose `--help` text (run in the kit worker) mentions both options |
| Tool steps | `steps[]` | below |
| Gap rules file | `gapRules` | default: the first of `docs/gap-rules.{yaml,yml,json}`, `gap-rules.*` at the root; none = built-in defaults (§6.1) |
| Hash for new sources | `hash` | §2.2 |
| Exclusions | `excludeAlways` | §2.3, §9.2 |
| Helper | page viewer value (per computer) | `helpers.list`; like Knowledge's 預設處理方式 |
| Conversion | `convert` | OCR language and mode for `documents.ocr` (`auto` default) |

`testsolution.json` (format `oep.testsolution/1`) is committed so a workspace and its export carry their own pipeline;
the helper choice is per computer because helpers are signed in per computer. Drafting uses a helper only; there is no
Gateway-model processor in 1.0.0 (owner).

### 3.2 Tool steps

```json
{ "format": "oep.testsolution/1", "skill": "skills/example/SKILL.md", "schemaTool": "tools/schema.py",
  "hash": "sha256", "gapRules": "docs/gap-rules.yaml",
  "excludeAlways": ["*llm_config*", "*.env", "*secret*"],
  "steps": [
    { "role": "promote", "script": "tools/promote.py", "args": ["--batch", "{batch}"], "enabled": false },
    { "role": "ingest",  "script": "tools/ingest.py",  "args": ["--seed", "seed/{batch}", "--vault", "BI"] },
    { "role": "link",    "script": "tools/link_sources.py", "args": ["--vault", "BI", "--sources", "sources"] },
    { "role": "check",   "script": "tools/check_vault.py", "args": ["BI"] } ] }
```

- Roles: `promote` (optional; when disabled the app writes `seed/<batch>/` itself, §4.3), `ingest`, `link`, `check`.
  The kit's `convert` and `triage` steps are replaced by the app's conversion and the helper (owner, §4).
- `args` placeholders: `{root}` (the working tree), `{batch}` (the batch id, `YYYYMMDD-HHMM`), `{templates}`
  (`.index/schema/templates`). Paths are relative to `{root}`, which is also the working directory.
- **Defaults on load** (no question asked): each `tools/*.py` whose file name contains a role word (`promote`, `ingest`,
  `link`, `check`/`lint`) fills that role with no arguments; the person adjusts in 設定. 測試此步驟 runs one step on a
  copy and shows its exit code and log, without committing.

## 4. Ingest flow

### 4.1 Conversion (stage ①, the app's own code; owner: the app converts all input types)

The worker converts each source to `.index/text/<hash8>.md` with a converter copied from Knowledge
(`plugins/knowledge/payload/kbapp/convert/`: PDF text layer with `pypdfium2`, OCR fallback per page through
`documents.ocr`; PPTX/DOCX/XLSX with the standard library; HTML with `html.parser`; PNG/JPEG through `documents.ocr`).
Apps are self-contained, so the code is copied into this app's payload, not imported across apps.

- Every input gets text: HTML (the kit has no HTML reader), images (the kit's vision module is missing), PDF and PPTX.
  The kit's convert tool is not run: it calls the external `pdftotext` program, and a worker may not start a second
  process (`scripts/windows/plugin-job.py:287-288`, one process per Job).
- Legacy `.ppt` (binary) has no standard-library reader: stored, rendition empty with the note 「舊版 PPT 請另存為 PPTX」;
  the helper still gets the file name. Nothing refused.
- OCR follows the call's per-job bounds (120 pages, 8 image-model pages, Knowledge §6.2); long scans continue in the next
  job at a page boundary.
- The rendition starts with a header line (`<!-- source: sources/<hash8>-<file> · pages: n · ocr: k -->`) so the helper
  and the agent can cite the source file the cards link to.

### 4.2 Drafting (stage ②, helper)

**Prepare job.** Before the helper runs of a batch, one worker job (`op: prepare`) builds the helper's read-only kit
bundle into `out/files/` (an output handle), so it respects every limit of the helper copy:

- It copies `skills/<chosen>/` and `docs/` (minus the gap rules file and `excludeAlways` matches), plus
  `.index/schema/` (type list and templates, from a kit-worker job running `schemaTool --list-types` and
  `--emit-templates`).
- **Paths the helper copy refuses are renamed, never dropped.** The prepare job applies, per path segment, a Python
  mirror of every rule of `copyPathAllowed`/`checkedCopyPath` (`runs/external-copy.ts:90-101`) and
  `blockedExternalName` (`runs/external-sources.ts:22`):
  - **Blocked names.** The prepare job uses the core regex **verbatim** (copied from `external-copy.ts:17`, flags `i`,
    applied with `re.search` to each segment):
    `^(?:agents(?:\.override)?\.md|claude(?:\.local)?\.md|\.claude(?:\.|$)|\.cursor$|\.cursorrules$|\.gemini$|gemini\.md$|\.env$|\.?mcp\.json|auth\.json|config\.toml|hooks\.json|credentials(?:[._-]|$)|secrets(?:[._-]|$))|\.(?:pem|pfx|key)$`.
    Note the anchoring exactly as in core: `\.?mcp\.json`, `auth\.json`, `config\.toml` and `hooks\.json` have no `$`,
    so they also match names that only **start** with them (`mcp.json.bak`, `config.toml.example`); `agents.md` and
    `claude.md` likewise. A test runs both regexes over the same name list to keep them equal. Plus
    `blockedExternalName` (`external-sources.ts:22`) segments `.git`, `.ssh`, `.codex`, `.copilot`, `.oep`. Such a
    segment gets the prefix `kit-` (`docs/AGENTS.md` → `docs/kit-AGENTS.md`, `.cursor` → `kit-.cursor`); a key-like
    extension also gets `.txt` appended (`a.key` → `kit-a.key.txt`).
  - **`staging-` prefix** (`/^staging-/i`, `external-copy.ts:93,99`): prefixed with `kit-` as well.
  - **Segment length** is measured **after** the `dot-` rewrite core applies to staged inputs (`helperInputName`,
    `plugins/app-files.ts:15`: a leading `.` becomes `dot-`, three characters longer). A segment whose staged form would
    exceed 120 characters is cut so that its staged form is at most 110 characters, plus `-` and the first 8 hex of the
    original segment's SHA-256.
  - **Depth** over 16 segments (`parts.length > 16`, `:92,98`): the segments from the 16th on are joined with `__` into
    the 16th segment (then length-cut as above). Depth counts the staged path inside the helper copy, and core adds
    `outputs/<handle>/` (`plugins/runtime.ts:1357`) under the copy's `oep-inputs/` folder; the prepare job
    conservatively counts all three, so the bundle keeps at most 13 segments of its own.
  - **Leading dots** become `dot-` as core already does for staged inputs.
  - **Provider-specific folders** (`helperCustomization`, `external-copy.ts:18-24`) apply only to Antigravity and
    Copilot, which this app does not use; they are mirrored anyway so a later helper choice does not fail.
  
  Two renamed paths that collide get `-2`, `-3`. The job writes `RENAMED.md` (original → staged path) so the helper
  can follow the Skill's references.
- **Path count.** `helpers.run` takes at most 256 paths per input (`plugins/runtime.ts:1330`, `:1347`). The bundle is
  passed as one handle (all its files), so the path cap does not apply to its file count; the rendition part is a
  second, single-path input.
- **File size.** Every staged file is at most 20 MiB (`maxUpload`, `runs/attachments.ts:14`, checked in
  `runs/external-copy.ts:33`), and one run's inputs at most 40 MiB (`runs/external-sources.ts:27`). The prepare job
  splits any bundle file and every rendition into **parts of at most 16 MiB** at a paragraph boundary; a rendition with
  several parts is drafted in one helper run per part and the outputs are merged per type. A single paragraph larger
  than 16 MiB is cut at a line boundary (never refused).

**Helper runs.** For each selected source (and part), the page calls `helpers.run`:

- **Prompt** (the app's `prompts/draft.md`, English): follow `SKILL.md`; you cannot run commands, the app runs the tools
  the Skill names and their results are attached (type list, templates); write the drafts the Skill describes for this
  one source; write each CSV as `seed_draft/<hash8>/<type>.csv` and one `manifest.csv` with the `batch_manifest.csv`
  rows for this source; leave fields you cannot fill from the source empty (the gap checks find them).
- **Inputs:** the bundle handle and `{ handle, paths: [<part>] }` of the rendition output. Never `tools/`.
- **Output.** With core T1 (§11) the call asks for `outputTypes: ['csv']`. A following worker job writes the CSVs to
  `seed_draft/<hash8>/` and merges the manifest rows into `seed_draft/batch_manifest.csv` (rows of that `hash8`
  replaced). Drafts are committed at once (`Kind: draft`), so nothing is lost if the page closes.
- Helper failures use the existing typed codes (`helper-missing`, `helper-signed-out`, `helper-failed` with `failure`);
  the stage shows them per source and continues with the next. 停止 cancels the current run (the page's client signal).
- **Web access differs by helper (documented; owner 2026-12-18: kept as it is).** App helper runs use the staged-run
  profile `purpose: 'bi-conversion'` (`runs/external-delegations.ts:245`). For Codex that turns off web search and
  leaves out MCP servers (`runs/external-cli.ts:430-431`, `runs/external-executor.ts:674-689`). For Claude Code it
  leaves out MCP (`--safe-mode`, `mcp__*` denied) but keeps `WebSearch` and `WebFetch` in its tool list
  (`runs/external-cli.ts:54`), blocking only private addresses (`claudeWebDeny`, `:55-59`). So a Claude Code drafting
  run may search the web or fetch a public page while a Codex run cannot; the help page says so. No core change.

### 4.3 Review and approve (stage ②)

The kit has a human approve step; the app makes it a review list:

- One row per draft file (`hash8`, source name, type, rows, the manifest's `action` and `reason`), opening a table view
  of the CSV in the split (list | table). Rows have checkboxes, all ticked by default.
- **核准全部**, **核准選取** (the ticked files and, inside them, the ticked rows), **捨棄** (moves drafts out of
  `seed_draft/` in the commit; undoable).
- Approval creates batch `{batch}` and writes `seed/{batch}/<type>_<hash8>.csv` with the approved rows. If the `promote`
  step is enabled, the kit tool does this instead (with the kit's own guards) on a working tree containing only the
  approved drafts.
- No validation of the drafts by the app; the kit's tools guard what becomes a card (schema fields only, enums, numbers
  verbatim, evidence grade cap) in the next step.

### 4.4 Kit tools in the worker (stage ②, 匯入卡片)

One job of the **kit worker** `oep.testsolution.kit` (`op: kit`) for the approved batch:

1. **Working tree.** The job stages `testsolution.json`, `tools/`, `docs/`, `skills/`, `BI/`, `seed/{batch}/`,
   `seed_draft/batch_manifest.csv`, and `sources/` **only when the `link` step is enabled** (otherwise
   `sources/_map.csv` alone). The worker copies them to `out/work/` (staged inputs are read-only; the kit writes in
   place). It also creates `out/_tmp/`.
2. **Each enabled step in order** (`promote` if enabled, `ingest`, `link`, `check`), with per-step isolation:
   - **Before:** save `sys.argv`, `os.getcwd()`, `sys.path`, `sys.stdout`, `sys.stderr`, a copy of `os.environ`, the
     set of `sys.modules` keys, and `tempfile.tempdir`. Set `sys.argv = [script, *args]`, the working directory and
     `sys.path[0]` to the working tree, `TEMP`/`TMP`/`TMPDIR` and `tempfile.tempdir` to `out/_tmp/` (the user's TEMP is
     write-denied in the AppContainer, `workers/plugins/bootstrap.py:42-45`), `PYTHONUTF8=1` in `os.environ` (for any
     child-free code that reads it; real UTF-8 mode comes from T7), and redirect `sys.stdout`/`sys.stderr` to the step
     log.
   - **File descriptor 1.** The worker's JSON-RPC frames go over the process's standard output (`stdio` pipes,
     `plugins/python.ts:263-264`; the bootstrap already points `sys.stdout` at `sys.stderr`,
     `workers/plugins/bootstrap.py:128-129`). C extensions or `os.write(1, …)` would still write straight into the frame
     stream. The runner makes no core call during a step, so:
     1. **Before the step:** flush `sys.stdout`, `sys.stderr` and the C runtime's streams (below); `saved1 = os.dup(1)`,
        `saved2 = os.dup(2)`; open the step log as `log_fd`; `os.dup2(log_fd, 1)` and `os.dup2(log_fd, 2)`.
     2. **RPC guard while redirected:** the runner replaces **all six** RPC attributes of the `oep_app` module object
        (`sys.modules['oep_app']`, the same object as `oep_plugin`, `bootstrap.py:120-127`): `call`, `progress`,
        `post_event`, `read_source`, `read_data` and `write_data`, each with a stub that raises
        `RuntimeError("core call during a kit step")`. The last four are lambdas that call the bootstrap's module-global
        `call` directly, so replacing `call` alone would not stop them. An accidental core call from kit code then fails
        at once in the step log instead of writing a frame into the log and waiting forever for an answer. The
        originals are kept in a dict by reference and put back in step 4. (The runner's own core calls use references
        it took before the step, and it makes none during the step.)
     3. **Run the step** (below).
     4. **After the step.** `saved1 = saved2 = log_fd = None` and the saved `sys.stdout`/`sys.stderr` and RPC dict are
        assigned **before** the `try`, so the `finally` knows what was done. In the `finally`, each operation is its
        own `try/except Exception: pass`, in this order, so one failure (for example kit code that replaced or closed
        `sys.stdout`) never skips the rest:
        1. flush `sys.stdout`; 2. flush `sys.stderr`;
        3. C `fflush(NULL)` through `ctypes` (`ctypes.CDLL("ucrtbase").fflush(None)`, else `msvcrt`), because the UCRT
           `FILE*` stdout is block-buffered on a pipe and bytes a C extension `printf`-ed would otherwise flush later
           into the RPC pipe;
        4. `os.dup2(saved1, 1)` if `saved1 is not None`; 5. `os.dup2(saved2, 2)` if `saved2 is not None`;
        6. close `saved1`, 7. close `saved2` and 8. close `log_fd`, each only if `is not None` (descriptor 0 is a
           valid value, so a truthiness test would be wrong);
        9. restore `sys.stdout` and `sys.stderr` to the saved objects;
        10. restore the six `oep_app` attributes.
        
        The bootstrap writes every frame through `writer = sys.stdout.buffer` taken at start (`bootstrap.py:59`), which
        writes to fd 1, so restoring fd 1 is what matters. If `os.dup2(saved1, 1)` itself fails (only possible if the
        saved descriptor was closed by kit code), the runner cannot send a result: it ends the process with
        `os._exit(70)` instead of writing frames into the log, the job fails with core's generic error, and the page
        names the step, as for `os._exit` in kit code (residual risk below).
   - **Run:** `runpy.run_path(script, run_name="__main__")`. `SystemExit` is caught (its code is the step's exit code);
     any other exception is logged with its traceback (exit code 1).
   - **After (finally):** restore everything saved; `logging.shutdown()` and remove handlers the step added to the root
     logger; remove from `sys.modules` every module whose file lies under the working tree (`tools.*` and the kit's own
     helpers), so the next step imports fresh code; empty `out/_tmp/`.
   - **Residual risk, documented:** a kit tool that calls `os._exit` or crashes the interpreter ends the worker at once;
     the job then fails with core's generic error, and that step's log is lost (the scratch folder is removed,
     `plugins/python.ts:366`). The page says 「工具包程式直接結束了 Python，沒有留下紀錄」 and names the step. A tool that
     starts a subprocess fails with a Python error in its log (one process per Job).
   - A non-zero exit of `promote`, `ingest` or `link` stops the run; `check` exiting 1 is a **result**, not a failure:
     its log and exit code go to `.index/check.json` and are shown in ② and ⑤ (owner: shown, never blocking).
3. **Path pre-check, then commit.** The worker compares `out/work/` with the staged tree by size first and by content
   hash only when sizes are equal (copies do not keep modification times reliably). Every changed or new path is checked
   in Python against the same rules as core's `repositoryPath` (`plugins/repositories.ts:51-59`: at most 32 segments of
   ≤ 255 characters, no control or `<>:"\|?*` characters, no trailing space or dot, no Windows device names, no `.git`
   names). Paths that fail are not written and are listed in the log as 「這些檔名無法存進工作區」 with the reason; the
   rest go to `out/repo/` and removals to `out/repo.remove` (`out/_tmp/` never), then `repo.apply { expectedHead,
   message }` (`Kind: import`, so 撤銷上一次 works). Then the index and findings are built (§5, §6) and written with a
   message-less `repo.apply` (only `.index/` may change).
4. **Failed runs keep their log.** When a step stops the run, the worker writes `.index/runs/<run>.log` to `out/repo/`,
   applies it with a message-less `repo.apply` (allowed: only `.index/`, no commit), and **returns normally** with
   `{ ok: false, failedStep, exitCode, log: <last 32 KiB> }` (exit 0). The page shows it; nothing is committed. *Why:*
   a raised error would end the job with core's generic code, and the scratch folder with any log is deleted at
   `plugins/python.ts:366`.

- **Libraries (core T4, §11).** The kit's tools need YAML, Word, PowerPoint and Excel libraries. The kit worker opts
  in to the libraries OEP bundles in its Python data pack, staged through the existing `stageLibraries`
  (`plugins/python.ts:187-199`). When a library is still missing (for example a developer checkout without the pack), the
  import fails inside the step and the log says 「這台 OEP 沒有內建 Python 套件 yaml」; nothing is gated at install.
- **UTF-8.** The kit needs UTF-8 mode on Windows; core T7 starts the kit worker with `-X utf8`.
- **Time.** No timer (core T5); 停止 (`jobs.cancel`) and shutdown end the job.
- **Sandbox.** The kit's code runs with exactly the worker sandbox: no network, no files outside its job folder, one
  process, 768 MB. It is the person's own code running on their own computer with less access than they have.

## 5. Card model and index

### 5.1 Reading a card (lenient)

- Front matter between `---` lines; the app's own parser (from Knowledge `kbapp/header.py`) extended for the kit's
  forms: flow lists `[a, b]`, quoted strings, wikilinks `"[[name]]"` and link lists `["[[a]]","[[b]]"]`, dates
  `YYYY-MM-DD` kept as strings. Nothing outside the subset is refused: an unparsed line is kept as raw text and becomes
  a `front-matter` finding.
- `type` = the `type` key (expected first; a card without it gets the folder name as type and a finding).
- **Primary key = basename** (`BI/<Folder>/<name>.md` → `name`).
- **Duplicate names resolve deterministically.** When two folders hold the same basename, a wikilink to it resolves to
  the card whose path sorts first (code-point order of the full path); every holder gets a `duplicate-name` finding
  naming the others, and the viewer marks the link 「同名卡片 2 張」 with a choice.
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
CREATE TABLE links (path TEXT NOT NULL, target TEXT NOT NULL, place TEXT NOT NULL, resolved_path TEXT) STRICT;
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
tool. Staleness: tools compare `built_from` with the HEAD core passes and say which commit they answer for; the page
rebuilds as in §1.

## 6. Gaps (owner: built-in generic rule checks plus AI conversation)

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
| `duplicate-name` | the same basename in two folders (§5.1) |
| `front-matter` / `no-type` / `rules` | parse leniency notes (§5.1, §6.1) |

Plus **statistics**: per type, card count and per declared or observed field the fill rate (`filled/total`).

Findings are computed during the index build (§4.4 step 3, 重新檢查, the automatic rebuild of §1, and after import), in
the same job, and stored in `findings`; they are data, never a gate. The checks run in the main worker, which has no
library dependency.

### 6.3 AI judgement in conversation

The agent calls `oep_testsolution_gaps` and `oep_testsolution_stats`, reads the cards concerned with
`oep_testsolution_read`, reads the converted source text with `oep_testsolution_read_source`, and explains in its own
words what is missing and what to add (for example: three cards of a type lack the interface field, and the source deck
on page 4 seems to state it). The tool descriptions say so; the app adds no model call of its own for gaps.

## 7. Agent tools (read-only; owner: `oep_testsolution_*`)

Names follow the 1.0.68 rule `oep_<last segment of the app id>_*` (DATA_APPLICATIONS A4); 1.0.66 and 1.0.67 accept
them too (`^oep_[a-z\d]+(?:_[a-z\d]+){1,6}$`).

| Tool | Repository | Stage | Input | Output |
| --- | --- | --- | --- | --- |
| `oep_testsolution_list` | `{ granted: true }` | `.index/summary.json` | `cursor?` | workspaces: `id, title, about, cards, types: [{ type, cards }], findings: { <rule>: n }, built_from` |
| `oep_testsolution_search` | `{ argument: "workspace" }` | `.index/index.sqlite` | `workspace`, `type?`, `fields?: { <key>: [values] }` (all keys match, any value), `text?` (words in name or body), `cursor?` | cards: `name, type, path, updated`, the matching field values, a 200-character snippet |
| `oep_testsolution_read` | `{ argument: "workspace" }` | `.index/index.sqlite` | `workspace`, `name` or `path`, `cursor?` | front matter (parsed), body page, links out (resolved or not), links in, its findings, its `source_docs` with their `hash8` |
| `oep_testsolution_read_source` | `{ argument: "workspace" }` | `.index/index.sqlite` | `workspace`, `file` (a `sources/` file name) or `hash8`, `cursor?` | the converted text `.index/text/<hash8>.md` from that position, read with `repo.read` byte ranges (as `oep_kb_read_raw`); `next` when more remains; the OCR markers kept |
| `oep_testsolution_gaps` | `{ argument: "workspace" }` | `.index/index.sqlite` | `workspace`, `type?`, `rule?`, `card?`, `cursor?` | findings `{ rule, severity, card, type, field, detail }` plus counts by rule and type |
| `oep_testsolution_stats` | `{ argument: "workspace" }` | `.index/index.sqlite` | `workspace`, `type?` | per type: cards, fields with `filled/total`, lowest-filled fields first |

- Every schema has `additionalProperties: false`; core validates it (Ajv) before any job.
- **Size limits are bytes, never time or count.** Each answer's JSON is at most **64 KiB** (as the worker frame encodes
  it, the Knowledge `PAGE_BYTES`), well under the 256 KiB frame; anything longer comes in pages with `next`. A card body
  or source text longer than a page is cut at a line boundary. No row or call count limit.
- Tool jobs only read: they may call `repo.read` and `progress.emit` (core rule, `plugins/runtime.ts:1403`).
- **Who gets them.** Any assistant granted a workspace on the Agents page: Gateway conversations (main agent included)
  and Claude Code / Codex helper turns through the helper MCP bridge. A **dedicated bot** (owner: 1.0.68): on Telegram
  it needs A12 (application tools on Telegram), and creating it from the app needs A6 bot templates (§11).

## 8. Viewer (stage ③, also used by ④)

- **One split container** (Knowledge 1.0.7 `ui/split.js` and its CSS on `t3/knowledge-107-ui`, copied): card list on
  the left (type filter, search, name and type per row, finding badge), the selected card on the right; a vertical
  splitter (`role="separator"`, arrow keys 2 %, Shift 10 %, Home/End, `aria-valuenow`), ratio kept in the page's viewer
  value `layout` per stage; both panes the same height, filling the frame below the header (minimum 360 px), each
  scrolling on its own; with nothing selected the list takes the full width.
- The right pane has **預覽 | 原始碼** (a two-button segmented control; the choice is remembered). 原始碼 shows the file
  text in a `<pre>` (text nodes only).
- **Rendering is safe**: Knowledge's `markdown.js`, copied (DOM nodes and text only, no HTML strings; raw HTML in a card
  shows as text). Front matter is shown as a field table above the body.
- **Wikilinks inside tables.** The copied `tableCells` (`plugins/knowledge/payload/ui/markdown.js:106-115`) splits a row
  on every `|`, which would break `[[name|label]]` across two cells. The copy adds `\[\[[^\]\n]*\]\]` as an atomic token
  ahead of the other alternatives, so a wikilink stays in one cell (test with a table row holding `[[a|b]]`).
- **Wikilinks** become buttons that open the target card in the same pane (history: Alt+← returns); a dead link is
  styled as dead (dashed underline, 「找不到卡片」 tooltip) and is not a button; a duplicate-name target follows §5.1.
  Links in front matter values work the same.
- **Dataview blocks** (` ```dataview `) render as code blocks, never executed.
- `source_docs` entries open the source in OEP's read-only preview (`nav.open { target: 'repo-file' }`, CSP
  `default-src 'none'; sandbox` for HTML); missing ones are styled dead.
- **Large lists.** A job result above 192 KiB is spilled to a file by the Knowledge dispatch rule (`RESULT_BYTES`,
  `plugins/knowledge/payload/kbapp/dispatch.py:37`), and every result must fit the 256 KiB frame. The list therefore
  comes in **pages of rows** from a `list` job (`cursor`, each page's JSON ≤ 128 KiB, about 1,000 short rows), and the
  page fetches the next page as the person scrolls; rows are drawn virtually (only visible rows). A card is read on
  selection with a `read` job from the index.
- **Fast browsing and the bridge rate.** The page bridge allows 20 `jobs.start` per minute per frame
  (`apps/web/src/app-bridge-host.js:17`), which quick arrow-key browsing in ③/④ would exceed. Core change T11 (§11)
  raises it to a flood guard well above interactive use. The page also keeps at most one `read` job running and only
  the latest selection queued (a newer selection replaces the queued one), and on `bridge-busy` it waits and retries
  quietly (no error shown), showing 「載入中…」 in the card pane.

## 9. Export (stage ⑤)

### 9.1 What is exported (owner)

- **Format: both.** 匯出到資料夾 (default; the kit works on folders) or 匯出為 ZIP.
- **Layout:** `tools/ sources/ seed_draft/ seed/ docs/ BI/`, plus **`skills/` and `testsolution.json`** (owner, so the
  package can be imported again and the kit re-run). `.git/` and `.index/` never (core rule, §9.2).
- **「包含原始檔案」, unchecked by default.** Unticked: `sources/` holds only `_map.csv`. Ticked: all sources.
- **Never exported:** `excludeAlways` matches (`*llm_config*`, `*.env`, `*secret*`, editable in ⚙), even for a file
  added to the folder by hand after import.
- **Consistency report** (computed from the index, shown in ⑤ before and after export, never blocking): every card's
  `source_docs` resolves in `sources/` (only when sources are included); `batch_manifest.csv` rows match the drafts in
  `seed_draft/` both ways; the latest check-vault result (§4.4) with 重新執行檢查.

### 9.2 How the bytes move (core T6)

The page calls `files.export { repo: { id, paths, exclude }, format: 'folder' | 'zip', name }`:

1. Core opens the host's save dialog (T6 adds the IPC, §11) and returns `{ id, state: 'running' }` at once, or
   `{ cancelled: true }`.
2. The copy runs as a **core job of kind `export`** in the app's existing job table, so the page uses the unchanged
   `jobs.status`, `jobs.cancel` and job event stream (percent by bytes, current file). No timer; `jobs.cancel`, page
   close, app disable or uninstall and shutdown abort it. On abort or failure the partial folder or zip is deleted.
3. **Folder:** files are copied straight from the repository folder with streams. A target folder that already exists
   gets `-2`, `-3`, … (no overwrite, no question).
4. **ZIP:** a **streaming** writer (`fflate` `Zip` with `ZipPassThrough` for already-compressed files and `ZipDeflate`
   for text, piped to a file write stream with back-pressure; the abort signal ends the stream). Never `zipSync`.
5. The repository is read under its per-repository commit lock only (`plugins/repositories.ts:161`), so no
   change to the repository interleaves with the copy. The lock holds back only that workspace's changing operations
   (commits, undo, discard, delete, pull); 停止 releases it. **Index writes are not held back:** a message-less
   `.index/`-only `repo.apply` takes only the separate per-repository index lock (§11 T6), so the automatic index
   rebuild of §1 finishes during an export and never sits in the app's main slot waiting for it. Every changing
   operation takes both locks, so it never runs alongside an index rebuild.
6. The export has its own job slot, so the automatic index rebuild and other stages keep working while it runs (§11 T6).

**`exclude` semantics.** A list of globs over repository paths (`/` separators), matched case-insensitively: `*` matches
within one segment, `**` across segments, `?` one character; a pattern without `/` matches the file name at any depth;
a pattern ending in `/` matches a folder and everything below it. Core **always** excludes `.git/` and `.index/`
whatever the list says. The app sends `excludeAlways` plus `sources/**` with `!sources/_map.csv` when 「包含原始檔案」
is unticked (a leading `!` re-includes a path, last match wins).

## 10. Security

- **Public repository.** The real kit, its schema values, card types, rules file and output never enter this
  repository. Fixtures (`plugins/testsolution/tests/fixtures/`) are a synthetic kit: invented types (`widget`,
  `fixture-plan`, `test-step`), invented fields and names, a tiny `tools/schema.py` with `--list-types` and
  `--emit-templates`, `ingest.py`, `link_sources.py`, `check_vault.py` written for the tests (one of them imports
  `yaml`, one writes to `tempfile`, one prints from C via `os.write(1, …)`, one exits 1), `skills/example/SKILL.md`,
  `docs/gap-rules.yaml`, a `docs/AGENTS.md` (rename test), a `tools/llm_config.yaml` with a fake key (exclusion test),
  and generated PDF/PPTX/PNG/HTML samples. `npm run scan` stays at 0 hits.
- **Sandboxing as core provides it.** Kit tools and all app code run in the worker sandbox (§4.4); helpers run in their
  existing sandboxed copy with only staged inputs and no MCP (Claude Code keeps public web search and fetch, §4.2);
  their output is limited to
  the files they write under `output/`. The app holds no network permission (`modelBroker` only for the OCR image-model
  fallback, as Knowledge).
- **Secrets.** LLM config files are not imported, never staged for helpers, never exported; the helper secret check
  stays. The app never sees credentials.
- **HTML sources** are converted as text (`html.parser`, no script execution) and previewed only through core's
  sandboxed preview endpoint.
- **No new gate.** Install consent lists the agent tools as for Knowledge; grants use the Agents page.

## 11. Core gaps and the version plan

**Target (owner): OEP 1.0.67**, `oepCompatibility: ">=1.0.67 <2.0.0"`; no 1.0.66 preview. The dedicated bot follows in
1.0.68.

| # | Gap (today, file:line) | Core change | OEP |
| --- | --- | --- | --- |
| T1 | `helpers.run` keeps only `output/**/*.md` (`runs/external-delegations.ts:316-318`; prompt at `:311-312`) | `helpers.run { outputTypes?: ['md','csv','json','txt'] }`, default `['md']`; the prompt names the allowed types; the filter regex is built from them | 1.0.67 |
| T2 | Helpers cannot run commands (Claude Code: `Bash`, `PowerShell` disallowed, `runs/external-cli.ts:455`; Codex: `workspace-write`, `:435`) | **None** (owner: the worker runs the kit tools) | — |
| T3 | Worker Job allows one process (`scripts/windows/plugin-job.py:287-288`) | **None** (owner: the app converts all input types) | — |
| T4 | Kit libraries are not reachable by app workers (below) | Python data pack for app workers (below) | 1.0.67 |
| T5 | Job timers (below) | No timer at `timeoutMs: 0`, start timer removed (below) | 1.0.67 |
| T6 | No save of large results (below) | `files.export` with save IPC, export jobs, streaming ZIP (below) | 1.0.67 |
| T7 | Workers do not run in UTF-8 mode (no `-X utf8` or `PYTHONUTF8` in `plugins/python.ts`, `scripts/windows/plugin-job.py`) | `pythonWorkers[].utf8: true` starts that worker with `-X utf8` | 1.0.67 |
| T8 | Telegram turns get no application tools (`telegram/service.ts:48`, `main.ts:824`) | **A12**, already planned | 1.0.68 |
| T9 | No way for an app to create its own bot | **A6** bot templates, already planned (template 「Test Solution 缺口顧問」) | 1.0.68 |
| T11 | `jobs.start` limited to 20 per minute per page frame (`apps/web/src/app-bridge-host.js:17`) | Raised to 600 per 60 s (below) | 1.0.67 |
| — | `files.pick` handles live only for the page grant (`plugins/runtime.ts:1559-1561`) | None: the kit is copied into the workspace (§2.3) | — |
| — | Tool-call wait of about 79 s on the agent bridges (`opencode/broker-mcp.ts:184`) | None here; its planned removal after 1.0.68 also covers these tools | later |

### T4 — Kit libraries for app workers (Option A: the bundled Python data pack)

**Facts.** Installed OEP's `OEP_PYTHON` is the embeddable `vendor/python` (no pip). `pythonFiles` runs it with `-I`
(`plugins/python.ts:53`), so it sees only the base site-packages, not `vendor/python-data` or the SearXNG
site-packages; its `inspect` (`:29-45`) copies one distribution's own files and does not follow `Requires-Dist`. So a
manifest dependency on a library OEP does not bundle can never be satisfied on an installed OEP, and telling the person
to install a package is impossible. The release already builds a **data pack** (`scripts/release/python-data.mjs`,
pinned in `config/runtime.pin.json` `pythonData`), today used by the builder sandbox through `stageLibraries`
(`runs/python-sandbox.ts:206`, `plugins/python.ts:187-199`). It already holds `python-docx`, `lxml`,
`typing-extensions`, `openpyxl`, `et-xmlfile` and `defusedxml` (`wheels` plus `fromBase` and `fromSearxng`), and
**PyYAML** is already a pinned, licence-checked SearXNG wheel.

**Change.**
- **Wheels.** `config/runtime.pin.json` `pythonData`: add `PyYAML` to `fromSearxng` (no new download); add pinned
  wheels for `python-pptx` (MIT), `XlsxWriter` (BSD-2-Clause) and `Pillow`.
- **Pillow's licence must be added to both lists.** Pillow's wheel metadata is `HPND`, and `MIT-CMU` from Pillow 10.4
  on; the pin records the wheel's own expression. Neither is in the release classifier (`scripts/release/compliance.mjs:54-60`),
  so `classify` returns `unknown` and `complianceArtifacts` throws 「授權未通過審核」 (`:81-85`) unless
  `config/license-allowlist.json` has the purl. The change adds `HPND` and `MIT-CMU` as `permissive` to the
  `compliance.mjs` categories and `MIT-CMU` to `permissive` in `runs/python-env.ts:26-28` (which already has `HPND`),
  so neither the allowlist nor a justification is needed; an allowlist entry for `pkg:pypi/pillow@<version>` is added
  anyway as the reviewed record of the decision (justification: image reading for the PowerPoint library of the kit
  worker).
- **Pillow's bundled C libraries.** Pillow's Windows wheels ship native libraries (JPEG, PNG/zlib, TIFF, WebP, FreeType,
  LittleCMS, OpenJPEG and others) in `pillow.libs/` or beside `PIL/`. `noticeText` (`scripts/release/python-data.mjs:16-21`)
  copies every file under `*.dist-info/licenses/` and every `LICENSE`/`COPYING`/`NOTICE`/`AUTHORS` file there.
  **Not verified offline here:** whether the pinned wheel's `dist-info/licenses/` holds the third-party notices of
  every bundled library. The C1 step checks it when it pins the wheel: a release test lists the native files of the
  Pillow entry and requires that each library's name appears in the collected notice text. If a notice is missing,
  its licence file is added under `scripts/release/licenses/` and appended to Pillow's notice by `unpackDataPack`
  (the same way the OpenCode licence is supplied today). FreeType is dual-licensed (FTL or GPL-2.0); the notice uses
  FTL.
- **Transitive closure is checked at build time.** A new release check reads each pack wheel's `Requires-Dist`
  (without extras and environment markers that do not apply to Windows CPython 3.12) and fails the build if a required
  distribution is not in the pack. Today's closure: `python-pptx` → `Pillow`, `XlsxWriter`, `lxml`,
  `typing-extensions`; `python-docx` → `lxml`, `typing-extensions`; `openpyxl` → `et-xmlfile`; `PyYAML` → none.
- **Opt-in by the app worker.** Manifest `pythonWorkers[].libraries: ["data-pack"]` (only that value in 1.0.67).
  - Core calls `dataPackInfo()` (`runs/python-env.ts:127-135`) for each job of such a worker and passes
    `libraries: [info.folder]` to `runPythonJob` **only when `available` is true**. Otherwise it passes no libraries:
    `stageLibraries` runs `checkDirectory(from)` first and would throw on an absent folder (`plugins/python.ts:189`).
    A job without the pack still runs; the kit step's import fails with the module name in its log. Nothing is
    validated at install.
  - **Exclude, not include.** `stageLibraries` keeps a top-level entry only when it equals one of `libraryEntries`
    exactly (`plugins/python.ts:193-194`), so a static include list would drop `typing_extensions.py`, `_yaml/`,
    `pillow.libs/` and every `*.dist-info/`. T4 adds an `excludeEntries` option beside `libraryEntries`: a top-level
    entry is skipped when its name, lowercased, equals one of `numpy`, `numpy.libs`, `pandas`, `pandas.libs`,
    `dateutil`, `tzdata`, or starts with `numpy-`, `pandas-`, `python_dateutil-` or `tzdata-` and ends with
    `.dist-info`. Everything else in the pack is staged, so future additions need no list change. The builder sandbox
    keeps its include list unchanged.
- Also removed per owner policy: the 12 s `timeout` of the dependency inspection (`plugins/python.ts:54`).

### T5 — No timer on app jobs (complete list)

| Place | Today | Change |
| --- | --- | --- |
| `plugins/package.ts:322-323` | `timeoutMs` 1,000–600,000, default 120,000 | `0` accepted and means none |
| `plugins/runtime.ts:481` | `setTimeout(... 'timed-out', worker.timeoutMs)` | not armed when `timeoutMs` is 0 |
| `plugins/runtime.ts:177`, `:470`, `:509` | 30 s `startTimeoutMs` | removed for every job (as decided for I2, DECISIONS 2026-12-18 "No time guards left on app paths") |
| `plugins/python.ts:266` | `OEP_PLUGIN_TIMEOUT = timeoutMs + 5000` (0 would become 5,000) | `'0'` when `timeoutMs` is 0 |
| `scripts/windows/plugin-job.py:417` | kills when `elapsed ≥ timeout` (0 would kill at once) | `timeout > 0 and elapsed ≥ timeout` |
| `bi/windows-ocr.ts:18` | `timeout: 8_000` on `bi-ocr.ps1`, reached by stage ① through `documents.ocr` | removed; the call already passes `signal`, so job cancel and shutdown end the reading |
| `plugins/http.ts:249-251`, `plugins/runtime.ts:1556` | `files.pick` gets no client abort; its only end besides the person was the picker's 120 s timer (removed in T6) | `files.pick` joins the abort-wired method list, and `runtime.ts:1556` passes `AbortSignal.any([grant.stop.signal, ...(client ? [client] : [])])` to the picker (the same form as `runtime.ts:1362` and `:1578`), so closing the page closes the dialog wait |

Cancel keeps working through the existing paths: `jobs.cancel` aborts the controller, the stop file is written, and the
wrapper's `stopped()` and owner-exit checks (`plugin-job.py:417`) end the Job. Tests use a fake clock to prove no timer
fires and that cancel ends a running step. The `helpers.run` 600 s cap removal is already in the 1.0.67 plan.

### T6 — `files.export`

- **Save dialogs in both hosts, no timer.** Every file that takes part:
  - **Desktop service side.** `apps/launcher/src/desktop-channel.ts` gains `save-folder` (choose a parent folder) and
    `save-file` (save-as `.zip`) messages with `name` (the suggested folder or file name). The existing `pick-folder`
    120 s timer (`desktop-channel.ts:97`) is removed.
  - **Desktop shell side.** `apps/desktop/src/service.ts:76-91` handles only `pick-folder` (`#pickFolder`); it gains
    `save-folder` and `save-file` cases and `#saveFolder`/`#saveFile` that answer with `saved-path`. `apps/desktop/src/
    main.ts:261-265` provides `pickFolder` with `dialog.showOpenDialog`; it gains `saveFolder` (`showOpenDialog` with
    `openDirectory`, `createDirectory`, default path from `name`) and `saveFile` (`dialog.showSaveDialog` with the
    `.zip` filter and `defaultPath: name`).
  - **Routing.** `apps/launcher/src/web.ts:61-62` sends only `kind === 'folder'` to the desktop picker; it also sends
    `save-folder` and `save-file` there when the desktop shell is present, and to `pickLocalReference` otherwise.
  - **Browser-mode OEP.** `runs/reference-picker.ts` gains the kinds `save-folder` and `save-file` (`PickerKind`) and a
    `name?: string` parameter on `ReferencePicker`, passed as `-Name`. `scripts/windows/Pick-OEPLocalReference.ps1`
    adds them to its `ValidateSet` and a `-Name` parameter; its folder branch (line ~120, `if ($Kind -eq 'folder')`)
    becomes `if ($Kind -eq 'folder' -or $Kind -eq 'save-folder')`, and `save-file` uses
    `System.Windows.Forms.SaveFileDialog` with the `.zip` filter and `FileName = $Name`. Both export kinds get their own
    titles in both locales instead of the folder default (「Attach a read-only folder to OEP」, which would be wrong for
    a save): `save-folder` "Choose where to export the folder" / 選擇匯出資料夾的位置, `save-file` "Save the export
    as ZIP" / 將匯出存成 ZIP (written as `[char[]]` code points like the existing Chinese titles). Its 120 s `timeout`
    (`reference-picker.ts:16`) is removed; `signal` stays.
  - **Method allowlists.** `files.export` is added to `runtimeMethods` in `apps/web/src/app-frame.js:15-18` and to the
    SDK preview host's method list and permission switch (`apps/app-sdk/src/preview.ts:40-42` with the same rule as
    the `repo.*` calls, `dataScope === 'plugin-workspace'`, and `:78`), so a page in OEP and in the SDK preview can call
    it.
  - A dialog wait ends by the person, page close (client abort, below) or shutdown.
- **Async with progress and cancel.** Today a page call is one request and response (`plugins/http.ts:244-263`), and
  only a few methods get the client's abort signal. `files.export` joins that list (`http.ts:249-251`) for the dialog
  wait, then returns `{ id }` at once; the copy runs as an export job (§9.2), so progress and cancel reuse
  `jobs.status`, `jobs.cancel` and the job event stream.
- **Export jobs have their own slot.** In the job table an export would count as a main-slot job of the app
  (`slotFree`, `plugins/runtime.ts:539-542`) and block the automatic index rebuild and every other page job, and it would
  take one of the three global slots. Export jobs get a third per-app class `export` (at most one per app) and are
  **not** counted in the global three (they run no Python worker; they only copy files). `slotFree` ignores them for the
  other classes.
- **Linked to the page.** `launch` links only `parent` (`plugins/runtime.ts:460-462`), and page close aborts only
  `grant.stop` (`retire`, `:242`). An export job's signal is `AbortSignal.any([controller.signal, grant.stop.signal])`,
  so closing the page stops the export like 停止 does, and the export calls `signal.throwIfAborted()` inside the
  repository's `serialize` callback before the first file.
- **Progress detail.** `Update` (`plugins/runtime.ts:60`) gains `detail?: string` (the current repository path, cut to
  200 characters) and `bytes?: { done, total }`; any job may set them. The page shows 「正在匯出 BI/…/x.md（12%）」.
- **Repository lock.** The copy holds that workspace's per-repository commit lock (`plugins/repositories.ts:161`), so
  during an export only **that workspace's** changing operations wait (committing `repo.apply`, `repo.revert`,
  `repo.discard`, `repo.delete`, `repo.update`, remote pull and push); other workspaces, reads, tool calls (staged
  copies), the index rebuild and the page are not blocked. 停止 aborts the copy and releases the lock at once; the
  partial output is deleted.
- **Two locks per repository, so an export never blocks the index rebuild.** Without them, the rebuild started on
  entering ⑤ would wait in `serialize` behind the export with its message-less `.index/`-only `repo.apply`
  (`plugins/repositories.ts:338`) while holding the app's only main slot and a global slot, blocking ① and ② on every
  workspace. Change in `repositories.ts`:
  - `serialize(plugin, id, work, { locks, signal })` keeps two promise chains per repository, `'commit'` and
    `'index'`. **The default is both**, acquired `'commit'` first and then `'index'`, always in that order (no
    deadlock), with `signal?.throwIfAborted()` after each acquire. So every operation that changes the repository folder
    holds both, without naming each one: `create` (`:248`), `update` (`:268`), `delete` (`:280`, whose `rmSync` at
    `:285` would otherwise race the index writes), every committing `apply` (`:338`, whether or not its tree carries
    `.index/` paths), `revert` (`:433`), `discard` (`:460`), and the knowledge service's clone (`knowledge-service/
    repos.ts:165`) and remote `create`/`push`/`pull` (`:194`). Exactly two callers narrow it: the **export** takes
    `['commit']` only (it reads, and never reads `.index/`), and the **message-less `.index/`-only apply** takes
    `['index']` only.
  - So the index-only apply runs alongside an export and nothing else that touches the repository: no `git add -A`
    (`:398`) can stage half-written `.index/` temporary files (`:365-389`), no `rmSync` removes the folder under it,
    and HEAD cannot move between its `expect` (`:340`) and its `head()` (`:363`), so the `{ head }` it returns always
    equals the `built_from` the page wrote into `.index/`. If a commit landed **before** the index-only apply got its
    lock, `expect` fails with `repo-changed` and the page's automatic rebuild (§1) runs again for the new HEAD.
  - The index-only path skips the dirty check (`clean`, which concerns tracked files only) and reads HEAD through the
    existing `head()` (`:183`, `rev-parse --verify -q HEAD^{commit}`, so a repository without commits and
    `expectedHead: null` still yields `null`) with `--no-optional-locks` added, so the read never refreshes Git's index
    file while an export runs.
  - Belt and braces: the commit step's `git add -A -- .` (`:398`) becomes `git add -A -- . ':(exclude).index'`, so
    Git never even opens files under `.index/` (today it adds them and takes them out again with `rm --cached`,
    `:399`; that line stays for repositories where `.index/` was once tracked).
  - *Why this and not deferring the rebuild:* the export never reads `.index/` (it is always excluded), so the two
    cannot conflict; deferring would need page state per workspace and would show a stale consistency report in ⑤
    for the whole export. *Rejected:* listing the lock per call site (a new mutating call that forgot it would race
    again; the safe default is both).
- **Streaming ZIP** with `fflate` `Zip` into a file stream, honouring the signal (§9.2); `.git/` and `.index/` always
  excluded; the `exclude` glob rules of §9.2.
- Permission: the existing `dataScope: "plugin-workspace"` (own repositories only); no new gate.

### T11 — Bridge rate for `jobs.start`

Today a page frame may call `jobs.start` 20 times in any 60 s (`apps/web/src/app-bridge-host.js:17`), then gets
`bridge-busy` (`:183`). Reading cards while browsing ③/④ starts one `read` job per card, so a person moving through
the list with the arrow keys reaches it in seconds.

- **Chosen: raise the limit to a flood guard well above interactive use, 600 per 60 s** (10 per second sustained),
  for every app. *Why:* the bridge cannot tell a read job from another (the job kind is inside the app's own `input`),
  so exempting `read` jobs would need a new manifest or call field; the slot rules of the runtime already bound how much
  actually runs at once, so the rate only needs to stop a runaway page loop. *Rejected:* exempting read-kind jobs (a new
  field for one app's notion of "read"); removing the limit (a page bug could then flood the runtime queue).
- The page still behaves well under any limit: one `read` job at a time, only the latest selection queued, and on
  `bridge-busy` a quiet wait and retry (§8).

**What works on OEP 1.0.66 as is** (no change needed): workspaces as repositories, picks and staging, conversion with
`documents.ocr`, helper runs, one-commit runs and undo, read-only agent tools for Gateway and helper turns, the split
viewer and the read-only preview.

## 12. Tests and estimate

**App tests** (Python, in `plugins/testsolution/tests/`, run by the app's build; fake core as Knowledge's
`fakecore.py`): front matter parser on every kit form (flow lists, quoted wikilinks, link lists, dates, unparsed lines
kept); basename keys and deterministic duplicate resolution; wikilink extraction (`|label`, `#section`); every gap rule
with and without a rules file, defaults, unknown keys ignored; fill rates with declared-but-unused fields; index build,
staleness and the automatic rebuild triggers; each tool's paging at the 64 KiB boundary, `read_source` across a
`repo.read` range boundary; converter (PDF text layer, scanned PDF and PNG through a fake `documents.ocr`, PPTX, HTML
with scripts as text, `.ppt` kept with a note); hash detection on import; `excludeAlways` on every import path; prepare
job (renames of refused names, 16 MiB parts, `RENAMED.md`); tool runner (`argv`, working directory, `TEMP` in
`out/_tmp`, stdout and fd 1 capture, `SystemExit` codes, tracebacks, missing-library log line, state restored and
`tools.*` modules pruned between two steps, check exit 1 as a result); failed step returns `ok: false` with the log
persisted under `.index/runs/`; path pre-check listing unstorable names; size-then-hash diff; draft merge and manifest
row replacement; approve all and some rows; table cell with `[[a|b]]`; list paging; export inclusion and exclusion and
the consistency report.

**Core tests:** T1 `outputTypes` filter and default; T4 data-pack opt-in staging with the exclude filter (numeric
packages and their `dist-info` absent; `typing_extensions.py`, `_yaml`, Pillow's native libraries and every other
`dist-info` present), import of `yaml`, `pptx`, `docx`, `PIL` in a worker job, an absent pack passes no libraries and
the job still runs, build-time `Requires-Dist` closure check fails on a missing dependency, `classify('HPND')` and
`classify('MIT-CMU')` are permissive, the compliance inventory lists the new wheels, and every native library in the
Pillow entry is named in its notice text; T5 on a fake clock no timer at `timeoutMs: 0` (runtime, wrapper environment,
wrapper loop), no start timer, no OCR reading timer, cancel and shutdown end the job, page close ends a `files.pick`
wait; T6 save dialogs without timer in desktop and browser mode, export folder and streaming zip of a 1 GB synthetic tree
with flat memory, `.git/` and `.index/` always excluded, glob rules, an index rebuild job runs during an export, page
close and 停止 end the export, delete the partial output and release the repository lock, `detail` and `bytes` in the
job updates, an index-only `repo.apply` completes while an export holds the commit lock, a committing apply waits for
the export; with a gate that pauses the index-only apply between its temporary writes and its renames: a committing
apply without `.index/` paths, a `repo.revert`, a `repo.discard`, a `repo.delete` and a remote pull each start only
after it finished, the commit never stages a file under `.index/`, and the returned `head` equals the `built_from`
written; an index-only apply started after a commit fails with `repo-changed`; an empty repository with
`expectedHead: null` returns `head: null`; work queued behind either lock does not start after its signal was
aborted; `files.export` allowed by `app-frame.js` and the SDK preview host, desktop `save-folder`/`save-file` through
the shell's dialogs and browser-mode through the PowerShell chooser with the suggested name and the export titles in
both locales; T7 `-X utf8`; T11 21 `jobs.start` calls within a minute succeed and the
601st within 60 s gets `bridge-busy`.

**Kit runner tests (app):** a kit step that calls each of the six `oep_app` attributes gets the stub error in its log
and the runner's own `progress.emit` works afterwards; a step that replaces `sys.stdout` with a closed file, and one that
`printf`s from C through `ctypes`, still leave fd 1 and the RPC stream intact (the next frame parses); a failure while
opening the log (`log_fd` still `None`) restores fd 1 and 2 and closes nothing it did not open; the prepare
job's copy of the `blocked` regex matches the core regex on a shared name list (including `mcp.json.bak` and
`config.toml.example`), and dot-leading segments are cut by their staged length.

**End to end** (synthetic kit, real core): create a workspace from the fixture kit, add one source of each type, draft
with a fake helper, approve some rows, run the kit steps, see cards, findings and stats; a failing step shows its log;
the main agent (fake Gateway model) and a fake Claude Code helper call the six tools with a grant; import the synthetic
package folder; export with and without sources and check that `tools/llm_config.yaml`, `.git/` and `.index/` are absent
and `skills/` and `testsolution.json` present; undo the last import and see the index rebuild. **Browser:** the stage
tabs, the split (drag, keys, persisted ratio, equal heights), 預覽/原始碼, wikilink click and dead link style, the list
past 2,000 rows, in en and zh-TW. **Release gates:** `test:plugins`, the app's tests, compliance, `lint`, `typecheck`,
`npm test`, `npm run scan` 0 hits.

**Estimate** (AI-agent hours, no buffers; revised after the review):

| Step | Work | Code h | Test h |
| --- | --- | --- | --- |
| S0 | Spike: stage, diff and `repo.apply` 730 MB of synthetic sources (staging copy, worker copy, commit); a synthetic kit tool via `runpy` with the data pack | 1 | 0.5 |
| C1 | Core T1, T4 (pins, Pillow licence and notices, closure check, opt-in staging with the exclude filter), T5 (complete, with the OCR timer and `files.pick` abort), T7, T11 | 5.5 | 2.5 |
| C2 | Core T6: save dialogs in desktop (launcher channel, desktop service and main) and browser mode (picker, PowerShell chooser with name), routing in `web.ts`, method allowlists in `app-frame.js` and the SDK preview, export dialog titles, picker timers, export job class and slot, page-linked signal, `Update` detail, two repository locks (both by default, export and index-only apply narrowed) with abort after each acquire, `.index` pathspec exclude, streaming zip, globs | 7 | 3.5 |
| A1 | Front matter parser, card model, index, summary, automatic rebuild | 2.5 | 1 |
| A2 | Gap rules and checks, fill rates | 1.5 | 1 |
| A3 | Converter (copied) plus HTML/PNG/`.ppt` notes, hash detection, workspace import, kit load with exclusions | 1.5 | 1 |
| A4 | Kit runner with per-step isolation, fd 1 and C stdio handling, six-attribute RPC guard, failure-proof restore, TEMP, path pre-check, diff, failed-run logs | 4 | 1.5 |
| A5 | Prepare job with the full helper-copy path rules, helper drafting, draft merge, review and approve, promote | 3 | 1 |
| A6 | Six agent tools with paging | 1.5 | 1 |
| A7 | Page: stages, ⚙ 設定, split viewer, safe Markdown with wikilinks and table fix, paged virtual list, gaps view, export view, help, en/zh-TW | 8 | 2.5 |
| A8 | Synthetic kit fixtures, end to end, independent review round and fixes, build entry | 1 | 2.5 |
| **Total** | | **36.5** | **18** |

**≈ 54.5 agent-hours** (core ≈ 18.5 h: C1 8 h, C2 10.5 h; S0 1.5 h; app ≈ 34.5 h). Revision 3 said 50.5 h, which the
second re-check called realistic; revision 4 said 53.5 h after adding T11 (C1 +0.5 h), the desktop shell and routing
files, the method allowlists, the suggested name and the index lock (C2 +2 h), and the complete RPC guard (A4
+0.5 h). Revision 5 adds both locks for every changing operation, the `.index` pathspec exclude, the export dialog
titles and the race tests with a pause gate (C2 +1 h). Order: S0 first; then core C1 and C2 in parallel (two agents,
8 h and 10.5 h) and app A1–A6 in parallel, A7 against a fake core; then A8. Critical path ≈ 21 h.

## 13. Owner decisions (2026-12-18, all resolved)

- **Q1 — Who runs the kit's Python tools. Resolved:** the AI helper drafts the CSVs; the app worker runs the kit tools
  with `runpy` (§4.4).
- **Q2 — Tool names. Resolved:** `oep_testsolution_*` (§7).
- **Q3 — Conversion. Resolved:** the app converts all input types (§4.1).
- **Q4 — Export contents. Resolved:** `sources/` excluded by default with the 「包含原始檔案」 checkbox; the LLM config
  never; `skills/` and `testsolution.json` included (§9.1).
- **Q5 — Target version. Resolved:** OEP 1.0.67, no 1.0.66 preview; the dedicated bot in 1.0.68 (§11).
- **Q6 — Gateway drafting. Resolved:** not in 1.0.0 (§3.1).
- **Gaps. Resolved:** built-in generic rule checks with the rules file from the kit, plus AI conversation (§6).
- **Helper web access. Resolved (owner, 2026-12-18):** no core change; Claude Code helpers keep `WebSearch` and
  `WebFetch` in the staged-run profile, Codex keeps web search off; the difference is documented (§4.2).
- **Policy (owner, standing).** No time limits anywhere except the 2 s launcher force-exit and the 180 s Antigravity
  download stall guard; cancel and shutdown always abort waits; never validate or refuse user content; no new gates.

## 14. Review of 2026-12-18 (Gemini, "Changes requested" on `bbb6478`)

Each item was checked against the code at `e2081dc` before it was accepted.

| Item | Verdict | Where |
| --- | --- | --- |
| B1 Python packages on installed OEP | Confirmed (`python.ts:29-60`, `runtime.pin.json`). Option A chosen; PyYAML, python-docx, lxml, typing-extensions, openpyxl, et-xmlfile and defusedxml are already in or beside the pack, so only python-pptx, Pillow and XlsxWriter are new; closure checked at build | §4.4, §11 T4 |
| B2 `timeoutMs: 0` incomplete | Confirmed (`python.ts:266`, `plugin-job.py:417`, `runtime.ts:177,470,509`) | §11 T5 |
| B3 `files.export` | Confirmed (`desktop-channel.ts:97`, `reference-picker.ts:16`, `http.ts:244-263`); export is a job, streaming zip, glob rules | §9.2, §11 T6 |
| B4 TEMP and lost logs | Confirmed (`bootstrap.py:42-45`, `python.ts:366`) | §4.4 steps 2 and 4 |
| S1 runpy isolation | Accepted; fd 1 risk confirmed (`python.ts:263-264`, stdio pipes); `os._exit` documented as residual | §4.4 step 2 |
| S2 source reading | Accepted: `oep_testsolution_read_source` | §6.3, §7 |
| S3 stale index | Accepted: automatic rebuild | §1 |
| S4 helper limits | Confirmed (`attachments.ts:14`, `external-copy.ts:17,33`, `runtime.ts:1330`); prepare job | §4.2 |
| S5 double copy of sources | Accepted: staged only for `link`; size-then-hash diff; S0 benchmark | §4.4, §12 |
| S6 viewer | Confirmed (`markdown.js:106-115`, `dispatch.py:37`) | §5.1, §8 |
| S7 estimate | Accepted, ≈ 46 h in revision 2 (now ≈ 50.5 h, §15) | §12 |
| N1 `excludeAlways` on package import | Accepted | §2.3 |
| N2 `open` patching misses `pathlib` | Moot: the 1.0.66 preview and its patch are dropped (owner) | — |
| N3 web access differs by helper | Confirmed (`external-cli.ts:54-59,430-431`); documented. (Revision 2 proposed T10 to align them; the owner dropped T10 on 2026-12-18, see below) | §4.2 |

## 15. Re-check of 2026-12-18 (Gemini, "Changes requested" on `140c7a0`)

Resolved in the re-check: B2, B4, S2–S7. The remaining items were checked against the code at `e2081dc`; all confirmed.

| Item | Verdict | Where |
| --- | --- | --- |
| Owner: drop T10 | Done: Claude Code keeps `WebSearch`/`WebFetch` in the staged-run profile; only the §4.2 note stays | §4.2, §10, §11 |
| B1.1 Pillow licence | Confirmed (`compliance.mjs:54-60` lacks `HPND` and `MIT-CMU`, throw at `:81-85`; `python-env.ts:26-28` lacks `MIT-CMU`). Both added to both lists, plus an allowlist record; bundled C library notices checked by a release test (not verified offline) | §11 T4 |
| B1.2 absent pack | Confirmed (`python.ts:189` `checkDirectory` throws). Libraries passed only when `dataPackInfo().available` | §11 T4 |
| B1.3 exact top-level match | Confirmed (`python.ts:193-194`). New `excludeEntries` filter for the numeric packages instead of an include list | §11 T4 |
| S1 C stdio and RPC during a step | Accepted: flush, `fflush(NULL)` via `ucrtbase`/`msvcrt`, restore order, saved fds closed; `oep_app.call`/`progress` stubbed while redirected | §4.4 step 2 |
| S2 export job slot, page link, detail, browser mode, lock | Confirmed (`runtime.ts:539-542`, `:460-462`, `:242`, `:60`; `reference-picker.ts`, `Pick-OEPLocalReference.ps1` know only `file`/`folder`). Own `export` class outside the global three, signal linked to `grant.stop`, `throwIfAborted` in `serialize`, `detail`/`bytes`, browser-mode kinds, lock scope stated | §9.2, §11 T6 |
| S3 OCR timer and `files.pick` abort | Confirmed (`windows-ocr.ts:18`, `http.ts:249-251`, `runtime.ts:1556`) | §11 T5 |
| N1 full helper-copy path rules | Confirmed (`external-copy.ts:17,90-101`): every blocked name, `staging-`, 120-character segments, 16-segment depth | §4.2 |
| N2 T10 cleanup | Done | — |
| Estimate | ≈ 50.5 h (A7 and C2 raised as flagged) | §12 |

## 16. Re-check of 2026-12-18 (Gemini, no blockers on `f955085`)

| Item | Finding | Where |
| --- | --- | --- |
| S1 export blocks the index rebuild | Confirmed (`repositories.ts:161,338-360`): one lock per repository. Chosen: separate `'commit'` and `'index'` locks, `.index/`-only applies take only the index lock, skip the clean check and read `HEAD` with `--no-optional-locks`; a commit landing meanwhile makes the rebuild fail with `repo-changed` and retry. Rejected: deferring the rebuild until the export ends (agents would query a stale index for minutes). Every `serialize` callback starts with `signal?.throwIfAborted()` | §9.2, §11 T6 |
| S2 RPC guard | All six `oep_app` attributes stubbed; `saved1`, `saved2`, `log_fd` set to `None` before `try`; each restore step in its own `try`/`except`. Correction: bootstrap writes frames through `sys.stdout.buffer` (`bootstrap.py:59`), that is fd 1, so a failed restore ends the worker with `os._exit(70)` | §4.4 |
| S3 `files.export` file scope | Full list: launcher channel, desktop `service.ts:76-91` and `main.ts:261-265`, `web.ts:61-62` routing, picker kinds and `name`, the PowerShell chooser (`-Name`, folder branch for `save-folder`), allowlists in `app-frame.js:15-18` and SDK `preview.ts:40-42,78`; C2 now 6.5 + 3 h | §11 T6 |
| N1 signal form | `AbortSignal.any([grant.stop.signal, ...(client ? [client] : [])])` | §11 T5 |
| N2 regex and `dot-` length | Regex mirrored verbatim (no `$` on the four config names); segment length measured after the `dot-` rewrite, cut to 110 characters plus 8 hex of the hash | §4.2 |
| N3 bridge rate | T11: `jobs.start` limit raised from 20 to 600 per 60 s; rejected: exempting read jobs (the bridge does not know which jobs only read) and removing the limit; the page also queues its reads and retries `bridge-busy` quietly | §8, §11 T11 |
| Estimate | ≈ 53.5 h (C1 +0.5, C2 +2, A4 +0.5); critical path ≈ 20 h | §12 |

## 17. Re-check of 2026-12-18 (Gemini, one blocker on `b3b5ee7`)

| Item | Finding | Where |
| --- | --- | --- |
| S1 index lock against other changing operations | Confirmed (`repositories.ts:248,268,280,285,338-340,363-399,433,460`; `knowledge-service/repos.ts:165,194`): in revision 4 only a committing apply with `.index/` paths took both locks, so an index-only apply could run alongside a commit, revert, discard, delete or pull (`git add` racing the temporary files, `rmSync` removing the folder, HEAD moving between `expect` and `head()`). Fixed: `serialize` takes **both** locks by default, `'commit'` then `'index'`, with `signal?.throwIfAborted()` after each acquire; only the export narrows to `'commit'` and only the index-only apply to `'index'`; `git add` excludes `.index`; `head()` keeps `rev-parse --verify -q HEAD^{commit}` (empty repository and `expectedHead: null` give `null`). Tests use a pause gate inside the index-only apply | §9.2, §11 T6, §12 |
| N1 `is not None` | The restore steps test `saved1`, `saved2` and `log_fd` with `is not None` (descriptor 0 is valid) | §4.4 |
| N2 wrong section | §16's RPC guard row now points at §4.4 | §16 |
| N3 export dialog titles | `save-folder` and `save-file` get their own titles in en and zh-TW in `Pick-OEPLocalReference.ps1`, not 「Attach a read-only folder to OEP」 | §11 T6 |
| Estimate | ≈ 54.5 h (C2 +1 h); critical path ≈ 21 h | §12 |
