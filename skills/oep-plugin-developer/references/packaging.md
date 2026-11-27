# Packaging, local installation and handoff

From the OEP checkout run:

```powershell
npm run plugin:validate -- <source-directory>
npm run plugin:pack -- <source-directory>
```

The packer derives `files` from the payload, validates the archive with the host parser, and prints the archive SHA-256. The default path is `dist/plugins/<id>-<version>-unsigned-dev.oepplugin`. An explicit second argument can select a fresh `.oepplugin` output path in an existing directory. Keep development outputs local. Build from clean source and bump the version for changes, since the host tracks identity by ID, version and accepted digest.

On OEP 1.0.12, the owner can install the unsigned file in a disposable profile through **Capabilities → Plugins**, see the self-declared publisher and requested permissions, and confirm local trust. The preview expires after five minutes. A compatibility mismatch requires a separate confirmation. Rebuild against a tested compatibility range before using the package. An archive's digest detects byte changes against the accepted copy but cannot prove the publisher's identity.

The original signing plan is superseded by the local-trust decision for this release. There is no official signing command or developer-key trust mode. `manifest.sig` is a reserved optional entry with no verification effect. Omit it and omit `signingKeyId`. Never claim an unsigned pack is officially signed. Where a deployment requires signatures, stop at validation or use an officially accepted build from its maintainers. Do not alter host validation, trust roots, or permissions. For an official review or future signing process, hand off the source revision, exact candidate bytes and SHA-256, tested compatibility, permission rationale and migration/test evidence to OEP maintainers; use only their published signing process when available.

The authoring Skill itself imports as a separate ZIP. Build it with `npm run skill:pack:plugin-developer`, choose `dist/skills/oep-plugin-developer.zip` under **Capabilities → Skill → Install Skill from ZIP**, and enable it for the intended assistant. The Skill ZIP needs one `SKILL.md` at its root or within a single wrapper folder, with valid YAML `name` and `description` and a nonempty body. Keep supporting text files in `references/` and do not include secrets or credentials. The Skill folder can also be selected through the host's local folder picker on allowed paths.
