# Knowledge: several maintainers of one knowledge base (design)

Status: design, revision 4, approved by the Gemini re-check (2026-12-18).
- Revision 2 records the owner's answers (§15) and resolves the Gemini review of `dbf0f60` (list in DECISIONS
  2026-12-18 「Knowledge multi-maintainer design, revision 2」).
- Revision 3 resolves the re-check of `0edbaba` (DECISIONS 「… revision 3」).
- Revision 4 resolves the re-check of `7ea5e72` (DECISIONS 「… revision 4」). Docs only; no product code. Core ships in **OEP 1.0.67**, the app side in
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

- **Merge bases.** Core runs `git merge-base --all O T` and keeps the list as `base: string[]` everywhere (record,
  view, `lastMerge`).
  - **One base:** the usual case.
  - **Several bases** (a criss-cross after several people merged): a side counts as "unchanged" only if it equals
    the path in **every** base. This can produce an extra conflict but never picks the wrong version silently. The
    **display base** is `git merge-base O T` (Git's single best base); it is what the panes and the AI see as the
    ancestor.
  - **No base** (unrelated histories, for example two KBs that were each created locally and then pointed at the same
    service KB): every path present on both sides with different content is `both-added`, and `in/merge/base/` is
    not staged.
  - **Rules (§4.2) when the bases disagree on a path:** the set merges (`selection.json`, `questions.json`) use an
    empty base, so nothing is dropped; every other rule takes theirs.
  - **How the worker knows.** Core sets `basesDiffer: true` on a conflict entry, in the record (§5.1), the view (§9.4)
    and `in/merge.json`, when there are two or more bases and they differ at that path, in mode or blob or because the
    path is present in only some of them. Only the display base is staged, so `merge-rules` checks the flag before it
    reads `in/merge/base/<path>`. The AI merge still gets the display base as the ancestor, and the prompt says that it
    is approximate when the flag is set.
- **No rename detection.** Card ids are file names, so a rename is a delete plus an add.
- **Commands** (all through `AppRepositories.run`, `apps/adapter/src/plugins/repositories.ts`, which already pins
  `--work-tree` and the git dir):
  - before anything else, the stale-lock clean-up of §5.4 (a new merge index always starts empty);
  - `diff --raw -z --no-renames B O` and `diff --raw -z --no-renames B T` list the changed paths;
  - `read-tree O` into a temporary index `.git/oep-merge.index`;
  - `update-index -z --index-info` applies the theirs-only changes and the resolutions (§5). An addition or change is
    `<mode> <blob>\t<path>`; a deletion is `0 0000000000000000000000000000000000000000\t<path>`;
  - **`.index/` is dropped**: every `.index/…` entry from either side is removed from the temporary index, so a
    `.index/` pushed by some tool outside OEP is never tracked and never collides with the local, untracked one;
  - `write-tree`;
  - `commit-tree <tree> -p O -p T`, with the message on standard input (the existing `input` option of `run`);
  - `reset -q --keep <merge commit>` moves HEAD and updates the changed files in one step. The tree was checked clean
    before the merge started; `.index/` is untracked and stays. If the reset fails, §5.4 "Failed checkout" applies.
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
  is lost. The person can switch afterwards (§6) to the side that deleted it:
  - for `modified-deleted` (theirs deleted it), 改用對方的 deletes the card;
  - for `deleted-modified` (I deleted it), 改用我的 deletes the card.
- **兩者都保留 (manual only).** It is sensible for `both-added`, where two people made different cards that the
  Skill happened to give the same id. For `both-modified` it creates near-duplicates, so the page says so.
  Mechanics:
  - theirs keeps the id;
  - mine gets the first free id `<id>-2`, `<id>-3`, … across ours, theirs and the merged tree. Ids are at most 80
    characters (`valid_id`, `card.py:32-33`), so the stem is cut first to leave room for the suffix, with any
    trailing `-` removed so that the id pattern still holds;
  - the worker rewrites the header `id:` line directly, so that `check_card`'s file-name rule (`card.py:402`) holds.
    It does **not** run `check_card` on the renamed card: that card was mine and already accepted, and checking it
    against a Skill that theirs may have changed could refuse a card the person asked to keep;
  - relations of other cards that point to the old id keep pointing at theirs;
  - `selection.json` exclusions of the old id stay with theirs.
- **Raw files.** A raw file never conflicts in practice. The same SHA-256 under two different names (A imported
  `x.pdf`, B imported the same bytes as `y.pdf`) gives two paths with the same content and **no conflict**. Git stores
  that blob once.
  - *Corrected in revision 2:* the index build does **not** fail. `raw_inventory` keeps one entry per SHA-256
    (`setdefault`, `kbapp/place.py:90`), and card citations are resolved by SHA-256 (`kbapp/index.py:119-123`), so
    `raw.sha256 UNIQUE` (`index.py:36`) holds.
  - The real gap is the dropped alias. A card header written on the other computer names its own `path`, and
    `oep_kb_read_raw { path }` looks only in `raw` (`kbapp/tools.py:252`), so it answers `raw-not-found` for that
    path. Knowledge 1.0.8 adds an index table `raw_alias (path TEXT PRIMARY KEY, sha256 TEXT NOT NULL) STRICT`
    holding every raw path. It is additive, and the index stays rebuildable. `read_raw` by path falls back to
    `raw_alias` and answers with the canonical row.
  - A true path collision with different content needs equal 48-bit prefixes and equal stems. It is handled like any
    other non-card file: theirs wins, and 改用我的 is available afterwards.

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
person who pulled is the one looking at the result and can switch back in one click. The owner confirmed this on
2026-12-18 (§15 question 3). When the merge bases disagree on a path, the rules of §3.1 apply.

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
  merge: { id, started, base: [ids], displayBase: id | null, ours, theirs,
           conflicts: [{ path, kind, base?, ours?, theirs?, basesDiffer? }], // blob ids; absent side omitted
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
- **Fetch, push and helper waits: a core fix in 1.0.67.** *Corrected in revision 2:* today the page's 停止 cannot
  abort these calls.
  - `repo.remote` gets no request signal at all. The HTTP route wires the connection close only for `helpers.run`,
    `repo.service`, `repo.serviceList` and the BI calls (`apps/adapter/src/plugins/http.ts:249-262`; its comment says a
    clone, push or pull "runs to its end").
  - The frame forwards every call with the frame's unmount signal only (`apps/web/src/app-frame.js:379`).
  - The page's `pull()` and `pushNow()` (`ui/kb.js:1337-1338`, `:1371-1372`) and the chain's `helpers.run`
    (`ui/runs.js:67`) pass no signal.

  That already breaks the owner's "every wait can be cancelled" policy, so the fix is part of this work (§9.6). Merging
  and committing are local Git calls that take the same signal.

### 5.4 Crash and shutdown recovery

**Recovery runs only under the repository's lock.** `AppRepositories.list` calls `view()` for every record without
`serialize()` (`repositories.ts:213-241`), and that must stay lock-free.

- **Normal path.** `view()` and `list()` only read. When a record has `merge.commit` set, `view()` reports the merge
  as `finishing` and starts the recovery through `this.serialize(plugin, id, …)`. Every serialized change of that
  repository (apply, revert, discard, remote, the merge calls) also runs it first, inside its own lock.
- **Recovery steps:**
  - **`merge.commit` not set.** Nothing changed in the KB. The page sees `merge` in `repo.list` and shows the merge
    screen again.
  - **`merge.commit` set, HEAD equals `merge.commit`.** The merge finished. Core moves `merge` to `lastMerge` and
    clears it.
  - **`merge.commit` set, HEAD equals `merge.ours`.** The crash came before or during the final checkout. Core
    finishes it with `reset -q --hard <merge.commit>` (keeping `.index/`) and clears `merge`. This is safe because the
    tree was checked clean right before the commit was built. A hand edit made in the folder after the crash would be
    overwritten; the folder is for looking only (pipeline §3.3).
  - **`merge.commit` set, HEAD is neither.** Something else moved HEAD, which cannot happen through OEP. Core clears
    `merge.commit`, keeps the open merge, and leaves the folder alone. The next `mergeCommit` recomputes (§5.2).
- **Failed checkout** (for example a file locked on Windows). `mergeCommit` sets `merge.commit`, and then
  `reset --keep` throws while HEAD is still not `merge.commit`. In that case `mergeCommit`, still inside its lock:
  1. runs `reset -q --hard <merge.ours>`, keeping `.index/`;
  2. clears `merge.commit`, keeping the open merge and its resolutions;
  3. returns `repo-failed`.

  Recovery therefore never finalizes a merge whose checkout failed. If step 1 fails too, `merge.commit` is cleared
  anyway, and the dirty tree is reported by the next change as `repo-dirty`, with 捨棄資料夾中的手動修改 (pipeline
  §3.3).
- **Stale locks.** `GitRunner.clearCheckoutLocks` acts only for the source service's checkouts
  (`apps/adapter/src/knowledge-git/git.ts:162-170`), not for `AppRepositories`. Recovery, `mergeAbort` and the start of
  every merge build therefore remove:
  - `.git/index.lock`;
  - `.git/oep-merge.index` and `.git/oep-merge.index.lock`;
  - `*.lock` under `.git/refs/`.

  This uses the existing `removeGitLocks` (`git.ts:60-70`), exported for this purpose. It runs only inside the
  repository's lock, so no live Git of OEP holds them.

## 6. After the merge: review without a gate

- After `repo.mergeCommit`, the page shows 「已合併他人的更新」 with three lists:
  - **AI 合併的卡片**: each with a four-pane view (共同版本 / 我的 / 對方的 / 合併結果) and three buttons: 改用我的,
    改用對方的, and 改為兩者都保留 (the §4.1 rename, as a `merge-fix` commit). A card that the worker flagged
    「可能有遺漏內容」 (see below) is listed first, with its view already open;
  - **依規則處理**: `kb.json`, `selection.json`, Skill and question-set results, each with 改用我的 / 改用對方的 where it
    applies;
  - **你選擇的**: the manual choices.
- **An override is an ordinary new commit.** A worker job stages that side's file from the merge commit's parent (§9.3
  `stageAt`), writes it, and commits it with `repo.apply` as `Kind: merge-fix`. 改用對方的 on a `modified-deleted`
  card removes the card.
- **「可能有遺漏內容」 is a hint, not a gate.** The worker sets it when:
  - the merged card drops a raw SHA-256 that ours or theirs cited; or
  - its body is under 70 % of the longer input body, measured in characters after the header.

  The card is still applied. The flag only orders the list and opens the view, and it is stored with the resolution
  as `detail` (`ai gateway; may-drop`).
- Nothing waits for this review: the merge is already committed and the index is rebuilt (§10.3).
- The lists come from core's record `lastMerge` (§9.4), so they survive restarts and later commits. They stay until
  the next merge.

## 7. Undo and history

- **撤銷上一次 stays import-only** (pipeline §3.3, `repositories.ts:431-456`). A merge commit is `Kind: merge`.
  `repo.mergeCommit` writes the record without `undoable`, so undo is unavailable directly after a merge, as after a
  pull today. An import made after the merge is undoable as usual. The page's existing 「無法撤銷」 note gets the text
  「上一次變更是合併他人的更新，無法用撤銷上一次還原。」 `undoBlocked`, `lastLine` and `editionChange`
  (`ui/kb.js:794-839`) gain cases for `merge` (「已合併他人的更新」) and `merge-fix` (「已改用另一方的版本」); neither is
  undoable. `undoBlocked` (`ui/kb.js:794-807`) gets an explicit case for each, with its own reason:
  - `merge`: 「上一次變更是合併他人的更新，無法用撤銷上一次還原。」
  - `merge-fix`: 「上一次變更是合併後改用另一方的版本，無法用撤銷上一次還原；可在合併清單中再改回。」

  Neither case falls through to the generic `undo.notLatest`.
- **Kinds.** The app's `KINDS` (`plugins/knowledge/payload/kbapp/commit.py:13`) gains `merge` and `merge-fix`.
- **No 「回到合併前」 button in 1.0.8** (owner, 2026-12-18; §15 question 2):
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
  - core appends `Maintainer: <member>` to commits it makes on a repository **that has a service remote** (`apply`,
    `revert`, merge), with `git interpret-trailers` on the message before the commit;
  - **lookup:** `AppRepositories` has no service connection, so the runtime passes it an optional resolver
    `maintainer(record) => string | undefined`. That resolver returns the connection's `username` only when a
    connection exists **and** its `serviceId` equals `record.remote.serviceId`
    (`ServiceConnection.current()`, as `repos.ts:102` reads it). In every other case (no remote, signed out,
    disconnected, another service, or a lookup that throws) it returns nothing, and the commit is made without the
    trailer. A missing name never fails or delays a commit, including the unattended Telegram intake commits;
  - the merge commit lists the distinct `Maintainer` values of each side as `Maintainers-Ours` and
    `Maintainers-Theirs`. The commits of a side are `git log O --not <every merge base>`, and the same for T. With no
    base, they are all commits of O and all commits of T. **「未記錄」** is shown (and written as `unrecorded`) in a list when at least one commit of
    that side carries no `Maintainer` trailer. That covers commits from before 1.0.67 and commits made while
    disconnected. A side whose commits all lack it shows only 「未記錄」;
  - the author stays the app identity, so nothing that reads authors today changes.

  The service already records who pushed (`apps/kb-server/src/receive.ts:32`, `GITEA_PUSHER_NAME`); this puts the same
  name into the KB's own history (owner, 2026-12-18; §15 question 1).

## 8. Push

- **The refused push.** When a push is refused as non-fast-forward (`service-refused`, `reason: non-fast-forward`,
  `repos.ts:33`), the error line under 推送 today offers 取得更新 (`plugins/knowledge/payload/ui/errors.js:86`,
  `ui/kb.js:1359-1366`). In 1.0.8 the button becomes **「先取得更新再推送」**, which runs §9.1 pull with merge and then:
  - **merged with no conflicts, or only rule and AI resolutions that passed the check:** commit, then push at once;
  - **conflicts left for the person:** stop on the merge screen. After 完成合併, the page pushes, because the person
    asked for a push.
- **A race.** If the push is refused again because someone pushed in between, the page repeats pull-merge-push, but
  only while the pull actually **advanced** (`state` is `fast-forward` or `merged`). A pull that returns `current` or
  `ahead` while the push is still refused stops the loop and shows the refusal, because repeating it would change
  nothing. Every advancing round triggers the index rebuild (§10.3) before the next push. There is no retry count and
  no time limit: each round is visible as progress, and 停止 ends it (§9.6).
- **跑完自動推送 / 全部自動執行** (`pushAfterRun`, `ui/kb.js:1322`): a non-fast-forward refusal runs the same
  pull-merge-push without asking. It stops on the merge screen only if a card is left for the person (owner,
  2026-12-18; §15 question 5).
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

The two forms are told apart by the caller, as `repo.apply` (worker) and `repo.revert` (page) are today:

- The worker form is handled in the job branch of the runtime's method switch (`if (job)`, beside `repo.apply` at
  `runtime.ts:1507`).
- The page form is handled in the page branch (beside `repo.revert` at `runtime.ts:1569`).
- Each side refuses the other's shape with `runtime-input`. A worker call from a job without `job.merge` is
  `runtime-forbidden`.

- **Page form:** `{ id, mergeId, path, choice: 'ours' | 'theirs' }`. Recorded as `by: person`. Choosing a side where
  the path is absent deletes it. Returns the merge view.
- **Worker form:** `{ mergeId, items: [{ path, by: 'rule' | 'ai', detail? }], add?: [path] }`. This is only for a job
  started with `repo: { id, stage, merge: { id: mergeId, paths? } }` (§9.3). `runtime.ts` stores that as `job.merge` beside `job.repo`
  (`runtime.ts:466`). Each item's content is the job's `out/repo/<path>`; a missing file means
  "delete". `add` lists extra new paths from `out/repo/` (the renamed card of 兩者都保留). An added path that exists in
  ours, theirs or the merged tree is refused with `runtime-input`, so nothing is overwritten silently. Core writes the
  blobs (`hash-object -w`), updates `refs/oep/merge/keep` and stores the resolutions. A resolution may replace an
  earlier one, so 改選 works before the commit.
- Both forms refuse a `mergeId` that is not the open merge with `repo-changed` (the page reloads).

### 9.3 Staging for merge jobs

`jobs.start { repo: { id, stage, merge: { id: mergeId, paths? } } }` stages, read-only:

- `in/merge/base/<path>`, `in/merge/ours/<path>` and `in/merge/theirs/<path>` for the conflicted paths. With
  `paths`, only those paths are staged: a list of paths or folder prefixes such as `["cards/", "kb.json"]`, or one card
  for `merge-view`. `base/` is left out when the merge has no base (§3.1). The base is the display base.
- `in/merge/tree/kb.json` and `in/merge/tree/skill/…`: these files **as they are in the provisional merged tree**
  (theirs-only changes applied, plus the rule resolutions already recorded).
  - *Revision 2:* `in/repo/` stages ours, so without this a `kb.json`, `skill/SKILL.md` or `skill/merge.md` changed
    only on theirs would make `merge-cards` use the wrong Skill.
  - The app's merge chain runs `merge-rules` first, so `merge-cards` sees the Skill files that will be committed.
- `in/merge/raw-sha256.json`: `{ "<raw path>": "<64 hex>" }` for every `raw/` path of the provisional tree.
  - `check_card` needs full SHA-256 values (`kbapp/card.py:26`, `:208`), and raw names carry only a prefix of 12 or
    more hex characters (`kbapp/rawname.py:1-6`).
  - Core never opens the app's index (pipeline §4), so it cannot reuse the app's raw cache (`kbapp/place.py:60-75`).
    Instead it keeps its own map from Git blob id to SHA-256 in `repos/<id>.raw-sha256.json`, next to the record. A
    blob id fixes the bytes, so an entry never goes stale.
  - Core hashes only the blobs missing from that map, by streaming `git cat-file blob <id>` through SHA-256: on the
    first merge of a KB that is every raw blob, and afterwards only the new ones, mostly theirs. No raw bytes are
    copied into the job folder.
  - **Streaming.** `GitRunner.run` buffers all of stdout up to its 96 MiB `outputLimit` (`git.ts:19`, `:207-218`), so
    it cannot hash large raw files. A new `GitRunner.hashBlob(gitDir, blobId, signal)` pipes `git cat-file blob <id>`
    stdout straight into `createHash('sha256')`. It holds no buffer and has no size limit, and it uses the same
    environment, isolation and cancellation as `run`.
  - **Atomic map.** Staging runs in the job, outside `serialize`, so `repos/<id>.raw-sha256.json` is written with a
    temporary file and a rename (as `writeRecord` does). Two stagings at once may each write their own map. The last
    one wins, and a lost entry only costs one more hash later, because the map is a cache.
  - Hashing is a cost, not a limit, and it is cancelled with `job.signal` (§9.6 step 3). The map is deleted with the
    repository.
- `in/merge.json`, the merge view.

The job may call the worker form of `repo.resolve`.

`jobs.start { repo: { id, stage, stageAt: [{ commit, paths }] } }` stages `in/at/<commit>/<path>`. `commit` must be
reachable from HEAD. It is used for the four-pane view and the overrides after a merge (§6). Every path goes through
the existing `repositoryPath` and `.git` checks (pipeline §6.2.1).

### 9.4 Status, commit, abort, records

- **`repo.mergeStatus { id }`** returns `{ merge: view | null, lastMerge: summary | null }`.
  - The view is `{ id, started, finishing?: boolean, ours, theirs, conflicts: [{ path, kind, basesDiffer?,
    resolution: null | { choice, by, detail? } }],
    counts: { theirs, ours, conflicts, open }, maintainers: { ours: [..], theirs: [..] } }`.
  - The view also carries `base: string[]` and `displayBase: string | null`, as in the record (§5.1).
  - `lastMerge` is `{ commit, parents: [ours, theirs], base: string[], displayBase: string | null, resolutions:
    [{ path, kind, choice, by, detail? }] }`,
    kept in the record after a commit and replaced by the next one.
- **`repo.list`** entries gain `merge: { id, open, finishing? } | null`, so the list screen can show 「合併中」.
  - `finishing: true` means that `merge.commit` is set and the recovery of §5.4 has been started.
  - Opening such a KB calls `repo.mergeStatus`. That call runs under the repository lock, so it answers only after the
    recovery, with `merge: null` and the new `lastMerge`, or with the restored open merge.
- **`repo.mergeCommit { id, mergeId }`**:
  - recomputes the merge against the current HEAD, reusing the matching resolutions (§5.2);
  - if any path is still open, returns `{ state: 'conflicts', merge }` instead of committing (not an error: the page
    just shows the list);
  - otherwise builds the commit (§3.1, message in §7), sets `merge.commit`, checks it out, moves `merge` to
    `lastMerge`, drops `undoable`, copies `title`/`about`, and returns `{ state: 'merged', head }`. A failed
    checkout restores ours and keeps the open merge (§5.4 "Failed checkout").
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
- `apps/adapter/src/knowledge-git/git.ts`: export `removeGitLocks` (§5.4), and add the streaming `hashBlob` (§9.3).
- `AppRepositories`: the constructor takes the optional `maintainer` resolver (§7). The runtime builds it from the
  service connection that `repos.ts` already holds.
- Pipeline §3.5 and §6.2 point here.

### 9.6 Per-call cancellation (core fix, OEP 1.0.67)

This applies to every long page call, not only to merges.

1. **Bridge** (`apps/app-sdk/lib/app-bridge.js`, its template copy, and the app's copy
   `plugins/knowledge/payload/ui/app-bridge.js`). Today the page client's `call(method, params)` has no cancel. It gains an optional
   `{ signal }`; when the signal aborts, the client posts `{ cancel: <call id> }` on the port. This is an additive
   message under the same bridge MAJOR; an older host ignores it.
2. **Frame host** (`apps/web/src/app-frame.js:379`, `app-bridge-host.js`). Each forwarded call gets its own
   `AbortController`, combined with the unmount signal, and `api.call(method, params, signal)` gets that combined
   signal. A `cancel` message aborts that call's controller, which closes its HTTP request.
3. **HTTP route** (`apps/adapter/src/plugins/http.ts:249-262`). `repo.remote`, `repo.clone` and `repo.mergeCommit`
   join the list that passes `client.signal` (the response `close` handler) to `runtime.call`. `helpers.run` is already
   on that list, so step 2 is all it needs.
   - **`jobs.start` is not on the list.** It answers at once (`runtime.ts:1544`), and staging, including the merge
     staging and the raw blob hashing of §9.3, runs afterwards inside the job under `job.signal` (`runtime.ts:506`).
     The page cancels staging the way it cancels any job: the chain's signal triggers `jobs.cancel`
     (`ui/core.js:108-113`), which aborts `job.signal`.
   - The route's comment that a clone, push or pull "runs to its end" is replaced: closing the page or pressing 停止
     ends them.
   - Disabling the app, uninstalling it and shutting down still end them through `grant.stop`, as today
     (`runtime.ts:1578`).
4. **What a cancelled call leaves.** A fetch or push leaves the KB unchanged; Git's own lock clean-up applies. A
   pull-merge stops before `merge.commit` is set, or completes its commit step under the lock, so the KB is never
   half-merged. A `helpers.run` stops the helper through the existing `cancelled` failure.
5. **Page wiring.**
   - **`ui/core.js`.** Today `call(method, params = {})` passes no options to `oep.call` (`ui/core.js:62-65`).
     `asCoreError` (`:21-28`) also turns an `AbortError` into `CoreError('20')`, because it reads `DOMException.code`.
     The fix has three parts:
     - the call becomes `call(method, params = {}, options)`, which forwards `options` (with `signal`) to `oep.call`;
     - `asCoreError` maps an error whose `name` is `AbortError` to `CoreError('cancelled')`, before reading any code;
     - one helper `isCancel(error)` = `error?.name === 'AbortError' || error?.code === 'cancelled'` is used everywhere:
       by `stageWork` (`ui/kb.js:305`, which today checks only `name`) and by `runs.js`.
   - **Callers.** `pull()` and `pushNow()` pass the `stageWork` signal (`ui/kb.js:1337`, `:1371`). `runs.js` passes its
     `signal` to `helpers.run` (`ui/runs.js:67`). An `optional` helper task (§10.2) treats `isCancel` as a cancel of
     the whole run and never as a per-card `helperFailed`.
   - **Merge staging.** `runs.js` propagates `repo.merge` (`{ id, paths? }`, the §9.3 shape) to every chained step's
     `repo` (`ui/runs.js:70`), as it does `id` and `stage`. A step's `next.merge` may narrow `paths`.

## 10. App (Knowledge 1.0.8)

### 10.1 Page

- **推送 tab** (`pushPanel`, `ui/kb.js:1302`): 取得更新 calls `repo.remote { …, merge: true }`; the refused push offers
  「先取得更新再推送」 (§8).
- **Merge screen.** It opens when `state: 'conflicts'` comes back, or when `repo.list` shows `merge`:
  1. 「正在合併他人的更新」 with counts (from the service, from this computer, conflicts) and the maintainers.
  2. Rule-based paths are resolved at once by the first chain step (§10.2). Their rows show 「依規則處理」.
  3. The AI merge runs for every card conflict, with a progress line 「AI 合併卡片 3 / 12（Gateway）」 and 停止.
  4. Cards that fell back show the title (from the card header; else the id), 我的 vs 對方的, a side-by-side preview
     (the `merge-view` worker job reads `in/merge/…`, §10.2), and 保留我的 / 保留對方的 / 兩者都保留. Bulk actions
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
`ui/kb.js:138-145`).

