# BI domain packs

Each working domain combines a definition, extraction Skills, schema choices, benchmark question sets, and a Dashboard layout. Use the selected domain in review settings and the source domain in extraction. A pack is part of its BI workspace. Existing schemas, drafts, reviews and domain overrides remain readable after upgrade.

| AEP source | OEP behavior |
| --- | --- |
| `meta:home:<id>`, schema domain definitions, and application homes | Merge definitions by domain ID and retain names, scope, descriptions and keywords. Shared library resources reach all domains. |
| `skill:<home>/<name>` and `applications/<home>/skills/` or `library/skills/` | Read the active Markdown revision and its `role`, `applies_to` and `card_types`. Offer applicable extraction Skills. Use AEP’s evidence-first extraction instructions as the fallback. Imported Skill text is guidance to the existing authorized model path. |
| `schemas/<id>@<version>.json` and the vault schema reference | Offer the latest applicable schema per card type. Keep earlier revisions available under schema history and retain a previously selected historical schema. |
| `check:question:<set>/<slug>` | Respect explicit homes, then match a named prefix or a unique domain name. Unscoped questions remain shared. Preserve required and forbidden terms when grading. Use starter questions derived from the default analysis pack when a domain has no saved questions. |
| `analysis:<slug>` and `meta:dashboard[:<home>]` | Respect order and hidden panels. An analysis with a domain parameter reaches each domain. An unscoped analysis stays on the whole-KB Dashboard unless a domain explicitly includes it. Apply supported AEP default analyses when absent. Preserve imported definitions as data. |

The working export replays committed and staged units. Read referenced files with the existing bounded repository reader. Published SQLite is a fallback for card content. Source and pack settings do not depend on an installation path or a live AEP service.

The default board includes recent signals, opportunity funnel, trend priority, and evidence coverage by type. The default question checks for source-backed cards in the working domain. Imported question sets retain their required and forbidden terms and are evaluated on verified quotations. Dashboard settings support choosing and ordering the loaded views. SQL views can calculate over the read-only `cards` and `fields` projection. The three matching stock AEP Python views use the built-in implementations. Other imported Python definitions remain available as view metadata with an unavailable result state.

## Assignment

A source domain hint takes precedence, as AEP assigns newly extracted cards to their source home. Without a hint, compare verified source passages to the defined domain names, keywords and phrases from scope and description. Report the matched term and its passage. A unique match is assigned. Multiple matches or no match leave the card unclassified. AEP’s `domain_assign.py` assigns existing questions and analyses, and `domain_reach.py` describes what is shared or home-scoped. OEP applies those scoping rules to imported settings and extends evidence matching to unhinted source intake.

## Evidence and candidate revision

AEP uses field classes and kinds. Derived fields are excluded. The reading fields `summary`, `usage` and `scope` are inference only when the schema declares them as judgment fields. An unknown reading field is omitted. A sourced `summary`, including the AEP Signal and VisitLog cases, is a factual field. OEP requires a supporting quotation located in the converted source for both kinds. Inference may paraphrase. Factual proposals must be written in the cited passage or match a schema-supported normalization, such as a number, date or enum alias. A failing or missing quotation stays visible for repair and cannot become published evidence.

The candidate panel opens in the right-hand attachments area, following [DECISIONS](../DECISIONS.md). It displays each proposal, cited text, and its source locator. Open the converted passage to highlight the citation and select a replacement quote. Save a corrected value, drop a field, or discard the candidate there. Revalidate edits against the same conversion and record the human decision. Continue from ingest after repairs. Only passing, undiscarded candidates can enter the review draft.

Categories and rules, benchmark settings and Dashboard settings use the same right-hand panel. The selected domain loads its own pack settings and stores edits independently within the KB.

The upgrade adds optional fields to existing BI workspace and run records. Previously submitted reviews retain their pinned schema and evidence. Runs created before proposal retention can select a new quote from their saved conversion when the original unsuccessful proposal was never stored. The host supplies the Web panels and runtime handlers, so deployment of the new controls uses the corresponding host build with plugin 1.5.0.

References at AEP revision [861d0c0](https://github.com/dragon0816/agentic-engineering-platform/tree/861d0c0ca0813073f3944d4aff88818980beff2a/feature_plugins/bi_knowledge/python/aep_bi/cards) include `homes.py`, `vault_skills.py`, `methods.py`, `catalog.py`, `domain_assign.py`, `domain_reach.py`, `vault_checks.py`, `benchmark.py`, `packs.py`, `pack_default/`, `analyses.py`, `board.py`, `extract.py`, `card_model.py`, `correction.py`, and `evidence_review.py`. The [AEP BI design](https://github.com/dragon0816/agentic-engineering-platform/blob/861d0c0ca0813073f3944d4aff88818980beff2a/docs/design/BI_KNOWLEDGE_BASE.zh-TW.md) documents the working export and stage flow.
