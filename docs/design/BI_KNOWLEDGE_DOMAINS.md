# BI knowledge domains

AEP uses schema `domains` and `meta:home:<id>` to define working domains. Its application source folder provides domain context for extraction, and a card can carry one or more domains through its `domain` field. The Dashboard and Cards page query by domain. `domain_assign.py` suggests homes for questions and analysis panels, using explicit context, name matches and a reason the owner can inspect. `domain_reach.py` uses card domains to scope AEP's Git-based publication checks. OEP retains its existing knowledge-base-wide benchmark and approval gates. [AEP design](https://github.com/dragon0816/agentic-engineering-platform/blob/861d0c0ca0813073f3944d4aff88818980beff2a/docs/design/BI_KNOWLEDGE_BASE.zh-TW.md)

| AEP | OEP |
| --- | --- |
| Schema domains and home metadata | A knowledge base has a registry of stable domain IDs and editable display names. New bases use the export or schema domains when available and otherwise start with AIDC, Aerospace, Robotics and Wireless. Owners can supply their own initial names. |
| Source's application folder | Each conversion can carry a domain hint or use Auto. The hint applies to the conversion and candidate cards, and can be changed per candidate. Scheduled intake uses Auto. |
| Schema-constrained extraction and review | Auto considers the candidate's verified source quotes and accepts a single known domain match. Ambiguous or absent evidence yields Unclassified. The assignment records the rule and matching names. Candidate and review editors allow an owner override. |
| Domain-aware Dashboard, Cards and query | Dashboard reports counts by domain. Dashboard and Cards support a domain filter. Drafts and publications carry the assignment and BI query results expose its name for citations. An imported card with several AEP domains remains visible under each. |

Domain IDs are scoped to a knowledge base and survive name changes. The editable registry is stored alongside the existing plugin workspace data, independently of the extraction schema hash and immutable publication revisions. A card assignment stores the selected ID, the label at assignment time and its basis. Its evidence comes from the existing card passages. Published cards retain their assignment under the existing review and publication controls.

Existing workspaces, snapshots, conversion runs and pending reviews open without rewriting their content or checksums. The read path recognizes an imported `fields.domain` value (including AEP lists). Cards without a domain appear under Unclassified. Existing draft edit versions and publication parents still protect against stale edits. The registry is created lazily or on knowledge-base creation. No host database migration is required for optional JSON properties and the plugin-local registry table.

HTML conversion follows AEP's structural Markdown reader. It prefers the article inside the main region, suppresses navigation and other common page chrome, and remembers headings as segment titles. A real heading anchor remains available for citations. Paragraph locators provide a fallback. Existing stores keep their original conversion provenance and previews.

## Card structure from BI exports

AEP catalogs schema definitions under `schemas/` by ID and version. The export can carry the nested ID path or a flattened filename. OEP reads those JSON definitions locally. It prefers the export's declared schema reference and otherwise chooses the latest supported definition. A schema with several card types offers each type as a selectable template. The chosen type, its evidence fields, domains, origin filename, and original version become the knowledge base's default. The owner can select a different template in **Schema and rules**.

The field editor starts with AEP's field description format, such as `reading: Measurement, str`. The rules include the schema label, kind, and available aliases or allowed values. Gateway extraction receives those field rules as data. The labelled-text recipe uses the label and aliases to locate quoted values. OEP also reads its original `field = Label` entries. OEP keeps its verbatim-evidence rule and its compact card field representation.

The manual importer accepts the BI export root or its `schemas` directory and resolves both to the same schema paths. Both selections use OEP's repository path and file identity checks. The Windows chooser describes the two accepted locations, and the panel explains them when a selection has no usable definition.

The domain manager, source domain hint, card structure review, and candidate assignment open in the right-hand attachment panel. The main view shows the source, effective assignment, reason, and build results.
