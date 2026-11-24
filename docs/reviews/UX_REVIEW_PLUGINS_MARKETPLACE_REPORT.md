# Review cards, plugin navigation and Marketplace

## Card review

Open a BI draft from Review or from the builder. The main area displays up to 50 cards at a time. Search titles and keys, filter by change type, domain, card type, decision or items needing attention, and see counts for the whole draft and the current filters. Unclassified or ambiguous assignments, removals and cards without displayed evidence are flagged for attention.

The right panel shows the selected card’s readable values, original and proposed values, verified quotations and source locators. Advanced shows the underlying card and draft data. You can apply or exclude a card, return it to an undecided state, select the entire draft or select filtered results across all pages. A decision request can carry up to 20,000 card IDs and 4 MiB. Applying a card records the decision. Approval and publication remain separate steps.

Publication includes accepted changes. Excluded and undecided additions stay out. Earlier versions of excluded or undecided updates and removals stay in the published base. New relationships require both endpoints to be included in the selected changes or retained from the candidate. Partial repository reviews become locally published revisions, since the repository tag identifies the full snapshot. The complete proposal remains available in review history. Evidence and stale base and schema checks still run on the server. Existing clients that approve a BI draft as a unit retain that operation for drafts without card decisions. The web review uses explicit card approval.

Knowledge database version 5 adds an initially empty decision log. The review’s edit version fences concurrent writes. Changing the draft JSON clears its card decisions and records the reset. The owner can inspect past decision batches from the card review. Upgrade reconciliation checks the new table and preserves existing rows.

## Navigation and knowledge access

Main Features contains an expandable **外掛** group. Installed extension pages are listed below their manifest categories. Disabled pages remain visible with their status. BI Knowledge declares `knowledge-building`. Older BI packages inherit the same category, and other packages without a category appear under Other. **Capabilities → Plugins** remains the install, update, trust and removal entry point.

**Capabilities → Knowledge Base** contains the published vaults, browsing, Q&A, quality checks, import, and model consent and assistant bindings. Model consent is tied to the selected revision. Marketplace knowledge still uses Marketplace to grant model access so the existing verification applies. Older knowledge routes or saved selections open the Capabilities tab.

## AEP references and Marketplace compatibility

The reference review used the following AEP sources at `861d0c0ca0813073f3944d4aff88818980beff2a`.

| AEP source | OEP behavior |
| --- | --- |
| `feature_plugins/bi_knowledge/python/aep_bi/cards/evidence_review.py` and `cards/correction.py` | Readable values and source evidence, explicit decisions, and durable history before final publication. |
| `feature_plugins/bi_knowledge/python/aep_bi/host/bi_page.py` | Searchable, filterable review table, per-row and bulk decisions, explicit commit and separate detail. |
| `feature_plugins/bi_knowledge/python/aep_bi/inbox/page.py` and `src/host_runtime/web_page.py` | Separate the owner review surface from intake and keep previous decisions accessible. |
| `src/host_runtime/shared_platform.py`, `src/host_runtime/web_page.py`, `src/control_plane/member_http.py`, and `src/control_plane/member.py` | Reuse the existing member/Bridge client and its connection, sign-in, certificate pinning, Windows DPAPI and installation flows. |

Marketplace is available by default for Skills, Workflows and published Wiki knowledge. The AEP member contract exposes catalog, select, replace, revoke and asset manifest operations. Its governed `admin/extensions` catalog is a Platform Admin listing for AEP Bridge extensions. It supplies no member distribution contract for OEP plugins or portable MCP configurations. The application catalog and BI dataset status/download endpoints serve different asset types.

| Unsupported type | AEP contract needed |
| --- | --- |
| OEP plugins | A member-visible artifact kind, entitlement and version selection, verified download with digest and format metadata for `.oepplugin`, plus lifecycle and compatibility information. OEP can then use its existing plugin permission review and integrated installer. |
| MCP | A member-visible kind and versioned, verified configuration artifact describing transport, launch identity and permissions. Credentials must stay local to the owner’s configuration. OEP can then reuse its local trust, credential storage and assistant-grant flows. |

