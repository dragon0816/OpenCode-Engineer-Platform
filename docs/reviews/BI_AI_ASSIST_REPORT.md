# BI AI assistance implementation and verification

BI Knowledge 1.6.0 adds AI assistance to the right-hand Categories and rules, Benchmark settings, and Dashboard settings panels. An owner can inspect the proposed changes, refine them in the same conversation, reject them, or accept and save a revision. Reverting creates a new revision. Revision and audit history are available from each panel. [Design and AEP mapping](../design/BI_AI_ASSIST.md)

The selected schema and domain determine which draft and evidence the host includes in the completion. The host verifies passage digests before sampling evidence. A generated extraction Skill goes through the existing Skill parser and runs as text instructions in the existing extraction completion. The host checks benchmark quotes against the current source passages at proposal and acceptance time. Authored Dashboard SQL runs through the same SQLite authorizer and projection limits as imported SQL. The projection for generated SQL contains cards and fields from the selected domain.

The company Gateway is the default. Choosing an approved external helper requires confirmation for the turn. The host checks the effective KB and domain classification before preparing external input and again before releasing the helper process. The all-domain scope includes the classified domains of the selected KB. The existing helper isolation and policy checks apply. A conversation keeps the original provider for refinements.

The SQLite upgrade is additive. The transaction that accepts or reverts a revision writes the settings, revision and audit entry together. The audit stores scope, action, provider and outcome. Pending conversations are held in memory. Reverting a benchmark restores the active question set. Previously accepted named sets remain available in the saved-question picker.

## Synthetic verification

The Chromium fixture loads the actual BI Knowledge 1.5.0 package, imports a KB with working cards, stages a pending review, and installs 1.6.0. It compares the working draft and review after the update. The bilingual cases exercise proposals, refinement, rejection, diff rendering, acceptance and reversion across all three panels. They test invented benchmark quotes, a Skill with invalid metadata, a Skill requesting permissions, and SQL rejected by the read-only authorizer. They also verify domain-filtered analysis results, diffs for replacements of imported SQL, revisions and audit actions. A synthetic external helper verifies the owner confirmation requirement and the domain and KB confidentiality gates.

Verification used Node 24.14.1 and the Python 3.12.7 verification venv. Every gate had a fresh data directory under the normal Windows temp directory. Synthetic Gateway responses and helper fixtures supplied the model outputs. The opt-in owner-export case was skipped.

## Gates

| Gate | Result |
| --- | --- |
| `lint`, `typecheck` | Passed. |
| `npm test` | 154 passed with the npm process limited to four CPUs. The default run timed out in the synthetic subscription login test. The same 154 tests also passed with a serial Node test runner. |
| `test:ingest` | 16 passed. |
| `test:knowledge` | 15 passed. |
| `test:e2e:knowledge` | Edge and Chrome runs timed out after the HTTP and repository checks. A separate rerun failed in the toolbox-disabled chat-state check. The unmodified starting commit also timed out after the HTTP and repository checks. |
| `build:plugin:bi` | Built BI Knowledge 1.6.0 before the BI gates. |
| `test:e2e:bi-plugin` | Both full runs passed six synthetic cases, including AI assistance. Edge and Chrome both timed out in the English export-folder picker case. The starting commit timed out during the same picker case at the Traditional Chinese selection step. Each run skipped the opt-in owner export. |
| `test:bi-parity` | 2 passed. |
| `test:bi-extraction` | 4 passed. |
| `test:bi-ocr` | 3 passed. |
| `test:plugins` | 9 passed. |
| `test:e2e:external-helpers` | 12 passed with synthetic helpers. |
| `test:e2e:browser` | The Edge and Chrome runs hit timeouts. Chrome passed the splitter and workbench checks, then timed out waiting for simultaneous delegation states. The starting commit hit the same delegation-state timeout. The assistant-settings browser script passed separately in both locales. |
| `build:release -- 1.0.6` | Built and scanned the Windows x64 release. The ZIP contains both the AI-assistance module and BI Knowledge 1.6.0. |
| `scan` | Passed with zero findings. |

Logs are under `.phase0/ai-assist-gates/`. Starting-commit runs used a source archive of `cdacc07` inside this worktree.

## Chromium screenshots

The fixtures regenerated 23 BI screenshots, including these six AI-assistance views.

| Panel | zh-TW desktop | en narrow |
| --- | --- | --- |
| Categories and rules | [Skill proposal](../validation/bi-ux/zh-TW-ai-ingest.png) | [Skill proposal](../validation/bi-ux/en-ai-ingest.png) |
| Benchmark settings | [Question-set proposal](../validation/bi-ux/zh-TW-ai-testing.png) | [Question-set proposal](../validation/bi-ux/en-ai-testing.png) |
| Dashboard settings | [Analysis proposal](../validation/bi-ux/zh-TW-ai-dashboard.png) | [Analysis proposal](../validation/bi-ux/en-ai-dashboard.png) |
