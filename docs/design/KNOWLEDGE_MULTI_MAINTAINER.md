# Knowledge: several maintainers of one knowledge base (design)

Status: design, revision 1 (2026-12-18). Docs only; no product code. Core ships in **OEP 1.0.67**, the app side in
**Knowledge 1.0.8** (together with the Telegram intake of [KNOWLEDGE_TELEGRAM_INTAKE](KNOWLEDGE_TELEGRAM_INTAKE.md)).
Base: [KNOWLEDGE_PIPELINE_APP](KNOWLEDGE_PIPELINE_APP.md) (cited as "pipeline §n"). App: `plugins/knowledge`
(`oep.knowledge`). Knowledge service: `apps/kb-server`.

## 0. Owner decisions (2026-12-18)

1. Several people may maintain the **same** knowledge base (KB), shared through the knowledge service.
2. **One KB per domain keeps working** and is documented as the simple option (§1).
3. **Merge on pull.** When the local and service histories have diverged, 取得更新 merges instead of refusing.
4. **Card conflicts are merged by AI with a merge Skill.** A default merge Skill ships with the app. A KB may replace
   it with its own `skill/merge.md`, versioned and pushed with the KB. AI-merged cards are applied without an approval
   step. The page lists them afterwards with a three-way view and 改用我的 / 改用對方的. A merged card that fails the
   normal card check falls back to the person's choice.
5. Owner policies apply throughout. There is no validation or refusal of user content (a merge Skill is used as long
   as it reads as text, otherwise the default is used silently). There are no new approval gates and no time limits.
   Every wait can be cancelled.

## 1. Two ways to share knowledge

**Simple option: one KB per domain, one maintainer each.** This already works and stays the recommended setup whenever
a domain has a natural owner. Each person maintains their own KB and pushes it. Colleagues clone it (從知識服務複製)
and only pull, which is always a fast-forward. An agent granted several KBs queries all of them:

- `oep_kb_list` lists every granted KB;
- the `{ granted: true }` tools cover every granted repository in one call (pipeline §6.2.2).

Nothing in this design changes that path. The help text (§10.4) puts this option first.

**Shared KB: several maintainers, one KB.** This is new. Two people commit from the same base. The first pushes. The
second's push is refused as non-fast-forward. Today the second person is stuck:

- pull is fast-forward only and refuses with `repo-diverged` (`apps/adapter/src/knowledge-service/repos.ts:274-277`);
- push sends no force, so the service refuses it (`repos.ts:229-234`, `refused()` at `repos.ts:29-35`).

This design makes the second person's 取得更新 merge.

## 2. Why most concurrent changes merge without help

- **Cards** are one file each, `cards/<id>.md` (pipeline §3.1). Different cards never touch the same file.
- **Raw files** are named by SHA-256, `raw/<12 hex>[-<stem>].<ext>` (pipeline §3.2). Two people adding the same
  bytes under the same name produce identical files. Two people adding different bytes collide only if the first
  48 bits of their hashes match (§4.1).
- **Small shared files** change more rarely: `kb.json`, `selection.json`, `questions.json`, `.gitignore`,
  `skill/SKILL.md` and the new `skill/merge.md`. They get fixed rules (§4.2).

## 3. Merge model: a file-level three-way merge that never touches the working tree

### 3.1 Decision

Core merges **whole files**, not lines. It builds the merge commit with Git plumbing in a temporary index file. The
KB's working folder and HEAD stay exactly as before the pull until the finished merge commit is checked out in one
step. The result is a real two-parent Git commit (`Kind: merge`), readable with any Git tool.

