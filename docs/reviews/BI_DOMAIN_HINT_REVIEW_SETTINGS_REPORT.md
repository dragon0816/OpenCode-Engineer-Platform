# BI source domains and review settings

BI Knowledge 1.4.0 adds an optional ordered Dashboard layout to the published snapshot. The existing workspace, conversion, and review records remain readable. The new controls use the accompanying OEP host changes. The benchmark and Dashboard mapping was written before implementation. [AEP mapping](../design/BI_REVIEW_BENCHMARK_DASHBOARD.md)

## Source domain and re-conversion

The 1.3.0 assignment logic already gave a persisted source hint priority over the verified quotes. The view kept the pre-conversion choice in a select element, so reopening the workbench could discard it. After conversion, changing the select never updated the saved run, and ingest resumed with the hint captured at conversion time. The workbench now keeps the pre-conversion selection across view changes and writes changes to a converted source immediately. Ingest reads that saved assignment and carries its domain ID and reason through review and publication. An automatic source still uses verified quotes to infer a domain.

The converted-source preview identifies older HTML projections when the saved extractor metadata or cache key indicates that they may need a refresh. **重新轉檔 / Convert again** creates a new conversion with the active reader. HTTPS sources can be fetched again from their saved URL. Local files can be selected again in the existing picker. The published snapshot retains the passages and locators it had at approval time.

## Review workflow

- The Review step opens named question sets, the pass percentage, the model, and the evidence-check option in the right-hand panel. Owners can rerun a failed or stale benchmark against the same candidate. A failed result blocks submission, and changing the active configuration expires the old result. New knowledge bases start with their own benchmark settings.
- Dashboard settings open beside the review. Owners choose the overview, evidence coverage, card-type counts, and domain counts, then arrange them in display order. The submitted layout is captured in the review and read back from the published edition. Earlier published editions use the existing layout by default.
- The existing approval and publication actions apply to the submitted review. Changing its Dashboard or the evidence the benchmark evaluated requires a new submission. The review panel still supports owner domain changes.

## Regression coverage

The browser fixture installs the actual 1.3.0 package, saves a review and a converted source, and upgrades to 1.4.0. The host and services are synthetic. The fixture seeds the old HTML cache shape to exercise an existing `#post-1654446` locator. The tests verify `testing` on every card from the synthetic HTTPS article, with a hint set before conversion and after conversion, and check the review and publication. They also cover a failed threshold, rerunning with a different set, frozen review evidence and layout, and a new `#limit` locator while the published evidence stays readable. The 1.2.3 upgrade fixture verifies that an earlier workspace can add a domain and assign it to a new source while preserving its earlier conversion.

## Verification

Verification used Windows x64, Node 24.14.1, npm 11.11.0, and the Python 3.12.7 verification venv. Each gate used a fresh `OEP_DATA_DIR` under the normal Windows `%TEMP%`. The verification runner cleared inherited OEP settings and supplied `OEP_PYTHON` to the test processes. Gateway, HTTPS, repository, and Telegram fixtures were synthetic. The optional owner-export case was skipped.

| Gate | Result |
| --- | --- |
| `lint`, `typecheck` | Passed |
| `npm test` | 144 passed |
| `test:ingest` | 16 passed |
| `test:knowledge` | 15 passed |
| `test:e2e:knowledge` | 1 passed |
| `test:telegram` | 8 passed |
| `build:plugin:bi` | Built BI Knowledge 1.4.0 before the BI gates |
| `test:e2e:bi-plugin` | Four synthetic cases passed in each of two full verification runs |
| `test:bi-parity` | 2 passed |
| `test:bi-extraction`, `test:bi-ocr` | 3 passed each |
| `test:plugins` | 9 passed |
| `test:e2e:browser` | Passed in the standalone rerun |
| `build:release -- 1.0.3` | Built and scanned the Windows x64 release archive |
| `scan` | Passed with zero findings |

The first full browser run reached the colleague-preview reload and read the feature checkboxes before the new document applied its saved settings. The fixture now waits for the new document to finish connecting before checking the same expected features. The focused colleague-preview run passed. A concurrent full rerun timed out earlier while dragging the side-panel splitter. The standalone full run passed both checks.

## Chromium walkthrough

The synthetic zh-TW desktop and en narrow-layout walkthroughs were regenerated with `OEP_BI_SCREENSHOTS`.

| View | zh-TW | en |
| --- | --- | --- |
| Source and conversion | [Input](../validation/bi-ux/zh-TW-2.png) | [Input](../validation/bi-ux/en-2.png) |
| Candidate domain and evidence | [Ingest](../validation/bi-ux/zh-TW-3.png) | [Ingest](../validation/bi-ux/en-3.png) |
| Benchmark results | [Testing](../validation/bi-ux/zh-TW-4.png) | [Testing](../validation/bi-ux/en-4.png) |
| Review settings | [Benchmark](../validation/bi-ux/zh-TW-review-benchmark.png), [Dashboard](../validation/bi-ux/zh-TW-review-dashboard.png) | [Benchmark](../validation/bi-ux/en-review-benchmark.png), [Dashboard](../validation/bi-ux/en-review-dashboard.png) |
| Published edition | [Published](../validation/bi-ux/zh-TW-6.png), [Dashboard](../validation/bi-ux/zh-TW-dashboard.png) | [Published](../validation/bi-ux/en-6.png), [Dashboard](../validation/bi-ux/en-dashboard.png) |
