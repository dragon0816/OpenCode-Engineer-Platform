# BI review benchmark and Dashboard

## AEP reference

| Area | AEP behavior | OEP mapping |
| --- | --- | --- |
| Benchmark authoring | The page saves questions with a set and domain, required and forbidden answer terms, and shows individual results. The extraction-case scorer is a separate part of the benchmark. | Reuse the named OEP question sets and evidence checks. The owner selects the active set, edits its questions and minimum pass percentage, and sees the score and individual outcomes from the Review stage. |
| Gate | The share check uses the latest applicable result for each question and blocks regressions in affected domains. Applicability is based on the content evaluated. | The active set applies to the full OEP build. A changed set, threshold, model, or evidence policy requires a fresh test of the candidate before submission. A failing result blocks submission. An empty set keeps the existing evidence-check policy and is reported as skipped. Publication uses the approved review and its captured settings. |
| Dashboard | The author saves an ordered layout of selected analyses in `meta:dashboard`. Published readers resolve the layout and analyses against the published revision. | The owner chooses and orders OEP's built-in Dashboard views for the submitted edition. The review carries the layout into the published snapshot. Each published revision uses its own layout, and earlier snapshots default to the existing views. |

Reference reviewed through the GitHub API at `861d0c0ca0813073f3944d4aff88818980beff2a`. `cards/benchmark.py` scores extraction cases. `host/bi_bench.py` records question results and checks regressions. `host/bi_page.py` supplies the question and sharing UI. `cards/analyses.py` validates and stages Dashboard layout, `cards/analysis_session.py` previews and applies edits, and `cards/board.py` reads published definitions in order. `cards/catalog.py` validates schema capabilities and `cards/manifest.py` registers agent discovery. [AEP BI source](https://github.com/dragon0816/agentic-engineering-platform/tree/861d0c0ca0813073f3944d4aff88818980beff2a/feature_plugins/bi_knowledge/python/aep_bi) · [AEP BI design](https://github.com/dragon0816/agentic-engineering-platform/blob/861d0c0ca0813073f3944d4aff88818980beff2a/docs/design/BI_KNOWLEDGE_BASE.zh-TW.md)

## OEP workflow

- Review opens benchmark and Dashboard settings in the right-hand panel. The testing stage shares the same benchmark editor. The active question set is stored per knowledge base and results are tied to the reviewed candidate and configuration. A failed benchmark can be corrected and rerun against the existing draft. Changes to the submitted Dashboard or benchmarked passages require a new review. Reviewers can still change a card's domain.
- The Dashboard layout controls the overview, evidence coverage, card-type analysis, and domain analysis. Its validated list is part of the review and published snapshot. Changing the working layout later affects future submissions. The card browser remains accessible from its own tab.
- The knowledge base, source conversions, pending reviews, and published revisions remain readable after upgrade. Older conversions without extractor metadata display a notice and remain selectable. Re-conversion creates a new run. A previously published revision continues using its original evidence.
