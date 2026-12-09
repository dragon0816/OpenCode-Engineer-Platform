---
name: oep-plugin-developer
description: Design, build, validate, and review OEP v1 plugins and companion Skills. Use when an author asks what OEP supports, wants to start a plugin from the Hello template, or needs to test, package, upgrade, or hand off an OEP plugin. 可用於規劃、開發、測試和交付 OEP 外掛。
---

> **Moved:** plugin authoring now lives in [OEP-plugin](https://github.com/dragon0816/OEP-plugin) (SDK, templates, developer Skill and docs). When working in an OEP-plugin checkout, use its skills/oep-plugin-developer instead; this copy is kept for reference.

# Develop an OEP plugin

Use these instructions for OEP 1.0.14. Check the target checkout when the release differs. In OEP, answer in the author's language and use `oep_file_read` with this Skill name and a `references/` path to open a reference. In a coding workspace, read the files directly. The OEP checkout provides `apps/app-sdk/templates/hello`, the packaging commands, and the host tests.

## Pick supported components

- Use host-rendered bilingual pages and panels plus a controlled Python 3.12 worker for a small tool. Generic actions start jobs and display progress or review links. They have no arbitrary form or result renderer and accept no custom HTML, JS, CSS, routes, or host code.
- Deliver assistant Skills and Workflows as separate Capabilities imports. Plugin `skills` and `workflows` declarations only receive package validation. Leave those arrays empty. Collections are metadata, and review types and data schemas work only for the existing knowledge review flow. Use the documented RPC methods with their required permissions. `bi.*` is reserved for the bundled BI integration.
- Declare worker events in the manifest before calling `oep_plugin.post_event`. Let the owner review the event types, handlers and importance during installation. See [event mailbox](references/events.md).
- For local development packages, OEP uses explicit local consent and archive SHA-256 integrity. Verify the target's policy before installing or handing off an unsigned development archive.

## Build and verify

1. Copy the Hello template. Choose a stable publisher namespace, namespace every component under its plugin ID, and give the package and each component a SemVer. Define a tested OEP compatibility range and request the smallest permissions needed. Use [manifest](references/manifest.md) and [permissions](references/permissions.md).
2. Implement and test the smallest useful path. Keep worker I/O bounded, use selected sources or approved brokers only, and exclude secrets and real data. Keep data within plugin ownership. Preserve old data formats across upgrades and rollbacks. Use [worker protocol](references/worker.md) and [page and panel contract](references/pages.md). Provide `zh-TW` and `en` strings, keyboard access, usable focus, and clear feedback at narrow widths.
3. Test worker logic with synthetic data and verify installation, permissions, cancellation and the user-visible outcome in a disposable Windows OEP profile. Test supported upgrades and rollbacks with synthetic prior data. Use [testing](references/testing.md).
4. Run `npm run plugin:validate -- <dir>` and `npm run plugin:pack -- <dir>` from the checkout. Inspect the digest and manifest. Locally install only where the target policy allows it. Use [packaging and signing](references/packaging.md).
5. Complete the [pre-submission checklist](references/review.md) and hand the source, archive, digest and test evidence to the OEP maintainers. Submit for official signing only when the target release has a maintained signing process. Keep signing keys and production data out of the workspace and submission.