## Verification

The supplied full BI SHA did not resolve. The local `feat/bi-domain-packs` ref resolved to `b7005d186282abd2b0cd65dd5f753612d83014ce`, which was merged into this worktree.

The prepared Windows worktree used Node 24.14.1, npm 11.11.0 and the existing Python 3.12.7 verification environment. Each gate used a new data directory in normal Windows TEMP. Tests used synthetic repositories, Chromium profiles, Gateway replies and Marketplace endpoints.

Focused Chromium runs opened 1,102 changes in 178–304 ms with 50 rows mounted. They exercised search, all four requested filters, pagination, per-card and batch decisions, reload persistence, and publication of only the three accepted changes. They verified both locales and narrow and wide windows, tested the old knowledge link and saved view, and changed model consent and the Main Assistant binding from Capabilities.

Selector changes follow the new navigation and panel layout. Knowledge tests open `#open-capabilities` and then `#capability-knowledge` instead of `#open-knowledge`. BI review counts are in `#review-card-workspace`, and the right-side domain picker refers to the selected list row. Plugin tests identify pages by their existing `data-plugin-page` value inside `#rail-plugins`. Marketplace tests use the existing `#capability-share` and verify that the retired preview switch is absent.

| Synthetic view | zh-TW |
| --- | --- |
| Card list and evidence | [Wide](../validation/review-nav-marketplace/zh-TW-review-wide.png) · [Narrow list](../validation/review-nav-marketplace/zh-TW-review-narrow.png) · [Narrow detail](../validation/review-nav-marketplace/zh-TW-review-detail-narrow.png) |
| Plugin navigation | [BI Knowledge](../validation/review-nav-marketplace/zh-TW-plugins-wide.png) |
| Knowledge access | [Model consent and assistant bindings](../validation/review-nav-marketplace/zh-TW-knowledge-access-wide.png) |
| Marketplace | [Synthetic catalog](../validation/review-nav-marketplace/zh-TW-marketplace-wide.png) |

## Gate results

| Gate | Result |
| --- | --- |
| `lint`, `typecheck`, `npm test` | Passed. The unit and contract suite passed 145 tests. |
| `test:ingest`, `test:knowledge`, `test:e2e:knowledge` | Passed 16, 15 and 1 tests respectively. |
| `test:share-platform`, `test:plugins` | Passed 2 and 9 tests respectively. |
| `test:e2e:capabilities` | Passed all 11 cases. |
| `test:e2e:browser` (twice) | Two complete Chromium runs passed in independent temporary roots. Both covered the current Marketplace visibility and the bilingual workbench. |
| `build:plugin:bi`, `test:e2e:bi-plugin`, `test:bi-parity` | Passed. BI Knowledge 1.5.0 built before the BI suites. The full BI suite passed all six synthetic cases. The optional owner-export case was skipped. Both parity cases passed. |
| `scan` | Passed with zero findings. |
| `build:release` | Passed. All 23 changed release files match the packaged files, including the review modules and web shell. The release SHA-256 is `92529151212b30fc1ef07f72d6362b7cccd9d07e1f611f0a997cad5f1a5fafa6`. |

The Workflow SOP converter failed on both the merged baseline and this branch before the compatibility fix. The BI 1.5 worker imported `dashboard.py`, which the standalone SOP sandbox did not stage. Adding that file to the converter allowlist restored the existing synthetic text, PDF and OCR SOP case. This adjustment is in its own commit.

Earlier browser attempts encountered startup races, DevTools timeouts and indeterminate synthetic turns. The browser fixtures now wait for the workbench to finish session and preview initialization before interacting with its controls. The existing keyboard, sidebar, viewport and publication assertions remain in the suites. The two complete passes are recorded in `.phase0/review-gates/test-e2e-browser-verified-2.log` and `.phase0/review-gates/test-e2e-browser-confirmation.log`.