For each path, core compares the path's object (mode and blob) in the merge base B, in ours O (local HEAD) and in
theirs T (the service's fetched `main`); "absent" counts as a value:

| Case | Result |
| --- | --- |
| O = T | O |
| O = B (only theirs changed it) | T (also when T deleted it) |
| T = B (only ours changed it) | O |
| otherwise | a **conflict**: `both-modified`, `both-added` (absent in B), `modified-deleted` or `deleted-modified` |

- **Merge base.** This uses `git merge-base --all O T`. With more than one base (a criss-cross after several people
  merged), a side counts as "unchanged" only if it equals the path in **every** base. Such a case can produce an
  extra conflict but can never pick the wrong version silently.
- **No rename detection.** Card ids are file names, so a rename is a delete plus an add.
- **Commands** (all through `AppRepositories.run`, `apps/adapter/src/plugins/repositories.ts`, which already pins
  `--work-tree` and the git dir):
  - `diff --raw -z --no-renames B O` and `diff --raw -z --no-renames B T` list the changed paths;
  - `read-tree O` into a temporary index `.git/oep-merge.index`;
  - `update-index -z --index-info` applies the theirs-only changes and the resolutions (§5);
  - `write-tree`;
  - `commit-tree <tree> -p O -p T -F -`;
  - `reset -q --keep <merge commit>` moves HEAD and updates the changed files in one step. The tree was checked clean
    before the merge started; `.index/` is untracked and stays.
- **GitRunner change.** One new option, `indexFile`, which sets `GIT_INDEX_FILE` in the child environment. Today the
  environment is a fixed allow-list (`apps/adapter/src/knowledge-git/git.ts:20`, options at `git.ts:57-58`). Nothing
  else changes in `GitRunner`. Page-initiated Git calls keep having no timeout (`git.ts:220`: a timeout applies only to
  `unattended` runs).

### 3.2 Rejected alternatives

- **`git merge` in the KB's own working folder.** A conflict leaves the folder half-merged: conflict markers inside
  cards, `MERGE_HEAD`, and an index with stages. Today every change refuses a dirty tree (`repositories.ts:202-205`),
  so the KB would be stuck until someone repairs it by hand. A crash would leave the same state.
- **A temporary `git worktree`.** This is safe, but it is a second working copy on disk. It adds long-path risk under
  the data folder (pipeline §6.2.1 already fights 260 characters) and needs clean-up after a crash. The plumbing
  approach needs no working copy at all.
- **`git merge-tree --write-tree` (line-level merge).** This needs Git 2.38 or newer, and OEP does not bundle Git
  (pipeline §3.4). Worse, a clean line merge of a card header or of a JSON file can be well-formed yet wrong, for
  example two tag lists merged into one invalid header. Whole-file conflicts plus the AI merge (§4.1) and fixed JSON
  rules (§4.2) are both simpler and more predictable.
- **Rebase.** It rewrites local commits, so the `Run:` and undo bookkeeping (pipeline §3.3) would point at commits
  that no longer exist. A merge is also more auditable.

## 4. Conflict rules

### 4.1 Cards (`cards/<id>.md`): AI merge with the merge Skill

- **`both-modified` and `both-added`.** The AI produces **one** merged card from:
  - the common ancestor (or "none" for `both-added`);
  - mine and theirs;
  - the processing Skill `skill/SKILL.md`, which defines the card format, vocabulary and sections;
  - the merge Skill (§4.3).

  The merged card goes through the normal card check, `check_card`
  (`plugins/knowledge/payload/kbapp/card.py:379`). It is checked against the Skill and the raw files of the merged
  tree, so a merged card may cite raw files from both sides. If it passes, it is applied (resolution `by: ai`). If it
  fails, or the model returns nothing usable, the card falls back to the manual choice: 保留我的 / 保留對方的 /
  兩者都保留.
- **`modified-deleted` and `deleted-modified`.** No AI. The fixed rule is to **keep the modified card**, so nothing
  is lost. The person can switch to 改用對方的 afterwards (§6), which deletes the card again.
- **兩者都保留 (manual only).** It is sensible for `both-added`, where two people made different cards that the
  Skill happened to give the same id. For `both-modified` it creates near-duplicates, so the page says so.
  Mechanics:
  - theirs keeps the id;
  - mine gets the first free id `<id>-2`, `<id>-3`, … across ours, theirs and the merged tree;
  - the worker rewrites the header `id:` so that `check_card`'s file-name rule (`card.py:402`) holds;
  - relations of other cards that point to the old id keep pointing at theirs;
  - `selection.json` exclusions of the old id stay with theirs.
- **Raw files.** A raw file never conflicts in practice. The same SHA-256 under two different names (A imported
  `x.pdf`, B imported the same bytes as `y.pdf`) gives two paths with the same content and **no conflict**. Git stores
  that blob once. Knowledge 1.0.8 must still change the index build. Today `raw.sha256` is `UNIQUE`
  (`plugins/knowledge/payload/kbapp/index.py:36`), so such a rebuild would fail. The rebuild must keep one row per
  SHA-256 (the first path in sort order) and resolve card citations by SHA-256. A true path collision with different
  content needs equal 48-bit prefixes and equal stems. It is handled like any other non-card file: theirs wins, and
  改用我的 is available afterwards.

### 4.2 Non-card files: fixed rules (no AI, no question)

The owner asked for deterministic rules here. The worker applies them; nobody is asked, and each one can be switched
afterwards (§6).

| Path | Rule |
| --- | --- |
| `selection.json` | Three-way **set** merge of `rawExcluded` and of `cardsExcluded`: (B ∩ O ∩ T) ∪ (O − B) ∪ (T − B). An exclusion one side removed stays removed. This is better than a plain union, which would bring back exclusions that someone deliberately lifted. Never a question. |
| `kb.json` | `format`, `id`, `created`: ours (they cannot legitimately differ). `title`, `about`: three-way per field; if both changed a field, **theirs** wins. `skillRaw`: follows the `skill/SKILL.md` result if that file conflicted, otherwise a three-way set merge. Written with the existing `kbmeta.dump` (`kbapp/kbmeta.py`). |
| `skill/SKILL.md`, `skill/merge.md` | Whole file, **theirs** wins: the service's version is the one the other maintainers already use. Existing cards stay as they are, exactly as after a Skill change on one computer today. |
| `questions.json` | Three-way merge **per question id** (`kbapp/bench.py:48`, ids unique per set). Questions added on either side are kept. A question deleted on one side is deleted. A question both sides changed differently takes theirs. |
| `.gitignore` | Union of lines, in ours' order, then theirs' new lines. |
| any other path | Whole file, theirs wins. |

Why theirs wins: it is already shared with everyone else, so taking it leaves the fewest people surprised. The
person who pulled is the one looking at the result and can switch back in one click.

### 4.3 The merge Skill

- **Default.** It ships with the app at `plugins/knowledge/payload/skills/merge/merge.md`, beside the built-in
  processing Skill (`payload/skills/general/SKILL.md`, `kbapp/skill.py:189`). It is plain instructions. Example of
  the contents: keep every fact from both versions; when they disagree, keep both statements with their evidence
  rather than choosing; keep the union of tags and relations allowed by the Skill; keep all `raw` citations; keep the
  id.
- **KB override.** A KB may have `skill/merge.md`, next to `skill/SKILL.md`. It is committed, pushed and pulled like
  any other file, so all maintainers merge the same way.
- **Reading: no validation, no refusal.** The worker decodes the file as UTF-8. If it cannot, or the text is empty
  after trimming, the default is used silently, and the 設定 line says 「預設」 (§10.1). There is no header contract,
  no size check and no "valid Skill" test. This follows the lenient reading of the processing Skill
  (`kbapp/skill.py:337`, owner 2026-12-18).
- **Prompt.** The prompt is a new `payload/prompts/merge.md` frame. Its data blocks are delimited the same way as
  `judge.md` and `answer.md` (Knowledge 1.0.4: tags inside the data are neutralised, and blocks are treated as data,
  never as instructions). It contains, in order:
  - the processing Skill (card format, vocabulary, sections);
  - the merge Skill;
  - then the ancestor, mine and theirs as data blocks;
  - an output rule: one complete card file, with the same id, and nothing else.

## 5. Merge state, cancel and recovery

### 5.1 Where the state lives

- **Core: the repository record.** The record `repos/<id>.oep.json` (pipeline §6.2) gains `merge` while a merge is
  open. The record is written atomically with temp-and-rename (`repositories.ts`, `writeRecord`).

  ```text
  merge: { id, started, base: [ids], ours, theirs,
           conflicts: [{ path, kind, base?, ours?, theirs? }],          // blob ids; absent side omitted
           resolutions: { <path>: { ours?, theirs?, choice, blob?, add?: { <path>: blob }, by, detail?, at } },
           commit? }                                                    // set just before the final checkout
  ```

  `by` is `person`, `rule` or `ai`; `detail` is one short line such as `gateway` or `codex`. A resolution is keyed by
  the path **and** the ours and theirs blob ids it was made for.
- **Keeping objects alive.** Core writes `refs/oep/merge/theirs` (the fetched commit) and `refs/oep/merge/keep` (a
  commit of the resolved blobs), so a merge left open for weeks loses nothing to Git's pruning.
- **App: no merge state of its own.** The page reads core's state; the worker's progress is ordinary job output.

### 5.2 The KB stays usable while a merge is open

The working folder and HEAD are untouched, so:

- agents keep querying the pre-merge index;
- imports, the Telegram intake's background commits (`KNOWLEDGE_TELEGRAM_INTAKE` §4) and undo all keep working;
- no new "merging" refusal is added.

When the merge is finally committed, core recomputes it against the **current** HEAD. A resolution whose path and ours
and theirs blobs are unchanged is reused. A path that changed again locally becomes a conflict again, and the page runs
the AI merge for it once more. This is what keeps a pending merge from blocking the unattended Telegram intake.

A second 取得更新 while a merge is open fetches again and recomputes against the new theirs, keeping every
resolution that still matches. There is one merge per repository at a time.

### 5.3 Cancel and abort (no time limits)

- **取消合併** (`repo.mergeAbort`) is always available, in any state and on any open merge. It deletes `merge` from
  the record, deletes the two refs and the temporary index, and returns `{ head }`. HEAD and the working folder never
  changed, so the KB is exactly as before the pull. The fetched `refs/remotes/origin/main` stays updated, which is
  harmless.
- **Cancelling the AI merge run** (the page's 停止, or shutdown) **keeps the cards done so far.** The worker records
  each card with `repo.resolve` as soon as it is checked (§9.2), so finished cards are stored in the pending merge and
  nothing reaches the KB. Remaining cards show the manual choices and 「繼續 AI 合併」. The person can still 取消合併
  to drop everything. This choice wastes no model calls and never leaves the KB half-merged.
- **Fetch.** The fetch is cancellable as today (`signal` through `withService`, `repos.ts:80-87`). Merging and
  committing are local Git calls that take the same signal.

### 5.4 Crash and shutdown recovery

- **Before `merge.commit` is set.** Nothing changed in the KB. On the next open, the page sees `merge` in
  `repo.list` and shows the merge screen again.
- **`merge.commit` set, HEAD not yet moved** (crash before or during the final `reset --keep`). On the next serialized
  call for that repository, core finishes it with `reset -q --hard <merge.commit>` (keeping `.index/`) and clears
  `merge`. This is safe because the tree was checked clean right before the commit was built. A hand edit made in the
  folder after the crash would be overwritten; the folder is for looking only (pipeline §3.3).
- **HEAD equals `merge.commit`.** The merge finished. Core clears `merge`.
- A leftover `.git/index.lock` is removed by `GitRunner`'s existing lock clean-up after a killed Git.

## 6. After the merge: review without a gate

- After `repo.mergeCommit`, the page shows 「已合併他人的更新」 with three lists:
  - **AI 合併的卡片**: each with a four-pane view (共同版本 / 我的 / 對方的 / 合併結果) and two buttons, 改用我的 and
    改用對方的;
  - **依規則處理**: `kb.json`, `selection.json`, Skill and question-set results, each with 改用我的 / 改用對方的 where it
    applies;
  - **你選擇的**: the manual choices.
- **An override is an ordinary new commit.** A worker job stages that side's file from the merge commit's parent (§9.3
  `stageAt`), writes it, and commits it with `repo.apply` as `Kind: merge-fix`. 改用對方的 on a `modified-deleted`
  card removes the card.
- Nothing waits for this review: the merge is already committed and the index is rebuilt (§10.3).
- The lists come from core's record `lastMerge` (§9.4), so they survive restarts and later commits. They stay until
  the next merge.

## 7. Undo and history

- **撤銷上一次 stays import-only** (pipeline §3.3, `repositories.ts:431-456`). A merge commit is `Kind: merge`.
  `repo.mergeCommit` writes the record without `undoable`, so undo is unavailable directly after a merge, as after a
  pull today. An import made after the merge is undoable as usual. The page's existing 「無法撤銷」 note gets the text
  「上一次變更是合併他人的更新，無法用撤銷上一次還原。」
- **Kinds.** The app's `KINDS` (`plugins/knowledge/payload/kbapp/commit.py:13`) gains `merge` and `merge-fix`.
- **No 「回到合併前」 button in 1.0.8** (recommendation; owner question 2):
  - the per-card overrides of §6 cover the common case;
  - reverting a merge in Git (`revert -m 1`) marks the other side's changes as already merged, so a later 取得更新
    would **not** bring them back, which would surprise everyone;
  - the history still allows going back by hand, because every merge has both parents.
- **Merge commit message.** Core writes it. Every resolution is a trailer, so it is auditable with
  `git log --format=%(trailers)`:

  ```text
  Merge updates from the knowledge service

  From the service: 12 files. From this computer: 3 files. Conflicts: 4.

  Resolved: cards/x100-overview.md ai gateway
  Resolved: cards/x200-specs.md person theirs
  Resolved: selection.json rule
  Resolved: cards/x300-notes.md rule keep-modified
  Merge-Ours: 3f1c…
  Merge-Theirs: 9a42…
  Maintainers-Ours: member-a
  Maintainers-Theirs: member-b, member-c
  Run: 0f6e…
  Kind: merge
  ```

- **Authors of both sides.** Today every commit's author is the app identity `Knowledge <oep.knowledge@oep.invalid>`
  (`repositories.ts:402`, pipeline §6.2.1), so Git alone cannot tell who did what. From 1.0.67:
  - core appends `Maintainer: <member>` to every commit it makes on a repository **that has a service remote**
    (`apply`, `revert`, merge). `<member>` is the knowledge-service member name of this OEP's connection
    (`repo.service` status `username`); local-only KBs get no trailer;
  - the merge commit lists the distinct `Maintainer` values of `B..O` and `B..T` as `Maintainers-Ours` and
    `Maintainers-Theirs`. Commits from before 1.0.67 count as 「未記錄」;
  - the author stays the app identity, so nothing that reads authors today changes.

  The service already records who pushed (`apps/kb-server/src/receive.ts:32`, `GITEA_PUSHER_NAME`); this puts the same
  name into the KB's own history (owner question 1).

## 8. Push

- **The refused push.** When a push is refused as non-fast-forward (`service-refused`, `reason: non-fast-forward`,
  `repos.ts:33`), the error line under 推送 today offers 取得更新 (`plugins/knowledge/payload/ui/errors.js:86`,
  `ui/kb.js:1359-1366`). In 1.0.8 the button becomes **「先取得更新再推送」**, which runs §9.1 pull with merge and then:
  - **merged with no conflicts, or only rule and AI resolutions that passed the check:** commit, then push at once;
  - **conflicts left for the person:** stop on the merge screen. After 完成合併, the page pushes, because the person
    asked for a push.
- **A race.** If the push is refused again because someone pushed in between, the page repeats pull-merge-push.
  There is no retry count and no time limit: each round is visible as progress, and 停止 ends it.
- **跑完自動推送 / 全部自動執行** (`pushAfterRun`, `ui/kb.js:1322`): a non-fast-forward refusal runs the same
  pull-merge-push without asking. It stops on the merge screen only if a card is left for the person.
- **Background runs never push** (`KNOWLEDGE_TELEGRAM_INTAKE` §4), so they never pull or merge either.

## 9. Core interface (OEP 1.0.67)

All new calls are page calls with the existing scope (`dataScope: "plugin-workspace"`), except the worker form of
`repo.resolve`. They are listed in `runtimeMethods` of `apps/web/src/app-frame.js:11-18`, so they appear in
`host.info().methods`. No new permission or consent.

### 9.1 `repo.remote { id, action: 'pull', expectedHead, merge: true }`

- **Without `merge`** the call behaves exactly as today, so Knowledge 1.0.6 and 1.0.7 are unaffected.
- **With `merge: true`** the result is:
  `{ head, updated, state: 'current' | 'ahead' | 'fast-forward' | 'merged' | 'conflicts', merge? }`
  - `current`, `ahead`, `fast-forward`: as today (`repos.ts:274-277`);
  - `merged`: the histories diverged, nothing conflicted, and the merge commit is already checked out (`head` is its
    id). Core copies `title` and `about` from `kb.json` into the record, as after a pull today (`repos.ts:279-284`);
  - `conflicts`: nothing in the KB changed; `merge` is the merge view (§9.4).
- **Refusals:** `repo-dirty` and `repo-changed` as today. `repo-diverged` is no longer returned with `merge: true`.

### 9.2 `repo.resolve`

- **Page form:** `{ id, mergeId, path, choice: 'ours' | 'theirs' }`. Recorded as `by: person`. Choosing a side where
  the path is absent deletes it. Returns the merge view.
- **Worker form:** `{ mergeId, items: [{ path, by: 'rule' | 'ai', detail? }], add?: [path] }`. This is only for a job
  started with `repo: { id, merge: mergeId }`. Each item's content is the job's `out/repo/<path>`; a missing file means
  "delete". `add` lists extra new paths from `out/repo/` (the renamed card of 兩者都保留). An added path that exists in
  ours, theirs or the merged tree is refused with `runtime-input`, so nothing is overwritten silently. Core writes the
  blobs (`hash-object -w`), updates `refs/oep/merge/keep` and stores the resolutions. A resolution may replace an
  earlier one, so 改選 works before the commit.
- Both forms refuse a `mergeId` that is not the open merge with `repo-changed` (the page reloads).

### 9.3 Staging for merge jobs

`jobs.start { repo: { id, stage, merge: mergeId } }` stages, read-only:

- `in/merge/base/<path>`, `in/merge/ours/<path>` and `in/merge/theirs/<path>` for every conflicted path;
- `in/merge/files.txt`, the provisional merged tree's paths, so the card check knows every raw file;
- `in/merge.json`, the merge view.

The job may call the worker form of `repo.resolve`.

`jobs.start { repo: { id, stage, stageAt: [{ commit, paths }] } }` stages `in/at/<commit>/<path>`. `commit` must be
reachable from HEAD. It is used for the four-pane view and the overrides after a merge (§6). Every path goes through
the existing `repositoryPath` and `.git` checks (pipeline §6.2.1).

### 9.4 Status, commit, abort, records

- **`repo.mergeStatus { id }`** returns `{ merge: view | null, lastMerge: summary | null }`.
  - The view is `{ id, started, ours, theirs, conflicts: [{ path, kind, resolution: null | { choice, by, detail? } }],
    counts: { theirs, ours, conflicts, open }, maintainers: { ours: [..], theirs: [..] } }`.
  - `lastMerge` is `{ commit, parents: [ours, theirs], base, resolutions: [{ path, kind, choice, by, detail? }] }`,
    kept in the record after a commit and replaced by the next one.
- **`repo.list`** entries gain `merge: { id, open } | null`, so the list screen can show 「合併中」.
- **`repo.mergeCommit { id, mergeId }`**:
  - recomputes the merge against the current HEAD, reusing the matching resolutions (§5.2);
  - if any path is still open, returns `{ state: 'conflicts', merge }` instead of committing (not an error: the page
    just shows the list);
  - otherwise builds the commit (§3.1, message in §7), sets `merge.commit`, checks it out, moves `merge` to
    `lastMerge`, drops `undoable`, copies `title`/`about`, and returns `{ state: 'merged', head }`.
- **`repo.mergeAbort { id }`** returns `{ head }`. It is idempotent and succeeds even with no open merge.
- **`AppRepositories`.** Recovery (§5.4) runs at the start of every serialized change and of `view`.
  `repo.delete` also removes the merge refs (the folder goes anyway).
- **New error codes.** None are needed. `runtime-input`, `repo-changed`, `repo-dirty` and `repo-failed` (a failed
  commit or checkout: core keeps `merge` and the KB unchanged) cover every refusal. A messages entry is added only
  for the wording 「合併失敗，知識庫沒有改變」 under `plugin-repo-failed` when the call is a merge.

### 9.5 Where the code goes

- `apps/adapter/src/knowledge-service/repos.ts`: `remote()` (`:187-219`) takes `merge`, and `pull()` (`:266-286`)
  calls the merger instead of refusing at `:276`.
- A new `apps/adapter/src/plugins/repository-merge.ts`: the merge (§3.1), the record handling (§5) and the
  `resolve`/`commit`/`abort`/`status` calls. It uses `AppRepositories.run/serialize/head/changes`
  (`repositories.ts:161-195`) and the `Identity` of `runtime.ts:1507`/`:1569`.
- `apps/adapter/src/plugins/runtime.ts`: the method switch near `:1565-1585`, and staging of `merge`/`stageAt` in the
  `jobs.start` staging (`plugins/job-staging.ts`).
- `apps/adapter/src/knowledge-git/git.ts`: the `indexFile` option.
- `apps/web/src/app-frame.js:11-18`: the method names.
- `apps/adapter/src/http/messages.ts`: wording.
- Pipeline §3.5 and §6.2 point here.

## 10. App (Knowledge 1.0.8)

### 10.1 Page

- **推送 tab** (`pushPanel`, `ui/kb.js:1302`): 取得更新 calls `repo.remote { …, merge: true }`; the refused push offers
  「先取得更新再推送」 (§8).
- **Merge screen.** It opens when `state: 'conflicts'` comes back, or when `repo.list` shows `merge`:
  1. 「正在合併他人的更新」 with counts (from the service, from this computer, conflicts) and the maintainers.
  2. Rule-based paths are resolved at once by the first chain step (§10.2). Their rows show 「依規則處理」.
  3. The AI merge runs for every card conflict, with a progress line 「AI 合併卡片 3 / 12（Gateway）」 and 停止.
  4. Cards that fell back show the title (from the card header; else the id), 我的 vs 對方的, a side-by-side preview
     (the `merge-view` worker job reads `in/merge/…`), and 保留我的 / 保留對方的 / 兩者都保留. Bulk actions
     「其餘全部保留我的」 and 「其餘全部保留對方的」 are offered for long lists; neither is preselected.
  5. When nothing is open, 完成合併 → `repo.mergeCommit`. With no fallback cards, this happens **automatically**: AI and
     rule results need no approval.
  6. 取消合併 is always visible and calls `repo.mergeAbort`.
- **After the merge:** the review lists of §6.
- **List screen:** a 「合併中」 badge on a KB with an open merge.
- **設定 (⚙):** a new line 「合併 Skill：預設」 or 「合併 Skill：自訂（skill/merge.md）」 with two buttons:
  - 「使用預設」 removes `skill/merge.md` (commit `Kind: skill`);
  - 「上傳自訂合併 Skill」 runs `files.pick`, and a job stores the file as `skill/merge.md` (commit `Kind: skill`).
  There is no check of the uploaded file. Pressing 使用預設 on a KB that already uses the default does nothing.
- **Older core.** The page checks `host.info().methods` for `repo.mergeCommit`. It must not send `merge: true` to an
  older core, because today's `remote()` refuses unknown keys with `runtime-input` (`repos.ts:188`). On OEP 1.0.66 the
  app keeps today's behaviour: fast-forward pull, `repo-diverged` and the non-fast-forward refusal. Those messages
  gain 「需要 OEP 1.0.67 才能合併他人的更新」, and the 「先取得更新再推送」 button is not shown. `oepCompatibility`
  stays `>=1.0.66`.

### 10.2 Worker (`chain.py`, a new `kbapp/mergejob.py`)

The merge reuses the page's existing chain runner (`runChain`, `ui/kb.js:317`) with `kind: 'merge'` and
`input: { op: 'run', kind: 'merge', mergeId }`. The processor is the KB's 預設處理方式 (`view.processor`,
`ui/kb.js:138-145`). Steps:

1. **`merge-rules`**: §4.2 for every non-card conflict, plus the keep-modified rule for card delete conflicts. One
   `repo.resolve` call with `by: rule`.
2. **`merge-cards`**, Gateway path: one `models.generate` per conflicted card. After each card:
   - run `check_card` against the Skill that §4.2 left in the merged tree and the raw paths of `in/merge/files.txt`;
   - call `repo.resolve` (`by: ai`, `detail: gateway`) if the card passed, otherwise record it as a fallback in the job
     output.

   The job stops near the existing per-job bounds (600 s and 512 calls; pipeline §6.3) and returns `next` with the
   remaining cards, as `run_generate` does (`kbapp/runner.py:185-271`). On `context-too-long` there is no splitting,
   because a card is the unit: that card falls back to manual with the reason.
3. **`merge-cards`**, helper path (Claude Code or Codex): the `prepare` step writes the prompt and one input folder per
   card (ancestor, mine, theirs, `SKILL.md`, `merge.md`) and returns `next.helpers` with **one helper run per card**,
   exactly like `prepare_helper` (`kbapp/runner.py:294-330`). The following `place` step checks and resolves as
   above.
4. The last job returns `{ open: [paths], fallback: [{ path, reason }] }` for the page.

Other worker changes:

- `merge-view` (for the preview panes) and `merge-fix` (overrides, §6) jobs;
- the index change for duplicate raw SHA-256 (§4.1);
- `KINDS` gains `merge` and `merge-fix` (§7).

Every job is cancellable with the page's 停止. There is no new count, size or time limit. Cost is one model call (or
one helper run) per conflicted card, and there are usually few.

