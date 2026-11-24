# BI domain packs verification

BI Knowledge 1.5.0 adds domain-scoped extraction Skills, benchmark sets and Dashboard layouts. The Web host supplies the right-hand settings and evidence panels. The package declares compatibility with `0.0.0 || >=1.0.2 <2.0.0`. Deployment of the new controls uses the host build from this branch with the updated package.

## Owner workflow

1. Open **Categories and rules**, choose the knowledge domain, then select its extraction Skill. The schema list shows the latest version for each applicable card type. **Show earlier schema versions** opens the version history.
2. Review the source domain hint or leave it on automatic. A hint wins. For automatic assignments, candidate evidence shows the matched domain, term, converted passage and locator. Ambiguous sources remain unclassified.
3. Open **Inspect candidate fields** on a candidate that needs attention. The right-hand panel shows each proposal, its source and locator, and its cited text. **Open cited passage** highlights the quote. Select replacement text, attach it, and save the value for re-verification. Optional fields can be dropped. Discarded cards stay in the run history and are excluded from the review draft.
4. Select the domain in **Benchmark settings** or **Dashboard settings** to load its question sets and views. Save a benchmark under its own name. View selection and order are stored within the domain.

The two-domain synthetic export contains committed and pending home definitions, two schema versions per card type, an active extraction Skill per home, benchmark terms, and domain-filtered SQL analyses with Dashboard layouts. Chromium verifies both languages, including a proposed factual stage that fails, a non-verbatim judgment summary that passes with a real quote, an invented quote held for repair, enum alias normalization, quote reselection at a different anchor, an optional field dropped, and a candidate discarded. The submitted draft contains the amended evidence and excludes the discarded card and sponsored block. The upgrade scenario compares the 1.4.1 review before and after update and restores the saved conversion.

The built-in board provides AEP's Recent Signals, Opportunity Funnel, and Trend Priority views and an OEP evidence coverage view. SQL analyses run against a bounded read-only card and field projection. The matching stock AEP Python definitions use the built-in equivalents. Other imported Python views retain their metadata and show an unavailable result. [AEP mapping and verification policy](../design/BI_DOMAIN_PACKS.md)

## Verification environment

Windows x64, Node 24.14.1, npm 11.11.0, and the Python 3.12.7 verification environment. Setup used `npm ci`, the designated Phase 0 assets and sources, and the checked-in hooks for this worktree. Each command used a fresh `OEP_DATA_DIR` under Windows `%TEMP%`. Test processes put the verification environment first on `PATH` and set process-local `OEP_PYTHON`. Chromium, Gateway, repository, OCR and Telegram cases used synthetic fixtures. The optional owner-export case was skipped.

## Gates

| Commands | Result |
| --- | --- |
| `lint`, `typecheck`, `npm test` | Passed. The main test run passed 145 tests. |
| `test:ingest`, `test:knowledge`, `test:e2e:knowledge`, `test:telegram` | Passed. |
| `build:plugin:bi`, `test:plugins` | Passed. The archive manifest identifies BI Knowledge 1.5.0. |
| `test:e2e:bi-plugin` | Two passing full runs, each with five synthetic tests and the optional owner-export test skipped. The final change to scope selection after conversion passed the focused test in both locales. |
| `test:bi-parity`, `test:bi-extraction`, `test:bi-ocr`, `test:e2e:browser` | Passed. |
| `build:release -- 1.0.4 <temporary-output>`, `scan` | Passed. The release includes the matching Web assets and plugin package. The tree scan reported zero hits. |

The final release archive SHA-256 is `55686d6429195491ef348c1893493e5918b6d37614686a05a4d46839ea42455d`.

## Walkthrough

| Screen | zh-TW | English |
| --- | --- | --- |
| Domain Skill and schema | [類別與規則](../validation/bi-ux/zh-TW-domain-pack.png) | [Categories and rules](../validation/bi-ux/en-domain-pack.png) |
| Candidate repair and highlighted source | [候選卡片證據](../validation/bi-ux/zh-TW-candidate-repair.png) | [Candidate evidence](../validation/bi-ux/en-candidate-repair.png) |
| Imported domain Dashboard | [航太 Dashboard](../validation/bi-ux/zh-TW-domain-dashboard.png) | [Aerospace Dashboard](../validation/bi-ux/en-domain-dashboard.png) |
| Review settings | [基準測試](../validation/bi-ux/zh-TW-review-benchmark.png) · [Dashboard](../validation/bi-ux/zh-TW-review-dashboard.png) | [Benchmark](../validation/bi-ux/en-review-benchmark.png) · [Dashboard](../validation/bi-ux/en-review-dashboard.png) |
