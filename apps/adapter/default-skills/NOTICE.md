# Bundled Hermes attribution

AEP source commit 861d0c0ca0813073f3944d4aff88818980beff2a. Each SKILL.md retains its author and licence frontmatter. The Office skill directories retain their upstream LICENSE. The other Hermes skill directories include the upstream Hermes MIT licence.

The GitHub authentication reference omits the user information embedded in an example URL. The bundle includes Markdown resources and templates.

| Skill | Hermes source | Version | Licence | Authors |
|---|---|---|---|---|
| hermes-test-driven-development | software-development/test-driven-development | 1.1.0 | MIT | Hermes Agent (adapted from obra/superpowers) |
| hermes-systematic-debugging | software-development/systematic-debugging | 1.1.0 | MIT | Hermes Agent (adapted from obra/superpowers) |
| hermes-grounded-citations | research/grounded-citations | 1.2.0 | MIT | Hermes Agent + Teknium |
| hermes-docx | productivity/docx | 1.1.0 | MIT | Nous Research |
| hermes-pdf | productivity/pdf | 1.1.0 | MIT | Nous Research |
| hermes-xlsx | productivity/xlsx | 1.1.0 | MIT | Nous Research |
| hermes-powerpoint | productivity/powerpoint | 1.1.0 | MIT | Nous Research |
| hermes-github | software-development/github | 2.0.0 | MIT | Ben Barclay (benbarclay), Hermes Agent |
| hermes-computer-use | autonomous-ai-agents/computer-use | 2.1.0 | MIT | Francesco Bonacci (f-trycua), Hermes Agent |

# Bundled upstream Skills (since OEP 1.0.18)

OEP 1.0.18 adds 21 third-party Skills as default Skills, taken from public repositories at pinned commits. Each Skill folder holds a `LICENSE` with the upstream license text and an `ATTRIBUTION.md` with the source, the pinned commit, the SHA-256 of every upstream file, the local changes and the files left out. `third-party-skills.json` records the same data for tools and tests; `scripts/skills/vendor-default-skills.mjs` regenerates the folders from the extracted upstream archives without network access.

Local changes are limited to an OEP note at the top of some `SKILL.md` files (how the Skill applies to OEP's built-in agent, which has no terminal in this version), the rename of `simplify` to `slim-simplify`, the removal of hook commands from the `planning-with-files` frontmatter, and helper scripts kept as readable `.txt` source that OEP never runs. The upstream text below each note is unchanged.

| Skill | Source | Pinned commit | License | Copyright |
|---|---|---|---|---|
| oh-my-opencode-slim, clonedeps, codemap, worktrees, deepwork, reflect, verification-planning, step-back, slim-simplify (upstream `simplify`), deanchor, ai-estimates | alvinunreal/oh-my-opencode-slim `src/skills/` | 45e2de3e607d61d43f2fc5c4ccedb6427bcd4127 | MIT | Copyright (c) 2025; slim-simplify also carries the MIT notice of Addy Osmani, whose code-simplification Skill it adapts |
| frontend-design | anthropics/skills `skills/frontend-design/` | e4bb5d960d87126ff3b3a8af1a104b7db67560ba | Apache-2.0 | Anthropic; bundled unchanged with its `LICENSE.txt` |
| planning-with-files | OthmanAdi/planning-with-files `skills/planning-with-files/` | fcd8e8c6657043b540e92665af2dff56237aa221 | MIT | Copyright (c) 2026 Ahmad Adi |
| verification-before-completion, requesting-code-review, receiving-code-review, writing-plans, executing-plans | obra/superpowers `skills/` | 22f0b463e7a5e579904dd6211a520321035526f7 | MIT | Copyright (c) 2025 Jesse Vincent |
| security-and-hardening, deprecation-and-migration, incremental-implementation | addyosmani/agent-skills `skills/` | e997ac5b9a74eab332d5e9793bb38a38c8cfdd74 | MIT | Copyright (c) 2025 Addy Osmani |

Files left out: the `scripts/` hook helpers and `evals/` of planning-with-files, and the unit test `scripts/codemap.test.ts` of codemap. They are listed with their hashes in each `ATTRIBUTION.md`.

The Hermes debugging Skill gains four superpowers reference files from `skills/systematic-debugging/` at the same superpowers commit: `root-cause-tracing.md`, `defense-in-depth.md`, `condition-based-waiting.md` with its example (`condition-based-waiting-example.ts.txt`), and `find-polluter.sh` as readable source (`find-polluter.sh.txt`). Their MIT license is in `hermes-systematic-debugging/references/SUPERPOWERS-LICENSE` and their hashes in `references/ATTRIBUTION.md`. An upgrade adds them only to a Hermes debugging Skill that is still the unedited 1.0.17 copy.
