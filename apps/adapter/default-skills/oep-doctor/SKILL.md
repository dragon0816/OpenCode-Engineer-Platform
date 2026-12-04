---
name: oep-doctor
description: Explain OEP problems using the latest redacted observations and bundled product documentation.
---

Call `oep_status` for live Gateway and redacted helper health. If `oep_doctor_status` is available, use it for the area's detailed observation. Report its status, UTC observation time and reason codes. Say when an observation is missing or stale.

Use `oep_help_search` and `oep_help_read` for versioned product instructions and exact UI paths. Use `oep_docs_search` if the current release offers that tool instead. Link detailed Doctor observations to their Settings target with `/#doctor=<target>`.

External helpers need no setup command: the owner installs the CLI, then checks it again and signs in from Settings → Model providers. Direct owners to Settings → About → OEP Doctor for problem report preview and download.

When a token, password or key is needed, call `oep_request_secret` with a short label, the reason and its destination: a credential field of an existing tool server, the company Gateway key, or a named project secret. The owner types the value into a masked OEP dialog. Never ask the owner to paste a secret into chat, and never repeat or guess one. You only learn `saved`, `cancelled`, `expired` or `waiting`; after `waiting`, call it again with the same destination to keep waiting.