### 10.3 Index

A merge moves HEAD, so the index is rebuilt automatically. This uses the Knowledge 1.0.7 change that rebuilds on
every HEAD change; today the page passes `reindex` after a pull (`ui/kb.js:1434-1442`). Agents keep answering from
the old index until the rebuild is written (pipeline §4, "Staleness").

### 10.4 Help text

The help page (`ui/help.js`) gains a section 「多人維護同一個知識庫」:

- the simple option first (§1);
- what 取得更新 does now, and what "conflict" means in plain words (two people changed the same card);
- the AI merge and the merge Skill, where to change it, and that AI results are applied at once and can be switched
  afterwards;
- 取消合併, and that the KB is untouched until 完成合併;
- why there is no 撤銷 for a merge.

The strings go in `payload/zh-TW.json` and `payload/en.json`.

## 11. Knowledge service: no change

Merges happen on clients, and the pushed merge commit has the service's head as a parent, so the push is a
fast-forward. The service needs no change. Checked against the code:

- **Secret scan.** The hook scans `rev-list --objects <new tips> --not --all` (`apps/kb-server/src/push-scan.ts:131-134`):
  the merge commit, the new trees and the blobs only this computer added. Theirs' objects are already on the service
  and are not scanned again. Commit messages are scanned like any object (`push-scan.ts:72-75`). The trailers of §7
  contain paths, short labels and member names only. A refusal is reported as today (`reason: secret`).
