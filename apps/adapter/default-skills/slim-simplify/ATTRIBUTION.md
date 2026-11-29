# Attribution: slim-simplify

OEP bundles this third-party Skill as a default Skill. It is redistributed under its upstream license.

- Upstream project: https://github.com/alvinunreal/oh-my-opencode-slim
- Pinned commit: `45e2de3e607d61d43f2fc5c4ccedb6427bcd4127`
- Upstream folder: [`src/skills/simplify`](https://github.com/alvinunreal/oh-my-opencode-slim/tree/45e2de3e607d61d43f2fc5c4ccedb6427bcd4127/src/skills/simplify) (upstream Skill name `simplify`)
- License: MIT. The full text is in `LICENSE` in this folder.
- Copyright: Copyright (c) 2025 (oh-my-opencode-slim, alvinunreal and contributors)
- The upstream README states that this Skill is adapted from Addy Osmani's code-simplification Skill. That project is https://github.com/addyosmani/agent-skills (MIT, Copyright (c) 2025 Addy Osmani); its license text is included in `LICENSE`.

## Local changes

- The upstream Skill `simplify` is renamed to `slim-simplify` (folder and frontmatter name) to avoid name collisions.
- `SKILL.md` starts with an OEP note on how the Skill applies inside OEP; the upstream text follows unchanged.

## Files

| File | Upstream file | Upstream SHA-256 | Change |
| --- | --- | --- | --- |
| `README.md` | `src/skills/simplify/README.md` | `30e479208ff37a348388284f434fde6b9ca9cbf704c56f21781b6175021cc7ad` | unchanged |
| `SKILL.md` | `src/skills/simplify/SKILL.md` | `29e126c20e8310fad21bd0db5fe4225c88538aa8585b1efbc9726a684643cf10` | OEP note added above the upstream text; frontmatter name changed from `simplify` to `slim-simplify` |
| `codemap.md` | `src/skills/simplify/codemap.md` | `e9ecd0194d2a938cfa390e854be7f61efb2f85dfcb47e9b158fd9c6d9e602ed5` | unchanged |
| `LICENSE` | - | - | added by OEP: upstream licenses of both projects |
