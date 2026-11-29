# Attribution: ai-estimates

OEP bundles this third-party Skill as a default Skill. It is redistributed under its upstream license.

- Upstream project: https://github.com/alvinunreal/oh-my-opencode-slim
- Pinned commit: `45e2de3e607d61d43f2fc5c4ccedb6427bcd4127`
- Upstream folder: [`src/skills/ai-estimates`](https://github.com/alvinunreal/oh-my-opencode-slim/tree/45e2de3e607d61d43f2fc5c4ccedb6427bcd4127/src/skills/ai-estimates)
- License: MIT. The full text is in `LICENSE` in this folder.
- Copyright: Copyright (c) 2025 (oh-my-opencode-slim, alvinunreal and contributors)

## Local changes

- The `description` value in the frontmatter is put in double quotes, because it contains ": " and strict YAML parsers, such as OEP's Skill loader, reject it otherwise. The text is unchanged.

## Files

| File | Upstream file | Upstream SHA-256 | Change |
| --- | --- | --- | --- |
| `SKILL.md` | `src/skills/ai-estimates/SKILL.md` | `84d821eefb21f2291edc68e39666778d87fe83d5ff80258e1ae879bc57b80111` | frontmatter description quoted so strict YAML parsers accept it (text unchanged) |
| `LICENSE` | - | - | added by OEP: copy of upstream `LICENSE` |