- **Size.** The existing bounds apply per push and are unchanged:
  - 95,000,000 bytes per request (`apps/kb-server/src/config.ts:9`, `forge.ts:53`);
  - 64 MiB per object (`config.ts:10`);
  - 50,000 objects and 256 MiB of new objects (`push-scan.ts:136-145`);
  - the scan's 45 s budget (`push-scan.ts:39`), which is an existing server bound and not new.

  A merge adds one commit and a few trees, so a merge push is no larger than pushing the local side alone.
- **History.** `retainCommits` keeps overwritten heads only for non-fast-forward updates (`receive.ts:12-27`); a merge
  push is a fast-forward. The pusher is still recorded (`receive.ts:31-50`).

## 12. Owner policies

| Policy | How it holds |
| --- | --- |
| No validation or refusal of user content | The merge Skill is used if it decodes; otherwise the default is used silently. Uploaded merge Skills are not checked. The card check that already applies to every card also applies to merged cards; a failure only falls back to the person's choice and refuses nothing. |
| No new approval gates | Clean, rule and AI merges are committed without approval. Overrides come afterwards. |
| No time limits | No timeout is added. Page Git calls keep none (`git.ts:220`). Model and helper calls use the existing paths. |
| Every wait can be cancelled | Fetch, the AI run and every job can be cancelled with 停止 or shutdown; 取消合併 always works; recovery finishes or keeps a merge after a crash. |