**Merge staging from the first step.** `run()` takes `merge` on entry (`ui/runs.js:40-42`, beside `kb` and `stage`)
and puts `repo.merge = { id: mergeId }` into the first spec, so step 1 (`merge-rules`) already runs with `job.merge`.
A step's `next.merge` may carry `paths` only; `runs.js` fills in `id` from the run's `merge`. In this section,
`merge: { paths: … }` is written in that short form.

**The open merge is checked by `mergeId`, not by HEAD.**
- Other chains check `expectedHead` (`ui/kb.js:321`, `kbapp/chain.py:157-158`). A `kind: 'merge'` chain does not, and
  its jobs commit nothing.
- HEAD may move while it runs, for example through Telegram commits (§5.2). Those commits are expected, and core
  recomputes at `repo.mergeCommit`.
- What the chain does check is that the merge is still the open one: `in/merge.json` `id` must equal
  `input.mergeId`, and the worker form of `repo.resolve` refuses any other id with `repo-changed` (§9.2). A mismatch
  ends the chain with that code, and the page reloads the merge.

Steps:

1. **`merge-rules`**: §4.2 for every non-card conflict, plus the keep-modified rule for card delete conflicts. One
   `repo.resolve` call with `by: rule`.
2. **`merge-cards`**, Gateway path: one `models.generate` per conflicted card. The job is staged with
   `merge: { paths: ["cards/"] }` plus `in/merge/tree/` (§9.3). For each card:
   - **Output handling:**
     - strip a surrounding fenced code block (```markdown, ```md or ```), as `parse_cards` does
       (`kbapp/runner.py:68-70`);
     - **`finish: "length"`**: the output is truncated, so it is never checked. The card falls back to manual with the
       reason;
     - **`context-too-long`**: there is no splitting, because a card is the unit. That card falls back too.
   - **Checking:** run `check_card` against the Skill from `in/merge/tree/skill/SKILL.md` and the full SHA-256 values
     of `in/merge/raw-sha256.json`.
   - **Rendering:** a passing card is re-rendered with `origin` kept: `import` if either side's card was `import`,
     else ours' origin.
   - **Resolving:** call `repo.resolve` (`by: ai`, `detail: gateway`, plus `; may-drop` when §6 flags it) **at once**,
     so a cancel keeps it. A failing card is recorded as a fallback in the job output.
   - **`model-unavailable` or `call-budget`** (the Gateway is down, or the job's call budget is used up) do **not**
     drop the remaining cards to manual.
     - **The chain ends.** The job returns
       `{ summary: { kind: 'merge', open, fallback, paused: { code, params } } }` (the shape of step 4). It does not
       return a `next`, because `runs.js` runs any `next` it gets (`ui/runs.js:53-55`).
     - **The page** shows 「AI 合併暫停：<原因>」, with the reason from `describe(paused)` (`ui/errors.js`), and
       「繼續 AI 合併」.
     - **Fallbacks accumulate.** The page keeps the `fallback` entries (`{ path, reason }`) in memory per `mergeId`
       and adds each round's entries to them, by path, instead of replacing them. So the manual list after several
       resumes still shows every fallback and its reason.
     - **「繼續 AI 合併」** starts a new merge chain with `input.skip` set to all accumulated fallback paths, so cards
       that already fell back are not run again. Resolved cards are skipped anyway, because they are no longer open in core.
     - `call-budget` is normally avoided earlier: before each card the job checks
       `host.budget.near(calls=2, seconds=…)` (`kbapp/host.py:42-44`, as `convertjob.py:99` does) and chains to a
       fresh job with `next`.
   - The job stops near the existing per-job bounds (600 s and 512 calls; pipeline §6.3) and returns `next` with the
     remaining cards, as `run_generate` does (`kbapp/runner.py:185-271`).
3. **`merge-cards`**, helper path (Claude Code or Codex): **one card per round trip**, so nothing finished is lost.
   *Revision 2:* the chain runner runs every helper task of one `next` and only then the following step
   (`ui/runs.js:60-69`), so one `prepare` for all cards would lose cards 1…n−1 on a cancel or a single failure.
   - **`merge-prepare-one`** writes the prompt and the inputs for the next open card (ancestor, mine, theirs,
     `SKILL.md`, `merge.md`) and returns `next.helpers` with exactly one task and `input.step: 'merge-place-one'`.
     This reuses `prepare_helper`'s staged-input shape (`kbapp/runner.py:294-330`).
   - **`merge-place-one`** finds that helper's output and checks it exactly as on the Gateway path. It resolves the
     card at once (`by: ai`, `detail: claude-code` or `codex`), or records the fallback, and returns `next` to
     `merge-prepare-one` for the following card.
   - A failed helper run (`helper-failed`) is a fallback for that card only, and the chain moves on. Today any
     `helpers.run` error ends the whole run (`ui/runs.js:67`). The task therefore carries `optional: true`: `runs.js`
     catches a helper error for such a task, unless `isCancel` (§9.6), and passes
     `helperFailed: { code, params }` in the next step's input instead.
     - `params` is the error's `{ helper, failure, reason? }`. `runtime.ts:1367-1368` makes every failure other than
       `missing` and `signed-out` into `helper-failed`, so the distinction lives only there.
     - 停止 between or during runs keeps every card already resolved.
   - **Helper not usable: pause, don't fall back.** These mean that no card can succeed:
     - `helper-missing` and `helper-signed-out` (`runtime.ts:1365-1368`);
     - `helper-failed` with `params.failure === 'unavailable'`.

     In those cases `merge-place-one` ends the chain with the paused summary of the Gateway path,
     `paused: { code, params }`, carrying the helper's code and params unchanged. The page passes `paused` to
     `describe()` (`ui/errors.js`), which needs the helper name and reason, and shows the helper's fix (安裝 / 登入, as
     `helper.notReady` does) next to 「繼續 AI 合併」. Every other `helper-failed` (`failure` `failed`, `timeout`,
     `output-missing`, …) is a fallback for that card only.
   - **Keeping staging to one card.** `runs.js` accumulates outputs across steps (`ui/runs.js:58-68`), and the chain
     stages every listed output (`kbapp/chain.py:105-118`).
     `runs.js` replaces the list when `next.outputs` is given and then appends the finished job's own output (`:58-59`).
     - **`merge-place-one`** returns `next.outputs: []`, so only its own output (its state: the remaining cards, the
       fallbacks and `skip`) is passed on.
     - **`merge-prepare-one`** returns `next.outputs: [<the place output it was staged with>]`, read from
       `in/staging.json`. Its own prompt output is appended, and then the one helper output.

     So each `merge-place-one` stages at most three handles: the previous state, the prompt and exactly one helper
     output. The staging never grows with the number of cards.
4. The last job returns
   `{ summary: { kind: 'merge', open: [paths], fallback: [{ path, reason }], paused?: { code, params } } }` for the
   page. For the Gateway path, `params` is `{}`, or the model error's params.

Other worker changes:

- **`merge-view`** (the preview panes), staged with `merge: { paths: [<one card>] }` or `stageAt` for one card.
  - Its result must fit the 192 KiB result frame (`kbapp/dispatch.py:37`) inside the 256 KiB bridge frame. Each pane
    is therefore cut the way `fit_card` cuts a card (`kbapp/pageops.py:146`), with the budget split across the
    panes, and a cut pane says 「已截斷」.
  - The whole file stays available through 開啟檔案 (`nav.open repo-file`) once committed.
- **`merge-fix`** (the overrides of §6), including 改為兩者都保留;
- the `raw_alias` index table and the `read_raw` path fallback (§4.1);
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
| Every wait can be cancelled | §9.6 adds per-call cancellation, so fetch, push, clone and helper runs stop on 停止 (today they do not). The AI run and every job stop on 停止 or shutdown, keeping finished cards. 取消合併 always works. Recovery finishes or keeps a merge after a crash, under the repository's lock. |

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
10a. **Failed checkout.** `reset --keep` is made to fail (a test hook that throws, or a file held open on Windows).
     Check: HEAD is ours, the tree is clean, `merge.commit` is cleared, the resolutions are kept and `repo-failed` is
     returned. The next `repo.list` does **not** finalize the merge.
10b. **Recovery under the lock.** A `repo.list` running at the same time as an `apply` never runs a reset outside
     `serialize`; a `list` with no `merge.commit` takes no lock.
10c. **Stale locks.** Leftover `.git/index.lock`, `oep-merge.index(.lock)` and `refs/**/*.lock` are removed by
     recovery, `mergeAbort` and a new merge build.
10d. **Merge bases.** With no base, all common paths are `both-added` and `in/merge/base/` is absent. With two bases,
     the display base is `merge-base O T`, and a rule path whose bases disagree takes theirs, or an empty base for the
     set merges.
10e. **`.index/` on the service.** A theirs commit that tracks `.index/…` merges without tracking it and without
     breaking the checkout.
10f. **Staging.** `in/merge/tree/` holds theirs' `skill/SKILL.md` when only theirs changed it.
     `in/merge/raw-sha256.json` has full SHA-256 values. A second merge hashes only new blobs.
10g. **Maintainer resolver.** It returns nothing when disconnected, signed in to another `serviceId`, or when it
     throws. Commits still succeed without the trailer, and the merge lists 「未記錄」.
10h. **Per-call cancellation (§9.6).** A bridge `cancel` aborts `repo.remote` push and pull and `helpers.run` through
     the HTTP close. An older host ignores the message. `jobs.cancel` during merge staging stops the hashing, and no
     job runs.
10i. **`basesDiffer`.** In a criss-cross where the bases differ at `selection.json`, the flag is set in the record,
     the view and `in/merge.json`, and is absent at a path where the bases agree.
10j. **Streaming hash.** A raw blob larger than 96 MiB hashes correctly through `hashBlob`. The map file is written
     whole even when two stagings run at once.
10k. **Maintainer ranges.** With two bases, a commit reachable from one base is not counted. With no base, every
     commit of each side is counted.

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
    stops on the merge screen and pushes after 完成合併. A pull that returns `current` while the push is still refused
    ends the loop. Each advancing round reindexes.
21. **Gateway details.** A fenced answer is unwrapped and passes. `finish: length` falls back without a check.
    `model-unavailable` pauses with 「繼續 AI 合併」 and keeps the remaining cards open. `origin` is kept.
22. **Helper route, one card per round trip.** A cancel after card 2 of 4 keeps cards 1 and 2 resolved. A failed
    helper run on card 3 falls back for card 3 only, and card 4 still runs.
23. **「可能有遺漏內容」.** A merged card that drops a cited SHA-256, or shrinks under 70 %, is applied, flagged, listed
    first and opened.
24. **`merge-view` size.** Four large panes fit the 192 KiB result with 「已截斷」.
25. **Alias read.** `oep_kb_read_raw { path }` with the dropped alias of a duplicate SHA-256 answers with the
    canonical file.
26. **Page cases.** `undoBlocked`, `lastLine` and `editionChange` handle `merge` and `merge-fix`, each with its own
    `undoBlocked` text. On a `deleted-modified` card, 改用我的 deletes it.
27. **Cancel is not a failure.** A fake `oep.call` that rejects with an `AbortError` gives `CoreError('cancelled')`.
    `stageWork` shows it as cancelled. An `optional` helper task that is cancelled ends the run instead of recording
    `helperFailed`.
28. **Pause and continue.**
    - These all end the chain with `summary.paused = { code, params }`, never a `next`, and the page's text comes
      from `describe(paused)` with the helper's name and reason:
      - Gateway `model-unavailable`;
      - helper `helper-signed-out`;
      - helper `helper-failed` with `params.failure: 'unavailable'` (`reason: 'disabled'`).
    - A `helper-failed` with `failure: 'timeout'` is a fallback for that card only, and the chain continues.
    - 「繼續 AI 合併」 passes `skip` with every accumulated fallback path and does not re-run those cards. After two
      resume rounds, the manual list still shows the first round's fallbacks with their reasons.
    - A Telegram-style commit that moves HEAD during the chain does not stop it. A `mergeId` that no longer matches
      the open merge ends the chain with `repo-changed`.
29. **Helper staging stays small.** Over 5 cards on the helper route, each `merge-place-one` stages at most three
    handles.
30. **兩者都保留 at 80 characters.** An 80-character id yields a renamed id within 80 characters that matches the id
    pattern. The renamed card is not run through `check_card`.

**Integration** (release gate for 1.0.67 with Knowledge 1.0.8): two OEP data folders on one test machine against a
local kb-server, using synthetic cards only. Run tests 1, 2, 5 and 11 end to end, plus a restart during an open merge.

## 14. Estimate (AI-agent time)

| Part | Hours |
| --- | --- |
| Core: file-level merge, merge bases, `.index/` drop, record, serialized recovery, failed-checkout restore, lock clean-up, `Maintainer` resolver, `indexFile` | 3.5 |
| Core: calls (`pull merge`, `resolve` split by caller, `mergeStatus`, `mergeCommit`, `mergeAbort`), `job.merge`, staging (`paths`, `tree/`, `raw-sha256.json` with the blob map, `stageAt`), method list | 2.0 |
| Core: per-call cancellation (bridge cancel message, frame controllers, HTTP route list, SDK and app bridge copies) | 1.5 |
| Core tests 1–10k (incl. streaming `hashBlob`, `basesDiffer`) | 3.0 |
| App: rules, `merge-view` with pane cutting, `merge-fix` (incl. 改為兩者都保留), `raw_alias`, `KINDS`, page kind cases | 2.0 |
| App: AI merge chain (Gateway with pause and budget; helper one card per round trip; `runs.js` `optional` tasks, `merge` propagation and signal), default merge Skill, `prompts/merge.md`, check fallback, 「可能有遺漏內容」 | 3.0 |
| App: page (merge screen, review lists, push flow and retry rule, 設定 line, older core), help text | 2.5 |
| App tests 11–30 (incl. `ui/core.js` cancel mapping, pause and continue, helper staging) | 3.0 |
| Integration run and one review round with fixes | 2.0 |
| **Total** | **22.5** |

Revision 3 adds 1 h to revision 2's 21.5 h. The work is the `ui/core.js` cancel mapping, the streaming hash, the
paused summary, `basesDiffer`, and core tests 10i–10k plus app tests 27–30.

Revision 1 estimated 15.5 h. The review's additions bring it to 21.5 h, inside Gemini's 18–22 h range:
- cancellation, +1.5 h;
- staging and recovery hardening, +1.5 h;
- the helper per-card flow and Gateway details, +1 h;
- more tests, +1.5 h;
- page cases and pane cutting, +0.5 h.

Without the AI merge (manual choices only) it would be about 16.5 h.

## 15. Owner answers (2026-12-18)

All five were answered as recommended. Nothing is open.

1. **Member names in the KB's history: yes.** Core writes the `Maintainer:` trailer. It is omitted cleanly when the
   OEP is disconnected or connected to a different `serviceId` (§7, the resolver).
2. **「回到合併前」: no button in 1.0.8** (§7). Per-card overrides cover the need, and a Git merge revert makes later
   pulls skip the other side's changes. This may be revisited if field use shows a need.
3. **Non-card conflicts take theirs**, with 改用我的 afterwards (§4.2).
4. **One Claude Code / Codex run per conflicted card** (§10.2, one card per round trip).
5. **Automatic pull-merge on 跑完自動推送**: the refused auto-push falls back to merge-then-push and stops only for
   cards left to the person (§8).
