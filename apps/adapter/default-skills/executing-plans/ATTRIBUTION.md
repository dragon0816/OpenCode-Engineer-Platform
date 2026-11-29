# Attribution: executing-plans

OEP bundles this third-party Skill as a default Skill. It is redistributed under its upstream license.

- Upstream project: https://github.com/obra/superpowers
- Pinned commit: `22f0b463e7a5e579904dd6211a520321035526f7`
- Upstream folder: [`skills/executing-plans`](https://github.com/obra/superpowers/tree/22f0b463e7a5e579904dd6211a520321035526f7/skills/executing-plans)
- License: MIT. The full text is in `LICENSE` in this folder.
- Copyright: Copyright (c) 2025 Jesse Vincent

## Local changes

- `SKILL.md` starts with an OEP note on how the Skill applies inside OEP; the upstream text follows unchanged.
- Executable helper scripts are kept as readable source with a `.txt` suffix. OEP never runs them.

## Files

| File | Upstream file | Upstream SHA-256 | Change |
| --- | --- | --- | --- |
| `SKILL.md` | `skills/executing-plans/SKILL.md` | `deaf176fa179827e80f2ea3101db3ea90fdf562ebef340eba761e4687940f5f5` | OEP note added above the upstream text |
| `scripts/task-done.txt` | `skills/executing-plans/scripts/task-done` | `ac0b5ebafc7d471507b7e94d88da77a11f187ba277c8d48fefaf8ff3e4fee50e` | renamed with a `.txt` suffix: readable source, not executed by OEP |
| `scripts/task-start.txt` | `skills/executing-plans/scripts/task-start` | `4ae7ce3b6777c3240af786197836a6b4bbf3b0ee831c25f147c149ea8db54a21` | renamed with a `.txt` suffix: readable source, not executed by OEP |
| `LICENSE` | - | - | added by OEP: copy of upstream `LICENSE` |