## 13. Tests

**Core** (`apps/adapter` unit and contract tests). The fixture is a bare repository as a fake service and two clones
(A, B) in temporary folders.

1. **Clean merge.** A and B change different cards. B's push is refused, B pulls with merge and gets `merged`. Check:
   two parents, `Kind: merge`, the `Maintainers-*` trailers, the working tree equal to the commit, `.index/`
   untouched, and the push accepted.
2. **Card conflict, each choice.** For `both-modified`: page `ours`, `theirs`, and worker `output` with `add`
   (兩者都保留), each giving the expected tree and `Resolved:` trailer. `modified-deleted` and `deleted-modified` are
   covered too.
3. **`kb.json` and `selection.json` conflicts.** Worker rule resolutions are committed as given, with trailer
   `by: rule`.
4. **Abort.** In every state, abort restores the record, removes the refs and the temporary index, and leaves HEAD and
   the files unchanged. A second abort also succeeds.
5. **Push rejected, then pull-merge, then push.** This runs against a local kb-server test instance with the real
   `pre-receive` scan, so the merge push passes the scan and the size checks.
6. **Crash mid-merge.** Kill the process after `merge.commit` is set and before the checkout, and also during the
   checkout. On the next `repo.list`, HEAD is the merge commit, the tree is clean and `merge` is cleared. A crash
   before `merge.commit` keeps the open merge.
