# Agent terminal: subfolders, 300 s commands and the cmd scope (OEP 1.0.65)

- Status: implemented on branch `t3/terminal-npm` (owner decisions 2026-12-16 and 2026-12-17). DECISIONS: "2026-12-16 ·
  Agent terminal: subfolders, 300 s commands and an approval card for cmd lines past a set scope" and "2026-12-17 · Agent
  terminal: PowerShell always asks except the Outlook helper, and review fixes to the cmd scope".
- Code: [terminal-tools.ts](../../apps/adapter/src/opencode/terminal-tools.ts) (schema, subfolder spelling, limits),
  [terminal-shell.ts](../../apps/adapter/src/opencode/terminal-shell.ts) (cmd scope),
  [terminal-folder.ts](../../apps/adapter/src/runs/terminal-folder.ts) (runner, subfolder at use, notes),
  [terminal-runs.ts](../../apps/adapter/src/runs/terminal-runs.ts) (re-attach), the card in
  [chat.ts](../../apps/adapter/src/http/chat.ts), [app.js](../../apps/web/src/app.js) and
  [router.ts](../../apps/adapter/src/telegram/router.ts).
- Tests: `tests/contract/terminal-shell.test.ts`, `tests/contract/terminal-review-fixes.test.ts`,
  `tests/contract/terminal-command-card.test.ts`. The Outlook exception: [terminal-work-folder.ts](../../apps/adapter/src/runs/terminal-work-folder.ts).

## 白話說明

1.0.64 的實地測試請助理用 npm 建立專案時遇到三件事：指令不能指定專案裡的子資料夾，助理就改用 `cmd /c "cd web && npm install"`
繞過去；冷快取的 `npm install` 要約 85 秒，被 75 秒上限中斷；中斷時助理拿不到任何輸出，也不知道下一步該怎麼做。

擁有者決定：

1. 可以指定專案內的子資料夾（`subfolder`），但一定要留在專案裡。
2. 每個指令最多 300 秒。
3. 逾時或失敗時，回傳目前為止的輸出與簡短建議（先檢查資料夾、通常可以再跑一次、不要把刪除和安裝寫在同一行）。
4. 「承認 agent 可用的 cmd 指令，如果有超過定義的權限，需經跳出卡片要求使用者的同意」：cmd 可以用，但範圍內的才直接執行；
   超出範圍的跳出卡片，擁有者按「允許一次」才執行。
5. 工具說明告訴模型以上規則。

## 1. Subfolder

`oep_terminal` with `cwd: "folder"` takes `subfolder`, a relative folder of the bound folder (Main without a project: its
conversation work folder). Two checks:

- **Spelling** (`terminalSubfolder`, before anything): `\` and `/` both separate; refused are an empty value, `.` and `..`
  parts, a drive (`C:\x`, drive-relative `C:x`), a root or UNC start (`\x`, `/x`, `\\server`, `\\?\`), `:` anywhere (NTFS
  streams), Windows device names with or without an extension (`CON`, `nul`, `aux.txt`, `COM1`, `LPT9`, also `COM¹`),
  wildcards and `<>"|`, control and format characters (bidi marks), parts with a leading space or a trailing dot or space,
  more than 16 parts or 240 characters.
- **At use** (`resolveTerminalSubfolder`): the real path (`realpath`, which follows symbolic links, junctions and other
  reparse points) must exist, be a folder, and lie inside the real bound folder. A junction to another folder fails as
  `terminal-subfolder-missing`, like a missing folder.

The sandbox copy (`cwd: "project"`) takes no subfolder. Without `subfolder` nothing changes.

## 2. 300 s

`timeoutSeconds` is 5–300 for folder commands (default stays 75). The sandbox copy keeps 75: its call has no re-attach.

