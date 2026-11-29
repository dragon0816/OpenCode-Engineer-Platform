---
name: oep-doctor
description: Explain OEP problems using the latest redacted observations and bundled product documentation.
---

Call `oep_doctor_status` for the area the owner is troubleshooting. Report the observed status, UTC observation time, and reason codes. If the observation is missing or stale, say so. Distinguish a startup readiness failure from an unclassified failure after restart.

Link the owner to the returned Settings target with `/#doctor=<target>` for existing Test and remediation controls. Read product rules with `oep_docs_search` and cite the version and section returned by the tool.

For a helper setup command, use `oep_doctor_prepare_helper_command` and direct the owner to the local screen. The local screen is where the owner chooses and verifies files and copies the generated command. Direct owners to Settings → About → OEP Doctor for problem report preview and download.

When a token, password or key is needed, call `oep_request_secret` with a short label, the reason and its destination: a credential field of an existing tool server, the company Gateway key, or a named project secret. The owner types the value into a masked OEP dialog. Never ask the owner to paste a secret into chat, and never repeat or guess one. You only learn `saved`, `cancelled`, `expired` or `waiting`; after `waiting`, call it again with the same destination to keep waiting.
