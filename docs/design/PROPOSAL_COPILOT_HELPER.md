# GitHub Copilot CLI as an external helper

Status: implemented on branch `t3/copilot-provider`, target OEP 1.0.65. Owner request of 2026-12-16 (docs/DECISIONS.md).

Copilot joins Codex, Claude Code, Cursor, Gemini CLI and Antigravity as an external helper. It follows the same
architecture (docs/design/PHASE3I_EXTERNAL_CODERS_DESIGN.md), the same per-user sign-in as Codex and Claude Code, and,
for its profile and sign-out, the Antigravity precedent (docs/design/PROPOSAL_ANTIGRAVITY_HELPER.md). The label is
「Copilot」 everywhere (`helpers.copilot_cli`, provider id `copilot_cli`, run id `external-copilot-cli`).

## 1. The CLI and its version

- Package: `@github/copilot` on npm. OEP installs **1.0.119** (`copilotPinnedVersion`, external-copilot.ts), published
  2026-12-02. The latest release at the time of writing was 1.0.127 (2026-12-15). Every flag below was read from the
  pinned version's own help, and a later version is adopted only after the same check.
- The npm `bin` is `npm-loader.js`, which starts the native `@github/copilot-win32-x64/copilot.exe`. OEP looks for
  that `copilot.exe` first (no cmd.exe line limit, no Node.js needed at run time), then the npm launchers, then a
  WinGet link, then `PATH`. `OEP_COPILOT_CLI_PATH` overrides the search, like the other helpers.
- The CLI updates itself by default. OEP sets `COPILOT_AUTO_UPDATE=false` and passes `--no-auto-update`, so the pinned
  version is the one that runs.
- `copilot --version` prints `GitHub Copilot CLI 1.0.119.`; `cliVersion` reads that line.

## 2. Sign-in (same experience as Codex and Claude Code)

| Settings action | Command | Notes |
| --- | --- | --- |
| Sign in with GitHub | `copilot login --web-flow` | Copilot opens the browser and waits on a loopback callback. OEP relays only a `https://github.com/login/oauth/authorize` link whose `redirect_uri` is `http://127.0.0.1:<port>/callback` (external-login.ts). |
| Use a GitHub device code | `copilot login --device-code` | Copilot prints `To authenticate, visit https://github.com/login/device and enter code XXXX-XXXX`; OEP shows the page and the code. |
| Advanced: fine-grained token | `copilot login --with-token` | The token goes on standard input and is never stored by OEP. Classic `ghp_` tokens are refused by Copilot. |
| Sign out | none | Copilot has no sign-out command outside its interactive session. OEP retires the OEP Copilot profile (a new generation id, like Antigravity) once running Copilot work ends. |
| Status / recheck | none | Copilot has no status command, and running it without a prompt starts a session. OEP reads the account record in the profile's `config.json` (JSON with `//` comment lines), like Gemini CLI's file-based status. No model call. |

- Each person signs in with their own GitHub account, which needs a Copilot subscription. Copilot stores the token in
  Windows Credential Manager (service `copilot-cli`), or in the profile's `config.json` when no credential store is
  available. OEP never reads, copies or deletes it; the help page tells the person to revoke it in GitHub settings.
- **The token store is shared with the person's own Copilot (review 2026-12-16).** Credential Manager is per Windows
  user, not per `COPILOT_HOME`. A sign-in in OEP is visible to Copilot in the person's own terminal and the other way
  round, and OEP's sign-out (a new profile) does not remove the token. OEP's status is the account recorded in OEP's
  profile, and OEP starts turns only when that profile records one, so a token saved by the terminal never makes OEP run
  Copilot by itself; but once the profile records the account, Copilot authenticates with whichever token it finds.
  The owner chose to keep this shared store (§7).
- The web sign-in asks GitHub for Copilot CLI's own scopes (`read:user read:org repo gist codespace …`, seen live on
  1.0.119). They are Copilot's, not OEP's, and are the same as signing in from a terminal.
- **No entitlement.** Copilot reports both a missing subscription and an organization policy that turns the CLI off as
  `Error: Access denied by policy settings`. OEP classifies it as `external-cli-copilot-access` and says in both
  languages that this GitHub account cannot use Copilot. `No authentication information found`, `could not be
  validated` and the classic-token error are `external-cli-sign-in`, which also marks Copilot signed out until a recheck.
- Default **off**, like every helper (`external_helper_settings.enabled = 0`).

## 3. Isolation

The OEP Copilot profile is `<data>/copilot-profile[-<generation>]` with `home`, `cache` and `gh` folders.

- `COPILOT_HOME` → `home`: Copilot's settings, sessions, logs, trusted folders, MCP config, skills, agents, plugins and
  hooks. The owner's `~/.copilot` is never read or written (fixture asserts it).
- `COPILOT_CACHE_HOME` → `cache`. `GH_CONFIG_DIR` → an empty `gh`, so Copilot cannot fall back to the owner's GitHub
  CLI sign-in.
