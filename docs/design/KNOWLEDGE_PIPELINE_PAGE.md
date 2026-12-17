# Knowledge pipeline page: what it expects from core and from the worker

Design note · 2026-12-17 · step S13 of [KNOWLEDGE_PIPELINE_APP](KNOWLEDGE_PIPELINE_APP.md) (app B) · branch
`t3/kb-pipeline-app-page`. The page lives in `plugins/knowledge/payload/ui/`; a fake core and worker for development
and tests live in `plugins/knowledge/dev/` (not packaged). This note lists the shapes the page codes against, so core A,
core B and app A can match them or say where they differ (S14 reconciles).

## 1. Screens

- **List** (`list.js`): name (with 「知識服務」 badge and the AI description), cards, raw files, last change, status
  (可查詢 · 還沒有卡片 · 索引重建中… · 處理中… · 開啟時會重建索引). Buttons: 新增知識庫, 從知識服務複製…, ? 說明.
- **New knowledge base** (dialog): 名稱, 說明（給 AI）, 處理 Skill (checked on choice: 「✓ 2 種標籤、2 個段落」 or the
  reason), 存放位置 (這台電腦 / 知識服務, with 連線 when not connected).
- **One knowledge base** (`kb.js`): ① raw files or folders + processor (Gateway 模型, Claude Code, Codex) + 開始;
  ② cards and raw files + 匯入; progress with 取消; the last result with 查看退回原因 and 撤銷上一次 (disabled with the
  reason); the C1 list of removed imported cards after 更換 Skill; the cards with one filter per declared tag and a
  title search. ⋯ menu: 更換 Skill…, 重建索引, 開啟資料夾, 推送到知識服務 / 取得更新 (linked) or 放到知識服務
  (local), 刪除知識庫….
- **Card panel** (`card.js`): id, origin, tags, relations both ways (unresolved ones marked), sections, raw references
  that open with `nav.open { target: 'repo-file' }`. Escape closes it and returns focus.
- **Git missing**: only the design's install message, 怎麼安裝 Git (help) and 重新檢查.
- **Help** (`help.js`): in the page, zh-TW and en, including scans and OCR, the PNG/JPEG rule, undo rules, Skill change,
  the knowledge service and installing Git.

## 2. Core calls (design §6.2) and the result shapes assumed

| Call | Page sends | Page expects |
| --- | --- | --- |
| `repo.list` | — | `{ git: 'found' \| 'missing', repos: [{ id, title, about, created, remote: { repositoryId } \| null, head: { id, time, kind, undoable? } \| null }] }` |
| `repo.create` | `{ id, title, about }` | any; then the page runs the `create` job (§3) and deletes the repository if that job fails |
| `repo.delete`, `repo.discard` | `{ id }` | any |
| `repo.revert` | `{ id, expectedHead }` | any; the page then rebuilds the index |
| `repo.service` | `{ action: 'status' \| 'connect' }` | `{ state: 'connected' \| 'signed-out' \| 'not-set' \| 'unreachable' }` |
| `repo.serviceList` | — | `{ repositories: [{ id, title, about }] }` |
| `repo.clone` | `{ repositoryId }` | `{ id }` |
| `repo.remote` | `{ id, action: 'create' \| 'push' \| 'pull', expectedHead? }` | pull: `{ head, changed }` |
| `files.pick` | `{ kind: 'file' \| 'folder' }` | `{ handle, names, count, skipped? }` or `{ cancelled: true }` |
| `helpers.list` | `{}` or `{ recheck: true }` | `{ helpers: [{ id: 'claude-code' \| 'codex', ready, reason? }] }`, reasons `disabled`, `missing`, `signed-out`, `checking`, `probe-failed`, `probe-timeout`, `unavailable` |
| `helpers.run` | `{ helper, prompt, inputs }` | `{ output }` (a handle) |
| `nav.open` | `{ target: 'repo-file', id, path }`, `{ target: 'repo-folder', id }` | any |
| `jobs.start` | `{ worker: 'oep.knowledge.worker', input, picks?, outputs?, repo?: { id, stage } }` | `{ id, state }`; `job.update` events `{ id, state, percent, result?, error?, output? }` |

Errors arrive as bridge errors whose code (or `detail.code`) is one of the design's codes; `detail.params` carries
details. The page reads: `git-missing`; `repo-dirty` (offers 捨棄資料夾中的手動修改 after a confirmation);
`repo-changed` (reload); `repo-diverged`; `service-refused` with `params.reason` `size` (and `limit` in bytes),
`non-fast-forward` (offers 取得更新), `secret`, `outdated` (an older server answering `kind: "repo"` with 400),
`not-found`, `forbidden`, or `message`; `service-signed-out` (offers 連線); `service-unreachable`; `helper-missing`,
`helper-signed-out`, `helper-failed` with `params { helper, failure, reason }` (`failure` as R2: `unavailable`,
`secret`, `input-limit`, `timeout`, `output-missing`, `output-invalid`); `index-unavailable`; `runtime-busy` (the page
waits and retries `jobs.start`); `cancelled`, `timed-out`.

## 3. The worker job interface (app A)

One worker, `oep.knowledge.worker`. Page jobs run one at a time. Every input has `op`.