**The outer deadline.** OpenCode's MCP request deadline for OEP's broker is fixed at the 80 s floor, and the broker
answers `tool-execution-timeout` itself shortly before it (`brokerToolBudget`, 79 s). Raising that deadline broke
external-helper delegation turns (DECISIONS "Capability builder B0"), so it stays. This is also why the field run got an
empty result: 75 s of command plus 10–25 s of OEP overhead passed the broker's 79 s first.

**Re-attach.** A folder command now runs on the turn's signal, not the tool call's. The call waits until 5 s before the
broker budget and then answers:

```json
{ "status": "running", "folder": true, "elapsedSeconds": 74, "stdout": "<end of output so far>", "stderr": "...",
  "note": "The command is still running. Call oep_terminal again with exactly the same arguments to keep waiting ..." }
```

The same call again (same program, arguments, subfolder and limit) re-attaches to the same run instead of starting it
twice, and returns the result once it ends. This is the pattern `oep_request_secret` uses for its card. The command keeps
its project writer lock while it runs. Commands of a turn that ends are stopped (the process tree is ended as before:
the writer Job, or the stop file of the Job helper). OEP sets no turn limit, so nothing else waits on a 75 s figure.

## 3. Output and guidance after a timeout or failure

Unchanged: stdout and stderr are each kept up to 64 KB while the command runs, redacted (known values, token shapes),
and returned capped at 8,000 characters. A `running` answer carries the last 4,000 characters of each stream, redacted
again as one text (a secret split over two chunks is caught) and kept well-formed after the cut (review fix 2026-12-17).
At the end of a turn OEP waits up to 15 s until its stopped commands have ended. New notes:

- Ended (limit or stop): "The command was ended before it finished (its time limit or a stop). The output it printed
  until then is above. It may have partly changed files: check the folder first. Running the same command once more is
  usually fine (npm and similar tools reuse their cache, so a rerun is faster). Do not combine deleting files with
  installing in one command."
- Non-zero exit: "The command failed. Read its output above for the cause. It may have partly changed files: check the
  folder before you run it again. Do not combine deleting files with installing in one command."

## 4. The cmd scope

`program: "cmd"` (or `cmd.exe`) with `/c`. OEP reads the line cmd.exe will run (the same text `cmdShellLine` builds).

**Runs without a card** when cmd's own options are only `/d`, `/s`, `/q` before `/c`, and every command of the line,
split at `&&`, `||` and `&` outside quotes, is one of:

| Command | Rule |
| --- | --- |
| `cd`, `chdir`, `pushd` (with or without `/d`), `popd` | target inside the project; the line's current folder is followed, so `cd web && cd ..` stays inside, `cd ..` from the project root does not. A failed `cd` leaves cmd.exe in the earlier folder and `&`/`\|\|` still run the next command, so after the first `&` or `\|\|` paths must stay inside from every folder the line reached; with only `&&` the folder is exact |
| `mkdir`, `md` | every path inside the project |
| `echo` (also `echo.`, `@echo off`) | any text |
| `dir`, `type` | paths inside the project (wildcards allowed); `dir` switches |
| `where` | names; `/r <folder>` inside the project |
| `set` | no argument, or one name to read |
| `npm`, `npx`, `pnpm`, `yarn`, `node`, `corepack`, `git`, `python`, `py`, `pip`, `dotnet`, `oep-app` (also with `.exe`/`.cmd`) | by bare name; no argument that names a path outside the project: the argument (without a leading `@`, a response file), a `name=value`, `--name=value`, `--name:value` or `/name:value` value, what follows each `:` that is not a drive letter's (`OutDir:C:\x`, `-f:link`, npm's `file:..\x`), or what follows a short option written together with it (`-CC:\x`, `-C..\..`, `-qtlink`). Outside means an absolute path, a drive, a root (`/app`), `~`, `..` leaving the project, a `file://` URL (also `git+file://`), or a path inside the project whose real folder (after junctions) is outside. Other URLs, code and package names are not paths. `/name:value` switches (`/p:Configuration=Release`) are not root paths; their values are checked |