7. **Commit while a merge is open.** An apply (Telegram-like) on a conflicted card reopens just that path at
   `mergeCommit`; an apply on another card keeps all resolutions.
8. **Criss-cross.** Two merge bases give a conflict, never a silent choice.
9. **Older caller.** `repo.remote pull` without `merge` still refuses `repo-diverged` (Knowledge 1.0.6 path).
10. **Cancel.** A fetch cancelled with the signal leaves no merge record.

**App** (`plugins/knowledge/tests`, fake core and fake model as in the existing app tests):

11. **AI merge with a fake model.** The merged card passes `check_card`, is resolved with `by: ai`, and the merge
    commits without any click.
12. **KB merge Skill override.** With `skill/merge.md` present, the prompt carries its text and not the default.
13. **Unparsable custom Skill.** Invalid UTF-8 or empty `skill/merge.md` silently uses the default, and the 設定 line
    shows 「預設」.
14. **Failed check falls back.** The fake model returns a card with a different id, or with no evidence. That card
    shows the three manual choices with the reason, and the others stay AI-merged.
15. **Cancel mid-way.** Stop after 2 of 5 cards: the 2 are resolved in core, 3 are open, and 「繼續 AI 合併」 finishes them.
    After that, 取消合併 leaves the KB unchanged.