| `op` | Staged | Result |
| --- | --- | --- |
| `skill-check` | the picked `SKILL.md` | `{ ok: true, name, tags, sections }` or `{ ok: false, code, params, reason }` |
| `run` with `kind: 'create'` (`title`, `about`) | the Skill pick, the new repository | `{ summary: { … } }` after the first commit |
| `run` with `kind: 'raw' \| 'cards' \| 'skill'` (`processor`, `expectedHead`) | the picks; repository `kb.json`, `skill/` | a chain, below |
| `index` (`expectedHead`) | `kb.json`, `skill/`, `cards/`, `.index/text/` | `{ summary }`; writes `.index/` |
| `summary` | `.index/summary.json` | `{ cards, raw, builtFrom }`; fails `index-unavailable` |
| `browse` (`tags { name: [value] }`, `title`, `cursor`, `head`) | `.index/` | `{ builtFrom, skill: { name }, counts: { cards, raw }, vocabulary: [{ name, values: [{ value, count }] }], cards: [{ id, title, tags }], next }` |
| `card` (`id`) | `.index/` | `{ id, title, origin, tags, relations: [{ type, card, title?, direction: 'out' \| 'in', resolved }], sections: [{ name, body }], raw: [{ n, sha256, path, locator?, name? }] }` |

**A run is a chain the worker drives** (`runs.js`). A job returns either `{ summary }` (the run is over) or
`{ next: { input, stage?, picks?, outputs?, helpers?, helperPrompt? } }`. The page then runs each `helpers` task with
the chosen helper (`helpers.run { helper, prompt, inputs }`, the prompt being the task's own `prompt`, else the shared
`helperPrompt`; an input `{ output: '$self', path }` names the output of the job that
returned the task, whose handle exists only after that job ended), and starts the next job with `input`, the
repository paths in `stage`, the picks again when `picks` is true, and the outputs: `next.outputs` when given (the
handles the next job still needs), else every output of the run so far, plus the new ones. So the page does not know
the steps (convert, process, place) and app A can change them. A Gateway run never gets `helpers`.

**Run summary:** `{ commit, accepted, updated, ocr, rejected: [{ name, code, params, reason }], removed: [{ id, title,
code, params, reason }] }`. A summary larger than the worker frame keeps its envelope; its `rejected`, `removed` and
`skipped` lists are cut and `rejectedTotal`, `removedTotal`, `skippedTotal` give the full counts. The page words these codes itself: `image-format` (「請先把圖片轉成 PNG 或 JPEG」), `no-text`
(with `params.warning` `local-unavailable` or `vision-budget`), `format-unsupported`, `raw-missing` (`sha256`),
`tag-required` (`tag`), `tag-value` (`tag`, `value`), `section-missing` (`section`), `header-invalid` (`line`),
`paragraph-too-long`, `skill-mismatch`; any other code shows the worker's `reason`.

## 4. Per-viewer state

`viewer.*` (text values, 4 KiB each): `processor` (last choice), `summaries` (counts per knowledge base and the commit
they belong to), `last:<id>` (the last result, cut to fit). Nothing else is stored by the page.

## 5. Contract questions (for S14)

1. **Run chain.** Does app A accept the `next`/`summary` chain of §3, with `$self` for the returning job's output? The
   alternative is a page that knows the steps; the chain keeps step logic in the worker.
2. **Job output handle.** Is the handle of a finished job's `out/files/` the `output` field of the terminal
   `job.update` (and `jobs.status`)? `Update` has no such field today.
3. **HEAD in `repo.list`.** The page needs `head { id, time, kind }` for undo, the last-change column and
   `expectedHead`. After a clone, HEAD can be an import commit that undo must still refuse (§3.3); the page honours
   `head.undoable: false`. Or should core compute `undoable` for every HEAD?
4. **Counts on the list screen.** The page reads them with one `summary` job per knowledge base whose HEAD changed
   (cached per viewer). Should `repo.list` carry them instead? Core never opens `summary.json` (§4), so the page keeps
   the job.
5. **First-job staging.** The page stages `kb.json` and `skill/` for the first job of a run and `.index/` for reads
   (`firstStage` in `kb.js`). App A may need more; `next.stage` covers later jobs.
6. **Service refusal parameters.** `service-refused` with `params.reason` and `params.limit` (bytes) for the size
   refusal; `service-signed-out` and `service-unreachable` as their own codes. Core B to confirm names.
7. **`helpers.run` failures.** Codes `helper-missing`, `helper-signed-out`, `helper-failed` with `params { helper,
   failure, reason }`, as R2 asks. Core A/B to confirm.
8. **`files.pick` cancel.** `{ cancelled: true }` (or no `handle`) when the person closes the dialog.
9. **Create.** Core makes an empty repository with `repo.create`; the first commit (`kb.json`, `.gitignore`, the Skill)
   comes from the worker's `create` run through `repo.apply`. If that run fails, the page deletes the repository.

### Answers (S14, 2026-12-17, checked against real core and the real worker in `tests/e2e/knowledge-pipeline.test.ts`)

1. Yes: app A drives the `next`/`summary` chain; `$self` is the returning job's `output` handle.
2. Yes: a succeeded job's status carries `output`, the handle of its `output/files/` (core's folder name for `out/`).
3. Yes: `repo.list` gives `head { id, time, kind, undoable }`; `repo.clone` returns the same record shape.
4. Kept: one `summary` job per knowledge base whose HEAD changed, staging `.index/summary.json`.
5. Kept: `kb.json` and `skill/` for a run's first job, `.index/` for reads; the worker names later stages itself.
6. `service-refused` with `params.reason` `too-large` (with `limit`), `non-fast-forward`, `secret` or
   `service-outdated`; `service-signed-out` / `service-unreachable` / `service-unavailable` with `params.issue`. Codes
   arrive as `plugin-<code>`; the page strips the prefix.
7. As asked: thrown codes with `params { helper, failure, reason? }`.
8. `{ cancelled: true }`; `files.pick` returns no `skipped` list (links skipped in picked folders are listed in the
   job's `input/staging.json`, and the worker puts them in the run summary's `skipped`).
9. As described; the create run's input also carries the KB `id`, and publishing (`repo.remote create`) names the HEAD
   it expects, as every `repo.remote` action does.
