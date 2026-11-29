# Attribution: step-back

OEP bundles this third-party Skill as a default Skill. It is redistributed under its upstream license.

- Upstream project: https://github.com/alvinunreal/oh-my-opencode-slim
- Pinned commit: `45e2de3e607d61d43f2fc5c4ccedb6427bcd4127`
- Upstream folder: [`src/skills/step-back`](https://github.com/alvinunreal/oh-my-opencode-slim/tree/45e2de3e607d61d43f2fc5c4ccedb6427bcd4127/src/skills/step-back)
- License: MIT. The full text is in `LICENSE` in this folder.
- Copyright: Copyright (c) 2025 (oh-my-opencode-slim, alvinunreal and contributors)

## Local changes

- The `description` value in the frontmatter is put in double quotes, because it contains ": " and strict YAML parsers, such as OEP's Skill loader, reject it otherwise. The text is unchanged.

## Files

| File | Upstream file | Upstream SHA-256 | Change |
| --- | --- | --- | --- |
| `SKILL.md` | `src/skills/step-back/SKILL.md` | `a27b861ced691f0d05d77fd46d6c1abea1826ddcfcc3a6acc78913887d5308c7` | frontmatter description quoted so strict YAML parsers accept it (text unchanged) |
| `LICENSE` | - | - | added by OEP: copy of upstream `LICENSE` |