Unquoted `,` `;` `=` (and vertical tab, form feed, no-break space) in the arguments of `cd`, `pushd`, `popd`, `mkdir`, `dir`,
`type` and `where` ask (`unparsed`): cmd.exe splits its own commands' arguments there (`type x,C:\secret`). Device names
count with any extension (`CON.tar.gz`).

Redirections that only discard output (`>nul`, `2>nul`, `2>&1`) are allowed. Paths are checked on the real folder: the
nearest existing part must lie inside the real project folder (`insideProjectFolder`), so a junction on the way counts.

**Needs the card** (the reason on the card names the first part that went past the scope):

| Reason | Examples |
| --- | --- |
| `command` | `del`, `erase`, `rd`, `rmdir`, `move`, `ren`, `copy`, `start`, `call`, `if`, `setx`, `robocopy`, PowerShell/pwsh/wsl/bash/another `cmd` inside the line, a program given by path |
| `redirect` | `>`/`>>` into a file, `<` |
| `pipe` | any `\|` |
| `outside` | `cd ..` above the project, `C:\`, `\x`, `\\server`, `..\..\x` as an argument, `--prefix=C:\x`, a stream or device name |
| `set` | `set X=1`, `set /a`, `set /p` |
| `expansion` | `%VAR%`, `%%f` anywhere (so `for` loops too); `!VAR!` outside double quotes |
| `escape` | `^` outside double quotes |
| `group` | `(`, `)` |
| `switch` | `/k`, `/v:on`, any cmd option but `/d /s /q /v:off`, no `/c` |
| `unparsed` | an unterminated quote, an empty part (`a &&`), a line break, `popd x`, `pushd` with no folder, `,` `;` `=` in a built-in's arguments |
| `shell` | PowerShell or another shell or script host named directly as the program (see below) |

**Never, card or not:** everything `refusedTerminalCommand` refuses (elevation such as `runas`, `-Verb RunAs`, `sudo`,
`gsudo`, `psexec`; `iex`/`Invoke-Expression`; encoded PowerShell; a download piped to a shell), checked before the scope.
Delegated, sub-agent, scheduled and agent-task turns have no folder command at all, so no card.

**Programs named directly** (owner decision 2026-12-17: 「PowerShell 一律跳卡片，Outlook 技能例外」). The program
name is compared as Windows runs it: the last part of a path, lower case, without `.exe`/`.com`/`.bat`/`.cmd`.

- `cmd` (also `CMD.EXE`, `cmd.com`) is read by the cmd scope above.
- PowerShell (`powershell`, `pwsh`) and every other shell or script host (`powershell_ise`, `bash`, `sh`, `zsh`, `dash`,
  `ksh`, `fish`, `csh`, `tcsh`, `wsl`, `cscript`, `wscript`, `mshta`, `conhost`, `rundll32`, `regsvr32`, `forfiles`), and
  Windows programs that run other commands or code given to them (`cmstp`, `installutil`, `ftp`, `bitsadmin`, `schtasks`,
  `explorer`, `syncappvpublishingserver`, `pcalua`, `wmic`, `hh`, `msbuild`, `msiexec`, `odbcconf`, `regasm`, `regsvcs`,
  `msxsl`, `scriptrunner`, `at`), always ask, reason `shell` (`scriptHosts` in terminal-shell.ts). `dotnet` covers
  builds; inside a cmd line every one of them is outside the allowed programs anyway.
- The one exception is the Outlook Skill's helper (`outlookHelperCommand`): Main's work folder, no subfolder; exactly
  `powershell -NoProfile -ExecutionPolicy Bypass -File oep-outlook-draft.ps1` and then only `-Keyword -To -Cc -Subject
  -Body -Folders -Days -MaxThreads` with a value that does not start with `-`, and the switches `-List`, `-LoadOnly`,
  each once (`-OutDir` is not allowed). Any other `-File`, `-Command` or script asks. What starts is the helper OEP
  ships in its installed release (`-File` is replaced by that file's real path, `outlookHelperLaunch`), never the copy
  in the work folder, which another command of the turn could change between the check and the start. The command still
  runs in the work folder, where the helper saves its .msg files.
- Other programs (`node`, `npm`, `python` …) run as before.

This is a reader of what runs, not a sandbox: `node -e` or `npm run` can still change any file the owner can.

**Start.** The subfolder is checked again right before the program starts, and the program starts in the real folder
that check found, not through the name. Without a Job wrapper, cmd.exe and batch files get OEP's command line as it is
(`windowsVerbatimArguments`).

**Environment.** Every terminal command gets `NoDefaultCurrentDirectoryInExePath=1`: cmd.exe would otherwise run a
`npm.cmd` or `node.exe` placed in its current folder before the one on PATH, so a file in the project could run for
`cd web && npm install`. PATH keeps only absolute folders (a `.` or relative entry would be searched against the
current folder), the way `resolveProgram` searches it. OEP starts cmd.exe with `/d` (no AutoRun commands from the
registry) and with `/v:off` unless the line has its own `/v` switch (which asks), so delayed expansion stays off also
where the registry turns it on, and `!` inside quotes is plain text.

**Refusals.** PowerShell reads the en dash, em dash and horizontal bar (U+2013–U+2015) as `-`, so `–ec` and `–Verb
RunAs` are refused like `-ec` and `-Verb RunAs`. Programs inside a cmd line are matched by the name Windows runs
(`runas.com`, `cmd.com /c …`).

**Still asks, on purpose.** `--base=/app/` (a root path on Windows, whatever the tool means by it) and `%` anywhere.

## 5. The card

It reuses the outside-path consent card (DECISIONS 2026-12-10), not a new mechanism:

- The tool records `commandRequest { key, command, folder, reason, segment }` on the running turn (one per turn) and
  answers `waiting-for-owner` with a note: end the turn, tell the owner you are waiting, after Allow run exactly the same
  command again. Nothing runs.
- The desktop card (approvals in the attention list) shows the exact command, the folder and the reason with
  「允許一次」/「拒絕」. Telegram replies carry the same question with **Allow once / Deny** buttons (`oepcmd:<run>:<0|1>`):
  Telegram conversations are not visible on the desktop, and folder commands already run over Telegram.
- An answer is a new turn with `grantCommand` or `denyCommand` (the asking turn's id). The decision and the answer turn
  are saved in one transaction; a second answer is `409 terminal-request-missing`.
- Allow: the answer turn holds `commandGrant { key }`; the same program, arguments and subfolder runs once in that turn.
  The same line again asks again. There is no standing permission ("always allow").
- Deny: `commandDenied { key }`; the same command in the conversation answers `terminal-command-denied` and does not ask
  again.
- `key` is SHA-256 of the program (as Windows runs it, see above), the arguments, the subfolder and the bound folder (an
  Allow never applies after the assistant is bound to another folder).
- Telegram shows a long command's start and end around an ellipsis, and always keeps the folder and the reason within
  Telegram's 4,096 characters.

## Rejected

- Raising the broker or OpenCode MCP deadline to 300 s+ (broke external-helper delegation turns before).
- A separate MCP server only for the terminal (a second permission and ticket path for one tool).
- A `wait` argument or a second status tool (the agent would have to poll; the same-call re-attach needs no new schema).
- Card for every cmd line (the field's `cd web && npm install` is ordinary and should not ask).
- Allowing every program the folder mode allows inside a cmd line (would make the scope meaningless: `robocopy /mir`).
- Exempting any PowerShell `-File` script, or the helper by name only (the assistant writes and can overwrite scripts in
  the folder).
- "Always allow" (no existing mechanism the owner approved for commands).
