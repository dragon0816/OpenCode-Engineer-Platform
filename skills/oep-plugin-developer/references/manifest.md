# OEP 1.0.14 manifest

Start with `apps/app-sdk/templates/hello/manifest.json` in the OEP checkout. The source manifest excludes `files`. The packer creates it from `payload/` with relative `path`, byte `size` and lowercase SHA-256 `sha256` for every file. The package has a root `manifest.json` and the `payload/` file entries. `manifest.sig` is reserved in this release. `signingKeyId` is an unknown field.

The required top-level fields are `format` (`oep.plugin/v1`), `id`, `version`, `publisher`, `oepCompatibility`, `permissions`, `components` and generated `files`. `name` is an optional object with both `zh-TW` and `en` keys. Set it for a UI-facing plugin. `publisher` is a self-declared label. Optional `category` is `knowledge-building`, `workflow-automation`, `channels`, `dashboard` or `tools`. `oepCompatibility` is a SemVer range. Use narrow, tested ranges and maintain compatibility evidence by release.

Use the optional top-level `events` list to declare the events a worker can send. Each declaration identifies its handler and appears in the installation consent screen. See the [event mailbox contract](events.md).

Plugin IDs use two to four dot-separated lowercase segments such as `example.hello`. Segments start with a letter, then use letters, digits or hyphens, with at most 30 characters each. Component IDs start with the exact plugin ID followed by a dot and use lowercase alphanumeric tokens separated by single dots or hyphens. Each component ID is unique across the package. Preserve IDs across releases, declare SemVer for each, and bump versions for changed behavior. A changed archive needs a new package version.

Include all eight arrays in `components`. Use `[]` when unused.

| Array | Fields per entry | What the release does |
| --- | --- | --- |
| `skills`, `workflows` | `id`, `version`, `entry` pointing to a JSON object | Checks shape only. Use separate Capabilities imports. |
| `pythonWorkers` | `id`, `version`, `.py` `entry`, optional `dependencies` and `timeoutMs` | Runs via a granted page or host job. Dependencies are `{distribution,module}` pairs available from the host Python environment. Timeout is 1,000–600,000 ms, default 120,000. |
| `pages`, `panels` | `id`, `version`, JSON `entry`, `titleKey`, `strings` with `zh-TW` and `en` JSON paths | Validates and renders a fixed declarative view. |
| `dataSchemas` | `id`, `version`, JSON `entry` | `drafts.create` uses the document's `fields` with the OEP knowledge review store. There is no general datastore schema API. |
| `reviewTypes` | `id`, `version`, `schema` referencing a local declared schema | Can submit evidence-backed knowledge review items with the relevant grants. |
| `collections` | `id`, `version`, `schema`, `uniqueKey`, `readScope`, `writeScope`, Boolean `requiresReview` | Both scopes must be `plugin-workspace`. This is declaration metadata. Collection CRUD, uniqueness, and automated review enforcement are unavailable. |

Use UTF-8 JSON with unique keys and supported fields. Use forward-slash relative ASCII paths with safe components; reject traversal, reserved Windows paths, device names, alternate data streams, case collisions, links and credentials. The host limits the archive to 16 MiB, expanded content to 32 MiB, manifest and view JSON to 128 KiB each, each payload file to 8 MiB, and the file list to 256. Leave room for ZIP overhead. Use the repo packer so ZIP headers and file hashes match the host parser.

Treat IDs, schema versions and published data as stable contracts. OEP requires an unchanged data contract on upgrade, including schema bytes and versions and collection and review declarations. Rollback selects the prior verified, compatible package while retaining stored data. OEP has no author migration hooks or plugin SQL. Document any private file format, keep reads compatible in both directions for the retained version, and make transforms deterministic and repeatable. Test against synthetic data from the previous version before changing stored output. Escalate incompatible changes to the maintainers before release.