16. **Rules.** `selection.json` set merge (an exclusion lifted on one side stays lifted), `kb.json` per field,
    `questions.json` per id, `.gitignore` union, Skill theirs-wins.
17. **Overrides after merge.** 改用我的 / 改用對方的 commit `Kind: merge-fix` with the right content; on a
    keep-modified card, 改用對方的 deletes it.
18. **Duplicate raw SHA-256 under two names.** The index rebuild succeeds, and citations resolve.
19. **Older core.** With `host.info().methods` lacking `repo.mergeCommit`, the page sends no `merge`, shows
    「需要 OEP 1.0.67」, and pull stays fast-forward only.
20. **Push flow on the page.** Refused push → 「先取得更新再推送」 → merged → pushed. With a fallback card, the page
    stops on the merge screen and pushes after 完成合併.

**Integration** (release gate for 1.0.67 with Knowledge 1.0.8): two OEP data folders on one test machine against a
local kb-server, using synthetic cards only. Run tests 1, 2, 5 and 11 end to end, plus a restart during an open merge.

## 14. Estimate (AI-agent time)

| Part | Hours |
| --- | --- |
| Core: file-level merge, record, recovery, `Maintainer` trailers, `indexFile` | 2.5 |
| Core: calls (`pull merge`, `resolve` ×2, `mergeStatus`, `mergeCommit`, `mergeAbort`), staging `merge`/`stageAt`, method list | 1.5 |
| Core tests 1–10 | 1.5 |
| App: rules, `merge-view`, `merge-fix`, index duplicate SHA-256, `KINDS` | 1.5 |
| App: AI merge chain (Gateway and helper), default merge Skill, `prompts/merge.md`, check fallback | 2.0 |
| App: page (merge screen, review lists, push flow, 設定 line, older core), help text | 2.5 |
| App tests 11–20 | 2.0 |
| Integration run and one review round with fixes | 2.0 |
| **Total** | **15.5** |

