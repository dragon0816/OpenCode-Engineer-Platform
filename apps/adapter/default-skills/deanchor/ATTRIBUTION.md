# Attribution: deanchor

OEP bundles this third-party Skill as a default Skill. It is redistributed under its upstream license.

- Upstream project: https://github.com/alvinunreal/oh-my-opencode-slim
- Pinned commit: `45e2de3e607d61d43f2fc5c4ccedb6427bcd4127`
- Upstream folder: [`src/skills/deanchor`](https://github.com/alvinunreal/oh-my-opencode-slim/tree/45e2de3e607d61d43f2fc5c4ccedb6427bcd4127/src/skills/deanchor)
- License: MIT. The full text is in `LICENSE` in this folder.
- Copyright: Copyright (c) 2025 (oh-my-opencode-slim, alvinunreal and contributors)

## Local changes

- The `description` value in the frontmatter is put in double quotes, because it contains ": " and strict YAML parsers, such as OEP's Skill loader, reject it otherwise. The text is unchanged.

## Files

| File | Upstream file | Upstream SHA-256 | Change |
| --- | --- | --- | --- |
| `SKILL.md` | `src/skills/deanchor/SKILL.md` | `3eef2b5c116848ea84272b78d9fc6e90757b2f31f93187ac6c021a82eb751667` | frontmatter description quoted so strict YAML parsers accept it (text unchanged) |
| `LICENSE` | - | - | added by OEP: copy of upstream `LICENSE` |
