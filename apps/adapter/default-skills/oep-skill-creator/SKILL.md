---
name: oep-skill-creator
description: Draft, check, test and submit an Agent Skill for OEP from a description, SOP or example. Use when the owner wants reusable assistant instructions or wants to change an installed Skill.
license: MIT
---

# Create an OEP Skill

Determine the task, the trigger, the inputs and the expected result. Ask about missing details that would change the instructions.

Read the format with `oep_capability_format` (`kind: "skill"`) and the installed Skills with `oep_capability_catalog`.

Start a draft with `oep_build_write`: `kind: "skill"`, a lowercase-kebab-case `name`, `path: "SKILL.md"`. To change an installed Skill, use `kind: "skill"` with `revise` set to its name instead of `name`; only `SKILL.md` changes in a revision. `SKILL.md` is UTF-8 with YAML frontmatter containing `name` (equal to the build name) and `description` (1–1024 characters saying when to use the Skill). Put the steps, checks and an example with synthetic inputs in the Markdown body. Put optional reference material in neighboring files and refer to them with relative paths.

Make sure each operation the Skill asks for corresponds to an OEP tool the intended assistant can actually use. When the Skill needs checkable behavior, add `tests/test_<name>.py` that run in the sandbox.

Run `oep_build_check` and fix every finding. Run `oep_build_trial` (it runs the tests, or confirms the draft when there are none). Then call `oep_build_submit` with a short summary and the cases you did not cover. The owner reviews it on the local OEP screen: a new Skill opens the import review, a revision opens the revision panel. Tell the owner which assistants you suggest enabling it for; the owner decides. You cannot install or approve it, and never claim it is installed until `oep_build_status` shows the review as applied.

This OEP guide follows the authoring and review flow in AEP's `aep-skill-creator`.
