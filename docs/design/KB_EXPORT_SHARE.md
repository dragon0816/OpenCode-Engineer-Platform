# Published knowledge export and Share Platform

This design implements the 2026-11-25 published knowledge decision. Capabilities owns the file workflow and imported publications. The BI builder links its publish summary to the same download operation.

## `.oepkb` format 1

The archive is a binary frame with no compression or filesystem extraction. It starts with the ASCII magic `OEPKB/1\n`, followed by a four-byte big-endian manifest length, the 32 raw bytes of the manifest SHA-256, then the manifest and its entries in declared order. The manifest and JSON entries use UTF-8 and the core knowledge canonical JSON encoding. A manifest identifies the archive format, export time, source publication revision, producing plugin version when the publication recorded it, vault and domain classification, and each entry's name, byte length and SHA-256. The maximum archive size is 64 MiB and the maximum manifest size is 1 MiB.

The required entries are `publication.json` (core published snapshot), `benchmarks.json` (saved question sets), and `domains.json` (published domain definitions and labels). The snapshot supplies schema identity, version and document, published cards and relationships, source references and locators, excerpt text, hashes, and declarative Dashboard definitions. The excerpt itself is the citation verification input. Historical publications created before provenance was captured carry a null plugin version. Source hashes identify the original where available. Optional `original/<sha256>` entries contain only referenced, verified UTF-8 originals retained by the core upload store and explicitly selected for export. Package imports retain their included originals for re-export. The package skips draft reviews, repository history, unrelated uploads, and runtime or plugin configuration.

The reader verifies the frame, manifest digest, supported version, canonical manifest, entry sizes and all entry digests before parsing JSON payloads. It verifies the snapshot's schema and passage checksums, and validates references and optional originals. The frame uses unkeyed SHA-256 for integrity. A producer can create a different, consistently hashed package, so publisher identity requires a separate trust decision. Export rejects detected credential material instead of modifying cited text. Local source paths are reduced to display locators. The distribution file is readable by its recipient and carries an explicit confidential marker when the vault or an included domain is confidential.

An approved review can also be exported before it is used or published (「匯出離線檔」, DECISIONS 2026-12-01). The file is the same format 1 package of the edition the review would publish, with revision `review-<sha256(review id)>`. The export time is pinned as that edition's publication time, so a later local use or publication of the review is the same edition.

Core import gives the source vault a namespaced local identity, preserves publication revision and provenance, and rejects different edition content under a previously imported revision. Re-export time and optional originals are excluded from edition identity. Exact retries leave the active receipt intact. Newer revisions activate with model access and assistant binding cleared. Removal withdraws the active receipt and access while retaining revisions and evidence. Importing a withdrawn edition again still requires the owner's explicit action. Imports use the ordinary core citation index. Schema and Dashboard definitions stay as inert data in the receiving core. Assistant binding and model consent are separate post-import actions.

HTML attachments on cards and the Dashboard are not part of the `.oepkb` file or the Git edition: older readers refuse unknown entries. When an edition is published to a Git remote or the Knowledge Service, its attachments go on the companion branch `oep-attachments/<branch>`, bound to the edition by repository, revision and payload digest. See DECISIONS 2026-12-08 (HTML attachments: implementation choices).

## AEP contract mapping

Contract reviewed at [AEP 861d0c0](https://github.com/dragon0816/agentic-engineering-platform/tree/861d0c0ca0813073f3944d4aff88818980beff2a).

| AEP contract | OEP behavior |
| --- | --- |
| `src/knowledge/package.py` portable Wiki | Preserve existing install support. The contract has Wiki and raw file paths and serves already published packages. |
| `src/control_plane/member_http.py`, `submissions.py` and `src/host_runtime/platform_publish.py` | Member manifest submission accepts Skill and Workflow. BI uses `bi-datasets/publish` and the same member submissions and withdrawal routes. |
| `src/control_plane/bi_datasets.py` and `bi_dataset_audit` | First version of a name is reviewed. Later versions publish immediately. Use a deterministic edition-specific dataset name so each OEP edition enters review. The platform records its own submission and decision events. Pending submissions can be withdrawn. Approved assets follow platform ownership and visibility controls. |
| `src/host_runtime/shared_platform.py` | Reuse the existing pinned Member Portal and Bridge endpoints, DPAPI-backed credentials, offline catalog cache and Bridge selection. |

The Member Portal rejects private BI datasets. OEP starts with Private selected and sends no content in that mode. The owner can explicitly select Team and confirm both classification and redistribution rights. OEP does not offer organization or public submission. Vault or domain confidentiality blocks submission server-side regardless of UI state. Only an edition without optional originals is eligible.

The AEP upload format is a strict gzip `aep-bi-dataset-snapshot/1`. OEP maps the portable manifest and its JSON sections to typed transfer records in that snapshot, with UTF-8 text and the original OEP content hashes preserved. AEP reviewers see the dataset summary and record counts. OEP checks the catalog artifact hash, AEP content digest and stamped publication identity, then reconstructs the archive and runs the same core validation as file import. The AEP transport caps dataset archives at 20 MiB or the configured platform limit, whichever is lower. Native BI tools see transfer records. The reviewed member route supports team visibility. Member withdrawal applies to pending requests.