Without the AI merge (manual choices only) the total would be about 12 h. The AI merge adds about 3.5 h.

## 15. Open questions for the owner (each with a recommendation)

1. **Member names in the KB's history.** Should core write the service member name into commits (`Maintainer:`
   trailers) so the merge can name both sides? *Recommended: yes.* Only members of that KB can read its history, and
   the service already records who pushed. The alternative is anonymous merges ("this computer" / "the service").
2. **「回到合併前」.** *Recommended: no button in 1.0.8* (§7). Per-card overrides cover the need, and a Git merge revert
   makes later pulls silently skip the other side's changes. Revisit if field use shows a need.
3. **Theirs wins for non-card conflicts** (Skill, `kb.json` title/about, questions, unknown files). *Recommended: yes*,
   with 改用我的 afterwards (§4.2). The alternative, "mine wins", would push one person's settings over everyone
   else's on the next push.
4. **Helper route granularity.** One Claude Code / Codex run per conflicted card. *Recommended: yes for 1.0.8.* It is
   the simplest, shows per-card progress and makes cancel precise. Batching several cards per run is a later
   optimisation if conflicts turn out to be numerous.
5. **Automatic pull-merge on 跑完自動推送.** *Recommended: yes* (§8), stopping only for cards left to the person. This is
   consistent with "no approval for AI merges".
