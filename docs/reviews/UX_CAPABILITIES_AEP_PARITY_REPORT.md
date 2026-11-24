# AEP Capabilities UX parity

The branch `ux/capabilities-aep-parity` starts at OEP 1.0.1 commit `37b092e`. The design reference is the pinned AEP Agent Web source and contracts documented in the mapping. [Design mapping](../design/CAPABILITIES_AEP_UX_MAPPING.md)

## Workbench

- **Workflow** shows searchable Business cards, Engineering and Custom groups. Cards lead with a title, description and status. The Add menu offers AEP import, SOP generation and the two bundled sets. Installed workflows open the typed run form. Definitions, capability details and structured run output are available under Advanced.
- **Workflow revisions** create or reopen a linked draft. The original version and settings remain available for use and comparison. Owners can edit directly or approve sending a draft and instructions to the configured model for a proposal. Proposals open in the editor for review. Installation requires a changed draft and a successful preview of that exact definition. Draft discard preserves prior run history.
- **Skill** shows installed procedures, sources and reference files, with search and assistant-specific enablement. Use in conversation opens a new draft prompt for the selected assistant. Local revisions have editable description and procedure fields, an Advanced source view, validation, approval and version history. Approval preserves the existing assistant grants.
- **Plugin** focuses on package installation, updating, permissions, enablement, rollback and removal. **Knowledge** shows published revisions and model access, with Browse selecting the exact vault. **MCP** shows searchable configured servers and a primary connection test alongside the existing management and trust controls.
- Web ledger migration 19 starts with empty revision tables. It preserves imported assets and existing grants. A synthetic v18 migration fixture checks retained data and upgrade reconciliation.

## Chromium assertions

- Workflow coverage checks grouping, title and identity search, lifecycle filtering, the Add menu, typed defaults and choices, checkpoint resume, and completed preview and execution. It checks that the same definition and output remain inspectable through Advanced. Revision checks preserve the installed base, enforce approval order and exercise discard.
- Skill coverage verifies search and assistant selection in both locales, reads the installed procedure, checks a revision and approves it while retaining the assignment. The colleague fixture exercises the conversation prompt, Knowledge vault selection and MCP search. Plugin installation consent and expired-preview recovery remain covered, with added permission-disclosure checks.
- Locale and forbidden-text checks exercise both themes. Narrow checks cover Skill, the Workflow run form and keyboard navigation. The colleague fixture checks the feature defaults with the production preview policy.
- The initial browser attempts reproduced the fixture's HTTP 422 workbook rejection. The relay saw only the Skill tool when the synthetic model returned its forced workbook call. OpenCode had just started connecting that workspace's MCP catalog. The browser fixture now waits for the loopback catalog before the first forced workbook or delegation tool call. It also waits for the composer to become idle and settle after resizing, then checks the original bounds. The test still verifies actual downloads, exact cell values and types, tool completion and delegation outcomes.
- The Gateway restart fixture checks the completed turn record before restarting and checks the restored reply and enabled composer afterward. The recorded turn had completed even though the browser could miss the short interval between completion and the automatic restart.

## Synthetic screenshots

| View | Capture |
| --- | --- |
| Workflow library and category groups | [Traditional Chinese, wide](../validation/capabilities-ux/workflow-library-zh-tw.png) |
| Workflow Add menu | [Traditional Chinese](../validation/capabilities-ux/workflow-add-zh-tw.png) |
| Typed Workflow run form | [Traditional Chinese, dark](../validation/capabilities-ux/workflow-run-dark-zh-tw.png) |
| Workflow revision draft | [Traditional Chinese, wide](../validation/capabilities-ux/workflow-revision-zh-tw.png) |
| Skill library | [Traditional Chinese, narrow](../validation/capabilities-ux/skills-narrow-zh-tw.png) |
| Skill revision ready for approval | [Traditional Chinese, wide](../validation/capabilities-ux/skill-review-zh-tw.png) |
| Plugin permissions | [Traditional Chinese](../validation/capabilities-ux/plugin-permissions-zh-tw.png) |
| Published Knowledge | [Traditional Chinese](../validation/capabilities-ux/knowledge-zh-tw.png) |
| Configured MCP server | [Traditional Chinese](../validation/capabilities-ux/mcp-zh-tw.png) |

## Verification environment

Windows x64 with Node 24.14.1. Worktree setup used `npm ci`, copied the pinned Phase 0 assets and source, and installed the Phase 0 hooks. Every gate used a fresh temporary `OEP_DATA_DIR`. The verification venv was first on `PATH` and supplied process-local `OEP_PYTHON` to test commands. Chromium, tool, Gateway and account fixtures used synthetic inputs. ACL operations were scoped to the tests' temporary sandboxes.

The 1.0.1 archive SHA-256 is `114cf3d64e015feb83cdada8dcffd0b9e69f62b4a1865cb05de952706a2a8bd4`. It contains both new web modules and the Web v19 migration. Its manifest identifies the colleague-preview channel.

## Gates

| Command | Result |
| --- | --- |
| `npm run lint` | Passed, 466 source and configuration files checked. |
| `npm run typecheck` | Passed. |
| `npm test -- --test-concurrency=1` | Passed, 139 tests. |
| `npm run test:e2e:browser` | Two complete passing runs, in 301.6 and 342.1 seconds. Both reported zero supervisor orphans and passed the zh-TW and en colleague preview checks. |
| `npm run test:e2e:capabilities` | Passed, 11 tests. The repeat with the shared MCP readiness check also passed all 11. |
| `npm run test:plugins` | Passed, 9 tests. |
| `npm run test:share-platform` | Passed, 2 tests. |
| `npm run build:release` | Passed. |
| `npm run build:release -- 1.0.1` | Passed. The archive and its colleague-preview manifest were inspected. |
| `npm run scan` | Passed, zero hits. |

An earlier overlapping verification attempt reached the 35-second timeout in the synthetic subscription login contract and the Chromium command deadline in the general browser suite. The verification runs above use isolated commands. Worktree logs are under `.phase0/capability-ux-gates-final/`, `.phase0/capability-ux-gates-isolated/` and `.phase0/capability-ux-gates-confirmation/`.
