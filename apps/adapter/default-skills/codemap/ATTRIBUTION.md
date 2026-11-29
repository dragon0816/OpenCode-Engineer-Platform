# Attribution: codemap

OEP bundles this third-party Skill as a default Skill. It is redistributed under its upstream license.

- Upstream project: https://github.com/alvinunreal/oh-my-opencode-slim
- Pinned commit: `45e2de3e607d61d43f2fc5c4ccedb6427bcd4127`
- Upstream folder: [`src/skills/codemap`](https://github.com/alvinunreal/oh-my-opencode-slim/tree/45e2de3e607d61d43f2fc5c4ccedb6427bcd4127/src/skills/codemap)
- License: MIT. The full text is in `LICENSE` in this folder.
- Copyright: Copyright (c) 2025 (oh-my-opencode-slim, alvinunreal and contributors)

## Local changes

- `SKILL.md` starts with an OEP note on how the Skill applies inside OEP; the upstream text follows unchanged.
- Executable helper scripts are kept as readable source with a `.txt` suffix. OEP never runs them.
- Some upstream files are not bundled; see "Not bundled" below.

## Files

| File | Upstream file | Upstream SHA-256 | Change |
| --- | --- | --- | --- |
| `README.md` | `src/skills/codemap/README.md` | `fab8e2159592b290b5615f2b234082f5c1d4283a538df9f9542afa841c76fa0b` | unchanged |
| `SKILL.md` | `src/skills/codemap/SKILL.md` | `d03151f3243902c1624a7353cb47db93f7dc59f21122982d79539483eda5f1ee` | OEP note added above the upstream text |
| `codemap.md` | `src/skills/codemap/codemap.md` | `798fb690cfa74cbcf850588304dc332d56c18bc8418d0b2ee6ddf2516963edc4` | unchanged |
| `scripts/codemap.mjs.txt` | `src/skills/codemap/scripts/codemap.mjs` | `a6e59ec16f7b7e5de185a9cf35933c23e94dfaab3389a99eed66a7ece3c1fdb5` | renamed with a `.txt` suffix: readable source, not executed by OEP |
| `LICENSE` | - | - | added by OEP: copy of upstream `LICENSE` |

## Not bundled

| Upstream file | Upstream SHA-256 | Reason |
| --- | --- | --- |
| `src/skills/codemap/scripts/codemap.test.ts` | `bd94813c7545a1fe0fa46f2c8967cb7b3d8531b78e7ff313d923cabad996d569` | Upstream unit test for the helper script (needs Bun); not part of the Skill instructions. |
