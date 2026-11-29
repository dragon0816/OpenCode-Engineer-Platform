# OEP Skill build format

A Skill build is a folder with `SKILL.md` and optional reference files.

```markdown
---
name: test-report-reader
description: Read the lab's synthetic test reports and summarize failures. Use when the owner asks about a test report.
---

# Read a test report

1. Ask for the report file if none is attached.
2. Profile it with oep_python and oep_logkit before extracting anything.
3. ...
```

Rules:

- `name`: 1–64 lowercase letters, digits or hyphens, equal to the build name. `description`: 1–1024 characters saying when to use it.
- The body says when to use the Skill, the steps, the checks and an example with synthetic data.
- Reference files (`.md`, `.txt`, `.json`, `.csv`, `.yaml`) are readable with `oep_file_read` (skill and resource).
- Name only OEP tools that exist (`oep_capability_catalog` and your own tool list). The check rejects unknown `oep_*` names.
- Optional tests: `tests/test_<name>.py` files run in the sandbox during `oep_build_trial`, with the build under
  `input/build/` and trial inputs under `input/`. Raise an exception (for example `assert`) to fail the case.
- To change an installed Skill, start with `oep_build_write` kind `skill`, `revise` set to the Skill name, path `SKILL.md`.
  Only `SKILL.md` can change in a revision.

Loop: write → `oep_build_check` → `oep_build_trial` → `oep_build_submit`. A new Skill opens the owner's import review;
a revision opens the existing revision panel. The owner installs or approves it and decides which assistants get it.
