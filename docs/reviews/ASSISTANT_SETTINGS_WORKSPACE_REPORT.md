# Assistant settings and project folders

## Chromium reproduction

The pre-change run used the merged BI base 9460f52, a fresh temporary data root, and synthetic assistants and model aliases. Clicking a card opened an editable page in the center. The main assistant menu contained Copy, and the specialist menu contained Copy and Delete. Neither card had a Settings action. A synthetic edit saved name, introduction, instructions, Gateway model and reply locale for both assistants. The main assistant retained its orchestrator role. The baseline browser suite also reloaded the specialist's saved instructions.

| Field | Before | After |
| --- | --- | --- |
| Name and introduction | Editable on the center detail page. | Editable from the card or its menu in the Basic tab of the right panel. The saved text is used in the sidebar. |
| Instructions | Editable on the center detail page. The baseline specialist edit survived reload. | Editable in Basic with API length and credential validation. |
| Avatar | Editable on the center detail page. | Editable in Basic with the existing PNG/JPEG limits and reset action. |
| Model | Editable on the center detail page through the combined model picker. | The Model tab retains the Gateway options, default and alias validation. |
| Model source | Gateway and eligible external helpers shared a picker. Disabled helpers could not be selected. | The Model tab retains capability and sign-in checks. Busy assistants defer requests to switch source. |
| Skills | A link opened the separate Skills screen. The wizard deferred grants until after creation. | Installed Skills can be granted in the wizard and the assistant's Capabilities tab. |
| Workflows | Managed through the workflow controls outside assistant details. | Approved Workflows can be granted in the wizard and the assistant's Capabilities tab. |
| MCP grants | Editable in the detail page for eligible tools. Paused grants could not be removed in the assistant editor. | Grants are in Capabilities. A previously granted tool can be removed while paused. Adding a grant requires an eligible tool. |
| Knowledge bases | Read grants were editable on the center detail page when vaults existed. Existing write targets were displayed. | The Knowledge tab edits read grants and describes existing proposal-only write targets. |
| Telegram channels | The assistant detail allowed adding a bot and replacing its token. Other binding actions were in global settings. | Channel lists each bound bot with token replacement and binding management. The channel registry validates its own binding revision and owner confirmation. |
| Triggers | Text described the incoming message trigger. | The Triggers tab lets the owner pause or resume incoming channel message processing. Scheduled jobs retain their existing controls. |
| Delegation | A disabled checkbox appeared only for the main assistant. Shared budgets were under Assistants and channels. | The main assistant can enable or pause delegation and open the shared budgets. A specialist can enable or pause accepting new delegations. |
| Reply locale | Editable under Channel in the center detail page. | The Channel tab saves the assistant's locale for subsequent replies. |
| Built-in role and deletion | The ledger protected built-in identity and the UI withheld deletion. | The editor explains that the main assistant keeps its orchestrator role. Both built-in cards retain the deletion protection. |
| Revision conflict | The API rejected stale revisions and the UI gave a generic reload message. | The panel preserves the draft until the owner chooses Reload settings. Audits record the assistant and changed setting names. |
| Project folder | Only managed workspaces and the legacy read-folder mechanism existed. | Creation and the Project Folder tab accept a local folder and explicit access confirmation. Review and apply is the default. Git direct write has separate consent. |

## Project behavior

A project binding records the canonical directory identity, classification, writer reservation, selected mode and revision. Review and apply shows a before-and-after view in the right panel. OEP checks the directory, ACL, binding revision and file hashes before a write. The restore journal records the exact previous contents of the changed files. Revert preserves unrelated working-tree and index changes and refuses to overwrite intervening edits.

The coding workflow accepts `assistant-project` as its repository input. An external helper turn can select project files explicitly, requires transfer confirmation and stages its verified output through the same service. The project coding worker uses the project-specific AppContainer. Confidential classification also applies to verified local references that overlap the folder. Other assistants attached to the same folder can read it. A remote workflow places its output in owner review, including for a project configured for direct write.

The combined conversation list displays legacy and current sessions from their recorded locations. New sessions start in the assistant's default workspace. The first accepted user message supplies an untitled session's name. Manual names have priority.

Web schema versions 21 and 22 add empty tables. The upgrade reconciler checks the tables and the historical rows. The selected external directory is outside OEP's data snapshot. The managed database retains proposal and restore records. No project operation was exercised on owner files or installed OEP paths.

The initial folder implementation accepts fixed NTFS volumes. Proposals can add, replace or delete files in existing directories. A proposal is limited to 48 files, 512 KiB per file and a 2 MiB journal record. Tests exercised ACL installation and revocation for the project AppContainer in temporary directories and used synthetic external helpers. They did not provision a Windows helper account.

## Synthetic Chromium screenshots

- [Main assistant settings](../validation/assistant-settings/zh-TW-main-settings.png)
- [Project permission confirmation](../validation/assistant-settings/zh-TW-project-permissions.png)
- [Project change awaiting owner review](../validation/assistant-settings/zh-TW-project-review.png)

## Verification

Verification used Node 24 and the test-only Python venv on the prepared Windows worktree. Test commands used fresh data roots under the normal Windows temporary directory. The Chromium runs used synthetic Gateway, Telegram and external-helper fixtures. The permission screenshot substitutes a synthetic display path for the temporary folder path.

| Gate | Result |
| --- | --- |
| `lint`, `typecheck` | Passed. |
| `npm test` | Passed all 147 tests with test concurrency set to three. The settings, project-folder, migration and localization contracts passed again after ACL hardening. |
| `test:e2e:browser` | Passed twice with independent fresh roots. The assistant and project flows passed in zh-TW and English. |
| `test:e2e:delegation` | Passed all four cases on the final run, including the Telegram notice and isolated specialist cases. |
| `test:e2e:external-helpers` | Passed all 12 cases on rerun. The synthetic project-file transfer, staged diff, apply and revert also passed in Chromium. |
| `test:contract:native:isolation` | Passed. |
| `test:e2e:capabilities` | Passed all 11 cases, including Coding Change against a bound project and the synthetic text, PDF and OCR SOP case. |
| `test:telegram` | Passed all eight cases in a dedicated fresh-root run after an earlier loopback connection reset. |
| `test:compliance` | Passed. |
| `build:release`, `test:release:determinism` | Passed. The determinism run produced matching ZIP hashes. |
| `scan` | Passed. |

The merged baseline reproduced two integration failures. The authoring converter missed the dashboard module imported by the BI document entry point. The package now includes that module. The Windows Telegram fixture could take longer than its 12-second poll while launching a specialist. The fixture now waits up to 35 seconds for the same delivery and order assertions.
