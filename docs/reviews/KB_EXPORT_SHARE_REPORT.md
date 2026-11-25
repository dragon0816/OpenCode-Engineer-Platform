# Knowledge export and Share Platform review

2026-11-25, Taipei. The review started from OEP 1.0.6 at `cdacc07` on `feat/kb-export-share`.

## Delivered behavior

- Capabilities → Knowledge and the BI publish summary download an active publication as a versioned `.oepkb`. The default package includes the published data and citation excerpts. Owners can opt in to retained, checksum-verified source text. Confidential vaults and domains require a second confirmation.
- File and Marketplace imports verify the framing, manifest, entries, schema, and passage hashes before adding a read-only core publication. A new revision clears model consent and assistant grants. Removing an import clears access and retains its revisions. The receiver can verify citations using the bundled excerpts with the BI plugin absent.
- Marketplace uses the pinned AEP client and accepts the non-confidential edition through the BI dataset review path. The owner confirms the classification and redistribution rights separately. The member view shows pending, approved, rejected, and withdrawn requests.
- The AEP member contract has team-scoped reviewed BI dataset submissions. Private is the initial choice and keeps data local. Choosing Team explicitly enables submission. AEP can withdraw a pending review through the member route. Its approved assets use platform-side ownership and access controls. Marketplace uses distinct reviewed asset names for new OEP editions, and the importer associates those editions with the same local vault.

The archive and mapping are specified in [KB_EXPORT_SHARE.md](../design/KB_EXPORT_SHARE.md). The pinned contract review covered the portable Wiki package, Member Portal submission and BI dataset routes, publication decisions, registry audit records, and the host clients. [AEP contract at 861d0c0](https://github.com/dragon0816/agentic-engineering-platform/tree/861d0c0ca0813073f3944d4aff88818980beff2a)

## Verification environment

Windows x64 used Node 24.14.1, npm 11.11.0, and the Python 3.12.7 verification venv. The linked worktree used its prepared Phase 0 assets and source. After `npm ci`, selecting the checked-in hooks in the worktree configuration allowed the Phase 0 installer to finish.

Every gate used a fresh data root under the normal Windows temporary directory. The venv was first on PATH and `OEP_PYTHON` was set for test processes. A worktree-local verification wrapper supplied a disposable local app-data root and substituted empty values for the release scanner's protected user credential lookups. AppContainer fixture supervisors received the standard Windows local app-data location so Windows could create their temporary profiles. All Share Platform traffic used a loopback HTTPS fixture with generated certificates and login values. The optional owner repository test was skipped.

A synthetic OEP dataset was also checked offline against the pinned AEP schema validator, BI snapshot reader, and publication stamping functions. AEP accepted its schema and digest. OEP then verified the AEP-stamped artifact and recovered the original edition. The fixture exercised the actual text canonicalization rules on both sides.

The Traditional Chinese and English Chromium coverage includes the export panel in Knowledge and BI, the extra confidential confirmation, and the Marketplace classification and redistribution prompts. A separate core receiver imports the download with the BI plugin absent, verifies the cited excerpt, and clears both grants on revision update.

## Gate results

| Command | Outcome |
| --- | --- |
| `npm run lint` | Passed |
| `npm run typecheck` | Passed |
| `npm test` | 157 passed on the serial run |
| `npm run test:knowledge` | 18 passed |
| `npm run test:e2e:knowledge` | 2 passed on the serial run |
| `npm run test:share-platform` | 2 passed |
| `npm run test:e2e:capabilities` | 11 passed |
| `npm run build:plugin:bi` | Passed |
| `npm run test:e2e:bi-plugin` | 6 passed and the optional owner export was skipped. The updated bilingual publish-summary case passed on an isolated rerun. |
| `npm run test:plugins` | 9 passed |
| `npm run test:e2e:browser` | Passed on the serial run in 379.8 seconds with zero runtime orphans |
| `npm run test:compliance` | 2 passed |
| `npm run build:release` | Passed |
| `npm run test:release:determinism` | Passed with identical ZIPs |
| `npm run scan` | Zero findings |

The release ZIP SHA-256 was `6a7e52a2e29bc6b9c88f679395e1448d936ead70b742a864079fbe8ed166d9aa`. Eight feature files in the ZIP matched the bytes in the worktree. The BI plugin SHA-256 was `1d0a9b10e0a4bc777147b9d934b788f8a0cf13ff17602fefa151dc14d106e2a0`.

The initial parallel runs hit Chromium debugger and knowledge suite deadlines and the external subscription fixture timeout. The new Knowledge Chromium case now waits for the workbench routes to finish binding before opening the published view. The Marketplace test selects the edition by ID when vault titles repeat. A BI retry reached the known intermittent schema-folder status timeout and passed when run by itself. Assertions on the existing test flows were retained. Traditional Chinese locale checks recognize the exact `.oepkb` extension as file format syntax. Detailed logs are in `.phase0/kb-gates`.
