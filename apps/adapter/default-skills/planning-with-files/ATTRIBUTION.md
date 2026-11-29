# Attribution: planning-with-files

OEP bundles this third-party Skill as a default Skill. It is redistributed under its upstream license.

- Upstream project: https://github.com/OthmanAdi/planning-with-files
- Pinned commit: `fcd8e8c6657043b540e92665af2dff56237aa221`
- Upstream folder: [`skills/planning-with-files`](https://github.com/OthmanAdi/planning-with-files/tree/fcd8e8c6657043b540e92665af2dff56237aa221/skills/planning-with-files)
- License: MIT. The full text is in `LICENSE` in this folder.
- Copyright: Copyright (c) 2026 Ahmad Adi

## Local changes

- `SKILL.md` starts with an OEP note on how the Skill applies inside OEP; the upstream text follows unchanged.
- The upstream frontmatter keys `user-invocable`, `allowed-tools`, `hooks` are removed. The `hooks` key declared shell commands for lifecycle hooks of other agent hosts; OEP does not run hooks.
- Some upstream files are not bundled; see "Not bundled" below.

## Files

| File | Upstream file | Upstream SHA-256 | Change |
| --- | --- | --- | --- |
| `SKILL.md` | `skills/planning-with-files/SKILL.md` | `9834c06eb49d02b8d5ab9112ec72799f9f3eefedea012179256fe1bda218583d` | OEP note added above the upstream text; frontmatter keys removed: `user-invocable`, `allowed-tools`, `hooks` |
| `examples.md` | `skills/planning-with-files/examples.md` | `450355fac69e0fac93453b6c7383c8fb9ba3470662f6c8291080028f73ce00dc` | unchanged |
| `plan-inventory.md` | `skills/planning-with-files/plan-inventory.md` | `8e93540069c7c68d5f816a8969776c6fe3d012872e508e1535b275b9000c71dd` | unchanged |
| `reference.md` | `skills/planning-with-files/reference.md` | `8f7d9cfe1971c5a32f3e5edb63ddfad73a11cc7de19d5065a6ec75fd118c0fdb` | unchanged |
| `templates/analytics_findings.md` | `skills/planning-with-files/templates/analytics_findings.md` | `cd46495d0a7d59f150f1ecc7f9528bb1b0856bec73a2d04e06f48cdb6798ec0f` | unchanged |
| `templates/analytics_task_plan.md` | `skills/planning-with-files/templates/analytics_task_plan.md` | `c58c0cff7148117a0728c136462faf256848f1e5ef9a7ed528b4f60b7a831ff9` | unchanged |
| `templates/findings.md` | `skills/planning-with-files/templates/findings.md` | `bb9237ccbf08148d7f7f23ad58fbc9bd7c879c6d0cbca1d533b5b5f21c26c529` | unchanged |
| `templates/loop.md` | `skills/planning-with-files/templates/loop.md` | `cb13b5f1030a015442a981da69fa0dc910f78f4782ebfa2fd0eac00d6e71a143` | unchanged |
| `templates/progress.md` | `skills/planning-with-files/templates/progress.md` | `28fc357000ed2b18910c4e436f0f2e02f4abf0acd29cce370a2670640974f31c` | unchanged |
| `templates/task_plan.md` | `skills/planning-with-files/templates/task_plan.md` | `3c4b61444270f689c3dab81b7113467fb87e9705175aea9c3a3b970bd4e777a3` | unchanged |
| `templates/task_plan_autonomous.md` | `skills/planning-with-files/templates/task_plan_autonomous.md` | `667c23bb2efe40c86ea8d14680bb17be9dba88134f121a42dfbc96a3c2d79d1f` | unchanged |
| `LICENSE` | - | - | added by OEP: copy of upstream `LICENSE` |

## Not bundled

| Upstream file | Upstream SHA-256 | Reason |
| --- | --- | --- |
| `skills/planning-with-files/evals/planning-with-files.eval.yaml` | `db36519607e8529220c54764d627f5d906e542ad7de21a3713af23342cf84899` | Upstream evaluation fixture; not part of the Skill instructions. |
| `skills/planning-with-files/scripts/attest-plan.ps1` | `cf1f3a311fc01b929c3b4fbf58e22b5d9cf0cb5743199f4bb3078177ee9a3fd2` | Hook and helper scripts (shell, PowerShell, Python) that run on agent lifecycle events and can read local agent session records. OEP has no lifecycle hooks and its built-in agent has no terminal, so they are not bundled. |
| `skills/planning-with-files/scripts/attest-plan.sh` | `6d5902742a9ec5507af7bb11c9f6c6702f325d547a7776876a0755e7fd85e786` | Hook and helper scripts (shell, PowerShell, Python) that run on agent lifecycle events and can read local agent session records. OEP has no lifecycle hooks and its built-in agent has no terminal, so they are not bundled. |
| `skills/planning-with-files/scripts/check-complete.ps1` | `817d8940d476cca59f3db05a8052f5b21968c10583f2aa195b167db041fed100` | Hook and helper scripts (shell, PowerShell, Python) that run on agent lifecycle events and can read local agent session records. OEP has no lifecycle hooks and its built-in agent has no terminal, so they are not bundled. |
| `skills/planning-with-files/scripts/check-complete.sh` | `d4b742a4d0a5e3e53ceb3ad51d341167f314a2a8bd09a35ee9ec738bcbb20813` | Hook and helper scripts (shell, PowerShell, Python) that run on agent lifecycle events and can read local agent session records. OEP has no lifecycle hooks and its built-in agent has no terminal, so they are not bundled. |
| `skills/planning-with-files/scripts/gate-stop.sh` | `ed4f138ccd9ec727ccc5d966a523c8f8506779d93a30ec0329282b23c511c0e6` | Hook and helper scripts (shell, PowerShell, Python) that run on agent lifecycle events and can read local agent session records. OEP has no lifecycle hooks and its built-in agent has no terminal, so they are not bundled. |
| `skills/planning-with-files/scripts/init-session.ps1` | `1d01b19bb61d91e0f68b890fdf9625bc8896591fbf9e3d3e18fb6ccca5de08ff` | Hook and helper scripts (shell, PowerShell, Python) that run on agent lifecycle events and can read local agent session records. OEP has no lifecycle hooks and its built-in agent has no terminal, so they are not bundled. |
| `skills/planning-with-files/scripts/init-session.sh` | `73a93de3c14aa3de49d98d1987d0b556e44f70d1b8339944ea0e12f466c3922e` | Hook and helper scripts (shell, PowerShell, Python) that run on agent lifecycle events and can read local agent session records. OEP has no lifecycle hooks and its built-in agent has no terminal, so they are not bundled. |
| `skills/planning-with-files/scripts/inject-plan.py` | `fc85ae3350c49ef58fd191f8e7f76f976982d3ea983113150e4559c742ca0a28` | Hook and helper scripts (shell, PowerShell, Python) that run on agent lifecycle events and can read local agent session records. OEP has no lifecycle hooks and its built-in agent has no terminal, so they are not bundled. |
| `skills/planning-with-files/scripts/inject-plan.sh` | `ba55595f7a3868bb14372c0e59be62e0e4165d46bc13abddf11d7977cbce1831` | Hook and helper scripts (shell, PowerShell, Python) that run on agent lifecycle events and can read local agent session records. OEP has no lifecycle hooks and its built-in agent has no terminal, so they are not bundled. |
| `skills/planning-with-files/scripts/ledger-append.ps1` | `d88796090a234f78ae07131e7dfe7ca6de0987d6fd5a4588fffa89bdb1d569c7` | Hook and helper scripts (shell, PowerShell, Python) that run on agent lifecycle events and can read local agent session records. OEP has no lifecycle hooks and its built-in agent has no terminal, so they are not bundled. |
| `skills/planning-with-files/scripts/ledger-append.sh` | `d918315f8b73a2a1e1dddef1c76798d1fd72f5f99644ff34115d0e7ac7e69290` | Hook and helper scripts (shell, PowerShell, Python) that run on agent lifecycle events and can read local agent session records. OEP has no lifecycle hooks and its built-in agent has no terminal, so they are not bundled. |
| `skills/planning-with-files/scripts/ledger-summary.ps1` | `faf3d27a2c26104b9e78e6aa4a923a7355a941ae6962f2ef4cb8c31aeaaee276` | Hook and helper scripts (shell, PowerShell, Python) that run on agent lifecycle events and can read local agent session records. OEP has no lifecycle hooks and its built-in agent has no terminal, so they are not bundled. |
| `skills/planning-with-files/scripts/ledger-summary.sh` | `c2b41ff5aa237675ac3b81008317e3b31841a957bfdbd83b1017f5564edbf0ea` | Hook and helper scripts (shell, PowerShell, Python) that run on agent lifecycle events and can read local agent session records. OEP has no lifecycle hooks and its built-in agent has no terminal, so they are not bundled. |
| `skills/planning-with-files/scripts/phase-status.ps1` | `14af4ffbbbb11295839cffe3fbc1970dc131d26b5e3eecf0e9775315341b9473` | Hook and helper scripts (shell, PowerShell, Python) that run on agent lifecycle events and can read local agent session records. OEP has no lifecycle hooks and its built-in agent has no terminal, so they are not bundled. |
| `skills/planning-with-files/scripts/phase-status.sh` | `364fa7568fb93efcb485468ae47033f1350c1e0a8bfb00f5857d3e07424c82a9` | Hook and helper scripts (shell, PowerShell, Python) that run on agent lifecycle events and can read local agent session records. OEP has no lifecycle hooks and its built-in agent has no terminal, so they are not bundled. |
| `skills/planning-with-files/scripts/plan-doctor.sh` | `34b7cd8caaa66a71a5d049c692ff324fff8945865404d4e255bb46949a4ed5cc` | Hook and helper scripts (shell, PowerShell, Python) that run on agent lifecycle events and can read local agent session records. OEP has no lifecycle hooks and its built-in agent has no terminal, so they are not bundled. |
| `skills/planning-with-files/scripts/resolve-plan-dir.ps1` | `e6e83b070e98b7d6c1cbccbc4e8ebc15dff3bd5fcb5515c8a6fb50fc26845f66` | Hook and helper scripts (shell, PowerShell, Python) that run on agent lifecycle events and can read local agent session records. OEP has no lifecycle hooks and its built-in agent has no terminal, so they are not bundled. |
| `skills/planning-with-files/scripts/resolve-plan-dir.sh` | `3a4cbbefb518147a34081f747e677ce228b80eca886e849c132990362314a65d` | Hook and helper scripts (shell, PowerShell, Python) that run on agent lifecycle events and can read local agent session records. OEP has no lifecycle hooks and its built-in agent has no terminal, so they are not bundled. |
| `skills/planning-with-files/scripts/session-catchup.py` | `ce8e81ff88748185d6afc82860cdfa37bf5134d92ceb7db674585e1db1a4003d` | Hook and helper scripts (shell, PowerShell, Python) that run on agent lifecycle events and can read local agent session records. OEP has no lifecycle hooks and its built-in agent has no terminal, so they are not bundled. |
| `skills/planning-with-files/scripts/set-active-plan.ps1` | `a25384724e887b8bb8e073ddcf8e2e9adea31e7c0049007b04fe7cdddad96cb9` | Hook and helper scripts (shell, PowerShell, Python) that run on agent lifecycle events and can read local agent session records. OEP has no lifecycle hooks and its built-in agent has no terminal, so they are not bundled. |
| `skills/planning-with-files/scripts/set-active-plan.sh` | `351778753db8ecb5ec4b698e2782c63b49b20b5168aebd9f1c043959c3b110bd` | Hook and helper scripts (shell, PowerShell, Python) that run on agent lifecycle events and can read local agent session records. OEP has no lifecycle hooks and its built-in agent has no terminal, so they are not bundled. |
| `skills/planning-with-files/scripts/skill-hook.sh` | `94222927ed8a8f9f4cade8cf8911059dd40fa5090b8728fde007bfbee7782cb9` | Hook and helper scripts (shell, PowerShell, Python) that run on agent lifecycle events and can read local agent session records. OEP has no lifecycle hooks and its built-in agent has no terminal, so they are not bundled. |
