# Assistant project folders

The [November 24 decisions](../DECISIONS.md) give each assistant one conversation list and an optional writable project folder. The managed workspace still holds sessions, attachments, staged changes and artifacts. A project folder points at an existing local directory owned by the user.

## Records and upgrade

Add a web migration above the merged schema version. Store the assistant ID, canonical folder identity and display path, folder classification, effective access and write mode. Keep the identity stable across casing and aliases. A writer reservation covers a folder and overlapping paths so two assistants cannot write the same files through nested grants. Other assistants can attach the folder as readers. Track grants by principal and folder, with enough information to remove OEP-added permissions while preserving existing access and other active bindings.

Store change proposals with the producing assistant, a binding revision, provenance, file paths, before hashes and after hashes. Keep staged bytes and restore data in managed storage. Compare current file hashes before apply and compare applied hashes before revert. Keep the original bytes until revert is unavailable by policy or the owner discards them.

The migration starts with no project bindings or access grants. Existing session workspace and ownership rows retain their paths and IDs. Rollback must remain safe for installations upgraded from the previous schema and preserve existing conversations. Project files live outside OEP backup, upgrade and uninstall. Restoring metadata never grants access or applies pending changes.

## Settings and access

Project Folder is optional in assistant creation and appears in the assistant settings panel. It shows the selected path, classification and access. Default to Review and apply. Direct write is a separate confirmation and requires the selected directory to be the root of a local Git worktree. When another assistant owns the write reservation, show the effective read-only access and the reason.

Validate the resolved directory at confirmation and each operation. Reject system folders, Program Files, OEP installation and data folders, drive roots, the whole user profile, UNC locations, mapped network drives and paths that cross reparse points. Check the selected folder and the parents of proposed files for reparse points and identity changes. Keep writes outside Git metadata and use relative paths inside the confirmed directory.

Before saving, show the exact folder, mode, classification, and permissions for the OEP runtime AppContainer and isolated external-helper account. In review mode, workers get read access and the owner-side application service performs writes. In direct mode the application service owns writes so every write can take a restore point. Helpers receive a staged copy and export a proposal. Confidential folders never grant external-helper access or enter helper inputs. Changes in permissions require a new owner confirmation.

Reserve writer access, apply ACL changes, verify effective access and record the binding with revision and audit metadata. On partial failure compensate only for changes owned by the failed operation. Removing a folder or deleting an assistant releases the reservation and revokes specific OEP grants when their final reference disappears. Revocation failures stay visible and retryable. Serialize configuration and writes for overlapping folders. Do not implicitly restore grants when an assistant is restored.

## Review, apply and revert

The coding workflow and isolated Codex, Claude Code and Cursor providers stage changes in managed storage. Both submit proposed file changes through the same apply service. Render the diff in the right-hand panel. Owner apply verifies the binding revision, writer reservation, file paths, baseline hashes and permissions again. If the target has changed, show the conflicting paths and leave the proposal available for review. Use a write journal with before images for recovery if a multi-file write is interrupted. Record the result in the audit log. Treat a retry of a completed apply as a read of the prior result.

Direct mode creates a restore point before each write, covering the exact prior contents and presence of affected files, including pre-existing local edits. Keep the Git index and unrelated files intact. Expose Revert next to the completed change and require that current contents still match that change. Telegram and other remote runs may stage a proposal. Require authenticated local owner approval before their proposals can write in either mode.

## Conversations

Render one list per assistant across managed and legacy session workspaces. New sessions use the assistant's default managed location. Previously created sessions continue resolving attachments and artifacts at their stored locations. A new unnamed session shows the localized New conversation label. The first accepted user message supplies a short title. An explicit rename takes precedence, including when the first message and rename overlap.

## Git repository and run-on host (1.0.15)

The [Project dialog cleanup decision](../DECISIONS.md) lets a project name a Git repository and the computer that runs it. Web migration `031_project_repo_host.sql` adds `assistant_project_locations`, keyed by assistant. A missing row means the project runs on this computer and has no recorded repository. The row holds the host ID, the repository URL, how the folder got its repository (`clone` or `existing`), and an opaque reference to a protected HTTPS credential.

- Clone: the owner picks an empty local folder and enters an `https://` or SSH URL and an optional branch, which is the existing default branch field. OEP validates the folder like any project folder, clones into it, and then saves the binding in the usual settings transaction. If saving fails, OEP removes what the clone created and deletes the stored credential.
- Existing checkout: when the folder already has a `.git` directory or file, OEP reads the remote from the checkout's config file with `git config --file`, without running Git inside the checkout. It prefers `origin`, removes any credentials from the URL, and shows the result in the project settings.
- Git runs as an external process with fixed argument arrays and no shell. `--` ends option parsing before the URL and folder. Every call uses an empty global config, no system config, no hooks, credential helpers or prompts, and allows only the HTTPS and SSH transports (`GIT_ALLOW_PROTOCOL=https:ssh`). OEP rejects `file:`, `ext::`, `git://`, `http://`, local paths and URLs with embedded passwords before Git starts.
- An HTTPS token goes only to DPAPI protected storage under the OEP data folder and to the Git child environment as an HTTP header. It never appears in arguments, URLs, the clone's config, logs or error messages. SSH uses the Windows account's own keys and known hosts, in batch mode.
- Errors show plain-language messages for a missing Git, an unreachable server, refused sign-in, an unknown SSH host key, a missing repository or branch, and a non-empty folder.

### Run-on host extension point

`apps/adapter/src/runs/project-host.ts` defines the `ProjectHost` interface: `{ id, label, kind: 'local' | 'remote', reachable(), orchestratorHere }`. The only implementation is `local` ("This computer"), and each project stores its `hostId`, which defaults to `local`. The project's orchestrator runs on the project's host. For the local host that is this OEP instance, so `orchestratorHere` is true.

To add a remote host later:

1. Register a `ProjectHost` with `kind: 'remote'` and `orchestratorHere: false`, whose `reachable()` probes the remote OEP agent.
2. Route clone, folder validation, ACL changes, proposals and Coding Change runs for that project to the remote host's orchestrator instead of running them here.
3. Keep owner approval and the review-and-apply rules on the remote host, so cross-machine integration tests stay behind the same write gates.

Saving a project checks that its host exists, and cloning first checks that the host is reachable.