- Removed from the environment (external-cli.ts `copilotOwnerVariable`): every `COPILOT_*` and `GITHUB_COPILOT_*`
  variable (including `COPILOT_PROVIDER_*` bring-your-own-model settings, `COPILOT_MODEL` and
  `GITHUB_COPILOT_PROMPT_MODE_*`, which would turn on repository hooks or workspace MCP in prompt mode), `GH_TOKEN`,
  `GITHUB_TOKEN`, `GH_ENTERPRISE_TOKEN`, `GITHUB_ENTERPRISE_TOKEN`, `GH_HOST`, `GH_CONFIG_DIR`, `OTEL_*` and the
  ripgrep switches. OEP then sets its own values.
- `COPILOT_ALLOW_PROCESS_SPAWN=0` for checks and turns: Copilot starts no child process (no shell, Git, hook, MCP
  server or language server). Only the browser and device sign-in leave it unset, so Copilot can open the browser as in
  a terminal.
- `COPILOT_PLUGIN_DIR_ONLY=true` (no plugin discovery), `USE_TGREP=false`, `NO_COLOR=1`.
- Run flags: `--no-custom-instructions` (no AGENTS.md, copilot-instructions), `--disable-builtin-mcps` (no GitHub MCP
  server), `--disallow-temp-dir`, `--no-ask-user`, `--no-eager-powershell-resolution`, `--silent`, `--output-format text`.
- A `-p` run in a folder Copilot has not been told to trust skips workspace MCP servers and repository hooks
  (`copilot help permissions`). That does **not** cover Skills and custom agents: Copilot reads Skills from
  `.github/skills`, `.agents/skills` and `.claude/skills` in the working folder and each parent up to the repository root
  (`copilot help skills`), and `--add-dir` loads the added folder's `.github/skills` and `.github/agents` as trusted
  configuration (`copilot --help`). So:
  - the working copy leaves out `.copilot`, `.agents`, `.claude*`, `.mcp.json` and
    `.github/{copilot-instructions.md,instructions,agents,skills,hooks,prompts,copilot,extensions,lsp.json,mcp.json}`
    (external-copy.ts);
  - a bound project or allowed folder that has `.github/skills`, `.github/agents`, `.agents`, `.claude/skills`,
    `.claude/agents`, `.claude/commands` or `.copilot` is refused before Copilot starts
    (`external-copilot-project-config`, `copilotFolderConfiguration` in external-cli.ts). OEP never changes the owner's
    folder, and copying a whole project for each turn would drop the in-place reading every helper uses. The check runs
    when the turn starts; a folder created during the turn is not seen;
  - the parent folders: OEP's working copies are in the data folder under the user's profile, with no repository root
    above them, so the search for Skills would go on up to the user's own folders (seen with 1.0.119: `copilot skill
    list` showed them as "Inherited skills"). OEP's Copilot home has a `settings.json` with `ignoredSkillsLocations` set
    to every drive root (`A:\` to `Z:\`, `copilotSettings` in external-copilot.ts). Copilot skips the Skills of every
    folder below an ignored location. Checked with the pinned 1.0.119 and synthetic Skills in a fake home and its
    parents: `copilot skill list` then shows only Copilot's three built-in Skills. The same settings field is passed to
    the `-p` session in the program, but this was not checked in a signed-in turn. Custom agents in parent folders have
    no such setting. An agent runs only through the `task` tool or `--agent`, and OEP passes neither; that this keeps
    their names and descriptions out of the turn was not checked live (§6 item 5).

## 4. Turns

- The prompt goes on standard input (Copilot treats piped input as a non-interactive prompt), so it never appears on
  the command line. The reply is the plain text `--silent` prints (ANSI removed, at most the usual helper size).
- Tools the model sees (`--available-tools`): `view create edit apply_patch glob grep rg`. Denied (`--deny-tool`,
  deny wins over every allow): `shell`, `url`, `memory`, and `read(...)` for every name Claude Code may not read
  (`blockedReadGlobs`: `.git`, `.env`, `.ssh`, `.claude`, `.codex`, `credentials`, `secrets` as name, `name.*` and
  `name/**`; `.oep`, `.oep/**`, `AGENTS.md`, `CLAUDE.md`, `.mcp.json`, `*.pem`, `*.pfx`, `*.key`), plus `.copilot` and
  `.github/mcp.json`. Non-interactive mode denies every request no allow rule approves.
- Plain turn: `--allow-tool=read --allow-tool=write`; Copilot's path restriction keeps file access to the working copy
  (the copy OEP verifies afterwards, as for every helper).
- Project and allowed-folder turns: each folder is passed with `--add-dir` and the turn gets `--deny-tool=write`. The
  folders are read in place; nothing is written. A path containing `,`, `(` or `)` is refused
  (`external-copilot-path`), because Copilot's rule syntax cannot quote it.
- Each turn starts a new Copilot session (no `--resume`), like Gemini CLI and Antigravity; OEP hands over the earlier
  conversation as text.
- Model choice: **Auto** (`--model auto`), with the reasoning levels Copilot's help lists (`--reasoning-effort`).
  Copilot lists real model names only inside a signed-in interactive session; asking would cost a model session.
- Data rules are those of every helper since 2026-11-30: direct input from the owner, confidential projects refused,
  secrets masked in handed-over text. A GitHub fine-grained token (`github_pat_…`) is now masked like a classic one
  in run records, delegation summaries and helper input checks.
- Time limits, Windows Job cleanup, queueing and approval gates are the shared helper ones; Copilot adds none.

## 5. Kept unavailable, and why

| Capability | Why it stays off |
| --- | --- |
| Web fetch and web search | `url(...)` rules allow or deny host names; Copilot's `web_fetch` blocks only hosts that resolve to loopback, not private network addresses, and does not document redirect checks. Codex and Claude Code turns are held to OEP's web policy, so Copilot gets `--deny-tool=url` and no search. |
| Edits on project and allowed-folder turns | `--add-dir` makes a folder writable as well as readable, and denying writes to an absolute Windows path by rule could not be verified live without a signed-in account. Those turns are read-only (as for Cursor). |
| Projects with Skills or agents | See §3: Copilot loads them as trusted configuration from an added folder and has no switch to stop it. |
| Allowed single files | `--add-dir` takes folders, and granting the parent would expose its other files. The file is named in the prompt, as for Antigravity, and Copilot cannot open it. |
| Shell commands | Denied, as for Claude Code; `COPILOT_ALLOW_PROCESS_SPAWN=0` also stops any process. |
| Plugins and subagents | Copilot's own plugin and agent formats differ from the Claude Code plugins OEP stages, and Copilot's subagents would run without OEP's run records. Copilot gets the same treatment as Gemini CLI, Cursor and Antigravity: no plugins. |
| BI conversion | BI is frozen (docs/DECISIONS.md); Copilot is left out of the BI helper list like Gemini CLI and Antigravity. |
| Session resume | Not used: a resumed Copilot session would keep tool results OEP cannot see. |
| Real model list | See section 4. |

## 6. Not verified live (needs a signed-in Copilot account)

These were read from 1.0.119's help and documentation but not run end to end, because no account with a Copilot
subscription was used during development. The fake CLI (`tests/fixtures/external-helpers/fake-copilot.mjs`) follows
the documented behaviour.

1. The exact keys of the signed-in record in `config.json`. OEP accepts `last_logged_in_user`/`lastLoggedInUser`
   and `logged_in_users`/`loggedInUsers` with a `login` field; anything else shows as signed out.
2. A full turn with the prompt on standard input (verified up to `No authentication information found`).
3. That `--available-tools` given as separate values limits the model's tools exactly as listed.
4. How Copilot picks a token from Credential Manager when the profile records no account. The review reports that a
   fresh `COPILOT_HOME` still finds the user-wide `copilot-cli` entry; this was not reproduced here, because tests never
   touch real Credential Manager entries. OEP's status does not depend on it (§2).
5. That `--available-tools` without the `skill` and `task` tools keeps a Skill or agent from being used even where one
   is loaded; OEP does not rely on it (§3).

## 7. Separating OEP's Copilot token from the person's own (decided: keep shared)

Found in the pinned 1.0.119 (`copilot help config`, the changelog and the program's strings): a setting
`storeTokenPlaintext` (`Store auth token in plaintext (less secure)`), read from the Copilot home's settings. With it
in OEP's profile, `copilot login` would keep OEP's token in the profile's `config.json` under the OEP data folder
instead of Credential Manager. Copilot's own sign-out help says the same: the token is "in the system keychain, or in
config.json under the active Copilot home if it was stored as plain text". The program also has a plaintext-consent
step (`needs-plaintext-consent`) that may ask before saving.

- It would separate the stores for **saving**, and OEP's sign-out (a new profile) would then really remove OEP's token.
- It would not by itself stop Copilot from **finding** a token the person saved from their own terminal; whether it
  does depends on point 4 of §6.
- It stores a GitHub token unencrypted in the data folder, where Credential Manager keeps it under the user's DPAPI key.

Not implemented: it trades the encrypted store for isolation, and it was not verified with a real account.
**Owner decision (2026-12-16):** option (a), keep the shared Credential Manager store and document it clearly
(「維持共用，說明清楚」); `storeTokenPlaintext` is not enabled. See docs/DECISIONS.md.

## 8. Sources

- npm registry, `@github/copilot`: https://registry.npmjs.org/@github/copilot (versions, publish times, `bin`).
- CLI command reference: https://docs.github.com/en/copilot/reference/cli-command-reference
- Authenticate Copilot CLI: https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/authenticate-copilot-cli
- Troubleshoot Copilot CLI authentication: https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/troubleshoot-copilot-cli-auth
- Configuration directory reference: https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-config-dir-reference
- Install Copilot CLI: https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli
- About Copilot CLI: https://docs.github.com/en/copilot/concepts/agents/copilot-cli/about-copilot-cli
- Repository: https://github.com/github/copilot-cli
- The pinned binary's own `copilot --help`, `copilot help permissions`, `copilot help environment`,
  `copilot help config` and `copilot login --help` (1.0.119, run with a redirected profile), and the output of
  `copilot login --device-code` and `copilot login --web-flow` (stopped before authorizing).
