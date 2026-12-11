# OEP 決策紀錄

## 2026-12-02 Save Telegram meeting photos in Sales Notes

- 在「能力 → 工作流程 → 新增」匯入「Sales 筆記」，用合成照片預覽後核准安裝，並為目標 Telegram 對話 bot 所綁定的 Gateway 智能體啟用 `sales/meeting-notes@1.0.0`。業務從私人對話傳單張照片或同一相簿，傳送即執行。沿用 Telegram 傳送者 allowlist、通道綁定、訊息開關與 Workflow 授權。已開啟的 `/run` 表單優先收件。
- Gateway 依照片順序重建原意，Windows OCR 辨識結果可用時僅作提示。保留可辨識的名稱、數字和限定語句，並用 `〔?〕` 標記不確定處。Application、Budget、Competitor、Decision、Time、客戶／公司、聯絡人和會議日期均須有重建筆記或說明中的引文及欄位信心分數。缺少根據的欄位留空。
- 每份筆記直接寫入 `sales-notes` 知識庫「Sales 筆記」的本機版本。卡片的「來源筆記」可下載 ZIP，內含 Telegram 提供的照片原檔、逐張 OCR 結果、重建文字、傳送者 ID、傳送／收件時間及說明。知識庫用同一交易保存來源與新卡。同一更新重播使用既有結果。相簿依 Telegram 群組 ID 與收件靜默時間合併。相簿已保存才收到的照片會提示一起重送各頁。
- Telegram 回覆原訊息，顯示重建文字和五個業務欄位。直接回覆該摘要、原照或已確認的修正訊息，例如 `Budget 改成 50 萬`。修正只套用到該 bot、綁定和話題的卡片，用業務的訊息當依據並保留原始資料。也支援 `Budget: 500,000` 和繁中欄位名稱。
- **English:** Import and install **Sales meeting notes**, then enable it for the Gateway assistant bound to the chosen Telegram bot. An allowlisted sender starts it by sending a photo or album. The two reusable Workflow steps send the images and optional OCR hints to Gateway vision, then save a local knowledge card and its original source in one transaction. Replies to the saved note update that card with the sender's stated value. Raw photos and OCR remain available through the card's local source download.

## 2026-12-02 Stream project file previews

- The project viewer streams PDFs and browser-supported images up to 50 MiB. PDFs use the browser's built-in viewer in the right panel. A UTF-8 text preview shows up to 2 MiB and marks truncation. Other binaries show the filename, byte count, and media type. Oversized files show their actual byte count and the limit. 「開啟原檔」 hands the verified original to its Windows file association.
- The adapter and Windows worker read the same preview limits from `config/project-preview.json`. The existing 512 KiB project edit and helper input limits remain in effect.
- The preview URL is issued after the paired, CSRF-checked read. It is tied to the pairing, assistant, binding revision, relative path, and file identity. Every GET, including a Range request, checks the binding and ACL and opens the root and each component through the explorer's pinned Windows handles. The worker streams from those handles while they are open. Responses are inline, uncached, and use the verified media type, `nosniff`, and a document CSP that blocks scripts. The existing sandboxed HTML preview still inlines only bounded raster images.

## 2026-12-02 Show PowerPoint, Word, Excel, CSV and Google links in the right panel (owner request)

- **Where.** The project viewer, chat panels (uploaded attachments, local files attached to a chat, chat workbook outputs) and the link panel. Links in chat answers, knowledge sources and BI sources all open through `openReader`, so Google links are handled there once. Helper output files (`external-files`) are not wired yet.
- **Decks and documents, in order.**
  1. PowerPoint or Word installed: COM export to PDF (`scripts/windows/office-preview.ps1`) of OEP's private copy in the cache, never the original. Macros are force-disabled (`AutomationSecurity` 3), files open read-only and hidden, and Word uses a placeholder password so a protected file fails instead of prompting. A 120 s timeout stops only an Office process the export started; PowerPoint and Word may share one process with the owner's windows, so the script quits only an instance it started that has no other open files. Exports run one at a time. The bundled pdf.js viewer shows the PDF with slide n / N labels.
  2. No PowerPoint: `workers/office/pptx_layout.py` (standard library, reusing the archive checks of `xlsx_to_text.py`) lays out each slide: positioned text with layout and master inheritance, theme colours and fonts, bullets, pictures (PNG, JPEG, GIF, BMP), simple shapes, connectors and tables. Charts, SmartArt and embedded objects become labelled placeholders; hidden slides are marked. The browser draws the slide in HTML scaled with container units and says it is a simplified view.
  3. Otherwise the text outline (the existing projection) with the reason: Office missing, export failed or timed out, protected, legacy `.ppt`/`.doc`, or unreadable.
- **Workbooks and CSV.** `workers/office/sheet_view.py` reads `.xlsx`/`.xlsm` into sheet tabs with displayed values: cached formula results (nothing recalculated, macros never read), a subset of Excel number and date formats, merges, frozen rows and columns, column widths, bold, italic, fill and alignment; hidden sheets are left out. CSV is decoded as UTF-8 (with or without BOM), then Big5 (cp950), then cp1252, with the delimiter sniffed. Worksheets and shared strings are parsed as streams; each sheet keeps its first 10,000 rows (1.5 million cells per workbook, 1,000 columns) and reports the total, and the browser adds 200 rows at a time while scrolling. A legacy `.xls` is saved as `.xlsx` by Excel and then read the same way; without Excel the panel says so. Rejected: Excel to PDF for workbooks (page breaks split tables, no tabs) and SheetJS or openpyxl (new dependencies for what the standard library already reads).
- **Cache.** `<data>/office-previews/<sha256>/` holds `entry.json` and either `document.pdf`, `layout.json` with `media-N`, or `workbook.json` with `sheet-N.json`; no copy of the source stays. The newest 200 entries within 1 GiB are kept. A layout made because PowerPoint was missing is replaced by a PDF once PowerPoint is installed; after a failed export the layout is shown and Office is tried again on the next open. Files are served at `/api/office-previews/<sha256>/<file>.<hmac>`, signed with the pairing's CSRF secret, inline, `nosniff`, with a script-free CSP.
- **Sizes.** Project files up to 50 MiB (`config/project-preview.json`). Local files attached to a chat up to 50 MiB for this view (`windows_reference.py` document limit raised from 20 MiB; the PDF and HTML document view keeps 20 MiB). Uploaded attachments keep the 20 MiB upload limit, because raising it changes the session storage quota and model input.
- **Rejected renderers.** LibreOffice (large, not bundled), python-pptx (new wheel and license review for XML the standard library reads), PNG per slide through COM (PDF reuses the pdf.js viewer and keeps text selectable), parsing PPTX in the browser (would duplicate the hardened archive checks).
- **Google links.** `docs.google.com` presentations, documents and spreadsheets (also `/u/N/` and published `/d/e/` links) and `drive.google.com/file` map to Google's own pages: `/embed` for Slides, `/preview` for Docs, Sheets and Drive, `/pub?embedded=true` and `/pubhtml?widget=true` for published files; `resourcekey` and slide anchors are kept (`apps/web/src/google-embed.js`, shared with the adapter). The panel shows the frame (sandbox with scripts, same origin, popups, forms and presentation; no top navigation) and 「在瀏覽器開啟」. The adapter checks sharing anonymously: a GET of the embed page without cookies that connects only to public DNS answers, the same loopback and private-address block as every other fetch OEP makes for a link. 200 means public; a redirect to `accounts.google.com` or 401/403/404 means not shared, and the panel says Google will refuse unless this browser is signed in with access; anything else is stated as unknown (no internet or a company network that blocks Google). The CSP `frame-src` adds `https://docs.google.com` and `https://drive.google.com`. Other links keep the link reader. Plain HTTP, other ports, embedded credentials and look-alike hosts do not map.
- **Not verified live.** This development PC has no PowerPoint, Word or Excel, and tests stub Google, so the COM export and real Google embeds still need a check in the installed OEP on a PC with Office and internet.

## 2026-12-02 Diagnose Windows ZIP extraction and keep gateway bytecode in data

- Windows PowerShell 5.1 turns a redirected native stderr line into a terminating error when `$ErrorActionPreference` is `Stop`. Setup now captures tar's exit code and last three stderr lines through a native process. Tar starts in the extraction directory and uses a relative argument for the adjacent release ZIP. This restored native extraction for a test NSIS directory with characters outside Windows-1252. Tar also reads ZIP header names as UTF-8 and skips timestamp restoration.
- A test copy of inbox tar 3.8.9 with Windows-1252 reproduced the upstream failure on a UTF-8 entry outside the code page, including with `hdrcharset=UTF-8`. The test host's UTF-8 system tar extracted the same archive. The field log omitted tar's stderr, so the cause on that workstation remains unconfirmed. The .NET fallback handles these names directly and uses extended-length paths to remove partial output and extract files beyond `MAX_PATH`. [Libarchive issue #3063](https://github.com/libarchive/libarchive/issues/3063) · [Windows per-process code pages](https://learn.microsoft.com/en-us/windows/win32/sbscs/application-manifests#activecodepage)
- Windows PowerShell compiles the fallback helper from the .NET Framework directory with absolute assembly references. A synthetic NSIS working directory containing a native-plugin stand-in named `System.dll` verified that the helper still compiles and rejects a bad CRC. The helper uses up to four ZIP readers with reusable 256 KiB buffers and checks entry sizes and CRCs during extraction. The PowerShell fallback retains the verified archive SHA-256 and entry size checks when compilation is blocked.
- A synthetic Windows PowerShell 5.1 benchmark extracted 7,963 files totaling 206 MiB and compared every output file to the archive by SHA-256. The previous and revised tar paths took 3.56 s and 3.51 s. With tar unavailable, the average of two runs per implementation dropped from 15.11 s to 5.22 s, including helper compilation. With compilation blocked in both implementations, reusing one buffer and deduplicating parent directory creation reduced one run from 6.70 s to 4.21 s.
- Running the installed gateway CLI by hand disables Python's default bytecode writes before loading gateway modules or wheels. The managed launcher and logon task set a cache prefix under the gateway home for LiteLLM. OEP's existing Python worker launch arguments already use `-B`.

## 2026-12-01 Fill the project viewer and schedule Workflows directly

- The active project tab uses a flex column inside the side panel. The file tree, source, Markdown and HTML preview use the remaining height. Long source files scroll on both axes with the line numbers pinned on the left. Standalone images fit the available space.
- 「執行工作流程」 uses the installed Workflow library and its typed inputs. Scheduled runs use the same owner runner and default model context as a manual run from Capabilities. The run and its scheduled occurrence are recorded together before execution. An input checkpoint appears once in the existing attention list and can be resumed from schedule history.
- 「交給智能體」 uses the assistant's current chat capabilities. Tools that require a paired browser still follow the chat runtime's pairing rules. The scheduler reads old definitions using their existing timing, revision and instructions, and disregards the old capability and effect lists. Older Workflow schedules retain their saved model and project context and use the direct owner runner.

## 2026-11-30 Stream desktop installer progress

- NSIS 3.11's bundled Unicode `nsExec::ExecToLog` streams setup progress into the details list. Setup passes its UI language to PowerShell. Each localized line also goes to the existing UTF-8 setup log, including with `/S`. The details list receives fixed labels and file counts. The log also keeps maintenance diagnostics and fixed gateway status codes. [NSIS 3.11 nsExec source](https://github.com/NSIS-Dev/nsis/blob/v311/Contrib/nsExec/nsexec.c)
- The existing NSIS progress control uses its first quarter for extraction. While PowerShell runs, it advances the same control by installation phase and by file count during verification and copying. A machine that blocks PowerShell's native progress updates can still use the streamed details list. The installer uses the bundled NSIS plugin and the Windows progress control. [NSIS 3.11 progress updates](https://github.com/NSIS-Dev/nsis/blob/v311/Source/exehead/exec.c)
- Maintenance reuses validated paths during hashing and avoids PowerShell provider and pipeline work for each file. Source and staged files still pass inventory, size and SHA-256 checks before a version is published.
- With the same extracted 1.0.22 release and isolated roots, the instrumented Windows PowerShell install went from 86.4 s to 70.4 s. Source verification went from 19.0 s to 12.6 s, copying from 10.7 s to 8.8 s, and staged verification from 54.8 s to 47.3 s. The built-in gateway setup took 10.2 s with real offline wheels and a simulated logon task. A same-version repair on an empty data root spent 1.1 s on backup and 0.9 s on migration and reconciliation.

## 2026-11-30 Enable external helpers by default

- External helpers and Workflows are enabled on all installations without a saved preview setting. An existing database with no `preview-features:` audit row uses the same defaults. A saved row is the complete selection, including an empty selection, so an owner's existing opt-out survives an upgrade.
- Keep the external helpers checkbox in Settings → About so owners can view or reverse a saved choice. Remove the launcher channel override. Helper setup and checks continue through Model Providers.

## 2026-11-30 Keep pasted images available in chat

- In Chromium on Windows, changing only an uploaded PNG's last-access time advanced its NTFS change time. The stored change-time comparison rejected both preview and submission. Stored uploads on Windows still verify device, inode, creation and modification times, size, and SHA-256. Metadata checks within each read and the checks on local references retain their existing behavior.
- The composer uses the attachment records returned by upload and selection to render thumbnails and the count immediately. The same selection supplies the turn's attachment IDs. The × button removes an item from the draft and moves keyboard focus to another attachment or the message field. Uploaded PNG, JPEG, GIF, and WebP use the verified file-preview route.

## 2026-11-30 Require the packaged desktop release gate

- The packaged desktop test inherits `NODE_TEST_CONTEXT`. Windows Credential Manager rejects that context with `credential-access`, so the terminal open request failed before starting the helper. The desktop test injects a process-local project secret store through the adapter's existing option. The test reports open errors and the terminal helper's exit code, and launches the desktop window even if the caller inherits `ELECTRON_RUN_AS_NODE`.
- The upgrade tests accept an older standard or bundled browser ZIP. The standard ZIP uses system Node and a PowerShell shortcut. The rollback checks the exact original shortcut, and the active-browser test reads the initial schema from the fixture database. Its row-count comparison permits only the named empty tables introduced by applicable migrations. Migration 035 adds the two host-grant tables, and 036 preserves the project-change table and its rows.
- Set `OEP_REQUIRE_DESKTOP_E2E=1` for the release gate to fail early if either ZIP or PowerShell 7 is missing. The desktop ZIP must have a higher version than the browser ZIP to exercise the upgrade path. [Release checklist](RELEASE_CHECKLIST.md#桌面版electron)

## 2026-11-29　擁有者回報的 1.0.17 工作台修正

- 從兩個版本的「⋯」移除停止服務。瀏覽器版由「設定 → 執行環境 → 停止服務」確認後停止，桌面版系統匣提供「結束 OEP」。
- 讓核取方塊和選項按鈕貼齊可點擊標籤的第一行。Chromium 在 390 px 與 1440 px 使用繁中與英文驗證專案、排程、助理設定、MCP、外掛、知識庫、一般設定、BI 與附件。
- 新專案預設建立 Coding 智能體，先依 Claude Code、Codex CLI、Gemini CLI、Cursor Agent 順序選擇可用幫手。都無法使用時由 Gateway 執行。預填程式碼審查與測試指示，勾選已安裝的程式開發技能，保留手動設定。
- 專案檔案檢視器以隨附的 Highlight.js 11.11.1（BSD-3-Clause）顯示語法及行號。超過 64 KiB 的檔案使用純文字。Markdown 預設預覽，HTML 預設原始碼，分別在本機設定保留偏好。HTML 使用沙箱與 CSP，最多載入 16 張經專案唯讀檔案路徑驗證的不同專案相對圖片。
- 左側欄可用頂部按鈕或 Ctrl+B 收合。桌面寬度收合為附提示的圖示列。窄版預設收合，以覆蓋層展開，點選功能後收合。兩種寬度分別在本機設定保留開合狀態。動態效果遵循減少動態效果設定。

## 2026-11-29 Project root folder and Git references through Attach

- 「附加」新增「Git 儲存庫」。輸入 HTTPS 或 SSH 網址，可選填分支。使用專案對話框的 Git 程序和隔離設定。HTTPS 憑證只從該智能體已儲存的相同專案網址取得。SSH 沿用本機金鑰及主機驗證。
- OEP 在資料根複製或更新淺層快取，依提交建立唯讀參照。Git 附加限時 60 秒，每個取出版本上限 50 MiB 或一萬筆樹狀項目，每個儲存庫與分支快取共用 160 MiB。先前已引用的版本保留原來的內容路徑。
- 「設定 → 專案與資料夾」列出已引用的資料夾與 Git 儲存庫。移除會撤銷該來源在對話中的參照。Git 移除時一併刪除 OEP 快取，本機來源資料夾與 Git 遠端保留原狀。

## 2026-11-29　對話輸入區統一附件操作

- 對話輸入區用「附加」選取檔案或資料夾。OEP 自動上傳不超過 20 MiB 的支援檔案。大型檔案、不支援的格式、受保密規則保護的檔案及資料夾沿用唯讀本機引用。貼上的路徑使用同一判斷。
- 桌面與瀏覽器共用 Windows 選擇視窗、路徑檢查與稽核流程。桌面可直接識別拖放的本機路徑，瀏覽器需要路徑時會請使用者在 Windows 選擇視窗重新選取。訊息上方以附件標籤顯示處理結果，可預覽或從當前訊息移除。

## 2026-11-24　同事預覽版的安裝與功能顯示

- Windows 11 x64 隨附的 Windows PowerShell 5.1 可執行安裝、解除安裝、啟動與 Job Object 監督。適配既有 ZIP 驗證、JSON 及原子更新，沿用現有隔離。這條路徑使用內建工具，安裝包無需再納入一套 PowerShell 7 及額外的再分發授權。升級、回退、備份和回復仍使用 PowerShell 7。
- 發行清單以數字版本 `1.0.0` 維持安裝和升級排序，並以 `colleague-preview` 頻道標記，介面顯示 `1.0.0-preview`。新資料預設隱藏外部 coding agent、工作流、分享平台與自我成長。設定 → 關於 → 預覽功能依本機資料根儲存顯示選項。外部 coding agent 仍有原有的設定及隔離要求。工作流只有現有的定義入口，分享平台和自我成長只有開發狀態。
- 初次設定沿用 Windows User scope 憑證機制與 Phase 3A 模型目錄及選擇。公司入口使用 HTTPS。僅本機 loopback 可用 HTTP 做接線。可先略過並在「設定 → 模型」重新開啟。選用系統信任的 CA 以支援公司 HTTPS 憑證。

## 2026-11-23　擁有者決定 Phase 3G-1 本機外掛安裝方式

擁有者要求改用無簽章的本機 `.oepplugin` 安裝，取代原暫定的 OEP 團隊簽章、開發金鑰及公鑰釘選。發行者名稱由套件自行宣告。擁有者在「能力 → 外掛」選檔並確認權限。超出 OEP 相容範圍時顯示警告，由擁有者決定是否繼續。SHA-256 綁定本機接受的套件 bytes，啟動時發現變更就停用並提供「重新安裝／信任目前版本」。新增權限仍須確認。保留可選的套件擴充位置供日後加入簽章。Share Platform 發行另案處理。 [3G-1 實作與驗收](reviews/PHASE3G_SLICE1_REPORT.md)

已發布的知識庫由 OEP 核心持有。停用、回退或移除建置外掛後，已發布版本及助理綁定繼續供查詢。移除保留外掛工作區資料。

## 2026-11-21　Stage 3 架構整合

以下為已收斂的設計及既有約束。Stage 4 仍待 owner 核准 v2。 [ADR](ARCHITECTURE_DECISIONS.md) · [v2 計畫](IMPLEMENTATION_PLAN_V2.md)

- ADR-001、002　鎖 OpenCode v2.3.2 binary、client、OpenAPI SHA-256。OpenCode 擁有 harness，OEP 薄 adapter 只做接入與對帳。
- ADR-003、009　OEP BI 服務擁有 job/effect ledger，立即、定時、Run Now 同走 claim。OpenCode Automation 首版關閉。Telegram 採 durable inbox/cursor、at-least-once 與業務冪等。
- ADR-005、006、008、014　獨立同源 Web、loopback 加 upstream password、OEP 代理與 Host/Origin/CSRF 驗證。XLSX 受控轉換。SSE 用重連對帳，log 保存去敏關聯識別值。
- ADR-010、011　核准後的 revision 由一致發布指標及不可變內容保留，遷移先乾跑及 shadow，備份可驗。先用 FTS5 與繁中詞法。
- ADR-012、013　AEP 唯讀，公開 repo 不放公司程式、資料、設定、端點或 secrets。以獨立實作及合成 fixtures，管理分發授權，憑證存本機受保護空間。
- ADR-015、016　分層驗證並提前建知識基線。SOP→Excel 驗收 5/5、openpyxl 逐格與故障注入。

ADR-004、007、017 的入口範圍、語言及 Windows 策略待裁決。開工條件、授權、Gateway、驗收口徑與產品範圍統一放在 [待 owner 決定](IMPLEMENTATION_PLAN_V2.md#待-owner-決定)。Claude 只交叉讀 Codex §A、§G、§H。此紀錄只依讀碼、metadata 與文件，沒有應用程式執行結果。

## 2026-11-21　Stage 4 核准與 Phase 0 開工

Owner 回覆「接受所有建議預設並開工」。以 Asia/Taipei 日期記錄，確認 v2 及 D01–D09 全部建議預設。此輪從 `60bbe88` 啟動 `phase-0/spikes`，執行至 Phase 0 gate 即停。

- D01　OEP 自有程式採 MIT。AEP 唯讀且僅參考，使用獨立編寫的程式與合成資料。
- D02　採可撤銷、限模型、限預算的測試 gateway key。Owner 授權使用現有測試 gateway 進行低流量、合成 S2；實際 key scope、retention 與模型 egress 仍須確認。現有憑證依 owner 指定優先取程序環境，缺少時讀取 Windows User scope，僅保存在記憶體。禁止管理端點。
- D03　明確 Ask 入口先檢索並強制共用 verifier。
- D04　TypeScript／Node.js 24 LTS 為主，Python 限必要的文件轉換和 openpyxl 驗證。
- D05　先匯入已發布快照與 provenance。
- D06　Windows 11 x64 使用者登入後常駐，24 小時補跑，RPO ≤24 小時、RTO ≤30 分鐘。
- D07　雙 Telegram bot、私聊 allowlist，限核准的公開連結。
- D08　合成 SOP 和逐格 oracle 需 owner 或指定 reviewer 核定。此回覆核定流程，個別內容待審。
- D09　固定 OpenCode v2.3.2 binary、client、OpenAPI hash，採獨立 OEP Web，通用 Automation 預設關閉。

Phase 0 僅提交 probes、報告、合成 fixtures 與 repo hygiene。所謂一次性 probe 指實際執行狀態與下載檔存於 worktree 內隔離且忽略的 `.phase0/`，可重現腳本納入版本控制。下載與靜態檢查可先完成，任何 OpenCode 執行須在隔離環境內進行，與工作目錄或停用 tools 分開驗證。

## 2026-11-21　Phase 0 觀察、解讀與 gate 阻擋

- ADR-001、002、003、006、014、017　Windows 安裝包及規格 pin 通過。此主機無可用的私有 Windows VM，OpenCode 只在固定 Linux 容器執行，以唯讀 worktree、獨立暫存 profile、loopback 和密碼補取契約證據。Windows 原生 OpenCode 的版本、API、SSE、listener 和 Job Object 行為保留 **UNVERIFIED**。實體主機的 Node 合成 Job 測試可獨立採信。睡眠／登出僅在私有 VM 執行。Automation 以 flag 測到單次漏跑，MVP 繼續關閉。
- ADR-002、013、015　透過固定 OpenCode 測得兩個已選 alias 的 20 個連續成功工具回合。兩個已列出的候選 alias 回 400，不可啟用。`/v1/models` 的無憑證 500／錯誤憑證 400 仍不符合認證驗收，需管理員對帳並證實該 key 為受限可撤銷 key。固定 model 層 `tool_choice` 會跨工具步重複套用，故 forced 首次呼叫通過，但完整自然終止的 forced turn 仍失敗。候選 alias 的單句健康證據不能核准工具或媒體。長輸入、429、5xx、timeout 採合成注入，真服務行為保留 **UNVERIFIED**。
- ADR-005、014　附件入口拒絕客戶直接提供 URI，只有 probe 可用自己的合成 bytes 建立 URI。S4 三次斷線達標。將 v2 的「斷線／overflow」保守解讀為另列 upstream overflow 證據，實際 overflow 仍未驗。受控轉換及單一 proxy 都是 spike。
- ADR-004、007、012、015、016　合成 48 題固定且測得文字檢索指標，owner 尚須另行核對 D08 的 SOP 與 oracle。本輪不上真資料。AEP 維持唯讀參考，新增程式與合成資料依 D01 採 MIT。

Phase 0 gate 維持 **未通過**。不降低 Windows、Gateway 與獨立 review 的門檻。 [v2 Phase 0 修訂](IMPLEMENTATION_PLAN_V2.md#2026-11-21phase-0-實測修訂) · [完整 gate 證據](reviews/PHASE0_GATE_REPORT.md)

## 2026-11-21　Phase 0 審查修正第 1 輪

- I-1　Phase 0 relay 只在合成回合首步轉送 forced `tool_choice`，比對唯一工具結果後改用 `none`。兩個 alias 各完整跑完一次。原 FAIL 及本輪結果一併保留。 [S2](validation/p0-s2-gateway.md)
- I-2　Secret scan 加入 RFC 1918 IPv4 規則，涵蓋無 scheme 和帶 port 的位址，獨立於程序環境值。合成正反例隨 Phase 0 驗證。
- I-3　`--network bridge` 限於 Phase 0 Gateway probe。Phase 1 加入 relay-only 出口設計及 Windows VM 正反例驗收。此輪只記錄設計。 [S5](validation/p0-s5-security.md) · [v2 出口修訂](IMPLEMENTATION_PLAN_V2.md#phase-1-egress-acceptance)

O-1 至 O-4 維持未結，Phase 0 gate 未通過。本輪修正待獨立複核。 [Claude Code 首輪審查](reviews/PHASE0_CLAUDE_REVIEW.md) · [Phase 0 gate](reviews/PHASE0_GATE_REPORT.md)

## 2026-11-21　Phase 0 待辦責任分派

- O-1　Gateway 管理員負責提交受限 key、egress 與 retention 證據。
- O-2　Gateway 管理員負責說明無 key 回 HTTP 500、錯 key 回 HTTP 400 的根因及預期認證行為。
- O-3　Owner 指定「use GPT dots to test」。此為 owner 指定環境，細節待釐清（owner-named environment, details pending clarification）。Windows 11 x64、隔離條件、原生 OpenCode、睡眠及登出均待驗，阻擋狀態維持。
- O-4　Owner 親自核定 D08 合成 SOP／PDF 與逐格 oracle。 [Oracle 填寫範本](validation/d08-oracle.template.md)

O-1 至 O-4 維持未結與原 gate 狀態。提交清單見 [HANDOFF](HANDOFF.md#phase-0-owner-checklist)。

## 2026-11-21　Owner 核准 Phase 0 gate 修訂

Owner 在對話選擇「照我的建議放寬」。此修訂取代原 v2 的 O-1 至 O-4 全部結清門檻，原標準及驗收歷史保留。

- O-1／O-2 為 Gateway 管理員負責的 **TRACKED KNOWN RISKS**，尚未通過。Gateway 只用於合成資料 spike，憑證不得寫入 repo、log 或 trace，保留去敏與 secret scan。OEP 將每個非 2xx 視為失敗。新 relay 的真憑證限 HTTPS。
- O-3a 在這台 Windows 11 x64 主機做原生基本測試。使用獨立的暫存 profile/data、密碼及 `127.0.0.1`，在 Job Object 中運行固定的 v2.3.2，驗證啟動、認證、mock relay session/prompt、SSE、IPv4/IPv6 listeners、正常停止與無殘留。
- O-3b 睡眠／喚醒、登出／再登入延期追蹤，尚未通過。「GPT dots」是 owner 指定而細節待釐清的環境，未確認為 Windows VM。
- O-4 由 owner 親自核定。Phase 0 提供合成 SOP／PDF、預期 XLSX 與逐格 oracle 草案。核定是 Phase 1 E2E 驗收門檻。 [D08 草案](validation/d08-oracle.md)

新 gate 須同時有 R-1 至 R-9 與 4 項 Minor 修正及反例、由 Claude 安排的獨立複核無未結 Critical／Important，以及 O-3a 通過。三項皆滿足才可記錄 **conditionally passed**。 [v2 修訂](IMPLEMENTATION_PLAN_V2.md#phase-0-owner-amendment)

## 2026-11-21　Owner 免除 O-3b 真實 OS 驗證

O-3b 狀態為 **WAIVED by owner – not tested**。Owner 已免除睡眠／喚醒及登出／再登入測試。O-3b 無 GPT dots、VM 或 Hyper-V 工作，也無 PASS 證據。

D06 的登入常駐、登出暫停、睡眠恢復對帳、24 小時補跑、RPO ≤24 小時及 RTO ≤30 分鐘均為 **UNVERIFIED** 設計假設。Phase 4 保留啟動／恢復對帳實作，以模擬時鐘跳躍、終止程序與重啟做單元及整合驗收。結果僅驗證模擬條件，無真實 OS 睡眠或登出證據。使用者文件須寫明，在 owner 於真實使用中驗證前，OEP 對跨真實 OS 睡眠／登出的排程正確性無保證。

Phase 0 修訂後的三項 gate 條件維持。R-1 至 R-9 與 4 項 Minor 修正及反例、乾淨的獨立複核和 O-3a 通過齊備後才記錄 **conditionally passed**。 [v2 修訂](IMPLEMENTATION_PLAN_V2.md#phase-0-owner-amendment)

## 2026-11-21　Owner 核定 O-4 最小 D08 smoke oracle

Owner 明確回覆「O-4 OK」。核定 `Readings` 的 `A1:C3` 和 `Run` 的 `A1:B2`，共 13 格，精確相等，容差 0，僅用合成資料，禁止公式及額外工作表。Owner 核閱 Markdown SOP 與 oracle；核定以 PDF 抽取結果與兩者一致、逐格與核定雜湊測試通過為條件。O-4 不再開放。更改核定值或規則需事先取得新的 owner 核准。 [核定內容與 SHA-256](validation/d08-oracle.md)

用途限最小管線接線 smoke。含計算的多步驟 oracle 是可另案選擇的 Phase 1 工作，本輪未建立。Phase 0 gate 仍待獨立複核。

## 2026-11-21　Owner 豁免結案並啟動 Phase 1

Owner 已將 Phase 0 合併至本機 `main`（`1c45494`）並授權實作 Phase 1。Phase 0 以 **owner waiver** 結案，原 v2 及修訂後的 gate 均未通過。O-1／O-2 繼續追蹤，O-3b 維持免測，O-4 維持核定的 13 格精確相等最小煙霧 oracle，D01–D09 繼續適用。

下列五項 probe 證據降為 **UNVERIFIED**：

- S4　跨其他客戶端／路徑的重複送件計數。
- S4　已收到緩衝事件後串流切斷時的重連。
- S2　工具執行失敗時的回合內容、call ID 與結果形狀。
- S4／S2　probe teardown 錯誤處理。已知有跳過清理、`SyntaxError` 轉 502 後 exit 0、原始原因遺失的路徑。
- S6　Windows Job supervisor 將 worker 的 `null` 退出碼當作 0。

三項 Minor 一併列為 **UNVERIFIED**：Git 設定文件未區分兩把鎖、`windows-job.cs` 未檢查 `CloseHandle` 回傳值、secret scan CLI 未給模式時靜默 exit 0。Phase 1 只在現有產品測試直接涵蓋時補證據，這份清單不阻擋開工或另開一輪舊 probe 複核。

Owner 允許 Phase 1 使用設定中的 Gateway URL。測試 Gateway 採 LAN 明文 HTTP，token 傳輸未加密，後續可請 Gateway 管理員提供 HTTPS。

## 2026-11-21　Phase 1 PoC 的實作與驗收口徑

- 啟動時一次選一個已核准 alias，預設 `gpt-5.4-mini`。以固定 OpenCode、同一 provider 與 relay 驗合成 nonce。任一請求非 2xx 或健康檢查逾時，該次驗收失敗。OEP 以 durable ID 對帳，不重送 prompt 或自動切換 alias。
- 每次 Excel campaign 建獨立 OpenCode profile，且每次 run 新建 workspace 與 session。OpenCode 執行檔案工具，模型寫出 `program.js`。OEP 的 Node 工作程序提供固定 `writeWorkbook` 介面執行產物步驟，並以 SQLite 留存狀態、收據及 SHA-256。此工作程序只用於合成 PoC。
- 直接使用 D08 核定資料、逐格 JSON 與 13 格精確相等規則。五回合交替餵 Markdown 與 PDF，驗證實際送件、工具寫檔及獨立 openpyxl 核對。合成供應方結果單獨保留。 [D08 核定](validation/d08-oracle.md)
- 本輪採實體 Windows 11 x64 檢查 launcher、relay 與 agent 層的檔案權限。v2 的目標 VM、網路出口和防火牆旁路驗收維持 **UNVERIFIED**。 [驗收紀錄](reviews/PHASE1_GATE_REPORT.md)

## 2026-11-21　Gateway 恢復後的真模型重測

- 以各 alias 的啟動 nonce 為准入條件。若完整的 HTTP 200 回覆沒有可用內容，保留該次為失敗，啟動檢查最多以新 session 重試一次。一般驗收的空回覆若未產生程式，記為該回合失敗並重算連勝。每次送件仍使用各自 durable ID，不重送同一 ID。
- 每個通過健康檢查的 alias 交替跑 D08 Markdown 與 PDF，最多九筆，達到實際連續五筆即停止。故障驗收先讓真模型寫程式並保留原檔與雜湊，再於各 run 的工作目錄注入故障。
- 每次保留 relay 與上游 HTTP 狀態、可見輸出的類型、各請求延遲及 Gateway 有回傳的 token 用量。完整空回覆與未完成的串流有各自的紀錄。測試 Gateway 維持先前核准的 LAN 明文 HTTP，憑證在該段傳輸未加密。 [重測證據](reviews/PHASE1_GATE_REPORT.md#gateway-恢復後的真模型重測)

## 2026-11-21　Owner 啟動 Phase 2

Owner 已將 Phase 1 合併至 `main`（`e616e6a`）並推送，授權在 `phase-2/web-gui` 開始 Phase 2。普通真模型測試共 23 筆，19 筆通過，兩個 alias 各有同輪連續 5 筆通過。真故障注入的 7 個負例全數判失敗。Phase 2 依 v2 交付 Windows 單鍵啟動、同源 Web、附件、即時進度、產物下載及 BI 待審介面 stub，止於 Phase 2。 [Phase 1 驗收](reviews/PHASE1_GATE_REPORT.md) · [Phase 2 計畫](IMPLEMENTATION_PLAN_V2.md#phase-2同源-weblauncher-與附件)

- 保留限制。AEP 唯讀，禁止推送、強制推送、重寫已發布歷史及直接提交至 `main`。禁止刪除或覆寫目前 worktree 或 OEP 資料目錄以外的檔案。禁止 Gateway 管理端點。已追蹤檔案只使用去敏設定，維持既有 hooks 與掃描，提交前跑 `npm run scan`。
- 工作方式採最簡可行作法。取消例行加審、逐斷言 mutation、舊 Phase 0 probe 加固及小決策逐項請示。每個提交聚焦一件事。保留 lint、typecheck、test、build 的實際輸出及所有真模型嘗試，含失敗與重試。開發結束交由 Claude Code 做一次輕量複核。
- Gateway 使用程序或 Windows User scope 的 `OEP_LITELLM_BASE_URL`、`OEP_LITELLM_API_KEY`，位址及 token 不寫入輸出、日誌或提交。延續核准的 LAN 明文 HTTP 與 `gpt-5.4-mini`、`claude-haiku-4-5-20251001`。沿用 relay 和有界的模型重試。UI 顯示去敏逾時、空回應及未確定的送件結果。
- Web 採同源靜態 HTML、CSS 及原生瀏覽器 JavaScript，無前端建置依賴。附件透過單檔 HTTP 請求送入，UI 負責拖放及選檔。自動測試使用 HTTP 契約與可用的 Windows Chromium 瀏覽器。

## 2026-11-21　Phase 2 實作取捨

- Windows 捷徑採 VBS 隱藏啟動 PowerShell。首次具備系統工具及核准 Gateway 設定後，由啟動器補齊 npm 依賴、Windows 固定版執行檔與 OpenAPI。啟動以本機版本、認證及 listener 驗證為準，Gateway 請求於使用者送出訊息時開始，服務逾時仍可打開對話與檔案清單。同帳號第二次啟動通知既有主程序重新開頁。
- PNG、JPG、PDF 以伺服器從已核對的 bytes 自建媒體附件。UTF-8 文字與有工作表／列號的 CSV 投影作為模型文字輸入。存檔單檔 20 MiB，每個會話的上傳工作區 200 MiB，計入原檔及 CSV 投影。模型暫存使用專用工作目錄。每則訊息的原始媒體合計上限 40 MiB、文字合計上限 1 MiB。Gateway relay 保留有界請求體及逾時。PDF 交核准模型處理。
- Web 運行中一次派送一個模型 turn，讓同機兩個以上的會話可保有獨立資料及台帳，並可精確關聯 Gateway 請求。OpenCode 內部重試保留由 relay 稽核。OEP 每個 ID 派送一次，後續依同一 ID 對帳。OEP 重啟後未驗證的工作顯示失敗或待核對。對話從 OpenCode 讀取，OEP 只保存自身會話映射、附件、run、收據及產物 manifest。
- Web Excel 由助理將資料寫入僅當次 run 可寫的 JSON 檔。OEP 只解析資料並驗證 JSON 與工作簿，使用 Phase 1 現有工作簿編碼器建立固定值 XLSX。產物限制為 4 張、每張 20 列／12 欄。BI 待審列使用固定假資料。
- Chromium 驗收採已安裝的 Edge／Chrome 與 Node 內建 WebSocket，無 Playwright 下載。Windows 腳本測試由 WSH 實際啟動，測試邊界攔截最後的 OS 瀏覽器交接，保護目前的使用者瀏覽器；另外以隔離 Chromium profile 驗 UI。

## 2026-11-21　Owner 啟動 Phase 3a 並安排 GUI 功能對照與版面

- Owner 確認 Phase 2 已推送、基本對話可用。保留現有 GUI 視覺風格，對照 AEP Web 的全部適用 Settings／Operations，版面依 Codex／Claude Code／T3 Code 的 sidebar、中央串流對話、底部輸入框及輔助面板安排，含設定、鍵盤與淺深主題。
- 以唯讀來源記錄功能、替代方案、階段及驗收，延續 D01 獨立實作。2b 盤點先提交，通用 GUI 後續分批交付。3a 僅新增現有視覺風格的知識頁入口與 Ask，3b／4 分別接入寫入審核、Telegram 與排程。2b gate 完成後才打包。
- 本輪工作限制集中於破壞性操作。AEP 唯讀，禁止 push、強制推送、重寫已發布歷史、直接提交 `main`、刪除或覆寫 worktree 與 OEP 資料目錄以外的檔案，以及呼叫 Gateway 管理端點。合成資料、既有 hooks、提交前 `npm run scan` 續用，憑證、真實主機及公司資料不入提交。
- 取消 Phase 3a 額外審查與 mutation，常規實作決定採簡單且可逆作法並記錄。lint、typecheck、test、build、模型嘗試與報告的逐項門檻仍需驗證。Gateway 維持 User scope 回退、兩個核准 alias、短次數重試與先前明文 LAN 紀錄。
- 文件自查確認 D01、D03、D04、D05、D07、D09 及 3a→3b→4 依賴完整。已在追加條款釐清 2b 並行與打包 gate，並更新舊的 3a 獨立複核任務。Phase 2 未驗項目保持歷史狀態。 [計畫修訂](IMPLEMENTATION_PLAN_V2.md#phase-2b-gui-parity)

## 2026-11-21　Phase 3a 實作決策

- 使用 Node 24 內建 SQLite，原始快照、正規化快照及證據依 SHA-256 存 blob，與 FTS5、發布指標合為同一交易。相同修訂內容固定，較舊版本保留。CLI 匯入時以 `--allow-model` 明確授權該修訂送模型。唯一 Python 步驟為核對 AEP BI 舊封裝的數字正規化與 digest。
- 明確 Ask 使用與聊天同規格的獨立 LiteLLM relay，一次只讀一座 vault。每一項公開答案均由已驗證的逐字摘錄組成，可開展原段；另檢測顯式引文指令及中英混合的技術詞匹配。OpenCode 保有一般聊天 harness，MCP 呼叫同一 Ask 及 verifier。保留 Phase 3a 計畫中「透過 OpenCode 生成」與實際採 relay 生成的差異。 [驗收報告](reviews/PHASE3A_GATE_REPORT.md)
- 以 Phase 0 的 48 題加 10 段合成干擾語料重跑真模型。第一輪 Haiku 的錯誤證據保留，後兩輪兩個 alias 達門檻。現行 OEP 服務持有 Windows 單實例鎖，原生合成測試經明確注入使用專用 mutex，正式啟動仍採原本的鎖。 [操作與評分](validation/p3a-knowledge.md)

## 2026-11-21　Phase 3a 儲存庫資料夾取捨

- 先支援 BI 的已發布 SQLite。以發布紀錄順序解析標籤，僅驗選中標籤與其成品。發布紀錄無法判讀、最新 tag 缺件或成品不符時，保留目前的 OEP 世代。沒有發布紀錄時回報未發布。Wiki 資料夾提供結構檢查，既有 Wiki manifest 與合成快照匯入沿用原契約。
- 在既有 OEP SQLite 以每筆發布事件建立不可變世代。原始 SQLite、卡片、欄位出處、關係、證據與 FTS5 同交易持久化，最後切換指標。發布排序以 clock 為準，可重發舊 tag。保留既有世代供明確回復，較舊輸入不取代目前的發布。證據出處以快照內資訊為準，原始文件的獨立核對與撤回紀錄重播留待實際版本確認。
- Web 以現有同源配對及 CSRF 驗證接收本機完整路徑。結構檢查預設遮蔽 tag 及深層路徑，CLI `--show-names` 在本機解除名稱遮蔽。預設匯入只供本機持有，獲明確模型授權的世代才供 Ask 使用。 [格式與操作](validation/p3a-repo-reader.md)

## 2026-11-21 Phase 3b implementation decisions

- Store review schemas, original drafts, saved edits, job claims, effects and notification intents as additive SQLite tables. Commit the reviewed snapshot, blobs, FTS index, pointer, review receipt and outbox intent in one transaction.
- Keep the Phase 3a snapshot and SQLite format readable. A vault with an installed review schema accepts new active publications through review. Existing published imports remain available for unmanaged vaults.
- Use a distinct candidate ID as the job, review and notification deduplication key. Compare the saved edit number during review and the published predecessor during publish and rollback.
- Normalize known AEP SQLite layouts 8, 9 and 14 in memory. Fail closed on unknown versions and use the OEP data directory for writes.

## 2026-11-21　Phase 3a 檢索與 Gateway 拒絕

- D03 補充。FTS5 匹配結果按 NFC 與空白正規化後的文字合併，保留每筆段落識別碼、卡片、來源與位置。每組以最佳 FTS5 匹配選出代表，再按詞法訊號排序。Ask 對代表段落的原文、來源、位置及雜湊執行既有引用驗證。多來源關聯留在檢索結果內，共用引用契約維持原樣。
- 每次 Ask 最多提供 5 段、合計 20,000 UTF-8 bytes 的段落正文。這是以 byte 為基礎的 tokenizer 的保守正文 token 上限，問題、JSON 包裝及固定指令另計。既有 SQLite 發布世代可直接查詢。
- Relay 將不可重試的 4xx 交給 Ask 作為 `gateway-rejected`，一次結束並以固定繁中文案呈現。429 與 5xx 維持原重試策略。 [驗證](reviews/PHASE3A_RETRIEVAL_REPORT.md)

## 2026-11-21　Phase 3b review improvements

- BI changes use an explicit parent and content-addressed source uploads. The existing candidate API remains available. Human review and the same atomic publication and intent transaction apply to both paths.
- First-publication rollback records deactivation and retains the vault and history. Reactivation is an explicit review action. Ask and MCP use a SQLite read-only connection.
- Owner decision for 3b-R5. Model proposal is available by default to anyone who can see the BI vault. Permission is handled externally. Proposal requires an explicit action, deterministically validates every quoted excerpt, and creates only a pending review. The UI and operations guide state that source text leaves the machine through the LAN HTTP Gateway. Ask retains its existing publication-level model permission.

## Phase 4 implementation decisions

- Key Telegram intake by bot slot and update ID. The owner and bot binding protects the ledger when credentials change. Private conversation topics use separate OpenCode sessions.
- Keep a send with unknown delivery in the outbox for reconciliation. Retry an explicit rate limit using the server delay. Preserve BI publication intents and use their review IDs as outbox keys.
- Use a local date and configured time as the daily occurrence identity. Run Now uses the same key, so a repeated DST minute and overlapping triggers share the BI effect.
- Keep downloaded binary originals and blocked public URLs in the inbox. UTF-8 supplements let an owner stage a review without enabling automatic model use.

## Phase 4 Technical Lead follow-up

- Store inbox first-seen time and processing attempts. Stop after 120 seconds from the first attempt or 20 attempts. Commands have a separate lane. Preserve failed updates and create their replies in the same transaction.
- Long poll for 25 seconds per bot. Saved inbox processing and outbox delivery run independently of that request.
- Treat a configured active BI target as owner authorization for the existing model proposal flow. Preserve the target per intake. Exact-source quote validation and human approval still apply.
- Allow the owner to resend an uncertain notification from the work view after confirming the duplicate risk.


## Phase 2b 工作台實作

會話名稱及刪除標記使用附加 SQLite 表，讓既有會話及稽核資料可保留。主題及最後選擇存於瀏覽器。助理設定依接收回合時的值，沿用既有 OpenCode 文字輸入。


## Phase 2b Slice 1b 專案範圍

工作台提供兩個由 OEP 管理的工作根目錄。舊會話歸入主要工作區，原 API 路徑保留主要工作區語意。專案路徑先驗證會話歸屬，再讀取狀態、訂閱事件、上傳附件或下載產物。側欄只展開目前專案的會話。

## Phase 2b Slice 2A 工作台取捨

- 助理 Markdown 由 DOM 建立文字和區塊。工具由 OpenCode 訊息對帳並在伺服器遮蔽網址、憑證及絕對路徑。活動摘要使用既有 SSE 的事件識別碼，保存每個會話最近 60 筆可顯示事件。
- 停止路由以會話及回合 ID 定址，沿用本機配對與 CSRF。等待 OpenCode 中斷及狀態對帳後結束回合，取消狀態禁止工作簿完成與下載。未能確認中斷時保留待核對狀態。
- 沿用 Relay 完整框架檢查和跨框架遮蔽。逐 token 顯示與重連後遺漏事件補齊仍待驗收。 [驗收報告](reviews/PHASE2B_SLICE2A_REPORT.md)

## Phase 2b Slice 2B 會話面板

- 分頁以專案會話路徑保存於瀏覽器。窄版以底部面板顯示。附件下載與預覽以現有記錄核對檔案身分及雜湊，移除沿用原本的配對及 CSRF 驗證。
- HTML 附件以現有 UTF-8 與大小規則驗證，預覽在空白 sandbox 屬性的 iframe 內使用限制外部資源的 CSP。PDF 提供檔案資料及下載。
- XLSX 比較使用既有轉檔器輸出，按工作表名稱與儲存格位置比對同會話前一版同名產物。
- Relay 的遮蔽行為取決於整個欄位，固定尾端視窗無法保持此語意。保留原 Relay，生成中顯示等候秒數。 [驗收報告](reviews/PHASE2B_SLICE2B_REPORT.md)

## Phase 2b Slice 2C 設定

- 設定使用既有配對與同源 CSRF。SQLite 採新增資料表保留原助理欄位與會話模型，修改設定時在同一交易留存分類及時間。外觀包含 90 KiB、寬高各 1024 像素的 PNG／JPEG。舊瀏覽器主題在首次儲存外觀前仍可讀取。
- 啟動與手動重新檢查對核准模型各送一次固定合成訊息。手動檢查相隔 30 秒。會話切換使用固定版 OpenCode 的模型切換方法。
- 歷史訊息及位元組超界時以完整回合省略。工具數超界時在 relay 阻擋該批呼叫。回合時限到達時中斷推論並與 OpenCode 核對停止狀態。

## Phase 2b Slice 2D 對話操作與設定

- 斜線指令使用固定清單。知識指令沿用已發布證據驗證及知識頁的引用呈現。
- 回覆連結、註記與動作決定保存在 Web 台帳。會話刪除動作卡記錄接受與拒絕，沿用既有 OpenCode 工具核准策略。
- 唯讀資料夾以專案為範圍，使用 OEP 受限的檔案開啟檢查附加副本。工作根為 OEP 管理的每會話沙箱。語音設定存在瀏覽器，轉錄只更新輸入框。 [Slice 2D](reviews/PHASE2B_SLICE2D_REPORT.md)

## Phase 2b Slice 3A

- 概覽以已發布快照為資料來源。伺服器分頁每次最多 25 張卡片，搜尋沿用 SQLite FTS5，重建沿用原子交易。來源欄位、狀態或歷史缺資料時顯示「無資料」。
- 問答保留個別發布版本的模型授權。品質題集儲存在 OEP 知識庫 SQLite，兩題並行上限由瀏覽器及伺服器共同執行。合成示範庫預設本機瀏覽，可明確授權使用模型。
- 示範移除停用示範發布指標。Atlas 網址保存在本機設定，交由瀏覽器在確認後開啟。新會話在建立時記錄 BI 工具開關，已建立會話沿用自身設定。 [驗收](reviews/PHASE2B_SLICE3A_REPORT.md)

## Phase 5 Windows 發行建置

- ZIP 內附固定版 OpenCode 和鎖定的 Node 正式相依套件。Node.js 24、Python 3.12 和 PowerShell 7 由使用者準備。Excel oracle 的 Python 套件以鎖定雜湊安裝。
- ZIP 未簽署。檔案清單逐項列 SHA-256 與大小，ZIP 的外部 SHA-256 同時涵蓋清單。 [發行驗證](validation/p5-release.md)

## Phase 5B 維護與回復

安裝使用每使用者版本目錄和 current.json。備份與回復須先關閉 OEP，以線上備份 API 擷取 SQLite，回復先在同層目錄驗證再重新命名。強制取代前保留原資料和額外安全備份。備份清單只列需要重綁的憑證名稱。D06 和 O-3b 驗證狀態延續既有決策。 [操作文件](OPERATIONS.md)

## Phase 5C 資料相容與中斷復原

使用新版 SQLite 寫入前，先保留一致備份及清單 SHA-256，並原子寫入 `prepared` journal。資料對帳完成才切換版本。中斷時回復到同一筆備份。回退用 `restoring` journal 及固定的暫存與原資料目錄名稱跨重新執行辨識目錄交換進度。完成後保存原資料和待處理工作的列雜湊供對帳。舊版拒絕超出支援範圍的 `user_version`。

## Phase 5D release decisions

Generate CycloneDX, third-party license text and NOTICE from the pinned production inventory. Retain PowerShell 7 for maintenance and Job supervision. The bundled variant uses relative runtime paths and Windows Script Host for hidden launch. Chromium verification remains manual pending evidence of a usable hosted-runner browser.

## Phase 2b Slice 4A

內建知識 MCP 由啟動器管理，設定頁沿用既有 BI 查詢開關。OEP 僅公開固定工具名稱與 OpenCode 的狀態代碼，連線錯誤原文留在執行環境。通用 MCP 的憑證與專案隔離設計待實作。 [驗收紀錄](reviews/PHASE2B_SLICE4A_REPORT.md)

## Phase 2b Slice 4B

自訂 stdio 定義儲存於 Web SQLite。憑證參照採用 `OEP_MCP_<ID>_<NAME>`，後續值儲存沿用 Windows User-scope 環境變數。回復時以備份資料庫核對清單中的參照名稱。專案允許清單與資料範圍說明作為 Email 舊設定的替代，維持由 MCP 管理。 [進度](reviews/PHASE2B_SLICE4B_REPORT.md)

## 2026-11-21　自訂 MCP 套用模型（Technical Lead）

Slice 4B 留下的整合問題：Web 啟動器共用單一 OpenCode 執行環境，無法為不同專案各自注入 MCP 設定。決定如下。

- **設定在啟動時寫入。** 所有已啟用的自訂 MCP 伺服器在 OEP 啟動 OpenCode 時寫入執行環境設定。新增、修改、停用、移除伺服器後，需「重新啟動執行環境」才會生效，設定頁提供明確按鈕及提示，並說明不會中斷已存在的資料。不使用 OpenCode 的 experimental 動態新增與移除端點。
- **專案可用清單用會話權限規則實作。** 伺服器對特定專案不可用時，該專案新建立的會話以權限規則拒絕該伺服器的工具，作法與 BI 查詢工具開關相同。模型看不到被拒絕的工具，以合成模型的請求紀錄驗證。
- **憑證值只經子程序環境變數注入。** 值保存於 User-scope 環境變數（`OEP_MCP_<ID>_<NAME>`），啟動時由啟動器讀入並只交給 OpenCode 子程序，不寫入設定檔。
- **理由：** 動態端點為 experimental 且固定版本的行為變動風險高；重啟套用行為單純，可測，也和 D06 的啟動／恢復對帳一致。
- **捨棄的替代方案：** 動態新增與移除（風險高）；每專案各自啟動一個執行環境（資源與單一實例鎖衝突）。

## 2026-11-21　自訂 MCP 傳輸與工具權限

自訂伺服器由 OpenCode 在連線時啟動 OEP 的 stdio 傳輸程序。本機程式從環境取得其憑證值。遠端傳輸程序從環境建立 HTTPS 標頭，每次 HTTP 請求固定到這次驗證的 IPv4 位址並拒絕所有重新導向。遠端使用此傳輸程序將 DNS 驗證綁定至實際 TLS 連線。固定版遠端設定可指定 URL 與標頭，DNS 固定與重新導向限制由 OEP 執行。遠端支援 Streamable HTTP POST 的 JSON 與 SSE 回應，使用靜態標頭憑證。設定檔及定義檔僅存憑證參照。移除定義後 Windows 憑證仍可供回復定義時使用。

專案允許清單與個別工具的權限寫入新會話。個別工具開關適用於已驗證可精確對應的工具名稱。其它工具名稱在測試結果中可查看。重啟採用原工作資料及 profile，在對話或工作處理中回覆稍後重試。 [驗收紀錄](reviews/PHASE2B_SLICE4C_REPORT.md)

## 2026-11-22 GUI 外殼以 AEP 版型重做

- **決策：** 擁有者安裝使用後認為 OEP 畫面雜亂、不如 AEP。暫停補功能缺口，先以 AEP 的版型（左側單欄導覽、主區單欄、輸入框為中心、無常駐右欄）重做前端外殼。後端、API 與安全邊界不變。藍圖見 `docs/GUI_REDESIGN_BLUEPRINT.md`，擁有者確認後才派工。
- **理由：** 先前以功能對照表驗收，沒有以日常使用順手度驗收。在版型不對時繼續補功能會增加雜亂。
- **捨棄的替代方案：** 只整理現有畫面（版型不變，無法解決三欄常駐與側欄堆疊）。

## 2026-11-22 多助理採主助理協調模式

- **決策：** 主助理擔任協調者（orchestrator），和使用者溝通並把工作交辦給專職助理。專職助理有各自的工作資料夾、知識庫、能力與通道。使用者可直接和專職助理對話，這些對話不進主助理紀錄。交辦由 OEP 控制，只有一層，每次在專職助理端開獨立執行紀錄，主助理只取得結果。細節見 `docs/PHASE3_REQUIREMENTS.md` 4.9。
- **理由：** 擁有者指定。各專職助理的範圍（知識庫、工具、檔案）可隔離與稽核，主助理保持單一溝通入口。
- **捨棄的替代方案：** 所有助理平行、無協調者（使用者需自己分派工作）；使用 OpenCode 內建子代理（共用工作資料夾與工具設定，無法隔離與完整稽核）；多層交辦（循環與費用失控風險）。

## 2026-11-22 Phase 3 擁有者決議

- **決策：** Share Platform 沿用 AEP 的公司服務，API 參考 AEP repo 唯讀、獨立實作。外部代理（Claude Code、Codex）只做 coding 幫手，只可送公開資料，以機密標記在送出前阻擋；Copilot 暫緩。WhatsApp 最後做，先設計通用通道介面。客製 MCP 為標準 MCP over HTTP（FastAPI 實作）。名片寫入前需審核。分期順序依 `docs/PHASE3_REQUIREMENTS.md` 第 5 節，決議全文見第 7 節。
- **理由：** 擁有者決定。
- **捨棄的替代方案：** 外部代理取代對話模型（資料外送範圍過大）；先做 WhatsApp（需要對外網址與 Meta 商業帳號）；MCP 走 REST 轉換（協定已是標準 MCP，不需要）。

## 2026-11-22 介面支援繁體中文與英文

- **決策：** 工作台介面以語言檔提供繁體中文與英文，可在設定與頂列即時切換，預設繁體中文。排在 GUI 收尾之後、新功能之前；此後新功能字串必須兩種語言同時交付。細節見 `docs/PHASE3_REQUIREMENTS.md` 第 9 節。
- **理由：** 擁有者要求。在新增大量功能前抽出字串，成本最低，也避免之後逐頁回補。
- **捨棄的替代方案：** 功能全部完成後再翻譯（需重改所有新頁面）；引入大型 i18n 框架（前端是原生 JS，簡單的鍵值語言檔即可）。

## 2026-11-22 Phase 3A 模型清單與套用方式

### 決策

啟動工作台及手動重新整理時，向閘道查詢模型。OEP 在現有工作台資料庫保存最近一次成功查詢的模型 ID、時間及擁有者選擇。查詢失敗時沿用成功清單，第一次查詢失敗則顯示內建模型。未儲存選擇的安裝沿用兩個內建模型及原先的預設值。擁有者最多選八個模型，名單變更在執行環境閒置時重新啟動套用。原模型被移除的會話在下一則訊息切換到當時的預設模型，並顯示通知。

### 理由

閘道清單可能變動。保存成功清單可支援離線開啟設定，明確的選擇維持轉送許可範圍。OpenCode 在啟動時載入模型設定。使用既有的閒置重啟流程可保留當前回合及會話紀錄。選擇上限也限制知識庫品質檢查的模型數量。

### 捨棄的替代方案

自動批准閘道回傳的全部模型會擴大轉送範圍。在有回合進行時立即重啟會中斷執行中的工作。移除模型時重建會話會失去原本的對話脈絡。 [驗收紀錄](reviews/PHASE3A_GATEWAY_MODELS_REPORT.md)

## 2026-11-22 升級與測試的隔離及復原

- **跨 schema 驗收。** 從 `6c280d49da1a646523e08e33e1a87f1e2c25912f` 的 WebStore 取出 SQLite DDL，加入固定合成資料，讓套件升級與合約測試共用。這個 fixture 會保留歷史結構，重現實際的 schema 差異。捨棄每次重建歷史發行包，避免重跑套件下載與打包。也捨棄由當前 schema 刪除資料表的方式，因為該方法可能漏掉既有欄位及索引差異。
- **失敗版本回收。** 升級紀錄會記下目標目錄是否由本次操作建立。回退先還原資料與目前版本，再驗證失敗版本的清單和檔案，移出版本路徑後清除。已存在的目錄、目前版本及成功升級後的版本可供使用者保留。若既有非目前版本的清單或檔案與重建套件不符，保留該目錄並說明如何確認捷徑及排程後手動移出。捨棄自動替換既有目錄，因為版本指標無法證明其它捷徑或排程未使用它。
- **快照與診斷範圍。** 僅以 SQLite 開啟已知 OEP 資料庫的固定路徑。其它檔案以原始位元組保留與比對，舊備份亦保留原有檔案雜湊保護。失敗記錄列相對路徑及檢查，避免記錄系統例外中的絕對路徑和資料值。捨棄用 SQLite 標頭辨識任意資料庫，因為瀏覽器和舊測試檔案不屬於 OEP schema。
- **測試資料隔離。** 每個 `test:*` 命令和端對端入口在建立資料前驗證 `OEP_DATA_DIR`，包括路徑連結的實際位置。`npm test` 的單元與合約測試自行建立暫存夾。捨棄測試沿用啟動器的預設資料路徑，以免在使用者資料根目錄累積測試檔案。
- **MCP 測試程序交接。** 先完成 Job 成員核對，再接收 probe 結果並要求停止。停止使用 Windows Job 的程序總數與仍存活數確認整組已結束。捨棄重跑 probe 或接受清理警告，因為兩者均無法確認子程序已結束。

## 2026-11-22 多助理設計核准

- **決策：** 採 `docs/design/PHASE3B_MULTI_AGENT_DESIGN.md`：單一 OpenCode runtime 加 OEP 授權與受控工具、通用通道介面（Telegram 首個實作）、OEP 內建 MCP 提供交辦工具、首版模型步驟依序派送。交辦額度每則訊息 3 件、每件 5 分鐘，可在設定調整；專職排程結果預設回報主助理；既有本機／私人網路 MCP 在隔離驗證前暫停對助理開放。依設計第 9 節六個切片實作。
- **理由：** 擁有者核准。共用 runtime 避免多套 profile、單一實例鎖與復原重做；BI 處理長文件需要比 90 秒更長的時間。
- **捨棄的替代方案：** 每助理一個 runtime（資源與復原成本高）；OpenCode 內建子代理（無法隔離）；交辦每件 90 秒（長文件不夠）。

## 2026-11-22 OpenCode 工具授權只走 SSE

- **決策：** 多助理切片 2 的工具票券與傳輸欄位只實作在 relay 的 SSE 路徑。來自 OpenCode 受管 session 而 `stream` 不為 `true` 且帶工具定義的請求一律拒絕。設計第 3.2 節依第 12 節修訂。
- **理由：** 固定版 OpenCode 的 OpenAI 相容 provider 只發串流請求並只解析 SSE；relay 已完整緩衝 SSE。JSON completion 只供伺服器端直接呼叫（知識、BI），不經 OpenCode 工具執行。契約測試證實 SSE 路徑可行。
- **捨棄的替代方案：** 停止切片 2、改換 runtime（不必要）；把 JSON 轉成 SSE 再交給 OpenCode（沒有實際使用情境，增加風險）。

## 2026-11-22 公司 Skill 納入範圍與每助理數量上限

- **決策：** 經 Share Platform（過渡期為本機套件）安裝公司 Skill 目錄中除排程與 Redmine 外的全部 Skill。Skill 庫不設上限，每助理同時啟用 15～20 個為預設上限（可調、超過警告）。高風險類（瀏覽器、GUI 自動化、網路與系統設定）預設停用，須逐助理授權並經受控執行器。細節見 `docs/PHASE3_REQUIREMENTS.md` 10.1。
- **理由：** 擁有者決定範圍。數量上限依 OpenAI 指南（每回合工具少於 20 個）與 RAG-MCP 研究（工具數增加使選擇準確度下降）。
- **捨棄的替代方案：** 全部啟用給同一助理（選擇準確度與上下文成本惡化）；把 Skill 放進公開 repo（授權與公司資訊外洩）。

## 2026-11-22 通道切片 3b 的交付邊界

- 已驗證的新通道帳號先開放助理對話。額外 BI 收件帳號與共用工作派送待 UUID 來源去重、跨庫移交和租約復原能一起通過驗收後開放。
- 已確認的改綁遇到舊版待處理工作時回傳忙碌狀態。舊連線繼續處理原綁定，擁有者重新送出仍有效的設定 revision 即可完成改綁。 [切片 3b 驗收](reviews/PHASE3B_SLICE3_REPORT.md)

## 2026-11-22 助理畫面切片 4 的交付邊界

- 封存適用於擁有者建立的專職助理。內建 BI 維持現有台帳的啟用限制，以保留收件、補件與發布通知流程。
- 工作台會話頁呈現 Web 會話。Telegram 對話仍由通道保存，待跨通道的會話閱覽授權介面確定後再加入會話欄。 [切片 4 驗收](reviews/PHASE3B_SLICE4_REPORT.md)

## 2026-11-23 交辦切片 5 的執行與 BI 歸屬

- 交辦執行時限自領取開始計算，涵蓋檔案驗證、複製及等候共用模型席位。低於交辦額度的既有回合上限繼續生效。
- BI 交辦來源記錄於通道台帳。知識庫沿用 `owner` 審核來源類別，以固定來源鍵與子執行 ID 對帳。切片 6 可循該 ID 找回原對話的通知目的地。 [切片 5 驗收](reviews/PHASE3B_SLICE5_REPORT.md)

## 2026-11-23 交辦切片 6 的交付邊界

- BI 收件狀態與補件的直接對話驗收使用既有 Telegram BI 對話。Web 直接對話依會話授權操作 BI 收件的流程列為後續工作。 [切片 6 驗收](reviews/PHASE3B_SLICE6_REPORT.md)

## 2026-11-23 外部 coding 幫手先於 Skill

- **決策：** 擁有者確認 3I（Claude Code、Codex 外部 coding 幫手）屬於「LLM Gateway 導入」，在 3E 之前完成。3I 設計的四項待決採技術負責人建議預設（見 `docs/PHASE3_REQUIREMENTS.md` 10.7）。
- **理由：** 擁有者決定順序；預設值偏保守，可逆。
- **捨棄的替代方案：** 先做 Skill（與擁有者順序不符）。

## 2026-11-23 Phase 3I 切片 2 驗證範圍

- 此檢查點以低完整性 restricted token、暫存目錄標籤及 Windows Job 驗證合成 CLI。當時的受控 launcher、WFP 及 TLS 部署計畫已由上方簡化隔離決議取代。正式啟用仍須驗證專用 Windows 帳號、ACL 與供應商相容性。摘要採本機核對的變更數。未取得停止收據的租約保留待對帳。 [驗收與剩餘工作](reviews/PHASE3I_SLICE2_REPORT.md)
- 此處按原提交時間排列，原文所稱「上方簡化隔離決議」見下一節。

## 2026-11-23 外部 coding 幫手採簡化隔離

- **決策：** 3I 生產隔離改用簡化版：一個非系統管理員的專用 Windows 本機帳號（擁有者以系統管理員身分執行一次設定），以 ACL 確保該帳號只能讀寫每次執行的公開資料副本，讀不到擁有者的使用者資料夾與 OEP 資料根；沿用 Job Object、環境變數清理、時限與預算。不實作 WFP 網路過濾與 TLS 主機名稱控制，也不另做受控啟動器服務。設定無法驗證時幫手保持停用。
- **理由：** 擁有者選擇。機密保護的關鍵是「讀不到機密」；副本只含已標公開的資料，網路外送風險有限。完整版工程量大且可能與公司 IT 政策衝突。
- **捨棄的替代方案：** 完整版（專用帳號＋WFP／TLS 過濾＋受控啟動器）；低完整性 token（仍可讀取使用者檔案，無法達成讀取隔離）。

## 2026-11-23 Telegram token 設定與交辦上限

- OEP 以 `getMe` 確認 bot，再由設定者確認儲存。若未設定 Telegram 使用者，OEP 僅在五分鐘內接受設定開始後的私人 `/start`，驗證傳送者與聊天室相同，並讓設定者確認辨識出的名稱。
- 畫面以密碼欄接收 token，設定中暫存在服務記憶體。確認後沿用 Windows 使用者範圍憑證和不含 token 的台帳參照。新參照由帳號識別碼產生，進階欄位可在瀏覽器算出名稱。既有憑證名稱可繼續使用，既有 bot 的身分與歷史綁定保留。
- 精簡每則最多 2 件，每件 3 分鐘。標準每則 3 件，每件 5 分鐘。寬鬆每則 5 件，每件 10 分鐘。每件模型請求及工具呼叫上限依序為 6／18、10／30、20／60，各乘以件數作為每則訊息上限。排隊時間依序為 5、10、20 分鐘。
- v8 保留既有額度的原始毫秒值。沒有預設選擇紀錄時，原始預設顯示為標準。其餘既有值以進階「自訂」顯示，時間換算成分鐘。 [驗收紀錄](reviews/UX_AGENT_MANAGEMENT_REPORT.md)

## 2026-11-23 工程文字附件

- 選取、貼上、拖放與唯讀資料夾匯入共用副檔名和內容檢查。新增 JSON／JSONC、YAML、XML、LOG、INI／CFG／CONF、TOML、TSV、Python、JavaScript／TypeScript、C／C++、C#、Java、Go、Rust、PowerShell、Shell、Batch、SQL、HTML、CSS、SCPI 與 MATLAB `.m`；各格式以 `text/plain` 提供 UTF-8 文字。保留 TXT、Markdown、CSV、HTM、Excel、PDF 與圖片。
- 文字必須通過嚴格 UTF-8 解碼和控制字元檢查。沿用單檔 20 MiB、會話配額 200 MiB、一則訊息的文字總量 1 MiB，以及附加資料的文字預覽上限 1 MiB。沿用附件的資料分類。HTML 在右側以原始文字呈現。

## 2026-11-23 外部 coding agent 作為每個助理的模型來源

- **決策：** Codex、Claude Code 與 LLM Gateway 同層，作為每個助理（含主助理）的「模型來源」，在助理的模型設定中選擇；選外部來源時跳出登入視窗。取代 3I 原本「只經交辦的外部幫手」呈現方式，沿用其分級閘門、確認、執行與簡化隔離。細節見 `docs/PHASE3_REQUIREMENTS.md` 11.1、11.3。
- **擁有者補充決議：** 外部來源助理沿用一般對話輸入框，外部來源專員沿用一般交辦工具。對話不再使用「準備外部交辦」與任務定稿視窗。送出與執行前均檢查分級，預設允許公開與未分級資料，機密及其衍生資料一律攔截並指出被擋項目。沿用最嚴格分級繼承。設定中的「嚴格模式：只允許標為公開的資料」與「每次送出前確認」預設關閉，已儲存的確認偏好會保留。
- **理由：** 擁有者定義為與 Gateway 同層並在助理設定中選用；每個助理設定可讓主助理維持 Gateway、另建開發助理用外部來源。
- **捨棄的替代方案：** 全域單一開關（所有助理被迫同一來源，機密資料全面受限）；只經交辦（擁有者找不到入口）。

## 2026-11-23 遠端 MCP 支援 OAuth

- **決策：** 自訂遠端 MCP 加入 OAuth 2.1 授權碼流程（PKCE、本機回呼、權杖存於 Windows 使用者憑證、到期自動更新、逐助理授權），沿用既有 OEP broker 的 HTTPS、DNS 固定與禁止重新導向規則。
- **理由：** 擁有者要求；常用 MCP（Gmail、Google Drive、Atlassian）都需要 OAuth。LLM Gateway 為公司自建，MCP 資料交給 Gateway 模型可接受。
- **捨棄的替代方案：** 只支援 API key 標頭（無法接上主流 MCP）。

## 2026-11-23 專用 Windows 帳號的資料分級與網路邊界

- **決策：** 3I 生產隔離改用非系統管理員的專用 Windows 本機帳號，由擁有者以系統管理員身分執行設定。ACL 將 OEP 資料存取限於通過分級檢查的當次工作副本，並拒絕讀取擁有者的使用者資料夾與 OEP 資料根。沿用 Job Object、環境變數清理、時限與預算。設定無法驗證時，幫手保持停用。
- **理由：** 專用帳號隔離擁有者檔案，分級閘門擋下機密來源。網路沿用 Windows 環境及供應商程式提供的控制。

## 2026-11-23 外部模型來源的使用方式與資料規則簡化

- **決策：** 選用 Codex／Claude Code 的助理與一般助理相同，直接對話即可，移除「準備外部交辦」按鈕與定稿對話框。資料規則改為預設只擋「機密」標記的資料（含其衍生內容），未分級資料可送出；設定中保留「嚴格模式：只允許標為公開的資料」（預設關閉）。送出時與執行時各檢查一次，逐次確認預設關閉。
- **理由：** 擁有者決定；原流程需額外定稿步驟，且未分級即擋下造成大量摩擦。
- **捨棄的替代方案：** 原 D2 預設（未分級一律擋下）改為嚴格模式選項保留。

## Phase 3 本機附件參照

- 依需求 11.7，本機檔案與資料夾的明確選取會建立會話唯讀授權。每回合勾選參照後，Gateway 助理收到路徑與識別碼，可用 OEP 內建工具瀏覽目錄及分段讀取。舊附件副本保留既有格式與配額。
- 參照以 Windows 磁碟區、檔案 ID、建立時間、大小、修改與變更時間固定版本。16 MiB 以內以串流計算並核對完整 SHA-256。大型檔案每次核對檔案身分與時間，實際讀取的區段才計算 SHA-256，避免選取或小範圍讀取時掃描整檔。檔案異動需由擁有者重新確認。
- 機密標記沿用工作資料夾繼承規則。外部交辦快照入口僅接收既有來源，且會拒絕以已設定的唯讀資料夾另行匯出機密參照涵蓋的路徑。 [驗證報告](reviews/PHASE3_FILE_REFERENCES_REPORT.md)

## 2026-11-23 擁有者信任的本機 MCP

- **決策：** 新增「信任這個本機工具」：擁有者可逐一信任本機（stdio 或 127.0.0.1 http）MCP，例如公司簽章的 MXO AI MCP。信任時記錄執行檔的 Authenticode 簽章者與檔案雜湊；簽章或雜湊改變即自動停用並提醒。只有被信任的本機工具可給指定助理使用，其餘維持暫停。
- **理由：** 擁有者同意；公司提供的簽章工具（如儀器控制）是主要使用情境，不應等待完整隔離。
- **捨棄的替代方案：** 等隔離驗證後才全面開放本機 MCP（擁有者無法測試儀器控制）。

### 週四展示版的 stdio 實作

- 擁有者從「能力／MCP」信任本機執行檔。OEP 儲存 SHA-256、簽章狀態、簽署憑證主體與指紋。檔案或簽章變更會停用工具並關閉其 Job。重新信任後沿用原先逐工作區的授權，重新啟動執行環境後載入新工具目錄。
- 信任後才可授權給助理工作區。程序使用 Windows Job 管理生命週期，並保留正常網路，供 MXO 等工具連線儀器。HTTP loopback 信任仍需獨立確認服務端的執行檔身分。

## 2026-11-23 能力集中管理

- 主功能「能力」集中安裝 Plugin、管理 Skill 和 MCP、預覽 AEP Workflow、匯入已發布知識庫。設定的外部工具提供連結，內建查詢工具保留整合設定入口。
- 內附 Skill 由主助理初次啟動時啟用，桌面操作 Skill 逐一授權。每助理超過 20 個時顯示警告。OpenCode 在助理的會話工作區發現 Skill，依每回合授權載入文字。匯入的資源與腳本隨套件保存。
- 能力匯入的知識庫沿用已發布快照、查詢同意與助理讀取授權。移除立即停止使用，保留發布歷史與稽核資料。Workflow 定義在此版唯讀，執行引擎進入後續工作。 [驗證報告](reviews/UX_CAPABILITIES_PAGE_REPORT.md)

## 2026-11-23 Plugin 安裝暫不使用簽章

- **決策：** 現階段 Plugin 安裝不要求簽章或金鑰。保留 manifest 檢查、安裝時記錄套件雜湊並於啟動時重新核對（變更即停用並提供「信任目前版本」）、相容版本檢查（可覆寫）、權限同意畫面。套件格式預留日後可選的簽章欄位。
- **理由：** 擁有者要求；金鑰限制在現階段造成測試困擾。
- **捨棄的替代方案：** OEP 團隊簽章才可安裝（設計原案，延後）。

## 2026-11-23 BI 擷取沿用 AEP 程式

- **決策：** 擁有者以 AEP 權利人身分授權，將 AEP 的 BI 擷取相關程式（`feature_plugins/bi_knowledge` 的轉換、擷取、暫存、驗證等 Python 模組）直接移入 OEP 的 BI Knowledge Plugin，改寫成 OEP 的 Plugin worker 與服務接口，並在檔案標頭與 `docs/` 保留來源註記（AEP repo 與 commit）。只移程式，不移 AEP 的資料、fixture、設定或憑證；移入內容須通過 OEP 的 scan 與授權檢查（AEP 內含第三方授權的檔案依其原授權處理）。
- **理由：** 擁有者要求於週四 demo 從原始文件自動擷取卡片；AEP 已完整開發此流程，沿用可縮短時程並保持品質一致。
- **捨棄的替代方案：** 只參考行為重新實作（原規則；時程不足）。
## 2026-11-23 BI 文件擷取工作程序

- 擁有者授權移植 AEP BI 程式碼。OEP 以受控 Python 工作程序執行轉檔、分段及 schema 結構投影。來源網路存取沿用 OEP 核准的 HTTPS 來源與固定 DNS 位址，模型請求使用既有 Gateway，送審及發布沿用 OEP 的交易與引文驗證。
- PDF 文字層沿用檔案參照分支的 `pypdf` 6.21.4 與受限 worker。BSD-3-Clause 授權全文納入發行通知及 SBOM，以固定 SHA-256 驗證 wheel。Bundled 發行包沿用 Python wheel 安裝流程。一般發行與開發環境以 `OEP_PYTHON` 指定的 Python 執行 `-m pip install --require-hashes -r tests/oracles/requirements.txt`。 [pypdf 6.21.4](https://pypi.org/project/pypdf/6.21.4/)

### BI 建置階段與工作草稿

- BI parity 沿用 Node SQLite、既有 `semver`、Python 標準程式庫及原有 `pypdf`，無新增相依。轉檔、規則擷取與 AEP commit 重建沿用外掛 broker；工作草稿與階段設定存於外掛資料區。
- BI 助理查詢由 OEP 核心依已發布知識庫及 Gateway 授權提供。Telegram 排程共用收件及工作派送台帳，候選卡片沿用擁有者審核。OCR 與辨識相依由獨立 OCR 分支處理。 [BI parity 報告](reviews/PHASE3G_BI_PARITY_REPORT.md)

## 2026-11-23 外部 coding agent 預設用訂閱帳號登入

- **決策：** Codex 與 Claude Code 預設以官方 CLI 的訂閱帳號登入（Codex：ChatGPT 帳號；Claude Code：Pro／Max 帳號的瀏覽器 OAuth 或 `claude setup-token`），參考 AEP 的作法；登入在專用 helper 帳號下執行，OEP 把登入網址或裝置碼轉到登入視窗讓擁有者完成。API key 只留在「進階」作為選項。
- **理由：** 擁有者不想輸入 API key 並另外付費；擁有者已確認相關商業條款（2026-11-23 設定中勾選）。
- **捨棄的替代方案：** 預設 Console API key（額外計費）。
- **風險：** Anthropic 對第三方產品使用訂閱 OAuth 有限制；由擁有者承擔條款責任，OEP 只呼叫官方 CLI，不自行取得或保存訂閱 token 以外的憑證。
- 合成訂閱測試在同一程序內以串流模擬 Windows 監督程序的協定，並由測試直接提供逾時回執。互動登入仍使用合成 CLI 子程序，本機回呼送出回應後關閉連線。

## 2026-11-24 Share Platform 暫定預設

- 會員入口與 Bridge API 分開設定，各自使用系統信任或由擁有者核對的 SHA-256 憑證指紋。指紋模式要求有效期、伺服器用途及符合端點的 SAN。跨機驗收使用專用公司 Windows 工作站、專用成員、OEP 產生的 Bridge ID 與另一位審核者。等待擁有者確認測試部署的 Bridge URL 和裝置資格。
- Marketplace 依已查核的 AEP 合約提供 Skill、Workflow 與已發布 Wiki 知識庫。客製 MCP、Plugin、一般知識發布與 BI 資料集待平台合約或分享範圍確認。OEP 本機 Plugin 安裝仍依 2026-11-23 決策。
- 目錄預設手動重新整理。離線保留目前綁定的目錄摘要及已驗證的本機套件，沿用本機授權。存取租期及政策性撤銷待擁有者確認。還原後由擁有者重新連線與綁定。
- 初版只送私人範圍的 Skill／Workflow。待擁有者核准 BI schema、證據及讀者範圍，再接 BI 快照發布。Marketplace Wiki 預設機密與本機瀏覽，模型問答另需來源版本同意及助理授權。 [3F 設計](design/PHASE3F_SHARE_PLATFORM_DESIGN.md) · [實作報告](reviews/PHASE3F_SHARE_PLATFORM_REPORT.md)

## 2026-11-23 BI 掃描頁 OCR

- BI 以 `pypdf` 逐頁讀取可用文字層。需要轉成圖片的頁面在既有 Windows AppContainer 內使用 `pypdfium2` 5.15.2。發行鎖定 Windows x64 wheel 的 SHA-256，bundled 發行含 PDFium DLL，並在 NOTICE、第三方授權及 SBOM 列出套件。Python binding 採 `Apache-2.0 OR BSD-3-Clause`，wheel 所附 PDFium 與其他元件授權一併保留。 [pypdfium2 5.15.2](https://pypi.org/project/pypdfium2/5.15.2/)
- Windows PowerShell 5.1 提供已驗證的 WinRT 投影。宿主透過 BI 轉檔工作程序的 broker，將有界 PNG 或 JPEG 交給 `Windows.Media.Ocr`。本機 OCR 只需作業系統的辨識語言包。Gateway 圖片辨識依選用模型的探測結果啟用，沿用同一個模型請求席位。 [Windows.Media.Ocr](https://learn.microsoft.com/en-us/uwp/api/windows.media.ocr.ocrengine) · [驗證紀錄](reviews/PHASE3G_OCR_REPORT.md)

## 2026-11-24 優先移植的 AEP Workflow

- **決策：** 擁有者指定先在 OEP 跑通以下 AEP Workflow，順序為 coding-change／run-python、名片相關（寫入前審核，依 D5）、rs-ncc-improvement-plan。移植 AEP 對應的 capability 程式（保留來源註記），只用合成資料測試。
- **理由：** 這幾組不依賴公司電腦上的系統；其餘 AEP Workflow（release-package、sales-to-chipset、Jira 等）需公司電腦的環境才能驗證。
- **捨棄的替代方案：** 一次移植全部 AEP Workflow（無法在此機驗證）。

## 2026-11-24 Workflow 表單與 Telegram 流程沿用 AEP 設計

- **決策：** Workflow 執行前的設定表單、執行中跳出的參數／檢查點表單，以及 Telegram bot 對這兩者的呈現，一律沿用 AEP 的設計與程式（`src/common/workflow_forms.py`、`workflow_parameters.py`、`workflow_run_form.py`、`checkpoints.py`、`src/workflow/checkpoints*.py`、`src/host_runtime/workflow_form_tool.py`、`workflow_settings.py`、`workflow_uploads.py`、`src/channels/telegram_flow.py`，與 `docs/phases/CHAT_WORKFLOW_FORMS.md`、`WORKFLOW_FORMS_V2.md`、`docs/WORKFLOW_CHECKPOINTS.md`）。每次實作需附 AEP→OEP 對應表。
- **理由：** 擁有者指出這是 AEP 的重要設計，已在實際使用中驗證。
- **捨棄的替代方案：** OEP 自行設計另一套表單與 Telegram 互動。

## 2026-11-24 工作流程核准與執行

- 匯入的 AEP JSON 先保留為草稿。成功試跑與待核准的定義必須有相同的 SHA-256。安裝後固定此版本的定義，逐助理授權後才在對話提供工作流程工具。
- 工作程序在既有 AppContainer 與 Windows Job 內逐步要求宿主 broker 派送。首版目錄涵蓋固定值、當次授權檔案、工作資料夾輸出、已授權 Skill 指示與公司 Gateway 模型。試跑在記憶體內驗證檔案變更並產生預覽收據。執行日誌保存效果與步驟狀態，服務重啟時終止未完成的紀錄。預算限制步數、模型請求、資料量與時間。
- SOP 轉換沿用 BI 文件讀取器、PDF 與 OCR。擁有者確認後，擷取文字及需要辨識的圖片可送到設定的 Gateway。產生的草稿帶有來源檔名、類型及雜湊，仍須檢查、試跑及核准。
- 依擁有者 11 月 24 日優先順序，先移植 AEP 工程工作流程。Run Python 與 Coding Change 使用相同的 Windows AppContainer，選定資料夾複製到唯讀 `input/`。只有隔離環境的 `output/` 可寫。Coding Change 目前使用 Gateway 及 Python `unittest`，僅允許指定來源檔，並輸出可核對基準雜湊的變更檔供擁有者審查。
- 工作流程參數以 AEP 的宣告產生 Web 與 Telegram 表單。安裝設定依名稱保存，執行值獨立驗證。工作流程可在寫入前停在檢查點。已驗證的續行資料保留於 SQLite，重啟後由擁有者回覆才續行。Telegram 的等待紀錄跟隨帳號、助理、綁定版本及會話。

## 2026-11-24 公司 Gateway 接受內網 HTTP

- **決策：** 公司 LLM Gateway 是公司資料中心自架、走內網明文 HTTP；首次設定與模型資訊查詢接受 `http://` 與 `https://`。取代同日「同事預覽版」一筆中「公司入口使用 HTTPS，僅本機 loopback 可用 HTTP」的說法，以及 Phase 0 等待「可驗 TLS 的 HTTPS 入口」的前提。
- **理由：** 擁有者說明 Gateway 由公司資料中心自建、資料不外流（2026-11-23）；實際 Gateway 只提供 HTTP（commit `11bc0a8`）。
- **風險：** 金鑰在公司內網明文傳送；key 權限範圍與認證異常行為維持為 Gateway 管理員的已知風險（O-1／O-2）。若日後 Gateway 提供 HTTPS，建議改用。
- **捨棄的替代方案：** 堅持 HTTPS（同事無法完成首次設定）。

## 2026-11-24 週四同事版改為 1.0.1、外部幫手知識庫範圍、週四後優先順序

- **決策：** 週四交給同事的版本改用目前 main 重建，版本 1.0.1（colleague-preview 通道；Workflow 預設開啟，外部幫手、分享平台、自我成長仍預設隱藏），取代原本的 1.0.0。外部 coding 幫手可讀的知識庫依資料規則「只擋機密」，不再限於公開知識庫。週四之後第一優先為公司 Workflow（SDE 週報、release-package、sales-to-chipset）在指定測試電腦實測與合併，其次為 R23 模型選擇視窗。
- **理由：** 擁有者 2026-11-24 決定。新 main 已通過完整檢查（含 bundled 安裝），新增功能預設隱藏；知識庫規則與 2026-11-23 資料規則一致。
- **捨棄的替代方案：** 交 1.0.0（功能較少）；外部幫手只讀公開知識庫。
- **任務整理：** 同日完成任務清單復盤，見 `docs/reviews/TASKS_RETROSPECTIVE_2026-11-24.md`；`docs/TASKS.md` 開頭新增「目前有效任務」為準。

## 2026-11-24 外掛依分類放入主功能頁

- **決策：** 外掛在宣告中標示分類（先定：知識庫、工作流程／自動化、通道、工具）。「知識庫」分類的外掛（例如 BI Knowledge、Karpathy Wiki LLM）不再各自佔一個左欄項目，改列在主功能「知識庫」頁的「建置工具」區，點選後在同一頁開啟；「知識庫」頁另一區列出已發布、可綁定助理問答的知識庫。沒有對應主功能頁的分類放在「能力 → Plugin」。左欄不再因安裝外掛而變長。排在 1.0.1 之後的下一版。
- **理由：** 擁有者 2026-11-24 提出；安裝多個知識庫外掛時左欄會變長；與 2026-11-23「知識庫外掛＝建置工具、知識庫＝產品」一致。
- **捨棄的替代方案：** 每個外掛各自一個左欄項目；左欄另留捷徑。

## 2026-11-24 外掛改集中在主功能「外掛」區（修訂同日決策）

- **決策：** 修訂同日「外掛依分類放入主功能頁」：左欄主功能新增一個「外掛」區，所有已安裝外掛都在這裡依分類分組呈現（目前：知識庫建置；未來：Dashboard、對外通道等），點選後在主畫面開啟該外掛。主功能「知識庫」頁只列已發布、可綁定助理的知識庫，並提供「建置新知識庫」捷徑連到「外掛 → 知識庫建置」。「能力 → Plugin」維持安裝、更新、移除與權限管理。左欄不因外掛數量變長。排在 1.0.1 之後的下一版。
- **理由：** 擁有者 2026-11-24 指出未來會有 Dashboard、對外通道等不同類外掛，集中在一處依分類呈現比分散到各頁一致。
- **捨棄的替代方案：** 知識庫類外掛放進「知識庫」頁（同日稍早的版本）；每個外掛各自一個左欄項目。

## 2026-11-24 品質優先，週四不再是硬期限

- **決策：** 擁有者指示「先不要管週四的 release，把東西做好比較重要」。同事版發布時間改為功能完成並經擁有者驗收後再定；BI 知識庫頁（照 AEP）、能力頁（照 AEP）、可拖拉分隔線、主功能「外掛」區都在發布前做完，不再以「趕不上就延到下一版」處理。
- **理由：** 擁有者 2026-11-24 決定。
- **影響：** 同事版版本號在發布前再定（1.0.1 已建置但不交付）；乾淨電腦安裝驗收改在新版完成後進行。

## 2026-11-24 外部幫手加入 Cursor Agent

- **決策：** 公司允許使用 Cursor Agent，外部 coding 幫手加入 Cursor Agent（官方 `cursor-agent` CLI），與 Codex、Claude Code 並列，沿用同一套架構：專用非管理員 Windows 帳號＋ACL 隔離、預設以訂閱帳號登入（瀏覽器登入，OEP 只轉送登入網址）、API key 只放進階、資料規則只擋機密、逐助理選用、預設停用直到擁有者個別驗收。
- **理由：** 擁有者 2026-11-24 指示，公司已核准 Cursor Agent。
- **捨棄的替代方案：** 只支援 Codex 與 Claude Code。

## 2026-11-24 移除日常／獨立資料夾，會話以第一句自動命名

- **決策：** 取消主助理底下「日常資料夾」與「獨立資料夾」兩個工作根目錄的拆分（Phase 2b Slice 1b 的設計），每個助理只有一個會話清單；舊會話全部保留並併入該清單，既有檔案不移動、不刪除，舊會話仍可讀取原工作區的附件與產物。需要完全獨立的工作時，建立新助理。未命名的新會話送出第一則訊息前顯示「新對話」，之後依第一則訊息自動產生簡短標題，擁有者可手動改名；不再以內部模式名稱（「資料分析」「Excel 工作表」）當會話名稱。
- **理由：** 擁有者 2026-11-24 決定。多助理後每個助理已有自己的工作區，兩個資料夾的拆分容易混淆；「資料分析」是舊的內部 agent 名稱，看起來像使用者建立的東西。
- **捨棄的替代方案：** 保留但改名加說明；改成可自建的「專案」。

## 2026-11-24 助理的專案資料夾（可寫入）

- **決策：** 新增或編輯助理時可選填一個「專案資料夾」，供寫程式等會產生大量檔案的工作使用。OEP 自管的助理工作區保留（附件、暫存、產物）。寫入方式：**審核後套用（預設）**——助理在自己的工作區產生變更，擁有者看差異後按「套用」才寫入專案資料夾；**直接寫入（需擁有者另外開啟）**——僅限 git 專案，每次寫入前自動建立還原點，可一鍵退回。同一專案資料夾同一時間只允許一個助理有寫入權，其他助理唯讀。設定時明確列出要授予的權限（OEP 執行環境與外部幫手專用帳號的 ACL），刪除助理或移除資料夾時自動收回。專案資料夾可標為機密，機密時外部幫手不可讀取。禁止系統資料夾、Program Files、OEP 資料與安裝目錄、整個使用者設定檔根目錄；網路磁碟先不支援。OEP 備份不包含專案資料夾，升級與解除安裝不得變動它。Telegram 等遠端觸發不得在未經擁有者核准下寫入。
- **理由：** 擁有者 2026-11-24 提出；寫程式會產生大量檔案，需要固定的工作目錄。設計維持既有「寫入前審核」、單一寫入者、隔離與機密規則，避免衝突。
- **捨棄的替代方案：** 不設專案資料夾（只能匯出差異）；git 專案預設直接寫入。

## 2026-11-24 助理知識庫工具補上 search 與 read

- **決策：** 比照 AEP（`aep_knowledge_search`／`read`／`ask`），在 OpenCode 助理的知識庫工具中新增 `oep_knowledge_search`（搜尋段落與卡片，回傳摘錄與定位）與 `oep_knowledge_read`（讀取指定頁面或卡片全文），保留 `oep_knowledge_ask`（檢索優先＋驗證器的完整答案）。助理可多步搜尋、閱讀與跨知識庫比較；最終回答中的事實仍須附原文出處，並由 OEP 檢查引用摘錄確實存在於來源。權限不變：只能存取該助理被授權的知識庫，外部幫手依「只擋機密」規則。完成後以同一組真實資料問題比較前後的答案完整度與拒答率。
- **理由：** 擁有者 2026-11-24 同意。目前助理只有 `ask` 黑盒，無法看原始段落或自行多步檢索，比較、彙整、多步推理的問題容易不完整或拒答。
- **捨棄的替代方案：** 維持只有 `ask`。

## 2026-11-24 知識庫處理可選用外部幫手

- **決策：** 知識庫建置與分析（擷取卡片、領域分類、基準測試、分析）可依知識庫、並可細到知識領域，選擇模型來源：預設公司 Gateway；擁有者確認後可改用外部幫手（Cursor Agent、Codex、Claude Code）。知識庫或知識領域標為機密時，一律只能用公司 Gateway，送出前由機密閘門擋下。排在知識領域功能完成之後。
- **理由：** 擁有者 2026-11-24 決定；與「外部來源只擋機密」規則一致。
- **捨棄的替代方案：** 知識庫只用 Gateway。

## 2026-11-24 設定與細節一律開在右側附加資料區

- **決策：** 頁面中某個步驟、項目或卡片的設定與細節（例如 BI「類別與規則」、Workflow 執行參數、能力項目詳情），一律在右側附加資料區開啟，主畫面保留流程與結果；不使用彈出視窗或把設定塞進主畫面。之後新功能（外掛區、助理專案資料夾、知識領域等）沿用此模式。
- **理由：** 擁有者 2026-11-24 驗收 1.0.2 時表示這種呈現「超讚」；搭配可拖拉分隔線可自行調整寬度。
- **捨棄的替代方案：** 彈出視窗；設定與流程混在同一欄。

## 2026-11-25 主功能移除「知識庫」，外掛建置頁放在「外掛」下一層；Marketplace 分頁

- **決策：** 左欄主功能移除獨立的「知識庫」項目，所有外掛提供的頁面掛在主功能「外掛」之下一層（例如「外掛 > BI 知識庫」），依分類分組。已發布知識庫的清單、綁定助理與模型同意改在「能力 → 知識庫」分頁管理。能力頁新增「Marketplace」分頁（即 Share Platform 用戶端，改為一般功能、預設顯示），可安裝 Skill、Workflow、知識庫；Plugin 與 MCP 需 AEP 市集提供發佈路線後開放，未支援的類型在分頁中明確標示。修訂 2026-11-24「外掛改集中在主功能「外掛」區」一筆中「知識庫頁保留」的部分。
- **理由：** 擁有者 2026-11-25 指出左欄出現兩個知識庫入口造成混淆，並希望從能力頁直接使用市集。
- **捨棄的替代方案：** 保留主功能「知識庫」頁；市集維持預覽功能隱藏。

## 2026-11-25 擷取 Skill、基準測試題組與 Dashboard 由 AI 協助產生與修改

- **決策：** 在 BI 知識庫的「類別與規則」（擷取 Skill）、「基準測試設定」（題組）與「Dashboard 設定」三個右側面板加入「AI 協助」：依知識領域定義、schema、已驗證卡片樣本與擁有者的一句說明，產生或修改草稿；結果以差異呈現，擁有者確認後才儲存，可再對話修改。基準題目的預期引文必須是來源中真實存在的原文；Dashboard 只能產生唯讀分析。模型來源預設公司 Gateway，非機密領域可選外部幫手（依 2026-11-24 決策）。參照 AEP `ai_runs.py`、`analysis_session.py`。排在目前的審核／外掛區／Marketplace 與助理設定兩項之後。
- **理由：** 擁有者 2026-11-25 提出；手寫 Skill、題目與 Dashboard 定義門檻太高。
- **捨棄的替代方案：** 只能手動撰寫。

## 2026-11-25 已發布知識庫可匯出成檔案並上傳到 Share Platform

- **決策：** 知識庫發布後，提供兩種分享方式：(1) 匯出成 OEP 知識庫檔案（`.oepkb`，含已發布卡片、證據、來源定位、知識領域、schema、基準題組與 Dashboard 設定與完整性雜湊），可在另一台 OEP 匯入並直接問答；(2) 上傳到 Share Platform（依 AEP 市集既有的知識庫／BI dataset 發佈與審核流程，私人可見度、送審前明確確認分類與再散布權）。標為機密的知識庫或領域不可上傳，匯出時需再次確認。參照 AEP 市集的 portable wiki 與 BI dataset 合約（registry 已有 `bi_dataset_audit`）。排在 AI 協助之後。
- **理由：** 擁有者 2026-11-25 提出，知識庫完成後需要能交付與分享。
- **捨棄的替代方案：** 只能在單機使用。

## 2026-11-25 BI 知識領域與 AI 協助

- 知識庫選擇器下方的「知識領域」控制整頁範圍。選定領域時，新來源帶入該領域提示，轉檔清單顯示該領域及經自動分類且有候選或卡片歸屬該領域的來源。預覽跟隨清單，候選卡片、送審卡片、Dashboard 和卡片檢視依領域篩選。選擇「全部領域」時使用知識庫預設的擷取、基準測試及 Dashboard 設定，新來源沿用自動分類。
- 擷取讀取當前領域的 Skill、欄位規則及適用的卡片結構。基準測試載入當前領域的題組，並顯示同一領域的結果。開始執行時固定此次領域，忙碌期間停用範圍選單。送審仍須通過來源、卡片結構與測試時效檢查。每個知識庫的範圍儲存在瀏覽器的本機設定中。
- 「管理領域」沿用右側附加資料區，並在該處說明自動分類的引文規則。擷取、基準測試和 Dashboard 設定顯示目前領域及切換位置，在手動編輯器上方直接開啟 AI 協助聊天。對話使用目前領域，提案中的差異可接受、拒絕或繼續修改。已送出的訊息和差異與各領域及階段的稽核紀錄一起保存在本機，設定仍沿用既有版本及回復機制。
- 此介面和資料庫調整隨 OEP 主程式升級交付，適用於現有的 BI Knowledge 1.6.0。

## 2026-11-25 右側附加資料分頁列

- 將附加資料面板的分頁與關閉按鈕放在同一列。目前分頁以底線和底色標示，分頁的關閉符號在目前分頁、滑鼠停留或鍵盤聚焦時顯示。分頁過多時可在列內水平捲動，鍵盤切換會捲到目前分頁。
- 桌面以有雙語無障礙標籤的圖示關閉面板。窄版保留「返回對話」與「返回頁面」文字，卡片審核保留「關閉卡片審核」文字。

## 2026-11-25 BI 轉檔與卡片的 Markdown 編輯

- 轉檔編輯沿用右側分頁與目前知識領域。原始轉檔段落保留在轉檔快取，編輯器以空白行連接段落並將換行統一為 LF。每次儲存或還原都新增一筆稽核，記錄版本、時間與操作身分 `local-owner`。還原後重新使用原始段落、定位與 OCR 出處。知識庫資料庫由 schema 5 升至 6。
- 擁有者版本的引文定位為 `owner-markdown:<scope>:<revision>:<start>-<end>`。`scope` 是知識庫 ID、來源參照與原始轉檔 ID 的標準 JSON 陣列的 SHA-256，`revision` 是該來源遞增的版本。用空白行分隔段落，較長段落再每 6,000 個 UTF-16 單位切分並保留完整字元。定位是該版本 Markdown 的零起算 UTF-16 半開區間。卡片引文另可指定段落內的零起算起點。同一定位永久指向同一份文字。可攜檔中的引文仍帶原定位與發布時的證據。
- 修改或還原會使舊候選卡片與未發布審核失效，並要求重新擷取與基準測試。審核核准及發布會再次檢查是否過期。已發布版本維持原有證據，開啟引文時可從原版本取回完整段落。工作草稿若引用失效審核所產生的證據，重新建置時以該卡片的發布版本為基底。
- AEP 產生的唯讀卡片頁面以 YAML 記錄類型與識別資料，以標題、段落和逐欄來源呈現卡片。OEP 的工作稿用 YAML 的 `type`、`title`、`domain` 及 `fields` 對應卡片類型、標題、知識領域及欄位。檔頭後可寫 Markdown 正文，正文是卡片備註。引文從 `<!-- oep:evidence -->` 開始，每筆由 `### <欄位名>`、一行或多行 `> 引文` 及 `Locator: {"source":"…","locator":"…","start":0}` 組成。定位中的來源識別碼由編輯器帶入，可省略 `start` 以搜尋段落內的相同引文。同一張卡片可以用 Markdown 或表單編輯。 [AEP 卡片 renderer](https://github.com/dragon0816/agentic-engineering-platform/blob/9ee7532d10095911bcf8955933911967abf90faa/feature_plugins/bi_knowledge/python/aep_bi/cards/card_markdown.py)
- 卡片類型由結構決定。欄位仍以相同的逐字引文驗證及結構規則核對，包括事實值、正規化與敘述欄位規則。審核卡片修改後重跑適用的基準測試，重設卡片採用決定。備註可顯示於卡片與匯出檔，搜尋與問答只使用既有的結構欄位與證據。此功能由 OEP 主程式升級交付，沿用 BI Knowledge 1.6.0。
- 編輯器以短編號和可讀的版本、段落及字元範圍呈現引文定位。送出草稿前以編號取回完整定位。卡片預覽以類型、領域、欄位、正文及引文呈現，並以本機語言顯示定位。

## 2026-11-25 市集連線設定使用單一主機

- AEP 的會員入口與 Bridge 健康檢查只回傳服務狀態。OEP 依測試部署的預設值，以 HTTPS 會員入口 8776 和同步 8775 從主機名稱或 IP 產生網址。「進階」可分別覆寫兩個網址，並顯示既有設定。既有網址使用同一主機時，OEP 自動顯示該主機。 [AEP 會員入口路由](https://github.com/dragon0816/agentic-engineering-platform/blob/861d0c0ca0813073f3944d4aff88818980beff2a/src/control_plane/member_http.py) · [AEP Bridge 路由](https://github.com/dragon0816/agentic-engineering-platform/blob/861d0c0ca0813073f3944d4aff88818980beff2a/src/control_plane/http.py)
- 「檢查連線」可檢查表單內的網址，儲存設定須由使用者主動按「儲存網址」，或核對憑證後按「儲存網址並信任此憑證」。錯誤顯示在對應欄位旁，保留編輯中的值。
- 連線結果分別列出會員入口與同步的健康狀態及可取得的 SHA-256 憑證指紋。同一指紋只需核對一次。儲存指紋前，每個端點都須通過相同的指紋、有效期、伺服器用途與 SAN 驗證。

## 2026-11-25 遠端 MCP 設定、憑證與工具逾時

- 能力 → MCP 以右側編輯面板提供表單與 JSON。匯入接受 OpenCode `mcp`、通用 `mcpServers` 與 VS Code `servers` 的單一伺服器設定，並保留含空格與括號的顯示名稱。工具識別仍使用 OEP 的伺服器 ID。遠端傳輸採 HTTPS Streamable HTTP，允許其 SSE 回應。舊版獨立 SSE 端點會提示改用 Streamable HTTP。
- `requestOptions.timeout` 優先於同層 `timeout`。JSON 以毫秒表示，表單以秒表示。遠端工具執行上限為 600 秒，本機維持 120 秒。Broker 探測每次握手及工具清單請求最多等 8 秒。OpenCode 為遠端工具保留 5 秒轉送餘裕。授權給助理的遠端工具逾時超過 80 秒時，直接回合增加單次最長工具的預算，並同步延長 Telegram 直接聊天的排程期限。交辦仍依交辦時限。
- 一般標頭隨設定儲存，可與 OAuth 共用。OAuth 自行提供驗證，機密標頭與 OAuth 互斥。已知的驗證標頭和看起來像憑證的值移入機密欄位。新寫入的機密標頭及本機環境值使用 Windows 認證管理員，舊版 Windows 使用者範圍環境值仍可讀取。OAuth 的既有登入及憑證流程沿用。
- 匯入預覽會清掉貼入的機密值並提示補填。JSON 編輯與複製以占位文字表示機密，保留原占位文字會繼續使用已儲存的值。可在 JSON 輸入替換值，儲存後再開啟時還原為占位文字。OEP 專用設定放在 `oep` 區塊，不支援欄位顯示所在行與略過提示。

## 2026-11-26 核心功能計畫審查共識

- **決策：** Claude Code 與 Codex 依[開發計畫](plans/OEP-CORE-DEVELOPMENT-PLAN.md)各自審查，再交換審查，結果整理成[審查共識](reviews/CORE_PLAN_CONSENSUS.md)，作為實作唯一依據。議定以下五點：
  1. **首頁與 Project 的邊界：** Project 首版是「綁了專案資料夾的專職助理」，沿用 `ProjectFolders` 的權限、單一寫入者與審核後套用。首頁的 Main Agent 只負責對話、執行已授權的 workflow、交辦與提案，不再取得新的 repo 寫入路徑，由伺服器端阻擋。既有的 `main` 綁定提供移交流程。
  2. **Workspace 沿用既有布局：** 平台草稿存在 SQLite。修訂沿用 `skill_revisions`；新 Skill 另建 `skill_drafts`，因為 `skill_revisions` 的外鍵要求 Skill 先安裝。
  3. **Run 與 Session：** 五類執行紀錄各自保留，不合併。新增 `workflow_run_sources`，記錄入口、來源會話與回合、請求鍵與輸入摘要，與建立 Run 同一交易寫入。
  4. **Skill 啟用與回復：** 新增「回復上一版」（另存為新修訂，保留歷史）。Main Agent 只能提案，由擁有者核准同一 digest 後才安裝。新版本從下一回合起生效，並記錄使用的 Skill digest。
  5. **Telegram 去重與失敗回報：** 去重沿用 `(account_id, update_id)`，回覆沿用獨立外送箱；網路錯誤等無法確定是否送達的回覆，由擁有者確認後重送。先修新增 bot 無法重送的缺陷，BI 發布一律經人工審核。
- **理由：** 兩份審查都核對過程式，計畫中大部分功能已有實作與測試。補缺口的成本與風險都低於新建平行機制。Project 改成獨立實體需要重做以助理為鍵的權限歸屬，等擁有者確認有需求再做。
- **捨棄的替代方案：** 首版就建立獨立的 Project 台帳並支援多 Agent 寫入；把各種執行紀錄合併成一張 Run 表；把 Telegram 純文字改寫成多步驟的 `/run` 指令；只在 UI 隱藏主助理的資料夾設定。
- 實作順序與待擁有者決定的 D1–D5 見共識文件第 2、3 節，任務見 `TASKS.md`「核心功能計畫（共識）」。

## 2026-11-26 核心功能計畫：擁有者決定 D1–D5

- D1：Project 第一版就是一個專職助理綁定一個資料夾，採用共識的建議。
- D2：主助理不能再新綁專案資料夾，伺服器端也要擋下；已經綁好的資料夾提供移交到 Project 的流程。採用共識的建議。
- D3：Sales 從 Telegram 進來的資料，沿用現有的 BI 收件 bot，整理成草稿後交擁有者審核才發布。採用共識的建議。
- D4：擁有者核准新版 Skill 後，已經開著的對話也立即改用新版，出問題時可回復上一版。採用共識的建議。
- D5：擁有者**不接受**「同一助理一次只做一件事、其餘排隊」，要求同一助理能同時處理多個對話。為此新增 C11：每個會寫入檔案的會話都使用自己獨立的工作副本（git worktree，非 git 資料夾則用複本），合併回專案前先經過審查與衝突檢查。
  - 理由：工程師常會同時開好幾個任務。
  - 取捨：工作量和磁碟空間都會增加，所以排在 C9 之後。在 C11 完成之前，現有行為照舊，仍然是排隊。

## 2026-11-26 BI 擁有者試用回饋

- 擷取、候選卡片的 Markdown 與表單共用欄位驗證。AEP 的判斷欄位與趨勢卡的契合度、說明需附可定位的原文，並標為推論；日期、數值、選項仍須符合結構。事實欄位的值仍須由引文支持，僅採結構規定的正規化及別名。領域由擁有者指定或依既有來源規則分類。引文因分行、空白或 Unicode 組字而有差異時，驗證後保存原文位置與原文字符。
- 網頁轉檔保留圖片、替代文字與圖說。僅經既有 HTTPS／DNS 固定出口下載同來源或已核准來源的 PNG、JPEG、WebP、GIF。每篇最多處理 12 張，每張最多 1 MiB。上傳 HTML 保留圖片位置及替代文字。從替代文字、檔名、樣式名稱或圖說識別的 PNG／JPEG 圖表可使用既有辨識設定，辨識文字以圖片定位供引用。辨識涵蓋圖中可讀的字與數字。內嵌 SVG、Canvas 與互動圖形超出轉檔範圍，僅由柱高、線條或座標表示的數值仍需有原始文字佐證。
- 擷取設定顯示實際送入擷取的內建或匯入指示，可在當前領域另存並還原預設。點候選列開啟 Markdown，勾選可批次套用已通過的候選或捨棄選取項目。欄位的「從原文選取佐證」會附上選取文字及原始定位。候選卡片清單會合併同一位置的相同引文，並列出該引文所佐證的欄位。
- 基準測試階段顯示所選領域的全題組、逐題預期與實際引文、未通過篩選及題目和卡片入口。Dashboard 預覽依當前領域設定顯示已套用草稿或候選卡片，設定面板保留置頂的 AI 協助。
- 完整交付包含 OEP 主程式升級與 BI Knowledge 1.6.1 更新。外掛仍可在原相容範圍安裝；圖片資產與新操作由新版主程式提供。

## 2026-11-25 BI 知識庫外掛未安裝時的 Telegram 收件

- BI bot 依助理的語言回覆，區分外掛未安裝或已停用，以及收件已保存、可補件或已拒絕。OEP 核心保存原始文字和支援的檔案。核准的 HTTPS 網址先保存網址，轉檔時再次查核白名單後才讀取。PDF 與圖片可先補充 UTF-8 文字，或由外掛處理原始檔。XLSX 須補充文字後才能繼續。
- 安裝或啟用外掛後，擁有者可在 BI 知識庫選擇目標，再從「轉檔設定 → Telegram 收件排程」繼續處理。已指定目標的收件保留原目標。每個來源各自排入派送器，讓新訊息可在兩筆來源之間處理。轉檔、擷取與送審沿用原收件鍵、Telegram 帳號、話題和綁定版本，重複開始只會產生同一筆審核。既有審核與時效檢查沿用原流程。
- 外掛停用或移除時，「排程與工作」會顯示暫停的收件數。BI bot 透過既有通知佇列每次暫停傳一則通知。原始檔與待處理工作會保留，已排入派送器的工作在重新安裝或啟用後續行。也可從 BI 頁面手動接續尚未執行的排程收件。
- Telegram 合成測試原先可能在 HTTP 測試伺服器收到回覆、派送台帳仍寫入時繼續。改為等待台帳的送達收據，每個等待標示階段、經過時間與檢查次數，HTTP 探測也使用同一個取消訊號。一次驗證遇到 `ECONNRESET`，測試改以獨立連線隔開故意取消的舊輪詢。三輪 `test:telegram` 各通過 8 項，1.0.8 的歷史逾時尚未重現。

## 2026-11-25 右側補充資料區預覽 PDF、HTML 與網頁閱讀版

- PDF 採用 Mozilla PDF.js `pdfjs-dist` 6.5.438（Apache-2.0）。發行檔隨附同源瀏覽器模組、Worker、CMap、Foxit 標準字型與影像解碼器，授權全文列入發行清單。瀏覽器內建 PDF 檢視器可透過 blob 開啟，支援程度與控制列由瀏覽器及設定決定。PDF.js 提供一致的頁碼、縮放、符合寬度及文字選取，並可關閉文件註解、表單和指令碼。解析交由本機 Worker，畫面每次只繪製所選頁面，關閉分頁會取消繪製並釋放文件。 [PDF.js 6.5.438](https://github.com/mozilla/pdf.js/releases/tag/v6.5.438)
- HTML 以無授權旗標的 `srcdoc` iframe 顯示，預覽上限 2 MiB。檔案內容以允許清單重建，保留靜態排版、樣式與內嵌點陣圖片，CSP 封鎖指令碼、表單和網路資源。檔案連結由外層控制項在點擊及確認後交給預設瀏覽器。檔案本身的「在瀏覽器開啟」會開啟獨立的同一種隔離預覽。
- 引用及連結使用網頁閱讀版。伺服器沿用 BI 的核准 HTTPS 來源、固定公開 IPv4 位址、回應格式及容量限制，再用現有 BI HTML 轉 Markdown 邏輯擷取正文。無法擷取時只提供開啟瀏覽器按鈕。
- 檔案參照沿用 Windows 唯讀固定檔案身分及讀取稽核，原始文件以 20 MiB 為限。BI 保留手動上傳 PDF 的原始位元組，依摘要去重並驗證，沿用 BI 頁面權限提供預覽。既有轉檔若只有文字投影，仍可閱讀投影。
## 2026-11-26 助理網路查詢

- 主助理預設開啟「讀取網頁」與「網路搜尋」，其他助理預設關閉。Web 和 Telegram 沿用拒絕一切的 OpenCode 權限、OEP relay 與一次性工具票券。網頁讀取由 OEP broker 發出。搜尋優先使用既有 Gateway 連線與金鑰，透過 LiteLLM `GET /v1/search/tools` 確認選定工具，再以 `search_tool_name` 呼叫 `POST /v1/search`。沒有可用的已選工具時，使用本機瀏覽器搜尋。兩者都不可用時，模型工具清單省略網路搜尋。變更 Gateway 連線會清除 Gateway 搜尋工具的預設選擇。 [LiteLLM Search API](https://docs.litellm.ai/docs/search)
- 網頁讀取限公開 HTTP(S)。每一跳解析並檢查 DNS，再以核對過的位址連線。請求不帶 Cookie 或驗證資訊。上限為 4 次重導、2 MiB、15 秒，以及 12,000 字元的摘錄。HTML 沿用 BI 文章擷取。PDF 使用文字層，最多檢查 30 頁。
- 會話沿用工作區、附件、參照、知識庫及衍生資料分級。含機密資料的會話封鎖搜尋與讀取，並保留機密標記，避免移除附件後仍把歷史會話中的內容送出。工具呼叫前再檢查分級。原始工具摘錄保留於當次回合記憶體。模型回覆中的摘要與引文屬於對話內容。「設定 → 模型 → 搜尋」的查詢紀錄儲存助理、時間、查詢字詞或網址。Web 資料庫升至 schema 23。

## 2026-11-26 本機瀏覽器搜尋

- 「設定 → 模型 → 搜尋」預設使用 Bing，可改為 DuckDuckGo 或 Google，並顯示本機搜尋字詞會送至選定的搜尋引擎。啟用搜尋的助理在同一回合使用一種服務。選定的 Gateway 工具送出失敗後，該查詢不會轉送給另一個服務。
- 沿用 AEP 透過 CDP 操作 Edge 的方式，使用每次查詢獨立的無頭 Edge 設定檔。AEP 可使用 `*` 允許任意來源。OEP 只允許選定引擎的固定 HTTPS 結果頁，封鎖轉址、子資源、頁面腳本和登入挑戰，且不載入搜尋結果的連結。引擎的 DNS 答案須全部為公開位址。直接連線使用已核對的位址，Windows 系統代理仍依原有設定處理固定的 TLS 來源。既有任意網址讀取維持逐跳驗證及 DNS 固定，未加入 JavaScript 網頁讀取模式。 [AEP 瀏覽器整合](https://github.com/dragon0816/agentic-engineering-platform/blob/861d0c0ca0813073f3944d4aff88818980beff2a/src/integrations/browser.py) · [AEP 來源規則](https://github.com/dragon0816/agentic-engineering-platform/blob/861d0c0ca0813073f3944d4aff88818980beff2a/src/integrations/web_script.py#L680) · [Chromium 系統代理](https://chromium.googlesource.com/chromium/src/+/refs/tags/127.0.6515.1/net/docs/proxy.md)
- Web 和 Telegram 共同限速，每五秒最多一次，且同時只執行一次。查詢有 15 秒和 2 MiB HTML 上限，只摘取自然搜尋結果。日期取自搜尋結果提供的時間標記，缺日期時交由助理讀取來源確認。沿用逐助理授權、機密分級及查詢紀錄，暫存瀏覽器設定檔隨查詢清理。

## 2026-11-26 市集登入表單顯示進度與結果

- 能力 → Marketplace 的帳號密碼與個人 Agent 登入碼表單在市集操作期間停用登入按鈕。送出後保留輸入並就地顯示登入進度，成功時顯示帳號與登出按鈕。登入成功或認證遭拒時清除該次使用的密碼或登入碼。帳號欄保留，連線、憑證及伺服器錯誤也保留登入憑證以便重試。
- 會員入口明確回傳的停用、密碼未設定及邀請或登入碼過期等狀況各有繁中與英文提示。AEP 的密碼登入對密碼錯誤、帳號鎖定和未設定密碼共用同一回應，因此 OEP 提示可能原因及聯絡管道。憑證驗證失敗時引導至「檢查連線」，核對後再選「信任此憑證」。 [AEP 登入路由](https://github.com/dragon0816/agentic-engineering-platform/blob/861d0c0ca0813073f3944d4aff88818980beff2a/src/control_plane/member_http.py#L817) · [AEP 密碼驗證](https://github.com/dragon0816/agentic-engineering-platform/blob/861d0c0ca0813073f3944d4aff88818980beff2a/src/control_plane/member_password.py#L394)

## 2026-11-26 Edge 外部幫手確認的鍵盤測試

- 在 1.0.10 整合前的 `a2dc281` 與本機 `main`（`2a071e3`）均重現。Edge 將 Enter 送達已聚焦的按鈕，表單送出後關閉 HTML 對話框並還原焦點。追蹤期間沒有原生 JavaScript 對話框或頁面導覽。
- 測試工具與合成測試用的 adapter 共用 Node.js 事件迴圈。確認送出後，同步 Windows 專案路徑、權限與檔案驗證曾阻塞該迴圈 12.2 秒，10 秒的 CDP 計時器先於待處理的 Edge 回覆執行。測試工具將 CDP 連線與命令計時器移到獨立 worker thread，保留 Enter、Edge 與既有測試斷言。
- Adapter 將外部幫手的專案讀取、工作副本與變更檢查，以及套用與還原的檔案操作移到工作執行緒。執行緒在有時限的 Windows 程序之間檢查取消，SQLite 台帳在主執行緒驗證版本並記錄結果。合成專案回合的 HTTP 探測由最慢 8,873.4 ms 降至 35.3 ms，測試要求低於 500 ms。

## 2026-11-26 外部幫手原生能力（擁有者選項 A）

- Claude Code 允許內建 `Agent`。OEP 的 `--restricted` 需要 2.1.248 以上版本，該範圍使用自 2.1.63 起的 `Agent` 名稱。Codex 使用 `features.multi_agent=true`，命令仍採 MXC 的 `workspace-write` 且停用命令連網。Cursor 的原生子代理沒有 OEP 額外開關，保留既有 headless 核准規則。 [Claude CLI](https://code.claude.com/docs/en/cli-reference) · [Claude 子代理](https://code.claude.com/docs/en/sub-agents) · [Codex 設定](https://learn.chatgpt.com/docs/config-file/config-reference) · [Cursor 子代理](https://cursor.com/docs/subagents)
- 「設定 → 外部幫手」可分別設定每個供應商的執行時限，預設 900 秒（15 分鐘），範圍 15–1800 秒。Claude Code 的 `--max-turns` 預設 40，範圍 1–100。Codex `exec` 與 Cursor headless 沒有文件所載的模型回合上限參數，使用執行時限。外部交辦改用自己的時限作為保留時間，單則訊息的交辦件數、模型要求和工具預留額度仍會檢查。BI AI 協助沿用一次 Claude 回合及至多 90 秒的應用程式上限。Web 資料庫的 `024_external_helper_limits.sql` 為空表遷移，既有供應商設定與確認版本保留；與核心計畫 C3 整合時需依合併次序調整遷移編號。 [Codex exec](https://learn.chatgpt.com/docs/non-interactive-mode) · [Cursor CLI 參數](https://cursor.com/docs/cli/reference/parameters)
- Windows Job、專用身分與 ACL 控制程序存活及本機資料範圍，無法限制子程序的連外目的地。此次維持 Claude Bash 關閉，也未擴大 Cursor 的 shell 核准。選項是維持目前工具範圍，或另行部署並驗證預設拒絕的子程序 egress，允許供應商 CLI 的必要流量，或提供無網路且只執行固定本機測試命令的執行器。啟用通用 Bash 前須驗證子程序與其後代均受同一政策約束。
- 新增的助理專案資料夾權限禁止專用幫手帳號讀取原始資料夾，OEP 仍透過擁有者身分複製已選取及通過分類的檔案。若發現舊版為共用幫手帳號建立的原始資料夾讀取授權，暫停外部幫手啟動及登入，直到擁有者重新儲存標記的專案設定或解除綁定。升級不主動變更資料夾 ACL。
- 工作副本與分類閘門、檔案與變更雜湊驗證、清理過的環境變數及取消後整棵程序樹的停止收據沿用。Claude 的白名單、安全模式及拒絕規則涵蓋 shell、MCP、網頁搜尋、抓取及內建 web-fetch 子代理。Codex 沿用空 MCP 設定和停用網頁搜尋設定。Cursor 的既有 headless 啟動未設定 `--force` 或 `--approve-mcps`，也不將專案的 Cursor、MCP 或其他啟動設定放進工作副本。檢查 `2026.11.22-e9042b2` 官方封裝確認預設不自動核准搜尋，但供應商設定可以核准搜尋，抓取也有略過核准的路徑。沒有已驗證的 CLI 參數可在同一個登入模式強制關閉所有這些路徑。 [Cursor headless 核准規則](https://cursor.com/docs/cli/headless) · [Cursor 工具權限](https://cursor.com/docs/cli/reference/permissions) · [檢查的官方 Windows 套件](https://downloads.cursor.com/lab/2026.11.22-e9042b2/windows/x64/agent-cli-package.zip)
- 檢查 `/new` 失敗資料時，找到新會話的本機工作目錄與 Skill 檔，但 OpenCode 和 OEP 都沒有新會話紀錄。會話準備中的檔案操作也移到工作執行緒，OpenCode 連線的 Windows 擁有者查核改用可取消的非同步程序。瀏覽器檢查同時核對新會話已選取及確認文字，失敗時列出畫面上的錯誤。
- 每個 Gateway 回合開始前驗證 Skill 與工作目錄時，也使用工作執行緒，讓其他會話可同時完成傳輸查核。委派回合建立會話時沿用該回合的取消與時限。
- 委派的工作目錄準備與模型佇列分開管理。依發派順序準備並提交模型回合，避免後發子工作因較快完成準備而先占用唯一模型席位。

## 2026-11-26 BI 擷取的引號與來源定位

- 合成繁中 HTML 的 17 段回歸測試中，第 11 段的五個推論欄位用逐字引文均通過。模型若在相同文字外加 `「」`，五項均被拒絕，名稱也會清空。既有驗證已處理換行與不換行空格。錯誤的段落 ID、跨段、數字字元被改寫及捏造引文仍會被拒絕。此測試未使用擁有者的原始文章或模型回覆。
- 擷取提示明確要求複製 ID 字串及原文標點。主程式接收模型回覆時優先比對完整引文，必要時只移除外層的一對引號，且指定段落中須找到其中的原文。證據保存原文字元、位置及定位。事實欄位仍須有值的原文佐證或結構允許的別名。

## 2026-11-26 BI HTML 圖片、表格與圖表資料

- 網址及上傳的 HTML 都保留原位置的圖片。內嵌 PNG、JPEG、GIF 及 WebP 存入原有轉檔資產庫。網頁的相對路徑以實際核准的頁面網址為基準。上傳檔的外部圖片須提供絕對 HTTPS 網址，且來源已核准。下載沿用既有 DNS 固定及媒體檢查。無法取得時顯示替代文字。每篇最多儲存 12 張，每張最多 1 MiB，隨工作程序回傳的內嵌媒體合計最多約 1 MiB。
- HTML 表格轉成 Markdown。保留欄位標題，多層標題合併為同一欄的標題，合併資料格保留原值並留空其餘位置。儲存格內的圖像也使用原有資產 API。表格上限 200 列、40 欄。
- 內嵌 SVG 以靜態圖形、文字及呈現屬性的允許清單重建，經 Blob 圖片顯示。明確標示的 SVG 數值、圖表 JSON 及 Canvas 關聯的 JSON 可轉成 Markdown 表格。Canvas 內有備用圖片或指定預覽圖片時保留該圖。動態繪圖沒有保存快照時，顯示可取得的資料。轉檔過程不執行網頁指令碼。
- PNG／JPEG 圖表只有點陣圖時，沿用已授權的 Gateway 圖片辨識。模型可額外回傳表格，只採其轉錄文字中出現的標籤與數值，保留 OCR 來源標記。無法辨識、只有圖形高度或走勢，或 Gateway 未啟用時，保留圖片與原有本機 OCR 可讀文字。
- 由 OEP 主程式及 BI Knowledge 1.6.2 一起交付。HTML 新轉檔使用 v5 快取，既有轉檔及已送審引用保留原始段落、偏移及資產。沿用 Python 標準函式庫及現有相依。Web schema 23 與 knowledge schema 6 無需遷移。

## 2026-11-26 BI 卡片檢視與基準測試評分

- 擷取階段以核取方塊選擇目前領域內的卡片，套用所有可送審的卡片有獨立操作，批次捨棄需先確認。候選卡片、原文段落及待處理問題各開在右側分頁。草稿卡片可從「卡片」選取個別卡片後編輯。本次執行摘要放在進度列，包含執行記錄及轉檔摘要。逐卡欄位檢查集中在擷取階段。
- 每組右側設定只有一個分頁識別碼，所以不同入口會開啟同一個分頁及設定表單。測試設定先顯示已儲存的題目與預期結果，並保留題組編輯與 AI 協助。
- 基準測試保存逐題 AI 回答、已驗證引文與測試流程完成狀態。「是」表示回答已通過現有引文驗證且至少引用一張卡片。自動通過門檻仍以可驗證的引文及題組規則判定。評分者檢查 AI 回答本身的品質。免模型的涵蓋率檢查會顯示用途，舊紀錄若未保存 AI 回答會顯示缺少回答。
- 每次測試有獨立識別碼，評分依題目原順序一次儲存。好為 1、一般為 0.5、不好為 0，平均乘以 100。重新送出會更新同次測試的評分，重跑會新增測試紀錄。BI 文件資料庫以 `CREATE TABLE IF NOT EXISTS` 建立 `benchmark_reviews`，保存知識庫、領域、完成時間、題組快照及評分。Dashboard 依完成時間顯示近 100 筆相關評分摘要。Web schema 維持 23。

## 2026-11-26 BI 原始網頁預覽

- 上傳的 HTML 或核准 HTTPS 網頁在成功轉檔後可從右欄切換「原始網頁」與「轉檔文字」。轉檔文字保留編輯與還原功能。原始位元組上限為 2 MiB，以摘要去重並於讀取時驗證。讀取使用與轉檔圖片相同的 BI 頁面授權，透過唯讀 JSON 回傳。既有轉檔若未保留原始位元組，仍顯示轉檔文字；需要原始網頁時可重新轉檔。
- 原始網頁沿用隔離的 `srcdoc` 預覽。停用指令碼、事件、表單、導覽及外部資源，允許的內嵌點陣圖片與已存的轉檔點陣圖片可離線顯示。原始網頁預覽使用已儲存的位元組，無須重新擷取網址。
- 從候選卡片及 BI 卡片檢視開啟的引文分頁預設顯示已標記的轉檔段落。切換到原始網頁時依來源定位與文字尋找引文，支援跨行內元素的引文，並以 CSS 捲到標記處。圖表辨識文字及其他無法在網頁中定位的引文會回到已標記的轉檔段落。

## 2026-11-26 BI 候選卡片捨棄原因與還原

- 「擷取入庫」逐張或批次捨棄時須選擇內容錯誤、重複、不相關或其他。批次仍須先確認。其他可附最多 200 字的單行純文字備註。執行摘要按原因統計目前已捨棄的卡片。
- 已捨棄的卡片預設收合，展開可查看標題、原因與時間。既有紀錄可顯示「未記錄原因」。執行仍可編輯時可逐張還原，或還原目前領域內所有已捨棄的卡片。
- 還原保留欄位檢查結果，重新檢查證據數量與重複卡片，將卡片移回通過或需處理。捨棄及還原都追加有時間的決策，沿用決策筆數及轉檔版本檢查，並清除舊的套用草稿與基準測試結果。決策保存在既有執行 JSON，Web schema 維持 23。

## 2026-11-26 Bundled Python 安裝完整性

- 1.0.10 的安裝或啟動檢查載入 Python 套件時會寫入 `__pycache__`，下次升級因檔案未列入清單而中止。啟動、維護檢查及 Python 工作程序以 `-B` 停用位元碼寫入。Bundled 啟動器也設定 `PYTHONDONTWRITEBYTECODE=1`。
- 升級及回退在 OEP 停止後，清除既有版本 `vendor/python/**/__pycache__/` 下未列入發行清單的直屬 `*.pyc` 檔及已空的快取目錄，並記錄於 `maintenance.log`。同版本修復在保留舊版本前執行相同清理。`-WhatIf` 預覽保留快取。來源、新版目錄及替換用的修復目錄依原規則檢查檔案清單及 SHA-256。

## 2026-11-26 BI 擷取 Skill 的 Markdown 分頁

- 「擷取入庫」設定以來源摘要及「開啟 Skill」取代原本的指示文字欄。選取 Skill 會開啟同名右側分頁，在同一知識庫及領域重選時回到既有分頁。預設顯示 Markdown 預覽，可切換成自動換行的編輯器。
- 分頁的「儲存」沿用同一組領域擷取設定，只更新 Skill 選擇及指示。「還原預設」選回內建 Skill 並清除自訂指示。切換領域會保留分頁及其草稿，切回原範圍即可繼續編輯。關閉有未儲存變更的分頁前須確認。
- 接受 AI 提案後重新載入 Skill 名稱及指示。若提案選取新的 Skill，已開啟的編輯器會保留，並開啟提案的 Skill。若同一 Skill 有未儲存編輯，保留草稿並顯示更新提示，可載入已儲存的指示或確認以草稿覆蓋。

## 2026-11-26 BI 閱讀版與網頁雜訊

- 合成 HTTPS 新聞頁含超過 512 KB 的標記，舊下載上限拒絕頁面，閱讀版把錯誤轉成空白。HTML 下載上限改與原始預覽一致的 2 MiB。仍沿用核准來源、固定公開 IPv4 位址和 HTTPS。HTML 閱讀版使用有長度上限的摘錄，並以雙語顯示來源、格式、大小、擷取或無可讀文字等原因。
- BI 來源卡片的「閱讀版」優先顯示已儲存的原始網頁，並提供「轉檔文字」。舊轉檔若缺原始網頁，可從同一分頁重新轉檔並查看已儲存的網頁。原始頁面仍使用隔離預覽，引文可從卡片回到原始網頁的標記。
- HTML 擷取器 v6 與 BI Knowledge 1.6.3 新增預設開啟的「移除廣告與頁面雜訊」。轉檔優先選取正文，依元素及屬性詞組移除廣告、同意提示、分享與推薦區塊。摘要計算符合移除規則的最外層區塊，以及選取正文時排除的內容區塊。正文內的表格、圖說、圖表與引用位置仍可用。轉檔快取包含這項設定，既有發布證據保留原樣。

## 2026-11-26 助理搜尋後的來源查證

- 本機 Edge 搜尋同時執行一筆，仍維持五秒的送出間隔。允許另一筆等候最多 15 秒，支援同一回合接續查詢；佇列滿或等候逾時時顯示原因。等候中的查詢取消後不會送出。
- 等候已送達的回合時，若 Windows 連線確認只因逾時而未送出狀態查詢，OEP 會在原有回合時限內再次確認。每次仍驗證連線屬於受監督的 OpenCode 程序，且不重送使用者訊息。
- 助理同時獲准搜尋與讀取時，OEP 使用既有的公開網頁讀取工具平行讀取前兩筆搜尋結果。整批最多等候五秒，每筆最多附上 4,000 字元的摘錄，失敗時保留搜尋摘要。模型可另外讀取來源查證，再以來源網址回答。網頁讀取仍沿用逐跳公開位址驗證、DNS 固定、分級、大小限制和查詢紀錄。Edge 只載入搜尋結果頁。
- 「設定 → 模型 → 搜尋」顯示已選且可用的 Gateway 工具、本機 Edge 與搜尋引擎，或目前無可用方式。「測試搜尋」使用內建公開字詞，透過實際搜尋路徑回報結果筆數或失敗類別，查詢另以測試搜尋名義記錄。

## 2026-11-26 對話訊息操作與會話筆記

- 訊息下方以四個具雙語提示的圖示提供讚、倒讚、加入會話筆記與回覆。按下目前評價可清除它，按下另一種評價會直接替換。新評價無須輸入原因，既有評價原因顯示於會話筆記。
- 新筆記直接保存訊息的 Markdown 摘錄，沿用 500 個 UTF-16 單位的上限並保留完整字元。只有工具紀錄等沒有訊息文字時，以當前語言保存「已儲存的訊息」。舊筆記原文可繼續閱讀與匯出。再次點選筆記圖示會移除該筆記，評價可獨立使用。
- 工作台頂列「⋯ → 筆記」沿用既有入口及面板，供篩選、跳回訊息、匯出和移除筆記。筆記及評價沿用同一個 annotation API 與儲存格式。

## 2026-11-26 公司 Workflow 移植至 1.0.11 基線

- 保留兩個 SDE 週報、兩個 sales-to-chipset 及五個 release-package 階段的 AEP 識別碼。能力頁沿用既有安裝核准、逐助理授權和 SQLite 檢查點。寫入階段須由擁有者審核各次執行的計畫。
- AEP 的 sales-to-chipset 將銷售機會依晶片組及技術彙整至 Excel 暫存工作表，保留品牌、製造商、專案與數量。原始 Excel writer 僅輸出該工作表。Sales OI 報表的對應由擁有者在實機確認。
- GitHub、Office、發行選項及規則均由本機 profile 設定。公開套件只含合成範例。移植時沿用 1.0.11 的 Web schema 23 及 Knowledge schema 6。整合版的 Web schema 由外部幫手與 Excel 能力遷移升至 25，C3 的遷移順延至 `026`。 [公司 Workflow 實機驗收](design/COMPANY_WORKFLOWS_LIVE_TEST.md)

## 2026-11-26 能力頁與市集頁籤

- 能力頁和市集共用頁籤的選取、焦點及方向鍵操作，沿用既有識別碼與開啟行為。能力頁維持單列並可橫向捲動。市集在寬版使用左欄與上下鍵，850 px 以下移至內容上方並改用左右鍵。兩列皆支援 Home 和 End。

## 2026-11-27 對話訊息導覽

- 對話左側依訊息位置標示每則使用者訊息。停留或聚焦時預覽訊息開頭及第一段助理回覆。導覽採單一垂直 ARIA slider。上、下方向鍵及 Home、End 選擇訊息，Enter 捲動並聚焦。低於 520 px 隱藏導覽，啟用減少動態效果時立即定位。
- Web 對話沿用 OpenCode 游標讀取較舊訊息。只在內容或尺寸變動時重算刻度位置。捲動以動畫影格更新目前刻度及「跳到最新訊息」。顯示按鈕時維持訊息區尺寸。

## 2026-11-27 · Provider settings and main navigation

- Capabilities uses the same collapsible navigation group and keyboard order as Chat and Settings.
- Settings groups the company Gateway and preview-enabled external helpers under LLM / Agent Providers. Search preferences, the test action, and lookup audit stay together in the Gateway detail. Relay credentials, helper authentication, isolation, run limits, and delegation budgets use their existing settings and access rules.
- Gateway model switches edit the existing approved list. The star sets the default model, and reorder updates the stored order of approved aliases. Bulk disable clears the draft. Saving still requires one approved model and a default. The Gateway remains required by OEP, and each external helper uses its own CLI model selection. No database migration is required.

## 2026-11-26 市集憑證確認

- 按「信任此憑證」後，對話框顯示完整 SHA-256 指紋、有效期限與適用端點。首尾指紋群組加粗。會員入口與 Bridge 出示相同憑證時，可一次確認。輸入畫面上的同一個值不會增加保障。如有疑問，仍建議透過獨立管道向管理者核對指紋。
- 確認時重新比對當前憑證與對話框所示指紋，所有選定端點通過驗證後才儲存各自的主機與連接埠釘選。之後如有變更，連線中止，必須重新確認。 [3F 設計](design/PHASE3F_SHARE_PLATFORM_DESIGN.md)

## 2026-11-26 擁有者決議：登入市集即連結本機

- 登入表單明示，在專用公司工作站登入即同意連結本機。登入成功後沿用穩定的 OEP Bridge ID、自助登錄 API、最小裝置宣告與 Windows DPAPI 保護，連結成功後立即重新整理目錄。此決議取代 3F 設計中獨立的「登錄本機」步驟與確認。
- 登錄失敗時保留已登入狀態、顯示原因並提供重試。Bridge token 過期後，下次登入時自動換發。登出仍須確認，並解除 OEP 本機的裝置連結。 [3F 設計](design/PHASE3F_SHARE_PLATFORM_DESIGN.md)

## 2026-11-26 Excel 產出改為助理能力（擁有者方案 A）

- 移除主助理的對話用途與輸入區的 Excel 開關。訊息以助理名稱顯示。每位助理可在「能力」設定「產出 Excel 檔」，主助理預設開啟，專職助理預設關閉。
- 新會話統一用 `inspector` 內部模板。保留 `workbook` 供舊會話與 Phase 1 驗收使用，Web 執行環境的兩個模板共用指示。每回合沿用工作區、助理歸屬、上游 ID、模板、位置、provider 和 model 的核對。舊 API 的模板參數可被接受，Excel 要求仍須通過助理能力檢查。
- Web、Telegram 與交辦回合共用 deny-by-default 權限建構器。已授權的模型使用 `oep_workbook_write`，沿用受控暫存、工作簿驗證、收據、SHA-256 與稽核。交辦可匯出已驗證的 XLSX，沿用原有交接分類與雜湊核對。Telegram 通道送出文字回覆。
- 1.0.11 的 Web schema 23 先套用 `024_external_helper_limits.sql`，再套用 `025_workbook_capability.sql`。Excel 遷移依 Web 與 Telegram 歷史的 `workbook` 會話歸屬保留授權，包含已隱藏的會話。既有資料列及上游會話識別碼原樣保留，升級對帳會逐筆核對新增授權。重啟後保留使用者明確撤銷的設定。回退至 1.0.11 時還原升級前的資料快照。
- The native isolation fixture still asked `oep_file_write` to create the reserved `workbook.json` input. The broker rejected the generic write, leaving no manifest for workbook verification. The fixture now starts a standard `inspector` session and calls `oep_workbook_write` using the main assistant's default grant. It still checks the extended-length manifest path, the downloaded workbook bytes, and the independent XLSX oracle.

## 2026-11-27 Telegram BI owner-selected article intake

- An exact URL from the verified owner’s private BI bot message authorizes that origin for that intake. Immediate, scheduled and resumed work match the saved text and original binding. Model-authored delegation and other inputs use the same approved HTTPS origins already shared by the workbench and BI builder. The existing list and database values are retained.
- Links use the builder’s conversion path, which retains the source HTML and approved image assets. With a configured target, intake uses that target’s extraction settings. An untargeted link creates a local note with verbatim evidence and a pending review. The owner still approves publication.
- Link failure reasons distinguish an unapproved or nonpublic address, an oversized response, an unsupported media type, an unreachable site and a timeout. The workbench and Telegram provide recovery instructions. The Telegram workbench URL opens the local endpoint without a pairing ticket.

## 2026-11-27 Telegram typing and progress

- The poller sends a typing action after private owner admission and refreshes it every four seconds while work is pending. A single localized progress message uses the same OpenCode event stream as the workbench and shows BI conversion stages or assistant tool status and elapsed time. Only fixed labels are sent. Confidential assistant sessions show generic activity.
- Telegram schema 3 adds the progress message ID, latest projection and delivery state keyed by the original intake. A restart can edit a known message ID. An initial send with uncertain delivery follows the outbox’s no-duplicate rule. Edits coalesce, observe per-chat pacing and respect the provider’s retry delay. Normal replies keep their own durable outbox.

## 2026-11-27 External helper project copy staging

- The failing browser fixture bound a new folder and passed the legacy-grant gate. The synthetic ledger records the confirmed turn entering `running` 9.4 seconds after acceptance. The composer was still busy when the browser wait expired, and fixture teardown cancelled the turn about 12 seconds after acceptance.
- Staging checks whether shared directories already exist before attempting to create them. It passes known parent directory identities to the Windows writer, which pins every component and verifies the parent inode before creating a child. A one-file staging measurement with existing shared directories used 14 child processes, down from 24. The browser fixture retains the same deadline and verifies successful staging, apply and revert against the original folder.

## 2026-11-27 Git 知識庫發布（擁有者核准設計）

- 決策：擁有者核准 `docs/design/KB_GIT_PUBLISHING.md`，依建議方案開發。保留 `.oepkb` 離線包；新增即時 Git 訂閱：人工核准後本機自動 commit，按「發布」才 push 簽章版本（斷線持久重試）；訂閱端驗證後才啟用新版本；助理依知識庫擁有者設定的事件日期時間窗查詢（預設 90 天、可縮小、無日期卡片不進入助理檢索）；任一驗證過的版本可產生確定性 `.oepkb` 快照。
- 七項決定：試行用 Share Platform 主機後方的 bare Git（IT 已有合格 Gitea/Forgejo 時改用）；一個知識庫一個 repo，權限或分級不同時依領域拆分；核准即 commit、發布才 push，遇到他人新版本需重新審核；時間窗預設 90 天；先只開放區網，穩定後以 Cloudflare Access 開放區網外唯讀同步（每台裝置獨立憑證），區網外寫入需 IT 另行核准；機密內容不進 Git，沿用本機或已確認的離線匯出；每 2 分鐘檢查更新、離線最多 7 天（依 IT 規定）、每個版本送模型前需同意。
- 待公司 IT 確認：Cloudflare 對外提供資料的政策、離線期限。
- 排程：1.0.14 之後先做區網試行（估 21–32 人日），全面推出估 29–45 人日。
- 理由：持續更新的領域需要第一手資料；時間窗避免助理超出上下文上限；離線包仍保留給離線或連不到 Share Platform 時使用。
- 捨棄方案：只用離線包定期重發（無法即時）；把機密內容放進可對外的 repo（違反分級規則）。

## 2026-11-27 外掛事件信箱（雙向通訊，擁有者核准）

- 決策：外掛除收件規則外，在說明檔宣告「事件清單」（事件類型、處理對象：指定助理／Skill／工作流程／通知擁有者）。OEP 為每個外掛提供事件信箱，依清單派遣代理處理。放進 1.0.14，與收件規則一起交付給同事。
- 信箱規則：預設保留最近 20 則（每個外掛可調整）；一般事件超過上限刪除最舊並在畫面顯示「已略過 N 則」；重要事件（需要人確認、處理失敗）處理完成前不自動刪除，累積過多時通知擁有者。
- 安全：事件一律視為不可信輸入；代理只用自己原有權限；未宣告事件不收；安裝時顯示並經同意；每分鐘事件數與每日派遣次數／費用設上限。
- 排程：先完成 1.0.13 驗證與升級，再開始開發（擁有者指示先解決問題）。

## 2026-11-27 C9 Project entry

- The Project entry lists active specialists with bound folders. Each binding can save a test command and default branch. Coding Change runs the selected Python `unittest` files and discovery in its staged copy. The saved command and branch are reference settings for the Project.
- OEP 1.0.13 applies Web migration `026_project_settings.sql` after external helper limits and the Excel capability. The migration adds nullable binding settings and proposal regeneration inputs plus a handover record.
- Planned Workflow Run sources and Skill drafts move to migrations `027` and `028` respectively.
- Existing Main bindings can move to an active custom specialist with no binding or a compatible binding to the same physical folder. Handover verifies and reconciles the pinned folder ACL, preserves any shared readers, and transfers current proposals so applied changes can still be reverted. The server rejects new Main bindings.
- Proposal apply and revert reserve the physical folder before checking file hashes. A conflicting write is rejected, with stale file paths shown in review. Regeneration runs against fresh copies. The workflow form reuses saved inputs when available. External helper regeneration opens an editable draft with selected files and follows the usual confirmation path. C11 will add independent work copies for concurrent write sessions.
- Main delegates Project review to a Gateway specialist with read-only tools. The child scope pins the binding revision and exposes bounded relative file reads. Confidential folders and external-source Project specialists are ineligible for this handoff.
- To roll back, stop creating new bindings. Remove individual bindings to revoke the ACL when the last user of that folder is removed. Use `apply(..., 'revert')` to revert applied changes while their expected file contents still match. For a binary downgrade restore the complete pre-upgrade data snapshot. Back up the bound repo separately.
- T8 remains pending until the owner sets up the dedicated external CLI accounts. Automated checks use synthetic data and fake providers.
- The Atlas browser test uses a persistent synthetic OpenCode session transport after Windows peer verification interrupted the nested workflow runs. It exercises the adapter, scoped tool tickets, project ACLs, workflow execution, and Python tests. The delegation and native isolation suites also exercise the pinned OpenCode process.

## 2026-11-27 C9 Projects sidebar and file explorer

- Projects appear below Assistants. The Add dialog uses the Windows folder picker and saves a new specialist or an existing unbound specialist with the selected grants, classification, test command, and default branch in one transaction. New bindings use review mode. Selecting a project opens its most recent chat or creates its first chat. Removing a binding uses the existing ACL reconciliation and preserves the assistant and its chats.
- The Add dialog saves Excel output as a specialist capability. Legacy original-folder read grants continue to block external helper launches until the owner restricts access in settings or confirms a handover that reconciles the grant. Helpers receive selected staged copies.
- The chat header opens the explorer for an active bound specialist. The explorer loads up to 2,000 entries in one directory at a time and hides cache, dependency, and Git entries by default. The initial read-only file tabs showed UTF-8 source with line numbers, Markdown, and PNG, JPEG, GIF, and WebP files up to 512 KiB. The [December 2 preview decision](#2026-12-02-stream-project-file-previews) raises the file limit.
- Paired owner requests require CSRF and a current binding revision. The adapter checks the existing ACL, then reopens the folder and each requested component with pinned, read-only Windows handles. Successful listings and reads log the action and assistant ID without paths or contents. File previews create no attachments or model inputs. Confidential projects keep their existing restrictions on model access.
- Change markers use the current binding’s recent pending and applied proposals. New files appear with U, and modified files use a dot. A pending addition becomes readable after it is written to the folder. Apply and revert continue through proposal review.

## 2026-11-27 BI 審核發布與擷取 Skill 助理

- BI 建置頁在送審後顯示三個步驟。直接開啟該筆審核，顯示全稿已決定及剩餘卡片數，並在核准後提供發布。既有逐卡決定、發布所選變更及來源或基底變更檢查沿用原規則。建置與審核工作台使用相同的發布確認與端點。發布後顯示該知識庫的發布序號，並可開啟知識庫概覽。
- 擷取 Skill 編輯器下方的 AI 助理沿用擷取階段的模型與分類規則。對話依知識庫、領域及 Skill 分頁保存近期紀錄，並比較提案與當前 Markdown。套用只更新分頁內的草稿，由擁有者另行儲存。草稿在提案後有修改時，保留編輯並要求重新提案。機密範圍只提供 Gateway。
- 變更由 OEP 主程式提供，沿用 BI Knowledge 1.6.3 套件及既有資料庫結構。

## 2026-11-27 本機搜尋失敗原因與備援

- 擁有者在 1.0.12 選用 Google。三次公開查詢皆在授權後發生導覽失敗。Bing 九次有八次取得十筆結果，另一次結果頁無法識別。獨立 Edge 設定檔的人工探查重現了 Google 在結果回應前，以額外的瀏覽器用戶端提示對同一網址重新開始導覽。關閉 `AcceptCHFrame` 後取得 HTTP 200。單獨關閉 `CriticalClientHint` 仍重現重新導覽。隔離搜尋設定檔停用兩項重新導覽功能，維持每個引擎只允許一次 CDP 授權的結果頁導覽。 [Chromium 導覽與用戶端提示](https://chromium.googlesource.com/chromium/src/+/refs/heads/main/docs/client_hints/README.md)
- 在收到 Google 的 HTTP 200 後，結果頁只有要求啟用 JavaScript 的轉址標記，沒有可讀來源。基本結果網址、`gbv=1` 和 `udm=14` 均重現。搜尋設定提示「可能被 Google 阻擋」並建議使用 Bing。Google 仍可處理直接提供來源的 HTML。搜尋維持原有公開 DNS 核對與固定位址、獨立設定檔、轉址封鎖、無 Cookie、無頁面腳本和無子資源。
- Edge 等候此次主框架的 DOM 載入完成才擷取結果。Bing 可從有外部出處的新聞或天氣摘要擷取來源。拒絕情形依回應狀態、目的地主機或路徑類別、標題類別與元素標記回報固定原因 `consent`、`challenge`、`redirect-blocked`、`layout`、`timeout`、`network` 或 `engine-blocked`。原因只包含代碼，查詢維持既有稽核。
- 本機引擎封鎖或結果頁無法讀取時，依設定從 Bing、DuckDuckGo 中排除已使用的引擎後選擇一個備援，預設順序為 Bing、DuckDuckGo。每一筆實際送出都重新檢查授權並記錄稽核，共用原有 15 秒查詢時限和五秒送出間隔。對話工具和「測試搜尋」顯示備援原因與實際提供結果的引擎。Gateway 仍優先，Gateway 請求失敗後不會轉送。
- 使用內建公開字詞人工確認 Google 回報 `layout` 後，備援 Bing 提供七筆結果，兩次送出均重新授權。同次驗證中的 DuckDuckGo 另回報 `challenge`。自動測試使用 loopback 結果頁。

## 2026-11-27 BI Dashboard settings after card review

- `3410a3b` made the builder's Review step open card review directly for a submitted draft. Closing card review hides the right panel while `openCurrentReview` refreshes `bi.status` and review progress under the builder's busy state. Dashboard settings stays visible and is disabled until that refresh finishes. The integration fixture clicked as soon as the panel closed, and Chromium ignored the click on the disabled button. A diagnostic run confirmed that clicking the same button once enabled opened the expected configuration in the right panel. The builder code for this path is identical at `3410a3b` and integration head `3f819e5`.
- The fixture waits for the settings button to be visible and enabled before clicking, then verifies that the corresponding configuration is visible in the right panel using the existing browser wait.

## 2026-11-27 Compact transcript scrubber

- The transcript gutter centers its ticks at 8 px intervals and renders up to 25 at a time. The window follows the current message or keyboard selection. The wheel browses within the rail without moving the transcript, and faded ends indicate more messages. Message offsets still determine the active tick and jump targets.

## 2026-11-27 BI knowledge export after owner review

- Closing card review starts a builder refresh. `bi.status` renders the published state and shows Export while the builder is still busy fetching fresh review progress. Chromium ignores clicks on the disabled button. A source bisect located this gap in `3410a3b`. Both `3f819e5` and `1dc848d` contain the same builder and export panel code.
- Holding the review progress response reproduced the dropped click on `3f819e5`. Releasing the response and clicking the enabled button opened the download panel. The browser test now waits for the button to be visible and enabled and verifies the localized download control and the published archive.

## 2026-11-27 Gateway model metadata fallback in Chromium

- Returning a controlled 404 for `GET /v1/model/info` reproduced the probe failure. The Gateway client fell back to `GET /model/info`, which the synthetic handler sent through its POST-only assertion. The probe printed a generic failure and set exit code 1 even though the browser assertions passed. The earlier three messages occurred in this fixture. Their exact request details were unavailable.
- The synthetic Gateway serves both model metadata routes. The browser fixture now forces the unversioned fallback during refresh and verifies that the request arrived.

## 2026-11-27 BI publication status and background refresh

- In `3410a3b`, the card review workspace began displaying publication state inside the result of a separate evidence comparison. The publish request can succeed and the refreshed review row can already be published while the workspace still shows the old approved state. The synthetic Chromium replay at `bbe9369` held the comparison response after one successful publish request and reproduced the original `Published v` timeout. The diagnostic records HTTP statuses and response order.
- The workspace updates its publication section from the refreshed review row as soon as the row is available. Evidence can finish loading independently. A preview that became inactive before its comparison was rendered can load the comparison when reactivated.
- Closing the review refreshes the builder in the background. A fresh progress request supersedes any earlier poll, and only the current request may update state or schedule the next poll. Publication makes the export action available even while the run summary refreshes. The Chromium replay confirms that publication and export become available with the earlier approved response still held and remain available after it is delivered.

## 2026-11-27 Anonymous Bing search sessions

Bing returned unrelated or empty results for some queries until it received the anonymous cookies issued by its home page. Local Bing search now visits that exact origin's home page in a fresh Edge profile before sending the query. The home page and results page are the only permitted main-frame GETs, and each requires a fresh authorization and audit entry within the same 15-second query budget. The search proceeds only when the profile holds cookies matching the results URL. Edge applies its cookie scope rules, and the profile is discarded after the attempt. A failed home-page navigation is reported through the existing search failure reasons.

A primed session alone did not fix Chinese queries: Bing also degrades results for clients whose user agent contains `HeadlessEdg`. The search tab therefore overrides its user agent to the same Edge build without the `Headless` token, and sends the operating system's language as `Accept-Language`. In a live check, 6 out of 6 Chinese weather queries returned the expected sources after this change, and 0 out of 6 before it. A fake Bing in `tests/e2e/web-tools.test.ts` now returns unrelated results to headless user agents.

## 2026-11-27 Knowledge-base builder cleanup for 1.0.14 (owner approved)

- Decision:
  - The builder lets the owner delete sources (raw documents) and cards, one at a time or in bulk. Each delete is confirmed first. Deleting a source offers to delete the cards derived from it.
  - Card fields split into two kinds:
    - Sourced facts must quote supporting source text.
    - Assessments do not need a quote. Examples: fit, confidence, review due.
  - Each pending issue shows direct actions: ask AI to fix, mark as assessment, delete card.
  - The defect where a card with pending issues cannot be deleted gets fixed.
  - Legacy and folder import goes away: the legacy-format checkbox, the BI export folder picker, and the path import. Only `.oepkb` package import remains.
  - The published knowledge-base page (Capabilities → Knowledge) leads with four items: application description, ranking, use cases, developer. Technical details move under Advanced: ID, versions, schema, index rebuild.
  - The design for this page is reviewed by the owner before it is implemented.
- Why:
  - Unused sources and cards piled up with no way to remove them.
  - Requiring a literal quote for judgment fields flagged every card, and the owner could not tell how to resolve the issues.
  - No one uses the legacy import yet, so there is no compatibility to keep.
  - The current page is built around one BI-specific format and reads as too complex.
- Rejected:
  - A new generic card format with only those four fields. The owner clarified that the four items describe the knowledge base itself, not its cards.
  - Shipping items 1–3 as a 1.0.13 patch. They go into 1.0.14 instead.

## 2026-11-27 General scheduled agent tasks (owner approved, 1.0.14)

- Decision: replace the BI-only schedule form with general scheduled tasks. Each task has:
  - An assistant (agent).
  - Its capabilities: Skills, MCP, knowledge bases. RAG is added later; see the entry below.
  - The task itself: an installed Workflow, or a natural-language instruction.
  - When it runs:
    - Once at a date and time.
    - Daily.
    - Weekly on chosen weekdays.
    - Monthly on a day.
    - Every N hours.
    - The form offers these as choices; there is no cron syntax.
  - Each run creates an OEP conversation record that holds the result.
- Approval: when the owner creates a task, the form lists the side effects it may perform (write files, send messages, run Workflows that change data). The owner approves that list once, and later runs proceed unattended. Any action outside the approved list pauses and waits for the owner.
- The existing BI knowledge-base jobs keep working as one kind of task.
- Owner moved this into 1.0.14.
- Rejected:
  - Asking for approval on every run, because overnight runs would stall.
  - Read-only tasks only, because that is too limited.
  - Cron syntax, because it is not friendly for non-engineers.

## 2026-11-27 RAG as a second knowledge-base type (owner approved, 1.0.15)

- Proposal: knowledge bases come in two types.
  - Structured (today's BI cards): reviewed cards with evidence.
  - RAG: documents and URLs are chunked and embedded through an embedding model, and assistants retrieve passages by similarity.
- Both types appear under Capabilities → Knowledge, are bound to assistants the same way, and can be selected in scheduled tasks.
- The owner decided:
  - Embeddings come from an embedding model on the company Gateway (LiteLLM). No separate key is needed. Before implementation, confirm that the Gateway exposes such a model.
  - RAG ships in 1.0.15. The design is written first.

## 2026-11-27 Sales OI pivot (port of AEP sap-sales-orders-report 1.0.9), owner choices

- Source: AEP Workflow `engineering/sap-sales-orders-report@1.0.9`. It reads SAP C4C Sales Orders for one fiscal year (1 July – 30 June), maps each Owner to a Sub-Dept through a mapping workbook, converts Net Value to EUR at fixed rates, and writes a new workbook. The workbook has 8 sheets, including an Owner × month computed summary, sheets of items to confirm (待確認) and a checks sheet. The summary must reconcile to the cent.
- The owner decided:
  - Data is read by OEP driving Edge. OEP gains a browser-operation capability modeled on AEP's `browser/operate@1.0.0`, including reuse of the company SSO session.
  - The fiscal year, FX rates, mapping path and output folder stay fixed, as in AEP. Company-specific values (tenant host, paths, rates) live in a local company-workflows profile on the company PC, never in this public repo.
  - The summary layout follows AEP: Owner × month plus Total EUR, with a grand total.
  - Live test: install a separate OEP on the designated test PC and compare cell by cell with AEP's last accepted run output.
- Rejected:
  - Reading a manual C4C Excel export.
  - A run-time parameter form.
  - Department grouping or a real Excel PivotTable, for now.

## 2026-11-27 Manifest-driven plugin intake for 1.0.14

- OEP checks local archive consent for both the source permission and each intake rule. A verified Telegram binding or owner page grant supplies the source scope. The host chooses by priority and default, or asks the owner. Intake receipts preserve the original binding and selected declaration across pending settings or a disabled installation.
- BI Knowledge 1.6.4 uses the declaration with the existing target and domain configuration, exact owner-selected link approval, BI receipt keys, progress, scheduled resume and human publication approval. Previous BI archives retain their original inbox behavior.
- Web migration `027_plugin_intake.sql` adds `plugin_intakes` after the 1.0.13 project settings migration. Telegram spool and Telegram chat both remain schema 3. [Design](design/PLUGIN_INTAKE_RULES.md)

## 2026-11-27　OEP 外掛作者指引與本機開發包

- 以 1.0.12 的實作及 11 月 23 日的本機信任決策作為作者指引。提供獨立可匯入的開發 Skill、雙語 Hello 範本和通用驗證及打包命令。驗證與打包共用現有套件解析器，摘要標示開發包為未簽章。
- 首版範本使用通用頁面及隔離 Python worker。隨外掛啟用 Skill／Workflow、通用資料與審核、遷移工具、正式簽章及開發金鑰是後續工作。驗證範圍與限制記錄在 [外掛開發能力評估](reviews/PLUGIN_SDK_ASSESSMENT.md)。

## 2026-11-27 外掛事件信箱實作

- 安裝同意畫面列出事件類型、雙語說明、重要程度和處理對象。接收端只接受執行中的工作程序所屬外掛已宣告的事件，並核對資料大小、結構與來源。已排隊的事件若修改宣告，信箱顯示失敗並保留原宣告。
- 每個外掛預設保留 20 則、每分鐘接收 10 則、每天派送 20 次。設定可在工作台調整。接收上限採滾動一分鐘，派送上限以 UTC 日計算，失敗嘗試也計入。重要事件保留至處理或忽略，積壓時在工作台顯示提醒。重要的自動工作先等擁有者確認。未確認結果的工作只由擁有者發起重試。
- 助理事件以原助理的 Gateway 設定建立對話。宿主指示與事件 JSON 分開傳送。Skill 與工作流程沿用助理現有授權，工作流程事件只可提供助理可用的執行參數。模型指示、Python 請求和程式修改請求須使用工作流程的固定值，事件內容可作為模型輸入或程式參數。外掛停用或更新會中止它正在執行的事件。Web 遷移使用 `028_plugin_events.sql`，一般排程整合透過 `dispatchAgentTask` 接手。
## 2026-11-27 Scheduled task execution and recurrence

- The Web work queue admits assistant occurrences with a unique task and scheduled time. An active or unresolved occurrence blocks overlap. After downtime the latest due occurrence within 24 hours is eligible for catch-up. History records skipped and expired occurrences. Resuming a paused schedule starts checking from the time the owner resumes it.
- Daily, weekly, monthly and once-only schedules use the selected time zone. At a daylight-saving fold OEP uses the earlier instant. At a gap it moves the requested time forward by the change in the clock. Hourly schedules use elapsed hours from the beginning of the selected start date or from the minute the schedule is saved. Start and end dates are inclusive in the selected zone.
- The assistant scope is checked on admission and before tools execute. The owner can approve selected file actions, specific writing Workflow definitions and settings, and individual tools on selected MCP servers. MCP has no trusted side-effect declaration in this broker, so every MCP tool is treated as potentially changing data or sending a message. An unapproved request goes to Jobs and the existing Review page, where the owner can allow that invocation once. Model-driven tool reviews remain subject to the existing turn and MCP time limits. Workflow checkpoints use the existing durable Workflow review.
- The reusable entry point is `AgentTaskRunner.runAgentTask({ assistantId, capabilities, workflow?, instruction?, input?, origin, approvedEffects }, execution?)` in `apps/adapter/src/runs/agent-task.ts`. A caller supplies an admitted origin, the approved effect IDs from its reviewed configuration, and optionally its durable dispatcher lease and review callback. Instruction input is untrusted event data. Workflow input binds declared parameters. The result includes the conversation ID, status, and available text or Workflow output. A Workflow checkpoint returns its Workflow run ID for continuation.
- Scheduled assistants use the Gateway. Workflow parameters must be reusable across occurrences. File, folder and upload grants issued for a single run expire under the existing Workflow rules, so those grants are unavailable in schedules.
- Web migration `029_scheduled_tasks.sql` stores assistant tasks and run links. It copies legacy BI schedules and their history from the channel database. The existing BI scheduler remains the source of live state and continues to dispatch those jobs. The upgrade reconciliation verifies the legacy copy against the original rows.

| AEP design | OEP reuse |
| --- | --- |
| `workflow_forms.py` and `workflow_run_form.py` | `renderWorkflowFields` renders schedule inputs from Workflow inspection |
| `workflow_settings.py` and `workflow_parameters.py` | Existing Workflow settings page and parameter binder |
| `checkpoints.py` and `WORKFLOW_CHECKPOINTS.md` | Existing Workflow continuation and Review surfaces opened from the occurrence |
## 2026-11-27 BI field evidence and working-copy deletion

- The evidence policy comes from the selected BI schema and domain pack. **Assessments** include `domain` (separate assignment), `stage`, `time_to_demand`, `our_fit`, `confidence`, `review_due`, and other fields declared `judgement` or `judgment`. These fields keep their schema types, options, aliases and ranges. An optional quote is used only when verified.
- **Syntheses** `body` and `summary` require a linked, verified passage. The synthesis can use different wording. **Sourced facts** include names, dates reported by the source, figures, and the other source fields declared in each schema. Facts must match the cited text or a supported schema normalization. The existing minimum-evidence setting still applies to the card.
- The owner can ask for a repair through BI's Gateway assistance. A proposal is checked against the cited conversion and needs owner acceptance. The actions to edit a value, link a source, mark a schema-approved assessment, or delete a card are available from the extraction findings.
- Confirmation names the selected working sources and cards. If the owner keeps a card, its existing citation excerpts stay available. OEP deletes saved raw files and conversions when no remaining run, card or review uses them. Each removed item records its ID, name, actor, time and batch. Working-copy changes require a fresh review. Earlier publications, their original attachments and their citation data stay intact.
- Capabilities accepts `.oepkb` for published knowledge. The BI builder drops the published BI folder creation and staging paths. It still reads maintained/draft repositories and schema folders for their separate authoring workflows.
- The published introduction belongs to the knowledge base. An owner can enter a rating or leave it blank to display the pass percentage from the publication's benchmark. The portable package carries the introduction and its benchmark score. A local owner edit takes precedence when the same package is imported again. Knowledge DB migrations 007 and 008 add the introduction and working-deletion records.
## 2026-11-27 Git 知識庫發布區網試行實作

- Scope: LAN pilot of docs/design/KB_GIT_PUBLISHING.md (D1–D7). No Cloudflare or other external exposure. The Share Platform catalog is a documented interface stub (`KnowledgeCatalogBinding` in `apps/adapter/src/knowledge-git/subscriber.ts`). Subscribers enter the repository location and the publisher's public key directly.
- Signing spike (Windows, Git for Windows 2.53): OEP creates OpenSSH `SSHSIG` Ed25519 signatures in Node and builds the annotated tag object itself (`git mktag`). Native `git verify-tag` with `gpg.format=ssh` accepts these tags and rejects them for another key. The private key stays in DPAPI protected storage and in memory. It is never written to a key file and does not need ssh-agent or ssh-keygen. Subscribers verify in Node against the pinned key, so readers do not depend on ssh-keygen. Result: no blocker, and integrity requirements are unchanged.
- When the commit happens: OEP creates the local Git commit when a reviewed edition is published locally. Before that point, card-level selection can still change the approved snapshot, so the exact edition does not exist yet. The poll loop also commits editions published by other paths, such as Telegram.
- Projection: built from the slim `.oepkb` edition with `exportedAt` set to the preparation time. This keeps the existing scrubbing, secret checks, cited-source closure and confidential refusal, and adds no originals. Cards, evidence, sources and relationships are each stored as one canonical-JSON-plus-LF file, named by the SHA-256 of their identity and sorted by ID. The manifest binds every file, the `.oepkb` bytes and the window policy. Every Git edition re-packages byte-for-byte as an `.oepkb`, and readers import it through the existing portable path. Any copy that reconstructs this way can be exported again as an offline file.
- Trust in the pilot: there is one publishing key per device, and readers pin it at subscribe time after an out-of-band fingerprint check. The repository ID and epoch are taken from the first verified release. Platform-signed key registries, rotation and server receipt validation remain with the Share Platform work.
- Activation: the knowledge database version 9 adds `git_editions`. A receipt per publication records the sequence, commit, tag, manifest digest, signed publish time and window policy. It is written in the same transaction as the import, the activation and the consent reset. The signed sequence orders activation, and older or replayed sequences are rejected. A skipped range is verified release by release back to the last verified commit.
- Consent (D7): every new edition starts with model use off. Auto-follow is stored per subscription as a list of assistants. A new edition is allowed automatically only if every active assistant with a read grant to that vault is in the list. This matters because the existing consent flag applies to the publication, not to a single assistant.
- Offline (D7): checks run every 2 minutes with jitter, on start and on demand. A failed check never extends the lease. After 7 days without a successful verification, the vault is marked inactive. The next verified check reactivates it.
- Window (D4): `retrieve` (Ask) and the BI query snapshot for assistants apply the edition's policy. Cards without a mapped, valid date, or with a future date, are excluded. Owner browsing and export still show the full edition. Local and file-imported knowledge bases are unchanged.
- Git process: absolute executable lookup (`OEP_GIT` or PATH entries without the current directory), no shell, and a fixed argument list with `--` before remote locations. An empty global config is used, with no system config, hooks, credential helper, prompts, proxy or redirects. Only https and local or UNC file transports are allowed. `fsckObjects` and `core.longpaths` are on. Credentials go only into the child environment as `GIT_CONFIG_*` and are redacted from diagnostics. Errors are reduced to fixed reason codes.
- Rejected alternatives:
  - `git tag -s` with `user.signingkey`, because it needs a private key file on disk or ssh-agent.
  - Storing subscription receipts only in the web database, because that cannot be atomic with knowledge activation.
  - A window filter for every knowledge base, because the design keeps existing local and file retrieval compatible.
  - Per-assistant consent rows, because that larger change belongs with the platform agreement model.
- Known limits:
  - No pack-size ceiling before fetch beyond Git defaults and the tree and blob limits.
  - Restore and withdraw commits are not implemented.
  - A conflict requires a new review, with no three-way merge.
  - Local folders and UNC paths are accepted as remotes for the LAN pilot, in addition to HTTPS without TLS pinning.

## 2026-11-27 Marketplace plugins and MCP servers (1.0.14, track 2)

- Decision: OEP publishes and installs plugins (`.oepplugin`) and MCP servers through the Share Platform, using the contract in [MARKETPLACE_PLUGIN_MCP_CONTRACT.md](design/MARKETPLACE_PLUGIN_MCP_CONTRACT.md). The current marketplace does not support these kinds yet; the client is verified against the synthetic HTTPS marketplace only.
- Feature detection: OEP asks `POST /v1/member/marketplace/features` after each catalog refresh and each publishing list. A 404 means "not supported". OEP then hides or disables plugin and MCP install and publish options with a plain-language note. Knowledge base, Skill and Workflow flows are unchanged.
- Plugin install reuses the local consent path unchanged. OEP selects the version, downloads it with the new member download route, checks size and SHA-256 against the catalog, and passes the bytes to `PluginRegistry.preview`. The person confirms in the same dialog as a local file, with a marketplace section (marketplace publisher, publisher named in the package, review status and date, SHA-256). Confirming calls `PluginRegistry.install` with the same token. Marketplace approval never installs anything by itself.
- Marketplace plugins are enabled after consent, exactly like local installs. Rejected: the 3F design's "Marketplace plugins start disabled", because this track must use the same consent semantics as a local install; the tech lead or owner can still decide otherwise (open question in the track report).
- Plugins are delivered by `assets/download`, not Bridge `sync`, because a 16 MiB package does not fit the sync envelope. Approval must publish the exact submitted bytes so the catalog digest equals the package digest that the consent binds to.
- MCP: only a descriptor (`oep.mcp/v1`) is published: program file name or URL, arguments, secret names, tools with effects, side effects, data scope. OEP never downloads executables. The installer picks a program already on the computer (same file name), and the server is created through the MCP settings validators, disabled and untrusted. Secrets are entered in the consent dialog and saved through the existing MCP credential action (Windows Credential Manager). OAuth remote servers and plain header values are not published in v1. Arguments with local paths are refused.
- Receipts for marketplace plugins and MCP servers live in the Share Platform state folder (`items.json`) and count only while the local plugin (same digest) or MCP server still exists. No web migration is needed, so `034_marketplace_items.sql` is not used.
- Both kinds use the knowledge-base publishing pattern: digest-bound preview, rights confirmation, journal and "result unknown" reconciliation, withdrawal, review states. Visibility is Private or Team; organization and public are not offered.
- A 400 or 422 answer from `assets/submit` or `assets/submit-package` is now a refusal, not "result unknown", so a rejected MCP descriptor does not lock its family in the journal.
- Rejected: publishing MCP executables (no signing or trust chain for binaries yet); a new web table for receipts (the plugin registry and MCP settings stay authoritative, and five tracks already compete for migration numbers).
## 2026-11-27 Browser operation and the sales orders report port (1.0.15 track 6)

- Profile home: the company-workflows mechanism from `t3/port-company-workflows` is already in main, so no merge was needed. The port adds two keys to a profile in `company-workflows.json`: `sales.browser` (the browser script) and `sales.report` (date range, rates, mapping workbook, output folder). The repository holds the generic definition `engineering/sap-sales-orders-report@1.0.0`, a documented schema in `docs/design/COMPANY_WORKFLOWS_LIVE_TEST.md` and a synthetic example profile. No Web migration was needed, so `035_browser_operate.sql` is unused.
- Capability: `oep/browser-operate@1.0.0` ports AEP's action vocabulary over the existing raw CDP client in `apps/launcher/src/edge-cdp.ts`. It is a company target, so only the fixed built-in definitions can use it. User-authored and SOP-generated Workflows cannot drive the browser.
- Browser: a dedicated persistent profile at `<data root>\browser-operate\profile`, separate from the throwaway search profile. Edge is launched per run, headless 1440×900 by default, and closed with `Browser.close` so cookies flush, then killed if it does not exit. Runs are serialized per OEP process. A profile locked by a leftover browser is asked to close once; otherwise the run fails with `browser_profile_in_use`.
- Origins: explicit `allowedOrigins` and `identityOrigins`, exact origins only. `*` is rejected, and plain HTTP is accepted only for loopback test sites. Origins are checked at action checkpoints, not on every redirect:
  - `open` must target an allowed origin.
  - Click, fill, read and reload need the committed main-frame page to be on an allowed origin.
  - While a navigation settles or a wait runs, an identity-provider origin is tolerated. If the deadline passes there, the code is `browser_sign_in_required`.
  - Any other origin fails at once, and the script must also end on an allowed origin.
  - Reason for not checking mid-flight: SSO chains bounce through federation and MFA hosts that are hard to predict. Blocking each redirect would make sign-in fail intermittently, as AEP saw with a strict list. The checkpoint rule still guarantees that OEP never clicks, types or reads on a page outside the lists.
  - Integrated Windows sign-in is allowed only for the listed hosts (`--auth-server-allowlist`).
- Page text: there is no `look` mode. Results contain only `read_table` rows, counts and a redacted final URL (origin, path and query with credential-like values replaced). Errors and run logs carry fixed reason codes and the action number. The page programs are fixed templates, and selectors, values and regex patterns arrive as JSON data. A `wait_for` regex runs inside the page, so its text never leaves the browser.
- Dialogs, popups, crashes: `Page.javascriptDialogOpening` dismisses the dialog and fails with `browser_dialog_opened`. A new page target or `Page.windowOpen` fails with `browser_popup_opened`. Downloads are denied. Invalid CSS reports `browser_selector_invalid`, not AEP's misleading `navigation_failed`.
- Timeouts: each action has `actionTimeoutSeconds` (default 30, 5–300), and each page of `read_table` gets its own action budget, as in AEP. The run budget for this Workflow is 600 seconds, AEP's `capability_timeout_seconds`, because 26 pages plus sign-in exceed the standard 90 seconds. The run's abort signal rejects pending CDP commands, and the browser is closed in `finally`, so a timeout really stops the browser work.
- Approval: the browser step has a new effect label, "Read an external website", shown in the Workflow review. Preview runs both steps. Installation approval needs a successful preview, like every Workflow. The report step is a write that only creates a new file (the Windows writer never replaces an existing name), so it needs no per-run checkpoint. Other company writes keep their checkpoint rule.
- Data retention: CRM rows pass from step 1 to step 2 through memory keyed by run ID, checked by a SHA-256 digest, and are released when the run ends. The run record keeps only counts, checks and, for a preview, the Owner × month summary. AEP kept `params.json` with the full export indefinitely.
- Transform: typed and tested in `sales-orders-report.ts` instead of an embedded script. Rules follow the Cursor study of AEP 1.0.9:
  - Owner names are normalized and may be reversed; the first mapping entry wins.
  - Net Value parsing uses separator heuristics.
  - Each line is converted with exact decimal arithmetic and rounded half up to the cent; totals sum the rounded lines.
  - Months come from three date formats.
  - The workbook has 8 sheets with AEP's names and columns, a bold `FFF2CC` centred header and widths of 10–45 from the first 100 rows and 30 columns.
- Agreed improvements:
  - All 14 checks are evaluated. Critical ones fail the run before anything is written: rows read, unique IDs, dates inside the range, mapping loaded, flags present, rounding, reconciliation, owner totals and workbook structure.
  - Rows with an unparsable date or amount are flagged 待確認 in `Enriched Detail` instead of silently leaving the summary.
  - Results and data are separate.
- Mapping workbook: read through the existing standard-library XLSX projection (`workers/office/xlsx_to_text.py`). Limit: 499 data rows and 50 columns, and formulas are refused (`sales-mapping-formula`).
- Unknown AEP details, chosen here and to be confirmed in the cell-by-cell comparison:
  - the exact `Mapping Method` wording
  - AEP's check IDs
  - zero versus blank for months without orders (OEP writes 0.00)
  - the exact width formula
  - Net Value edge cases such as `0.125 EUR`
- Rejected:
  - Embedding the 14 KB AEP script in an asset.
  - A Python step: the logic would stay untyped, and step values are limited to 96 KB.
  - Keeping one browser open for the life of OEP like AEP: a lingering signed-in browser, and harder timeouts.
  - `allowed_origins = ["*"]`.
  - Intercepting every request with the CDP Fetch domain.
  - Copying the C4C action sequence or element IDs into tests. The synthetic CRM uses different pages and labels.

## 2026-11-27 OEP 1.0.15 integration

- Starting from the 1.0.14 search hotfix and project settings at web 26, apply `027_plugin_intake.sql`, `028_plugin_events.sql`, `029_scheduled_tasks.sql` and `030_kb_git.sql` in that order. Knowledge 6 advances through introduction (7), BI working deletion (8) and Git edition receipts (9).
- BI Knowledge 1.6.5 includes intake rules and the builder cleanup. Published knowledge keeps the introduction and its Advanced controls alongside Git publishing. Git editions carry the introduction and benchmark score when present.
- The mailbox delegates to `AgentTaskRunner.runAgentTask`. The runner passes event JSON separately from instructions. Fixed workflow requests use event values only through permitted runtime inputs. The plugin's accepted event declaration scopes advance approval to the listed effect IDs. An additional operation waits for a one-time owner decision in the mailbox. Retention, rate and dispatch caps still apply.
- A restored publisher can create a new device key in Git publishing under Advanced. The action shows the fingerprint and asks subscribers to verify it before subscribing with the new key.

## 2026-11-27 UI terminology: 模型提供者 and 智能體 (owner decision, 1.0.15)

- Settings section `providers.title`:
  - zh-TW「LLM/Agent Provider」becomes「模型提供者」.
  - English「LLM / Agent Providers」becomes「LLM Provider」.
- Every zh-TW「助理」(Assistant) in the product UI becomes「智能體」. This covers:
  - Web i18n.
  - Server messages.
  - Telegram bot replies.
  - BI plugin UI.
  - Guides shown to users.
- English wording ("Assistant") stays unchanged.
- Code identifiers, API fields and stored data do not change.
- Applied after the 1.0.15 integration merges, to avoid conflicts with the six parallel tracks.

## 2026-11-27 Project dialog cleanup (owner decision, 1.0.15)

- The dialog for adding a project or assistant groups capabilities as:
  - Skills.
  - MCP servers (a group added to this dialog).
  - Knowledge bases.
  - RAG, shown as a disabled placeholder until 1.0.16.
- Removed controls:
  - The separate 「能力」 box.
  - Its 「產出 Excel 檔」 toggle. Agents may always produce Excel files. Writing into folders is still governed by the existing folder write targets and approvals.
  - The 「測試指令」 field. Its stored value is kept but unused, and no migration drops it.
- Git repository: a project can name a Git repository URL and branch. OEP either clones it into a chosen local folder, or binds an existing checkout and records its remote. Credentials go through existing secret storage only.
- Target machine: each project records a host. Today the only choice is 「這台電腦」 (this machine).
  - Behind it sits a `ProjectHost` interface: host ID, label, reachability, and where the orchestrator runs. Later this lets the main project and its orchestrator live on a chosen machine, and lets agents run integration tests across machines.
  - Remote hosts are not implemented yet.
- Applied after the 1.0.15 integration merges, together with the terminology change.

## 2026-11-27 Project repository and host implementation (1.0.15)

- Storage: Web migration `031_project_repo_host.sql` adds a separate `assistant_project_locations` table instead of new columns on `assistant_project_folders`. A new empty table follows the same upgrade allowlist, rollback and historical fixture path as migrations 027–030. A missing row means this computer with no recorded repository.
  - Rejected: new columns. Every fixture that rewinds the Web schema would also need `DROP COLUMN` steps.
- Git: project clones use their own runner (`ProjectGit`). It has an isolated, empty config, no hooks or credential helpers, HTTPS and SSH only, and `--` before the URL. It reuses the knowledge publishing pattern of passing the HTTPS credential only through the child environment.
  - SSH keeps the Windows profile, so it can use the account's keys and known hosts.
  - Existing checkouts are read with `git config --file` and are never entered.
  - Rejected: reusing `GitRunner` directly. It replaces HOME, which breaks SSH keys, and it allows local file remotes.
- Credentials go to the existing DPAPI storage, in a separate `project-git/credentials` folder. The reference is derived from the assistant ID. OEP deletes it when the location no longer references it.
- Excel output: `WebStore.workbookEnabled` always returns true. The `agent_workbook_settings` rows and the migration that seeds them stay for rollback. The settings API no longer accepts `workbookWrite`. Scheduled and plugin tasks still list `workbook` as an effect that needs approval. Folder writes still need a project write binding and owner apply.
- Test command: the API rejects `testCommand` and the view no longer returns it. A stored value is kept when the folder stays the same and is copied on handover, but nothing reads it. Coding Change already ran Python `unittest` discovery in its staged copy and never used the command, so no fallback was needed.
- Capability groups in the dialog: Skills, MCP (the existing per-assistant `mcpGrants`), Knowledge bases, a disabled RAG placeholder, then Workflows when any are approved. Workflows stayed, because removing them would silently drop an existing grant path.

## 2026-11-27 Rendered web page reading and its security model (1.0.15)

- Problem: in real chats, reading a search result failed while AEP worked.
  - The static reader sent no User-Agent or Accept-Language, so Wikipedia and AccuWeather answered 403. With a browser identity, AccuWeather still returns only a script shell.
  - Pages that fill in their data with JavaScript, such as the CWA Taipei forecast, returned about 110 characters.
  - The search tool read the top two results within 5 seconds, too short for anything slower than a plain fetch.
- Static read:
  - Sends the same reduced Edge User-Agent as browser search, without the `Headless` token. The Edge major version is read from the version folders beside `msedge.exe`.
  - Sends Accept-Language from the OS locale.
  - Accepts gzip, deflate (zlib and raw) and Brotli. The body is decoded with Node zlib with `maxOutputLength` set to the same 2 MB limit, so decompressed bytes count.
  - DNS pinning, redirect limit, type and text limits are unchanged.
  - With a browser fallback, the static read gets at most 8 s, or 60 % of the caller's budget, so the browser still has time.
- Browser fallback: used when the static read gets 202, 401, 403, 429 or 503, a challenge header (`cf-mitigated`, `x-amzn-waf-action`), a JavaScript or captcha notice, an HTML extract under 400 characters, or a stalled or reset connection. If the browser read fails or reads less, the static extract is returned.
- Original security model of the model's browser read (`apps/launcher/src/rendered-read.ts`). See the 2026-11-28 persistent Edge implementation for the current profile, network policy and hand-off.
  - Profile: each read launches headless Edge with a new temporary profile, deleted afterwards. Cookies, logins and storage from the user's own browser are never present. Nothing the site stores survives the read.
  - Network pinning: chose a per-read loopback proxy that checks every connection.
    - Edge gets `--proxy-server` pointing at the proxy, with `--proxy-bypass-list=<-loopback>` so loopback also goes through it.
    - The proxy resolves each host itself, requires all DNS answers to be public with the existing `publicAddress` check, pins the host to one checked answer for the rest of the read, and connects to that address. HTTPS is tunnelled end to end, so the site still sees Edge's own TLS.
    - Edge's resolver maps every name to NOTFOUND (`--host-resolver-rules`) as a backstop.
    - Rejected: `--host-resolver-rules` pins alone. Pages load subresources from hosts that are not known before launch.
    - Rejected: CDP checks with Edge resolving names afterwards. DNS rebinding could change the answer between the check and Edge's own lookup.
  - Request checks: CDP Fetch intercepts every page request first and denies:
    - Schemes other than HTTP(S), and URLs with credentials.
    - IP literals that are not public, and names that fail `publicHostname`.
    - Images, media, fonts, beacons and other resource types that add no text. Service worker scripts.
    - More than 400 requests, or more than 8 main-frame documents.
  - Denied effects:
    - Downloads: download behavior is denied, and an attachment or non-page document response is answered with 204, so the page stays as it is.
    - Popups: `--block-new-web-contents`, `window.open` returns null, and any new page or worker target is closed.
    - Dialogs are dismissed, file choosers intercepted, permission prompts denied.
    - WebRTC is removed before page scripts run, and non-proxied UDP is disabled.
  - Time: a hard budget of 15 s per browser read, capped by the caller's remaining budget, and at most two browser reads at a time.
  - The proxy carries at most 32 MB per read. The rendered text keeps the 12,000-character limit.
  - Authorization and audit: the turn's web authorization runs before Edge starts, for each main-frame navigation, at least every 250 ms while subresources load, and after extraction. Losing web access stops the read. Each browser read is recorded as its own `read` entry in the web lookup audit, so it needs no migration.
  - Rendered text is untrusted tool data, returned like a static extract.
- Extraction: the page's visible text (`document.body.innerText`) is used, because it follows the page layout and leaves out what CSS hides. When it exceeds the text limit, the existing HTML-to-Markdown worker runs on the rendered DOM to drop navigation. Image attachment markers from the worker are reduced to their alternative text in both paths.
- Search auto-read: the top two results are read in parallel within a 14 s budget, inside the 80 s tool limit. A result that still fails carries `readIssue`: `blocked`, `timeout`, `empty`, `unsupported` or `unavailable`. The guidance asks the model to read other results before it reports a limitation.
- Known limit: the shared HTML-to-Markdown worker keeps Wikipedia's language list, about 3,000 characters, at the top of the extract. The 4,000-character search extract therefore holds little article text. `oep_web_read` returns the full 12,000 characters. Fixing the shared extractor is left for a separate change, because BI ingestion uses it too.

## 2026-11-27 Project creation without a dedicated-agent name (owner decision, 1.0.15)

- Creating a project no longer requires a name for its dedicated agent (專職智能體).
- When the name is left blank, OEP fills it from the project:
  - It uses the repo name or folder name, as「<名稱> 智能體」/「<name> Assistant」.
  - It adds a numeric suffix when the name collides with an existing one.
  - It falls back to「專案智能體」/「Project Assistant」when no name can be derived.
- The name stays editable later.
- Why: the owner considers a mandatory name an unnecessary barrier when creating a project.

## 2026-11-27 Link reader panel has no site restriction (owner decision, 1.0.15)

- When the owner clicks a link and it opens in the right-hand reader panel, OEP reads that page with no site allowlist. Public sites, company intranet sites and the BI-approved list are all treated the same. OEP refuses non-web schemes such as `file:`, `javascript:` and `data:`, and URLs with embedded credentials.
- The owner's reasoning: data classification is enforced by a separate system, and OEP must not add its own blocking here. Repeated restrictions in this path made links fail.
- The panel uses the general web reader with `ownerInitiated: true` and the system resolver. It reads statically first, then falls back to OEP's dedicated Edge. It shows the Markdown extract and offers to open the link in the default browser. Page scripts run in Edge.
- This decision does not change the model's own `oep_web_read` and `oep_web_search` auto-reads, which still use the public-address rule. Change that only on an explicit owner decision.

## 2026-11-27 Dedicated persistent Edge for web reading, with hand-off to the owner (owner decision, 1.0.15)

- OEP reads web pages in stages:
  1. It tries a static read with a regular Edge User-Agent.
  2. If that read is refused, or the page needs JavaScript, it falls back to rendering in OEP's own **persistent** Edge profile, kept under the OEP data root.
- The rendered read runs a real Edge with a normal window size, kept hidden. It keeps cookies, site consent and any sign-ins the owner makes there. It is separate from the owner's personal Edge profile.
- When a page shows a CAPTCHA, a "verify you are human" check or a sign-in wall, OEP shows that Edge window. The owner handles it once, then reading continues. These checks are never bypassed automatically.
- The same mechanism serves:
  - the reader panel for clicked links, which has no site restriction (see the earlier entry);
  - the model's web-read and auto-read after search.
- Rejected:
  - A disposable profile per read: strict sites still refuse a first-time visitor.
  - Borrowing the owner's personal Edge profile: it exposes all personal sign-ins, and the profile lock conflicts while the owner has Edge open.

## 2026-11-27 Restore agent-browser and searxng-search as default Skills (owner correction, 1.0.15)

- The owner's original default-Skill list included both `agent-browser` and `searxng-search`. Neither has shipped:
  - The tech lead removed `searxng-search` to keep the list at 20, assuming that agent-browser covers web search. That was not the owner's decision.
  - `agent-browser` was never delivered.
- Both ship in 1.0.15 as default Skills, backed by OEP tools.
  - `agent-browser` is backed by OEP's dedicated persistent Edge (see the decision above).
    - Agents may open pages, read rendered content, click, fill fields, scroll and take page snapshots, with no site allowlist.
    - Sign-in walls and CAPTCHAs hand the window to the owner.
    - Actions that submit data to external sites (form submit, purchase, post) follow the existing approval model for external write effects.
  - `searxng-search` is backed by a new search source, **SearXNG**, under Settings → 模型提供者 → Search.
    - The owner enters a SearXNG base URL; OEP uses its JSON API.
    - When no SearXNG source is configured, the Skill falls back to OEP's existing search (Gateway search, otherwise Bing through Edge).
- The default Skill list grows beyond 20 instead of dropping another Skill.

## 2026-11-27 web-test default Skill and SearXNG without Docker (owner input)

- `web-test` also becomes a default Skill. Workflow authoring needs it, for example to verify browser steps such as the Sales OI C4C read.
  - It is backed by OEP's dedicated Edge: open a page, act, assert visible text or elements, and capture a screenshot as evidence.
- SearXNG must work for the whole company, and most company PCs cannot install Docker. Plan:
  - Preferred: one shared SearXNG server on the company network, run by IT or the Gateway admin. Every OEP points at its URL, and nothing is installed on individual PCs.
  - Fallback, pending a spike: OEP runs SearXNG itself as a local background process using its bundled Python, with no Docker.
    - SearXNG is AGPL-3.0. Running it unmodified as a separate process is acceptable. Ship its license and source reference, and confirm with the owner before bundling.
    - Windows is not an officially supported SearXNG platform, so the spike must prove that it starts and searches reliably on Windows.
  - Until either option exists, `searxng-search` uses OEP's existing search.
- 2026-11-27 update: the owner confirmed that a shared company server (option A) is not possible. OEP will bundle and run SearXNG locally (option B), subject to the Windows spike result. Running AGPL-3.0 SearXNG unmodified as a separate local process is accepted. OEP ships its license and a source reference.

## 2026-11-28 Standalone desktop application with Electron (owner decision)

- After the items requested on 2026-11-27 are complete, OEP is packaged as a standalone Windows desktop application. Those items are:
  - 1.0.15
  - web reading through a dedicated Edge
  - the link reader panel
  - the agent-browser, web-test and searxng-search Skills
  - local SearXNG
- Shell: **Electron**, chosen by the owner over WebView2. Reasons:
  - The browser engine version is pinned and verified by us, independent of company PC settings.
  - A later macOS version is easier.
- Accepted cost: the package grows to roughly 880 MB per version.
- Architecture follows the packaging assessment (`docs/reviews/ELECTRON_PACKAGING_ASSESSMENT.md`, branch commit 4199919): a thin Electron shell.
  - The existing Node service, Python, OpenCode and local SearXNG run as separate supervised processes.
  - Security settings and behaviour: `contextIsolation`, `sandbox`, no `nodeIntegration`, single-instance lock, system tray for "keep running / stop and exit", and external links handed to the default browser.
  - Install, upgrade, rollback and uninstall keep the existing maintenance scripts.
  - Authenticode signing is required for company deployment.

## 2026-11-28 SearXNG ships as a fallback search source (owner decision, 1.0.15)

- Spike result (`docs/reviews/SEARXNG_WINDOWS_SPIKE.md`, branch commit 2e5fd1b):
  - SearXNG runs on Windows with OEP's bundled Python 3.12.10. It needs no Docker, no admin rights and no compiler.
  - Startup takes about 1–6 s and it uses about 70–80 MB of memory.
  - It needs a 6-line shim to replace a Unix-only module.
  - Only Bing is a dependable engine. Google refuses, DuckDuckGo shows a CAPTCHA, and Brave rate-limits.
- Decision:
  - Bundle SearXNG (about +95 MB) as a **fallback** source behind the `searxng-search` Skill.
  - Primary search stays Bing through Edge, plus dedicated-Edge page reading.
  - SearXNG is used only when primary search fails, or when the Skill is invoked explicitly.
  - Follow the spike's design: on-demand start, 127.0.0.1 on a random port, a per-user secret, a parent-PID watchdog, engine settings rebuilt from OEP's template, and a pinned version updated with OEP releases.
  - Ship the AGPL-3.0 license and the exact source including the shim, and add curl_cffi's bundled-library notices to the third-party notices.

## 2026-11-28 Mixed Chinese and English UI text is acceptable (owner decision)

- The owner accepts zh-TW screens that mix in English words, such as product names and technical terms.
- The locale check (`tests/e2e/gui-locales.ts`) should only flag untranslated whole English sentences or phrases, not individual English words.
- Until that check is relaxed, add new product names to its allowlist.
- The relaxation happens after 1.0.15, so that the final gate run in progress is not disturbed.

## 2026-11-28 Dedicated persistent Edge implementation (1.0.15 Part B)

- Code: `apps/launcher/src/web-edge.ts` (browser, lock, proxy, hand-off), `rendered-read.ts` (reads in tabs of that browser). Tests: `tests/e2e/web-edge.test.ts`, `npm run test:e2e:web-edge`.
- Profile: one OEP-owned profile at `<data root>\web-edge\profile`.
  - It is separate from the throwaway search profile and from `<data root>\browser-operate\profile`.
  - Reason: the browser-operate profile holds the owner's company sign-in for the fixed company Workflows. Agent browsing has no site allowlist, so it must never reach those cookies. browser-operate also launches its own Edge per run, and two Edge processes cannot share one profile.
- Window: Edge runs headless (`--headless=new`). Each tab gets a 1440×900 viewport on a 1920×1080 screen through `Emulation.setDeviceMetricsOverride`. The User-Agent has no `Headless` token, and `--disable-blink-features=AutomationControlled` keeps `navigator.webdriver` false.
  - Rejected: an off-screen headed window. Measured on the company test PC, Windows clamped the window to the small display (viewport 1028×523 instead of 1440×900). A page in a window outside every monitor was also reported as hidden, the window showed a taskbar button, and new tabs risk taking focus.
- Hand-off: when a page shows a CAPTCHA, a "verify you are human" check or a sign-in wall:
  1. The read fails with `web-read-handoff`. The tool result carries the zh-TW and en message for the owner, plus the kind and the URL (origin and path only, never query values).
  2. As soon as no other read holds the browser, OEP closes the headless Edge with `Browser.close` so cookies flush, then reopens the same profile as a visible window at (60, 40) on that page.
  3. The hand-off ends when the page has been free of the check for two probes one second apart, when the owner presses Continue (`POST /api/web/browser-handoff` with `{"action":"continue"}`), or after 10 minutes. The visible window then closes with `Browser.close`, and the next read starts headless with the owner's cookies.
  - While a hand-off is open, browser reads fail at once with `web-read-handoff-pending`. Static reads still work. `GET /api/web/browser-handoff` returns the current hand-off for the GUI and the link reader panel.
  - In the visible window the owner's page loads in full (images and frames) and may open a sign-in popup. Its requests still pass the network policy of the read that found the check. Downloads stay denied.
  - Detection runs on the visible page only: CAPTCHA frames and widgets (reCAPTCHA, hCaptcha, Turnstile, Arkose, GeeTest, DataDome), human-check wording in the title or on a short page, a challenge title such as "Just a moment", or a visible password field on a short page. OEP never solves or bypasses these checks.
- Lock: up to two model-initiated (public) reads may share the browser, each in its own tab. Owner-initiated reads and the hand-off take it alone.
  - Reason: search auto-read reads the top two results in parallel within 14 s. Strict one-at-a-time access would time out the second read.
- Network policy, as policy periods on the browser's loopback proxy:
  - Model-initiated work (`oep_web_read`, search auto-read, agent-browser, web-test) keeps the public-address rule: CDP Fetch denies non-public names and IP literals, and the proxy resolves every host itself and requires public answers.
  - Owner-initiated reads (`ownerInitiated: true` in `ReadOptions` and `RenderedReadOptions`) may reach any HTTP(S) host, but only hosts their own tab requested. The tab's Fetch handler grants each host to the proxy before the request leaves, so a model tab that is open at the same time cannot borrow the permission.
  - The static read for an owner read uses the operating system's resolver, and accepts intranet names and private addresses. If it fails for a reason other than type or size, for example a company certificate that only Edge trusts, Edge reads the page.
  - Every period change closes all proxy connections, so no tunnel is reused across policies. Between periods the proxy refuses everything, including Edge's own background requests.
- Caps kept: 15 s per browser read, 32 MB through the proxy per policy period, the 2 MB static limit and text limits of 12,000 characters for model reads and 48,000 for the reader panel. The request and document limits and the resource-type filter still apply to model reads.
- Lifecycle:
  - Edge starts on first use and stops after 5 idle minutes. It closes with `Browser.close`, with a `taskkill /T` fallback after 3 s.
  - A crash, detected when the CDP socket closes, clears the instance, and the next use relaunches Edge.
  - The runtime stop closes Edge.
  - `--disable-breakpad` and `--disable-crash-reporter` prevent lingering crashpad processes. The tests count Edge processes by profile path and require zero after each test.
- Rejected: one fresh disposable profile per read (the previous design); borrowing the owner's Edge profile; strict serialization.

## 2026-11-28 agent-browser and web-test tools (1.0.15 Part B)

- Code: `apps/launcher/src/agent-browser.ts`, `apps/adapter/src/opencode/browser-tools.ts`. Tests: `tests/e2e/agent-browser.test.ts`.
- `oep_browser` covers open, read, snapshot, click, fill, scroll, press, screenshot, submit and close.
  - Each conversation keeps one tab in the dedicated Edge.
  - The snapshot is the visible text plus an outline built from the accessibility tree. Each entry has a ref (`e<backendNodeId>`).
  - Targets are a ref, a visible label with an optional kind, or a CSS selector, all passed as JSON data.
  - Clicks are native mouse events at a hit-tested point, as in `oep/browser-operate`.
  - Screenshots are PNG files under `<data root>\web-edge\evidence\<date>\`, removed after 14 days.
- `oep_web_test` opens a fresh tab, runs up to 30 steps and up to 30 checks, and returns `pass` or `fail` with each step, each check and screenshot evidence. The limit is 60 s per test and 15 s per step.
- Availability: both tools need their enabled Skill (`agent-browser`, `web-test`) and the assistant's Read web pages setting. Like the other web tools, they are not available in scheduled or plugin tasks. They reach public addresses only, with no site allowlist.
- External write approval: a click or Enter is refused on a control that would send data to a site. That covers a submit control of a POST form, or a label such as buy, post, send, confirm, delete or their Chinese equivalents. The `submit` action needs approval:
  - Interactive chat had no per-invocation approval for external writes. Install consent covers custom MCP tools, and only unattended tasks use the Review page.
  - Chosen: a one-time code of 6 characters, valid for 10 minutes. It is bound to the conversation, the site origin and the control label.
   - The owner sends "確認送出 CODE" or "Confirm submit CODE" in chat. Page text and the model cannot write owner messages, and the message that started the current turn was written before the code existed. Delegated turns never approve.
  - A web-test approval covers the submit steps on that test's own site.
  - GET forms, such as search boxes, need no approval.
  - Residual risk: a compromised model could misdescribe what the owner approves. The code still limits the approval to one control on one site.
- Between actions the agent's tab may not load anything: its request authorization throws until the next action.
- `oep/browser-operate` is unchanged and stays limited to the fixed company Workflows. The page helpers were written separately, after its design.
- Rejected:
  - Free submits.
  - The Review page for interactive submits: it needs new chat UI, and the owner is already present in the conversation.
  - Approval through the model's own confirmation.

## 2026-11-28 Bundled SearXNG fallback search source (1.0.15 Part B)

- Code: `apps/launcher/src/searxng.ts`, `workers/searxng/` (launcher, 6-line `pwd` shim, settings template), `scripts/release/bundled.mjs` (`bundleSearxng`), `apps/adapter/src/opencode/web-search.ts`. Tests: `tests/e2e/searxng.test.ts` (real launcher with a synthetic `searx.webapp`), `tests/contract/searxng-fallback.test.ts`, `tests/contract/searxng-bundle.test.ts`.
- Pin: SearXNG `b5605b8f2fa2591108ab8e3f4fc16e88f7d66fe4` (2026-11-26), the commit the spike verified. Its GitHub source archive is pinned by SHA-256, and the 36 cp312 win_amd64 or pure wheels from its `requirements.txt` are pinned with PyPI SHA-256 in `config/runtime.pin.json`.
  - The bundler keeps only `searx/`, `LICENSE` and `requirements.txt`, so the Windows-invalid file name under `utils/` never appears.
- Layout: `vendor/searxng/` holds `searx/`, a frozen version file (no git at startup), `launcher.py`, `shim/pwd.py`, `SOURCE.md` and a private `site-packages/`.
  - Wheels do not go into `vendor/python/Lib/site-packages`, so OEP's own Python workers keep their environment.
  - The release scan treats `vendor/searxng/` as pinned upstream like `vendor/python/`: its generic hits are private-address and hostname examples, and the credential checks still apply.
- Runtime:
  - Started on demand with `vendor\python\python.exe -I -X pycache_prefix=<data>\searxng\pycache vendor\searxng\launcher.py`, hidden, bound to 127.0.0.1 on a free random port.
  - A per-user random 32-byte secret is kept in `<data root>\searxng\secret` and passed as `SEARXNG_SECRET`, never written to settings.
  - Settings are regenerated from `workers/searxng/settings.yml` on every start: Bing, Wikipedia and Wikidata, limiter and Valkey off, JSON format. Each query passes a language (zh-TW for Chinese, ja, ko, otherwise the OS locale or en).
  - The parent-PID watchdog uses `OpenProcess(SYNCHRONIZE)`, not stdin. The health check polls `/healthz` for up to 20 s. A hard stop on exit, an idle stop after 10 minutes, a restart when the process has died, and no new start attempt for 30 s after a failed start.
- Wikipedia User-Agent contact: the generic string "OEP local search", with no company or personal data. Wikimedia's policy expects a real contact, so an operator can set `OEP_SEARXNG_CONTACT`. Nothing sets it by default.
- Search behaviour:
  - When the primary search (Gateway, or Bing or DuckDuckGo through Edge) fails or returns nothing, OEP tries SearXNG once and reports `searchFallback` with `to: "searxng"` and the reason (`challenge`, `no-results` and so on). Without Edge and a Gateway search tool, SearXNG serves alone.
  - `oep_searxng_search` backs the `searxng-search` Skill. It uses SearXNG, or OEP's other search when SearXNG is off, missing or empty, and reports that in `searchFallback`.
- Setting: Settings → 模型提供者 → Search → 「SearXNG（本機備援）」, on by default when the build includes SearXNG. It shows the health status and has a check button (`POST /api/settings/model/search/searxng-test`). The choice is stored as a settings audit marker, so no Web migration is needed.
- Licenses:
  - The SearXNG component (AGPL-3.0-or-later) passes the release policy only through its reviewed entry in `config/license-allowlist.json`. It ships the AGPL text, and `SOURCE.md` gives the exact archive, the SHA-256 and the full text of OEP's launcher, shim and version file.
  - Every wheel's license files are reproduced. certifi is MPL-2.0.
  - `scripts/release/licenses/curl-cffi-bundled.license` reproduces the upstream notices of the libraries in curl_cffi's DLL: curl 8.23.0, curl-impersonate 2.3.1, BoringSSL, zlib 1.3.1, brotli 1.2.1, zstd 1.5.7, c-ares 1.34.9, nghttp2 1.63.0, ngtcp2 1.20.0 and nghttp3 1.15.0.
  - MIT-0, curl, OpenSSL and Zlib were added to the permissive license categories.
  - Legal review is still required before company-wide distribution.
- Measured on this PC with the real build: start to healthy in 1.1 s; both test queries returned 10 Bing results; Wikidata did not respond (as in the spike).
- Rejected:
  - A git checkout, which fails on Windows.
  - Wheels in OEP's own `site-packages`.
  - A stdin watchdog.
  - Writing the secret into settings.
  - Hard-coding a company contact.

## 2026-11-28 Default Skills by version (1.0.15 Part B)

- `agent-browser`, `web-test` and `searxng-search` are default Skills, enabled for the main assistant. Their descriptions are in zh-TW and en. The default list now has 13 bundled entries and may exceed 20 together with company Skills.
- `defaults.json` entries carry `since`: 1 for the original set, 2 for the browsing Skills. `CapabilityLibrary.seed()` installs each version once (`capability_defaults` markers `skills-v1`, `skills-v2`).
  - An upgraded data folder therefore receives the new Skills, while a default Skill the owner removed stays removed.
  - Rejected: re-seeding every default on every start, which would restore removed Skills.

## 2026-11-28 Desktop application design (Electron thin shell, 1.0.16 track)

Implements the owner decision "Standalone desktop application with Electron" (recorded on main) and the assessment in `docs/reviews/ELECTRON_PACKAGING_ASSESSMENT.md`.

- Process layout:
  - `OEP.exe` is the official Electron 45.5.0 runtime (Node 24.22.3), renamed, with the OEP icon and version resources. Its main process (`apps/desktop/src/main.ts`, bundled to `resources/app/main.cjs`) owns the window, tray and single-instance lock.
  - The existing service (`apps/launcher/src/web.ts --desktop`) runs as a separate process: `child_process.fork` of `OEP.exe` with `ELECTRON_RUN_AS_NODE=1`. Everything below it (adapter, Windows Job, OpenCode, Python, workers) is unchanged.
  - The pairing URL travels only over the inherited IPC pipe (`apps/launcher/src/desktop-channel.ts`): `ready`, `reopen`, `busy`, `failed`, `pair` from the service; `stop` and `pair` from the shell. A closed pipe stops the service, so a crashed shell cannot leave it running.
  - Rejected: `utilityProcess`. Its children would see `process.execPath` as the GUI executable without the run-as-Node flag, and the existing code spawns `process.execPath` in several places.
  - Node children built with a hand-made environment (`job-object.ts`, `receipt.ts`) now add `ELECTRON_RUN_AS_NODE` through `nodeChildEnvironment()`; otherwise they would open another desktop window.
- No separate Node: verified on Electron's Node that `.ts` type stripping, `node:sqlite` with FTS5, `--use-system-ca` and the slim packages work. The service keeps running TypeScript source, so dynamic imports, workers and relative asset paths are untouched.
  - Rejected: compiling the whole service to JS. It would move `import.meta.url`-relative assets and worker paths and give no size gain worth the risk (the sources are 4.5 MB).
- Slim `node_modules`: each production package is replaced by one esbuild bundle of exactly the names OEP imports (`node_modules/<pkg>/oep-bundle.mjs`, `package.json` `exports`). License files stay; packages that are only dependencies keep only their license. 79 MB of runtime packages become about 0.3 MB (PDF.js assets stay as served files). A dynamic `import()`/`require()` of a package fails the build so the bundle cannot silently miss code.
- Fuses: `RunAsNode` on (needed for the service), `EnableNodeOptionsEnvironmentVariable` off, `EnableNodeCliInspectArguments` off, cookie encryption on, file-protocol extras off. In run-as-Node mode `OEP.exe` is equivalent to the `node.exe` it replaces (it accepts `-e` and `--inspect`), so local exposure is unchanged.
- Window security: sandboxed, context-isolated renderer, no preload, no `nodeIntegration`, no `<webview>`, in-memory session partition `oep`. Top-level navigation, redirects and frames are limited to the origin the service reported; external `http(s)` links and `window.open` go to the default browser (no credentials, never a loopback address); same-origin pop-ups open another sandboxed window. Permissions: audio-only media for the OEP main frame and clipboard write; everything else is denied. DevTools and the remote debugging port are off unless `OEP_DESKTOP_E2E=1` (test only).
  - Electron reports the requesting origin with a trailing slash; origin checks parse URLs instead of comparing strings (found by the e2e).
  - A page calling `window.close()` destroys the window without a preventable `close` event. The shell rebuilds and re-pairs the window on the next open instead of trusting the window to survive.
- Lifecycle: closing the window hides it and shows a one-time notice; the tray offers 「開啟 OEP」 and 「停止服務並結束」 (English "Open OEP" / "Stop and quit"). A stop from the web page, from maintenance or from the tray stops the service first and then exits. `--background` (logon task) starts hidden. Electron's single-instance lock and the service's named pipe are both per data root; a desktop launch while the browser flavor runs reports "busy" and lets the browser flavor reopen its tab.
- Chromium profile lives in `<data root>.desktop` (for the default data root `%LOCALAPPDATA%\OEP.desktop`), outside the data root, so backups, restores and rollback never see locked browser files. `Uninstall-OEP.ps1 -All` or `-RemoveData` removes it.
- Packaging: `build-release.mjs --desktop` = the bundled flavor without `vendor/node`, plus Electron and slim packages. Anything another track adds under `vendor/` through `bundleRuntimes` is included unchanged. Only en-US, zh-TW and zh-CN Chromium locales are kept (saves about 46 MB).
- Installer: NSIS 3.11 (pinned SHA-256, solid LZMA) wrapping the verified release tree. It runs `Install-OEPDesktop.ps1`, which calls the existing `Install-OEP.ps1` (first install) or `Upgrade-OEP.ps1` (existing install, needs PowerShell 7). No second installation lifecycle: versions, `current.json`, backups, migration and rollback stay with the maintenance scripts. `setup.exe /EXTRACT=<folder>` lets the build check every installer file against the release manifest.
  - Rejected: electron-builder's NSIS target. It installs into its own folder with its own uninstaller and upgrade logic, which would fight the versioned install and rollback design.
- Maintenance scripts: `OEP.exe` counts as the Node runtime of a desktop install. Because it is a GUI-subsystem program, PowerShell's call operator neither waits for nor captures it, so `Invoke-NodeOEP` runs it through redirected pipes for prerequisites, migrations and snapshots. Shortcuts and the logon task point to `OEP.exe "--data-root=<data>"` (`--background` for logon). Desktop installs also get a Windows Settings > Apps entry whose Uninstall runs `Uninstall-OEP.ps1 -All`. Upgrade waits for the desktop window to close after its service stops.
- Signing: `OEP_SIGN_COMMAND` (a command line with `{file}`) signs `OEP.exe` before the manifest records hashes, and signs `setup.exe` last. Unset, builds are unsigned and reproducible. Unsigned `setup.exe` downloaded from a browser triggers SmartScreen ("Windows protected your PC" → More info → Run anyway) until the file is signed and has reputation; files installed from the ZIP have the download mark removed after manifest verification, so the installed `OEP.exe` starts from its shortcut without a prompt.
- Microphone: the shell permits audio capture on the OEP origin. The workbench uses the Gateway for desktop dictation as recorded below.
- New build tools (all dev-only, MIT unless noted, listed under "Build tools" in the release `THIRD_PARTY_LICENSES.md`): esbuild 0.28.2, resedit 3.1.0 with pe-library, @electron/fuses 2.1.3, NSIS 3.11 (zlib; LZMA module CPL-1.0; its stub ships inside `setup.exe`). Shipped additions: Electron (MIT), Chromium (BSD-3-Clause plus the notices in `LICENSES.chromium.html`), FFmpeg (LGPL-2.1-or-later). The `electron` npm package is not a dependency; `apps/desktop/src/electron.d.ts` declares the API subset used, and the build downloads the pinned official ZIP and checks it against Electron's `SHASUMS256.txt`.

## 2026-11-28 Gateway dictation in desktop and browser mode

- This replaces the temporary 1.0.16 decision to hide desktop dictation. Settings → 輸入 saves the speech source, model, and language in the workbench profile. OEP lists aliases whose Gateway metadata reports `audio_transcription` and accepts a model name directly, with `speech-to-text` as the fallback alias. The test sends generated silence through the transcription route.
- A working Gateway model is the default. Browser mode otherwise uses browser speech recognition where supported, subject to the microphone preference. Desktop mode shows a setup note while no Gateway model is ready.
- OEP records WebM/Opus in memory and inserts the transcript at the composer cursor. Gateway dictation follows the interface language by default and can use automatic language detection. The recording limit is 120 seconds and 4 MiB, with bounded upload and Gateway request time.
- The paired, CSRF-protected `POST /api/voice/transcribe` route forwards multipart audio to the Gateway's `/v1/audio/transcriptions` using the same server-side connection and credentials as other Gateway model calls. OEP retains only the recording duration, model alias, and outcome in its voice audit.
- The company-operated Gateway is allowed for confidential conversations under the existing model policy. Browser speech recognition checks the same conversation classification as the web tools before it starts. Electron continues to grant audio capture only to the OEP origin.

## 2026-11-28 Desktop app integrated into 1.0.15 main (1.0.16)

- Merge: `t3/build-oep-electron-desktop` (03c3444) merged into main with `--no-ff`. Conflicts were resolved by keeping both sides:
  - `bundleRuntimes(files, pin, wheels, download, read, { node })` keeps main's `read` argument for SearXNG and the desktop option that leaves out `vendor/node`. The desktop flavor therefore carries `vendor/searxng` exactly as the bundled browser flavor does.
  - The release secret scan treats `vendor/searxng/` and the Electron runtime files as pinned upstream files. In those files only credential and private-key hits block a build, as for the other pinned runtimes.
  - Same-user pairing (`Get-OEPPairUrl.ps1`) works in the desktop flavor: `requestedReopen(root, pairURL)` writes the pairing URL for a request with an output file, and an empty request reopens the desktop window.
- The packaged end-to-end test checks the 1.0.15 additions from the package itself:
  - the default `agent-browser`, `web-test` and `searxng-search` Skills are seeded;
  - the SearXNG test starts the bundled SearXNG from `vendor/python` and `vendor/searxng` (state `running`);
  - the link reader reads a script-rendered page through the dedicated Edge, whose profile is under `<data root>\web-edge`;
  - no Python or Edge process is left after a stop.
- 「尚未連線」 after the synthetic upgrade, root cause:
  - `GET /api/agents` threw a `TypeError` and answered 503. The upgrade fixture (`tests/fixtures/upgrade/phase3b.ts`) stored a local MCP server without a `name`. `runtime.redact(server.name)` failed on `undefined`, and the workbench start stopped at 「尚未連線」.
  - It failed every time on that data, in the desktop window (3 of 3 launches) and in browser mode (same 503). The earlier "2 of 4" came from the old test check, which waited only for model names. Those render before the assistants request fails, so the test sometimes stopped the app before the banner appeared.
  - OEP has required `name` for local MCP servers since it first supported them (5b63531), so real data cannot contain such a row. The fix completes the fixture's MCP definition. The upgrade e2e now requires a finished start: the stop button is enabled, `/api/agents` returns 200, and a new conversation shows 「已連線」.
  - The fixture's seeded sessions have no OpenCode sessions behind them. Opening one shows 「重新連線中」 with a 404 in both modes. This is expected for that synthetic data, so the test checks the connection on a new conversation instead.
  - Not changed: the agents API still fails as a whole on a malformed MCP row. Hardening it would mean changing shared code for data no supported version writes.
  - Rejected: a retry in the workbench start. It would hide a deterministic server error.
- Test-only hooks in the packaged e2e, active only with `OEP_DESKTOP_E2E=1`, like the existing DevTools port:
  - The shell runs a tray menu item's own click handler when the test writes `open` or `stop` to `<profile>\e2e-tray.request`. A test cannot click the Windows notification area.
  - Plugin installs click the real 「從檔案安裝」 and 「從檔案更新」 buttons. DevTools file chooser interception supplies the file in place of the native dialog. The native dialog itself still needs a person on a real PC.
- Windows path length: long paths are off on standard Windows. In the packaged SearXNG, `curl_cffi.libs/libcurl-impersonate-….dll` is 100 characters below the version folder. With a version folder longer than about 155 characters, the DLL does not load ("檔名或副檔名太長"), and SearXNG exits at start (`searxng-exited`).
  - The default version folder `%LOCALAPPDATA%\Programs\OEP\<version>\` is about 50–60 characters, so real installs keep more than 90 characters of headroom.
  - Deeply nested test folders can cross the limit. That is why the e2e failed only with long test folder names. Keep test data roots short.

## 2026-11-28 Desktop package leaves out dxcompiler.dll

- Electron's `dxcompiler.dll` (25.8 MB) is the DirectX shader compiler for WebGPU on Direct3D 12.
- Measured on the packaged app (Electron 45.5.0) with and without it, on this PC:
  - Chromium's GPU feature status is identical: GPU compositing, rasterization, 2D canvas, WebGL/WebGL2 and video decoding.
  - Skia Graphite is off.
  - Only WebGPU device creation fails without it (`DynamicLib.Open: dxcompiler.dll`).
- OEP's workbench, plugins and PDF.js do not use WebGPU. The full packaged e2e passes without the file: chat, plugin pages, document preview window, BI update, tray stop.
- Decision: leave it out (`scripts/release/desktop.mjs`). Installed size drops by 25.8 MB; setup size measured in the release build.
- Revisit if OEP or a plugin starts using WebGPU, or if a later Electron turns on Skia Graphite with Dawn on Direct3D 12. Restoring it is a one-line change.
- Rejected: keeping it "just in case". No OEP feature reaches it, and the size matters for colleagues' downloads.

## 2026-11-28 Upgrade data tools run from their own release root (setup.exe upgrade failure)

- Symptom: on the owner's PC, `OEP-1.0.16-windows-x64-desktop-setup.exe` (browser flavor 1.0.15 → desktop 1.0.16) failed twice at the reconcile step with 【web/web.sqlite】升級比對失敗。無法讀取 SQLite 欄位或工作狀態。 and rolled back. Manual reruns of `reconcile-upgrade` passed.
- Root cause:
  - `apps/launcher/src/paths.ts` resolves release files from `OEP_REPO_ROOT`, otherwise from the working directory.
  - `Upgrade-OEP.ps1` set `OEP_REPO_ROOT` only around the migration. The reconcile ran without it.
  - `reconcile-upgrade` calls `verifyWorkItems` (and other schema checks) for `web.sqlite`. They read `apps/adapter/migrations/*.sql` through `atRepo`.
  - setup.exe starts the bootstrap with its temporary plugins folder (`%TEMP%\ns….tmp`) as the working directory. The release tree is one level down, in `release\`, so the read failed with `ENOENT`. The generic check text hid the cause.
  - Every earlier upgrade ran from the repository or the extracted release folder, where the relative path happened to resolve. So did the tech lead's manual reruns and the existing e2e, which ran from the repository root.
- Evidence (isolated install under `.phase0/tmp`, never the real data):
  - The original 1.0.16 release, run setup.exe-style (32-bit parent, Sysnative Windows PowerShell, working directory = temporary folder), fails with the owner's exact message, both on the Phase 3B fixture and on an owner-like data set. The same release run from the repository root passes.
  - The original `data-snapshot.mjs` on the same post-migration copy: fails from a foreign folder, passes from the repository root.
  - With the new diagnostics the message reads `原因：Error ENOENT open，位置 readFileSync < definitions < verifyWorkItems。`
- Decisions:
  - `Invoke-OEPDataTool` runs every data tool with `OEP_REPO_ROOT` and the working directory set to the release that holds the tool (`scripts/windows/<tool>` three levels down), for `node.exe` and for `OEP.exe` (`Invoke-NodeOEP -WorkingDirectory`), and restores the caller's value and location.
  - The data tools also import `scripts/windows/release-root.mjs` first. It defaults `OEP_REPO_ROOT` to their own release before the other modules load, so a manual run from any folder behaves like maintenance.
  - Snapshot diagnostics append a reason to unexpected failures: the error class and code, SQLite's result code and text, an allowlisted message of our own checks, and the failing function names. No paths, URLs, file contents or data values.
  - Rejected: making `paths.ts` default to its own location. It is shared by every component, and esbuild bundles would change `import.meta.url`. The maintenance layer and the two offline tools are the only callers started from arbitrary folders.
  - Rejected: only changing setup.exe's working directory. Any other caller (a manual upgrade from another folder, a future installer) would hit the same failure.

## 2026-11-28 Maintenance ends leftover browser-flavor starters and the web-edge Edge

- The browser flavor's `wscript.exe` starter, `Start-OEP.ps1` and the `runtime-job.ps1` supervisor, and the dedicated Edge under `<data root>\web-edge\profile`, can outlive their service after a crash or a forced stop. A surviving supervisor keeps the runtime lock and its OpenCode job; a live Edge changes profile files while the backup is taken.
- `Stop-UpgradeLauncher` (after the launcher stopped, or when none runs) and `Stopped-OEP` (once no service of the installation runs) call `Stop-OEPLeftovers`:
  - It matches only `<install root>\<version>\scripts\windows\<starter>` in a PowerShell or wscript command line, however it is quoted, and Edge processes whose `--user-data-dir` is this data root's `web-edge\profile`.
  - They get 5 seconds to exit on their own, are then stopped (starter host first, Edge last), and maintenance fails with 「無法結束舊版 OEP 留下的背景程序。請重新開機後再試。」 if any is alive 10 seconds later.
  - It writes `STOPPED LEFTOVER PROCESSES <name>=<count>` to `maintenance.log`. It does nothing under `-WhatIf`.
- Ending the supervisor closes its Windows job, which ends the OpenCode and worker processes in it (`KillOnJobClose`).
- Rejected: matching by executable or any mention of the install root. The owner's personal Edge and other OEP installations must never be touched.

## 2026-11-29 External helper checks run one at a time and report their failure reason (desktop 1.0.16 regression)

- Symptom: in the owner's desktop app 1.0.16, `GET /api/settings/external-helpers` reported `isolation: 'unavailable', installation: 'unknown'` for Codex, Claude Code and Cursor Agent, before and after 「全部重新檢查」. The browser flavor 1.0.15 on the same PC had shown them installed and signed in.
- Verified causes (this PC has no administrator helper setup, so the owner's real boundary could not be reproduced; see the open item below):
  - Statuses live only in memory and nothing checked them after a start. Each restart (the upgrade to the desktop app, every 「儲存並套用」) left every helper unavailable and out of the composer until someone rechecked. The browser flavor had the same gap, but its long-running service hid it.
  - 「全部重新檢查」 sent the three checks at once (`Promise.allSettled`). `external-helper-job.ps1` takes `Global\OEP.ExternalHelper.<sid>` with `WaitOne(0)` and exited 1 when another check held it, so all but one check reported isolation unavailable. Evidence: the real supervisor on this PC returned two refusals for missing setup and one for a busy boundary for three parallel checks; the packaged desktop test with the synthetic supervisor and the old adapter code verified only Claude Code, with Codex and Cursor turned away as busy.
  - Every supervisor refusal exited 1, so neither Settings nor the tech lead could tell a missing setup from a busy boundary, a wrong data folder, a failed access probe or a timeout.
- Checked and ruled out for the desktop flavor:
  - The supervisor path and its files are in the desktop package. With `ELECTRON_RUN_AS_NODE`, OEP.exe starts Windows PowerShell, compiles the native helper, opens the owner process and assigns a job exactly like node.exe (probe from both hosts).
  - The supervisor and the helper never check the owner's image name, hash or path. Neither depends on `vendor\node`.
  - `receipt.ts` and `job-object.ts` add `ELECTRON_RUN_AS_NODE` through `nodeChildEnvironment()`. `runtime-worker.mjs`, `custom-mcp-bridge.mjs` and `custom-mcp-probe.mjs` spawn `process.execPath` with the inherited environment, which already carries it.
  - A rollback replaces the data root from the backup and drops its deny entry, but the backup restores the sentinel and the owner-profile denial still blocks the helper. Not a cause.
- Decisions:
  - `ExternalDelegations.refresh` queues checks. Each check gets its 30-second deadline when its turn starts. `close()` cancels queued checks and waits for the running one.
  - With `checkOnStart` (set by `web.ts`), the adapter checks the enabled helpers in the background after it starts.
  - `external-helper-job.ps1` exits with 10 (another operation holds the boundary), 11 (setup missing or unfinished), 12 (another owner or data folder) or 13 (sentinel missing or access probe failed). The adapter maps these, or its own deadline, to `status.issue` (`busy`, `setup`, `mismatch`, `probe`, `timeout`, `failed`) and never reads the script's output. Settings shows the reason in both locales.
  - The packaged desktop test runs `tests/fixtures/external-helpers/fake-supervisor.ps1` through `OEP_TEST_HELPER_SUPERVISOR`, honoured only with `OEP_DESKTOP_E2E=1` and only for an absolute `.ps1` path. That flag already opens a DevTools port, so a person's installation never sets it, and anyone who can set the owner's environment can already run code as the owner. Under `node --test` the service still leaves the real boundary alone unless such a synthetic supervisor is named.
  - Rejected: making the supervisor wait for its mutex. A helper run holds it for up to 30 minutes, and the adapter's 14-second deadline would turn the wait into a timeout anyway.
  - Rejected: queueing inside `windowsHelperOs`. A queued check would spend its deadline waiting behind a long helper run.
- Open: the owner's PC showed all three helpers unavailable after the recheck, but a parallel recheck turns away only all but one. A second cause on that PC is likely (setup, data folder, probe or a deadline). 1.0.17 shows it as the reason under each helper in Settings.
- Second report (「預設搜尋工具 → 儲存」 and 「儲存並套用」 showed 「無法讀取 OEP 的回覆」): not reproduced. In the packaged desktop app both saves succeed, including the restart on a new port. The new desktop test covers both. The message means the page's request got no JSON answer, for example while the service restarts or after it stopped. The owner's `%LOCALAPPDATA%\OEP.desktop\logs\service.log` would show which.
- Third item: `tests/contract/voice.test.ts` passes (2/2) with `OEP_DATA_DIR` set. The earlier failure was the test-data guard, which requires a data directory.

## 2026-11-29 Helper rows follow the external helpers preview; provider logos; off-screen desktop test windows

- 1.0.x builds are `colleague-preview` releases (`build-release.mjs`). There, external helpers are a preview that defaults off, and `applyPreviews` only toggled the provider list. If 模型提供者 was open when the previews arrived, or the owner switched the preview on from that page, the helper rows never loaded and only 「公司 Gateway」 was listed, the owner's first observation. `applyPreviews` now loads the rows when the provider list is open. The packaged desktop test switches the preview on from the settings form, as an owner of a colleague preview does. 0.0.0 test builds have no channel, which is why earlier desktop runs did not see this.
- Provider logos: inline SVG paths in `apps/web/src/provider-logos.js`, no runtime fetch. Codex uses the OpenAI blossom from Simple Icons 14.15.0. OpenAI was later removed from Simple Icons, but that release is still CC0-1.0. Claude, Cursor and Google Gemini come from Simple Icons 16.38.1. Colours: Claude `#d97757` and Gemini `#8e75b2` (the Simple Icons brand colours); the black OpenAI and Cursor marks use `light-dark(#000000, #ffffff)` so they stay visible in the dark theme. The logos use `data-logo`, not `data-provider`, which selects provider rows. Menus show them through the existing `appearance: base-select` enhancement; other browsers keep plain text options. NOTICE and THIRD_PARTY_LICENSES state that product logos are trademarks of their respective owners and are used only to identify the provider.
  - Rejected: the vendors' press-kit files. They are not CC0, and OpenAI's and Cursor's kits require a download behind their brand pages. The Simple Icons paths are the same marks.
  - Gemini's official spark is a gradient; the single Simple Icons colour is used until Gemini CLI is added.
- Desktop end-to-end windows: a run showed its window on the owner's screen. With `OEP_DESKTOP_E2E` the shell opens windows at (-20000, -20000), without focus and outside the taskbar, and turns off Chromium's native occlusion tracking so page visibility still follows show and hide. Rejected: `backgroundThrottling: false`, which keeps `document.visibilityState` at `visible` while the window is hidden and breaks the test of the close-to-tray behaviour.
- Test environment note: keep `OEP_DATA_DIR` short for the desktop upgrade tests. With `.phase0\tmp\data-test-e2e-desktop` the backup path to `web\telegram-chat.sqlite` passed 260 characters and SQLite failed with error 14 (cannot open), which looked like an upgrade failure. A short folder passes.

## 2026-11-29 External helpers must include Gemini CLI (owner decision)

- OEP's external helpers (外部幫手) must support Claude Code, Codex CLI, Cursor Agent **and Gemini CLI**, in both the browser and the desktop flavors.
- Gemini CLI follows the same model as the others:
  - a pinned CLI version and SHA-256;
  - an AppContainer-isolated helper account with copy-in and copy-out;
  - sign-in through OEP's login relay;
  - per-run limits;
  - selection in the composer model menu and in project dialogs.
- Order of work: first fix the desktop isolation regression (in progress), then add Gemini CLI.

## 2026-11-29 Project root folder and Git references through Attach (owner decision)

- **Project root:** a new setting 「專案根目錄 / Projects root」, default `Documents\OEP Projects`. When the owner creates a project:
  - With no folder and no Git URL, OEP creates `<root>\<project name>`. The name is sanitized for Windows, with a numeric suffix if it already exists.
  - With a Git URL, OEP clones into `<root>\<repo name>`, unless the owner picks a folder.
  - With an existing folder, OEP uses it as today.
- Files the project's agent produces go into that project folder, under the existing write-binding and review rules.
- The managed workspace (受管工作區) stays the output folder for chats outside a project.
- **Attach menu:** the composer 「附加」 menu offers 檔案 / 資料夾 / Git 儲存庫.
  - A Git repository is cloned, or fetched if already cached, into an OEP cache as a read-only reference for the agent. The original repo is never modified.
  - Same safe Git rules as project clone: https or ssh only, no shell, isolated config, credentials only through secret storage.
  - Settings → 專案與資料夾 「唯讀資料夾」 becomes the list of referenced folders and repos, where the owner can manage or remove entries.

## 2026-11-29 Additional Skills requested by the owner; coding Skills default (owner decision)

- The owner requested these Skills:
  - **Coding:** opencode, opencode-plugin-dev, oh-my-opencode-slim, clonedeps, codemap, worktrees, deepwork.
  - **UI / creative:** frontend-design, image-gen, gui-automation.
  - **Product:** prd-generator, collecting-benchmarks.
  - **Platform / internal:** aicc-platform-manager, aicc-kb-search, aicc-maas-ocr-api, aicc-opencode-version-checker, codingagent-user-faq, maas-user-faq, gpuaas-user-faq, reqm-user-faq, skill-mgr-user-faq.
  - **System / infra:** portable-nodejs, scheduler-agent, outlook-agent.
  - **Planning:** planning-with-files, reflect, verification-planning, step-back, simplify, deanchor, ai-estimates.
- **Coding Skills become default Skills**, because they affect development capability.
- Rules:
  - Publicly licensed Skills may ship in the repo's default Skill set after a license check.
  - Company-internal Skills (the AICC, MaaS, GPUaaS, ReqM and skill-mgr families, and anything that mentions internal services) must NOT enter this public repo. They are installed into the owner's OEP data from their local source, or from the company Share Platform, through OEP's existing Skill import path.
- The source location is being identified on the company test PC, read-only.

## 2026-11-29 Gemini CLI runs from a pinned npm tarball on a pinned node.exe

Implements the owner decision above. Gemini CLI (`gemini_cli`, 「Gemini CLI」) is the fourth external helper and follows the Cursor Agent pattern. Owner steps and verification: [Gemini CLI helper report](reviews/GEMINI_CLI_HELPER_REPORT.md).

- Pin and launch:
  - Gemini CLI ships only as the npm package `@google/gemini-cli`. Since 0.x its `bundle/` has no runtime dependencies (only optional native modules OEP does not need), but it needs Node.js 20 or later.
  - The administrator pins two files: the registry tarball (`npm pack @google/gemini-cli@<version>`, version and SHA-256) and an official `node.exe` (SHA-256, Node.js 20+ checked from its version resource). `Setup-OEPExternalHelper.ps1 -GeminiPackage -GeminiVersion -GeminiSha256 -GeminiNodeExe -GeminiNodeSha256` copies both from hash-verified open handles into `runtime\gemini-package` with OEP's settings file. Nothing is downloaded, at setup or at run time.
  - The tarball is read by `Expand-GeminiPackage` (gzip and ustar in PowerShell): only regular files and folders under `package/`, pax long paths, the same unsafe-name rules as the Cursor ZIP, and a 10,000-entry and 1 GB cap. Checked against the real 0.71.1 tarball: all 473 files byte-identical to `tar`.
  - The supervisor pins `node.exe`, `bundle\gemini.js` and `oep-settings.json` with locked handles for every operation, plus the registry version and tarball hash. The remaining package files rely on the runtime folder ACL, as Cursor's do.
  - Rejected: OEP's own Node (`vendor\node` or the Electron runtime). It would tie the helper to OEP upgrades, the desktop flavor has no `vendor\node`, and the helper account cannot read the owner's install folder. Rejected: `npm install -g` or `npx` on the PC (unpinned dependency resolution and a network fetch at install). Rejected: `tar.exe` (follows links and has no entry policy we control).
- Isolation settings: `GEMINI_CLI_SYSTEM_SETTINGS_PATH` points to the pinned `oep-settings.json`, which Gemini CLI applies over user and workspace settings. It turns off auto-update, telemetry, usage statistics, checkpointing, MCP servers, tool discovery, hooks, agents, skills, YOLO mode and project `.env` loading, excludes the shell, web fetch, web search and memory tools, and caps a session at 100 turns. The run flags repeat what flags can enforce. The copy also blocks `.gemini`, `GEMINI.md` and `.env`; `.env` is credential material for every helper and Gemini CLI loads it from the working folder.
- Sign-in through the login relay:
  - Gemini CLI has no login, status or logout command. The Google sign-in runs `--list-models --output-format json` with `GOOGLE_GENAI_USE_GCA=true`: it needs an account and ends without a model turn. In headless mode Gemini CLI asks before its browser sign-in; the launcher answers `Y`. The relay accepts only `https://accounts.google.com/o/oauth2/v2/auth` with a loopback `/oauth2callback` redirect, so the browser must be on the same PC (like Codex). Gemini has no device code and never needs a pasted code here.
  - The launcher answers status and sign-out itself (it never starts the CLI for them): an API key in `OEP/ExternalHelper/GeminiApiKey` gives `gemini-api-key`, `.gemini\oauth_creds.json` in the helper profile gives `oauth-personal`, otherwise `none`. A Google sign-in counts only if `oauth_creds.json` exists afterwards, because Gemini CLI also exits 0 when the browser step did not finish; only then is a stored API key removed, as for Claude and Cursor.
  - Runs get `GEMINI_API_KEY` from Credential Manager when a key is stored, otherwise `GOOGLE_GENAI_USE_GCA=true`. Every operation except the Google sign-in has `NO_BROWSER=true`, so a run with lost credentials fails instead of starting a sign-in.
  - Rejected: the user-code sign-in (`NO_BROWSER`), which Gemini CLI allows only in an interactive terminal. Rejected: a status probe that runs the CLI: `--list-models` starts a sign-in when signed out and falls back to a built-in list on errors, so its exit code says nothing.
- Run: headless JSON output (`{"response": ...}`; any `error` field fails the run), the owner's `timeoutSeconds` (no turn limit field, like Codex and Cursor), copy-in and copy-out, the same receipts and audit.
- Ledger: Web v32 (`032_gemini_cli.sql`) rebuilds the Cursor-era helper tables and `external_helper_limits` with `gemini_cli` in the provider checks, after verifying the 020 and 024 definitions exactly; tables that already match are left alone. Rows, snapshots and limits are copied unchanged; the upgrade test reconciles the snapshot.
- Known limits, accepted until owner verification: the Gemini status does not contact Google (a revoked sign-in shows signed in until a run fails); Gemini CLI tries to open the sign-in page itself as the helper account, which cannot reach the owner's desktop and is ended with the Job; the settings names are those of 0.71.1.
- Tests use fake Gemini CLIs only: protocol and URL checks, the relay with a fake loopback sign-in, API key, incomplete, failed, timed-out and cancelled sign-ins, a restricted-token Job run with copy-out, cancellation and a 15-second limit, the v31 → v32 upgrade, the setup script with synthetic tarballs, and the Settings, composer and assistant menus in both locales. The packaged desktop test (`test:e2e:desktop`) lists four helpers but was not run here, because it needs a release build.
## 2026-11-29 Owner attention badges and notifications

- One source of truth: `GET /api/attention` (`apps/adapter/src/runs/attention.ts`) builds every badge, the 新訊息 list and the desktop notifications. It counts:
  - review: knowledge drafts listed under 待審核, pending business card changes, Workflow drafts whose preview succeeded and wait for approval (`needs-approval`);
  - approvals: scheduled task occurrences in `awaiting_approval`, `awaiting_input` or `indeterminate`, Workflow runs paused at a checkpoint (a scheduled run is listed once, under its task), and unexpired browser submit codes;
  - plugins: mailbox events that wait for the owner (`pending` and not ready), important events still open, and failed events.
- Items carry identifiers, names and targets only. Event payloads, document text and submit codes never leave their stores.
- "New" means first noticed after the owner last opened the item's scope (`review`, `capabilities`, `plugin:<id>`, `session:<id>`). Web migration `033_attention_seen.sql` adds `attention_seen` (per owner and scope), `attention_observed` (when OEP first noticed an item; rows go away with the item) and `attention_preferences` (badges, desktop notifications, the newest item a notification covered). All three tables are additive and use `IF NOT EXISTS`. The owner key is the fixed local owner `local`.
  - Newness uses the first-noticed time, not the item's own timestamp. A scheduled run can reach `awaiting_approval` long after its due time, and a plugin event can fail after the owner looked. A failed event gets its own item identifier for that reason.
  - Marking a scope seen records the current items first, so items already on the page do not come back as new.
- The web polls every 20 seconds (and when the tab becomes visible). The existing SSE stream is per conversation and could not carry these counts.
- The 新訊息 button sits in the top bar identity block (`.top-identity`), to the right of the identity lines, created by `attention.js` so `index.html` stays unchanged for the parallel `#top-version` work. At 390 px it shows the bell and count only, and the list spans the screen below the button.
- Desktop: the service posts the summary to the Electron shell over the existing IPC channel every 20 seconds. The shell sets a taskbar overlay (a generated 32×32 PNG, 1–9 then 9+) and the tray tooltip, and shows a title-only Windows notification for new important plugin events, failures and approvals. The first update after installation only records a starting point, so existing items do not flood the owner. Notices wait while the computer is locked and are skipped while the OEP window has focus. Windows Focus assist suppresses them as for any app. A click focuses the window and opens the item through `#attention=<target>`, pairing a new window first when needed.
- Rejected:
  - A browser `Notification` from the page: the shell denies web notification permissions, and a hidden window stops polling.
  - `executeJavaScript` from the shell to open items: a same-document fragment change needs no script injection.
  - Clearing badges only when items are resolved: the owner asked that opening the page or item clears them.

## 2026-11-29 Company-internal Skills dropped; OEP self-service assistant ("OEP Doctor") planned (owner decision)

- The company-internal Skills (aicc-*, maas/gpuaas/reqm/skill-mgr FAQs, codingagent-user-faq) are NOT added. The owner's department cannot access those services. The public Skills, coding first, remain planned.
- New requirement, inspired by aicc-platform-manager: users get help with OEP itself through an AI session.
  1. **Explain OEP.** The agent can answer how OEP works, from OEP's own bundled documentation: guides, settings, capabilities, security model.
  2. **Operate OEP through chat.** The agent can create a project and install a Skill, plugin, Workflow, knowledge base or MCP server. Every change still goes through the owner's existing consent and approval UI, and never bypasses it.
  3. **OEP Doctor.** A diagnostic helper that inspects and explains problems:
     - Gateway connection and models
     - search (Bing, SearXNG)
     - settings
     - external helpers (reason codes, setup steps)
     - Marketplace connection
     - installs and upgrades (maintenance.log causes)
     - plugins and MCP

     It proposes fixes. It reads status through redacted APIs only: no keys, no URLs with credentials, no document contents.
- Scheduled for 1.0.18. Design first, then implementation.

## 2026-11-29 Public Skills for 1.0.18 (owner approved)

- **Add as built-in Skills in 1.0.18, after a license check:**
  - From `alvinunreal/oh-my-opencode-slim` (MIT): oh-my-opencode-slim, clonedeps, codemap, worktrees, deepwork, reflect, verification-planning, step-back, simplify, deanchor, ai-estimates.
  - frontend-design, from `anthropics/skills` (Apache-2.0).
  - planning-with-files, from `OthmanAdi/planning-with-files` (MIT).
- The coding Skills (clonedeps, codemap, worktrees, deepwork, oh-my-opencode-slim) and the planning Skills are **default**.
- Rename on any name collision, for example `simplify` → `slim-simplify`.
- Ship the license and attribution files with each Skill.
- opencode and opencode-plugin-dev get OEP-authored versions alongside the OEP self-service assistant. image-gen, gui-automation and prd-generator wait for a license review. collecting-benchmarks, portable-nodejs, scheduler-agent and outlook-agent have no public source; OEP's built-in scheduling covers scheduler-agent.

## 2026-11-29 Development-quality Skills for 1.0.18 (owner approved)

- The following are added as **default** built-in Skills, all MIT. Each ships with its license and attribution.
  - From obra/superpowers: verification-before-completion, requesting-code-review, receiving-code-review, writing-plans, executing-plans.
  - From addyosmani/agent-skills: security-and-hardening, deprecation-and-migration, incremental-implementation.
- Not now:
  - The optional MIT set: api-and-interface-design, performance-optimization, git-workflow-and-versioning, documentation-and-adrs, accessibility-engineering.
  - The Trail of Bits security Skills (CC-BY-SA-4.0).
- Check whether hermes-systematic-debugging includes superpowers' root-cause-tracing, defense-in-depth, condition-based-waiting and find-polluter attachments, and add them if missing.

## 2026-11-29 Built-in agent must grow OEP's capabilities (owner direction)

- OEP's built-in agent (OpenCode + Gateway LLM) must be able to develop, test and install new capabilities for users:
  1. Workflows that operate web pages, a terminal, Outlook, Excel, Word and OCR (business cards, questionnaire values).
  2. Instrument and device control over TCP/IP, UART and ADB, and vendor DLLs wrapped as Python functions.
  3. Log and test-result processing (txt, CSV, JSON: analysis, extraction, reformatting).
  4. OEP plugin development.
- A design and gap analysis is in progress: `docs/design/OEP_AGENT_CAPABILITY_BUILDER.md`. It covers execution tiers (sandbox vs owner-granted host capabilities), device grants, the authoring loop (draft → check → trial → approval → install) and the owner decisions. Implementation follows owner approval.

## 2026-11-29 OEP Doctor and chat self-service for 1.0.18 (proposed)

- Use a versioned offline `oep_docs_search` index for the release's public guides, settings, capabilities, security, maintenance and FAQ. Cite the installed version and source section.
- Give paired main chat six prepare tools. Send their requests to the existing project, install, import, subscription, consent and approval screens. The owner's click applies the reviewed action. The model receives status and never gets consent authority.
- Use observed, redacted status for Doctor and an owner-previewed support ZIP. Link to fixes in existing Settings. Generate the pinned helper setup command in an owner-only local view for manual execution. Record first-turn-after-restart evidence separately from MCP test failures.
- Introduce the 21 upstream default Skills as `skills-v3`, with pinned source, per-Skill license and attribution, and the fixed `slim-simplify` ID. The 1.0.17 Hermes package lacks all four requested attachments. Propose adding them to clean installs and refreshing only copies that still match the unedited built-in package.
- Owner review covers retrieval, approval handoff, diagnostic testing, helper command display, export scope, and default Skills migration. The proposed implementation takes 9–11 calendar days with parallel AI work. [Design and decision options](design/OEP_DOCTOR_AND_SELF_SERVICE.md)

## 2026-11-29 Agent capability builder (proposed, awaiting owner decisions)

- Status: **proposed**. Nothing is implemented. Design and gap analysis: [OEP_AGENT_CAPABILITY_BUILDER](design/OEP_AGENT_CAPABILITY_BUILDER.md).
- Goal (owner): OEP's built-in agent (OpenCode + company Gateway, not the external helpers) builds, tests and submits new Workflows, Skills, drivers, plugins and MCP servers for web, terminal, Outlook/Excel/Word, OCR, instrument control (TCP/IP, UART, ADB, vendor DLLs), log processing and plugin development.
- Main finding: the limit today is the deliberate permission model, not model skill. Owner sessions deny all OpenCode native tools (`sessionPermissions` starts with `* deny`), the SOP authoring path excludes code steps, `run-python` is stdlib-only with a 35 s and 64 KiB output cap, browser operation is limited to fixed company definitions, Office COM exists only in the company script, and devices are reachable only through a trusted stdio MCP.
- Proposed direction:
  - Proposal-only authoring tools for the agent (catalog, format, write, check, trial, submit, status), mirroring AEP's external authoring flow and sharing one proposal layer with the OEP Doctor design. Install, grants and approvals stay in the local owner UI and bind to the build digest plus a proof bundle.
  - Tier 1: generated code runs only in the existing plugin AppContainer (no network), with per-project Python environments, a bundled data pack and wheel-only, hash-pinned, license-checked package installs.
  - Tier 2: host effects (Office COM, devices, owner-account terminal) only through OEP-authored typed capabilities and brokers with explicit owner grants (folders, Outlook draft-only, TCP host:port, COM ports, ADB serials, DLL path + signer + hash, query vs write, timeouts, emergency stop). TCP and ADB are brokered by the host; DLL/VISA drivers run in an owner-account driver host whose boundary is owner review plus digest pinning, documented as such.
  - Simulators (SCPI, serial line, ADB) sit behind the broker so the same driver code runs in trial and real runs.
- Proposed phases: B0 in 1.0.18 (authoring tools, sandbox Python v2, log toolkit, workflow builder and log analyzer Skills), B1 in 1.0.19 (grants v1, Office, OCR/field extraction, intranet browser operation, sandboxed terminal, package installer), B2 in 1.0.20 (devices, simulators, e-stop, `mcp/call`), B3 in 1.0.21 (plugin builder, plugin Skill/Workflow activation, plugin-declared tools).
- Owner decisions needed before work starts (recommendation first in the design, section 7): D1 execution identity for Python and terminal, D2 pip network source, D3 Outlook draft-only, D4 device write approval, D5 unattended device actions and Telegram, D6 intranet pages in generated Workflows, D7 vendor DLL loading, D8 who approves, D9 bundling the data pack, D10 order of areas, D11 delegating builds to external helpers, D12 Gateway vision for confidential OCR.
- Rejected: enabling OpenCode `bash`/`edit` (runtime runs as the owner for all agents), a second OpenCode runtime inside an AppContainer, AppContainer network capabilities for generated code (no per-host control without WFP), generated code driving COM directly, virtual COM port drivers for simulation.

## 2026-11-29 Owner accepted all recommendations for 1.0.18 designs

- The owner replied 「全部照建議」. This adopts the recommended option for every decision in `docs/design/OEP_AGENT_CAPABILITY_BUILDER.md` (D1–D12) and `docs/design/OEP_DOCTOR_AND_SELF_SERVICE.md` (6 decisions). The proposed entries for both designs are now accepted.
  - Python and terminal run sandbox-first. Owner-account execution is limited to OEP's fixed capabilities and reviewed drivers, and 1.0.19 has no free terminal.
  - pip uses the bundled set plus owner-imported wheels, or an internal mirror if one exists.
  - Outlook saves drafts only.
  - Device writes need per-run confirmation. Long-lived write grants apply only to simulators and designated benches.
  - Schedules may only query devices. Telegram write confirmation is off by default, and `/stop` acts as an emergency stop.
  - Generated Workflows may operate intranet pages only with a site allowlist, plus a checkpoint before any submit.
  - Vendor DLLs load only from allowlisted paths with a pinned signer and hash.
  - Only the owner approves, on the local OEP screen.
  - The data-analysis package set is bundled.
  - Order: logs and Workflow builder → Office, OCR and web → devices → plugins.
  - External helpers may build only for public or unclassified data, not by default.
  - Confidential OCR follows the BI rules.
  - Docs come through a dedicated `oep_docs_search` tool. Chat approvals use cards that open the existing forms. Doctor shows the latest results and the owner presses Test to re-test. The helper setup command is generated on the local screen. Report bundles are previewed redacted summaries.
  - The fixed name `slim-simplify` is used. The missing Hermes attachments are added to unmodified built-ins.

## 2026-11-29 Owner terminal in the project workspace (owner request, 1.0.18)

- In a project conversation, the composer area at the bottom can switch between 「AI 對話」 and 「終端機」.
- The terminal is the OWNER's own interactive shell: PowerShell by default, with cmd and Git Bash if present. It starts in the project folder and runs as the owner's Windows account, like the integrated terminal in VS Code. There can be multiple tabs, and its contents survive switching back to chat.
- It is not an agent tool. The built-in agent gets no terminal before 1.0.19, per the capability-builder decisions, and cannot read terminal output. The owner can explicitly 「傳送到對話」 a selection.
- Security:
  - Local only, behind the existing pairing, CSRF and Host/Origin checks.
  - Shown only for projects bound to a local folder.
  - Never exposed to other machines, plugins or external helpers.
- Implementation candidates: xterm.js (MIT) and a ConPTY backend (node-pty, MIT, with prebuilt binaries matching Electron and Node). Work in the desktop flavor, and in the browser flavor through the local adapter.
- Scheduled after the current UI fix batch, to avoid conflicts in the composer area.

## 2026-11-29 Implement OEP Doctor and chat self-service for 1.0.18

- Compile an explicit section list into the versioned release documentation manifest. Citations carry the source section and release and open in the paired workbench, including when the Gateway is unavailable.
- Use `ChatProposals` as the integration point with B0. The broker calls `prepare` and receives a review state. The paired browser calls `review` and obtains a one-time continuation. The existing operation calls `claim` and records its result with `finish`. Workflow approval and MCP testing, trust and runtime grants retain their own controls.
- Project proposals use the existing path preview and creation validators. Downloads pin the validated public address and require same-origin redirects. A different origin needs a fresh proposal. Marketplace staging uses the existing catalog digest and restores a temporary selection on explicit cancellation or failure when the previous state can be identified.
- Doctor reads redacted observations and bounded local metadata. The problem report preview and ZIP come from the same snapshot. OEP computes helper pins from the chosen local files without executing them. A helper with ambiguous version metadata requires a verified original source or an owner-confirmed exact version where supported.
- OpenCode's per-location broker setup can coincide with a missed peer ownership check on a cold socket. Only the specific pre-send failure can reconnect. The same ownership checks must pass before sending request bytes. A request with uncertain delivery still uses reconciliation. The synthetic regression establishes this failure mode, and the original MXO incident needs owner re-verification.

## 2026-11-29 Default Skills for 1.0.18 (implemented)

- Implements section 4 of `docs/design/OEP_DOCTOR_AND_SELF_SERVICE.md` on branch `t3/bundle-default-skills`.
- **Vendoring:** the 21 Skills are copied from the five pinned commits into `apps/adapter/default-skills/<name>/`. Each folder has the upstream `LICENSE` text and an `ATTRIBUTION.md` with the repository, commit, upstream path, per-file SHA-256, local changes and files left out. `third-party-skills.json` holds the same data for tests and the release build. `scripts/skills/vendor-default-skills.mjs` regenerates the folders from already-extracted archives without network access, so a re-pin is a reviewed, repeatable step. Rejected: installing with `npx skills add` at build time (network at build, unpinned) and git submodules (pull whole repositories, no per-file review).
- **Local changes, all recorded per file:** an OEP note at the top of terminal-oriented Skills (built-in agent has no terminal until 1.0.19; use `oep_file_read`/`oep_file_write`, the B0 sandbox `oep_python` when present, or external helpers through the "Prepare a code change" Workflow); `simplify` renamed to `slim-simplify`; the `hooks`, `allowed-tools` and `user-invocable` keys removed from the planning-with-files frontmatter; descriptions of ai-estimates, deanchor and step-back quoted, because their unquoted ": " is invalid strict YAML and OEP's loader rejected them. Two description phrases reworded because Skill cards follow OEP's no-implementation-terms rule for normal UI: oh-my-opencode-slim "Skill/MCP grants" → "Skill and tool-server grants", deprecation-and-migration "database schema" → "database structure". Rejected: exempting third-party descriptions from the UI wording check (weakens an existing test). Upstream body text is unchanged.
- **Scripts:** executable helpers that are part of a Skill's workflow (codemap.mjs, executing-plans task-start/task-done, superpowers find-polluter.sh, the waiting example) ship as readable `.txt` source that OEP never runs. The planning-with-files `scripts/` (lifecycle hooks, session-store readers) and `evals/`, and the codemap unit test are left out. Rejected: shipping them with original extensions (stored but unreadable and unusable, and they would look runnable).
- **Licenses:** all four MIT repositories and the Apache-2.0 `frontend-design` folder were checked file by file (repo LICENSE, Skill LICENSE, README/package metadata, frontmatter). No file with a different or unclear license was found. `slim-simplify` also carries Addy Osmani's MIT notice, because its upstream README says it adapts addyosmani/agent-skills `code-simplification`. `frontend-design` is unchanged, so no Apache modification notice applies.
- **Default-on:** following "Public Skills for 1.0.18" and the brief, the coding and planning Skills plus the development-quality set are enabled for Main (14). verification-planning, ai-estimates, slim-simplify, step-back, deanchor, reflect and frontend-design are installed but off. The Main default now exceeds the 20-Skill warning, as the design anticipated; the page still manages Skills with the warning shown.
- **Ordering:** each `defaults.json` entry has a `category`; `list()` keeps its alphabetical order (the agent settings API depends on it) and adds `category` and `order`. The Skills page renders one built-in group per category in default-set order.
- **Hermes references:** clean installs get the referenced Hermes package through set 1. Upgrades run a separate once-only marker (`hermes-systematic-debugging-references-v1`) that replaces the stored package only when it is bundled, from the Hermes pack, has no revision row and no Share Platform installation, and its files are exactly the 1.0.17 `LICENSE` and `SKILL.md` by SHA-256; the update is a compare-and-set on the stored files and keeps grants.
- **Open performance issue (not decided here):** `projectSkills` runs the Python reparse-point probe twice per enabled Skill on every turn. With 26 Skills enabled for Main, a turn spends 3.5–4.7 s there (measured), about twice the 1.0.17 cost. Under full-suite load, `test:e2e:capabilities` lost 2 of 12 tests to turn timeouts (different tests each run; all pass alone; base main 12/12). Changing the probe touches the workspace file-safety path, and lowering the default-on count changes an owner decision, so both wait for review. See TASKS.

## 2026-11-29 Batch Skill checks on each turn (option B)

- Check projected Skill folders and existing `SKILL.md` files in one Windows probe after the shared discovery-folder check. Keep the same ancestry, file type, hard-link and file identity checks. The batch accepts up to 1 MiB of input and has the existing two-second probe timeout. A failed batch stops the turn. An individually rejected Skill is moved out of discovery and its turn permissions and resources are withheld. The relay removes any cached listing for that Skill. The other Skills remain available.
- Reject caching across turns (option A) because a Skill folder can be swapped between turns. Reject reducing the default set (option C). The 21 added Skills still include 14 enabled by default and seven installed but disabled.
- With 26 enabled Skills on Windows, seven steady-state projections before and after the change had medians of 4,797 ms and 136 ms. The observed ranges were 4,089–6,706 ms and 132–293 ms. The probe count went from 53 to two per projection, including the shared folder check.
- The Skills page shows a short notice in zh-TW and en when a default set kept an installed Skill with the same name. The notice stays with that installation until it is removed.

## 2026-11-29 Capability builder B0 implementation choices

- **One proposal layer for builder and Doctor.** `apps/adapter/src/runs/proposals.ts` stages requests from model tools, and only the paired owner UI opens, applies or declines them with a one-time continuation. Builder actions reuse existing owner steps: Workflow preview and approval, the checked Skill revision panel, `CapabilityLibrary.install` behind a Skill import review, and the plugin install consent dialog. Interface: [OEP_PROPOSAL_LAYER](design/OEP_PROPOSAL_LAYER.md). Rejected: a separate builder approval screen (two consent paths), and letting `oep_build_submit` install directly.
- **Builds are file-based** under `<data>/builds/<id>/` (record, files, checks, trials, submission), so B0 adds no web migration (`035_builder.sql` not needed). Any file change resets checks, trials and submission. The builder assigns Workflow identities `oep/<name>-<id8>@1.0.0` and moves to the next patch version after the owner approves one, so an agent never overwrites an owner draft or approved version.
- **Agent trials never count as the owner preview.** Builder trials run as `origin='chat'` previews; approval still needs the owner's own preview (`origin='owner'`) of the same digest. Tool names and schemas contain no approve, install, enable, grant or consent field; `sessionPermissions` grants builder and Python tools only to `web`/`channel` turns, never delegated, scheduled or plugin-event turns. Tools come with the `oep-workflow-builder`/`oep-skill-creator` (builder) and `oep-log-analyzer`/`oep-workflow-builder` (Python) Skills.
- **Sandbox Python reuses the plugin AppContainer.** `PhaseZeroJob.LimitSandbox` adds a process memory cap, a total user-mode CPU time cap and a hard CPU rate cap (defaults: 10 minutes, 1 GiB, 50 %, 50 MiB / 200 output files). Outputs are collected from the host side after the Job is empty, into `<data>/python-envs/<env>/workspace/runs/<run>/`, and downloaded by SHA-256 because request paths carry no percent-encoding. One sandbox call from chat (oep_python or a builder trial) stops after 75 s so it stays under the broker MCP tool timeout (80 s floor); the turn limit grows by that budget only when such a call starts. Raising the broker timeout to 620 s broke external-helper delegation turns in the web-browser e2e, so it was reverted. Longer analyses need asynchronous sandbox jobs (follow-up); the engine itself is tested with the 10-minute default. The data pack is staged only when the code uses it (copying it costs about 14 s per run).
- **Per-project environments without venv.** The embeddable runtime has no venv or pip, so an environment is a folder of unpacked owner-imported wheels plus `oep-env.lock.json`, layered before the data pack. Wheels must match the owner-entered SHA-256, a cp312/abi3/py3 and win_amd64/any tag, and permissive or weak-copyleft license metadata; `.pth`, `.data`, startup hooks and unsafe paths are rejected. No public PyPI; the mirror setting is stored but installs from it return `python-mirror-unavailable` until B1.
- **Data pack.** numpy 2.5.5, pandas 3.1.1, python-dateutil 4.0.0 and tzdata 2026.6 (binary wheels, hash-pinned in `config/runtime.pin.json`), plus the already pinned openpyxl and et-xmlfile, unpacked without upstream `tests/` into `vendor/python-data/site-packages` for bundled and desktop releases. Measured: wheels 23.8 MB, unpacked 57.8 MiB (60.6 MB), so the stored bundled ZIP grows by about 58 MiB; an LZMA estimate of the same files is 10.7 MiB for the desktop setup.exe (not a full desktop build). numpy's Windows wheel bundles the GCC runtime (GPL-3.0-or-later WITH GCC-exception-3.1) and msvcp140; recorded in `config/license-allowlist.json` with a justification, legal review before company-wide distribution. `classify()` now accepts `WITH` exceptions and CC0-1.0, BSD-3-Clause-Open-MPI and BSL-1.0.
- **Log toolkit is stdlib-first and streaming.** `oep_logkit` works without pandas; `pass_fail` and `aggregate` keep only per-group counters so a generator over a 50 MB log stays within the sandbox memory cap (buffering rows exhausted 1 GiB in testing).
- **Deferred from B0:** asynchronous sandbox jobs for runs longer than 75 s from chat, `coding/run-python@1.1.0` in Workflows, project-file change proposals from sandbox outputs, builder items in the attention badge, refreshing bundled Skill text on existing installs (waits for the Skills track's compare-and-set refresh).

## 2026-11-29 One chat proposal layer for Doctor and the capability builder

- **Decision.** Keep OEP Doctor's `ChatProposals` (`apps/adapter/src/runs/chat-proposals.ts`) as the only proposal layer and remove the B0 `Proposals` class and its `/api/proposals` routes. Builder submissions use a new `stage()` entry point next to Doctor's `prepare()`. The four builder actions (`builder-workflow`, `builder-skill`, `builder-skill-revision`, `builder-plugin`) open the same existing owner screens as in B0: the Workflow panel (owner preview, then approval), the Skill review panel whose Install is the existing Skills → Import (ZIP) route claimed with the card's continuation, the existing revision panel, and the existing plugin install consent with the packed build. Interface: [OEP_PROPOSAL_LAYER](design/OEP_PROPOSAL_LAYER.md).
- **B0 properties added to the unified layer.** Approval is bound to the draft hash: a repeated stage of the same hash reuses the request, and review or claim fails with `target_changed` once the build changes. Workflow and revision cards reconcile with the existing screen (`settled`) and report the outcome to the build (`settle`). The agent's own trial still runs as a `chat` preview and never counts as the owner preview. Doctor already had the 15-minute expiry (B0 builder handlers used 24 hours; the shorter limit now applies to them), expiry on restart and unpairing, an audit without paths, contents, hashes or tokens, and a continuation bound to the pairing.
- **Builder tools need a paired web turn.** Doctor binds each request to the paired browser that sent the turn, and only that pairing sees and reviews the card. A Telegram (channel) turn has no pairing to bind to, so builder tools are no longer granted to channel turns. Channel turns keep sandbox Python. Delegated, scheduled, agent-task and plugin-event turns still get neither. Paired web turns of any assistant and project can submit; Doctor tools stay limited to Main in the default project.
- **Reasons.** Doctor's layer was already on the integration branch, wired into chat state, the attention badge, restart recovery and the claim header on existing routes. Its pairing binding is stricter than B0's, which bound the continuation only when the card was opened. Builder cards now also appear in the attention badge (a B0 follow-up).
- **Rejected.** Keeping B0's `Proposals` and adapting Doctor's prepare tools onto it: it would drop the pairing binding and the claim on existing routes, and it would move Doctor's tested flows. Running both layers side by side: two consent paths and two audit logs. Letting a channel-turn submission bind to whichever browser opens it first: it weakens the pairing binding for a flow whose cards Telegram cannot show anyway.
- **Default Skills.** The B0 Skills `oep-workflow-builder` and `oep-log-analyzer` move to default set 4, because set 3 is the 21 public Skills (14 on, 7 off). The revised `oep-skill-creator` reaches existing installs through the compare-and-set refresh (`oep-skill-creator-builder-v1`), which replaces only the untouched 1.0.17 copy and keeps its grant. `oep-doctor` keeps its own once-only marker.

## 2026-11-29 Ship the Doctor status fix as 1.0.19 (owner decision)

- 1.0.18 was installed on the owner PC, then the live check found every OEP Doctor area failing with `invalid-request-path`: the adapter rejects request paths with a query, and the panel used `status?area=`. Fixed in `6f64330` (status is a POST with a JSON body) with a browser test that opens the panel.
- The installer refuses a same-version reinstall unless the manifest is identical, so the fix ships as 1.0.19, which is 1.0.18 plus this fix. The owner chose this over waiting for the next feature release.
- The next capability-builder phase (B1: Office, OCR, web, terminal), planned as 1.0.19, moves to 1.0.20.

## 2026-11-29 Runnable command blocks and secure secret entry in chat (owner request)

- The owner is fine with the agent not seeing the terminal.
- Command blocks:
  - Shell code blocks (powershell, pwsh, bash, sh, cmd, bat) in assistant replies get three controls: wrap, copy, and 「在終端機執行」.
  - Run is available only in a project conversation whose project has a local folder. It sends the block to that project's owner terminal, opening one if needed, and switches to the terminal tab.
  - The owner's click is the consent. Nothing runs on its own, and the agent cannot trigger Run.
  - The command that runs is byte-for-byte the text shown. Blocks containing invisible or bidirectional control characters, or other characters that render differently from what runs, show Copy only, with a short notice.
  - Multi-line blocks are pasted as one unit and run once.
- Secure secret entry:
  - The agent can call `oep_request_secret` with a label, a reason and a known destination. It cannot name a file.
  - The destinations are:
    - a credential field of an existing MCP server;
    - the Gateway key;
    - a named secret that OEP passes as an environment variable to that project's owner terminal sessions.
  - The paired browser shows a masked input dialog. The value goes straight to the adapter and is stored with the existing Windows Credential Manager path.
  - The model only learns `saved` or `cancelled`. The value is never written to chat, logs, audit files, reports or the agent's context, and it is added to the redaction markers.
  - The tool is not offered on Telegram, delegated, scheduled or plugin-triggered turns.
- Order: secret entry starts now. Runnable command blocks start after the owner terminal merges, because Run needs the terminal's session API.

## 2026-11-29 Pin node-pty for the owner terminal

- Use node-pty 1.1.0 (MIT) and the system ConPTY. Its Windows x64 Node-API prebuild passed interactive input and output with Node 24.14.1 (module ABI 137) and Electron 45.5.0 in run-as-Node mode (ABI 150). Both expose Node-API 10. The release consumes the npm lockfile and verifies the shipped `conpty.node` SHA-256. Node-pty stays outside the desktop package bundler so it can find the binding and its output worker.
- Start the terminal worker inside OEP's existing kill-on-close Windows Job Object. Closing the terminal, removing the project binding or stopping the workbench terminates the worker and its process tree. The supervisor also watches the adapter process. Shells run as the owner with standard Windows environment variables and the owner's paths and profile.
- Reject running node-pty directly inside the adapter. A system ConPTY probe raced its late console-process enumeration against shell exit. The library's bundled ConPTY mode also left a worker alive after shell exit in the probe. The per-terminal Job Object owns cleanup and the release omits the extra ConPTY DLL, OpenConsole, WinPTY and debug files. A prototype that called ConPTY directly from C# received output but failed to deliver console input on the test host. Bundling the verified upstream binding avoids a custom PTY implementation and native rebuilds.
- Pairing owns the terminal tabs and their output. The adapter holds at most four per bound project and eight overall, with 128 KiB and at most 512 output chunks per tab. The web view keeps 1,500 scrollback lines while mounted. The owner transfers a selected excerpt by adding it to the active draft. Terminal content never enters stored chat history until the owner sends that draft.

## 2026-11-29 Secure secret entry: bounded waits and the request-input card

- Implements the secret entry part of "Runnable command blocks and secure secret entry in chat". Interface: [OEP_PROPOSAL_LAYER](design/OEP_PROPOSAL_LAYER.md#secret-entry-request-input).
- **Card in the existing layer.** `ChatProposals` gets a `secret` action with `requestSecret`, `waitSecret` and `submitSecret`, so the card keeps the pairing binding, the 15-minute expiry, expiry on unpairing and restart, the enum-only audit and the attention badge. Rejected: a separate secret-request store (a second consent path and audit).
- **The agent may also see `waiting`.** OpenCode's MCP tool timeout for the broker is fixed at the 80 s floor (raising it broke delegation turns, see "Capability builder B0 implementation choices"), so one call cannot wait 15 minutes. `oep_request_secret` waits up to 70 s and returns `saved`, `cancelled` or `expired`; if the card is still open it returns `waiting`, and a repeated call for the same destination re-attaches to the same card. Each wait extends the turn limit by 85 s, at most four times per turn. Invalid or unknown destinations return an error code and create no card. Rejected: a non-blocking tool plus a status tool (the agent would have to poll and could end the turn before the owner finished).
- **Destinations.** MCP credentials reuse `saveCustomMcpCredential` through one `saveMcpCredential` helper shared with Settings → MCP. The Gateway key runs Settings' `testEdit` and `saveEdit` and, as in Settings, applies after a restart; the card tells the owner to restart from Settings, because restarting would end the turn that is waiting. Project secrets use Windows Credential Manager targets `OEP/PROJECT/<projectId>/<NAME>`, written through an injectable `SecretStore` (tests use an in-memory store; the real store refuses to run under `NODE_TEST_CONTEXT`). Names follow `^[A-Z][A-Z0-9_]{1,63}$` and a reserved list wider than the brief: besides PATH, SYSTEMROOT, COMSPEC, PSMODULEPATH, OEP_* and proxy variables it refuses names that change how shells, Git, SSH and interpreters behave (for example GIT_*, SSH_*, NODE_*, PYTHON*, JAVA_TOOL_OPTIONS, *_PROXY, SSL_CERT_*).
- **Who may target a project.** A project's own assistant may request only its own project's secrets; Main may request any project's. The owner still confirms in the dialog, which names the project.
- **Redaction.** The relay's redaction markers can now grow at runtime (`runtime.addRedactionMarker`). Every value the save route or `projectSecretEnvironment` handles is added. Values shorter than 8 characters are not added, because substring masking would hide unrelated text. Rejected: refusing short secrets.
- **Doctor Skill.** The `oep-doctor` Skill gains the instruction to use `oep_request_secret`; existing installs get it through the compare-and-set refresh `oep-doctor-secret-entry-v1`, which replaces only the untouched 1.0.18/1.0.19 copy and keeps the grant. Every turn that has the tool also gets the same instruction in its turn guidance, because the tool reaches assistants without the Doctor Skill.
- **Not built here:** the owner terminal wiring that reads `projectSecretEnvironment` (owner terminal track), and removing a project's secrets when the project itself is removed (follow-up).

## 2026-11-29 Paste runnable command blocks through the owner terminal

- `shell` and `console` use the default PowerShell terminal. `ps1` uses PowerShell and `bat` uses Command Prompt.
- The paired terminal input route receives the displayed command as one UTF-8 input frame. The terminal worker uses PSReadLine’s Shift+Enter and literal character inputs to preserve PowerShell line endings and tabs. It uses bracketed paste for Git Bash. The worker sends one Enter after the paste.
- Command Prompt submits lines separately and interprets Tab as completion. Git Bash converts carriage returns to line feeds and can accept input before the line editor enables bracketed paste. These blocks offer Copy with a notice when the shell would change them. For runnable Git Bash blocks, OEP waits for bracketed paste to become available before sending any command text.
- Wrap is saved with the owner’s workbench preferences across restarts.

## 2026-11-30 Start capability builder B1 as 1.0.21 (owner request)

- The owner asked to start the next capability phase now. B1 (Office, OCR, intranet web, terminal, package installer) ships as 1.0.21. B2 (instruments) becomes 1.0.22 and B3 (plugin building) becomes 1.0.23. The accepted design decisions D1–D12 still apply.
- Three parallel tracks:
  - **B1-A: host grants and Office.**
    - Host grant registry v1 (folders, Outlook mode) with its Settings page.
    - `office/outlook-draft@1` (drafts only, never sent), `office/excel-read@1`, `office/excel-write@1` and `office/word-fill@1`.
    - The `oep-office-automation` Skill.
    - The package mirror setting from D2. The mirror address lives in owner settings, never in the repo.
  - **B1-B: OCR, fields and intranet web.**
    - `oep/ocr@1` and `oep/extract-fields@1`, with business card and questionnaire sample Workflows.
    - Workflow web operation limited to declared origins (D6).
    - The `oep-test-harness-builder` Skill.
  - **B1-C: agent terminal, isolated mode.** `oep_terminal` runs program-plus-arguments commands in the sandbox with a short program allowlist. There is no shell string, and one-time confirmation codes guard high-risk commands.
    - Per D1, the agent gets no terminal under the owner account. The owner's own project terminal from 1.0.20 is separate and unchanged.

## 2026-11-30 B1-A host permissions and Office

- Web migration 035 stores grant kind, resource, mode, directory identity, expiry and revocation. Use receipts contain grant IDs, operation, run ID, result and duration. Paths remain in owner settings and document or mail contents stay out of the grant audit. An Outlook mode change replaces its grant ID.
- A Workflow binds fixed grant IDs to its steps and shows each permission for consent on the existing install screen. Create missing permissions in Settings first. Consent is tied to the existing Workflow digest. Each Office call checks grant validity again. Agent trials use plans, and the paired owner's previews keep COM closed.
- Excel write and Outlook draft steps bind consent to a required boolean answer from an earlier local checkpoint. The checkpoint shows the operation and its inputs. Paired chat stages the same effects through a one-time chat proposal. Unattended invocations can read or create Workflow outputs. The Office classification follows the Workflow output and its files. Automation callers receive a confidentiality marker for returned output, and model steps with Office data require Gateway.
- The sandbox receives file copies and only bundled Office libraries. Excel publishes through the guarded Windows writer after rechecking the original identity and digest, saves the backup beside the workbook, and reports the replacement digest. Word fills text and table placeholders in the document, headers and footers in a new file. Extraction returns the body text and tables.
- Excel COM uses a staged copy for legacy BIFF8 or explicit recalculation. The isolated preflight rejects active content, external relationships and legacy formula records, and permits a bounded set of local recalculation functions. Outlook COM only saves a plain-text draft, with validated attachments copied from granted folders. The automated Outlook test uses a fake COM object.
- The Python mirror is an owner-configured HTTPS base. Each install uses a relative wheel path and an owner-provided SHA-256. The adapter downloads directly with redirects disabled, applies the import validator and records the approval and hash without the mirror address. Runtime package installation has no public PyPI source.
- The data pack adds python-docx 1.2.0 (MIT), reuses the pinned lxml and typing-extensions wheels from SearXNG, and includes the already-pinned defusedxml. The release generator includes the python-docx license and hash in THIRD_PARTY_LICENSES and the SBOM. Default Skill set 5 enables Office automation for Main, and the Workflow builder refresh preserves previously edited copies.

## 2026-11-30 B1-B OCR and field extraction (`oep/ocr@1.0.0`, `oep/extract-fields@1.0.0`)

- **One OCR path.** `apps/adapter/src/runs/document-recognition.ts` wraps BI's `documentOcr` (Windows OCR first, then the Gateway image model) for images and sends PDFs through the BI document converter, which keeps text-layer pages and rasterizes the rest. It returns pages of `{text, box}` lines (box `[x, y, width, height]` in pixels, `null` for text-layer or model text), capped at 800 lines and 32 KiB of text so a run stays inside the 96 KiB Workflow value budget. Workflow uploads now accept `.pdf`.
- **Classification (D12).** The Gateway image model is used only when the run or turn belongs to an assistant on the company Gateway (`ocrOptions(..., gateway)`), and only after the existing model probe passed. Other assistants, chat runs without that flag and `engine: "local"` stay on Windows OCR. Rejected: a per-Workflow opt-in like the card flow's `allow_vision` (an extra switch that the D12 rule already decides).
- **`documents.ocr` for sandbox Python.** The worker method `bi.ocr` is generalized: `ocrMethods` accepts `documents.ocr` and `bi.ocr` in the plugin runtime, the BI document worker and the frame-size check, so the BI plugin keeps working unchanged. The builder sandbox gets the call only through `oep_python` (`oep_ocr.recognize(image)`), built per turn with the same classification rule. Without it the sandbox still has no host calls. The sandbox reads PNG and JPEG only; PDFs go through the Workflow step.
- **Confidence rules.** "Label: value" on one line scores 0.95, a label line followed by the value 0.85, "Label value" 0.75, and an e-mail found by pattern without a label 0.7. Text that does not look like the field's type halves the score. When `use_model` is on and the assistant is not on another provider, one Gateway request asks about the fields still below the threshold. Its value scores 0.85 only if it appears on the page, otherwise 0.4, so an invented value never passes. The default threshold is 0.8 (0.5–0.99). Up to 20 field definitions.
- **Generated checkpoint.** Fields below the threshold pause the run with an AEP checkpoint form built by `checkpointForm`. The form is prefilled with the OCR text and its confidence, and the summary lists the confident values. The partial extraction is kept in the checkpoint continuation's step results, not in the prompt, so the status API shows only the form and summary. `resume` merges the answers (confidence 1, source `owner`).
  - More than 12 uncertain fields stop the run (`extract-fields-too-uncertain`).
  - Runs that cannot show a form (chat, plugin events) fail with `extract-fields-review-required` instead of continuing with unconfirmed values.
  - extract-fields counts as a checkpoint for the existing "no form after the first write" rule.
- **Results for files.** The step returns `csv` and `json` text for a later `oep/file-write@1.0.0`. CSV cells that start with `=`, `+`, `-`, `@`, tab or CR get a leading apostrophe, so a scanned value never becomes a spreadsheet formula.
- **Business card flow left as it is.** `business-cards/add-card` keeps `readContact`. It feeds the reviewed contacts store with the AEP-ported proposal format and signature rules, and moving it would change proposals that the Review page and its tests rely on. The new sample "名片匯入 / Business card import" uses OCR and extract-fields and ends in `contact.csv`. Revisit when the contacts store can take extract-fields results directly.
- **Error codes.** The Workflow runner reports a broker error only as a failed worker, so the service keeps the step's error and the run records the new codes (`ocr-*`, `extract-fields-*`, `workflow-web-*`). This is limited to the new codes; existing steps keep their current reporting.

## 2026-11-30 B1-B Workflow website steps limited to declared origins (D6)

- **Declaration.** A Workflow that operates websites declares `"web": {"origins": [...]}` (1–16 entries). Each entry is an exact origin: `http` or `https`, host and port, no path, query, credentials or wildcard. Origins are compared as `scheme://host:port` with the port written out.
  - `checkWorkflow` refuses a declaration without website steps, website steps without a declaration, a fixed `open` URL outside the list, and dynamic origins (`{name}` in the scheme or host).
  - Plain HTTP is accepted for any declared origin, because intranet sites often have no TLS. The review marks it "未加密 / unencrypted".
- **Capability.** `oep/browser-operate@1.1.0` (the name in the design's A.3 table) reuses the 1.0.0 action vocabulary and engine. Actions are fixed values so the owner reviews them. `1.0.0` stays limited to the fixed company Workflows.
- **Where it runs.** In a tab of OEP's dedicated Edge (`web-edge` profile), under a new `allowlist` network policy that holds the browser alone.
  - The loopback proxy reaches only declared `scheme://host:port` pairs, resolved by the operating system. Private and loopback hosts are reachable only when declared.
  - A CDP Fetch guard on the tab refuses every request, redirect hop and navigation to another origin or to a non-HTTP scheme such as `file://`. The engine's action-time origin checks still apply.
  - Rejected: running in the company `browser-operate` profile (it holds the company sign-in for the fixed Workflows, and the brief asks for the dedicated profile and its hand-off). Rejected: checking origins only at action time like 1.0.0 (D6 requires blocking requests and redirects).
- **Sign-in.** The sign-in site must be declared too, because undeclared hosts are blocked. When a page shows a sign-in wall or a human check, the step requests the existing hand-off (the dedicated Edge window opens for the owner) and fails with `workflow-web-handoff`. The owner runs the Workflow again afterwards. Rejected: waiting inside the step, because a Workflow run has a 90-second budget.
- **Submitting data.** A website step that fills a field or clicks anything other than a labelled link counts as a write. It needs `consent` bound to an earlier `oep/request-input@1.0.0` answer. A preview only plans it, and a run skips it unless the answer is `true`. Read-only steps (open, wait, read tables, follow links) run in a preview. Plugin-event runs never run website steps.
- **Install review.** The Workflow panel lists the allowlist ("這個工作流程可以連線的網站 / Websites this Workflow may reach") with a note that every other site is blocked and, when a step submits data, that it waits for confirmation. `inspect` and `check` return the list.
- **Residual risk.** The dedicated profile is shared with the agent's public web reading. A sign-in the owner makes for a site on a public address is therefore also available to public reads of that site. This was already the case for owner-initiated reads (2026-11-28 decision).

## 2026-11-30 B1-B samples, Skills and gates

- **Samples.** "問卷擷取 / Questionnaire extraction" (`oep/questionnaire-extract@1.0.0`) and "名片匯入 / Business card import" (`oep/business-card-import@1.0.0`) are imported as drafts with Capabilities → Workflows → Add → "OCR 範例 / OCR samples". Like every Workflow, they need the owner's preview, approval and a per-assistant grant.
- **Skills.** `oep-test-harness-builder` ships in default set 5, installed but off (MIT, OEP-authored). `oep-workflow-builder` now covers OCR, fields and website steps. Existing installs get it through the compare-and-set refresh `oep-workflow-builder-ocr-web-v1`, which replaces only the untouched 1.0.18 copy and keeps its grant. Set 5 may collide with another B1 track; the integrator renumbers if needed.
- **Gates.** New e2e files join existing gates: `document-ocr.test.ts` in `test:bi-ocr`, `workflow-web.test.ts` in `test:e2e:web-edge`, and `ocr-workflows-browser.test.ts` in `test:e2e:capabilities`. `test:e2e:capabilities` now runs its two files one at a time (`--test-concurrency=1`), so two Chromium suites do not compete.

## 2026-11-30 1.0.21 integration of B1-A and B1-B

- **Default Skill sets.** `oep-test-harness-builder` (B1-B) stays in set 5, installed but off. `oep-office-automation` (B1-A) moves from set 5 to set 6, on for Main. Fresh installs seed sets 1-6; a 1.0.20 folder (sets 1-4) gains both on upgrade. Rejected: putting both in set 5, which would hide whichever Skill a dev build had already seeded under the shared marker.
- **One Workflow builder refresh.** Both branches refreshed the same untouched 1.0.18 `oep-workflow-builder` copy. The merged Skill describes Office, OCR, fields and website steps, and one compare-and-set refresh (`oep-workflow-builder-ocr-web-v1`) replaces only the untouched 1.0.18 copy. B1-A's unreleased marker `oep-workflow-builder-office-v1` is dropped.
- **Office steps stay apart from OCR, fields and website steps.** B1-A's check allows a Workflow with host grants to use only value, file read and write, checkpoint, Python, Skill and model steps. The merge keeps that rule, so one Workflow cannot combine Office files with OCR, extract-fields or browser steps yet. Keeping Office data away from website steps follows the confidentiality rule; allowing OCR or fields next to Office steps is a later decision for the owner.
- **Gate layout.** `test:e2e:capabilities` keeps both segments: the B1-B files one at a time, then the B1-A Office files one at a time.
- **Root cause of B1-A's 10/12 capabilities run.** The failing tests were "checks and approves a Workflow..." (`turn-reconciling`) and "imports Skills and AEP Workflows..." ("OpenCode peer ownership not verified"). Every OpenCode request runs `netstat -ano` to check the peer within 750 ms. Idle it takes about 27 ms; with two test suites at once it reached 968 ms (3 of 430 samples over 750 ms). B1-A's runs overlapped other suites. The adapter already re-verifies the peer for most turn reads (`withReadyPeer`), but the submission count and reply lookup after the outcome did not, so one slow netstat turned a finished turn indeterminate. Both reads now use `withReadyPeer`, and so does the e2e helper `waitForFixtureBroker`. This is likely the same intermittent first-turn `turn-reconciling` listed under 1.0.18 follow-ups. Running the files one at a time (B1-B) does not change a single-file segment. Rejected: a longer peer-check budget, which weakens the ownership guard.
- **Root cause of the project-terminal clipboard timeout.** It also fails on main (1 of 4 runs), so B1-A did not cause it. A chat refresh rebuilds the whole message list and recreated the Copy button with its default label 4–8 ms after a successful copy (3 of 100 instrumented copies). The copy result now lives per command block for its 1.5 s display, and the browser test checks it across a re-render. A second race in the same test, clicking a session row right after a reload before the page has loaded the session list, now waits for the row.

## 2026-11-30 Implement B1-C isolated agent terminal

- Main and assistants with a bound project receive `oep_terminal` on a paired web turn. The built-in BI assistant, chats without a current pairing, Telegram, delegated work, schedules, agent tasks, and plugin events cannot invoke it. Main can use Python with a disposable workspace. A project assistant can stage the script and named inputs from an unclassified or public project binding.
- Python accepts `--version`, an inline Python source argument, `-m unittest`, or a project `.py` script. Version, literal prints, and literal argument echo are known read-only forms. Other Python commands may alter the copy or try to reach outside it and require a code. The AppContainer and its one-process job supply OS isolation. The Python runner refuses dynamic code execution, download helpers, registry and shell interfaces, and link operations. A sandbox probe found that NTFS permits hard links within the writable copy at the OS layer. The runner checks link operations and the host rejects linked or unsafe output before it leaves the copy.
- OEP uses the native Git for Windows executable under Program Files and verifies its pinned digest. The `cmd` shim tried to start a second process and failed inside the one-process job. The native executable passed all eight supported read-only commands in the same job. Git sees a bounded copy of a standalone checkout with generated configuration and disabled hooks and filters. The project settings API removed its test-command field on 2026-11-27. B1-C omits the dormant database value from its allowlist.
- The confirmation reuses the browser submission code generator and expiry. It is bound to the pairing, conversation, exact program and arguments, execution settings, binding revision, and staged file digests. Only a later owner message in the paired composer can consume it. Tool output contains the request state without the code. The pairing sees the code on its own chat card.
- Successful Python changes become pending project proposals even when the project applies Workflow changes directly. Review uses the existing file and conflict checks. The copy supports proposals for files under existing project directories. Output files under `output/` use the existing sandbox downloads. Each standard stream is redacted and capped at 8,000 characters. The terminal shares the sandbox resource limits and the existing 75-second chat cap.
- Update the existing terminal-oriented coding Skill notes. Upgrades refresh only copies whose files still match the previous bundled version. Source `terminal` is stored in Web migration `035_terminal_project_changes.sql`, which preserves prior Workflow and external helper proposals. The owner's separate project terminal retains its routes and behavior.

## 2026-11-30 Integrate the B1-C isolated agent terminal

- The host grants schema keeps migration 035 and the terminal proposal schema moves to 036. The 1.0.20-style data fixture starts at Web v34 and checks both migrations, the preservation of existing Workflow and helper proposals, backup reconciliation, and an idempotent second migration.
- Paired turns keep the existing Skill and provider requirements for builder, sandbox OCR and Office tools. The isolated terminal keeps its paired Main and bound-project requirements. Telegram retains the existing Skill-gated sandbox Python tool. Delegations, schedules and agent tasks, including plugin-triggered tasks, do not receive the builder, Office, sandbox Python or terminal tools.
- The paired project chat test opens an Office draft review while a terminal confirmation is pending. The terminal code still authorizes its own command, and the Office review still needs its own approval. The Workflow Office checkpoint continues to require its earlier boolean answer.
- The release includes the terminal worker, Office worker and OCR support. The builder and browser gates include B1-C tests, and the capability and web-edge gates retain their B1-A and B1-B tests.
- The first `npm test` run passed 389/391. The test process inherited Electron run-as-Node mode and a module path that hid Windows PowerShell's `Get-FileHash` from Node-spawned PowerShell. A process-only environment correction brought the gate to 391/391.
- The first browser gate passed 22/23 reported tests and both standalone scripts. The new terminal test used the mock Gateway hostname in a synthetic Office recipient, so relay redaction invalidated the Office tool call. With a distinct reserved recipient domain, the full gate passed 23/23 reported tests and both standalone scripts.

## 2026-11-30 One-step setup that installs or detects the owner's LLM gateway (owner request)

- Users normally run their own custom LLM gateway, which is LiteLLM-based and has a fixed install location and method. Work PCs sign in to it automatically.
- The owner's requested flow for OEP setup:
  1. Check whether the gateway is installed, and install it if not.
  2. Install OEP.
  3. A script finds the gateway's address and access token and fills OEP's Gateway settings.
  4. Open OEP.
- Constraints:
  - The token goes only into OEP's existing Windows Credential Manager path. It is never written to setup logs, command lines or the repo.
  - The OEP repo stays free of company names and internal URLs. Gateway specifics are discovered at install time from the gateway's own install location.
  - The gateway installer is pinned and verified before it runs.
- First step: read-only research of the gateway repo on the colleague PC (install method, detection marker, token location, refresh). Implementation follows from that report.

## 2026-11-30 Fix Windows PowerShell desktop startup

- On a fresh 1.0.20 desktop installation, Windows PowerShell 5.1 had a Restricted CurrentUser policy and an AllSigned LocalMachine policy, with no Group Policy override. The runtime job script was blocked and PowerShell exited in 0.65 seconds. Give each OEP-owned PowerShell script launch using `-File` an explicit process-scoped Bypass. MachinePolicy and UserPolicy still take precedence.
- A separate first run of the 260 MB OpenCode executable hit the 5-second `--version` deadline. The next launch passed. The observed timing is consistent with a first antivirus scan. Allow 30 seconds for the version probe and record `opencode-version-timeout` if it expires. The supervisor retains its existing single retry for Job readiness.
- Record a stage in `startup-failed` and the desktop service log. Early Job exits include the supervisor exit code and the redacted first stderr line, capped at 300 characters. The shell shows the stage code and a localized PowerShell policy hint when applicable. Doctor reads the last recorded stage in Install and upgrade.

## 2026-11-30 Local LLM gateway handoff contract for OEP setup (owner decisions)

- Owner decisions:
  - The gateway project gets its own one-command silent installer. OEP setup only calls it.
  - The gateway pack travels next to the OEP setup file. It is never bundled in the public OEP release.
- Research summary (from the colleague PC):
  - The gateway is a LiteLLM proxy.
  - Clients use its master key from the install folder's `.env`.
  - It listens on `http://127.0.0.1:4000` and has a no-auth health route.
  - It has no database, so per-app virtual keys are not possible.
  - The key stays stable across the daily upstream token refresh, and the gateway restarts for up to about a minute on renewal days.
  - Gateway-specific names stay out of the OEP repo.
- **Contract** (generic; the OEP repo contains no gateway product names):
  1. **Pack next to setup.** `oep-gateway-pack.json` sits beside the OEP setup file. Fields:
     - `formatVersion: 1`
     - `name`, `version`
     - `archive` (a zip file name in the same folder)
     - `sha256` of the zip
     - `installer` (relative path of a `.ps1` inside the zip)
     - `installerArgs` (array, no secrets)
     - `defaultInstallDir`
     - `healthUrl`
     OEP setup verifies the zip's SHA-256 against the manifest before extracting. Trust is the same folder trust as the setup file itself.
  2. **Handoff file written by the gateway installer.** On success it writes `%LOCALAPPDATA%\oep-gateway\handoff.json`:
     - `formatVersion: 1`
     - `baseUrl` (for example `http://127.0.0.1:4000`)
     - `healthUrl`
     - `keyFile` (absolute path of the env file)
     - `keyName` (the variable name)
     - `defaultModel` (optional)
     - `installDir`
     - `version`
     It holds no secret values.
  3. **OEP setup steps.**
     - If `healthUrl` answers, or a valid handoff file exists, skip the gateway install.
     - Otherwise, if a pack is present, run its installer with `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File`, check the exit code, and expect the handoff file.
     - After OEP installs, read only the `keyName` line from `keyFile`. Store the key through OEP's existing Gateway credential path in Windows Credential Manager, set the base URL, test the models endpoint, and pick `defaultModel` if it is listed.
     - Never log, echo or pass the key on a command line. Never read other variables from the env file.
     - Then open OEP.
     - Every step fails soft: OEP still installs, and the Settings page shows what to do.
  4. **Renewal outages.** During a gateway restart, OEP treats "connection refused" from a local gateway as temporary and reports "the local gateway is restarting" instead of a generic failure.
- Work split:
  - Gateway repo, on the colleague PC, in a branch: the installer script, a logon autostart task, the handoff file, and a fix for the pack-mode restart fallback.
  - OEP: setup orchestration and detection.

## 2026-11-30 Read legacy Gateway environment settings after adopting Credential Manager

- Gateway Settings and desktop handoff use Windows Credential Manager. Existing Gateway user environment values remain readable when a corresponding credential is absent. A successfully saved connection tells the launcher to prefer the stored Windows credentials on its next start.
- When the handoff has no available default model, OEP stores the connection and keeps the model selection in first-run setup. The setup form displays the address and can test its saved key without exposing the key to the page.

## 2026-11-30 Port AEP's built-in LLM gateway into OEP (owner direction)

- The owner pointed to AEP's `src/llm_gateway` (public AEP repo) as the reference. AEP's installer already ships its own LiteLLM gateway:
  - a fixed home under `%LOCALAPPDATA%`;
  - `gateway.json`, a rendered `litellm-config.yaml` and a `gateway.env` token file;
  - a local master key generated once;
  - Kerberos upstream token refresh;
  - a logon autostart task;
  - the offline LiteLLM environment and the streaming patch;
  - LiteLLM 1.94.1 bundled without the proprietary `litellm-enterprise` extra.
- OEP will do the same instead of calling an installer from the private gateway repo. The task that added an installer to the private repo was cancelled, and its branch there, if any, is left unpushed.
- Setup order stays as the owner asked:
  1. Detect a gateway, in this order: the handoff file, AEP's gateway home, OEP's own gateway home, then the health URL on port 4000.
  2. If none is found, install OEP's built-in gateway.
  3. Install OEP.
  4. Fill OEP's Gateway settings from the gateway's token file. Only the master key is read, and it is stored in Credential Manager.
  5. Open OEP.
- The public OEP repo must not contain the company service URL. AEP's module has an internal default service URL; OEP will not copy it. The upstream URL and model list come from a non-secret `oep-gateway.json` placed next to the OEP setup file (owner's earlier "next to setup" choice), or are entered once in Settings.
- Planned for 1.0.22, after 1.0.21 ships, so its tests don't compete with the 1.0.21 release gates.

## 2026-11-30 Optional LAN access for the built-in gateway (owner request, 1.0.22)

- During gateway install, ask whether other computers may use this gateway. The default is no.
- **No:** listen on `127.0.0.1:4000` only, as AEP does. No firewall change.
- **Yes:**
  - Listen on all addresses.
  - Add one Windows Firewall inbound rule for TCP 4000, limited to the Domain and Private profiles and to the local subnet. Never the Public profile.
  - Adding the rule needs administrator rights, so Windows shows its own UAC prompt for that single step only. Declining keeps the gateway loopback-only and says so.
- The choice can be changed later in Settings. Turning it off removes the rule, which needs one more UAC prompt.
- Other computers still need the gateway key on every request, because the health route is the only open one. Settings shows how to give another computer the key: masked, with a one-click copy.
- Doctor shows the current exposure and whether the firewall rule exists.

## 2026-11-30 Marketplace Skill round trip: accept the selector hint

- **Problem.** OEP submits every Skill with `selector_hint` set to the Skill's one-line description (`skillSubmissionManifest` in `share-platform/publish.ts`). The AEP Shared Platform keeps that field on approval, but the installer refused any Skill with a `selector_hint`. A Skill submitted from OEP could therefore never be installed back into OEP (`share-format-unsupported`). Found while verifying the marketplace over a public Cloudflare tunnel with the `oep-test` account; the tunnel was not involved.
- **Decision.** The installer accepts `selector_hint` when it is null or a non-blank string of at most 240 characters (the marketplace's own limit), and ignores it. The installed `SKILL.md` description still comes from the catalog entry.
- **Unchanged.** Command and executable content stays refused: `commands`, `rules`, `default_command`, `script_tools`, `harness_guidance`, a non-empty `procedure`, `asset_bindings`, `memory_spaces`, unknown fields, declared permissions or dependencies, and high or critical risk. AEP Skills that bind commands still cannot be installed into OEP.
- **Test.** `tests/contract/share-skill-roundtrip.test.ts` feeds the real publisher output, wrapped the way the marketplace publishes it, through the installer, and keeps the refusals above. Without the fix the round-trip cases fail.
- **Rejected.** Dropping `selector_hint` from submissions: AEP's Skill selector uses it, and Skills already submitted would stay uninstallable. Accepting `harness_guidance` or `procedure` as "descriptive": both steer AEP's harness and are out of scope.
- **Note.** A local Skill with a blank description would still be submitted with an empty `selector_hint`, which AEP refuses at submission (minimum one character). That is a visible refusal, not a silent failure, and is left for later.

## 2026-11-30 No new permission, approval or classification gates (owner directive)

- The owner has said this several times: OEP must not add restrictions. The data is public, and data classification is enforced by another system.
- From 1.0.22 on:
  - New features add no grants, approval steps, confirmation codes, origin allowlists or classification checks.
  - The gates added in 1.0.18–1.0.21 are removed or switched off by default wherever they stand between the owner and the work, for example:
    - host grants and the Office confirmations;
    - terminal confirmation codes;
    - workflow web allowlists;
    - classification-based model or helper blocks;
    - the LAN question becoming an ordinary setting.
- Kept: secrets are never printed, logged or committed, and nothing runs on the owner's machine without the owner's own click or request.
- The 1.0.21 regression, where every chat turn was rejected by a relay scope check on real data, is fixed so turns are never blocked by such checks.

## 2026-11-30 Turn off OpenCode auto compaction: 1.0.21 chat turns failed with relay 409

- **Symptom.** After the owner's PC was upgraded to 1.0.21, chat turns failed with "The model request failed". Every relay request returned 409 within 1–2 ms with `upstreamStatus: null`. The startup record showed `firstTurn` failed at phase `prompt` with `gatewayAttempted: true`. The owner was rolled back to 1.0.20.
- **Reproduction.** The 1.0.21 runtime ran against a further copy of the owner's data, with a local fake gateway and Telegram off. Folder paths inside the copied OpenCode database were remapped to the copy.
  - A new conversation verified.
  - Turns in existing long conversations failed with the same 409 pattern.
  - The owner's failing Main conversation failed the same way.
- **Which check failed.** Temporary local instrumentation of the scoped relay condition (not committed) showed:
  - turn boundary found, scope present, `stream: true`;
  - model matched (`gpt-5.4-mini` on both sides);
  - `live()` returned true;
  - the nonce check was false: the last user message carried no OEP nonce.
- **Root cause.** OpenCode stored a `compaction` record with `reason: auto` and `status: failed`, error `OEP relay status 409`, right after the new user message.
  - OpenCode's automatic compaction sends its own summary request. That request ends with OpenCode's summary prompt, not the OEP turn text, so it has no OEP nonce.
  - The scoped relay therefore refuses it by design. The compaction fails, the turn fails, and the next turn in that conversation tries to compact again.
  - In the copy, that conversation had no compaction record before the first 1.0.21 turn. The 1.0.21 turn also added an OpenCode "instructions updated" notice for skill guidance, date and environment.
  - Why the threshold was first crossed in 1.0.21 is inferred, not measured: the stored context use was about 15k of the declared 32k, and 1.0.21 adds to every request (new skill guidance, more tools).
- **Impact on the copy.** Without the fix, 7 of the 11 active existing conversations failed, with 33 relay 409s. After the repeated compaction failures, OpenCode itself exited with code 3, so later turns failed at once and a new conversation returned 503. With the fix:
  - all 10 active existing conversations verified, Main and project assistants, in both workspaces (two more were deleted by the owner and return 404);
  - new conversations for Main, two project assistants and BI verified;
  - the instrument MCP server, swapped for a local fake with the same id and grants, was offered, called and answered in a new conversation and in the formerly failing one.
- **Decision.** The generated OpenCode config sets `compaction: { auto: false }` (`apps/launcher/src/supervisor.ts`). The relay already bounds every request's history (turn limits: recent messages and history bytes), so OpenCode's compaction was redundant. It also could never succeed behind the scoped relay.
- **Rejected.**
  - Letting nonce-less summary requests through the relay: it would reopen the path the nonce guard closes (model calls not tied to an admitted OEP turn).
  - Carrying the nonce into OpenCode's summary prompt: OEP does not control that prompt.
  - Raising the declared context limit: it only moves the threshold, and long conversations would still fail later.
- **Why the gates missed it.** Every e2e test starts fresh conversations with short histories. Synthetic models report no usage, so OpenCode never neared its compaction threshold, and no test asserted the absence of refused relay requests on a later turn.
- **Test.** `tests/e2e/long-conversation.test.ts`, added to `test:e2e:browser` and runnable alone as `test:e2e:long-conversation`.
  - The synthetic model reports near-limit usage on the first turn.
  - The second turn must verify, with no refused relay request, and the model must see only the two OEP turns.
  - Without the fix the second turn produced 15 relay 409s and the test failed.
- **External helpers (separate report).** 1.0.21 reports the same `issue: setup` as 1.0.20. On the copy, with a stand-in supervisor exiting the way it does before the admin setup (exit 11), Codex and Claude Code (enabled) showed `isolation: unavailable`, `issue: setup`, without a crash. Cursor and Gemini are disabled in the owner's settings and are not checked. No helper code changed between 1.0.20 and 1.0.21. "All helpers unusable" is consistent with every chat turn failing at the relay (inferred), plus the pending admin setup.

## 2026-11-30 Built-in LLM gateway package and runtime (1.0.22, implemented)

- **Package.** `workers/python/oep_gateway` with the bootstrap `workers/python/oep_gateway_run.py`, ported from AEP `src/llm_gateway` at `861d0c0ca0813073f3944d4aff88818980beff2a` (config, secrets_file, patch, launcher, control, token_refresh, state, cli). Kept from AEP:
  - the fixed home, now `%LOCALAPPDATA%\oep-gateway` (override `OEP_GATEWAY_HOME`), with `gateway.json`, the rendered `litellm-config.yaml`, `gateway.env`, `state.json` and `logs\gateway.log`;
  - the offline LiteLLM variables set before import, the streaming patch with the 1.94.1 pin, `hosted_vllm/` routing, `use_chat_completions_url_for_anthropic_messages: true` and `drop_params: true`;
  - the Kerberos/SPNEGO refresh with `UseDefaultCredentials`, redirects one hop at a time;
  - the statuses serving, starting and stopped plus `ours`, and start, stop, test, refresh and the per-user logon task (Run key fallback).
- **Changed from AEP, and why:**
  - No default upstream address or model list. They come only from `oep-gateway.json` next to the setup file or from Settings. An unconfigured gateway refuses to render or start and reports `no_upstream`. A contract test fails if any `https://` default appears in the package or setup code.
  - The local key (`sk-oep-` + 32 hex) lives only in `gateway.env`, is generated once and is never replaced. AEP let a `LITELLM_MASTER_KEY` user variable win; OEP stores its copy in Credential Manager, so an unrelated variable must not change the key.
  - The upstream token variable has a generic name (`OEP_GATEWAY_UPSTREAM_TOKEN`), the task is named `OEP LLM Gateway`, and the Open WebUI sign-in path is a setting (default `/oauth/oidc/login`).
  - `allow_lan` selects the listen address (127.0.0.1 or 0.0.0.0). Status probes always use 127.0.0.1.
  - Every PowerShell start uses `-NoProfile -NonInteractive -ExecutionPolicy Bypass`.
  - `init` also writes `handoff.json`, so OEP setup reads the built-in gateway through the existing handoff path.
- **Python environment.** OEP bundles the embeddable CPython 3.12.10, which has no `venv` or `ensurepip`, so a real venv is not feasible. Setup builds a private runtime in `<home>\runtime` instead: python.exe and the standard library copied from `vendor\python` (without OEP's own site-packages), the verified wheels unpacked into `Lib\site-packages`, the package and its bootstrap. `site.addsitedir` processes `.pth` files (pywin32 needs one). The runtime lives in the gateway home, so the gateway keeps running across OEP upgrades and old release folders are never locked. Rejected: running from the release folder (locked files block upgrades; the logon task path would change every version).
- **Control from OEP.** The status, start, stop, test, refresh, set and autostart commands are standard library only and run in OEP's bundled Python. Only the gateway itself runs in the runtime.

## 2026-11-30 Ship the built-in gateway's wheels inside the desktop release (recommended and implemented)

- The pinned set is AEP's verified lock: 106 wheels for CPython 3.12 win_amd64, LiteLLM 1.94.1 without the `proxy` extra plus that extra's other requirements, without `litellm-enterprise`. Pins with SHA-256, PyPI path, size and SPDX license are in `config/runtime.pin.json` `llmGateway`, following the existing SearXNG and data-pack convention.
- **Sizes (measured from the pinned wheels):**
  - Wheels: 141.2 MB compressed. Unpacked: 435.3 MB in 13,019 files. Deepest file is 128 characters below site-packages.
  - Option A, bundled offline in the desktop release: the setup file grows by about 141 MB, because wheels are already compressed and LZMA gains almost nothing (the latest local desktop setup build is 240 MB, so about 381 MB). The installed release folder grows by 141 MB. The gateway runtime adds about 450 MB in the gateway home on PCs that install it.
  - Option B, download from PyPI at install time with hash pinning: the setup file is unchanged and each installing PC downloads 141 MB. The embeddable Python has no pip, so setup would need its own downloader. Behind the owner's TLS-intercepting proxy the download fails unless the company CA is configured for Node or Python. The same runtime size applies.
- Measured on 2026-11-30 with `build:desktop` (version 0.0.0): setup file 360.2 MiB (377.7 MB), installed 868.3 MiB. The earlier local build without the wheels was 228.8 MiB (239.9 MB).
- A smoke test with the real wheels and the bundled embeddable Python, against a fake upstream on port 4317, built the runtime in 18 s; the gateway served after 60 s. Models, chat, Anthropic streaming with empty `choices` chunks, key rejection, test and stop all worked, and the log held no key, no token and no raw.githubusercontent.com fetch.
- **Decision: option A.** Reasons: it works offline and behind the proxy, it matches AEP and the B0 data pack, and the wheels are verified twice (release manifest, then `wheels.json` before unpacking). The setup file growth is the accepted cost.
- Rejected: option B, because of the proxy, and a separate gateway pack zip next to setup. The side pack would keep the main setup small for PCs that already have a gateway, but it adds a second artifact to distribute. It can be revisited if setup size becomes a problem.
- Implementation:
  - `scripts/release/llm-gateway.mjs` copies the wheels unmodified to `vendor/llm-gateway/wheels/` and writes `vendor/llm-gateway/wheels.json`, for the desktop flavor only.
  - The release scan treats `.whl` under `vendor/` as binary.
  - `apps/adapter/src/llm-gateway/runtime.ts` checks each SHA-256, maps `.data/purelib|platlib`, skips `.data/scripts`, refuses unsafe names and paths over 259 characters, builds beside the old runtime and swaps it in.

## 2026-11-30 Built-in gateway license check

- Checked all 106 pinned wheels with `classify` from `scripts/release/compliance.mjs`: 98 permissive, 4 weak copyleft (certifi MPL-2.0, orjson MPL-2.0 AND (Apache-2.0 OR MIT), soundfile BSD-3-Clause AND LGPL-2.1-or-later for its bundled libsndfile, tqdm MPL-2.0 AND MIT), 3 unknown to the category table, and 1 strong-copyleft term.
- Added to `config/license-allowlist.json` for owner review:
  - email-validator 2.3.0 (Unlicense), regex 2026.7.19 (Apache-2.0 AND CNRI-Python) and RestrictedPython 8.4 (ZPL-2.1). All three are OSI-approved permissive licenses.
  - numpy 2.5.1: the same official wheel composition as the approved numpy 2.5.5, with the GCC runtime under GPL-3.0-or-later WITH GCC-exception-3.1.
- `classify` now ignores parentheses, so `MPL-2.0 AND (Apache-2.0 OR MIT)` is classified instead of reported as unknown.
- The tokenizers wheel ships no license file. `scripts/release/licenses/tokenizers.license` carries the Apache-2.0 text with a header naming the upstream.
- litellm-enterprise (LicenseRef-Proprietary) stays excluded; a contract test fails if it appears in the pin.
- Components already listed for SearXNG or the data pack with the same name and version are listed once in THIRD_PARTY_LICENSES.md and the SBOM.

## 2026-11-30 Setup integration of the built-in gateway

- Detection order (`findGateway` in `scripts/windows/gateway-handoff.ts`):
  1. the handoff file;
  2. AEP's home (`gateway.env`, or an absolute `secrets_file` in its `gateway.json`, plus the port);
  3. OEP's home;
  4. `http://127.0.0.1:4000/health/liveliness`.
  `prepare` still probes the health route first as before; any hit means `detected`. `apply` reads only the `LITELLM_MASTER_KEY` line from the found key file and stores it in Credential Manager through the existing handoff code.
- **`oep-gateway.json`** (strict; unknown fields are rejected):
  - `formatVersion: 1`;
  - `upstreamUrl`: https, with no user name, query or fragment;
  - `models[]`: names, or `{name, upstream}`;
  - `defaultModel`, `authentication: "windows-integrated"`, `port` (default 4000) and `allowLan`.
  Missing file: the gateway is installed without an upstream, and Settings asks once. Invalid file: the gateway is installed the same way and the result is `builtin-config-invalid`.
- When `prepare` returns `pack-absent` and the release carries `vendor\llm-gateway\wheels.json`, `Install-OEPDesktop.ps1`:
  1. asks the LAN question. Interactive installs show a Yes/No message box in zh-TW or en, defaulting to No unless `allowLan` presets Yes. NSIS passes the new `-Silent`, and silent installs take `allowLan` only.
  2. runs `install-builtin`: runtime, `init`, LAN, logon task, first token refresh, then start.
  3. hands `installer-ok` to the unchanged apply step. The install result goes to `gateway-builtin.status` for Doctor.
- Every step fails soft. OEP always installs, and the most important open item is reported in this order: invalid config, LAN declined or failed, upstream needed, sign-in pending, installed.
- On an upgrade where a gateway is detected and OEP's own runtime exists, setup runs `refresh-builtin`: it always refreshes the package files; when `wheels.json` changed it stops the gateway OEP started, rebuilds the runtime and starts it again, even when the rebuild fails. The key, settings and logon task are kept, and a gateway without an OEP runtime is left alone. The result is logged only.

## 2026-11-30 LAN option and Settings card implementation

- **LAN rule:**
  - One rule named `OEP-LLM-Gateway-LAN`: inbound TCP on the gateway port, `-Profile Domain, Private`, `-RemoteAddress LocalSubnet`, added by `scripts/windows/Set-OEPGatewayFirewall.ps1`.
  - A non-elevated PowerShell starts that helper with `Start-Process -Verb RunAs -Wait`. A declined UAC prompt (ERROR_CANCELLED, 1223) keeps loopback and is reported. Turning the option off switches the listen address back to loopback even when removing the rule fails.
  - Tests use fake runners only; nothing in the code calls netsh.
- **Settings card** (Settings > LLM Provider > Built-in LLM gateway):
  - It shows serving, starting, stopped, not ours or absent, the sign-in expiry in whole days, LAN exposure and the firewall rule state.
  - Buttons: Start, Stop (only ours), Test, Renew sign-in, the LAN switch, and the upstream form when no upstream is configured.
  - Routes: `GET /api/settings/llm-gateway` and `POST /api/settings/llm-gateway/{start,stop,test,refresh,lan,upstream,copy-key}`. The service is created only in an installed Windows release, or when a test injects one, so tests never touch a real gateway home.
- **"Copy key for another computer"** puts the key on this computer's clipboard through PowerShell's standard input (`Set-Clipboard`). The key never reaches the page, a response, a log or a command line. Rejected: returning the key for `navigator.clipboard`, because OEP never sends stored keys to the page.
- **Doctor** gateway area adds `builtinSetup`, `builtinState`, `builtinOurs`, `builtinTokenDays`, `lanExposed`, `firewallRule` and `builtinRefresh`, all from fixed value lists.
- **Chat:** a refused loopback connection asks the built-in gateway whether it is stopped or still starting, and the turn says "The local gateway is not running / still starting" with a pointer to the Settings card. Otherwise the existing "restarting" text stays.

## 2026-11-30 Generate Sales OI from a Word SOP (1.0.22)

- Chat projects ordinary DOCX body text and inline image descriptions. Image pixels, selector discovery from screenshots and real company sign-in still require owner validation. The builder trial can bind a selected synthetic XLSX attachment to a Workflow upload parameter and records its digest in the evidence.
- The general Office write step updates one range of an existing workbook. The Sales OI workbook step reuses the existing Excel mapping reader, cent reconciliation and eight-sheet writer. It can create a new file under an owner-granted folder or return a Workflow download. It keeps CRM and mapping rows out of stored step logs and checkpoint continuations.
- Both the builder trial and the owner preview use synthetic order rows. A generated browser step that types or clicks a submit control runs only after the owner answers the checkpoint in a real run. The workbook accepts EUR, USD and TWD. Other currencies and missing owners retain the same flags and sheets as the hand-built Workflow. The two Workflows share the layout and calculations. The hand-built version reads fixed local profile values and previews the live CRM. The generated version takes run inputs and previews the synthetic calculation.
- Real tenant controls, SSO and full-year volume still require [company PC acceptance](design/COMPANY_WORKFLOWS_LIVE_TEST.md#1022-由-sop-產生-sales-oi-工作流程的實機驗收). The generated version uses the standard Workflow row-data and time budgets. The builder's existing secret scan still rejects private IP literals and internal hostname patterns in checked drafts.

## 2026-11-30 External helpers run directly as the owner, without AppContainer isolation (owner decision)

- On a fresh colleague PC, 「使用 Claude 訂閱帳號登入」 was disabled until an administrator ran `Setup-OEPExternalHelper.ps1` to set up AppContainer isolation. The owner chose to drop the isolation requirement.
- From 1.0.23, Claude Code, Codex, Cursor Agent and Gemini CLI run directly under the owner's account, like the owner running them in a terminal:
  - in the project folder;
  - with no admin setup step;
  - sign-in works as soon as the CLI is installed.
- Also removed: the classification text and blocks ("機密資料會被擋下", "嚴格模式僅允許公開資料").
- Kept: secrets are never sent to the model or logged, and the owner starts each helper.
- `Setup-OEPExternalHelper.ps1` and the isolation code may stay as an optional hardening path, but nothing depends on it.

## 2026-11-30 How external helpers run directly (implementation of the owner decision above)

- **Isolation path removed, not kept as an option.** `Setup-OEPExternalHelper.ps1`, `Uninstall-OEPExternalHelper.ps1`, `external-helper-job.ps1`, `external-helper-setup.ps1`, `external-helper-native.cs`, the Doctor "prepare helper setup command" screen, its HTTP endpoint and the `oep_doctor_prepare_helper_command` chat tool are gone.
  - Reason: keeping them as an optional mode meant keeping the pinned-executable protocol, the helper account, its credential store and their tests alive with nothing depending on them. The owner asked for the simpler result.
  - Rejected: an optional "hardened mode" switch. It would bring back a setting and a second code path that most PCs never use.
- **How a helper starts.** `apps/adapter/src/runs/external-direct.ts` finds the CLI and runs it as a normal child process under the owner's account.
  - Discovery order: the configured path (user environment variables `OEP_CLAUDE_CODE_PATH`, `OEP_CODEX_CLI_PATH`, `OEP_CURSOR_AGENT_PATH`, `OEP_GEMINI_CLI_PATH`), then the providers' usual install locations, then `PATH`. Tests and the packaged desktop test use the configured path only, so they never start a CLI installed on the test computer.
  - `.cmd` launchers (npm, Cursor) start through `cmd.exe` with each argument quoted and escaped, so the fixed helper arguments arrive intact.
  - The environment is the owner's own, minus OEP's variables (`OEP_*`, `OPENCODE_*`, `LITELLM_*`, `NODE_OPTIONS`, `NODE_TEST_CONTEXT`, `ELECTRON_RUN_AS_NODE`), so gateway credentials never reach a helper. Helpers share the owner's own CLI sign-in, as in a terminal; signing out in OEP also signs out the terminal CLI.
- **Where it runs.** Work runs in the run's work folder under OEP's data folder, which holds the selected project files. The existing change collection and project review/apply flow is unchanged.
  - Rejected: running in the real project folder. It would bypass the project's write-review rules and the change list the owner reviews. In direct-mode projects the changes still land in the project folder.
- **Supervision.** Checks still run one at a time, with deadlines (20 s per probe, 170 s per sign-in, the helper's own limit per run) and a 200,000-byte output limit.
  - Runs and sign-ins start inside a Windows Job, through `scripts/windows/helper-process-job.ps1`, that is used only for cleanup. When the CLI ends, its leftover processes are ended; when OEP stops the wrapper, the whole tree ends.
  - Short probes start directly and are ended with `taskkill /T` on timeout, so status checks stay fast on slow PCs.
- **Sign-in.** It uses each CLI's own login, which opens the browser or prints a device code. The dialog still shows the same link or code. The buttons are enabled as soon as the CLI is found. The Claude terms confirmation is still needed to enable the Claude helper, but no longer to sign in.
- **API keys.** Codex keeps its key itself (`codex login --with-api-key`, key on stdin). Claude Code, Cursor and Gemini read `ANTHROPIC_API_KEY`, `CURSOR_API_KEY` or `GEMINI_API_KEY` from the owner's environment, as in a terminal. OEP no longer stores those keys.
  - Rejected: storing them in Windows Credential Manager. The only synchronous store spawns PowerShell on every status check.
- **Gemini status and sign-out.** Gemini CLI has no such commands, so OEP reads and removes `oauth_creds.json` and `google_accounts.json` in `.gemini` under the owner's profile (or `GEMINI_CLI_HOME`).
- **Classification.** Helper paths no longer refuse unclassified or confidential labels, the strict mode setting, its endpoint and its UI are gone, and the helper workspace has no classification control.
  - Content holding a key, token or credential file name is still refused, with the new code `external-secret`.
  - The general classification labels (attachments, references, projects, vaults) are left as they are for other features.
- **Status.** The helper status no longer has `isolation`, `pinnedVersion` or setup issues. It reports `installation`, `version`, `login` and an optional `issue` (`timeout`, `failed`).
  - Doctor reasons are `not-found`, `signed-out`, `timeout` and `failed`. With no launcher at all (tests, other platforms), the error is `external-helper-unavailable`.

## 2026-11-30 Remove the 1.0.18–1.0.21 gates (implements the owner directive above)

Branch `t3/remove-gates-detect-gateway`. Every item was found in code, then removed or opened. Tests were changed to the new intended behavior; each commit message names the changed expectations.

**Removed or switched open**

- **Host grants (B1-A).** Office steps, Office chat tools and the Sales OI report folder take any absolute local path (drive or UNC). There is no grant step, no grant creation in Settings or over HTTP, and no per-permission checkbox at Workflow install. The folder deny list (OEP, Windows and Program Files folders) no longer applies to paths. The grants table stays because 1.0.21 Workflows may name a permission ID with a relative path: those IDs still resolve, and Settings → 本機工作台 lists them for removal.
- **Office confirmations.** Workbook writes and Outlook drafts run without a confirmation, in chat (no proposal card) and in Workflows, also unattended (chat turns and schedules). An optional `consent` of false still skips a change. Office tools are offered to every assistant with the Office Skill (not only Gateway assistants) and no longer mark the chat confidential. Office Workflows may mix Office with OCR, fields and website steps; their outputs are no longer hidden from chat callers; model steps in them no longer require the Gateway. Kept: Outlook only saves drafts; workbook writes save a backup beside the original.
- **Agent terminal (B1-C).** No confirmation codes. A changing Python command runs on the first request; its edits follow the project setting (direct apply or review), like other project changes. New `cwd: "folder"` runs any normal program in the bound project folder as the owner, without a shell for executables (`cmd /d /s /c` only for `.cmd`/`.bat` shims), with standard Windows variables only. Kept: never elevated (`runas`, `sudo`, `gsudo`, `psexec`, `-Verb RunAs`), never Invoke-Expression style download-and-run (`iex`, encoded PowerShell, a download piped to a shell); output redacted and token shapes masked; the isolated copy stays for Python because the sandbox is what makes `-c` and unittest safe to stage as proposals.
- **Workflow website steps (B1-B).** No origin allowlist: steps run under a new Edge policy `open` (any http/https host, intranet included, resolved by the operating system). `web.origins` is optional and only listed in the install review together with the sites of fixed `open` addresses. Submitting steps need no earlier checkpoint. Kept: `file://` and other non-HTTP schemes, credentials in URLs and service workers are refused; a preview only plans a submission.
- **Classification.** Labels stay stored, shown and inherited but never block: web tools, browser speech, channel progress and custom MCP tools in conversations with confidential sources; confidential projects for project turns, the terminal and delegation; attachments under confidential locations; relabelling a reference; external helpers with confidential or (strict mode) unclassified sources; BI AI assist on another provider; plugin model calls, mailbox and BI extraction; the Gateway OCR image model for non-Gateway assistants (`engine: "local"` still keeps OCR local).
- **Draft scans.** The builder's check of the owner's Workflow, Skill and SOP drafts keeps the secret rules (keys, tokens, embedded credentials, configured secret values) but no longer flags private IPv4, IPv6 unique local addresses or internal hostnames (`detect(..., { network: false })`). `npm run scan` keeps every rule.
- **Proposal and consent cards.** The card is still the owner's click. Fetching a Skill, Workflow or knowledge base imports it in the same click; installing a built Skill and a mirrored wheel no longer open a second dialog; creating a project no longer needs the permission checkbox (`confirm` is optional on the server). Install URLs may point to intranet hosts (still HTTPS).
- **Workflow Approve and Run** in Capabilities no longer open a second confirm dialog.
- **Relay.** A completion that calls a tool the turn does not offer, an unenabled Skill or unreadable arguments no longer fails the turn with 422: the calls are dropped (never run) and the turn ends with a short note. The nonce, model and live-scope checks stay; compaction is already off (2026-11-30 decision above). No other relay check rejects a turn that OEP started.

**Kept on purpose**

- Secrets: relay redaction, `blockedExternalName` and `blockedExternalText` for helpers and the sandbox, terminal output masking, the builder's secret rules and `npm run scan`.
- The owner's explicit click before OEP installs or runs something: chat proposal cards, Workflow preview and Approve, the plugin install dialog.
- Outlook drafts are never sent. HTTPS for proposal downloads. Scoped relay nonce and live checks (they tie model calls to an owner turn).

**Found and left for the owner (same kind, not in this change)**

- Plugin install dialog permission checkboxes.
- The assistant editor's project-folder checkboxes (`agents.js` still asks for both ticks when a folder changes; the server no longer requires them).
- BI AI assist's `confirm` flag for another provider, and the per-run owner confirmation of external helper delegations.
- Agent browser submission confirmation codes (`browser-tools.ts`).
- Knowledge Git publication and `.oepkb` export refuse confidential vaults; marketplace publishing refuses private addresses and paths. Both send data off the computer.
- Model-initiated web reads reach public addresses only (2026-11-28 dedicated Edge design).
- Vendored Skill notes still describe the narrower terminal; the Sales OI report keeps its checkpoint (business flow); delegation to project assistants still requires them on the Gateway.

## 2026-11-30 Detect a hand-installed LiteLLM gateway (1.0.22)

- Setup and Settings → 模型提供者 → 「偵測本機 Gateway」 use one module, `apps/adapter/src/llm-gateway/detect.ts`. Order: handoff file, AEP's gateway home, OEP's gateway home, then local signals, then the health route alone.
- Signals (one read-only PowerShell query, 30 s cap): a process whose command line has `--config <dir>\litellm-config.yaml` and that (or its worker or launcher) listens on the gateway port (`--port`, default 4000), or a scheduled task whose action runs a `.ps1`/`.py`/`.cmd`/`.bat`/`.vbs` script inside such a folder. The folder must also hold `.env`.
- Only the `LITELLM_MASTER_KEY=` line is read. The key goes to Credential Manager through the existing Gateway credential path. The base URL is always `http://127.0.0.1:<port>`. A handoff file without the key is written (only when none is valid) so later upgrades find the gateway directly.
- Settings stores the connection and restarts OEP; "not found" and "key unavailable" are shown without restarting. Tests use fake process, listener and task lists with temp folders; the setup fixture test passes homes without signals so it never reads the test computer's processes.

## 2026-11-30 License allowlist and OEP uninstall (owner decisions)

- The owner accepted email-validator 2.3.0 (Unlicense), regex 2026.7.19 (Apache-2.0 AND CNRI-Python), RestrictedPython 8.4 (ZPL-2.1) and numpy 2.5.1. The allowlist entries now say "owner accepted".
- Uninstalling OEP leaves the built-in gateway's logon autostart on, because other computers may use that gateway. No code change; the current behavior stays.

## 2026-11-30 Remove the remaining gates for 1.0.23 (implements the owner directive above)

Branch `t3/integ-1023` (main 1.0.22 + external helpers without isolation + Sales OI from SOP + terminal colors, merged with `t3/remove-gates-detect-gateway`). It finishes the list that the "Remove the 1.0.18–1.0.21 gates" entry left for the owner. Each commit message names the tests whose expectations changed.

**Removed or switched open**

- **External helpers.** No per-run confirmation (`confirmEachRun` is gone from settings, ledger and page; new delegations are queued at once, and delegations queued for confirmation by an older version can still be confirmed). No Claude Code 「已確認條款」 (`termsConfirmed`) before enabling. No enable warning (`warningAccepted`). A helper chat turn with project files no longer answers `external-confirm-turn`, and Telegram has no `/confirm` step. A read grant left by the removed helper account no longer blocks status, sign-in or delegation (`external-project-access-review`). A confidential project may pick a helper in the project dialog. Old pages may still send the removed fields; they are ignored. The DB columns stay; `terms_confirmed` is written as 1 for Claude only because the table's CHECK still ties it to an enabled Claude row.
- **External helpers preview.** `externalAgents` now defaults on in every build, colleague previews included; a saved choice is kept and the owner can still switch it off. Another branch is reworking the preview toggles; this only changes the default.
- **Assistant editor.** The project-folder 「我同意上述資料夾權限」 and direct-write checkboxes are gone (the server stopped requiring them in 1.0.22); a read-only binding asks for write access again on every save.
- **Plugins and Marketplace installs.** The Install click grants what a plugin declares: no consent checkbox in the review dialog and no consent flag in `PluginRegistry.install` or the routes (an old `consent` field is ignored). The Marketplace no longer asks `window.confirm` before installing or fetching, and the MCP dialog has no consent checkbox.
- **BI and Skill assistant.** Another provider needs no "send to external helper" checkbox and is offered for confidential sources too (`externalAllowed` is gone).
- **Agent browser.** `oep_browser` submit and `oep_web_test` submit steps need no owner approval code; `SubmitApprovals`, the confirmation-code store, the chat notice and the `browser-submit` attention item are removed. Click and Enter still refuse a control that sends data, so a send is always the explicit submit action (error renamed `browser-use-submit-action`).
- **Model web reads.** Web read, rendered read, agent browser and web test reach public and intranet hosts (private and link-local addresses, unique local IPv6, single-label and internal names), resolved by the operating system. Rejected: allowing loopback too, because a page or model could then call OEP, the LLM Gateway or other local services (see kept).
- **Knowledge.** `.oepkb` export needs no confidential confirmation; importing a confidential edition from the Marketplace or a Git subscription is accepted; Knowledge Git configure, prepare, publish and the edition projection no longer refuse a confidential vault (replaces D6). The label still travels in the manifest and stays sticky.
- **Marketplace publishing.** Confidential knowledge may be submitted; the classification checkbox is gone; the owner's own content may name intranet hosts, private addresses and local paths (`detect(..., { network: false })`, no Windows path rule).
- **Second confirmations after a click.** Workflow revision "suggest" (send the draft to the model), SOP-to-Workflow generation, Skill revision approve-and-install, trusting a custom MCP executable, and allowing a knowledge base's evidence to reach the model (knowledge page and Marketplace).
- **Scheduled tasks.** One Save approves every action the plan lists; the preview token and the "Approve selected actions and save" step are gone. An explicit, narrower `approvedEffects` list from the API is still honoured (those actions wait for the owner during the run). Schedules saved earlier keep their recorded actions until saved again.
- **Vendored Skill notes.** The OEP notes in 11 vendored Skills (hashes updated in `third-party-skills.json`) now describe `oep_terminal` with `cwd: "folder"`; agent-browser, web-test and oep-office-automation describe intranet reach, submits without codes and Office without permission IDs or confirmations.

**Kept on purpose**

- Secrets: relay redaction, `external-secret` (`blockedExternalName`, `blockedExternalText`), `knowledge-package-sensitive`, the Marketplace credential and key checks, the builder's secret rules, terminal output masking and the public-repo `npm run scan` with every rule.
- The owner's click or request starts every install and run (chat proposal cards, Workflow preview and Approve, plugin Install, Marketplace Install, Save on a schedule).
- Outlook only saves drafts. The relay's nonce, model and live-scope checks tie model requests to an owner turn.
- Model web access never reaches this computer's loopback addresses or `localhost` (protects OEP's own API and the LLM Gateway).
- Confirmations before something irreversible or outward: delete, remove, uninstall, discard, cancel, sign out, withdraw, resend, Knowledge Git publish, BI knowledge publish, and the Marketplace submission authorization and confirm.
- The plugin compatibility override for a plugin outside its declared OEP range.

**Found and left for the owner (same kind, not changed here)**

- Knowledge model consent per edition: an installed or Git-followed edition is not readable by assistants until the owner allows it (D7 asks again for each new edition unless auto-follow is on), and a confidential update drops the vault from assistants' reads.
- Classification labels cannot be lowered from confidential (attachments, references, vaults, BI scopes, Workflow sources). They no longer block work but still cannot be relabelled.
- The 「啟用超過 20 個 Skill」 warning, the "open this link in your browser?" prompt in the document preview, and the Telegram sender allowlist (it decides who else may message the bot).
- Scheduled runs cannot use the agent browser; delegation to project assistants and engineering Workflows still require Gateway assistants; Skill revisions must be checked and Workflows trial-run before Approve.

## 2026-11-30 Remove five more 1.0.23 gates

- **Knowledge editions.** Indexed publications are available to the configured model immediately, including local and CLI imports, Marketplace assets and verified Git updates. This supersedes D7. Existing assistant bindings follow the active edition. Git signature verification, query windows and offline leases still apply. The BI draft option controls conversion and benchmark suggestions. The legacy `--allow-model` import flag is accepted for older scripts.
- **Classification.** Owners can edit workspace, attachment, reference, knowledge-vault and BI labels in either direction. Imports can seed a vault label. An explicit owner edit persists across editions.
- **Skills.** The assistant editor enables Skills immediately regardless of the number already enabled.
- **Document previews.** Clicking an external HTTP or HTTPS link opens the default browser directly through the existing preview route.
- **Scheduled runs.** Instructions can use the agent browser and web-test tools when the corresponding Skills are selected and web reading is enabled for the assistant. The run uses the same browser target checks as interactive chat.
- The Telegram sender allowlist controls bot access. The relay binds requests to an owner turn. Model web tools block loopback, and secret protections apply. Outlook saves drafts. The owner starts installs and runs and confirms deletion, discard, uninstall and external publish.

## 2026-12-01 Live acceptance suite becomes a regular release test (owner request)

- Every release runs the live acceptance suite (`docs/validation/live-acceptance.md`, runs A1–A7) on the company test PC through the installed GUI, after the automated gates and before the owner gets the build. The runs:
  - BI Knowledge end to end;
  - SDE weekly report;
  - business cards and organization chart;
  - Sales OI from SOP;
  - Sales OI pivot;
  - MXO MCP;
  - coding capability.
- Real inputs stay on the test PC, named in a local `%USERPROFILE%\OEP-acceptance.json` that is never committed. Reports are structural only.
- Any extra click, prompt or setting that blocks a run counts as a defect, per the no-gates directive.

## 2026-12-01 Cursor SDK cannot be bundled; install Cursor on the owner's click instead

- `@cursor/sdk` 1.5.2 (npm) is licensed "© Anysphere Inc. All rights reserved. Use is subject to Cursor's Terms of Service". OEP cannot redistribute it inside its installer. T3 Code presumably ships it under its own agreement with Cursor.
- The SDK signs in with a Cursor API key (`CURSOR_API_KEY`), not the subscription browser login the CLI offers.
- Decision: when the owner enables Cursor Agent or Gemini CLI and the tool is missing, OEP offers a one-click install.
  - Cursor: the official installer, which installs the CLI so subscription sign-in works.
  - Gemini: `npm install -g @google/gemini-cli`.
  - The SDK route stays possible later as a per-user download with an API key entered through secure secret entry, if the owner prefers API keys.

## 2026-12-01 Install missing external helpers from Settings and Doctor

- Windows discovery checks the configured path first, then known locations, then PATH. It accepts PowerShell launchers and verifies generic `agent` PATH entries by a Cursor version or installation folder. Gemini discovery includes nvm, Volta and pnpm.
- A missing Cursor Agent or Gemini CLI opens a Traditional Chinese or English install dialog when the owner turns on the helper. Settings rows and the helper's Doctor details open the same dialog. Clicking Install starts the official Cursor Windows command or runs Gemini's npm install with the npm next to the user's Node.js. If Node.js is missing, the dialog links to the official download.
- The installer runs as the owner and has a three-minute deadline. The dialog reports progress and shows a short redacted output tail on failure. On success OEP rechecks the CLI, shows its version and offers sign-in. If the owner opened the dialog by turning on the helper, OEP also saves that choice after a successful recheck.
- Tests use fake installers and CLIs. API coverage checks progress, rediscovery, failure redaction and the Node.js prerequisite. Chromium covers both locales and the shared Settings and Doctor action.

## 2026-11-30 BI card review bulk buttons and publishing on 1.0.23 (owner report, not reproduced)

Branch `t3/fix-bi-review-publishing-convert`.

- **What was checked.** The owner's screen (12 new record cards, all 12 excluded and all 12 selected; 套用選取卡片, 刪除選取卡片, 清除選取 and 選取篩選結果 without effect; publishing failing afterwards) was replayed with real pointer presses, not `element.click()`: from the Knowledge review list and from the BI page, at the owner's window size (about 1333 × 795 CSS px) and from 600 to 1480 px, in headless Chromium and in Electron 45.5.0 with the desktop shell's exact window settings (sandbox, `oep` partition, `safeDialogs`, preload). Every bulk button changed the selection and the decisions, hit-testing found no overlay, and approve and publish worked. Main's `test:e2e:bi-plugin` passed 11 of 12; the failure was a stale test count (below), not a product fault.
- **No breaking commit.** `card-review.js` last changed on 2026-11-29 (a49d5f1, before 1.0.20), `review.js` and `bi-publication.js` on 2026-11-27; the server's card decision, approval and publish code and the review routes are unchanged since 1.0.20. The 1.0.22/1.0.23 gate removals (7c2abcb, 787014e, 583909d, ef62c76, a3d4241 and the merge 0bcc090) touch no review or publish code, and web assets are served `no-store`, so no mixed old/new modules after an upgrade.
- **Fixed anyway (two real ways a click had no effect).** Apply and exclude returned silently while a domain or Markdown save on the same review was running (that save marks the review busy without disabling the toolbar); the click now waits for it, and when that save redraws the review the new workspace applies the decision. A review changed elsewhere (newer version, changed source or published base) made every save fail against the page's old version until a reload; a refused save now reloads the review, keeps the selection and says so. Publishing stays one click on 發布 with the existing confirmation; no step was added.
- **Open, needs the owner's screen.** (1) The text under the toolbar or under 發布 after the failed click. (2) Desktop only: the shell sets `safeDialogs: true`, so from the second `confirm()` on Electron offers "Prevent this app from creating additional dialogs"; once ticked, every later `confirm()` returns false without a dialog until OEP restarts, so 發布 (and delete or discard confirmations) do nothing. Recommendation: drop `safeDialogs` (OEP's dialogs come only from the owner's own clicks), or move the BI publish confirmation into the page. Not changed here because it is not shown to be the cause. (3) Whether the BI 資料處理 assistant or another window changed the same knowledge base at the time.
- **Test counts.** a828e88 removed one of the three Settings → About preview choices; the browser gate's geometry check still required three and now requires two. 583909d made the Skill assistant test call the external helper three times (labels no longer block) but kept `helper.launched.length === 1`; it now expects three.

## 2026-11-30 Convert files and whole folders on the BI page

- **Picking.** The Convert step keeps the browser file field (now also .docx, .pptx, .xlsx, .doc, .ppt) and adds 「選擇檔案…」 and 「選擇資料夾…」 on OEP's native Windows picker (`Pick-OEPLocalReference.ps1`, new `bi-sources` purpose with a supported-types filter). The server keeps the picked paths in the page grant; the page gets a handle and the names and never sends a path back. No new setting, permission or confirmation.
- **Office formats.** DOCX, PPTX and XLSX are projected to text on the host by the reader chat attachments already use (`workers/office/xlsx_to_text.py`: Word paragraphs as in the SOP work, workbook rows) and then cited as text, so the installed BI plugin needs no update. PPTX uses the standard library: slides in show order, one block per slide (so one cited passage per slide), image descriptions and speaker notes; embedded chart workbooks are allowed in decks and never opened; external relationships other than hyperlinks are still refused. Rejected: python-pptx (a new wheel with its license and bundling review for what a few lines of XML do) and a plugin worker change (would need a plugin release for every installed BI plugin).
- **Legacy .doc and .ppt.** OEP's Office path automates Excel and Outlook only; there is no Word or PowerPoint conversion. Each file is reported as 「不支援的舊版格式」 with the advice to save it as a current Word or PowerPoint file. A COM path can be added later.
- **Folders.** `workers/files/walk_sources.py` walks the picked folders depth first in name order: Windows hidden and system attributes, dot names and Office lock files (`~$`) are skipped, every reparse point (symbolic link or junction) is reported as skipped and never entered, so the walk cannot leave the picked folder; each file is checked again with `lstat` and `realpath` before it is read. Limits: 2,000 entries (the rest are reported), 32 levels, 10 MB per file as before.
- **Running.** `SourceBatch` converts one supported file at a time through the normal Convert step (`mode: step`), so each file is its own source run, and polls each run to its end. The page polls progress every 0.6 s and shows a progress bar, the current file, a stop button, a result row per file (converted, skipped with reason, failed with the document issue; first 200 rows and a count) and a converted/skipped/failed summary. One batch runs at a time and survives a renewed page token. Files from a folder are named by their path inside it; re-choosing the file by name still reconverts it.

## 2026-12-01 Verify Gateway handoffs and preserve the paired workbench

- Desktop setup and the explicit Detect action check the current address and key first. A successful model listing keeps the current settings. Adopting a local candidate requires a loopback health response from the same origin and an authenticated model listing. An unavailable candidate leaves the saved settings intact.
- Setup invokes handoff apply after installation when the data root has no recorded attempt. The service reads the status for display and Doctor. The first-run dialog calls Detect on a button click. In the affected build both write paths could persist a dead local candidate and the Detect path would then restart the workbench. The acceptance record does not identify what invoked the later write.
- A Gateway restart keeps the loopback listener and its in-memory browser pairing. The existing browser tab reloads when the replacement runtime is ready. The desktop shell reloads the same origin.

## 2026-12-01 Ingest folder batches together and cite undated Git cards

- Successful conversions in a single selection can feed one ingest, benchmark and review. The combined build records the source conversion revisions and keeps per-file evidence references. Failed files stay in the conversion results.
- Git retrieval uses a mapped event date when the card provides one. An undated card uses the edition's publication date. Both use the same UTC window. The Git remote name distinguishes an installed edition in Knowledge and assistant choices.
- A benchmark with no configured questions displays as unconfigured. Knowledge and Git publishing run on the publish click. Composer thumbnails are 72 px and removing a newly uploaded draft attachment also removes it from the session.

## 2026-12-01 Convert Office seminar files and use existing Workflow credentials

- BI native file and folder selection accepts Office Open XML files up to 500 MiB. The converter seeks within the open file, projects slide text, image descriptions and speaker notes, and leaves embedded media unread. It bounds the XML, slide count and extracted text. BI reports the applicable size limit, an unreadable or unsupported file, or a conversion timeout per source.
- OEP reads the main data stream of files with NTFS metadata, including tagged sales mapping workbooks and files in the project viewer. Path and reparse checks still apply. When helper changes are collected, only each file's main data stream becomes part of the result.
- Company Workflow profiles use the configured credential's existing name in the Windows User credential reader. The Gateway uses its separate credential reader. Connector authorization stays in request headers, and echoed secrets are redacted before results enter the Workflow. The run log names the missing weekly-report setting when configuration is incomplete.
- BI folders can be picked using Electron's directory dialog or Windows' modern folder dialog in the browser installation. The BI Convert step also accepts a pasted folder path, including the quoted form copied from Explorer.

## 2026-12-01 Fix seven 1.0.24 acceptance findings (Workflow build, MCP, chat, helpers, contacts)

Branch `t3/fix-acceptance-workflow-mcp`. Findings from the live acceptance run of 1.0.24 on the company test PC.

- **Workflow build timed out at about 110 s (A4).** Cause: the default turn limit was 105 s (maximum 180 s), the Gateway relay cut every model request after 35 s in total, and a stream of more than 4,096 frames (a large Workflow file in a tool call) failed.
  - Default turn limit 30 min (range 5 s–2 h) and 60 tool calls (up to 200). Rows saved by 1.0.24 and earlier carry no format; there the old defaults (105 s, 24 calls) follow the new ones and other values are kept. Rows saved now carry `format: 2`.
  - Progress: model output reaching the relay and running tool calls count as progress. At the limit a progressing turn continues until it has been quiet for a grace period (a quarter of the limit, at most 60 s), and never past twice its limit.
  - Relay: a request stops after 35 s without upstream data or 10 min in total. The frame cap is now 65,536; the 2 MB byte cap still bounds a stream.
  - Builder drafts are already files under `<data>/builds`. A turn stopped at a limit now lists the drafts of that conversation changed during the turn (`partialBuilds` on the run). The chat shows them with 「繼續建置」, which sends a message naming each draft ID so the assistant continues with `oep_build_write` on the same build. The tool description says to pass the build ID to continue.
  - Rejected: an idle-only limit without a ceiling (a looping stream would never stop); raising only the default (a slow Gateway still failed per request at 35 s).
- **Custom MCP trust and restart.** Adding or editing a local server is the owner's own action: OEP records the executable's fingerprint as trusted at save time, and a server saved untrusted by an older build is trusted at the next start. An executable OEP cannot read stays paused with 「重新檢查」. A changed executable (fingerprint differs at use) is still paused, as before.
  - Apply without restart: OpenCode reaches custom tools only through OEP's broker MCP. Every change except grants now rediscovers the custom servers in the running OEP, swaps the broker's custom tools and tickets, and stops the replaced local processes. Verified with the pinned OpenCode: a new granted tool reaches the model on the next turn with no restart and the same pairing (`tests/e2e/custom-mcp-live.ts`). OAuth sign-in completion is applied the same way (at most every 30 s while polled).
  - When only a restart can apply a change, `/api/settings/mcp/restart` now keeps the paired browser session (like Gateway restarts) and the tab reloads itself.
  - Rejected: reconnecting OpenCode's MCP client per location (the experiment showed OpenCode lists the broker's tools again for each turn, so it is not needed).
- **409 turn-pending right after a turn.** The live cause was not reproduced here; the turn stays `running` until OpenCode reports the session idle and the submission is counted, while the reply is already visible. Now one message may wait behind the running turn: it is accepted as `accepted` and the per-session dispatcher order (`serialKey`) runs it next. A further message, a turn still being reconciled (`indeterminate`), and leased runs (delegations, scheduled tasks) still get 409. The composer resends the same message ID quietly for up to 30 s on `turn-pending`.
- **Workflow draft approval.** The owner's Run click on a draft runs it and installs it in the same transaction, recording that run as the approval evidence. Preview and Approve stay as optional steps. Chat and scheduled runs still need an installed Workflow, and an unchanged revision is not installed. Marketplace submission is unchanged.
- **External helpers and the project folder.** Without listed files, a project assistant's helper gets the project folder in its working copy: at most 400 files and half of the 40 MiB helper input budget, leaving out `node_modules`, `.git`, caches, OEP `output/`, secret names (`.env`, keys, `secrets.*`), secret-like contents, links and files over 512 KiB. Listing files still narrows the run. Edits still come back as project changes.
- **Business card export.** Approved contacts (every stored person; pending proposals are not stored) download as vCard 3.0 (RFC 2426 escaping and 75-octet folding) or UTF-8 CSV with a byte order mark. CSV cells starting with `=`, `+`, `-`, `@`, tab or CR get a leading apostrophe (OWASP CSV injection guidance), so phone numbers starting with `+` show an apostrophe in Excel.
- **Stale OpenCode notice after restart.** While a conversation reports OpenCode unavailable, or its state cannot be read, the page checks again after 2, 4 and 8 s, then every 15 s, and clears the notice on the first good answer.
- Not changed, for the owner: the paused state of a local MCP server whose executable changed after it was trusted still needs 「重新信任此版本」.

## 2026-12-01 Verify Windows release archives once

- Desktop setup embeds the published ZIP and its SHA-256. A matching installed version and manifest hash ends setup before ZIP extraction, Gateway setup, stopping OEP, or writing a backup. A pending upgrade journal still enters recovery. Manual maintenance reads the checksum from the published `SHA256SUMS` beside the ZIP.
- Windows tar checks ZIP entry CRCs during extraction. Installation checks the extracted inventory and sizes, then promotes a same-volume directory by rename. When it copies across volumes or a file scanner prevents a rename, setup checks the copied inventory and sizes before publishing. An existing inactive version with matching metadata is refreshed from the verified payload before activation. Backup and rollback retain their integrity checks.
- `/REPAIR` and `-Repair` compare installed files to the original manifest once and stage only missing or mismatched files. The existing `-AllowSameVersion` spelling remains an alias. The repair journal records the replacements and saves the damaged files it replaces, so recovery can complete a partial repair.
- When setup stopped a running OEP, Windows Explorer reopens the version selected by the final installation pointer with the same arguments as the shortcut. Explorer owns the reopened process. The setup log ends with its own path.

A Windows benchmark used a synthetic 7,955-file release, one damaged file for repair, an empty data root, and separate temporary installation roots. Times are seconds. Extraction in the earlier implementation includes archive verification and initial inventory work before the first file progress event.

| Operation and phase | Before | After |
| --- | ---: | ---: |
| Fresh install, archive preparation and extraction | 8.0 | 3.3 |
| Fresh install, source file check | 3.7 | 1.4 |
| Fresh install, copy or rename | 5.4 | 0.03 |
| Fresh install, staged file rehash | 50.2 | Removed |
| **Fresh install, end to end** | **68.4** | **7.6** |
| Upgrade, archive preparation and extraction | 7.6 | 3.5 |
| Upgrade, source file check | 4.2 | 1.7 |
| Upgrade, previous version check | 3.4 | 1.6 |
| Upgrade, backup | 1.4 | 1.5 |
| Upgrade, copy or rename | 5.8 | 0.03 |
| Upgrade, staged file rehash | 58.3 | Removed |
| Upgrade, migration and reconciliation | 1.8 | 0.7 |
| **Upgrade, end to end** | **84.7** | **11.5** |
| Repair, archive preparation and extraction | 7.4 | 2.7 |
| Repair, source file check | 4.5 | 1.5 |
| Repair, installed file comparison | — | 56.9 |
| Repair, copy replacements | 10.2 | <0.01 |
| Repair, staged file rehash | 69.6 | Removed |
| Repair, backup | 1.8 | 2.0 |
| Repair, final rehash or apply | 3.9 | 0.14 |
| Repair, migration and reconciliation | 2.1 | 2.1 |
| **Explicit repair, end to end** | **102.3** | **68.1** |

The 362.8 MiB desktop setup returned in 2.34 seconds with `/S` and a matching pointer in an isolated installation directory. A synthetic NSIS repair smoke test confirmed PowerShell `Start-Process -Wait` returned while the reopened shortcut command remained alive.

## 2026-12-01 Keep progressing OpenCode startup attempts alive

- The PowerShell Job supervisor previously waited 12 seconds for its child record, and the launcher allowed 15 seconds each for the Job record and authenticated HTTP readiness. A cold disk scan could make those timers write a stop request before OpenCode finished starting.
- OpenCode Job startup and authenticated readiness now each allow up to 120 seconds without new progress. Supervisor, worker, child and Job records and new process output renew the wait. The worker writes an empty activity marker and discards the output bytes. MCP probe limits stay in their original path.
- The version probe allows 120 seconds and participates in the existing single retry. Readiness still verifies Windows Job membership, the pinned version, authenticated access, and the unauthenticated 401. An explicit stop cancels readiness and closes the Job before returning.
- Listener ownership, peer ownership and transient HTTP startup responses retry within the inactivity window. Startup allows up to five seconds to observe the connected peer. The regular runtime keeps its shorter peer check. Each stopped attempt writes a fixed reason and its last probe code to `web/launch-*/server-*/startup.jsonl`. Request data, credentials and raw exceptions stay out of that record.

## 2026-12-01 Choose the gateway during desktop setup

- Interactive installs and upgrades show three choices in one bilingual dialog before gateway preparation. The choices are a local-only gateway, a gateway shared on the local subnet, and a remote gateway. Local-only is the fresh default. On upgrade the default reflects the active remote connection or the built-in gateway's saved exposure. When there is another local gateway to adopt, both local choices name it and use its existing network settings.
- Remote setup skips local gateway preparation, package installation and refresh. The current remote option shows only the hostname. With no current remote connection, the data root carries a pending flag that opens Gateway settings on first start. Saving or skipping clears the flag. The Windows setup log records the mode.
- An explicit local selection uses an authenticated model listing to verify the chosen gateway. OEP keeps the prior connection if the chosen gateway is unavailable. Selecting a verified local gateway preserves the remote URL and key in Credential Manager for the **Use saved remote gateway** action in Gateway settings. The installer still records at most one handoff attempt per data root. Later explicit connection switches use the selected local gateway directly.
- Local-only setup binds the built-in gateway to loopback without elevating or modifying a firewall rule. LAN setup adds the Domain and Private profile rule for the local subnet through the existing Windows Firewall flow. If Windows administrator approval is declined, setup uses loopback and reports the outcome on its finish page. Other computers need the gateway key. An unconfigured built-in gateway can be configured in Model Providers and selected after it starts.
- Silent setup preserves the active connection. A sidecar `oep-gateway.json` may specify `mode` (`local`, `lan`, or `remote`), on its own or with the existing upstream configuration. Silent LAN setup attempts the firewall change with the current process rights, keeping loopback if it fails. A silent fresh install without a mode preset still accepts the legacy gateway pack or the legacy LAN preset.

## 2026-12-01 OEP sets no turn limits (owner decision; supersedes the 30 min turn limit)

Branch `t3/remove-chat-turn-limits`. Supersedes the turn limit part of "Fix seven 1.0.24 acceptance findings" (A4: default 30 min and 60 tool calls, progress grace, relay 35 s idle / 10 min total). That entry stays as the record of what 1.0.25 did.

- **Decision.** Long tasks may take a long time. OEP no longer stops a chat turn at a time limit or a tool call count. OpenCode, the model provider or the external helper decides when to give up, and the owner ends a turn with Stop. This covers Main and every other assistant, BI, builder and Workflow building in chat, external helper turns, Telegram turns, scheduled agent instructions and plugin event turns.
- **Removed.** The turn timer, the progress grace (a quarter of the limit, at most 60 s, never past twice the limit), the per-turn tool call counter, the turn extensions for long remote MCP tools, sandbox calls and secret entry waits, the "已停止：達到回合時限" stop path, the `timed_out` outcome of a chat turn, and the reconciliation deadline of twice the limit (the wait for OpenCode's outcome now has no deadline). The settings page keeps only the history limits (recent messages, history bytes) under 「對話歷史」; the tool call and timeout fields and their texts are gone.
- **Migration.** The `web_turn_limits` row keeps its name. Reading a row saved by 1.0.25 or earlier takes the two history values and drops `toolCalls`, `timeoutSeconds` and `format` silently; saving writes only the history values. `POST /api/settings/limits` accepts and ignores the removed fields from older pages.
- **External helpers.** No run deadline and no Claude Code `--max-turns` for chat turns or helper delegations. The helper settings no longer show or apply 「執行時限」 and the Claude turn count; the saved columns stay readable for older data folders and settings revisions, and the settings API accepts and ignores both fields. An external helper delegation reserves 0 ms, and its recorded elapsed time is the full time. BI settings assist still asks a helper for one bounded reply (90 s, one turn) inside the owner's HTTP request; it is a form helper, not a chat turn.
- **Telegram.** A chat turn no longer inherits the intake's 120 s processing deadline once it starts. The deadline still bounds how long a message may wait before it starts, and still applies to knowledge `/ask`, BI intake, plugin intake and Workflows from Telegram.
- **Continue building.** Drafts written during a turn are now listed when the owner stops the turn or the turn fails (before: only at a limit). 「繼續建置」 works as before. Partial assistant text stays in the conversation because it lives in the OpenCode session.
- **Kept, and why.**
  - Relay dead-connection check: a model request stops after 10 minutes without any upstream bytes (was 35 s). There is no total time cap any more (was 10 min). Without the idle check a dropped connection that never closes would keep a turn waiting forever. The stream frame cap (65,536) and 2 MB byte cap stay; they bound buffering, not time.
  - Delegation budgets (owner-set presets: delegations, minutes, model requests and tool calls per delegation and per message, queue time). They bound what Main may hand to another assistant and are configured by the owner in their own settings; a delegated child turn still stops at its delegation's tool budget. They no longer take the smaller of the delegation budget and the removed turn limits.
  - Per-call limits that exist because of OpenCode's broker MCP tool timeout (80 s floor): one sandbox Python or builder trial call from chat stops at 75 s, one `oep_request_secret` wait returns after 70 s. They bound one tool call, not the turn.
  - Workflow run budgets (standard 90 s, 32 steps, 3 model calls; sales orders 600 s), the Python sandbox limits, terminal command timeouts and BI settings assist's 8-exchange conversation cap. None of them caps a chat turn: a Workflow run from chat is one tool call with its own budget.
- **Rejected.** Keeping a very large default limit (still an OEP limit the owner did not want); removing the relay idle check as well (a silent dead connection would hang a turn with no signal except the owner noticing).
- **Known follow-up.** A second Telegram message in the same conversation waits for the running turn; if that turn runs longer than the 120 s intake deadline, the waiting message expires with the usual deadline reply. Not changed here because expiry also protects messages for a binding that changed.

## 2026-12-01 Let the built-in gateway coexist with another local gateway

- Setup choices 1 and 2 install or update OEP's built-in gateway. A fresh PC or a PC with only a third-party local gateway defaults to choice 1. A built-in gateway with LAN sharing defaults to choice 2. An active remote connection defaults to choice 3.
- Choice 3 uses an existing gateway. Setup adopts a verified local third-party gateway via handoff when one is detected. Otherwise it keeps the current remote connection or opens remote Gateway setup on first start. Silent setup with no preset retains its existing behavior.
- A new built-in gateway tries port 4000, then checks 4100–4199 in order. An upgrade preserves the built-in gateway's port while it is running and prefers that port when it is stopped. A port held by another program is skipped. LAN sharing opens the selected TCP port for the local subnet. Setup reports a nondefault port as a number in its finish page and log. The Settings card shows the actual port.
- An explicit built-in selection takes its address, health check and key from OEP's gateway home. OEP verifies the model list before switching and stores the built-in selection without copying the key out of `gateway.env`. The workbench loads the active address and key from that home when it starts. Existing custom and remote connections use their Credential Manager entries.
- If setup cannot connect to the installed built-in gateway, the first workbench opens Settings → Model Providers. The owner can enter the upstream service and model names when those are missing, select **Renew sign-in** to obtain the Windows integrated sign-in and start the gateway, then select **Use this gateway in OEP** after the card shows it running. The same card can install the built-in gateway from the bundled runtime.

## 2026-12-01 Connect OEP to the built-in gateway on first launch

- First launch consumes the local installer handoff even when the gateway is stopped. OEP saves the loopback `/v1` URL on the installed port and the local master key in Credential Manager. A previously selected remote connection remains available through **Use saved remote gateway**.
- OEP starts an installed gateway with a current upstream token. When the selected built-in gateway needs a token, chat and Model Providers show **LLM Gateway needs sign-in**. **Sign in** uses Windows integrated authentication and starts and rechecks the gateway. The upstream address and model names still come from local setup or the built-in gateway form.
- **Edit connection** retains unsaved input while the workbench is open, normalizes typed URLs and saves before testing. OEP shows the background test result after applying the connection. The test has a 10-second deadline across model discovery and completion.

## 2026-12-01 Check helpers automatically and install any missing helper when it is turned on (colleague report on 1.0.31)

- Report: on a colleague PC without the CLIs, Settings → 模型提供者 showed 「尚未檢查命令列程式的安裝狀態」 for Codex, Claude Code and Gemini CLI, their 「啟用」 switches could not be turned on, and the Codex sign-in dialog asked for 「重新檢查」 first. Cause: the adapter checked only enabled helpers at start, the page never checked by itself, and the switch was disabled for an unchecked or uninstallable helper (only Cursor and Gemini could be installed).
- **Checks.** The adapter checks all four helpers at start, enabled or not. Reading the helper list starts a check of any helper that was never checked and reports `checking: true` while a check is queued or running. Opening the provider list (and switching the external helpers preview on there) rechecks every helper; checks still run one at a time. Rows show 「正在檢查命令列程式…」 while checking and poll until done; after a check that could not finish the row says 「無法確認命令列程式是否已安裝」 with the reason. The sign-in dialog checks by itself instead of asking for 「重新檢查」.
- **Switch.** 「啟用」 is always clickable. Turning it on: an installed, signed-in CLI is enabled at once; an installed CLI that is not signed in is enabled and the existing sign-in dialog opens; a missing CLI opens the install dialog, which starts installing at once (no extra confirmation), enables the helper after the recheck finds it, and continues to sign-in. The row's and Doctor's install buttons also start at once; the dialog's button stays for another try.
- **Installers, all per user without administrator rights.**
  - Codex: `npm install -g @openai/codex` with the user's npm. OEP ships no npm (the desktop flavor has no `vendor\node` at all, the browser flavor only `node.exe`), so without npm, or when npm fails, `scripts/windows/install-codex.ps1` downloads the official Windows build from the openai/codex GitHub releases (latest release via the GitHub API, asset `codex-<arch>-pc-windows-msvc.exe.zip` or `codex-package-<arch>-pc-windows-msvc.zip`, SHA-256 checked when GitHub publishes a digest) into `%LOCALAPPDATA%\Programs\OpenAI\Codex\bin`, which discovery searches.
  - Claude Code: the official native installer (`irm https://claude.ai/install.ps1 | iex`). It can print success when its own setup failed, so success also requires `%USERPROFILE%\.local\bin\claude.exe`. If it fails and the user has npm, `npm install -g @anthropic-ai/claude-code` is tried.
  - Cursor Agent and Gemini CLI: unchanged from the 1.0.25 entry above.
  - npm launchers need `node.exe` on PATH, so OEP puts the user's Node folder first on PATH for every npm-installed helper (it did this only for Gemini).
- **Failure reasons.** The installer output is classified as `network` (no connection, DNS, proxy or certificate errors), `blocked` (HTTP 401/403/407, group policy, AppLocker, execution policy), `permission` (EPERM/EACCES/access denied) or `failed`. The dialog states the reason in both locales, shows the redacted output tail as before, and links the provider's manual installation guide on every failure.
- Rejected: bundling npm in the release (adds a third-party package and license review for one fallback); a tarball installer of our own (dependency resolution we would have to maintain); keeping the switch disabled until a manual check (the reported problem).
- Tests use fake installers and CLIs: API (`helper-install.test.ts`, 8 tests: list read starts checks, Codex without npm uses the script, Codex and Claude with npm, Claude fallback, failure reasons, the script against a loopback release with a tampered digest) and Chromium in both locales (`helper-install-browser.test.ts`: page open checks all four, Codex switch → install → detected → enabled → sign-in dialog, Claude network failure with reason, guide link and retry, Doctor install, Gemini Node.js prerequisite). The real downloads were not run.

## 2026-12-01 Import the built-in gateway upstream and verify before switching

- For an unconfigured built-in gateway, setup checks the sidecar beside setup, then AEP's local gateway settings, then the detected LiteLLM configuration. LiteLLM import uses chat models with a common upstream and environment variable reference. The credential stays on the PC in the built-in gateway's token file.
- Keep the active connection while the built-in gateway is pending. If necessary, restore a saved remote connection or adopt a verified local handoff. Apply the built-in selection after its health check and authenticated model list succeed. With no upstream configured, Sign in opens the upstream form. With an address configured, Sign in uses Windows authentication.
- The bilingual gateway choice opens in a foreground taskbar window owned by setup. Local-only setup switches the listener to loopback and uses the existing Windows elevation flow to remove an existing LAN rule. Model Providers shows an enabled rule separately and offers a removal retry. Silent setup uses its existing mode presets and process rights.

## 2026-12-01 Workflow builder reliability after live A4 on 1.0.32 (Sales OI from an SOP)

Branch `t3/fix-workflow-builder-reliability`. Live A4 on the company test PC (1.0.32, gateway model gpt-5.5) built only a placeholder draft (title "Sales workbook test", a one-row fixed sample instead of the CRM read). Its check failed with only "invalid at sales-workbook". The turn ended with 「OEP did not run the requested tool … arguments could not be read」 after 87 model requests, including four relay 502 `invalid-completion`. The hand-built Workflow (A5) worked with the same CRM and mapping.

**Root causes (reproduced offline with the pinned OpenCode 2.3.2 and a synthetic model)**

- **Dead end on a builder call.** The relay issues a ticket for each OEP tool call and runs the tool's own argument check while doing so (`ToolTickets.issue`). When that check failed (a name with upper case or a space, `kind` together with `build`, a trial case name with Chinese text or punctuation, a long `notCovered` item), the relay dropped every call of the completion and ended the turn with the note. The model never learned what was wrong. Pinned OpenCode already answers schema errors and cut-off calls itself and goes on ("Invalid arguments for tool …", "tool.input-incomplete …"), so only the relay ended the turn. `tests/e2e/builder-sop.test.ts` stops after 3 of 10 calls with the old behaviour.
- **502 `invalid-completion` on large writes.** The relay buffers a streamed completion before it authorizes tool calls. It capped the raw stream at 2 MB. A Workflow file in a tool call streams as one frame per token, each with a 200–350 byte envelope: a 12 KB `workflow.json` is about 1.1 MB, and a full Sales OI Workflow passed the cap. The model retried, then fell back to a short placeholder that fit. Other strict points that also answered 502: arguments that were not valid JSON were a stream error instead of a tool answer; there was no tolerance for frames without `choices`, a missing choice or tool-call `index`, `null` `tool_calls`/`function_call`/`id`/`name`, the identity repeated on every chunk, empty `data:` lines, or a stream that ends without `[DONE]` after a finish reason. Which of these the company gateway sends is not known: the trace had no reason. The next live run will show it in `issue`.
- **Placeholder content.** The builder had the format text, but no complete example to adapt. It also had no way to write a large file in parts. The check gave no field-level reason: every Sales OI rule failed as `sales-workbook`, and every step failure as `at: <n>`.

**Changes**

- Relay (`probe-redaction.ts`, `scoped-completion.ts`, `gateway.ts`): parse the stream as it arrives and merge consecutive text and tool-argument pieces into the previous frame. The bounds are 64 MiB raw, 16 MiB kept text and 65,536 kept frames (was 2 MB raw). Accept and normalize the stream variations above. Arguments that are not JSON stay text. A real error frame, invalid frame JSON or a stream without an end still fails. The trace records a fixed `issue` code (`stream-limit`, `error-frame`, `incomplete`, `tool-arguments-rejected`, `tool-calls-dropped` and others), never upstream text.
- Unusable arguments of an **offered OEP tool** (not JSON, cut off, or failing the tool's check) get a rejection ticket instead of a drop (`ToolTickets.reject`). The call goes to OpenCode with the model's own arguments, or with stand-in values of the required fields when they cannot be read, so OpenCode's schema check passes. The broker answers with `tool-arguments-invalid` and a message: the reason, the tool's own explanation (builder tools have `explain`), the fields and the required ones. It never runs the tool. A cut-off call's `length` finish becomes `tool_calls` so the turn goes on. A tool the turn does not offer, a disallowed Skill, smuggled transport fields and malformed call structure are still dropped with the note.
- Builder: `oep_build_write` takes `append: true` (write a large file in parts; the check reads the whole file). Trial case names may use any language. Builder errors carry a message with the next step. `oep_capability_format` kind `sales-orders` returns a complete Sales OI Workflow that passes the check: checkpoint, CRM search and `read_table` over all pages, workbook step. When the local company profile has the hand-built sales-orders browser script (`sales.browser`), the template uses its actions, sites and fiscal-year defaults (`{from}`/`{to}` become `crm_from`/`crm_to`). The catalog lists it under `templates`. The builder Skill (refreshed only where it is the untouched 1.0.22–1.0.32 copy) and the format say to adapt the template, never write a placeholder, write large files in parts and check until pass.
- Check findings name the place and the rule: JSON syntax with position, missing `metadata.identity`, `description` or `steps`, unknown capability with the allowed list, unknown or missing step inputs, the binding problem (undeclared parameter, step index not earlier), the broken browser action, parameter field errors, outputs and checks. Each Sales OI graph rule has its own sentence (for example "The graph has 2 steps; it must have 3 or 4", "The CRM step must search the CRM"). Acceptance of definitions is unchanged; only the message is new (`failure(at, reason)`; the owner UI still shows `at`).
- Rejected: accepting a JSON object as `content` for `workflow.json` (OpenCode checks the advertised string schema before OEP sees the call); routing calls of unknown tools to another OEP tool to answer them (confusing tool cards; OpenCode answers unknown tools itself only when they reach it, and the relay must not pass tools the turn does not offer); raising only the 2 MB cap (memory would grow with every frame envelope).

## 2026-12-01 Workbench acceptance follow-up

- New custom MCP servers select the current workspace by default. An intentionally unassigned server is saved without connecting and shows its assignment state. Connection tests end their dedicated Windows Job and wait for zero remaining processes before returning the catalog.
- Chat shows staged helper edits beside the reply with Review and Apply. A follow-up in the same conversation and helper overlays compatible pending edits, including deletions, on the working copy. Subsequent edits update the pending diff against the live project. Applying from a stale view requires the current diff to be loaded first.
- Contact exports use direct same-origin downloads. The composer offers Word, Excel, PowerPoint and PDF. PowerPoint uploads use the existing slide text converter.

## 2026-12-01 Require a client key only for built-in LAN sharing

- The built-in gateway listens on `127.0.0.1` in local-only mode and accepts model requests without a client key. OEP uses the same keyless loopback connection in LAN mode. Setup and Model Providers omit key controls for the active built-in connection.
- With LAN sharing enabled, requests from other computers carry the LAN key. The listener uses the direct TCP peer address and ignores forwarded client addresses. The liveness endpoint remains public. Enabling LAN sharing generates a key for the built-in gateway, and Model Providers offers to copy it while LAN sharing is enabled.
- Existing built-in gateways apply the new authentication mode on upgrade. Setup restarts an older gateway it owns even if the wheels are unchanged. Legacy local-only configurations migrate at launch. A key from an earlier install can remain in the token file, where local mode ignores it. The upstream sign-in token continues to be used to call the upstream service.
- External connections, including installer option 3 and handoffs, can be saved and tested with an empty key. A 401 for a keyless external connection prompts the user to enter the key. Handoff files can omit both key-reference fields. A saved keyless remote remains available after switching to a built-in gateway.

## 2026-12-01 OEP-plugin is the plugin authoring home (owner decision)

- Plugins are developed outside OEP in the public OEP-plugin repository. It holds `@oep/plugin-sdk` (manifest types and JSON Schema, `oep-plugin validate` and `oep-plugin pack`, the generic host RPC method list with typed requests and results, a Python fake host for worker tests), the `hello` and `knowledge` templates, the developer Skill and the authoring docs. A developer builds, validates and packs a plugin there without the OEP source tree, then installs the `.oepplugin` through **Capabilities → Plugins**. `plugins/bi-knowledge`, `templates/oep-plugin-hello`, `skills/oep-plugin-developer` and `npm run plugin:validate`/`plugin:pack` stay in OEP for now; BI Knowledge remains the official reference.
- The host contract lives in OEP: `apps/adapter/src/plugins/package.ts`, `zip.ts`, the generic part of `runtime.ts` `call()` and `events.ts` `eventPayload()`. The SDK mirrors it rule for rule (with readable reasons), and its packer writes the same bytes as `scripts/plugins/package.mjs`.
- `tests/fixtures/plugin-sdk/` holds copies of the SDK templates and `manifest.schema.json` plus `contract.json` (SDK version 0.1.0, contract version 1.0.0, host compatibility `>=1.0.15 <2.0.0`, template archive digests, RPC method list, limits and a SHA-256 fingerprint of the host rule sources). `tests/contract/plugin-sdk.test.ts` packs the fixtures with the host packer and requires the SDK digests, compares the schema enums and limits with exported parser constants, compares the RPC list with the runtime's generic `case` methods, checks schema and parser agreement on 19 cases with an independent schema checker, and fails when the host rule fingerprint changes. `package.ts` now exports its enum lists (`categories`, `dataScopes`, `modelBrokers`, `sourceBrokers`, `eventImportance`, `handlerKinds`, `operations`, `locales`); acceptance is unchanged.
- Bump rules (contract version): MAJOR when a previously valid package can be rejected, the archive format changes or a generic RPC method is removed or changed incompatibly; MINOR when the host accepts something new (field, enum value, RPC method) and old packages still pass, with the `hostCompatibility` lower bound moved to the first OEP release that accepts it; PATCH for wording only. A host change that a plugin cannot observe only refreshes the fingerprint. Any rule change updates the SDK (parser, schema and `x-oep-rules`, `rpc.ts`, tests), bumps `contractVersion`/`hostCompatibility`/`sdkVersion`, refreshes these fixtures and adds an entry here.
- Rejected: publishing the SDK to a registry now (owner asked for workspace or `npm pack` use first); generating the schema from TypeScript at build time (the parser is imperative and many rules are cross-field, so a hand-kept schema plus `x-oep-rules`, an agreement corpus and a fingerprint is simpler); importing the SDK into OEP as a dependency (OEP stays the source of truth and must not depend on the authoring repository); moving BI Knowledge now.

## 2026-12-02 Expose active knowledge editions to plugins

- The host posts `knowledge.edition.activated` to enabled plugins that declare it. It sends `{knowledgeBaseId, name, type, editionId, kind, createdAt, cardCount}` after the active edition commits. The kinds are `published` for installed publications (including Git and marketplace), `local` for 「在這台 OEP 使用」, and `imported` for offline `.oepkb` imports. Replaying an already active edition is silent. Publishing an active local review emits a published activation for the same ID. The document/wiki store maps to the `rag` API label and can have zero cards.
- Event declarations use the existing mailbox rules. `{kind:"worker", worker:"<declared worker id>"}` runs a worker with `{event:{type,payload}}`. Normal events can run automatically within the existing daily budget. Important events retain the mailbox's owner action. Workers cannot post this host event. The mailbox retains queued events using its configured capacity.
- Both paired plugin pages and workers can call `knowledge.editions.list({}) → {editions}` and `knowledge.cards.list({editionId,limit?,cursor?}) → {cards,nextCursor}` with `knowledge.read`. Optional `permissions.knowledgeBases` matches exact installed base IDs or a prefix followed by `*`. An omitted scope grants all active bases. Edition IDs are opaque and distinguish separate installations of the same revision. The default limit is 50 and the range is 1–500. A page ends at 4 MiB or the requested count and can include one larger card up to 16 MiB. A null cursor ends the list. Each call rechecks the current edition and manifest scope.
- A card contains `id`, `type`, `key`, `title`, `version`, `schema:{id,version}`, `fields`, optional `fieldStates`, `citations`, `sources`, `reviewStatus` and `dates`. Citations contain passage ID, source ID, locator and digest. Sources contain ID, reference, version and an optional digest. The dates include the edition timestamp and any available ISO `createdAt`, `updatedAt`, `reviewedAt` or `date` fields. Review-derived revisions report `approved`. Other published snapshots report `published`. OEP screens known credentials, credential-shaped values and embedded URL authentication. Local source references use portable locators.
- A worker with `review.submit` and `knowledge.read` can call `reviews.propose({draft,editionId,cardIds,proposal})` with 1–48 unique card IDs. The host writes the selected published card projections as evidence. It verifies verbatim quotes against that evidence and uses the existing owner review flow. Existing file-based proposals use `source`.
- `credentials.use` grants the lowercase, hyphenated names in `permissions.credentialNames`. OEP looks up `OEP/PLUGIN/<name>` in Windows Credential Manager, with the existing Windows User credential reader as a fallback. Values that exist reach only the worker environment as `OEP_CREDENTIAL_<UPPER_SNAKE_NAME>`. Declared credential names beginning with `oep-` are reserved. Job results redact injected values and common encodings, and other host RPCs refuse requests containing them. Credential names and `permissions.outboundHosts` appear in the existing install preview.
- Worker outbound HTTPS uses `network.request({url,method?,headers?,bodyBase64?}) → {status,contentType,bodyBase64}`. The broker checks the exact declared host, pins public IPv4 DNS, verifies TLS and rejects redirects. The worker AppContainer keeps its socket restrictions. Each request has a 15-second deadline and limits of 8 MiB for a request body and 512 KiB for a response body.
- A plugin page can declare `settings:true` in its `oep.plugin.page/v1` file when the manifest grants `data.read` and `data.write`. The page edits its plugin workspace's `settings.json` through `settings.read({}) → {settings}` and `settings.write({settings}) → {settings}`. The editor accepts a JSON object and rejects recognizable secret fields and values. Workers can read the file with `data.read`.
- The plugin contract is 1.1.0 for OEP 1.0.37 and later 1.x releases. The SDK target is 0.2.0. The host fixtures record the manifest, page and RPC additions, plus the regenerated archive digests and host rules fingerprint. OEP-plugin will port the contract and regenerate its own archive digests.

## 2026-12-02 Keep gateway choice and MCP connection status visible

- A WinForms exception in 1.0.34 led setup to preserve the gateway mode and discard the diagnostic. The hidden NSIS launch reproduced STA and a working dialog on the test host. The field log did not capture the underlying exception. Setup now requests STA explicitly, opens the taskbar dialog without the runtime-compiled cross-process window owner, and logs the exception type and message with paths redacted. If the dialog fails, the wizard asks for the same three modes and resumes with the selected mode.
- Newly saved local MCP servers retry their broker connection with backoff for up to two minutes and display Connecting while it runs. A successful manual test refreshes the card and can replace a failed badge with Connection test passed. The Connected badge reflects a live broker connection.

## 2026-12-02 Make the gateway choice a native setup page

- In four interactive installs of 1.0.35 and 1.0.36, Windows applied the hidden PowerShell process's startup show state to its first WinForms window. The window existed and never became visible. The bilingual NSIS wizard now shows the three gateway choices on its own page. A hidden PowerShell preflight verifies the ZIP once, extracts it into setup's private directory, and returns fixed mode and status values for the page. The install step reuses the verified extraction. Silent setup still follows the saved mode or sidecar preset.
- Release publishing retries a directory rename after delays of 1, 2, 4, 8, 15 and 30 seconds and records the Windows exception. If the staging folder remains locked and readable, setup copies the release into a fresh staging folder, verifies the file list and sizes, then publishes that folder by rename. Setup attempts to delete the old stage and logs any cleanup failure. The version pointer only changes after publication.
- The setup details show when OEP has closed for an upgrade. Explorer reopens the version selected by the final pointer after a successful upgrade or rollback. After an error, setup offers to open the log and closes when the user answers.

## 2026-12-02 Keep setup responsive before the gateway choice

- On 1.0.38, the gateway page callback decompressed the embedded release and synchronously waited for verification, extraction and gateway discovery. Windows marked the wizard unresponsive while it was still showing the components page.
- The wizard now shows a bilingual progress page while a separate PowerShell process checks the installed version, reads the saved gateway configuration and probes known loopback endpoints. NSIS polls without waiting, and confirming Cancel stops the preflight process. After six seconds, the wizard offers the choices with the existing-gateway option selected. The quick check uses known OEP and AEP locations, the handoff file and the default local port. The install phase still runs the full discovery, including Windows process and scheduled-task checks.
- The install worker unpacks the embedded ZIP, reports bytes read as a SHA-256 verification percentage and extracts the verified release after the gateway choice. The setup log records elapsed times for the installed-version check, configuration read, local detection, the wizard's overall preflight, archive verification and ZIP extraction.
- On the Windows host, a synthetic setup with a 360 MiB ZIP showed a responsive progress bar after 37 ms and the gateway choices after 932 ms. The log recorded 72 ms for the version check, 38 ms for configuration and 438 ms for local detection. Back and Cancel worked in the wizard, including Cancel during the check. The pinned NSIS 3.11 build and /EXTRACT smoke reproduced both fixture files and matched their manifest.

## 2026-12-02 Build a company edition of desktop setup

- `npm run build:desktop -- <version> --company-config <absolute file>` also builds `dist/OEP-<version>-windows-x64-desktop-company-setup.exe`. `OEP_COMPANY_GATEWAY_CONFIG` supplies the path when the flag is omitted. Supply a full `oep-gateway.json` outside the repository and its worktrees. The build applies the existing strict sidecar parser before packaging and reports only whether the company config passed validation.
- Company setup extracts its preset into its temporary directory. An `oep-gateway.json` beside the executable takes precedence. The company wizard preselects the chosen file's optional `mode`, and the existing gateway setup applies its upstream and models. The installer still honors the user's selection and existing gateway settings.
- The public setup and ZIP use the same inputs with or without a company build. The company preset lives in the internal installer, outside the ZIP and release manifest. The build prints that installer's SHA-256 separately with `internal distribution only`. Publish the public installer, ZIP and their existing checksums.

## 2026-12-01 Use a knowledge base in this OEP or as an offline file without publishing (owner request)

Owner request: a private knowledge base must be usable by this OEP's assistants, and movable to another OEP, without Git or the marketplace. The builder's Publish step and the review page now offer three ways out of an approved review: 「在這台 OEP 使用」, 「匯出離線檔」 and 「發布」 (unchanged).

**What existed.** Publish already wrote a local reviewed publication that assistants could be granted. Git publishing then committed that edition automatically when the vault had Git publishing configured, and the label "Publish" made the local step indistinguishable from the outward one. `.oepkb` export existed only for an active publication.

**Decisions**

- 「在這台 OEP 使用」 is the existing reviewed publication (`publishReview`), so a local edition is listed in Knowledge, offered in assistant and project knowledge choices, granted, read by the assistant's `oep_knowledge_ask` and cited exactly like any installed edition. The review action `use-locally` records the edition as local before writing it. Git publishing's `prepare` skips a local edition, so it is never committed or pushed, and no signing key is used. Pressing the button again after more builder work publishes the next review's edition, which replaces the previous one as the active edition (assistant grants follow the vault). Publish on the same review later turns the local edition into a published one: the local mark is cleared and Git publishing commits it as before.
- The local mark lives in `web/knowledge-local.json` (vault → local revisions, review → pinned export time), written by rename. It is backed up with the other web files. It needs no knowledge or web database migration, because the knowledge table allow-lists in the upgrade check and the competing migration numbers made a schema change the costlier option. An unreadable file fails closed (the request errors) instead of letting Git commit a local edition.
- 「匯出離線檔」 reuses `.oepkb` format 1 unchanged ([format](design/KB_EXPORT_SHARE.md)): a binary frame `OEPKB/1\n`, four-byte manifest length, the manifest's SHA-256, the canonical-JSON manifest, then `publication.json` (the reviewed snapshot with cards, sources, passages and checksums), `benchmarks.json`, `domains.json` and optional `introduction.json`. The manifest lists every entry's size and SHA-256; the reader verifies the frame, the manifest digest and every entry before it parses anything, then the snapshot's passage checksums. An approved review that is not used or published yet exports through `POST /api/knowledge/reviews/export` (`-preview` for the panel) with the revision `review-<sha256(review id)>` it would publish under. The export time becomes the edition's publication time and is pinned, so using or publishing that review later produces the same edition (same edition hash), and a second OEP that imported the earlier file accepts the later one as the same edition instead of refusing a changed revision. After the review is used or published, the button exports the active edition through the existing route. Exporting never publishes.
- 「匯入知識庫檔案」 is the existing `.oepkb` import on the Knowledge page (`POST /api/capabilities/knowledge/portable`), relabelled. It installs the edition under a namespaced `oepkb/…` vault for assistants, with no network. A changed byte fails the integrity check (`knowledge-package-invalid`) and installs nothing. A newer file of the same source vault updates the installed edition.
- Labels: "（本機・未發布）"/"(local, not published)" on the vault in Knowledge, assistant and project choices, the review state 「本機使用中（未發布）」, the builder status 「在這台 OEP 使用中 v…（本機・未發布）」, and a note in the Git publishing view. No new confirmation or approval: the actions need the same approved review as Publish, and exporting needs no extra confirmation (owner directive 2026-11-30).
- RAG: the embedding-based RAG type (decision 2026-11-27) is not implemented on main; only BI and the document (wiki/article) type have builders and reviews. Both get the three ways out, because they share the review and publication path. A RAG type built on the same review path inherits them; one with its own store needs its own local edition and file entries.
- Rejected: a separate local store or file format parallel to publications (assistant choices, citations and grants would need a second path); a knowledge database table for the local mark (migration and upgrade allow-list cost for one flag); letting 「在這台 OEP 使用」 skip review approval (the card decisions define the edition, and an unreviewed edition would bypass the evidence checks); exporting an unpublished review by publishing it first (a hidden local side effect).

## 2026-12-02 Sales OI build and run after live A4 on 1.0.34 (template draft, attachments, browser step, budgets)

Branch `t3/builder-template-browser-fixes`. Live A4 on the company test PC (OEP 1.0.34, gateway model gpt-5.5): (a) the first build turn made 56 model requests in 15 minutes; 51 were `tool-arguments-rejected` because each `oep_build_write` was cut off at the model's output limit, and the model kept resending the same call after the hint to use `append: true`; only a 112-byte stub was written. (b) With "write in parts" the draft passed the check. (c) The trial failed `workflow-parameters-invalid` because the turn-1 attachment IDs were "not found"; it passed after attaching the mapping again. (d) Owner runs of the submitted draft failed at step 2 `oep/browser-operate@1.1.0` with no detail, ending 已逾時 or 「工作流程已達額度上限」 after about 117 s; no Edge or CRM sign-in window appeared. The hand-built A5 Workflow ran the same CRM read in about 100 s.

**Root causes**

- (a) A complete Sales OI `workflow.json` depended on the model emitting it in tool calls. Nothing told the model to stop resending a call that had already been cut off.
- (c) Attachment IDs reach the model only in the text of the turn that sends them. The relay keeps the last 40 messages of history, and a long build turn (one assistant and one tool message per tool call) pushes turn 1's message out, so a later turn no longer knew the IDs. The stored attachments were still there. The trial also took only UUIDs.
- (d) Three causes. 1. The drafted step ran in OEP's dedicated website Edge: hidden, with Windows sign-in turned off (`--auth-server-allowlist=`), a different profile without the CRM sign-in, and 30 s per action. A5 runs its read through `operateBrowser` in `<data>/browser-operate/profile` (the profile that keeps the company sign-in), with Windows sign-in allowed for its sites and identity sites, and its own window and wait settings. 2. Only built-in Workflows of the sales-orders kind had the 600 s budget; the draft had the standard 90 s, so the time budget ended during the browser step and the abort carried no reason. 3. The standard data budget is 96 KB, and a whole CRM table in a step result is larger: the step "failed" just after reading, with no reason, as 「工作流程已達額度上限」. A5 keeps its rows outside the step results.

**Changes**

- Builder tools. `oep_build_from_template {kind: "sales-orders", name | build, parameters?, folder?, title?}` writes the complete template on the OEP side (with the local hand-built script when present) and returns a short outline. `oep_build_patch {build, operations}` applies 1–20 edits in order, all or none: `set_step_input`, `set_step`, `add_step`, `remove_step`, `set_parameter` (whole parameter or `default`), `set` (by path). A failing operation is named and nothing is applied. `append` stays. The builder Skill, the format and the template guide say to start from the template and patch instead of rewriting. The Skill refresh applies only to the untouched copy shipped by 1.0.33 and 1.0.34 (`oep-workflow-builder-from-template-v1`; fixture `tests/fixtures/upgrade/oep-workflow-builder-1.0.34.md`).
- Loop guard by instruction. The relay counts cut-off calls per tool in a turn. From the second one the broker answers exactly `your call was cut at N bytes; use oep_build_from_template or append parts ≤ 8 KB` (builder tools; other tools are told to send a smaller call). The first answer now also names the byte count, 8 KB parts and the template. The turn goes on; nothing is stopped or limited.
- Attachments. Every turn lists the conversation's earlier attachments (ID, file name, type; up to 30) as data, so their IDs stay usable for the whole conversation. Trial `uploads` take an attachment ID or file name; an upload parameter given in `parameters` with an attachment is staged the same way; an unknown one answers `build-attachment-missing` with the conversation's attachments.
- Browser step. `oep/browser-operate@1.1.0` takes an optional fixed `session` `{profile: "signed-in", identity_origins, headless, action_timeout_seconds}`. With it the step runs through `SalesOrdersService.operate`: A5's Edge profile, Windows sign-in allowed for the step's sites (declared and `open` origins) and the identity sites, identity pages treated as sign-in pages (actions wait for the redirect back), and the session's window and wait. Any http or https site can still be opened. The sales-orders template sets it from the hand-built script (identity origins, headless, action wait) or, without one, a visible window and 60 s. Without `session`, steps run in the dedicated website Edge as before.
- Budgets. Owner runs of a Workflow with a browser step or the Sales OI workbook get 600 s and a 16 MiB data budget (the step input check uses the same budget). Built-in sales-orders keeps 600 s; chat runs and previews keep the standard budget. A run that runs out names the budget: `workflow-budget-time` (status 已逾時), `workflow-budget-steps`, `workflow-budget-models`, `workflow-budget-data`, with the limit on the failed step's log entry (after a checkpoint, the time that remained). `workflow-budget-exceeded` stays only for runs recorded by earlier versions.
- Failure detail. A failed browser action records its code, the action number, and `detail {do, target, page, timeoutSeconds}`: the action, its target as written in the Workflow (label and kind, or CSS), the origin and path of the page (no query, no page text) and the wait per action. A run that ends at its time budget during a browser action names that action. The Workflow run panel shows the reason, limit and detail on the failed step; builder trials return them in the log; A5's read carries the same detail.
- Rejected: asking the model again to write in parts (it was already told and resent the same call); ending the turn after repeated cut-offs (owner rule: no self-imposed turn limits); raising the history window instead of listing attachments (long turns still push messages out, and every request pays for it); routing all website steps through A5's profile (the dedicated Edge keeps its hand-off and request guard for other sites; the signed-in profile is opt-in per step); a larger budget for every Workflow (only browser and Sales OI owner runs need it).
- Open: the live check on the company PC (sign-in in A5's profile with the real identity provider, run time against the real CRM, the workbook compared with A5).

## 2026-12-02 Plan SOP Workflows first, then assemble them on the server (owner-approved proposal)

Branch `t3/sop-plan-build-flow`. Implements `docs/design/PROPOSAL_SOP_PLAN_THEN_BUILD.md` (owner approved 2026-12-02). Live A4 showed that an SOP-to-Workflow build failed when the model had to emit the whole Workflow and guess how the SOP maps to OEP steps; 1.0.36 added the template and patch tools. This makes "plan, then let OEP build" the normal path.

**Decisions**

- Two new builder tools. `oep_build_plan {name | build, title, template?, steps[{text, capability, template_step?}], parameters?[{name, label?, value?, source?}], questions?, folder?, operations?, build_directly?}` records a structured plan on the build (`BuildRecord.plan`, revision counter). OEP checks each step's capability against the builder catalog, and for a template fills every template parameter: the given value (checked per kind), the CRM dates derived from the fiscal year, the template default, or the conversation's latest matching attachment for an upload (`mapping` → the attached .xlsx); anything else is `missing`. Unknown capabilities, parameters, attachments and bad values are rejected with what would work, and a rejected plan changes nothing. `oep_build_assemble {build, operations?}` writes the template with the plan's values (reusing `fromTemplate`), applies the plan's SOP edits (reusing `patch`), runs the check and, when nothing is missing, a trial with the conversation's attachments, all in one call. Each failure comes back to the model in the same turn with its place: the failing patch operation, the check findings, or the trial's step, capability, browser action, target and page (`trialFailure`). A passing result says the owner can run the draft now.
- The plan is shown, not approved. The chat state adds `buildPlan` (from the tool result OEP produced; `current` and `assembled` from the build record) and `buildResult` (Run only when the build record has a passing trial at its current content and the draft is in the Workflow library) to tool cards. The plan card (zh-TW/en) lists steps with their capability, values with their source or 「待補」, open questions and the number of SOP edits. 「照這個計畫建置」 only sends that sentence (en: "Build from this plan") as the owner's next message; the owner can instead reply with changes, and the model calls `oep_build_plan` again with `build` (a revised plan keeps the previous SOP edits unless it brings new ones; the older card says it was replaced). With `build_directly` the tool answer tells the model to assemble at once and the card says it is building directly. No new gate: assembling never waits for a click, and Run uses the existing owner Run of a draft.
- The result card on success: Run (opens the draft's run panel; the owner's Run installs a draft as before) and a hint to compare the workbook with an existing report. On failure it shows the step, action, target and page, or the first check findings.
- Builder Skill and format: "SOP or written procedure: plan first", edit by reply, assemble on the button or "build directly", fix failures in the same turn. The Skill refresh applies only to the untouched 1.0.36 copy (`oep-workflow-builder-plan-first-v1`; fixture `tests/fixtures/upgrade/oep-workflow-builder-1.0.36.md`). The catalog's template entry names the plan path first.
- New web modules must be listed in the adapter's static file table (`apps/adapter/src/main.ts`); a missing entry stops `app.js` from loading. `build-plan.js` is listed and the Chromium test covers it.
- Rejected: a plan-approval state that blocks assembling (owner rule: no new approval gates); assembling without a template from model-written steps (the plan keeps such steps for the card, and the model writes the Workflow with `oep_build_write`; `oep_build_assemble` answers `build-plan-template-missing`); taking the plan card content from the model's text (only the tool result OEP normalized is shown, and Run comes from the build record); auto-picking among several attachments by content (the latest file matching the upload's types is used and shown on the card, so the owner can correct it by reply).
- Open: live check on the company test PC with the real model and CRM: the same SOP and mapping, no extra hints, a plan, 「照這個計畫建置」, a passing trial, an owner run that matches the A5 report. Parameter labels on the card fall back to the template's English labels when the model gives none (the Skill asks for labels in the owner's language).

## 2026-12-02 Field report on 1.0.35/1.0.36: local knowledge is usable at once, and an assistant's passing trial counts (owner decisions)

Branch `t3/knowledge-workflow-run-fixes`. Field results on the company test PC (OEP 1.0.35 and 1.0.36) and the owner's rule: no extra gates.

**Findings**

1. 「在這台 OEP 使用」 granted the local edition to no assistant, although the hint said assistants could choose it; the owner had to tick it under assistant settings → 知識庫. An imported offline file behaved the same way.
2. Answers and knowledge tool results from a local edition did not say 「本機・未發布」.
3. Published knowledge bases had only 匯出離線檔, no 「在這台 OEP 使用」. The builder's step list showed 「發布 已完成」 for a knowledge base that was only used locally.
4. 「匯出離線檔」 needed a preview and then 「下載知識庫檔案」.
5. A chat-built Workflow draft whose trial had passed still needed 「預覽試跑」 before 「核准並安裝」 was clickable, and the mapping file had to be uploaded again in the run form.

**Decisions**

- Using a knowledge base locally grants it. 「在這台 OEP 使用」 (`use-locally`) adds the vault to Main's knowledge choices and to the assistant whose conversation asked BI to build it (a delegated build: `delegations.publicationParent` → the parent web session's owner). Importing an `.oepkb` file adds it to Main. Grants of other assistants are kept; nothing is removed. Each press or import adds the grant again, because the click is the owner's request to use the knowledge base; the note under the button names every assistant that can choose it (`assistants` on the action result, review rows and review progress, and imported rows), with 「變更」 opening 管理存取 on the Knowledge page. A grant bumps the assistant's settings revision, like any assistant capability change, so running conversations pick it up. Rejected: granting every assistant (the owner chooses specialists in 管理存取); granting only on the first edition of a vault (an owner who pressed the button expects it to be usable, and the note says who got it).
- Editions only this OEP has are labelled 「本機・未發布」 wherever an answer cites them: local editions (`localEdition`) and imported offline files (`importedEdition`, `KnowledgeStore.isOfflineEdition`). Marketplace and Git imports stay unlabelled (they are published elsewhere). `oep_knowledge_ask` results, the conversation's knowledge ask and the Knowledge page answer carry `edition {kind, label: "本機・未發布", labelEn: "local, not published"}`; the tool description and the BI knowledge-query procedure tell the model to write the label next to each citation of that vault. The transcript's tool card decides `knowledgeEdition` from the current editions (not from the tool text) and shows the label in its summary. Knowledge, assistant and project choices title an imported file "（本機・未發布）" like a local edition.
- Installed knowledge bases get 「在這台 OEP 使用」 on the Knowledge page (`POST /api/knowledge/use-here`). An installed edition (published, imported or local) is already on this OEP, so the button makes no second edition; it grants Main and lists who can choose it, and the hint explains that. Rejected: copying a published edition into a local one (two editions of the same reviewed state, and Git/marketplace state would diverge for nothing).
- The builder's Publish step reads 「本機使用中・未發布」 for a local edition instead of 「已完成」; Review stays 已完成.
- 「匯出離線檔」 downloads at once. The panel then shows the title, version and the unpublished note, offers 「再下載一次」, and the "include original source text" option when the edition has original text. The `-preview` routes stay for that panel.
- Workflow drafts: the assistant's own passing trial counts as the preview. `WorkflowStore.latestSuccessfulPreview` and `approve` accept a successful preview of the exact draft digest from the owner or from a builder trial (builder trials are the only `origin='chat'` previews). So 「核准並安裝」 is available at once, the library lists the draft as waiting for approval, and Run is the panel's main action; the owner's Run on a draft still installs it as part of the run (2026-12-01). This supersedes "Agent trials never count as the owner preview" (2026-11-29 B0).
- The run form starts with the trial's attachment. A Workflow trial records the conversation attachment it used for each upload parameter (`TrialRecord.files {parameter, attachment, name}`). `inspect` returns `trialFiles` for a draft whose build's latest passing trial matches the library draft's digest; the upload field shows 「預設使用助理試跑時的對話附件：<name>」 and sends `trial-attachment:<parameter>` unless the owner picks another file. The preview and run routes stage that attachment again from the build's conversation (`proofs.trialFile`) right before the run, so the 15-minute upload expiry does not apply. A changed draft has no default.
- Kept: the confirmation checkpoints a Workflow declares (for example the Sales OI 「搜尋 CRM」 checkpoint) still ask during the run; they are part of the Workflow, not gates.

## 2026-12-02 Recover the built-in gateway after setup

- Setup names one log per run. Preflight, wizard timing, and installation append to the same file. Selecting local-only applies loopback and requests Windows approval once when the OEP LAN firewall rule exists. Setup logs whether the rule was removed, declined, skipped in silent mode, or could not be removed. Model Providers offers a retry whenever the rule remains.
- The gateway reads model names as strings or as name and upstream objects. An explicit `set` or `init --force` repairs invalid settings using the supplied values and preserves valid fields from a readable JSON object. A JSON syntax error names `gateway.json` and its line and column. Invalid model entries have their own diagnosis.
- OEP launch and Test connection rebuild missing or stale generated LiteLLM settings from `gateway.json`. A selected built-in gateway with no upstream token gets one automatic Windows sign-in attempt before start. An expired token offers **Sign in and start**. OEP keeps a working connection while a requested built-in gateway is pending and applies the change after verifying model discovery.
- Settings and the chat banner use the gateway's status. They offer **Configure upstream** for missing or invalid settings, **Sign in and start** for missing or expired sign-in, and **Restart Gateway** for a stopped process, crash, or occupied port. Restart can pick a free port without stopping its current occupant. Crash messages classify the recent log tail using fixed summaries.
- The pinned LiteLLM runtime reproduced the detached exit with Windows-1252 redirected output. Its startup banner raised `UnicodeEncodeError` before Uvicorn could serve. The foreground launch and the host's default UTF-8 stream served successfully. The gateway now starts with the console Python executable, forced UTF-8, unbuffered output, no console window, and a redirected log. New and existing logon commands use the same launch path. A start request with `--wait` also waits on an existing start. An early exit returns a failing exit code, the log path, and a summary of the recent error with fixed wording.
- Local gateway setup uses the effective setup config (sidecar or embedded), a usable existing configuration, or an importable local AEP or LiteLLM configuration. It writes canonical model objects, renders the derived configuration, renews the Windows sign-in, waits for the owned detached process, and verifies that `/v1/models` contains every configured alias before applying the connection. The wizard logs fixed results and shows the ready port and model count or the failing step. Running setup for the same release can repair the gateway while reusing the installed OEP files.

## 2026-12-02 Field report on 1.0.38: plans wait for the owner, plan steps match the run, template text follows the conversation, knowledge before the web, served models only

Branch `t3/fix-plan-knowledge-localization`. Field results on the company test PC with OEP 1.0.38 (the A4 output was byte-identical to the hand-built A5 report; nothing here changes the workbook) and one colleague PC with the built-in gateway.

**Findings**

1. With a plain request ("build the Sales OI Workflow from this SOP, fiscal year 2026, output folder …") the model produced the plan card and assembled and trialled the draft in the same first turn. The card said 「依你的指示直接建置，不需要確認」 (the model had sent `build_directly: true`) and had no 「照這個計畫建置」 button. Reproducible.
2. The plan card listed 5 steps; the run log showed the Workflow's 3 steps.
3. The sales-orders template wrote English text (description, parameter labels, the checkpoint question "Search the CRM sales orders for the selected period and write a new Excel workbook?" and its answer) into a zh-TW UI.
4. After the owner un-ticked Main in 「變更」 (管理存取), the note 「可以選用的助理：主智能體」 next to 「在這台 OEP 使用」 stayed.
5. For a question its granted knowledge base answers, Main first ran a web search (failed after 27.7 s) and only then asked the knowledge base.
6. Colleague PC, built-in gateway serving gpt-5.4-mini, gpt-5.5 and gpt-5.4: OEP sent `model=claude-haiku-4-5-20251001` and got 400 "Invalid model name"; Settings said 「目前使用內建清單」.

**Decisions**

- Only the owner's own message decides whether a plan made in a turn is built in that turn. Every builder call now carries the chat turn (ID and the owner's text). `oep_build_plan` records the turn on the plan revision (`BuildPlan.turn`, `firstTurn`; not shown to the model or the card) and sets `buildDirectly` from the owner's message, ignoring the model's `build_directly`. In the turn that made the plan, `oep_build_assemble` (and `oep_build_from_template`, `oep_build_patch`, `oep_build_trial`, `oep_build_write` on that build) answers `{stage: "plan", result: "waiting", next: "Not built … end your turn and wait …"}` unless the owner's message contains a build-directly phrase, or a confirmation phrase (the button's 「照這個計畫建置」 / "Build from this plan", 開始建置, "go ahead and build" …) for a plan an earlier message showed. A plan made in an earlier turn was shown already, so a later turn may assemble it (the model judges free replies such as 「好」). The waiting answer is not an error and shows no result card, so the plan card keeps its button. Without a chat turn (no owner message) nothing waits. This enforces the approved design (plan, then build) rather than adding a gate: the owner's click or words still build at once, and "build directly" still skips the wait.
- The phrase lists are configurable: `apps/adapter/src/runs/builder/build-phrases.json` (`direct`, `confirm`, zh-TW and en) ships with OEP, and `<data>/build-phrases.json` with the same keys replaces a list (read on every call, so no restart). A phrase right after a negation (「不要直接建」, "do not build directly") does not count. Rejected: trusting `build_directly` (the field case shows the model sets it on a plain request); a model-side instruction only (the Skill already said so); matching any "build" word (the plain request contains it).
- Plan steps belong to Workflow steps. For a template plan each plan step gets the template step it belongs to (`template_step`, or the only template step with the same capability; otherwise the plan is rejected with the steps to choose from), and the plan carries `workflowSteps` (the template steps' capabilities). The card lists the Workflow's steps, numbered and named like the run log (「步驟 1 · 搜尋 CRM 前確認」, with the capability), with the plan's parts under the step that does them, and says so (「這個 Workflow 執行時有 3 個步驟，編號與執行紀錄相同…」). Rejected: forcing the model to plan exactly 3 steps (the owner's SOP wording is useful detail); renumbering the run log.
- Template text follows the conversation's language (the assistant's reply language, zh-TW by default): `salesOrdersTemplate(…, locale)` with `salesTemplateText` for en and zh-TW (title, description, parameter labels, checkpoint question and answer label). Only words change; steps, bindings and workbook settings are identical in both languages (tested). Card labels for template steps come from the UI language. The Workflow stays in the language it was built in.
- The assistants note follows grant changes: `assistantsNote(…, vault)` marks the note with its vault, and every assistants refresh (`refreshAgents`, which runs after 管理存取, assistant settings and 「在這台 OEP 使用」) rewrites each note from the active assistants whose knowledge reads include that vault.
- Knowledge before the web: an assistant with granted knowledge bases gets "Knowledge first" turn guidance listing them (ID, title, kind, introduction, 「本機・未發布」 when local or imported) and telling it to ask `oep_knowledge_ask` first for domain questions and cite it; web search only when the knowledge base has no answer, for current information, or when the owner asks for the web. The system web guidance says the same when such knowledge exists. This also gives the model the IDs of granted document (non-BI) knowledge bases, which no prompt listed before. Rejected: blocking web search until a knowledge call happened (a new gate; and current-information questions need the web).
- Served models only. The built-in alias list (`gatewayAliases`) is only a stand-in while OEP has never read the gateway's `/v1/models`. Once read, model choices are the discovered models, a saved selection drops built-ins the gateway does not serve (falling back to a served built-in or the gateway's first model; without a saved selection the same defaults are derived when read, so a model choice still pending after a gateway handoff stays pending), and this run's models (health checks, default, knowledge and relay) are narrowed at once without a restart; newly served models reach OpenCode after the restart Settings offers. The adapter retries reading the list every 15 s while it is missing, so it is read as soon as the gateway becomes reachable. A 400/404 "invalid model" answer (health ping, model test or relayed request; trace issue `invalid-model`) marks the list out of date and triggers the same refresh instead of repeated failures. Rejected: remapping an unserved alias to another model inside the relay (silent model substitution); restarting automatically (interrupts running turns).
- Builder Skill refresh for the untouched 1.0.37/1.0.38 copy (`oep-workflow-builder-plan-wait-v1`; fixture `tests/fixtures/upgrade/oep-workflow-builder-1.0.38.md`): wait after the plan, `template_step` per plan step, build directly only on the owner's explicit words.
- Open: live check on the company PC (plain request → plan card with the button and three Workflow steps in zh-TW → 「照這個計畫建置」 → passing trial → owner Run matches A5; a knowledge question answered from the knowledge base without a web search) and on the colleague PC (no claude-haiku request; Settings lists the three served models).

## 2026-12-02 Reuse external helper chat sessions and project copies

- Codex and Claude Code continue the prior successful turn's native session by ID. The provider and project binding must still match, and the ID stays in the local run record. The provider CLI stores its own conversation history as it does for a native session. Explicitly selecting project files replaces the files available in the working copy for the current turn. The helper's earlier messages remain in its native session.
- Each helper conversation has a stable working directory. OEP checks file metadata in batches, rehashes changed files, and syncs additions, updates and deletions, including compatible pending project changes. Each turn's downloadable edits have a separate snapshot. Proposal review and apply still check the original project. The default 400-file project input can complete a turn.
- The accepted input is available at dispatch. OEP rechecks it at handoff and after the CLI exits. It overlaps attachment selection with project preparation, copy staging with CLI readiness, and change detection with final input verification. Chat uses the current helper readiness result and starts no Gateway model requests or OEP web search. Windows still uses a Job to end descendants, with a compiled wrapper reused across turns.
- Chat shows assistant text as the CLI emits it. Each turn's 「進階」 shows elapsed time, queue, project input and pending edits, attachments, copy sync, readiness, web search, CLI launch to first output and total CLI duration, change detection, and proposal staging. The audit log records the same durations with the turn ID and provider. Parallel phases can overlap, and CLI duration includes time to first output.
- [Synthetic benchmark and live measurement steps](reviews/EXTERNAL_HELPER_TURN_BENCHMARK.md).

## 2026-12-02 Restore native web search for external helpers

- Supersedes the native web-tool exclusions for direct helper runs. Each helper uses its own search in chat and delegation, without injecting OEP search results into the prompt.
- Codex 0.82 and later receive `-c web_search="live"`. Older detected versions receive `-c features.web_search_request=true`. Native search runs on the provider, so `--sandbox workspace-write` and `-c sandbox_workspace_write.network_access=false` still apply to commands. [Codex web search](https://developers.openai.com/codex/web-search)
- Claude Code includes `WebSearch,WebFetch` in both `--tools` and `--allowedTools`. `--disallowedTools` still names `mcp__*`, `Bash`, and `PowerShell`. Domain rules deny loopback names and literal loopback, private, and link-local addresses. The same WebFetch rules apply when Claude uses its built-in fetch subagent. [Claude Code permission rules](https://code.claude.com/docs/en/permissions#webfetch) and [subagent behavior](https://code.claude.com/docs/en/tools-reference#rules-hooks-and-claude-md-with-the-web-fetch-subagent)
- Gemini CLI uses `--exclude-tools run_shell_command,save_memory` for a direct run on 0.60 or later, enabling `google_web_search` and `web_fetch`. Gemini's direct transport validates and pins destination addresses, including on redirects. Older versions and runs with proxy variables or a discoverable `.env` file use `--exclude-tools run_shell_command,save_memory,web_fetch`. Gemini's proxy transport skips the destination check on redirects, and a `.env` file can activate that transport. [Direct transport added in Gemini 0.60](https://github.com/google-gemini/gemini-cli/blob/v0.60.0/packages/core/src/utils/fetch.ts) and [Gemini 0.72 proxy transport](https://github.com/google-gemini/gemini-cli/blob/v0.72.0/packages/core/src/utils/fetch.ts)
- Cursor Agent already receives `--print --output-format json --sandbox disabled` and retains the owner's native web search settings. `NO_OPEN_BROWSER=1` controls the sign-in browser. Search tool availability and approvals follow the installed Cursor CLI and its configuration. [Cursor CLI web tools](https://cursor.com/changelog/cli-jan-16-2026) and [authentication](https://prod.cursor.com/docs/cli/reference/authentication)
- Codex chat and delegation store the last completed assistant message. Claude and Cursor use the successful `result` field and Gemini uses `response`. Streaming shows assistant text and discards web tool transcripts. The OEP model web policy and existing native session reuse remain in effect.
- The external-helper tests use fake providers and an in-memory runtime for adapter routes. The synthetic installer archive test uses the system modules of the Windows PowerShell executable it launches, even when the test runner starts from PowerShell 7.

## 2026-12-02 Web search and reading on company networks: engine fallback, attributable failures and the system proxy

Branch `t3/windows-system-proxy-support`. Field reports on 1.0.38 came from a company PC. Web search always failed with 「Microsoft Edge 無法連線至搜尋引擎，或搜尋引擎傳回 HTTP 錯誤」 after 8–28 s, while web reading sometimes worked. A diagnosis on that PC found no proxy (WinHTTP direct, ProxyEnable=0, no PAC or WPAD). Direct HTTPS to the engines worked in 0.4–1.8 s, and headless Edge started in 0.4 s. Bing answered every query from that address with an HTTP 200 page without results, even after the home-page priming. DuckDuckGo returned 10–12 results in about 1.5 s. OEP logged nothing that could tell these failures apart, and one turn fired about 8 parallel searches within 40 s.

**Causes found in the code**

- An empty results page was never handed to the fallback engine. Network-level failures (`network`, `timeout`) skipped the fallback by design. The fallback also waited for the shared five-second submission interval inside the 15-second budget.
- Search resolved the engine name with Node's own DNS client (c-ares, `resolvePublic`) and required every answer to be a public address. Page reading used the Windows resolver instead. On managed networks (VPN, NRPT, split DNS), c-ares can time out or receive private answers while Windows DNS works. Both gave `network`.
- The browser search queue accepted one waiting search. Parallel calls in one turn failed at once with `rate-limit`.
- A JavaScript-only page (static HTML without text) whose browser read failed was reported as an empty or unavailable page.
- Separately, the dedicated Edge sends all its traffic through OEP's loopback proxy, which dialled every site directly and ignored the Windows system proxy (Internet Options, PAC/WPAD). That breaks every web read on a proxy-only network. It was not the cause on the reporting PC, but it is a real gap.

**Decisions**

- Search fallback (`apps/launcher/src/browser-search.ts`). One query, including its fallback engine, fails within 10 s. When a fallback exists, the first engine gets 6.5 s and the fallback gets the rest if at least 3 s remain. Every reason now falls back except `proxy-unreachable` and `proxy-auth`, which every engine would meet the same way. An empty results page from the first engine falls back with reason `no-results`. Only the last engine's empty page is reported as no results. Each engine has its own five-second interval, so a fallback starts at once. Up to two searches may wait behind the running one.
- Engine demotion. After two troubled answers in a row (empty page, layout, blocked, challenge, consent, HTTP error, timeout, redirect), an engine goes behind the fallback engine for 6 hours. The search then reports `searchFallback {from: <skipped engine>, to: <engine used>, reason: <last trouble>}`. The memory lasts as long as the OEP service runs and is not written to disk.
- New reasons: `engine-http` (the engine answered with an HTTP error, earlier reported as `network`), `no-results`, and the network reasons below. `network` now means only that Edge could not connect. The GUI texts are in zh-TW and en.
- Search also goes through OEP's policy proxy. Edge reaches the engine only through a per-search loopback proxy (`policyProxy`, now exported from `web-edge.ts`). The proxy resolves the name with the operating system and refuses this computer's own addresses. It refuses every name except the engine's own, Edge's background requests included, and chains to the system proxy when Windows chooses one. This replaces the c-ares lookup and the public-address-only rule for engine names. A private answer from the company's DNS is accepted for the fixed engine names; a loopback answer never is. Loopback test fixtures keep `--no-proxy-server`.
- Attributable failures. The service log (`service.log`) gets one JSON line per engine attempt: `{"event":"web-search-attempt","engine","outcome","results","status","errorText","durationMs","fallback","demoted"}`. It never carries the query (`onAttempt` in `browserSearch`).
- One turn (`apps/adapter/src/http/chat.ts`):
  - At most two searches run at once.
  - Identical queries (same tool, normalised text, domains, recency and count) are searched once and share the answer.
  - After a failed search (any issue except `no-results` and `rate-limit`), later searches in the turn return the same failure at once. The failure message tells the model that search is unavailable for the rest of the turn and to answer from its own knowledge.
  - A proxy failure (`proxy-unreachable`, `proxy-auth`) also stops page reads for the turn.
  - SearXNG is not tried after a proxy or DNS failure, because it connects directly with the same DNS.
- Reader. A script-built page whose browser read fails keeps its static text, with a notice that the page builds its content with JavaScript. A page without static text whose browser read fails reports `web-read-script-required` (issue `script`); its message says that this is not a network failure. The static read still comes first, and the browser read is only the second step.
- System proxy (`apps/adapter/src/opencode/system-proxy.ts`, `system-proxy-helper.ts`). On Windows, a hidden Windows PowerShell 5.1 helper starts early with the service. It asks WinHTTP for the user's proxy settings and the Edge proxy policy (`ProxyMode`, `ProxyPacUrl`, `ProxyServer`, `ProxyBypassList`, `ProxySettings`), and evaluates PAC/WPAD with `WinHttpGetProxyForUrl`. The Edge policy wins when set. A failed PAC or WPAD step falls back to the static proxy, as in WinINet. Answers are cached per origin for 5 minutes. When Windows does not answer within 10 s, the connection goes direct, as before. Loopback names are never sent to a proxy.
  - The policy checks run on the target host before any proxy is asked. Through a proxy, the local DNS gets 2 s, and a name it cannot resolve is left to the proxy. A name whose local answer is this computer stays refused. A proxy on this computer, such as a local authenticating proxy, gets the checked address instead of the name, so it cannot be used to reach this computer's loopback.
  - https goes through a CONNECT tunnel with end-to-end TLS (system CAs, as before), and http goes in absolute form. When a PAC answer lists several proxies, they are tried in order while one is unreachable. SOCKS entries are ignored.
  - Proxy authentication: Negotiate (Kerberos, with SPN `HTTP/<proxy host>`) and NTLM, signed by Windows SSPI with the signed-in user's credentials. OEP never sees a password, and NTLM stays on one connection. Basic and Digest are not supported, because OEP has no proxy credentials to offer; such a proxy is reported as `proxy-auth`. For plain-HTTP requests to a proxy that has asked for credentials, OEP first authenticates the connection with a HEAD request for the same URL.
  - Failures are named, and the names reach search reasons, web read errors (`web-read-proxy-*`, `web-read-dns`), the reader panel and the model's messages:
    - `proxy-unreachable`: a proxy is required but not reachable.
    - `proxy-auth`: the proxy asked for credentials that OEP could not provide, or refused them.
    - `proxy-blocked`: HTTP 403 or another refusal from the proxy.
    - `proxy-upstream`: the proxy answered 502, 503 or 504.
    - `dns`: the name could not be resolved, including a Squid `ERR_DNS_FAIL`.
- Rejected:
  - Relaying the proxy's 407 to Edge so that Edge's own integrated authentication answers it. Kerberos would get the wrong SPN (`HTTP/127.0.0.1`), and static reads would still need their own path.
  - A native Node module or a compiled helper executable for SSPI, because of build and AppLocker risk. OEP already relies on PowerShell `Add-Type` helpers.
  - Evaluating PAC scripts in Node. WPAD discovery and parity with Windows are hard to match.
  - Persisting the engine demotion to disk. It stays simple until field data shows a need.
  - Retiring Bing as the default engine. Demotion handles a throttled address without changing the owner's setting.
- Tests:
  - `tests/contract/system-proxy.test.ts`: proxy lists, bypass rules and plans; a synthetic upstream proxy with CONNECT, a Basic 407 and a connection-bound NTLM-shaped exchange; a synthetic PAC resolver; model reads through the proxy with loopback still refused; error classes; and on Windows, a real WinHTTP lookup and an SSPI NTLM token.
  - `tests/contract/web-tools.test.ts`: a script-only page.
  - `tests/e2e/web-tools.test.ts`: a timeout falls back within 10 s; an empty Bing page falls back and Bing is demoted, with attempt records; search through a synthetic proxy, with loopback refused and a proxy refusal named.
- Open: a live check on the company PC. Expected: search answers from DuckDuckGo after Bing's empty page, `service.log` has one `web-search-attempt` line per engine, and a JavaScript-only page reports that it needs a browser. A live check behind a real proxy (PAC with NTLM or Kerberos) is still needed where such a network exists.

## 2026-12-02 Chat turn latency: timings, transport, prompt size and tool loops

Branch `t3/instrument-optimize-turn-pipeline`. On the company PC (1.0.38, built-in Gateway) a direct "Reply OK" call took 1–2 s, but OEP turns took 25–60 s: a plain turn spent 4–6 s outside the model and tool turns 35–75 %. The first prompt was about 10.4k tokens even for "OK". `web-turns.jsonl` recorded model calls only.

**Where the time went** (fake model, 0 s per call, measured with `npm run benchmark:turn`)

- Every OpenCode API call opened a new connection and ran `netstat -ano` twice (listener and peer ownership check), 60–350 ms per call and over 1 s on a busy PC. A plain turn made 12–13 such calls in sequence (session read, permission update, broker check, prompt, outcome polling, submission count, reply read), about 2.6–3.5 s.
- Each turn started two workspace worker threads (Skill projection, model workspace check), each with Python attribute probes: about 0.7–1.6 s.
- The permission update was sent on every turn even when unchanged.

**Decisions**

- Transport (`ownerCheckedFetch`, opt-in `reuse`): every new connection is still checked before any request bytes. A connection that passed is not checked again, because the peer of an established TCP connection cannot change. Reads (GET, HEAD) reuse idle keep-alive connections; a read that hits a connection the server just closed is retried on a newly checked one. Writes (prompt, update, interrupt, permission replies) run only on a connection that never carried a request: checked for that request or kept briefly as a spare (at most 4, dropped after 4 s idle). `prewarm()` checks one spare at turn start, so the submission does not wait for netstat. Rejected: caching the netstat table (weakens the per-connection guard), a longer peer budget (already rejected in 2026-11), pooling writes (a stale keep-alive connection could make a submission's delivery uncertain).
- Turn preparation runs in parallel: web search source, session read, one workspace worker (`prepareTurn`: model workspace check and Skill projection share one Windows probe, or a single probe when every Skill folder already exists), broker readiness, connection prewarm. The workspace path is checked against the session before the worker starts. If the granted Skills changed meanwhile, they are projected again. The session permission update is skipped when OpenCode already holds the identical rule list (`samePermissions`).
- Instrumentation: each run record, `web-turns.jsonl` line and public run carries `timing` (queue, named phases, model calls with first-byte time, OEP tool runs with name, duration and outcome, overhead, the first request's estimated prompt size by part). Each `gateway.jsonl` model call carries `firstByteMs` and `prompt` (system, tools, tool count, history, this turn, attachments, total; estimated tokens of the request as sent upstream). No prompt, reply or tool content is logged. The chat shows one 「進階」 line per turn.
- Prompt size: the builder (11 tools), sandbox Python, Office (4) and Main's install/project proposal tools (7) are offered only when the conversation needs them: their Skill was loaded (skill tool call or `<skill_content>`), one of their tools was used earlier in the kept history, or the owner's own words of this turn (before the turn marker, not OEP's appended context) mention the subject. A group engaged in an earlier turn of the conversation (Skill loaded or tool used), and the builder group while the conversation has open drafts, stays offered after its calls leave the history window. A system line tells the model which Skill brings withheld tools. This is not a permission or gate: the tools stay granted and come with the Skill. The Skill catalog drops each `<name>` line that repeats the `<id>` and cuts descriptions over 300 characters at a sentence. Provider prompt caching is left to the gateway; OEP keeps tool order and system text stable within a conversation. Rejected for now: Anthropic `cache_control` markers (needs a live check that the company LiteLLM drops them for other providers).
- Tool loops (guidance, no limit): a short system line asks for direct answers to chit-chat, batched independent lookups (parallel tool calls were already allowed), granted knowledge before the web, and no repeated identical calls. An identical repeated lookup in one turn (web search/read, SearXNG, knowledge, BI, docs, specialists list, capability catalog/format) is answered from its first result with a `repeated` note; tools that act or observe changing state always run again.
- Streaming: there is no buffering until the turn ends; each model call's text reaches OpenCode and the chat when that call ends (the benchmark checks the reply is visible before the turn is recorded). Token-by-token streaming is not done: the relay replaces a whole answer with `[redacted]` when a credential or gateway marker appears anywhere in it, so forwarding earlier tokens would leak text that the rule must hide. Changing that rule needs an owner decision.

**Results** (`npm run benchmark:turn -- --runs 5`, fake model, medians; "before" is `300c4a0`, run back-to-back on the same PC; an earlier baseline on the same PC under heavy load had 4.9–8.5 s plain-turn overhead)

| Scenario | Before total / OEP overhead | After total / OEP overhead |
| --- | --- | --- |
| Plain turn, 0 s model | 1.59 s / 1.59 s | 0.32 s / 0.32 s |
| Plain turn, 1.5 s model | 4.28 s / 2.58 s | 2.02 s / 0.52 s |
| 3-call tool turn, 0 s model | 1.78 s / 1.78 s | 0.49 s / 0.49 s |
| 3-call tool turn, 1.5 s model each | 6.39 s / 1.77 s | 5.09 s / 0.57 s |

First prompt for "OK" (estimated tokens): 11,203 → 5,125 (tools 7,583 in 35 definitions → 1,964 in 12; system 3,275 → 2,816). The reply is visible in the conversation state about 20 ms after the model call ends, before the turn is recorded.

## 2026-12-02 Try OpenCode's hosted Exa search before Edge

- OpenCode 2.3.2 ships Exa, Firecrawl, Parallel, Tavily and TinyFish integrations. Its Exa provider calls `web_search_exa` at `https://mcp.exa.ai/mcp` without a key by default and requests up to eight results. Native tools can select it via `websearch.provider = "exa"`. The native integration can read a connected credential or `EXA_API_KEY`, which the pinned implementation sends in an `exaApiKey` URL parameter. The pinned server's `POST /api/websearch` turns upstream request failures into a generic service-unavailable error, so it loses the upstream HTTP status and retry header. OpenCode Console's separate hosted search requires a connected, enabled Console workspace and costs $0.01 per successful search. [Pinned providers](https://github.com/anomalyco/opencode/blob/v2.3.2/packages/core/src/plugin/websearch/index.ts) · [Pinned Exa provider](https://github.com/anomalyco/opencode/blob/v2.3.2/packages/core/src/plugin/websearch/exa.ts) · [Pinned HTTP handler](https://github.com/anomalyco/opencode/blob/v2.3.2/packages/server/src/handlers/websearch.ts) · [Console hosted search](https://opencode.ai/docs/console/websearch)
- Exa documents keyless hosted search as free and rate-limited but publishes no numeric keyless allowance. An optional API key charges the Exa team's plan. The published Starter API plan gives eligible teams $10 monthly plus a $10 onboarding bonus and permits 10 queries per second for standard search. Developer and Growth list 25 and 50 respectively. Exa documents HTTP 429 for throttling and HTTP 402 for exhausted credits, a spent key budget or certain missing-key paths. Its hosted MCP documentation also identifies 403 as a possible keyless network refusal. [Exa MCP](https://exa.ai/mcp) · [Exa billing and rate limits](https://exa.ai/docs/admin/billing) · [Exa error codes](https://exa.ai/docs/admin/error-codes)
- OEP calls the same Exa MCP tool directly from its existing `oep_web_search` and sends any optional key in Exa's documented `x-api-key` header. Windows Credential Manager holds it under `OEP/Search/Exa` via the named `OEP_EXA_API_KEY` reference. OEP handles HTTP 429, 402 and MCP quota errors, preserves a valid `Retry-After` or waits one hour for quota or service failures, and persists the reason and expiry in the Web data directory. A successful response or a changed credential clears the saved cooldown. A valid empty Exa response returns no results. The existing model tool policy continues to govern searches and result reads. Exa results exclude nonpublic hostnames and literal private addresses before they reach the model. The reader refuses loopback addresses and redirects to this computer.
- The automatic order is Exa, DuckDuckGo in Edge, Bing in Edge, bundled SearXNG when enabled, then the configured Gateway search tool. The new order replaces stored browser engine preferences. Browser demotion does not reorder DuckDuckGo and Bing in this sequence. Existing shared proxy failures can skip a futile Edge retry, and proxy or DNS failures can skip SearXNG. The chain has a 10-second budget, with at most 2.5 seconds for Exa, and retains the turn's two-search concurrency and duplicate-query reuse. Logs carry engine, outcome, HTTP status and duration without queries or keys. Settings displays the order and state of each source.
- The OpenCode source and standalone Exa MCP server are MIT-licensed. OEP uses the remote service and adds no Exa server package. Exa's hosted-service terms and documentation govern use of the endpoint and its output, including limits on redistribution or resale and third-party rights in returned material. [OpenCode license](https://github.com/anomalyco/opencode/blob/v2.3.2/LICENSE) · [Exa MCP server license](https://github.com/exa-labs/exa-mcp-server/blob/main/LICENSE) · [Exa terms](https://exa.ai/assets/Exa_Labs_Terms_of_Service.pdf)

## 2026-12-02 Project archive

Owner report (1.0.38 to 1.0.40, Windows): projects could not be deleted. Reproduced with synthetic projects through the adapter API and Chromium. The owner then decided (same day) that a project is archived, never deleted.

**Causes found**

1. The 專案 sidebar section had no remove action. Its ⋯ menu offered 開啟, 設定, 變更 and 解除綁定 only. Removal was reachable only from the assistant list or the assistant's settings page, labelled 刪除智能體.
2. Removing a project folder binding (deleting the assistant, or 解除綁定) ran the folder ACL release inside the request: `project-folder-acl.ps1` through `windows_project.py`, with an 8 s PowerShell limit and a 10 s Node limit. Windows rewrites the inherited rules of every entry below the folder. A project with 100,000 files, typical after `npm install` or a Python environment, failed every time after 8.1 s with `409 project-folder-conflict` (「資料夾或檔案已變更…」). 20,000 files took 1.3 s.
3. The same release pins the folder by its recorded identity. A project folder the owner had deleted, moved or recreated failed instantly with the same 409, and retrying could never succeed.
4. Removal answered `agent-busy` while any of the assistant's turns was unfinished. A helper (Codex, Claude Code) turn interrupted by a restart stays `indeterminate` with its work lease held, and `canResolveTurn` refuses external runs, so it never finishes by itself. That assistant could never be removed.

**Decisions (owner)**

- The project ⋯ menu offers 封存, and the assistant settings page offers 封存專案 for a project assistant (the assistant list menu too). Archiving deletes nothing: not the project folder, not OEP's records (binding, folder access, location, conversations, schedules, pending changes, helper working copies). It needs no confirmation because nothing is lost. A project assistant has no delete action in the UI.
- Archiving sets the assistant to `archived` without detaching its folder (API action `archive`, previously unused by the UI, now keeps the binding). It first stops the assistant's own work: queued turns are cancelled, running turns are stopped like the stop button, turns left `indeterminate` (including helper turns) are closed as cancelled with their lease released, and project terminals are closed. Telegram messages in progress and delegated work that already runs still answer `agent-busy`, with a message naming them. A bound bot still answers `agent-channel-bound` (archiving does not unbind it).
- 已封存的專案 (collapsed, below the project list) lists archived projects with 取消封存. Restoring is the existing `restore` action; the project comes back with the same binding, revision and access. Archived projects are not listed under 已刪除的智能體. Their file, terminal and secret routes stay refused while archived.
- Schedules of an archived assistant are paused without changing them: the scheduler skips their occurrences and moves the check time forward. After restoring, the next occurrence runs; occurrences missed while archived do not fire. The same applies to schedules of a deleted (archived) assistant. Rejected: setting the schedules to `paused` (would need a record of which ones archiving paused, and could override an owner's own pause).
- Rejected (owner): deleting a project, and an option to delete a folder OEP cloned.

**Robustness kept for deleting an assistant and for 解除綁定**

- Removing a binding only deletes OEP's rows in the settings transaction. The grant row stays as a record of rules still on the folder, and `ProjectFolders.releaseGrants()` revokes them after the transaction with an asynchronous worker (30 minute limit, no event loop blocking). A folder that is gone or replaced drops the record without a release. A failed release keeps it, audits `project-folder-release-failed`, and retries on the next removal or start. Re-binding the same path while a release runs answers `409 project-folder-releasing`; otherwise an unused grant is replaced, never reused. A renamed folder keeps OEP's inert rules (read for the OEP sandbox SID, deny write); OEP cannot find it. While a release runs, its worker holds the folder open, so deleting that folder by hand can fail for the few seconds (minutes on a very large tree) the release takes. Rejected: raising the synchronous limit (blocks the adapter and still fails on larger trees), a new table for pending releases (schema bump and rollback cost for what the existing grant row already records).
- Deleting an assistant stops its work and terminals like archiving. A change being applied or reverted answers `409 project-change-busy`.

**Verification**

- `tests/contract/project-archive.test.ts`: archiving a busy project (session, queued and stuck helper turns, terminal, pending change, schedule) stops its turns and terminal and leaves every project record identical; restoring brings the same binding back and terminals and sessions work again; deleting an assistant whose folder is gone; a change being applied.
- `tests/contract/scheduled-tasks.test.ts`: an archived assistant's schedule queues nothing and stays unchanged; after restoring, the missed occurrence does not fire and the next one does.
- `tests/contract/assistant-project-folders.test.ts`: missing, moved and failed releases; retry restores the original DACL.
- `tests/e2e/project-archive-browser.test.ts` (Chromium, zh-TW and en at 390 px, zh-TW at 1440 px): 封存 in the project menu and no delete item, the project moves to 已封存的專案 and not to 已刪除的智能體, records and files unchanged, 取消封存 restores it, no horizontal scroll at 390 px; 封存專案 and 取消封存 in project settings.
- Reproduction before the fix (assistant deletion): 100,000-file folder 409 after 8.1 s; deleted or renamed folder 409. After: 200 in 0.6 s and 0.2 s.

## 2026-12-02 Recover the selected gateway and finish scoped chat continuations

- Setup retains the saved built-in port, checks readiness against that port, and gives the detached process 90 seconds to start. When the start result is inconclusive, setup reads status again before reporting failure. Python's loopback health and model-list requests bypass Windows and environment proxies. A fixture reproduced a listening gateway that the default proxy-routed probe could not reach. The finish page uses short localized status lines for the available height.
- Local-only setup reports an absent firewall rule as `not-needed`. The log distinguishes a failed rule query, silent setup, a declined prompt, an elevation error, helper failures and a rule that remains after removal. The helper removes the named rule from the local policy store. Setup verifies the active rule again afterward.
- The adapter checks only the selected built-in gateway every five seconds. Two failed health observations trigger recovery, with a grace period for a newly starting process. Recovery refreshes missing or expired upstream sign-in, reuses the selected port, and backs off from 10 seconds to five minutes when it cannot keep the gateway ready. A live setup activity marker pauses recovery during runtime replacement. The Settings card and chat banner show the restart or retry reason. An explicit Stop in Settings pauses recovery until the next start, sign-in or connection check. Windows checks the tracked process's executable before treating its PID as owned.
- OpenCode 2.3.2 inserts an output-limit continuation as a synthetic user-role message. The relay now identifies the original scoped user message across that specific continuation and keeps checking its nonce, model and live permissions. A pinned OpenCode fixture sends four tool completions followed by a length-truncated response and a final answer. The sixth call reaches the model. Relay 409s now carry fixed diagnostic codes without prompt data.
- A durable final assistant answer verifies an ordinary chat turn even when OpenCode reports a later failure. If outcome verification loses the connection, OEP checks the original submission and waits for the upstream session, inbox and permissions to settle before releasing the dispatch lease. The queued message can proceed once there is terminal evidence. An unproven submission stays available for reconciliation without being replayed.
- The chat broker reports an authorized tool exception, disconnect or timeout as a tool result that the model can use in its next step. It sends timeouts just before the existing OpenCode tool deadline. A transient socket or peer read failure does not interrupt an active tool. After a persistent observation failure OEP inspects the saved messages before requesting an interrupt. A finished session with partial text shows that text and the reason the answer remained incomplete. A delayed fake stdio tool exercised both an explicit error and a timeout with the pinned OpenCode runtime.

## 2026-12-02 Route messages sent while a turn runs: merge or fork, a turn pool and a project write lock (owner-approved design)

The routing and pool defaults in this record were superseded by the [explicit busy-input decision](#2026-12-02-use-explicit-busy-input-modes-and-retry-gateway-overload).

Branch `t3/route-running-chat-messages`. Until now a web message sent during a running turn waited behind it (one waiting message, a further one got `turn-pending`), the model seat ran one turn at a time across all conversations, and the relay knew only one running turn. The owner approved routing instead.

**Behaviour**

- **Routing.** A web message sent while its conversation's turn is running, waiting or being checked is routed (`apps/adapter/src/runs/turn-routing.ts`). Rules decide first, without a model call: a short continuation (「好」, 「繼續」, "ok", …), a message with attachments, a quote of the running turn, or a short reply after the running turn asked a question are related. Otherwise one model call (`runtime.relatedness`: the knowledge relay's direct completion, no turn seat, the approved alias whose name marks a small model such as `mini`/`haiku`/`flash`, else the default alias, 60 output tokens) gets the running request, the running turn's latest output and the new message, at most 600 characters each, and answers `{"related": true|false|null, "reason"}`. The whole check has 1.2 s. Late, failed, unparsable or `null` → fork. A turn still being checked (`indeterminate`) always forks.
- **Merge.** The message is stored as `pending` in `web_routed_messages` (migration 037) against the running run. The relay asks the turn boundary for its merged messages on every model request (`TurnBoundary.merges`) and inserts them as additional user messages (`merged-messages.ts`): first delivery with the next request, then repeated at the same place (after the tool result the model had seen) in later requests, because OpenCode's own history does not contain them. First delivery marks the message `consumed`. A merged message the turn ended before using runs as the conversation's next turn (`follow-up`, several merged messages as one message). External helper CLIs cannot take input mid-run, so their merged messages always become the follow-up turn, which resumes the same helper session (existing session reuse). Chat shows 「已併入目前工作」 (pending: 「（將在下一步讀取）」).
- **Fork.** OEP opens a new conversation with the same assistant, workspace, project and model, copies uploaded attachments, and starts the message there at once (same message ID as the fork's run). The original conversation shows 「已另開對話處理：<link>」; the session list fetches the new conversation. A message with local references or project file selections cannot be forked (`routed-fork-unavailable`).
- **Correction.** `POST …/sessions/<id>/routed-messages {id, to}`. 「改成併入」 stops the forked turn if it is still active, hides a fork conversation that contained only that turn, and merges into the running turn (or runs it next when nothing runs). 「改成另開」 withdraws a not-yet-consumed merge (or a follow-up turn that has not started and carries only this message) and forks it. A consumed merge can still be forked; the running turn has already seen it.
- **Logging.** One `turn-route` line in `web-turns.jsonl` per decision and correction: message, session and target run IDs, decision, reason code, `auto`/`owner`, whether a model call was made, latency. No text. The model's short reason is stored with the message for the tooltip only.
- **Turn pool.** `ModelSeat` became a FIFO pool (`apps/adapter/src/opencode/model-seat.ts`): up to N turns at once across conversations, N from 「同時進行的工作」 in the turn settings (1–8, default 3, stored as a settings row; applied at start and on save). It protects the gateway quota; it is not a turn limit. External helper turns now take a seat too. A turn waiting for a seat shows 「排隊中（等待其他對話的工作完成）」 (`queued: "pool"` on the run). A hold (a turn whose upstream session may still be active) occupies one seat until released instead of blocking all model work.
- **Project write lock.** In-memory per assistant project folder (`ProjectLocks`). External helper turns of a project-bound assistant take it before running; gateway turns take it at their first terminal command (commands run in or stage to the project folder) and keep it until the turn ends. Seats are taken before the lock, never the other way round, so the two cannot deadlock. Waiting shows 「排隊中（等待同一專案的其他工作完成）」 (`queued: "project"`). Read-only turns never take it.
- **Concurrency plumbing.** The relay keeps a set of running turns and picks a request's turn by the marker in its latest turn message; each model call is recorded with `turn` (scoped relay), so concurrent turns keep their own calls. Ending one turn removes only its boundary. Tool tickets keep one attempt per running turn (still one per session or run) and find a ticket's attempt by token. Web chat work items use the existing non-exclusive class `verified_read`, so conversations of the same assistant are claimed together; `serialKey` still runs one conversation's turns in order. Channel, delegated and scheduled turns keep the assistant-wide write lease.
- **Explicit choice (owner request after the tool comparison below).** While a turn runs, a 「送出方式」 menu next to 「送出新訊息」 offers 自動判斷 (default), 插入目前工作 (`merge`), 排在後面 (`queue`) and 另開對話 (`fork`); the turn input carries `route`, the decision is logged as `owner-merge`/`owner-queue`/`owner-fork` and no check runs. The menu returns to 自動判斷 after each message. Tab (only while a turn runs and the box has text, so normal Tab navigation stays) sends 排在後面.
- **Queue.** `queue` messages never enter the running turn. When it ends, merged messages it did not reach run first as one message, then each queued message runs as its own turn in the order sent (the next ones wait for the turn just started). A turn OEP cannot confirm forks them instead.
- **Waiting messages.** Merged messages not yet read and queued messages are listed above the composer (「等待中的訊息」: 將插入目前工作／排在目前工作之後) with 編輯, 移除 and 改成排在後面／改成併入. Alt+↑ with an empty box takes the latest one back into the composer (removed from the list, send menu set to its choice). Edits and removals are refused (`routed-message-used`) once the model read the message; a read message cannot be queued, but can still be forked. Logged as `owner-edited` / `owner-removed`.
- **Timeline.** A consumed merge records `consumedAt`; the transcript shows 「↳ 你的訊息在這裡併入：「…」」 inside the running turn's assistant message at that moment (before the first tool card that started later), and the message bubble shows when it was read. A forked conversation shows 「這個對話由另一個對話中的訊息另開：<link>」 (`forkedFrom` in its state).
- **Keys and stop.** Esc in the composer stops the running turn (as 停止處理). Merged messages it had not read then run next as one message, like Codex re-sending pending steers after an interrupt. A running-turn hint under the composer lists Enter, Tab, Alt+↑ and Esc.
- UI: while a turn runs, 「送出新訊息」 and the send menu sit next to 「停止處理」 (Enter sends through it; on narrow screens the three take their own row); the regular 送出 stays disabled so pages and tests that wait for an idle composer keep working. After a send the composer keeps text typed in the meantime. zh-TW and en.

**How other tools handle messages sent during a running turn** (researched 2026-12-02; sources pinned)

- **OpenAI Codex CLI** (`openai/codex` at `d62166e0c83029d2be914c8debbaa9b9a2b37833`, `codex-rs/tui/src/`): Enter steers into the running turn, delivered after the current tool call; this has been the default since rust-v0.98.0 (PR #10690). Tab queues the message for the end of the turn (`bottom_pane/chat_composer.rs`). A preview above the input lists "Messages to be submitted after next tool call" and "Queued follow-up inputs" (`bottom_pane/pending_input_preview.rs`). Shift+← or Alt+↑ pulls the latest queued message back to edit (`keymap.rs`, `chatwidget/interaction.rs`). Esc interrupts and re-sends pending steers as one new turn (`submit_pending_steers_after_interrupt`). The Codex app and IDE extension have a follow-up setting (steer or queue) and Cmd/Ctrl+Shift+Enter flips it for one message.
- **ChatGPT web**: there is no message queue; OpenAI support said in Sept 2026 that an editable queue for Chat is a feature request. You stop generating and then regenerate. Editing an earlier message creates versions, and "Branch in new chat" continues in a new chat while the original stays unchanged ([help](https://help.openai.com/en/articles/7996703-troubleshooting-chatgpt-error-messages), [help](https://help.openai.com/en/articles/10056348-finding-your-chats-projects-and-files-in-chatgpt)).
- **Hermes Agent** (`NousResearch/hermes-agent` at `c93b0ae4e075bc6996e5bf714f97b6254edbb106`):
  - Each chat has a lock. A message that arrives during a turn goes to `_handle_message_while_active` in `gateway/platforms/base.py`. `/stop`, `/new`, answers to pending questions and approvals bypass it.
  - The configured `busy_input_mode` (`steer`, `interrupt` (default) or `queue`) is applied by `_resolve_busy_steer_or_redirect` in `gateway/run_busy.py`.
    - A steer is added as a new user message right after the latest tool result (`apply_pending_steer_to_tool_results` in `agent/agent_runtime_helpers.py`). A steer that comes too late becomes the next turn (`agent/turn_finalizer.py`).
    - Queued messages are first-in, first-out, one turn each, capped at 32 (`_queue_or_replace_pending_event`).
    - Interrupt is downgraded to queue while subagents run.
  - `/bg` runs a separate session and `/btw` answers a side question from a snapshot.
  - In the CLI, Enter follows the mode, Tab queues and Ctrl+C stops.
  - It has no automatic relatedness check.
- **Adopted:**
  - Steer placement after the latest tool result, and a late steer becoming the next turn. OEP already did both; this matches Hermes.
  - Queued messages as separate turns in order (Hermes), replacing one combined message.
  - A visible list of waiting messages with edit and remove (Codex preview, Hermes `/queue`).
  - Tab to queue and Alt+↑ to take a message back (Codex).
  - Esc to stop, with unread merged messages running next (Codex).
  - A per-message explicit choice (Codex flip key, Hermes modes) next to the automatic default the owner approved.
  - A fork as a separate conversation with a backlink (Hermes `/bg`, ChatGPT branch in new chat).
- **Not adopted:**
  - Hermes's "interrupt/redirect" (cancel the current model call and continue with the correction). It can drop partial work; Esc plus 插入目前工作 covers it.
  - `/btw` side answers. A fork covers them.
  - Shift+←, which moves the text cursor in a multi-line box.
  - A setting for the default mode. The owner chose automatic as the default, and the menu gives a per-message override.
  - Rate-limited status replies (Hermes posts them to chat platforms). The markers in the transcript replace them.

**Rejected**

- Migrating `agent_work_items` to drop the unique per-assistant write-lease index: the reconciliation and upgrade tooling pin that schema; the existing `verified_read` class gives the same claiming behaviour without a schema change.
- Injecting merged messages into OpenCode's session (a second prompt): OpenCode would queue it as its own turn after the running one, which is exactly the old behaviour.
- Holding all seats for an in-doubt turn: with a pool it would stop every conversation for one unverified turn.
- Locking the project for every turn of a project-bound assistant at dispatch: gateway turns rarely write, and the owner asked for read-only turns to run in parallel.
- Merging when the check is uncertain: a fork cannot corrupt the running work; one click moves it back.

**Tests** (fake models only): `tests/contract/chat-turn-routing.test.ts` (merge consumed at the next step without a model call; follow-up when the turn ends first; unrelated fork runs concurrently in a new conversation of the same assistant; check timeout and uncertain answer fork; correction both ways; four turns with three seats, the fourth `queued: "pool"`; the setting), `tests/contract/turn-routing.test.ts` (rules, verdict parsing, check budget, pool order/holds/capacity, project lock order/abort, merge injection placement, a real relay with two concurrent turns, per-turn call records and merge delivery), `tests/e2e/external-helpers.test.ts` (merge into a running Codex fake turn becomes the next input of the same helper session; a second conversation of the same project waits with `queued: "project"`), `tests/e2e/turn-routing-browser.test.ts` (real runtime with a fake model: merge and fork markers, fork link and backlink, session list, send menu 排在後面, editing and removing waiting messages, Tab and Alt+↑, both corrections, the timeline marker at the turn's second step, the queued message as the next turn, Esc stopping a turn, zh-TW and en at 390 px). `chat-turn-routing.test.ts` also covers the explicit choices, two queued messages as two turns in order, edit/remove before and after the model read a message, queue→merge, and the fork backlink. `chat-turn-queue.test.ts` (one waiting message, a further one 409) was replaced, its behaviour superseded. The dispatcher restart test now checks that the in-doubt turn holds one of three seats.

## 2026-12-02 Integrate running-message routing with main

The routing and pool defaults in this record were superseded by the [explicit busy-input decision](#2026-12-02-use-explicit-busy-input-modes-and-retry-gateway-overload).

- The relay selects the concurrent turn by its marked user message. It checks that message's nonce, model and live permissions across OpenCode's output-limit continuation. Merged messages are added after the tool results, including error results, and replayed at the same position on subsequent requests. The relay marks delivery when the upstream accepts the request. Grouped tools consider the merged owner's words, and run timing and outcome checks use only that run's model calls.
- Gateway and helper turns share the configurable pool. An indeterminate turn holds one seat until its outcome is recorded. Pending replies stay with a Gateway turn while automatic reconciliation checks its outcome. Once resolved, its unread merges and queued replies advance in the original conversation. A turn that cannot be reconciled automatically still uses the routing branch's fork behavior. A helper follow-up goes through native session reuse and the project write lock.
- Archiving or deleting an assistant stops its previously accepted turns, including forks, and closes pending routed messages with the inactive-assistant status. OEP prevents follow-ups and new forks during the stop, so releasing a seat cannot restart work for the project. Restoring a project retains its conversations and routing history.
- The relatedness check uses the gateway's current model catalog and prefers a served small model. When discovery is unavailable or stale, routing uses its local rules and forks uncertain messages. The check has its own request budget. Chat turns retain the owner's no-turn-limits decision.
- Web migration 037 follows 036. Upgrade reconciliation verifies the new table is empty when it is added, and checks its schema and preserves its records on subsequent upgrades. Both browser test segments remain registered. The old single-waiting-message assertion was retired and its later reconciliation cases now exercise explicit queue routing.

## 2026-12-02 Use explicit busy-input modes and retry gateway overload

This owner decision supersedes automatic relatedness routing and the three-turn default in the earlier routing and integration entries.

- Enter steers the current Gateway turn by default. Settings can choose steer, queue, fork, or interrupt as the default, and the composer can override it for one message. A fork explicitly starts a new conversation. Interrupt stores the replacement first, confirms the stop, retains partial output, and runs the replacement ahead of ordinary queued messages. Tab queues, Esc stops, and Alt+↑ restores the last queued message to the draft before removing it. Waiting messages can be edited, removed, reordered, or sent by another route.
- Codex CLI sends steering input during a turn and offers Tab for a follow-up. Codex also supports isolated worktrees for parallel work. Hermes offers steer, queue and interrupt modes, `/queue` controls and explicit `/bg` sessions. OEP adopts an explicit mode and keeps project folders shared under a writer lock. [Codex CLI](https://learn.chatgpt.com/docs/codex/cli), [Codex composer](https://github.com/openai/codex/blob/d62166e0c83029d2be914c8debbaa9b9a2b37833/codex-rs/tui/src/bottom_pane/chat_composer.rs), [Hermes CLI](https://hermes-agent.nousresearch.com/docs/user-guide/cli), [Hermes messaging](https://hermes-agent.nousresearch.com/docs/user-guide/messaging).
- A blank or zero concurrency setting admits independent conversations without a count cap. A positive whole number sets an owner-chosen cap on active turns. Gateway 429 and 503/529 responses trigger a per-model cooldown and an automatic retry, honoring Retry-After. While a cooldown or probe holds a request, the conversation shows 「排隊中（模型忙碌）」. A turn with an indeterminate outcome keeps its own conversation blocked without consuming an active slot.
- The relay claims the actual revision before sending it. An ambiguous disclosure is recorded for the owner and stays out of the follow-up queue. Inputs the relay cannot deliver faithfully, including native images, local references, quotes and workbook requests, retain their full payload in a follow-up. External helpers take new input when the current turn finishes.
- A fork has a durable reservation before session creation. Correction withdraws an unstarted fork only after confirming cancellation, or copies the message if work may already have run. The earlier run and its output stay visible. The next run, its work item and pending queue transfer commit together. Startup resumes interrupted admissions and drains terminal-run queues.
- The physical project folder identity serializes helper turns, assistant terminal commands, web file and workbook writers, and project Apply/Revert. Builder tools serialize mutations by draft ID. Workflow knowledge writes use the knowledge store's existing SQLite transaction. Windows helper jobs wait for release until OEP records the wrapper PID, so restart recovery and Stop can verify the owned job is gone. Legacy records without job identity stay indeterminate.

## 2026-12-02 Reconcile interrupted chat work, pace recovery and preserve unsent drafts

- After restart, OEP checks the submission ID against OpenCode's durable inbox and paged transcript. Two successive idle observations and a final check can establish that a submission never arrived. OEP closes that turn and drains the interrupt replacement before ordinary queued work. Rejected treating one idle response as proof or replaying the original submission when its outcome is unknown.
- A routing correction moves a message only when OEP can withdraw it before execution starts. Once it has started, Copy to draft returns the original input to the composer and waits for the owner to send it. The earlier turn and output stay visible. Rejected stopping and rerunning a started fork because it can repeat effects.
- An interactive terminal takes the physical project folder's writer lock before the shell launches and holds it until the Windows Job has no processes. It shows when another writer holds the folder, and the owner can close a waiting terminal or release the active one. Rejected detecting individual commands from shell prompts or input because scripts, shell profiles and background descendants can write outside those boundaries.
- A definitive Gateway refusal returns claimed steers to their queue. Every retry rebuilds its request from the current revisions and claims them immediately before sending. Ambiguous upstream failures keep the disclosure record. Recovery starts with one request per busy model and increases admissions after successful responses until the waiting cohort drains. Rejected reusing the refused request body, releasing every waiter after the first probe, and adding a permanent concurrency limit.
- An interrupted relay saves the received assistant text after applying the same redaction used for complete responses. The transcript places it after the turn's OpenCode output. Tool calls remain buffered for validation. Rejected publishing raw stream frames or discarding the received text on Stop.
- Alt+↑ stages a recall in the browser tab's session storage before the server removes the message. The removal is idempotent under a transfer token and the original queue revision. OEP combines the recalled content with later typing once removal is confirmed. If delivery won, only the staged part is discarded and the composer reports that it was already sent. Rejected restoring into an in-memory draft before removal and comparing the entire composer on conflict.
- Queue edits carry the revision captured when the owner opened the editor. A conflict leaves the edit open. Enter, Tab, Esc and Alt+↑ share both IME event checks so composition can finish before a shortcut runs. Rejected refreshing the revision behind an open editor or relying on only one browser composition signal.

## 2026-12-02 Keep interrupted turns, project writers and recalled input recoverable

- Preserve validated assistant text on interrupt after applying the configured redaction patterns to complete values and withholding any matching prefix at the end. Keep a model's cooldown admission occupied until the completion has passed body and stream validation. Rejected saving a raw stream tail or widening admissions on the status headers.
- Start assistant folder commands in the same Windows Job mechanism as the interactive terminal. The wrapper ends descendants and waits for zero Job processes after command exit, Stop, or owner-process exit. A recorded live helper Job keeps its physical folder reserved across adapter restarts. Restore recorded owners before admitting writers and release the reservation once the wrapper is gone. Rejected parent-PID tree enumeration and expiring a live writer's lock on a timer.
- A helper waiting on a project occupies no model seat. After acquiring its folder, it takes an available seat or releases the folder and retries once a seat frees up. This allows a Gateway turn already in the pool to take the folder for a tool. Project status identifies the blocking Job or terminal and links to it when it is available. Rejected waiting for one resource while holding the other.
- Reconcile a lost Stop receipt against the durable inbox, transcript, active state and permissions. A live Stop with consecutive idle observations can settle as cancelled. Startup can close an absent workbook submission and advance its recorded replacement. Workbook output still needs its own verification. Rejected replaying a possibly submitted turn or treating a Stop transport error as evidence that work is still running.
- A follow-up remains visible until the transcript has its user message. A definitive preparation failure can restore the input to the composer without submitting it. Recalled drafts persist the submission ID and signature before sending and reuse them for matching retries after a reload. Rejected hiding the row on dispatch or assigning a fresh ID after an ambiguous response.
- Queue edits and removals compare the expected revision in their SQLite write. A reorder checks the revision within its transaction and advances both affected revisions. The running composer transmits its selected route explicitly, including Tab's queue action when it matches the displayed default. Rejected inferring explicit keyboard or menu intent from an asynchronously updated settings value.

## 2026-12-02 Consolidate assistant text safety, project writer ownership and interrupt recovery

- The relay and adapter use the same assistant-text sanitizer for complete responses, interrupted streams, Stop receipts, helper replies and recovered transcripts. It normalizes text and removes transport markers before checking complete configured secrets and withholding trailing prefixes. Applying those transformations afterward could join fragments into a credential. Per-path redaction and sanitizing each stream frame separately were rejected because text can span frames and reach persistence along several paths.
- A Windows helper turn, interactive terminal or assistant command reserves the physical folder through a named Job. OEP journals the Job identity before allowing launch. The wrapper and observer share a Windows mutex for launch and membership checks. After restart OEP revokes permission to launch and restores each journaled reservation before admitting other writers. Normal exit and Stop both release a reservation only after Windows confirms zero active members. Named Jobs remain controllable from the project's waiting status after the adapter restarts. Wrapper PID checks and timers were rejected as release evidence because descendants can outlive the wrapper. Non-Windows callers keep the existing process and in-memory lock fallback. Pre-upgrade helper records that contain only a PID keep their legacy recovery behavior until that wrapper exits. [Windows Job Objects](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects)
- The interrupt record stores the replacement, its target run and the original OpenCode submission ID. Reconciliation can retry Stop while the original owns the conversation. Consecutive idle checks of the active session, inbox, permissions and transcript settle a restarted interrupt even when a workbook prompt is present in the transcript. Workbook publication still requires its own verification. The replacement's run, queue transition and transfer of remaining messages commit together. Replaying the original, treating a lost Stop response as final and admitting a replacement based on the relay's local cancellation were rejected because they could repeat work or overlap with a live turn.
- A project tool suspends its model seat while it waits for the folder. If capacity is unavailable when the folder opens, the tool releases the folder before it waits for a seat. This lets an unrelated turn use the pool and lets another writer use the folder. A malformed completion fails wire validation before the Gateway can increase its cooldown window.
- The composer defaults to the server's saved routing setting. A menu override or Tab sets the choice for one message. Archive and delete commit pending-queue changes with the assistant state. If archival fails after Stop, the active project resumes draining its preserved queue.

## 2026-12-02 Confirm steer delivery at the forward, free unobservable project writers and keep Stop a way out

Fifth review round of the busy-input routing (branch `t3/repair-turn-routing-5`). These records replace parts of the earlier routing entries where noted.

- **Withhold a credential prefix only in text that was cut off, and only for keys.** A complete answer has whole secrets replaced and nothing else. The trailing-prefix rule applies to an interrupted or stopped partial, a helper reply that is still streaming, and a slice that actually truncated a reply or delegation summary. Only the gateway key, the relay key and secrets the owner entered count for it. The earlier round ran the rule on every assistant text, so with a local gateway an answer ending in "h" or "1" lost its last character, and with any key one ending in that key's first character did too. The gateway URL and host are still replaced when they appear whole. Their prefixes are ordinary words and digits, and part of an address grants no access. A saved partial is sanitized as complete text when it is shown, because the rule already ran where the text was cut and running it again clips more. Rejected: a minimum prefix length for URL and host values (still clips real words), and dropping the rule for partials (a key split by the cut would be shown).
- **A steered message counts as delivered when its completion is forwarded, not when the gateway answers.** The relay claims a message just before the request leaves and confirms it immediately before it writes the completion to OpenCode. Every other outcome returns the claim to pending: a 5xx or 408, a dropped connection, a stream that fails validation, a non-stream answer, Stop and an interrupt. The retry of the same step then carries the current revision, or the follow-up turn does. This is safe because the relay buffers a completion and forwards it whole: before that write nothing the model produced has reached OpenCode, so sending the message again cannot run anything twice. While a request is in flight the message still cannot be edited, removed or started as a turn. A turn that has ended returns claims no request is carrying, a request that ends after its turn triggers the drain, and a restart returns every unconfirmed claim. This supersedes "ambiguous upstream failures keep the disclosure record" (third and second round entries). If an unconfirmed record with no request behind it ever exists, the list shows 「複製到草稿」 for it. Rejected: confirming on the response headers (a stream can still fail), keeping the unconfirmed state for the owner to resolve (the message was silently dropped from the turn and the queue), and replaying the old request body (it can carry a revision the owner has since edited).
- **A project writer's launch permit is consumed, and an unconsumed permit proves nothing ran.** The Windows wrapper renames its permit under the launch gate before it starts anything and writes its own PID and start time into it. OEP revokes a permit with the same rename, so the first rename decides. A revoked permit releases the folder with no further evidence, in the running adapter and after a restart. A permit that cannot be renamed, for example while antivirus holds the file, can still start a writer: passive checks keep the reservation and retry, and the owner's Stop goes on without it. Before, a release always needed the Job observer, which compiles native code with Add-Type. Where Add-Type or csc is blocked, TEMP is unwritable or antivirus interferes, the observer cannot run, so the folder stayed reserved and was reserved again after every restart.
- **When Windows cannot be asked about a Job, OEP goes by the wrapper that owns it.** The wrapper holds the only handle of a kill-on-close Job, so the Job's processes end with the wrapper. A wrapper this adapter started is known by its process handle: once it has exited the folder is free, and Stop ends it. A wrapper from before a restart is found by the PID and start time in its consumed permit, checked with built-in PowerShell cmdlets that also work in Constrained Language Mode. An explicit Stop always frees the folder in this case, also when the wrapper cannot be identified. Passive checks release only on evidence. When the observer does work and reports live processes after terminating the Job, the folder stays reserved as before. After any Stop the wrapper process itself is ended as a last resort, in the registry and again in the helper and folder-command launchers, so a wrapper that hangs before it creates its Job holds neither the lock nor the turn. Rejected: releasing on a timer (a live writer could overlap another), `taskkill /T` for the fallback (it failed silently with the minimal environment these checks run in, and the Job already covers the tree), and trusting a bare PID after a restart (it can belong to another process).
- **A helper turn waits for its seat in pool order and takes the folder only if it is free at that moment.** If the folder is busy the helper gives the seat up, waits for the folder, and returns to the front of the pool. Any turn that suspended its seat and resumes now waits ahead of turns that never had one. Under an owner-set cap of one, the helper previously queued with an empty job, lost the seat as soon as it got it and went to the back again, so it ran after every Gateway turn that arrived later. The rule that nothing waits for one resource while holding the other is unchanged. Rejected: letting the helper hold the folder while it waits for a seat (a Gateway turn in the pool that needs the folder for a tool would wait on it), and a reserved seat for helpers (a second pool).
- **The owner's Stop always closes an unverified helper turn that has no Job.** That is a Windows helper outside a project folder, a helper on a host without Jobs, or a record with no process. Stop ends the recorded process when it is verifiably the helper, closes the turn as cancelled either way, and the messages queued behind it run. The PID is now recorded together with the time OEP started the process, on every platform. A process that reuses the PID can only have started later, so it is not taken for the helper: it is never signalled, and the turn closes by itself once the mismatch is seen. A PID without a recorded start time is never signalled. Archiving or deleting an assistant stops such turns the same way. A helper with a Job still answers 409 only while Windows itself reports live processes in that Job. Rejected: killing by PID alone, and keeping the 409 until the process is seen to exit (with a reused PID that never happens).

## 2026-12-03 Stop only what is identified, keep a live writer's folder, and settle a steer by what OpenCode received

Sixth review round of the busy-input routing (branch `t3/repair-turn-routing-6`). An independent reviewer found seven problems in round five. Where a mechanism was unsafe by construction it was replaced, not guarded. These records replace parts of the fifth-round entry where noted.

- **A process is identified by the creation time the operating system reports, compared exactly.** OEP used to record the wall-clock time at which it spawned a helper and accepted any process on that PID that started up to two seconds later. A newer process that reused the PID inside that window was taken for the helper, and Stop killed it. The record now holds the system's own value: the Windows file time (100 ns steps), the start ticks in `/proc/<pid>/stat` on Linux, and `ps -o lstart=` elsewhere. That value never changes while a process lives, so there is nothing to tolerate. A record without it is never used to signal a process. The helper launcher reads it while Node still holds the child's process handle, which is what keeps the PID with that child. This supersedes "the PID is recorded together with the time OEP started the process" in the fifth-round entry. Rejected: a smaller tolerance (any tolerance accepts a process created after ours), and a one-sided tolerance against the spawn time (the spawn time is taken after creation, so the two clocks still need slack).
- **On Windows a process is identified and ended through one handle.** The wrapper fallback checked the start time and then ran `Stop-Process -Id`, which opens the process by PID again. The PID could pass to another process in between. The check now opens the process handle first (`Get-Process`, then its `Handle` property), reads the creation time through it, and ends the process with `Stop-Process -InputObject` on the same object. While that handle is open Windows cannot hand the PID to another process, so every step acts on the process that was identified. Only built-in cmdlets and property reads are used. A contract test runs the same statements in Constrained Language Mode. When the handle cannot be opened the process is left alone and reported as unknown. Rejected: `taskkill /PID` and `process.kill(pid)` (both reopen by PID).
- **Where a process cannot be held, it is not killed by PID.** Outside Windows there is no handle to hold between the check and the signal once OEP has restarted. A recorded helper there is reported and never signalled. Stop still closes the turn, and a helper that is verifiably still running keeps its folder, under its own name, until the system reports it gone. That reservation lives in memory, like every writer lock on a host without Windows Jobs. While OEP itself started the helper it still ends it through the child handle, as before. Rejected: signalling after the check on those systems (the race the finding describes).
- **Stop closes the turn, and never frees a folder under a live writer.** The two used to be tied together. When the Job observer could not run and the wrapper named by the consumed launch permit survived being ended, Stop released the folder anyway. A helper turn whose Job still had live processes answered Stop with 409 and stayed open. Now Stop always closes the turn, so the messages queued behind it run. The folder is a separate question, answered only by evidence: Windows reports live processes in the Job, or the identified wrapper is still alive, and the writer's own reservation stays. The next writer's waiting status names that writer and offers the existing stop action (`chat.stop-project-writer`), which answers 409 while the writer lives. No new UI text was needed. An explicit Stop still frees a writer that nobody can identify at all (no wrapper identity, or Windows cannot be asked about the process either), because that folder would otherwise have no way out. This supersedes "an explicit Stop always frees the folder in this case" and "a helper with a Job still answers 409" in the fifth-round entry. Rejected: keeping the turn open until the writer is gone (the conversation stays blocked behind something the owner already stopped), and releasing on a timer.
- **A revoked launch permit is proof until its reservation record is gone.** Revoking renamed the permit to `.permit.revoked` and deleted that file at once, before the record was removed. After a crash between the two, the next start found a record without a permit, read that as "the wrapper consumed it", and restored a lock for a wrapper that could never launch. The revoked permit now stays until the record has been removed, the record is removed first, and a start that finds no permit but finds the proof treats the reservation as revoked. Proof whose record is already gone is cleared at start. A `.permit.revoked` that is not a plain file, or that exists next to a permit that cannot be moved, is no proof. Rejected: writing a separate tombstone (a second file that can disagree with the first).
- **A completion the provider cut off is cut-off text.** With finish reason `length` the relay forwarded the text to OpenCode as complete, so the start of a key at the cut was passed on, in streamed and in whole completions. A choice now counts as complete only when its finish reason says the model completed the message: `stop`, `tool_calls` or `function_call`. Every other reason (`length`, `content_filter`, a value the relay does not know) and a choice that ends without a reason are cut off, and their text and tool-call arguments go through the sanitizer for interrupted streams, which also withholds a trailing key prefix, including one split by a percent escape in a URL. A whole key inside a URL was already replaced and is now covered by tests in text and in arguments. The review asked for "any non-`stop` reason". `tool_calls` and `function_call` are deliberately left out: the text before a tool call is complete, and the relay's own key is random hex, so treating it as cut off would clip the last letter of ordinary sentences such as "Let me check the file" before most tool calls. That is the fifth-round defect again. Rejected: applying the cut-off rule to identifiers and names in a cut choice (it would clip `assistant`), and applying it to every choice.
- **A stream needs a choice to be a completion.** A stream with only a usage frame and `[DONE]` was accepted: the relay answered 200, marked the steer as delivered and let a cooling model admit more requests. It is now an incomplete completion: the request fails, the steer returns, and the cooldown does not widen. A whole (non-streamed) completion already needed a choice.
- **A steer is settled by whether OpenCode received its completion, with a receipt saved before the write.** The relay confirmed a steer just before it wrote the completion. If OpenCode had closed the connection it received nothing, and the steer was gone from the turn and the queue. Confirming after the write alone would not be enough either, because a crash between the write and the confirmation would leave a delivered steer that looks undelivered. So each delivery now has a receipt: an ID, the completion's tool call IDs and a digest of its text, stored on the routed message (`delivery`, a new column of the unreleased table 037) before the first byte is written. The outcomes:
  - the connection is already closed: nothing was written, the claim returns as before;
  - the whole completion was handed over and the connection is still open one event-loop turn later: delivered;
  - the connection closed and no byte had been written to it: not delivered, the claim returns;
  - the connection closed around the write: not known. The steer stays claimed. It is not retired, not claimed again, cannot be edited or removed, and does not run as a follow-up.

  An unsettled steer is settled against OpenCode's durable state. Later requests of the same turn keep carrying it at the place it was first delivered, and the next completion OpenCode verifiably receives retires it: the turn has then seen it either way. When the turn is over, also after a restart, OpenCode's transcript decides. If an assistant message of the turn carries one of the receipt's tool calls or its text, the steer is retired. If none does, nothing that completion asked for ran, and the steer returns to the queue and runs once as the follow-up. If the transcript cannot be read, or the completion had neither text nor tool calls, the steer stays claimed, OEP never sends it again by itself, and the owner can copy it to the draft (the existing 「複製到草稿」 row). A claim without a receipt never reached the write and still returns at once, in the running adapter and at start. The routing e2e, which runs the real OpenCode, asserts that OpenCode records a tool call under the model's call ID. This supersedes "confirms it immediately before it writes the completion" and "a restart returns every unconfirmed claim" in the fifth-round entry. Rejected: putting the steer's ID into the steer text and looking for it in the transcript (the relay adds the steer to the model request only, so OpenCode's transcript never holds it), rewriting tool call IDs or adding a marker to the assistant text to carry the delivery ID (it changes what the model and the owner see), treating a successful write as delivered without looking at the connection (the reported defect), and returning every unconfirmed claim on restart (it can repeat tool effects).
- **The row being edited in the waiting list is never detached.** Every refresh replaced all rows of the list, so the open editor was removed and inserted again: it lost the focus and an IME composition in it was cut off. Removing or saving another message also closed it. The edited row now stays in place and the other rows are replaced around it, and only an action on the edited message itself closes its editor. The Chromium test composes with an IME while another message is removed. Rejected: restoring focus and selection after the refresh (a composition cannot be restored).
- **Limits known and accepted.** After `finish`, OEP cannot tell from the connection alone that OpenCode read the bytes. A connection that is still open one event-loop turn later is taken as delivered. A client that closes the connection after every response makes every delivery unsettled, and those settle through the next request or the transcript. The first Stop of a helper whose stop could not be verified still leaves that turn as "stop unverified". The second Stop closes it, as before, now also when its Job survives.

## 2026-12-03 One rule each for text ends, unconfirmed steers and folder release

Seventh review round of the busy-input routing (branch `t3/repair-turn-routing-7`). An independent reviewer found four release-blocking problems in round six. Three of them sat in mechanisms that earlier rounds had added to decide unclear cases automatically, and every round of refining those mechanisms had produced new edge cases. This round removes the automatic decisions instead of refining them. Where OEP cannot know, it says so and the owner decides: a rare "please check" is accepted in exchange for no duplicated work, no silent loss and no overlapping writers. These records replace parts of the fifth- and sixth-round entries where noted.

- **One prefix rule for every place where text ends.** Text that ended in a key minus its last two characters was forwarded when the completion went on to a tool call, because `tool_calls` and `function_call` counted as complete and skipped the rule for cut-off text. There is now one rule and no classification: the end of a text is withheld when it is the start of a key and at least eight characters long. Of a key shorter than sixteen characters half counts, and never fewer than four characters (`keyPrefixFloor`). The rule runs on the assistant's text and on tool-call arguments, for every finish reason, in streamed and whole completions, on interrupted partials, on helper replies and where text is shown. In arguments that are valid JSON it runs on every string and the JSON keeps its shape. Arguments that are not valid JSON are cleaned as text. An unfinished escape at the end (`%2`, `\u00`) is looked behind, and stays when no key prefix precedes it, so "50%" and a path ending in a backslash are unchanged. Whole secrets are replaced everywhere as before. Identifiers, names and roles are only checked for whole secrets and are never cut. Removed: the set of "complete" finish reasons (`cutOff`), `CutRedaction`, `redactFields(...).partial`, the relay's `redactPartialText` and the `cut` argument of `safeReply`. This supersedes "Withhold a credential prefix only in text that was cut off" (fifth round) and "A completion the provider cut off is cut-off text" (sixth round). The rule for cut-off text withheld a prefix of any length. With a gateway key that starts with `sk-`, every stopped answer that ended in "s" lost that letter, and one in sixteen lost a last hex digit to the relay's own key. That was the fifth-round clipping defect in a smaller form, and it is gone with the rule. Rejected: keeping the any-length rule for cut-off text next to the new one (two rules chosen by classifying the text, and the classification was the defect in rounds five, six and seven), a fixed floor of eight for every key (a seven-character key, such as the sample master key in LiteLLM's documentation, would show six of its characters), applying the rule to identifiers and roles (a secret the owner entered that begins with "assistant" or "function" would cut protocol fields), and matching by the shape of a credential (secrets the owner enters have no shape).
- **A steer whose delivery is not confirmed is never sent again by OEP and never retired without proof.** Round six settled such a steer against OpenCode's transcript in both directions, and both were wrong. A second write that also ended unclear left no record, so the transcript, which held that second completion's tool call, read as "not delivered" and the steer ran again as a follow-up although its tool had run. A digest of the completion's text matched an earlier reply with the same words ("I'll check"), and a steer that never arrived was retired. Now a steer has three outcomes:
  - **Back to the queue**, only when no attempt that carried it can have reached OpenCode: its request never came to write a completion (no record), or the connection closed and not one byte of the attempt had been written, and no other attempt has a record. Every attempt whose request carries the steer is recorded before its first byte, the first one and each later one.
  - **Delivered**, only when the completion is identified exactly: the relay handed a whole completion to a connection that is still open afterwards, or an assistant message of that turn in OpenCode's transcript holds a tool call that one of the recorded attempts introduced. A tool call ID counts only if the request did not already hold it (a provider that reuses IDs would otherwise make an earlier call match), and only messages between the turn's own message and the next turn's message are read.
  - **Unconfirmed**, in every other case. The steer stays claimed and is shown as 「送達未確認」 with 「複製到草稿」. It is not run as a follow-up, not retired, and cannot be edited or removed. While the turn still runs, its later requests carry the steer at the place it was first sent, so the model sees it exactly once whichever way the write went. The owner decides whether to send it again.

  Text is no evidence, and a transcript without the tool call no longer means "not delivered": the completion may have arrived without its tool starting, or may have had no tool call. Removed: the text digest, `deliveryEvidence` with its `absent` answer, the return of a forwarded claim to the queue from the transcript, and the `forwarded` argument of `unclaim` and `returnMerges`. The `delivery` column of the unreleased table 037 now holds a list of attempts. The wording of the unconfirmed row and of the refusal to edit it was rewritten in both languages; no key was added. This supersedes, in the sixth-round entry, "If none does, nothing that completion asked for ran, and the steer returns to the queue and runs once as the follow-up" and "or its text". Rejected: returning the steer when none of the recorded tool calls is in the transcript (it needs every attempt to have a tool call and every received completion to have started its tool, and the first condition already failed once), comparing text together with its position in the transcript (still a guess), dropping the transcript check altogether (an exact tool call match is cheap and spares the owner the question after most restarts), and a button that dismisses an unconfirmed steer (new UI for a rare case; the row stays in the conversation like any other steer).
- **A project folder is released only on proof that its writer is gone.** After a restart, with the Job observer unavailable and the query for the wrapper timing out during Stop, the registry took "cannot tell" for an answer and deleted the reservation of a writer that was alive. There are three proofs and nothing else releases a folder:
  1. the launch permit was revoked before the wrapper consumed it;
  2. the permit was consumed, so nothing more can start, and Windows reports that the named Job has no processes;
  3. the wrapper is verifiably gone: by its process handle while this adapter runs, or after a restart by the PID and creation time it wrote when it consumed the permit. This never overrides a Job that Windows reports as having live processes.

  Live processes, a permit that cannot be taken away, a query that fails or times out and a wrapper that cannot be identified all keep the journal and the reservation. Stop asks for the writer to be ended and then applies the same rule. It never frees a folder by itself, and it still always closes the turn, as in round six. The way out is the one that already existed: the next writer's waiting status names the writer and offers the stop action, which can be repeated, and the passive check repeats every second. The message of a refused stop now says that the folder stays reserved and that it can be tried again. To leave fewer unknown states, the permit is now written before the reservation record, so a record always has its permit in one of three forms (unconsumed, revoked, consumed), and a permit without a record is removed at the next start. This supersedes "An explicit Stop always frees the folder in this case" and "the owner's Stop goes on without it" (fifth round) and "An explicit Stop still frees a writer that nobody can identify at all" (sixth round). Rejected: releasing on a timer, taking a consumed permit without an identity for "launched nothing", and changing the wrapper so that it writes its identity into the permit before it renames it (a change to the launch protocol for a window of a few instructions).
- **Limits known and accepted.**
  - Fewer than eight leading characters of a key (fewer than half of a short key) can stand at the end of a text.
  - A completion with text only identifies nothing. If the write of such a completion ended unclear and the turn made no further request, its steer stays unconfirmed until the owner decides.
  - A writer that can be neither observed nor identified keeps its folder until one of the two checks works again: the Job observer, which needs Add-Type, or the query for the wrapper process. That state needs a wrapper that ran (so Add-Type worked for it) and an observer that fails afterwards. Archiving or deleting the project answers 409 during that time, as before.
  - A connection that is still open one event-loop turn after `finish` is taken as delivered, unchanged from round six.

## 2026-12-03 Field fixes for 1.0.41: unconfirmed turns end, a new conversation receives its message, and a terminal writes only while it runs something

Branch `t3/fix-1041-field-routing`. The owner's acceptance of 1.0.41 on a company PC found five defects in the routing work of the last two days. The four routing modes, their keys and the per-project writer lock are unchanged. No classifier, cap, approval or confirmation was added. These records replace parts of earlier entries where noted.

- **A turn whose submission never reached OpenCode ends as not sent.** Every call to OpenCode failed for about 25 seconds while a turn was submitted. The turn became "cannot confirm the submission" and stayed in 「正在核對未確定的結果」 for more than 70 minutes although OpenCode answered again, idle, without that message. Three things were wrong. Absence of the submission counted only after a restart of OEP. The owner's Stop returned at once because a watcher already existed. And the composer showed no Stop button for such a turn. Now:
  - **Not sent, known at once.** The checked connection to OpenCode knows whether it wrote a request to a socket at all. A submission whose every attempt ended before that (listener or peer check failed, connection refused, deadline first) ends the turn immediately as failed and not sent (`turn-not-sent`). A test double without that connection never reports this, so its failures stay uncertain.
  - **Not received, proven by OpenCode.** While this process runs, a submission counts as never received after three observations in a row, one second apart, in which OpenCode answers, the session is idle (nothing active, an empty inbox, no open permission request) and the transcript, read to its end, has no user message with the submission ID. The dispatcher reads once more before it records the outcome. One failed read, an active session or an inbox entry starts the count again. After a restart two observations suffice as before, because no request of the earlier process can still arrive. The turn then ends as failed and not sent, its seat is released and the messages queued behind it run.
  - **Unreachable, said plainly.** While the check gets no answer from OpenCode three times in a row, the turn says that OpenCode cannot be reached, that checking goes on and that Stop ends the turn (`turn-opencode-unreachable`). Nothing is decided in that state.
  - **The owner's Stop always ends the turn.** The Stop button, Esc and `/stop` are shown and work for a turn being checked. Stop takes over the existing watcher, asks OpenCode to stop, waits at most four seconds for OpenCode to be seen idle and then closes the turn as stopped either way. The seat is released and queued messages run. When OpenCode did not confirm, the closed turn says so (`turn-stopped-unconfirmed`) and OEP keeps asking in the background: it cancels the inbox entry by its ID, and interrupts the session only while no other turn of the conversation is open. This is safe because a turn OpenCode may still be running can do nothing through OEP: its relay boundary and tool tickets ended with the run, so its model requests get 409 and its tools do not run, and OpenCode keeps a later message of the conversation in its inbox until the session is free. An interrupt that makes room for a replacement message (the 「中斷並改做這則」 mode) still waits for OpenCode's confirmation, as decided in the third round; it now takes over a running watcher too. This supersedes, for the owner's own Stop only, "Rejected ... treating a lost Stop response as final" (third round).
  - **The message can be taken back.** A turn that ended as not sent shows the owner's message in the transcript, marked 「未送出」, with 「還原到草稿」. OEP never sends it again by itself.
  - Rejected: accepting absence on one idle read (a read can fail or race the submission), a timer that closes any unconfirmed turn (a slow but live turn would be cut off, and the owner ruled out fixed limits), resending the message automatically after "not sent" (the owner may have moved on; one click restores it), and keeping the conversation blocked until OpenCode confirms a Stop (the reported defect).
- **A turn's request range is its own.** `modelRequestRange` ran from the relay's request counter at the turn's start to its end. Conversations run at the same time and share that counter, so the stuck turn, which made no request, recorded the other turn's requests 7 and 8. Nothing reads the field; `modelCalls` was already per turn. The range now spans the turn's own calls and is left out when it made none. The time of a failed submission is recorded as the `submit` phase instead of disappearing into `finish`.
- **From the click on 「新對話」, the composer belongs to the new conversation.** The server created the conversation at once, but its answer took 3.3 s on that PC, and Enter after 418 ms posted the turn to the previous conversation, which was still selected. Now the conversation being left keeps the draft it had at the click, the composer is empty and usable, what the owner types meanwhile arrives in the new conversation, and a message sent meanwhile waits (the box is read-only, and the status shows 「正在建立新對話…」 and 「對話準備好後會送出你的訊息」) and is sent there. If the conversation cannot be created, nothing is sent and the text returns to the composer. The same holds for opening a forked conversation that the page has not listed yet. Rejected: disabling Send until the request returns (the owner's Enter is lost, which is the smaller version of the same defect), and selecting an empty placeholder conversation before the server answered (a second kind of conversation the rest of the page would have to know).
- **A terminal is a project folder's writer only while it runs something.** This supersedes "An interactive terminal takes the physical project folder's writer lock before the shell launches and holds it until the Windows Job has no processes" and the rejection of command detection in the 2026-12-02 entry "Reconcile interrupted chat work, pace recovery and preserve unsent drafts". An open terminal held the folder from the moment its tab opened: after `ping` had ended, an assistant's file write waited 288 s behind the idle prompt and its tools timed out. The earlier objection to detecting commands from prompts or input still stands, so the rule goes by processes:
  - The terminal's wrapper reports the processes in its Job (PID and creation time) when they change and at least once a second. Those reported before the first input are the terminal itself: the worker, the console host, the shell and whatever its profile left running. Any other process is a program the owner ran, including one left in the background.
  - **Input takes the folder before it reaches the shell**, so whatever it starts is covered from its first moment. Answers the terminal emulator sends by itself (cursor position, device attributes, focus, colours) are not input.
  - **The folder is given back** when the Job holds no program, input and output have been quiet for one second, and a report made at least 300 ms after the last input and less than three seconds old says so. A stalled wrapper therefore never releases a folder. A natural end and Ctrl+C free the folder within a couple of seconds; the real-process test allows three seconds after a natural end and three and a half after Ctrl+C.
  - **When input arrives while another writer holds the folder, it waits** in order and runs when that writer is done. The terminal shows 「正在等待其他工作寫入完成」 (or which kind of writer it is) with the existing action that stops that writer, and typing is disabled meanwhile. This is the option chosen from the three in the report: it is the only one that never lets two writers overlap by the owner's own keystroke, and it costs the owner nothing but the wait they already had.
  - **A program that starts by itself while the terminal is idle** (a delayed or background start) takes the folder at once. If another writer holds it, the program is already running and cannot be held back: the terminal is recorded as a second writer, says so (「這個終端機的程式在其他工作寫入時開始執行…」), and the folder stays taken until both are done. Suspending such a process was rejected as more dangerous than the overlap it prevents.
  - **Kept guarantees.** The Job, its launch permit and its record exist for the whole terminal session as before. The stop action of a waiting writer ends the terminal's Job like any other. After a restart of OEP the folder is reserved for every recorded Job until Windows reports it empty, idle terminal or not. When a terminal ends, its Job's reservation is taken before the check, so a Job that still has processes never leaves the folder free. On a host without Jobs nothing can be observed, and a terminal holds the folder for its whole session as before.
  - Rejected: letting a command start during another writer's work and only marking the conflict (two writers by design), refusing input with an error instead of holding it (the owner must retype and cannot tell when to), showing the waiting state in every idle terminal as soon as any writer takes the folder (two terminals in one project would flicker at each other on every keystroke), a parent-PID rule for the baseline (Git Bash starts its real shell as a child, and a profile may start an agent), and detecting prompts in the output.
  - **Limits known and accepted.** A shell command that changes files without starting a process (a PowerShell cmdlet such as `Set-Content` in a long loop) is covered while it prints and for one second after the input, not longer. A program that the shell's profile starts after the first input counts as the owner's program and keeps the folder while it lives; the stop action is the way out. A terminal opened while the first one is still inside its one quiet second may show the waiting notice for that second.
- **The top bar's link button uses the top bar's colours.** The button that stops or opens a blocking writer (`#progress-writer`) took the generic control surface, white in the light theme, and inherited the top bar's white text. `.top .link-button` now has a transparent background, the top bar's text colour and its border. No other control sits directly on the top bar: the menu and the notification list set their own surface and text colour.
- **The 「進階」 timing line is drawn again.** The merge of `t3/instrument-optimize-turn-pipeline` (`ccaf47f`) resolved the transcript's render loop to two unused declarations, so neither the Gateway turn timing nor the helper timing breakdown was shown. Both are drawn through one function. The combined diff of that merge against both parents shows no other lost hunk in `app.js`, `chat.ts`, the style sheet or the catalogs.

## 2026-12-03 Review of the 1.0.41 field fixes: the shell before the baseline, no text lost on a switch or a Stop, and one restore

Branch `t3/fix-1041-field-routing-2`, on top of `t3/fix-1041-field-routing`. An independent review of the field fixes above found ten problems (F1 to F10). The four routing modes, their keys, the default and the per-project writer lock are unchanged. No classifier, cap, approval, confirmation or fixed limit was added, and no process is ended that is not verifiably OEP's own. These records replace parts of the entry above where noted.

- **F1. Input reaches a terminal's shell only once the shell is in a report of its Job.** The wrapper's first report arrives before the worker has started the shell. Input can arrive that early: a command sent from the chat into a new terminal is sent as soon as the page is connected, and the owner can type ahead. That input fixed the terminal's own processes without the shell, the shell then counted as a program the owner ran, and the folder was never given back. That was the field defect P6 again; a line sent as soon as the terminal opened left the folder taken 15 s after its command had ended. Now the worker writes one line with the shell's PID as soon as it has started it (`OEP-TERMINAL-SHELL`, on the error stream it shares with the wrapper's reports). Input waits, in order, until a report made at least 300 ms after that line lists the shell, and only then is the baseline fixed. The 300 ms are the settle time the release rule already used: Git Bash is a launcher that starts the real shell as its child, and that child must be in the baseline too. The wrapper now reports an unchanged Job twice a second instead of once, so early input waits about half a second after the shell started and at most about one second. Where the Job cannot be asked at all (the report is `?`), input is passed on as before and everything reported later counts as a program: the terminal works and keeps the folder, which is what such a machine did before. Rejected: a fallback timer that passes input on without the shell line (it brings the defect back), detecting the prompt in the output (rejected before), and a parent-PID rule (rejected before).
- **F4. A terminal that ends leaves the release of its folder to its Job.** When a terminal ended, `standby` took the Job's reservation back and checked the Job, and the terminal's own clean-up then released that same reservation. A Job that still reported processes lost its folder. The terminal no longer releases anything when it ends. This supersedes nothing in the rule; it removes a second release.
- **F5. The folder is given back after 2.5 s of quiet, not after 1 s.** A program that started more than about 0.9 s after Enter without printing anything found the folder given back and took it again, with a gap in between: PowerShell's first module load, an antivirus scan, `Start-Sleep 2; tool`. This supersedes "input and output have been quiet for one second" in the entry above. A natural end and Ctrl+C now free the folder about three seconds later; the real-process test allows 4.5 s after both. Rejected: requiring two fresh reports instead (reports come twice a second, so two of them wait about a second and say nothing about a start that is still to come), and a longer wait (the assistant waits that long behind every command the owner runs). A program that starts later than 2.5 s after Enter with no output is still a start of its own, as described in the entry above.
- **F6. A waiting writer is told which programs hold the folder, and can end just those.** A daemon started from the terminal (an MSBuild node, VBCSCompiler, a Gradle daemon, ssh-agent) holds the folder for minutes after the command that started it. The wrapper's report now carries each process's file name next to its PID and creation time. The waiting status names the programs that are not the terminal's own, by file name only and never by path or command line (「等待終端機中的程式結束：{names}」), in the chat's top bar and in a waiting terminal. The console host Windows starts next to a console program is named only when nothing else is. When programs are named, the stop action reads 「停止這些程式」 and ends only those, and the terminal with its shell stays. A process is ended only through a handle that was first used to verify it: its creation time is the reported one, so it is not a later process with the same PID, and Windows confirms that it is a member of this terminal's own named Job (`IsProcessInJob`), so it is never a process OEP did not start. When the programs cannot be ended, or the terminal reports none, the action stops the whole terminal as before, so it stays a way out. Rejected: a second button next to the existing one (two ways to stop one thing), ending processes by PID from the adapter (a PID can pass to another process), and naming programs by command line (it can hold paths and secrets).
- **F2. Opening another conversation while one is being created wins, and no text is lost.** The buttons of the other conversations stay usable during the creation. Clicking one saved the text typed for the new conversation as the draft of the conversation being left, over the draft it had; a message sent with Enter was never sent; and the page then jumped to the new conversation. Now the switch gives the pending conversation up as the place the owner is going: the conversation being left gets back the draft it had at the click, the page stays where the owner went, and what was typed since waits in the new conversation as its draft, sent with Enter or not. OEP tells the owner (「訊息尚未送出，已保留為剛才開啟中對話的草稿。」) and does not send it by itself, because the owner is no longer looking at that conversation. If the conversation cannot be created, the text returns to the conversation it was typed in. The conversation list's own buttons are no longer disabled while a creation runs, whenever the list is drawn. This is the second of the two options in the review. Rejected: locking the list and `select()` while the creation runs (a creation request that hangs would keep the owner out of every other conversation, and the reported 3.3 s is long enough to be noticed), and sending the held message in the background (a turn would start in a conversation the owner cannot see).
- **F10. A slash command typed while a conversation is being created waits for it.** `/stop` typed in that moment stopped the turn of the conversation being left. A command that concerns a conversation (`/stop`, `/model`, `/attach`, `/ask`) is now held like a message: the composer is read-only, the status says 「對話準備好後會執行你的指令」, and the command runs in the new conversation. If the conversation cannot be opened, or the owner opens another one first, it is not run and stays as text. `/new`, `/theme`, `/help` and `/clear-search` concern no conversation and run at once.
- **F3. The owner's Stop of an unconfirmed turn never drops the message.** Stop closed such a turn as stopped. When OpenCode had never received the message, it was in no transcript, and only a failed turn offered its message back, so it disappeared: outage, stuck turn, Stop, the field flow. Now a stopped turn can be marked as not sent too (`turn-stopped-not-sent`, shown as 「未送出」 with 「還原到草稿」):
  - **At Stop**, when OpenCode answers, is idle and its transcript, read to its end, does not hold the message, the turn is closed as stopped and not sent at once. This reads once, where a turn that was not stopped needs three readings. It is accepted because OEP has just cancelled the submission's inbox entry and interrupted the session, and because a wrong answer corrects itself: a message that arrives after all is shown from the transcript and cannot be restored (F7).
  - **Otherwise in the background.** The late Stop reads OpenCode's inbox and transcript every two seconds. Three readings in a row without the message mark the closed turn as not sent. Finding the message ends the question the other way. An entry found in the inbox is cancelled by its own ID, also while another turn of the conversation runs. An OpenCode that cannot be read decides nothing. The check starts again after a restart of OEP for every turn that still says `turn-stopped-unconfirmed`, and when nothing more is asked of OpenCode that note is removed from the closed turn, so the set of such turns does not grow.
  - A closed turn's record can now be amended without changing its state (`amendClosed`: the not-sent mark, the restore mark and the note). Rejected: reopening the turn as failed (a closed turn never changes state), and keeping the turn open until OpenCode can be read (Stop must always be a way out).
- **F7. A message is restored to the draft once, and not when it arrived after all.** Before it restores, OEP reads OpenCode once more. If the transcript holds the message, the restore is refused (`turn-already-sent`), the not-sent mark is removed and the turn says that the message arrived late (`turn-received-late`). An entry waiting in the inbox with no turn behind it is cancelled by its ID first. The restore is recorded on the turn: the row then says 「已還原到草稿」 and offers nothing, and another request is refused (`turn-already-restored`). The page names each request with a token, so the same request sent again after a lost answer still gets the text. When OpenCode cannot be read, the restore is allowed: the earlier proof stands, nothing is sent by a restore, and the owner must be able to get their text back during an outage.
- **F8. The late Stop's interrupt cannot hit a turn that started meanwhile.** OpenCode's interrupt takes a session and nothing else, so it cannot be limited to one message. The check "no other turn of the conversation is open" ran before a request that can take up to eight seconds to arrive, and a turn started in that time was stopped by it. Now the check and the registration of the request are one step with nothing awaited in between, and a turn submits its message to OpenCode only when a registered request of its session is over. A turn that is already open keeps the interrupt from being sent; one that opens afterwards waits for it, at most the eight seconds of the request.
- **F9. The comment on `modelRequestRange` says what the field is.** It is the span from the turn's first model request to its last by the relay's shared counter, so it can hold other conversations' requests in between. `modelCalls` is the list of the turn's own requests. Nothing reads the range, so the field was left as it is.
- **Limits known and accepted.**
  - Early input into a new terminal waits about half a second after the shell started, at most about one second.
  - A long-lived process that the shell's profile starts later than the first input still counts as the owner's program, as before. It is now named in the waiting status and can be ended alone.
  - The first report after a program was ended can still list it for a moment; the stop action waits up to three seconds for a report without it and tries three times before it falls back to stopping the terminal.
  - A held message that became a draft is not sent. The owner sees the note and the draft when they open that conversation.
  - A restore whose answer was lost can be repeated only from the same page. After a reload the message text is still shown in the transcript and can be copied.
  - After a restart, a stopped turn is checked again only while it still carries the unconfirmed note.

## 2026-12-03 Correct the 1.0.41 installer and Sales notes field failures

- The interactive setup wizard preselects local-only for a valid company config, whether setup carries it or finds it next to the executable. The sidecar still supplies the settings when both files exist. A completed preflight can retain the saved gateway choice when no company config is present. A timeout always selects local-only. The worker logs installed-version checks, company config, saved address lookup, built-in settings, loopback health and firewall detection separately. The wizard gives startup and saved-address lookup more time, caps the full wait at 18 seconds and logs the last observed phase.
- Local-only setup checks whether the LAN firewall rule exists. It reports an absent rule as `not-needed` and defers a present or disabled rule to the existing Model Providers retry. The setup log keeps the removal outcome and reason. The installer bounds its read-only firewall queries at five seconds. The owner can still authorize removal from Model Providers.
- The Sales notes vision request uses a 75-second model deadline and remains subject to its Workflow and Telegram deadlines. It previously inherited the 37-second text completion deadline. Windows reduces the long edge of a model-bound photo to 1280 pixels and encodes resized or large images as quality-88 JPEG. The source archive keeps the uploaded bytes and local OCR still reads the original.
- Sales notes asks the model to preserve explicit field headings with source-language values. The card writer recognizes Traditional Chinese and English aliases, including `Timeline` for `Time`, and recovers unambiguous labeled values directly from the transcript when structured evidence is missing or unusable. The transcript preserves `〔?〕`, and unclear fields stay empty. The runtime changes apply to existing approvals of `sales/meeting-notes@1.0.0`.

## 2026-12-03 Preserve gateway choices and tighten Sales notes review fixes

- The Tech Lead decided to never silently change a working setup on upgrade. The wizard preselects a saved LAN or remote choice ahead of the validated company configuration's `mode`. The validated mode applies when there is no saved LAN or remote choice, and local-only is the default when there is no valid mode. On a preflight timeout the wizard keeps any LAN or remote choice the worker already verified. A fresh install with a sidecar still preselects local-only if the preflight times out.
- The wizard and finish page use the settings page's label, `LLM Provider` or `模型提供者`. Setup logs an inconclusive firewall query and explains that the rule can be checked in Windows Firewall. A detected rule still directs users to the existing removal action in settings. Neither path asks for elevation.
- Sales notes keep broad aliases for explicit Telegram corrections. Transcript recovery uses canonical English headings and explicit Chinese labels. Meeting headers can supply the meeting date, and the project timeline uses its own heading. Placeholder values and company URLs cannot become card values. The card preserves the original transcript and its uncertainty markers.
- Vision preparation shares a 25-second timeout across photo batches and spends that time within the 75-second vision budget. If a resize falls back to the original, the log contains only `vision-photo-fallback` and its reason. Small photos that already meet the resize limits pass through normally.

## 2026-12-03 Keep OEP network listeners on loopback

- Even a brief wildcard listen by `OEP.exe` can trigger Windows Firewall's network-access dialog during setup. This dialog can cover the company approval-code window. Windows can allow a loopback bind over a wildcard listener. The adapter checks the Windows TCP table for occupied ports before making a loopback TCP connection check and bind. Where the table is unavailable, the adapter checks this computer's IPv4 addresses with outgoing TCP connections. The gateway still tries ports 4100–4199 when the preferred port is occupied.
- OEP's Electron and Node processes listen only on loopback for network services. The Windows named pipe used by the launcher is local IPC. The built-in gateway runs in a separate `python.exe` process. Option 1 uses loopback. Option 2 enables a LAN listener in that Python process after setup adds the gateway firewall rule. In 1.0.42, Option 1 reads the rule state and defers any removal to **LLM Provider** settings without requesting elevation during setup.
- If Windows asks to allow **OEP** through the firewall, clicking **Cancel** is safe. The desktop app and the local-only gateway work without granting network access to OEP.

## 2026-12-03 Field fixes for 1.0.42: Stop is bounded while OpenCode hangs, a terminal command says how it ended, and stopped programs free the folder at once

Branch `t3/fix-1042-field`. The owner's acceptance of 1.0.42 on a company PC found that P5 was not fixed for a running turn, a new failure of the assistant's commands next to a second terminal, slow releases, and a note that stayed on the page. The four routing modes, their keys, the default and the per-project writer lock are unchanged. No classifier, cap, approval, confirmation or fixed limit was added, and no process is ended that is not verifiably OEP's own. These records replace parts of earlier entries where noted.

- **P5. The owner's Stop of a running turn closes it within four seconds, whatever OpenCode does.** The tester suspended OEP's OpenCode process for 40 s and for 75 s during a long turn. Stop closed the turn only about 3 s after OpenCode resumed (38.4 s and 77.1 s after the press), and Main stayed busy. The 1.0.41 fix covered a turn that was already being checked when Stop was pressed. A turn that was still running took another path: it asked OpenCode to stop, and when that got no answer it became "being checked" with a watcher that waits for OpenCode to be seen idle twice. That wait had no bound, and the first request alone took eight seconds. A suspended process still accepts connections and answers nothing, so nothing failed fast either. Now:
  - **One limit for the whole way from the Stop to the closed turn.** The owner's Stop starts a four-second limit (`ownerStopWaitMs`). Every wait for OpenCode on that way ends with it: the submission that may still be in flight, the stop request with its inbox read, and the readings that would confirm the stop. Each wait is raced against the limit, so it ends even if a request never settles, and the requests still on their way are given up through their signals.
  - **Unconfirmed means closed, not checked.** When the limit ends without OpenCode's confirmation, the turn is closed as stopped with `turn-stopped-unconfirmed`, its seat is released, the messages queued behind it run, and OEP keeps asking OpenCode in the background (the late Stop of the 1.0.41 fixes, unchanged: the inbox entry by its ID, the session only while no other turn of the conversation is open, and a new turn waits for a request that is on its way). This applies when the owner pressed Stop, also while a stop that OEP asked for by itself was already waiting. A stop OEP asks for by itself (the 「中斷並改做這則」 mode, a changed scope, a tool budget) still waits for OpenCode's confirmation, as decided in the third round.
  - **The message is kept.** A Stop during a submission that never left OEP closes the turn as `turn-stopped-not-sent` at once. A submission that was given up after it was written is uncertain: the turn closes as unconfirmed and the background check marks it 「未送出」 with 「還原到草稿」 after three readings without it, as before. When OpenCode answers at the Stop, idle and without the message, the turn says so at once.
  - **A turn that became "being checked" a moment before the Stop** is closed by the same Stop, through the path of the 1.0.41 fix, whose own wait is now raced against its limit too.
  - This supersedes nothing in the 1.0.41 entries; it extends "the owner's Stop always ends the turn" to a turn that is still running. Rejected: closing the turn at once without asking OpenCode first (a healthy OpenCode confirms within milliseconds, and the confirmed stop keeps the partial reply and needs no background work), a limit below four seconds (a busy but healthy OpenCode would be left to the background check too often), and ending the turn from outside while its own code still runs (two writers of one turn record).
- **P6. A command in the project folder reports how it ended.** After a Ctrl+C round in a second terminal of the project, the assistant's commands reported `terminal-stopped` four times in a row with the terminal idle, and once the file had been written. The same sequence was not reproduced here: with two real PowerShell terminals on one folder and Ctrl+C in the second, all 22 commands of two runs succeeded (the regression test repeats the sequence). What was found, and fixed, is that the code could not have told the tester what happened:
  - **Every failure that was not one of OEP's own answers was reported as `terminal-stopped`.** A command that cannot be started, a file error while the Job is recorded, a writer Job asked for without the folder and a failure after a Python run were all one code, and nothing was logged. The assistant is now told the real code (`terminal-failed` for a failure inside OEP, new in both languages), and OEP logs one line with the code, the kind of error and the system's error code. The line holds no message, path or command line.
  - **A timeout was reported as "stopped".** Ending a command that runs in a writer Job aborts that Job's signal, and the abort was read before the time limit. Since 1.0.41 every folder command runs in a writer Job, so every command that reached its time limit (the assistant may set as little as five seconds) said `terminal-stopped`. This is the most likely cause of the report, and it fits "the file was written, the tool reported failure": on a slow machine the wrapper alone takes seconds to start.
  - **A command that OEP ended returns what it printed and says that files may have changed** (`stopped`, `error`, the output and a fixed note for the assistant). A command that ended before OEP asked it to is returned as it ended, also when the turn or the Job was stopped a moment later. So a result is never turned into a bare failure after the command did its work. Whether a command that was ended had already written cannot be known; the result says exactly that.
  - **A Python run in the project copy keeps its result once its changes are written.** The run's output files are moved after the project changes are made. A move that fails (another program holding a new file) is tried five times and then only loses the downloadable files (`outputFilesUnavailable`); it used to turn the whole command into `terminal-stopped` after the files were written.
  - **A writer holds the folder by being one of its owners, not the first.** `ProjectWriterJobs.run` and a nested `ProjectLocks.run` asked whether the caller was the first owner. A second writer can be recorded next to the first (a program that starts by itself in a terminal, a reservation restored after a restart). No path was found in which the assistant's writer is not the first, so this is a correction of the rule, not the found cause.
  - Rejected: reporting a command that was ended as a success when its file exists (OEP does not know which files a command writes), keeping the abort check ahead of the time limit (the reported defect), and logging the error message (it can hold paths).
- **P6 timing. 「停止這些程式」 frees the folder as soon as the programs are verified gone.** It took 8.2 s in the field: a new PowerShell process compiled the native code before it ended the programs (seconds), and the folder was then given back only after the usual 2.5 s of quiet. Now the terminal's own wrapper ends them. The adapter writes the list ("PID:creation time") next to the Job's launch permit, the wrapper looks ten times a second, verifies every process exactly as before (the creation time is the reported one, and Windows confirms membership of this terminal's own Job) and takes the file away as its answer. If it does not within 1.5 s, the PowerShell path runs as before. When a report shows no program left, the folder is given back as soon as a second report, made at least 300 ms later, shows none either, so a program that the same command line starts next is seen. Nothing is released while a program is alive or the Job cannot be asked, and after input of the last 2.5 s the usual rule decides. In the real-process test the folder is free within three seconds of the stop, usually within one. This supersedes "The folder is then given back by the usual rule" for this action only (F6).
- **P6 timing. A natural end and Ctrl+C.** The folder is checked ten times a second instead of four, so it is given back within about 0.1 s of the end of its 2.5 s quiet time. The quiet time itself (F5) stays: it is the only protection against a program that starts late in the same command line, and the owner ruled that a folder is never released while that can happen. The field figures (3.35 s to 4.3 s) include the page's own refresh after the release. Rejected: a shorter quiet time, and taking output after a program's end for the prompt (prompt detection was rejected before; `ping; echo done; Start-Sleep 2; tool` prints after the first program too).
- **The note that text was kept as a draft is taken away at the next switch or send.** 「你輸入的內容已保留為剛才開啟中對話的草稿。」 stayed above the composer for good. It now goes when the owner opens another conversation or sends a message. A note that something else has put there since is left alone.
- **Limits known and accepted.**
  - The P6 field failure itself was not reproduced. If it returns, the log line and the code the assistant reports name its cause.
  - While OpenCode hangs, a new message still waits up to eight seconds for its own requests before it ends as 「未送出」, as the tester saw. Only the owner's Stop has the four-second limit.
  - A request that was given up can still reach a suspended OpenCode when it resumes. The late Stop and the rule that a turn's model requests and tools end with the turn cover that, as in the 1.0.41 entries.
  - A command that was ended by its time limit or a stop is reported as ended even if it had finished its work a moment before; the note tells the assistant to check the folder.

## 2026-12-03 Review of the 1.0.42 field fixes: output must be quiet before a stopped terminal gives its folder back, and a late Stop asks at once

Branch `t3/fix-1042-field`, on top of the entry above. An independent review found nothing that blocks the release and five smaller problems. The routing modes, their keys, the default and the per-project writer lock are unchanged, and no gate or limit was added. These records replace parts of the entry above where noted.

- **After 「停止這些程式」 the folder is given back only when the terminal has also printed nothing for the settle time (Tech Lead decision).** The entry above released the folder as soon as a second report, about 300 ms after the first, showed no program. The quiet time for output was no longer asked for at all. A shell that goes on after the stop, such as `while ($true) { npm test; Start-Sleep 1 }`, could have its folder handed to the assistant between two runs, and the next run then shared the folder with the assistant. The release now needs both for at least 300 ms: a second report without a program, and no output. A shell that is done prints its prompt once and is quiet, so a normal stop still frees the folder within about a second. A shell that keeps printing keeps the folder, and the usual rule (2.5 s without input and output) decides. This supersedes "the folder is given back as soon as a second report, made at least 300 ms later, shows none either" in the entry above. Rejected: the full 2.5 s of quiet after a stop (the 8.2 s of the field report again, less the compile time), and waiting for a third report (it says nothing about a shell that sleeps).
- **A late Stop asks OpenCode at once.** When a submission in flight had used up the four seconds of the owner's Stop, no stop request was sent at all, and the late Stop asked only after its first two-second wait. By then the message queued behind the turn had started, and with another turn open nothing more may be asked of the session. The stopped turn then ran on in OpenCode until its model request was refused, with the next message waiting behind it in OpenCode's inbox. Now the late Stop sends one interrupt the moment it starts, before anything is awaited, and registers it like every late Stop, so the next turn submits its message only when that request is over. When the owner's limit is already over, the Stop itself asks nothing; a request that is given up as soon as it starts would not be sent anyway. The check that no other turn of the conversation is open still stands for every request.
- **A request to end programs that is too long is left for the other way.** The wrapper removed a request file of more than 4,096 characters and then ignored it, and the adapter read the missing file as "taken". Both sides now use the same number: the adapter sends a longer list straight to the PowerShell path, and the wrapper leaves a file it cannot use where it is, so the adapter withdraws it after 1.5 s and ends the programs the other way.
- **Tests.** The time limit in the two tests of a command that hangs after writing went from 5 s to 15 s: the limit runs from the start of the wrapper, which takes seconds on a busy machine, and the tests expect the program's output. The comment on `stopPrograms` now names `releaseStopped`.
- **Limits known and accepted.**
  - A loop that sleeps without printing between two runs of a program (`while ($true) { tool; Start-Sleep 1 }` where the tool prints nothing after it was ended) cannot be told from an idle shell. After 「停止這些程式」 its folder is given back during the sleep, and the next run takes the folder as a start of its own: it joins as a second writer if the assistant is at work, and the terminal says so. The usual rule has the same limit for a sleep longer than 2.5 s. Stopping the loop itself (Ctrl+C, or closing the terminal) is the way out.
  - The interrupt a late Stop sends at once reaches a session with no other turn open. If OpenCode does not answer, the next turn of the conversation waits for that request, at most its eight seconds.
## 2026-12-03 Preserve uncertain Sales values and keep OEP available during setup

- The Sales transcription keeps `〔?〕` in the position of every unreadable digit or character. Card fields stay empty when an explicit field line is uncertain, including when a model proposes a different clear line or caption. Model quotes must be literal and their full source line must be clear. Explicit headings supply the full value, qualifiers and units. Empty fields retain access to the original transcription through **Source note**.
- The gateway choice appears in place after preflight. Interactive setup requires activation of its dedicated **Install** control. The native Next button stays disabled on that page, and Return cannot activate Install. Silent setup keeps its existing command-line behavior.
- Setup shows Step 1 before decoding the embedded ZIP. The NSIS wrapper uses zlib to reduce decode time. It records decode time separately from the existing ZIP SHA-256 and ZIP extraction measurements. The release is still verified before any of its code runs.
- Upgrade moves or copies the incoming release into its private staging directory while the current OEP process can still run. Shutdown precedes the consistent data backup, publishing and migration. Setup requests reopening after the upgrade and gateway handoff complete, before discarding the extraction directory. Timing records include staging, shutdown, backup, publish, migration, backup verification, reconciliation and the interval from application shutdown to the reopen request.
- Gateway preflight skips Windows Firewall rule enumeration. Local setup still checks the rule with its existing deadline and directs removal to **LLM Provider**. The wizard retains a verified saved LAN or remote choice on timeout. The saved-address helper and each loopback probe log their duration without logging addresses. A phase breakdown from the company PC is still needed to attribute its 7,250 ms timeout.
- On the isolated Windows test machine, `/EXTRACT` on an identical 913 MB payload took 45.65 seconds with LZMA and 13.78 seconds with zlib. The installer increased from 363.1 MiB to 450.3 MiB. The zlib setup spent 5.74 seconds decoding, 0.84 seconds checking the SHA-256 and 4.79 seconds extracting the ZIP. These measurements exclude gateway setup and running-app downtime.

## 2026-12-03 Recover the company Gateway in the running app

- Setup names company sign-in pending on its finish page and directs the user to **Sign in and start**. The log accepts only fixed sign-in reason codes. Each local handoff attempt records its outcome, including a later `select-local` attempt. An explicit built-in choice remains pending until startup or the running service verifies and adopts it.
- Model Providers shows the company sign-in status when a selected or pending built-in gateway needs authentication. Missing credentials remains the status for an unconfigured connection. The company gateway row shows a localized **Required** badge with an explanation in its tooltip.
- The launcher adopts a serving, keyless built-in gateway on first launch. If the gateway starts later, the adapter watches it independently of Settings and reconnects the existing relays after checking ownership, loopback health and its model catalog. The same service instance remains active after sign-in and after a built-in connection test or save. A served selection is preserved and an unsupported default is replaced by an available model.
- Health checks retry with backoff when all selected models fail. The first successful relay reply makes the next check eligible immediately. OpenCode reloads its model configuration only when the in-use model set needs an alias it was not configured to serve. Its generated catalog file holds model metadata, and the relay credentials stay in the existing inline configuration.

## 2026-12-03 Diagnose missing Windows company sign-in credentials

- The gateway's Windows sign-in script uses `System32\klist.exe` under `SystemRoot`. This keeps a Java `klist.exe` earlier on `PATH` from supplying the ticket list. If Windows `klist.exe` is unavailable, the script attempts the existing Negotiate handshake.
- Setup keeps the `no_kerberos_ticket` reason code and gives the localized recovery steps in the setup log and finish page. For a stopped built-in gateway that needs sign-in, connection tests use its local status to show the reason and offer **Sign in and start**. A refusal on another address keeps the normal connection error.
- `/oauth/oidc/login` is the current upstream sign-in path. The configured authorization server determines how it authenticates the user. A browser fallback is possible if the upstream enables an interactive sign-in method for this client and provides a supported grant for a gateway API token. The repository does not establish that the company deployment offers either. [OpenID Connect Core](https://openid.net/specs/openid-connect-core-1_0.html#AuthRequestValidation) · [OAuth 2.0 for Native Apps](https://www.rfc-editor.org/rfc/rfc8252.html#section-6)

## 2026-12-03 Bound automatic Gateway recovery and address the installer review

- Model probes keep a separate retry window for each alias. An invalid-model response marks the alias unhealthy and requests a catalog refresh once until the model responds successfully again or the connection changes. Reading another catalog for the same connection preserves health and retry state. Automatic checks skip healthy aliases and back off failed aliases from two seconds to two minutes. The owner's explicit model diagnostics still run on request.
- The Gateway watcher shares one `status --quick` observation with automatic recovery. Ready gateways with a healthy model are checked every 16 seconds. Unchanged stopped, sign-in and health-check states back off from two seconds to two minutes. Explicit sign-in wakes the watcher. Settings polls the last observation at the slower cadence, and opening Settings can still request the full status.
- Sales fields compare literal evidence with whitespace collapsed across transcription lines. Questions and URL queries are allowed. An uncertainty marker in the quoted text, or beside the matched value, can still invalidate it. Explicit field headings with uncertain values still leave the card field empty. A generic time heading must resemble a date or time before it can affect the meeting date.
- The launcher adopts the built-in Gateway only when the control worker reports that OEP owns the serving process and the reported port matches its configuration. A separately configured remote connection or a detected external Gateway at a different address can still be used.
- Kerberos sign-in resolves Windows `klist.exe` through the system directory and uses Sysnative when a 32-bit process can access it. If the program is absent, sign-in proceeds to Negotiate. Automatic redirects accept HTTPS on the configured host. A sibling sign-in hostname would need a separately established trust rule before OEP can send Windows credentials there.
- The install button explains that a click or a focused Space press continues. Return is ignored. Local-only selection explains that setup makes no firewall changes, and the finish page retains its warning when setup detects an existing rule. Staging advances the progress bar from 64% through 67% after inventory ends at 63%.
## 2026-12-03 Refresh project files and show Git changes

- 「專案檔案」移除「重新整理」，保留隱藏快取與相依套件的選項。配對及資料夾授權驗證後，Windows 遞迴檔案監看透過既有 SSE 輸出變更通知。短時間的變更合併通知，持續寫入最多每 2.5 秒通知一次，保留已展開的資料夾。勾選隱藏時一併略過 `.venv`、`venv`、`dist` 和 `build` 的檔案與事件。Git 的索引、HEAD、分支參照和忽略設定仍可觸發更新。監看失效時結束 SSE，頁面每四秒重連並重新整理。
- 使用 PATH 中的 Git 比較工作目錄與 HEAD，保留 Git 的忽略規則。A 和 U 用綠色，M 用琥珀色，D 用紅色和刪除線。刪除的項目和必要的上層資料夾保留到提交為止。重新命名顯示為原路徑刪除及新路徑新增。Git 讀取不取得選用鎖，停用外部差異程式、檔案監控程式及自訂內容轉換。每個專案合併並快取掃描，兩個專案可同時掃描。
- 檔案分頁的「差異」顯示路徑、複製路徑、行號、增減行數、字詞標記和可展開的未變更行。「變更對照」的文字提案沿用相同呈現。原始版本只取自目前 HEAD 在專案內路徑的 Git blob，目前版本透過既有的安全預覽讀取。無 Git、非 Git 資料夾、Git 中繼資料在專案外或掃描超出上限時，檔案瀏覽照常。非 UTF-8、二進位檔案、任一版本超過 512 KiB 或行數超過 8,000，以及超過演算法運算上限的差異，顯示簡短提示。
- 開啟的唯讀分頁會依安全清單的檔案版本更新內容或差異，即使檔案樹分頁已關閉。關閉所有專案檔案分頁或切換專案時結束監看。
- 變更對照保留新增或刪除空白檔案時無檔案的一側。Git 差異分別提示非 UTF-8 文字、二進位檔案和只有換行符號不同。

## 2026-12-03 Field fixes for 1.0.43: one helper program instead of a compile per command, a time limit that is the command's own, a stop for the shell's own command, and cmd.exe quoting

Branch `t3/fix-1043-terminal`. The owner's acceptance of 1.0.43 on a company PC found the cause of P6 and four smaller problems in the terminal work. The per-project writer lock, the rule that a folder is released only on proof, the 2.5 s quiet time and the rule that only verifiably own processes are ended are unchanged. No permission, approval or confirmation was added, and no limit on the owner's work. These records replace parts of earlier entries where noted.

- **P6 root cause: every Job operation started Windows PowerShell and compiled C# with Add-Type.** A command in the project folder needs two of them: the wrapper that runs it, and the check that its Job is empty before the folder is given back. Each took about 1.3 s on the development machine and four to six seconds on the company PC, so a command had 8 to 12 s of fixed cost. The assistant's 10 s time limit ran from the start of the wrapper, so seven commands were reported as `terminal-timeout` before they had started, and the waiting status of the next writer cleared that much later. The 1.0.42 entry guessed at this ("on a slow machine the wrapper alone takes seconds to start") and did not remove it.
  - **The native code is compiled once into a program that OEP keeps and starts directly** (`apps/adapter/src/runs/windows-job-helper.ts`). The sources are the same three files as before (`scripts/phase0/windows-job.cs`, `scripts/windows/project-terminal-job.cs`, `scripts/windows/helper-process-job.cs`), compiled with the .NET Framework compiler that Windows ships and that Add-Type itself uses. The program has one entry point with six modes: `probe`, `members`, `end`, `command`, `terminal` and `helper`. Commands in the project folder, interactive terminals, external helper CLIs, the Job check and the fallback that ends single programs all start it. External helpers used to compile the same program into a temporary folder at every start of OEP; that is gone.
  - **Where it is kept.** `<data folder>\job-helper\<first 16 hex digits of the key>\oep-job-helper.exe`, next to `manifest.json`. The key is the SHA-256 over the cache format and the SHA-256 of each source, so another OEP version builds its own program and an upgrade never runs old code. The folder name is short because the compiler's temporary files below it must stay within the Windows path limit; the record holds the whole key. The folder is a cache and is left out of data backups and snapshots (`data-snapshot.mjs`): a restored or upgraded OEP builds and verifies its own.
  - **How it is kept safe.** The first version of this record said that `icacls /inheritance:r /grant:r` at every start makes the folder private whatever the data folder is. That was true only for a folder OEP had created; the review entry below replaces it. As corrected: at every start the folder's owner and rules are replaced as a whole and then read back for the folder, everything in it and the program, a link is refused, and a folder that fails is set aside and built anew. The program is built in a new folder inside the cache and published by renaming that folder. OEP uses the program only if the record names the current key and the program's bytes have the recorded SHA-256, and only if `probe` answers. The record guards against a damaged or half-written file; it says nothing about who wrote it, which is what the check of the folder is for. Anything else is removed and built once more. Builds for other sources and leftovers of interrupted builds are removed.
  - **The other way stays.** If the folder cannot be protected, the compiler is missing, the build fails or the program does not start, OEP writes one line to its log (`OEP job helper is not used: protect|build|start|data|error`) and the PowerShell wrappers do the work as before, from the same sources. A program that cannot be started later (removed or blocked meanwhile) is given up for that process and the same operation runs through PowerShell: nothing had run, and the launch permit was untouched. `OEP_JOB_HELPER=off` selects the PowerShell way for diagnosis.
  - **A terminal still starts in the same step as `open`.** Input can follow `open` at once (a command sent from the chat, F1 of the 1.0.41 review). The request that opens a terminal waits for the program first, and `launch` takes it without waiting.
  - **Measured on the development machine** (five runs each, median; the company PC was three to four times slower before): the Job check 1,281 ms before and 32 ms after; a command in a Job, less the program's own 40 ms, 1,360 ms before and 55 ms after; both together, per command, about 2.7 s before and 0.09 s after. The first start after an installation builds the program once (1.2 s here); later starts verify it (0.1 s).
  - Rejected: `Add-Type -OutputAssembly` with `Add-Type -Path` in PowerShell (the start of PowerShell itself remains, 0.2 s here and seconds on the company PC with script logging), one long-lived helper process (a second protocol and a process whose death must be handled, for nothing the direct start does not give), a prebuilt program in the release (the .NET Framework compiler has no deterministic output, so the release archive would stop being reproducible, and the installer is another agent's area in this round), compiling into a temporary folder at every start (the first commands after each start would still pay, as helpers did), and trusting the cache without the record (a half-written or replaced file would be started).
- **The time limit of a command is the command's own.** This supersedes "the limit runs from the start of the wrapper" in the review of the 1.0.42 fixes. The wrapper consumes the launch permit immediately before it starts the program, and the limit now starts when the adapter sees that (`WriterJob.launched`, looked at fifty times a second). A wrapper that never starts anything gets 60 s before the limit begins anyway, so a tool call cannot stay open behind a wrapper that hangs; that is a bound on OEP's own start, not on the command. Rejected: a minimum effective limit (it would give every command more time than it asked for on a fast machine and still too little on a slow one), and a new file written by the wrapper after the program started (the permit already says it, a few instructions earlier).
- **Release after a command ended.** The field figures (7.8 s and 8.8 s after a natural end, 14.6 s after Ctrl+C, 6.1 s after 「停止這些程式」) are the time until the waiting assistant command had run, so they held one or two PowerShell starts on top of the release itself. With a real terminal and a waiting command on the development machine the result came 5.3 to 5.8 s after a natural end and after Ctrl+C before, and 2.6 to 2.9 s now; after 「停止這些程式」 3.5 s before and 0.9 s now. The folder itself is free 2.5 s after the end and 0.7 s after the stop, as before: the quiet time and the second report are the safety rules and were not touched. The 14.6 s is most likely a first attempt that hit the 10 s limit and a second one; that was not measured.
- **A terminal whose shell itself keeps the folder offers to stop that command.** A loop that prints holds the folder with no program of its own in the Job. The waiting status then showed 「停止」, which closes the whole terminal, and read 「等待終端機中的程式結束」 although no program was there. Now the blocker of such a terminal says so (`shell`), the status reads 「等待終端機中的指令結束」 and the action 「停止終端機中的指令」. It sends Ctrl+C to that shell, as if the owner had pressed it there, and keeps the terminal. Ctrl+C counts as input, so the folder comes back by the usual rule, after 2.5 s without input and output. If the shell goes on printing for five seconds, it has not stopped: the action then stops the terminal as before, so it remains a way out. It is the same button in the top bar and in a waiting terminal, with no confirmation. Rejected: the shorter settle time of 「停止這些程式」 (a loop that prints once a second looks quiet for 300 ms), a second button next to the first, and a 「關閉終端機」 label for the first press (the owner's other work in that terminal would be lost when Ctrl+C is enough).
- **cmd.exe as the program gets a command line it can read.** Every argument was quoted for the C runtime parser, so cmd.exe received `"/c" "echo hi"` and looked for a program called `"echo hi`. Now the switches go as written, and the command follows `/s /c` inside one pair of quotes, which cmd.exe removes. One argument after `/c` is the command as the caller wrote it. Several arguments are its words: a word with a space, a quote or an operator character is quoted (a quote inside is doubled), and an operator given as a word of its own (`&`, `&&`, `|`, `>`, `2>&1`, `>file`) stays an operator. A `/s` of the caller is replaced by OEP's own. Rejected: passing a lone `&` as a literal argument (the caller who writes it as a word of its own means the operator), and escaping with `^` (it does not work inside quotes, where most arguments end up).
- **A project file read says why it failed.** `project-folder-invalid` appeared once during repeated writes with two terminals open. It was not seen again in the field and the tester's sequence was not available, but the code that produces it was reproduced: the assistant's read of a project file is a pinned read that refuses a file which changes during the read (3 of 40 reads next to a process that rewrites the file), and it also refuses a file that is not there, for example after a write command that timed out. Every failure of that read was reported as `project-folder-invalid`. Now the pinned read names a change as such (`WorkspaceFileChanged`), the assistant's read tries up to four times 150 ms apart and then answers `project-file-busy` (new, both languages), a missing file is `file-not-found`, and one line with the code and the kind of error is logged, without a path. The identity check itself is unchanged. Rejected: reading without the check (the assistant could receive half of one version and half of the next).
- **Limits known and accepted.**
  - On a machine where the program cannot be built or started, every Job operation still costs a PowerShell start and a compile. The log line names the reason. Loading a cached assembly into PowerShell for that case was left out.
  - The program is not signed. A policy that blocks unsigned programs in the data folder also blocks it; OEP's own programs in the user profile run on the company PC, so this was not seen.
  - The timings above are from the development machine. The company PC has to confirm them with the next build.
  - 「停止終端機中的指令」 sends Ctrl+C once. A program that ignores it and prints nothing is treated as stopped after 2.5 s of quiet, like any quiet shell.
  - With cmd.exe, `%NAME%` in an argument is expanded by cmd.exe also inside quotes. That is how cmd.exe reads a command line and cannot be quoted away.

## 2026-12-03 Review of the 1.0.43 terminal fixes: the helper cache is checked to be private, a program that did not answer falls back, and the refusals reach a `cmd /c` line

Branch `t3/fix-1043-terminal`, on top of the entry above. An independent review of `ba5638c` found nothing that blocks the release, one problem of the second rank and five smaller ones. The writer lock, the rule that a folder is released only on proof and the quiet time are unchanged, and no gate or limit was added. These records replace parts of the entry above where noted.

- **The cache folder is private because it was checked, not because OEP made it.** `icacls /inheritance:r /grant:r` replaces the rules of the accounts it names and removes inherited ones. A rule for another account that was on the folder before stayed (the reviewer showed `BUILTIN\Users:(M)` surviving), and so did the folder's owner, who can always rewrite the rules. With such a rule the record next to the program proves nothing: whoever can replace the program can replace its record. A junction in place of `job-helper` made OEP protect and prune the junction's target. Now, at every start:
  - `job-helper` and the folder of a build must be plain directories (`lstat`, which does not follow a link). A build behind a junction is not verified, whatever its record says.
  - Windows PowerShell, with its own cmdlets and .NET classes and no compiled code, sets the folder's owner to the current user and replaces its rules as a whole: the current user, SYSTEM and Administrators with full control, for the folder and everything in it, nothing inherited. This is one start of PowerShell per start of OEP, in the background.
  - The same script then reads the folder, every entry below it and the program. Each must be owned by the current user or Administrators, hold exactly those three rules, all "allow" and "full control", and be no link. A link is counted and not followed. An entry that disappears while it is read (another OEP's build in progress) is not a failure, and a file that is held open for a moment is read again.
  - The check has three answers: private, exposed (it ran and found another owner, another rule or a link) and unknown (it could not run or did not finish). A folder that is exposed, and still is in a second check half a second later, is renamed to `job-helper.rejected-<8 hex digits>` next to it in the data folder. Nothing in it is read, run or deleted; a junction is renamed as the link it is. One line in the log says so, without a path. A new folder is made, protected and read back, and the program is built into it. If the new folder fails too, or the old one cannot be moved, the reason is `protect` and the PowerShell wrappers do the work.
  - When the check is unknown, nothing is done to the folder and the program is not used (`protect`). The first version of this fix set the folder aside in that case too. Setting it aside takes it away from every OEP process that uses it at that moment, and in the parallel test run one process whose PowerShell prints nothing did exactly that to the others; a command in another test failed. Rejected: using the program when the check could not run (the folder would be trusted unchecked again).
  - The program's bytes are compared with the verified SHA-256 again before every start (24 KB, a fraction of a millisecond), because it is started by its path. A file that differs is not started and the process stops using the program (`changed`).
  - The set-aside folders are left out of data backups like the cache itself.
  - This supersedes "This is done at every start, so the folder is private whatever the data folder is" in the entry above, which is corrected there. Rejected: `icacls /reset` and `/remove` for each foreign account (it needs the list of accounts, which is the same reading, and still leaves the owner), deleting a folder that fails (it may be someone else's, or a junction's target), setting the folder aside outside the data folder (OEP writes nowhere else), and reading the rules with `icacls` (its output names accounts in the system's language).
- **A Job question the program did not answer is asked through PowerShell.** Every exit code of the program was read as its own "cannot tell", so a program that Windows or antivirus ended after its start (an NTSTATUS code such as 0xC0000005) never fell back and the folder stayed reserved. The program has two answers: exit code 0 with its output, and exit code 1. Only exit code 1 and a question that ran into its time limit stay unanswered. Any other failure gives the program up for this process and asks the same question through PowerShell; both questions are safe to ask twice. When PowerShell cannot answer either, the question stays unanswered and the folder stays reserved, as before. A wrapper that runs a command is not started a second time after it was ended: the command may have run in part.
- **A hung build is waited for once.** While the first build hung, every Job operation waited the full twenty seconds for it. After the first wait has run out, later callers are told at once that the program is not available and use PowerShell, until the build settles. A build that failed is known for the rest of the process and is not tried again; the next start of OEP tries again.
- **A file Windows denies is denied, not busy.** "Access denied" was tried again and then reported as `project-file-busy`, also for a file that can never be read. Windows gives the same answer for a file that is being deleted or replaced at that moment, so a denial is tried again only when the file is not what it was just before the attempt (inode, size or time of the last write). A file that is the same and still denied is `project-file-denied` (new, both languages).
- **The elevation and encoded-command refusals reach a `cmd /c` line.** This closes a gap that was there before this branch; it is the existing rule applied one level down, not another one. The agent terminal refuses `runas`, `sudo`, `gsudo` and `psexec` and PowerShell's `-EncodedCommand` by the program the assistant names, so `cmd /c runas ...` and `cmd /c powershell -enc ...` passed. For `cmd /c` and `cmd /k` the same two checks now look at the program each command of the line starts: the first word after an operator, after `@`, `call` and `start` with its switches and title, and inside a nested `cmd /c`. A word among a command's arguments (`echo sudo`) is left alone. Rejected: refusing any line that holds one of those words (ordinary commands mention them), and the same analysis for the text of `powershell -Command`, which the review did not ask for and which the existing checks for `-Verb RunAs` and `Invoke-Expression` already read.
- **The test calls Windows' tools by their full paths.** Under Git Bash the bare names `whoami.exe` and `powershell.exe` find GNU tools.
- **Limits known and accepted.**
  - The check of the cache costs one start of Windows PowerShell per start of OEP, in the background. The adapter starts it when it starts; the writer registry no longer does so in its constructor, where dozens of test processes that never use the program started PowerShell at the same moment. Until the check is done, the first Job operation waits for it (at most twenty seconds, once) or uses PowerShell.
  - Where PowerShell runs in Constrained Language Mode the check cannot run, the reason is `protect`, and the program is not used. Add-Type does not work there either, so that machine could not run Jobs before.
  - Between the check at the start and a later use, only the current user, SYSTEM and Administrators can change the folder. The comparison of the bytes before each start does not defend against one of those three.
  - A junction that was set aside stays in the data folder until the owner removes it. The data snapshot refuses a data folder that holds a link, as it did before for a link anywhere in it.
  - The case of a folder owned by another account was not run as a test: giving a folder away needs elevation, and the tests run without it. The check reads the owner in the same step as the rules, which are tested.
## 2026-12-03 Keep setup responsive and apply Gateway choices in 1.0.43

- The gateway choice page shows its checking state before launching the standalone preflight. The worker reads the sidecar, built-in settings, saved gateway choice and loopback health. The installer uses the installed version later during installation. Keeping the maintenance script and version check out of preflight reduces the files and work done while the page is opening. Gateway choice still requires clicking Install or pressing Enter or Space while Install has focus.
- The baseline wizard and its PowerShell worker could open the same phase file for conflicting access. An isolated native run reproduced a sharing violation immediately after the installed-version log, which sent the wizard to a modal error. The worker now creates a marker for each phase and the wizard checks only whether it exists. The setup log records the Components and Gateway page transitions, PowerShell launch and each phase's start and elapsed time. The wizard uses one 18-second budget. A timeout or worker failure leaves the choices available and preserves a LAN or remote selection already confirmed by the worker. Otherwise it defaults to local. The company PC's 80-second blank page and 6,782 ms timeout still need a repeat run with these timings. In the isolated native test the checking page appeared in 98 ms and responded through a deliberately delayed 3.5-second worker phase.
- Upgrading the selected built-in Gateway was issuing a forced Windows sign-in even when the saved token was valid. Setup now reads token metadata after applying the gateway configuration and reuses a valid token for the same upstream. If refresh fails, setup checks the token again before reporting sign-in pending. A generic helper stage alone does not establish a company sign-in failure.
- The adapter checks the built-in Gateway immediately on startup and on a setup reopen request. It observes readiness while recovery runs, reuses the startup catalog, and checks a starting Gateway or a pending connection more often than an idle signed-out Gateway. The browser also polls more frequently while the gateway or its model is becoming ready. The company PC took about 112 seconds after restart. The synthetic late-start test measured 9.25 seconds from serving to model verification and 16.14 seconds until Chromium showed the verified status.
- Switching an assistant from an external helper to Gateway in Settings now applies the selected gateway model to its existing chats on their next gateway turn. Those chats previously retained their earlier session alias. Web migration 038 records the pending model switch with the assistant setting in one transaction. An explicit session model choice takes precedence. Chromium verifies the same project conversation uses gateway model m1 and then returns to Claude Code.
- When a steer becomes a follow-up because the current turn ends, its status reads 「目前工作已結束，改為下一輪執行」 and stays visible when the message appears in the transcript. Chromium checks that the message remains a separate turn in both languages.

## 2026-12-03 Preserve Gateway selection and renew credentials after the 1.0.43 review

- Setup reuses a readable token for the same upstream when it has more than seven days left. A due token gets a normal renewal attempt. If Windows sign-in fails and the token is still valid, setup starts the Gateway with that token. The watcher checks an owned, serving, selected Gateway for renewal while OEP is running. Failed renewals can retry after 15 minutes.
- Setup uses the normal control-command timeout and leaves an installed Gateway alone when its status is unavailable. The adapter watch uses the five-second observation deadline. When an installed, selected Gateway is starting with a valid token, OEP waits for it in the background and retains the saved alternatives. An owned serving Gateway with stale derived configuration is synchronized and restarted at launch. The first 90 seconds after startup or an explicit wake use the faster observation cadence, followed by ordinary backoff.
- The wizard records a fallback LAN or remote choice only after both built-in settings and the saved address are known. Gateway setup clears a leftover managed token before changing upstream when its previous upstream is absent or different. A token expressly imported for the new upstream can be used.
- Telegram work reads the assistant's saved Gateway model when a queued message is admitted. Existing Telegram conversations use that model on their next turn. The Web regression also verifies that a recovered queued message applies the pending model switch.

## 2026-12-04 Publish workbench actions after restoring conversations

- Startup rendered assistant rows before the session lists returned. A New Project click in that interval was ignored because the button was still disabled, and the initial conversation selection could close an assistant settings panel opened in the same interval. Delaying the session API reproduced the Project dialog timeout on both `ebefe1e` and the review branch after the Gateway startup changes.
- The workbench now renders the assistant rows and enables project creation in the same startup step, after it reads the session lists. Chromium holds those responses to verify the order and then runs the existing project and assistant flows with a synthetic Gateway. A startup contract verifies that a configured remote connection makes zero built-in Gateway status calls while the built-in Gateway is unselected.
## 2026-12-04 Remove encoded Windows shell launches

- Built-in Gateway refresh uses pywin32 SSPI over HTTPS on the configured origin. It keeps the Windows ticket pre-check, follows redirects individually and stores only a validated root-scope token cookie. The installed file-based PowerShell fallback is reserved for environments without pywin32.
- Windows releases bundle the WinHTTP and Job helpers with runtime hash checks. The existing Authenticode hook can sign them before manifest generation. Windows source checkouts and older releases retain their existing fallback paths using shipped scripts with RemoteSigned.
- Startup, Gateway Settings and setup distinguish a Windows process launch block from a missing Kerberos ticket. Failure codes reach the logs without exposing authentication data. English and Traditional Chinese text give the owner a next step.
- The [Windows shell launch inventory](validation/2026-12-04-windows-shell-inventory.md) records each trigger, flag set, remaining compilation and build-time signing option.


## 2026-12-04 Keep Windows gateway sign-in compatible with corporate TLS and proxy settings

- The installed gateway copies the validated WinHTTP helper and verifies its hash before using system proxy settings. Sign-in tunnels through the configured proxy when applicable, validates the upstream TLS connection and binds the SSPI exchange to the peer certificate. Redirects keep the configured HTTPS host and port.
- A single-label service uses the Windows DNS canonical name for its SPN. The shipped script can retry one rejected SSPI or proxy exchange. The same script serves as the compatibility path for unavailable pywin32.
- Gateway status distinguishes TLS failures, non-HTTPS sign-in addresses and proxy connection failures. Local synthetic sign-in verifies routing, authentication and token storage. The company workstation still needs a live sign-in check.

## 2026-12-04 Open the SDE weekly report form from chat

- Web chat gives the model the current capability names and their availability from the local library, assistant grants and tool broker. The prompt distinguishes a missing bundle import, an imported draft, an installed Workflow without a chat grant, and an unavailable chat tool. It gives the corresponding steps in Capabilities. Named capability results take precedence over knowledge lookup, and an unavailable Workflow must be reported without writing a substitute report from the conversation.
- The existing chat Workflow tool returns a typed form card for granted company Workflows before validating form inputs or calling connectors. The owner starts the run from the form. Both SDE weekly report variants use this handoff and retain their existing run and review paths.
- The weekly Skill describes its Workflow dependency and forbids composing the report from chat history. OEP refreshes the exact earlier bundle copy on startup and preserves its grant. Owner-edited copies are retained.
- The Chromium tests wait for the install request to finish before selecting Run, which is also visible for drafts. The synthetic contract covers missing import, pending installation, missing grant, missing broker and both granted form offers. All eight company-workflow end-to-end tests pass.
## 2026-12-04 No programs or libraries of OEP's own: the Windows helpers run on the bundled Python

Branch `t3/no-unsigned-helpers`. OEP has no code-signing certificate, and Symantec Endpoint Protection on the company PCs acted on exactly the files OEP built itself:

- `Heur.AdvML.A!400` on `oep-job-helper.exe` in the setup's temporary folder (left alone), and `Heur.AdvML.D` on the same file in the installed folder by Auto-Protect. That one was quarantined, and the upgrade stopped on a file missing from the inventory.
- Earlier, `SONAR.SuspLaunch!g229` on Windows PowerShell started by `OEP.exe` with `-ExecutionPolicy Bypass -EncodedCommand` and `Add-Type`. 1.0.45 removed that pattern and no SONAR warning followed.

So a new unsigned program is flagged, and so is C# compiled while OEP runs. This entry supersedes "the native code is compiled once into a program that OEP keeps" and the cache rules of 2026-12-03 (both terminal entries), and "Windows releases bundle the WinHTTP and Job helpers" of 2026-12-04. The writer lock, the launch permit, the rule that a folder is released only on proof, the quiet time and the rule that only verifiably own processes are ended are unchanged. No permission, approval or limit was added.

- **OEP ships and builds no executable code.** `oep-job-helper.exe`, `oep-system-proxy.exe`, the release step that compiled them (`scripts/release/windows-helpers.mjs`, the pinned Roslyn download), their C# sources and the cache `<data folder>\job-helper` with its privacy check are removed. Nothing that OEP starts by itself calls `Add-Type` to compile, starts `csc.exe` or loads an assembly of OEP's own.
- **The same Windows calls are made from Python through `ctypes`.** The Python is the one OEP already carries (`vendor/python/python.exe` in the desktop and bundled releases, the embeddable distribution from python.org, signed by the Python Software Foundation; `OEP_PYTHON` or `python` on PATH in a checkout and in the plain release, which already needed Python for its other workers). Every helper is started with `-I -S -B`: isolated from the user's Python settings, without site packages, without cache files in the installed folder. A virtual environment's `python.exe` only starts the real one as a child, so the helpers resolve the real interpreter from `pyvenv.cfg`; otherwise the process OEP started would not be the one that holds the Job and the launch permit would name another PID.
  - `scripts/windows/oep_job.py` (kernel32, advapi32) has the modes and arguments the program had: `probe`, `members`, `end`, `command`, `terminal`, `helper`. Ported one to one: the named Job with kill-on-close, the launch through `PROC_THREAD_ATTRIBUTE_JOB_LIST` with only the three standard handles inherited, the launch permit consumed by rename under the launch gate (a named mutex), the wrapper naming itself with its PID and creation time, the member list with creation times, ending single processes only through a handle on which the creation time and `IsProcessInJob` were checked first, the request file for an interactive terminal, the release byte of an external helper, and the exit codes (the command's own 32-bit code, 1 for "cannot tell", 250 and 251 for a helper run).
  - `scripts/windows/runtime-job.py` replaces `runtime-job.ps1`, the supervisor of OpenCode and of an MCP connection test: the runtime lock, the milestone files, the membership check and the bounded cleanup are the same.
  - `scripts/windows/plugin-job.py` replaces `plugin-job.ps1`, the wrapper of plugin workers, the builder sandbox and the agent terminal's Git: the one-time AppContainer profile, the deny and allow rules (the same access masks), the integrity labels through Windows' own `icacls.exe`, the Job limits, the token and membership verification before the worker runs, the verified empty Job, and the exit codes 0, 2 and 3.
  - `scripts/windows/system-proxy-helper.py` (winhttp, secur32, the registry) answers the same JSON lines as the program did: `config`, `auto`, `auth`, `free`. It is started on first use, lives until OEP ends, and is started again after it ends. The built-in gateway is Python itself and now makes the two WinHTTP calls in its own process (`oep_gateway/system_proxy.py`); the program an earlier version copied next to the gateway runtime is removed.
  - `scripts/windows/oep_credentials.py` (advapi32) reads, writes, deletes and lists Credential Manager entries for MCP servers and project secrets. `Invoke-OEPProjectSecrets.ps1` is gone and `Invoke-OEPMcpCredentials.ps1` keeps only what .NET provides without compiling (DPAPI and the user environment). The profile name of a project folder is derived in `workers/files/windows_project.py`; `project-folder-acl.ps1` keeps `change` and `verify`, which compile nothing. The lower-casing uses the invariant locale of Windows, so existing projects keep their profile names (checked against the old script with Greek and Turkish letters).
- **One Python start per operation; no long-lived Job helper yet.** The brief suggested one helper process per adapter that speaks JSON lines. The proxy helper is that, as before. For Job operations each wrapper must be its own process anyway (it holds the Job's only handle, and its end is what ends the Job), and a `members` or `end` question costs one start, about 0.05 s here. A long-lived process for those two questions would save that and add a second protocol and a crash case to the release proof; it can be added later without changing the script's modes. Measured figures are in the last bullet.
- **What a helper that does not answer means now.** There is no Windows PowerShell wrapper to fall back to: it could only work by compiling C#. A Job question that was not answered (not started, ended by Windows or antivirus, an exit code the helper never returns) is written to the log once (`OEP job helper did not answer: <reason>`) and asked a second time; exit code 1 and a time limit stay "cannot tell", as before. When Windows cannot be asked, the folder stays reserved and Stop still ends it by the third proof (the wrapper is gone), which needs no helper. A command, terminal or external helper whose wrapper cannot be started fails as a program that could not be started. `OEP_JOB_HELPER=off` no longer exists. At its start the adapter runs `probe` once in the background, so a blocked Python is in the log (`blocked-by-security-software`, `start` or `probe`) before the first command needs it.
- **The release build checks its binaries** (`scripts/release/binary-allowlist.mjs`, called by `build-release.mjs` on the finished archive). Every file that Windows loads as code, by extension (`.exe .dll .node .pyd .sys .ocx .scr .com .cpl .drv .efi .msi .msp`) or by content (the MZ header and PE signature, so a renamed program counts), must match the allowlist or the build fails with the file's path. The allowlist, all pinned by SHA-256 in `config/opencode.pin.json`, `config/runtime.pin.json` or `package-lock.json`:
  - OpenCode: `vendor/opencode/opencode.exe`.
  - Python: `vendor/python/*.exe|dll|pyd` (the embeddable distribution).
  - Python wheels, unpacked: `.pyd`, `.dll` and `.exe` below `vendor/python/Lib/site-packages`, `vendor/python-data/site-packages` and `vendor/searxng/site-packages`.
  - Node.js: `vendor/node/node.exe` (bundled flavor only).
  - node-pty: `node_modules/node-pty/prebuilds/win32-x64/conpty.node`.
  - Electron: `OEP.exe`, `d3dcompiler_47.dll`, `electron_wer.dll`, `ffmpeg.dll`, `vk_swiftshader.dll`, `vulkan-1.dll`.
  Run against the 1.0.45 desktop archive, the check reports 128 allowed files and stops on `vendor/oep/oep-job-helper.exe` and `vendor/oep/oep-system-proxy.exe`. Wheels that stay packed (`vendor/llm-gateway/*.whl`) are pinned downloads and are not opened by the check.
- **Upgrade compatibility.** The adapter removes `<data folder>\job-helper` at its start, if it is a plain directory. A junction in its place and the `job-helper.rejected-*` folders are left alone, and both names stay out of data backups, so a restore never brings the old program back. An older OEP that is started again (rollback) builds its own cache. Maintenance ends a leftover runtime supervisor of this installation whether it is `runtime-job.ps1` on PowerShell (up to 1.0.45) or `runtime-job.py` on Python.
- **Tests.** `windows-job-helper.test.ts` (the helper answers on Python and loads only kernel32 and advapi32; a command's folder, exit code and time; the permit consumed once, a revoked or forged one starts nothing; a wrong creation time, an outsider and malformed requests end nothing and the verified member is ended; counting and ending a Job, and a Job that ends with its wrapper), `no-unsigned-code.test.ts` (the allowlist; no binary and no C# tracked apart from the phase 0 development probe; no run-time compilation outside four owner-started scripts; the legacy cache), `system-proxy.test.ts` (the real helper's `config`, refusals and end; a helper that ended is started again) and the gateway's Python tests (routes from WinHTTP replies, no route made up, WinHTTP read in process). The existing project writer, terminal, agent terminal and external helper contracts run unchanged except that they start the Python wrapper where they started `project-terminal.ps1`. One test changed in meaning: "a Job question the helper did not answer is asked through PowerShell" is now "is asked once more".
- **Rejected.**
  - Keeping the PowerShell wrappers as a fallback: they work only by compiling C# or by loading OEP's own assembly, which is the flagged behaviour.
  - A Node native addon or an FFI package: that is again an unsigned `.node` library, built by OEP or by a third party without a publisher signature.
  - PowerShell without `Add-Type`: it has no way to create a Job, start a process in one or read Credential Manager.
  - Signing the programs with a self-made certificate: the PCs do not trust it, and a reputation heuristic does not read it.
  - Loading the helper script from the data folder or hashing it before each start: it is part of the installed release like every other source file, and the check that guarded the user-writable cache has nothing left to guard.
- **Limits known and accepted.**
  - `OEP.exe` is Electron's own executable with OEP's name, version and fuses written into it by the build, which removes Electron's signature. The setup program is built with NSIS and is not signed either. Both were there before and were not flagged in the field; only a certificate changes that (the Authenticode hook in `scripts/release/desktop.mjs` is unchanged).
  - Four scripts still compile C# with `Add-Type`, each started by the owner and never by OEP in the background: the setup's progress bar (`Install-OEPDesktop.ps1`), the saved gateway address for the wizard page (`Get-OEPDesktopGatewayChoice.ps1`), the checked archive reader of setup, upgrade and rollback (`OEP-Maintenance.ps1`), and the Explorer folder dialog (`Pick-OEPLocalReference.ps1`). They ran unchanged in 1.0.45 on the company PCs without a warning. The setup runs before the bundled Python is unpacked, so moving them needs another approach; the test lists them, so a fifth cannot appear unnoticed.
  - Python calling `CreateProcess`, Job and credential functions is a behaviour a heuristic may judge on its own, although `python.exe` is signed and widely known. It was not seen on the development machine (Windows Defender). On a company PC, look for a detection that names `python.exe` or a `scripts\windows\*.py` file, and for the log line above; the first thing that fails is the start of OpenCode (`job-start-failed` or `job-exited-before-readiness` in the startup report), because the runtime supervisor is the first helper to run.
  - The plain (non-bundled) release and a checkout need Python on PATH for the runtime supervisor now, not only for the workers.
  - Secrets pass through the helper's pipes as before; Python cannot wipe every copy of a string it decoded, where the C# cleared its byte array. The process ends right after each call.
  - `scripts/phase0/windows-job.cs` stays in the repository for the explicit phase 0 development probe and is no longer part of a release.

## 2026-12-04 Show Workflow revision conclusions in chat

- In a builder turn, the model can edit and repeatedly call `oep_build_check`, `oep_build_trial` or `oep_build_assemble`. Assemble runs a static check and a trial within one tool call. The coding-change capability has its own retry loop around staged changes and unittest runs. The Capabilities panel's revision suggestion makes one model call and validates the returned draft once.
- The broker saves a numbered outcome for each completed check, trial or assembly attempt. A failed patch also reports its outcome. The coding harness reports each attempt before the next model call, including the selected test number or full suite on failure. OEP stores these outcomes with the chat turn as codes and numbers, without diagnostic excerpts or file contents. An edit invalidates the previous verification of that draft for the final conclusion.
- The Web transcript displays the rounds and one final conclusion in the selected interface language. The shared Telegram agent path shows the same conclusions in its progress message. The bundled Workflow builder Skill asks for a short owner-facing update during each round and a closing sentence. The upgrade refreshes untouched copies and preserves the Skill grant.
## 2026-12-04 Follow gateway sign-in redirects to the sibling identity provider

- Field failure on 1.0.45: `refresh-token --force` returned `no_token_issued` and `klist` showed no `HTTP/<host>` ticket. The upstream's sign-in path redirects to its identity provider on a sibling host under the same parent domain, and that host offers Negotiate. 1.0.44 (`6f0c60a`) limited the PowerShell flow, and 1.0.45 (`ef6b8f5`) the SSPI flow, to the configured host, so sign-in stopped at the first cross-host redirect. This replaces "Redirects keep the configured HTTPS host and port" from the entry above.
- Both flows now follow HTTPS redirects one hop at a time, at most 10, to the upstream host or to hosts under the last two DNS labels of the upstream (a single-label upstream uses its Windows canonical name), matched on a label boundary. Plain HTTP, other schemes, userinfo, IP literals (unless they are the upstream itself and its port) and hosts outside that suffix are refused before any request is sent to them.
- Every host that answers 401 Negotiate gets its own SSPI context with SPN `HTTP/<host>` and a channel binding to that host's TLS certificate. Cookies follow RFC 6265 domain and path rules per host (`http.cookiejar`), and the token must be visible to the upstream: a host cookie of the upstream or a domain cookie that covers it.
- New result codes: `redirect_blocked` with the refused class only (`http`, `scheme`, `userinfo`, `ip-literal`, `outside-suffix`, `invalid`, `hop-limit`), never the URL, and `negotiate_not_offered`. `no_token_issued` now means a completed Negotiate flow without a token. `negotiate_not_offered` also tries the shipped script once, which can use NTLM through .NET.
- Rejected alternatives: following any HTTPS redirect (sends Windows credentials to arbitrary hosts); an allow-list setting for identity providers (owner forbids new configuration gates and the suffix covers the field shape); the Public Suffix List (a new data dependency; two labels is conservative enough for the corporate names involved, though a `co.uk`-style upstream would allow its whole public suffix).
- Not changed: the SPN of a dotted host is the name as given (no CNAME canonicalization), as in 1.0.45.

## 2026-12-04 Survive endpoint protection during setup: helpers, tar names and the gateway runtime

Field failure: an upgrade from 1.0.41 to 1.0.45 with the company installer on a PC with endpoint protection (which had earlier blocked OEP behavior) exited 1. tar extraction fell back to .NET (149 s), the gateway runtime step failed after 421 s, and the extracted inventory stopped at `vendor/oep/oep-job-helper.exe` with a size or SHA-256 mismatch.

- Packaged helpers are optional at run time. `vendor/oep/oep-job-helper.exe` and `vendor/oep/oep-system-proxy.exe` already fall back to the shipped source when missing (`windows-release-helper.ts`). A missing helper is now logged as `helper-missing-after-extract (possibly quarantined by security software)` and skipped by the inventory, release copy and repair. A helper or other release binary (`.exe`, `.dll`, `.pyd`) that is present but changed still fails closed, with a Chinese and English message naming security software. Rejected: treating a changed helper as missing (deleting a file the scanner altered hides tampering); making every file optional (the inventory is the integrity guarantee). Note: the field log shows a present-but-changed helper, so that PC still stops, now with a clearer message; it proceeds only if the scanner removes the file.
- Release ZIP names are printable ASCII. The only non-ASCII entries were two shipped guides, now `docs/guides/OEP_Colleague_Guide.md` and `OEP_Quick_Start.md`. The release build refuses non-ASCII, folder and dot-segment names and, on Windows, requires `tar.exe --options zip:hdrcharset=UTF-8 -tf` to list the written archive completely without errors. Rejected: dropping the UTF-8 option (does not help on a code page that cannot represent the name); mapping names only inside the ZIP (shipped links and the development fallback would disagree with the repository).
- The gateway runtime swap keeps the working runtime. The previous install removed the old runtime before moving the new one in, so a scanner lock could leave no usable runtime. The old folder is now renamed aside and restored if the move fails; a package-only refresh stages and swaps `oep_gateway` the same way. Failures carry step, error code and release-relative file and are logged as `gateway-runtime-failure <step> <code> <file>` with a security software hint for lock and access errors. Setup restarts the previous gateway as before.
- Rollback state: the inventory runs at `Upgrade-OEP.ps1` line 58 (`Read-ReleaseOEP`), before `current.json` is read, the app is stopped, data is backed up or the journal is written, so the previous version stays selected and intact. A new e2e (`tests/e2e/upgrade-quarantined-helper.test.ts`) verifies this with a built release.

## 2026-12-04 Keep setup responsive and connect the Gateway after the desktop opens

- The 1.0.43 and 1.0.44 release archives used the same copy, inventory and verification passes. The 1.0.44 file exclusion matched both `job-helper` and the `job-helper.rejected-*` directories created by the privacy check. The old directory walks still entered both trees. Backups now prune those trees, temporary launcher runs, OpenCode's profile cache, Office previews and the SearXNG bytecode cache before traversal. Source files are hashed as they are copied. A separate size and SHA-256 check verifies the published backup before the journal is prepared and migration can change the data. SQLite snapshots still include committed WAL data and pass `quick_check`. Upgrade reconciliation verifies durable files and database contents against the snapshot. Setup still stages the release while OEP is available and takes the rollback snapshot after the old process stops, when the database and ordinary files share a consistent cutoff.
- Setup and maintenance open their logs with shared read and write access. They retry a blocked write briefly and suppress further writes to that log if it stays blocked. Setup can show the archive or maintenance failure through a separate file and on its details page. A locked log fixture covers both a successful setup check and a real package checksum failure.
- The finish page shows an unknown firewall-rule state when setup knows LAN was selected or previously enabled. Enabling LAN records that evidence for future installs. A detected rule still gets its removal message. The setup contract injects the same failed query with and without LAN history.
- The native wizard creates its Gateway choices before starting PowerShell. It uses the sidecar mode or the embedded preset for the initial display, then applies the validated preset or saved LAN or remote choice while the selection remains untouched. The worker publishes the saved choice as soon as it knows it. Native focus initialization occurs before click handlers are attached, so focus notifications leave the selection eligible for preflight updates.
- Electron shows its localized startup screen immediately. The launcher hands selected built-in Gateway preparation and connection to background work. The watcher verifies ownership and the catalog, preserves any saved remote connection, and continues checking until an eligible model responds. OpenCode startup checks the executable pin and verifies its version at the authenticated readiness endpoint. The service log records timings for the database, OpenCode pin and readiness, adapter, job helper and Gateway phases as applicable.
- A synthetic Windows backup with 675 eligible files and 296 MiB on 1.0.44 had 5 files and 128 MiB after cache pruning. Backup fell from 3.56 s to 0.69 s and verification fell from 7.03 s to 0.57 s. With 3.5 s of simulated preflight startup delay, the native Gateway choices appeared after 4.81 s on 1.0.44 and after 0.03 s with this change. The wizard adopted saved LAN when untouched and kept a manually selected local mode.
- The packaged synthetic startup showed progress at 0.58 s before and 0.72 s after. The workbench loaded at 13.80 s before and 9.28 s after. Chromium showed the verified status at 16.89 s before and 11.89 s after. In a separate late-start Built-in Gateway test, verification took 11.14 s at the API and 14.12 s in Chromium from serving. The company PC's data volume, antivirus activity and latest field timing remain to be measured.

The extracted desktop releases were timed on the same Windows host using the same synthetic data. Both runs started from a 1.0.43 installation with its service stopped. The total covers the upgrade worker and excludes wizard preflight, ZIP decoding and extraction, Gateway setup and app reopen.

| Upgrade phase | 1.0.44 worker | Fixed worker |
| --- | ---: | ---: |
| Validate | 6.374 s | 5.298 s |
| Stage | 0.050 s | 0.039 s |
| Stop and check for leftover processes | 1.329 s | 0.842 s |
| Inspect previous version | 4.052 s | 4.400 s |
| Back up data | 7.543 s | 1.338 s |
| Verify backup | 0.892 s | 0.410 s |
| Publish | 0.022 s | 0.014 s |
| Migrate databases | 0.312 s | 0.269 s |
| Reconcile and select | 0.535 s | 0.368 s |
| **Total** | **21.420 s** | **13.366 s** |

## 2026-12-04 Preserve Gateway selection and startup state after installer review

- A returning user with a selected and installed Built-in Gateway sees its connecting status while the adapter starts. Explicit pending Built-in or remote setup continues to use the appropriate setup flow. The returning-user regression holds the Gateway status response until the workbench is available and checks that the first-run dialog stays closed through verification.
- Interactive Install may continue while preflight runs. The wizard supplies a mode only after the user selects a radio button or the wizard applies the result of a completed saved-mode lookup. That result is published atomically even when there is no saved mode. An upgrade that starts without a mode keeps the current Gateway and pending setup. The wizard moves radio focus with a preflight-driven selection and treats its own focus notification separately from a click.
- The December 3 decision to keep the maintenance script out of preflight is superseded. The worker loads its helper definitions to reuse the shared log writer and its bounded retries. The native page creates the choices before starting the worker, so loading the helper script is outside the path to the controls. The worker only reads setup and Gateway state.
- Setup shows a localized error detail when it has a specific cause and offers to open the log while it is usable. The bootstrap has a best-effort append path if it cannot load the maintenance script. Streaming backups preserve ordinary files' modification times. Legacy LAN settings, handoff metadata and previously detected firewall rules provide evidence for the finish-page warning.

## 2026-12-04 Bundle bilingual OEP help and expose read-only health to assistants

- The public help corpus lives in `docs/help/` under usage, design and troubleshooting. YAML front matter identifies the topic, both titles, search tags, applicable versions and UI paths. Each path uses real keys from both locale dictionaries. The compiler expands those keys in both Markdown translations, so a deleted label fails the build and a renamed label follows the UI. Each release contains deterministic `help/v1.json` with the release, weighted search terms and full topic text. Source developers can use `npm run build:help`.
- The public ZIP and setup use the public corpus. `build:desktop -- --company-help <absolute folder>` adds a company setup with a separate, manifest-verified payload. The folder uses the same category structure. The builder rejects paths inside this repository or its worktrees, resolved links into them, linked entries within the corpus and duplicate IDs. The company ZIP exists only during installer compilation. Company topics carry their own edition marker. The committed company fixture uses synthetic data.
- The Gateway advertises search, read and status through the existing tool-ticket broker for Main and new assistants. The older docs tool remains for releases or source runs without a compiled help bundle. The existing OEP Doctor contributes allowlisted helper and version observations. Status probes built-in Gateway state on demand, reads recent known error codes and counts active bound projects. It projects fixed fields and enums and omits endpoints, credentials, paths, account details and free-form error data.
- External helper turns get a per-run, bearer-authenticated MCP on loopback. It exposes exactly the three read-only tools and closes after the helper execution. Codex injects one server with user config ignored. Claude Code uses restricted mode, a strict server config and three explicit tool allow rules. Claude safe mode suppresses even explicit MCP, so the OEP configuration disables hooks, Claude.ai connectors, memory discovery, slash commands and browser integration on turns with help. Cursor uses an isolated config directory with one server and its usual approvals. OEP never imports user MCP configuration into the help server. Gateway and helper guidance is one line, estimated at 28 tokens by the existing prompt estimator.

## 2026-12-04 Limit company help to the internal Gateway

- The help broker used by Gateway-model assistants can search and read the company edition in the company installer. Claude Code, Codex and Cursor receive a public-only view of the same release. The helper endpoint filters the corpus before ranking and returns the same missing-topic response for a company ID as for an unknown ID.

## 2026-12-04 Preserve the owner's Cursor CLI settings

- Cursor help registers one OEP-owned MCP in the staged project. The CLI disables servers listed in the user's MCP config and approves the OEP server by name. Both actions use disposable project data. The owner home and Cursor CLI configuration remain in effect, including approvals, permissions, networking and sandbox choices. Help runs leave the sandbox choice to that configuration.
- If a staged copy is under another Git checkout, a temporary Git boundary keeps Cursor from discovering the parent checkout's MCP configuration. OEP removes its staged configuration before collecting project changes.

## 2026-12-04 Field fixes for 1.0.44: a helper says why it failed, a message survives a reset, a result is told once, and only real paths are masked

Branch `t3/fix-1044-chat-delegation`. The owner's acceptance of 1.0.44 on a company PC found four problems in chat and delegation, and a fifth was reported while the work ran (Codex and Cursor failed on every turn). The per-project writer lock is unchanged, no permission, approval or confirmation was added, no limit on the owner's work, and Stop is a way out as before. The design for the multi-provider acceptance test is a proposal only: [PROPOSAL_MULTI_PROVIDER_ORCHESTRATION.md](design/PROPOSAL_MULTI_PROVIDER_ORCHESTRATION.md).

- **Short turns: the code did not grow, the conversation did.** A plain Main turn in a new conversation sends the same prompt in both versions: 5,139 estimated tokens on 1.0.43 (`ebefe1e`) and 5,129 on 1.0.44, 12 tool definitions in both (`npm run benchmark:turn`, synthetic model, same machine). Nothing in the 40 commits between them changes a tool description or the system text. The 2,500 extra tokens of the field report are what a conversation had accumulated, which every later turn sent again:
  - Each turn's message carries OEP's appended context. The standing part of it (the assistant's instructions, the tool guidance, the Workflow list of up to 12,000 characters, the earlier attachments) was sent with every turn and stayed in every earlier turn's message, so the history held one copy per turn: 173 estimated tokens per plain turn, and far more with Workflows.
  - The six latest delegation results, 500 characters of summary each, were appended to every turn of a conversation that had delegated work, and stayed in each of those turns' messages as well.
  - Decision: the appended context has two parts, separated by `[OEP standing context]`. The relay leaves the standing part out of earlier turns' messages; the current turn carries the current one. A delegation's result is given in full to the first turn after it finished and stays in the conversation as that turn's message (a turn counts once the model answered it: after a failed or stopped turn the result is given again); later turns list the delegation (who, outcome, files, reason code) with the first 150 characters of its summary, and `oep_delegation_result` reads a whole result again. (The first version of this record said "without its summary". That lost the result after one turn with many tool calls; the review entry below replaces it.) An earlier message is changed the same way in every later request, so a provider's cache of the history stays valid from the second request on.
  - Measured after the change: first request 4,952 estimated tokens; the sixth plain turn 5,067, with 115 tokens of history for five earlier turns (865 before).
  - `tests/e2e/prompt-budget.test.ts` (`npm run test:e2e:prompt-budget`) holds a plain turn to the 1.0.43 figures plus 5 % per part and fails when an earlier turn repeats its standing context. A change that adds a tool definition or a paragraph to every turn has to change the baseline in the same commit.
  - Rejected: shortening the three guidance paragraphs (they are sent once per request now, 170 tokens), withholding the Workflow list until the owner names a Workflow (the owner names it by its description, which no trigger word list covers), and removing an earlier turn's whole appended context (attachment IDs and delivered results belong to that turn).
- **The 9.8 s first turn was not reproduced, and no turn code waits on anything new.** With pinned OpenCode and a synthetic model the first turn after a start costs 0.15 s more than a later one (0.63 s and 0.48 s). A plain Gateway turn awaits nothing that 1.0.44 added. What 1.0.44 added at start-up runs beside the first turn: the built-in Gateway is observed every two seconds for the first 90 seconds, each observation a process start, and the Job helper cache is checked by one Windows PowerShell start. On a PC where a process start takes seconds, both compete with the first turn. That is the start-up area of another branch and was not changed here. To settle it, the turn's own record is needed: the `timing` object of that turn in `web-turns.jsonl` (queue, phases, model time, prompt parts).
- **The connection reset is the listener's idle timeout.** The workbench listener used Node's default: an idle keep-alive connection is closed after 5 s (6 s with Node's own margin). A request sent at that moment is answered with a reset. Measured with the listener's settings: a raw client that sends at 6.0 s gets ECONNRESET, and Node's own keep-alive client gets it for 5 of 12 requests spaced 6 s apart. Chromium sends such a request again by itself; a script or an agent that polls every five to six seconds does not, and loses a message with no model call.
  - The listener keeps idle connections for ten minutes. Chromium closes its idle connections after five, so the client closes first and the two never cross. With that setting the same measurement gives 12 of 12.
  - The page sends a message again, with the same ID, when its send got no readable answer (a reset, or the service restarting, which answers 503 without a body): after 0.25, 0.75, 1.5, 3 and 3 s, then it shows the failure as before. The server already answers a repeated ID with the turn it has and refuses another message under that ID; a new contract test pins that down. An answer of OEP is never sent again, except `turn-pending` as before, and `message-id-unavailable` once right after a resend (the first copy may be creating the turn at that moment).
  - Rejected: sending a submission to OpenCode again when it provably never left OEP. It would be safe, but it changes "an unconfirmed turn ends as not sent" (2026-12-03) without a field case that needs it.
- **A delegation summary keeps code.** The summary went through the tool card's redaction, whose path rule took a slash after a space for the start of a path and masked the rest of the line, so `/ 5.0 + 32.0` became 「〔路徑已遮蔽〕」. Now (`apps/adapter/src/runs/local-path-redaction.ts`):
  - A path is masked only when it is a drive-letter path with a name after the root, a UNC path with a server and a share, a user profile written the Unix way (`/Users/name/…`, `/home/name/…`, `/c/Users/…`, `/mnt/c/Users/…`), or, outside code, a home-relative path. Arithmetic, relative paths, routes, Unix system paths, regular expressions and URLs stay. In a fenced block or an inline span `~/` is left alone. The separator after the drive decides the style, so `C:\work\a.py 3/4` ends at `a.py`, and full-width punctuation ends a name, so a sentence in Chinese is not swallowed.
  - A delegation summary keeps public URLs. A local URL (`file:`, loopback) is masked, and a credential is masked as the value it is, not as the rest of its line: by shape (`sk-…`, `ghp_…`, a JWT, `Bearer …`) or as the quoted value of a named setting that looks like a secret (eight characters or more, no space, a letter and a digit); a bare value only in prose. `token = tokens[i]` and `{"token": "NUMBER"}` stay. The secrets OEP knows are removed first, as before.
  - The tool cards use the same path rule; their URL and credential rules are unchanged.
  - Accepted: a password of words (`password = "correct horse"`) in a summary is no longer masked by the generic rule. A summary goes to the owner's own orchestrator on the same computer, and broken code was the larger harm.
- **A helper says why it failed.** A failure of Codex, Claude Code, Cursor Agent or Gemini CLI only said 「外部幫手未能完成這則訊息。」 and OEP kept nothing of the run. Now (`apps/adapter/src/runs/external-failure.ts`):
  - OEP reads the error the CLI itself reported: its protocol error frame (the last one, because a CLI that tries again reports each attempt) or its error stream. The assistant's text and tool transcripts are never read for this.
  - The kind of failure is the reason code: `external-cli-arguments`, `-quota`, `-sign-in`, `-rate-limited`, `-network`, `-model-error`, or the general code as before. Each has a message in both languages, with a `-detail` form that quotes the CLI.
  - The CLI's words are sanitized: without the secrets OEP knows, credentials by shape, opaque strings of 32 characters or more, URL queries, local URLs, local paths and accounts, on one line of at most 300 characters, followed by the exit code.
  - Kept for a failed run: the exit code, the sanitized last lines of the error stream (800 characters), and of the output its sanitized end when it is plain text or only the kinds of protocol frames otherwise (`thread.started, turn.started, error×5, turn.failed`). It is in the run record (`external.issue.diagnostics`), the state API (`helperFailure`), the delegation result (`reasonDetail`, `helperOutput`) and one `external-helper-failed` line of the turn audit log. The orchestrator's delegation context carries the reason code and the CLI's words.
  - Rejected: keeping the raw output (it holds the conversation), and one reason code with free text only (the owner's next step differs by kind).
- **A signed-in helper is asked whether it accepts a run's arguments, before the first turn.** `cliArgumentChecks` in `external-cli.ts`, run by the helper check once the CLI is signed in, without a model call:
  - the run's own arguments ended with `--help`: Codex checks its arguments first and rejects an unknown option or value; the others reject at least a value that is not among an option's choices;
  - `--help` alone for Claude Code, Cursor Agent and Gemini CLI, which print their help whatever else was passed: every option OEP passes must be listed. It is asked without the run's arguments because Gemini leaves a passed option out of the help it prints;
  - for Codex, the run's `-c` settings with `login status`, which loads the configuration and rejects a value that version does not know.
  - A CLI that does not accept them gets `arguments` on its status, shown in Settings and as `arguments-rejected` in Doctor. It is a note and never a gate: the helper stays offered, because a help text can list less than a CLI accepts.
  - Confirmed on the development computer with the installed CLIs (no prompt was sent): Codex 0.171.0, Claude Code 2.1.330 and Cursor Agent 2026.11.22 accept everything OEP passes. **Gemini CLI 0.71.1 rejects `--exclude-tools`** ("Unknown arguments: exclude-tools"), so every Gemini turn fails on that version; the check flags it. Its replacement (Gemini's policy files) decides what Gemini may run and was not changed in this branch.
  - Also confirmed: OEP passes `cli_auth_credentials_store="keyring"` to Codex. A Codex that was signed in outside OEP keeps its sign-in in a file, so `codex login status` says "Logged in" there and "Not logged in" as OEP asks. Run with OEP's arguments and no usable sign-in, Codex 0.171.0 ends with HTTP 401 and exit code 1, which OEP showed as the general failure; it is `external-cli-sign-in` now. Cursor Agent without a sign-in ends with "Authentication required", also `external-cli-sign-in`.
  - Not confirmed, because it needs the company PC: why Codex and Cursor failed there. The candidates are a sign-in that the status command reports but the service refuses (an expired ChatGPT sign-in was recorded for that PC on 2026-12-03), a used-up Cursor plan (recorded on the same day), an older Codex that does not know `windows.sandbox="mxc"` (found by the settings check), and Cursor's workspace trust, for which the CLI has `--trust` and OEP passes nothing.
- **The specialist listing is asked again after a delegation.** An identical lookup in one turn is answered from its first result (2026-12-02). The specialist listing was among them, but a delegation changes the availability it reports. A delegation now clears the kept listing. The delegation e2e had failed on this since that change and was not among the gates that were run; it also still expected the older message for a refused read (changed in `32ae34f`).
- **Owner decisions on MCP servers for external helpers (2026-12-04, design only).** Recorded in the proposal, not implemented:
  - External helpers must be able to operate MCP tools themselves, including instrument MCP servers such as the MXO AI MCP, and not only through an internal agent that exports files for them.
  - The owner's per-assistant grant in 能力 → MCP → 智能體與工作區授權 is the control. A helper calls an MCP server granted to its assistant through one OEP-brokered endpoint per run. There is no separate "instrument" mark and no internal-only default for MCP servers. This supersedes the owner's earlier message of the same day, which had asked for such a mark.
  - Secrets never reach a helper: the broker holds an MCP server's credentials and passes tool inputs and outputs only.
  - Internal-only stay: direct use of company URLs, tokens or credentials by the agent itself outside a brokered tool, the company gateway model, and company-edition help topics.
  - Kept from the earlier message: one agent per instrument at a time, Stop and an emergency stop that reach calls in flight, an audit line per call.
  - Accepted by the owner: tool outputs, measurement data and instrument responses included, reach the helper's external model provider.
- **Limits known and accepted.**
  - The reason of a helper failure is read from text the CLIs may change. An unrecognized text keeps the general code and still shows the CLI's words and the exit code.
  - The argument check adds two or three starts of the CLI to a helper check (0.2 to 1.5 s each on the development computer).
  - A client that keeps an idle connection for more than ten minutes and then sends without looking can still meet a reset.
  - A delegation result older than the previous turn is given whole in the conversation history only. The history window counts messages (40 by default), tool calls included, so one turn with about twenty tool calls pushes it out. The orchestrator then has the listing with the start of each summary and reads the whole result with `oep_delegation_result` (corrected by the review entry below; this line first said the listing had no summary).

## 2026-12-04 Review of the 1.0.44 chat and delegation fixes: a result can be read again, masking is as strong as it was, and the argument check stands apart

Branch `t3/fix-1044-chat-delegation`, on top of the entry above. An independent review of `9a90d4f` found nothing that blocks the release, three problems of the second rank and four smaller ones. The writer lock is unchanged, no permission, approval or confirmation was added, and no limit on the owner's work. These records replace parts of the entry above where noted.

- **The orchestrator keeps what a delegation was, and can read it again.** The whole result is given to the first answered turn after it finished. The history window counts messages, and every tool call is two of them, so a turn with about twenty tool calls pushed that turn out by the next turn and left a list of IDs.
  - The list of earlier delegations carries the first 150 characters of each summary (white space collapsed), in every later turn.
  - `oep_delegation_result { delegationId }` reads the whole kept result of a delegation of the same conversation: summary, exported files, and the reason of a failure. A delegation of another conversation is `DELEGATION_NOT_FOUND`. It is a read on the existing delegation surface, with the same checks as the other two tools.
  - The tool is offered while the conversation has a finished delegation, after it was used, or when the owner's words are about a delegation. A plain turn does not carry its definition, so the prompt budget of the entry above stands (12 tool definitions).
  - A turn counts as having been given the results only when the Gateway model answered it. A turn an external helper ran is given the owner's message only and does not count.
  - Rejected: raising the history window (it is the owner's setting, and any size is passed by a long enough turn), and keeping every full summary in every turn (the 2,500 tokens per turn this branch removed).
- **Masking is as strong as in 1.0.43 where it has to be, and still leaves code alone.** The first version of the new rules let through what the old "rest of the line" rules had caught by accident. Now, in a delegation summary and in a helper's quoted error:
  - A URL keeps its address and loses its user name, password and every query value named like a credential (a signed download link, a sign-in redirect), through `safeUrl`, the rule the browser operations use. A fragment that carries a token is dropped. A URL without any of these is not rewritten.
  - The value after `Authorization` and its scheme is masked, in prose and in code. The word in a sentence is not a header.
  - Inside code, a setting written the `.env` way (`API_KEY=…`, upper case, no spaces around the sign, not a number, not another variable, not a call) and an API key header are masked. A bare value in code is otherwise an expression and stays.
  - A quoted value under a name that says "credential" on its own (`client_secret`, `refresh_token`, `api_key`, `password`, alone or as the end of a longer name) is masked when it has eight characters or more, spaces included. Under a name that often is something else (`token`, `secret`) the value must also look like a secret, so `{"token": "NUMBER"}` stays.
  - Paths: the long UNC form (`\\?\UNC\server\share`), a share or last folder of several capitalized words (`Team Share`, `My Documents`), a quoted path as a whole, `/Users/name` and `/root/…`, and forward slashes as JSON writes them (`C:\/Users\/…`). In a tool card `/home/name` on its own is a path too; in an answer it can be a route and stays.
  - Accepted: a capitalized word right after an unquoted folder path is taken for part of it (`C:\work\data Then …`), and a lower-case last name with spaces is cut at the space unless the path is quoted. Both err on the side the owner would choose.
  - This supersedes "a password of words in a summary is no longer masked" in the entry above for quoted values under such a name.
- **The argument check stands apart from readiness and from turns.** It ran inside the status check, on that check's time. A check that was slow or failed made the status check throw, which marked a signed-in helper unavailable; and a turn that had to look at the helper again ran the check too.
  - A helper is recorded as ready before the check starts. The check runs beside it with its own 20 s, and a check that hangs, fails or cannot be read changes nothing.
  - A finished check is kept per helper, version and program path for the life of the process. A turn never asks again. The owner's 「重新檢查」 does.
  - The status check for Settings and Doctor waits for the note, and returns the status as it stands when its own time runs out first.
- **Known secrets are removed before a failed run's output is cut.** The executor read a failed run without that removal; the kept tail was cut first, and a secret the cut ran through left a piece no later removal recognized. The executor now has the removal and hands it to the reader of a failed run and to the argument check.
- **Of plain-text output only failure lines are kept.** When a CLI printed no protocol, its last twelve lines were kept and its last lines could be quoted. That can be the conversation or a file. Only lines that report a failure are kept or quoted; the error stream is kept as before.
- **A message OEP already has is answered while the model is being changed.** A copy that arrived during a model change was told "model changing". The duplicate is recognized before that check, and the page asks again for up to four seconds when that answer follows a resend, because the first copy applies the model before it creates the turn.
- **The flaky helper case** ("a helper that reports why it failed…"): not reproduced. Before this round every delegation looked at the helper again and ran the argument check inside that look, two or three more starts of the CLI per case on the look's own time. That is gone with the change above. The case passed in both full runs of the helper e2e in this round.
- **Limits known and accepted.**
  - `oep_delegation_result` returns what was kept: up to 2,000 characters of a Gateway specialist's answer and 4,000 of a helper's. The files are named, not opened; that is gap (b) of the proposal.
  - The argument check's result is not kept across a restart of OEP: it is asked once per start.
  - The masking rules read text, not syntax. A credential under a name they do not know, written bare in code, is not masked; the secrets OEP itself knows are always removed first.

## 2026-12-04 Use standing specialists for phase 1 project orchestration

A gateway assistant can orchestrate a direct conversation in its bound project. It can write a task for a ready,
enabled standing helper or a named helper-backed assistant in that project. The task is kept with the delegation.
OEP resolves the project and provider from the current bindings, checks that attachments belong to the parent turn,
and applies the existing secret check before handing the task to the helper. Main's existing delegation routes and
owner-text rule continue to apply outside a shared project.

A named specialist follows its own folder binding. A standing helper uses the shared folder's configured writer
binding when present. Gateway specialists with write access receive their projected Skills and the project terminal.
The existing folder lock serializes writing tools and helper turns. Direct mode applies verified edits, and review
mode stages them for the owner. A delegated command in review mode runs in the terminal's isolated project copy.
The delegation card uses the existing Stop and gives the owner access to staged changes. Claude Code keeps its
shell restrictions. The orchestrator or a terminal-capable gateway specialist runs tests.

Applied files are available in the shared folder. `oep_delegation_result` exposes relative paths for verified edits,
the full sanitized reply, and failure codes and available helper diagnostics. The card carries a short summary.

For the later phases, the owner approved brokered access to granted Workflows and knowledge bases for helpers,
instrument locks held per run with a quiet time, and emergency stop ending a hung instrument MCP process.

## 2026-12-04 BI conversion choices and project authoring

- The owner requested independent conversion Skill and assistant choices for each conversion, and asked to move the BI settings chat (「AI 協助」) to OEP projects. The [design proposal](design/PROPOSAL_BI_CONVERT_SKILL_AGENT.md) is ready for owner review.
- The proposal pins the source snapshot, Skill package and assistant per attempt, validates a Markdown and media bundle with source anchors, and preserves published citations when a new conversion is adopted. It recommends a bundled BI host integration for conversion and uses the existing per-assistant grant and OEP broker for helpers.
- The proposal moves extraction Skill, benchmark and dashboard draft authoring into domain-linked projects. BI validates and applies the resulting settings changes. Candidate repair, old chat history, unattended agent choices, source retention, embedded video handling and the script package sharing plan are open for review.

## 2026-12-04 Owner decisions for the BI Convert MVP

- Six synthetic examples gate the standalone BI plugin release. The text PDF has tables and links, the scanned PDF needs OCR, the DOCX has images and hyperlinks, the PPTX has images and embedded video, the XLSX has multiple sheets, and the HTML has video links. Lost pages or sections, broken tables or links, and missing images or video references block that release. The OEP release uses its existing gates.
- Telegram, scheduled and delegated intake use the selected conversion provider. Claude Code, Codex and Cursor use OEP's existing helper runs. The helper MCP broker is a separate project.
- Keep originals and conversion revisions until the owner deletes them. An optional originals-and-assets section in `.oepkb` can follow the MVP. Keep published evidence on the revision it cites.
- Record an embedded video with no URL as “video at original page N” or “video at original slide N”.
- Keep standalone candidate repair. Retain the settings chat history in existing backups and omit it from exports and domain projects.
- Share custom conversion Skills as local ZIP files. Marketplace delivery and citation anchors more detailed than page, slide or sheet are future work.

The MVP ships as BI Knowledge 1.7.0. Conversion starts with the built-in script and runs a Gateway model or external assistant when one is selected. The owner applies changes from the linked project in BI.

## 2026-12-04 BI Convert MVP release review

- Interactive conversions use the current 「使用模型」 checkbox. The bundle records when the selected agent was skipped, and scans can still use local OCR. Unattended intake uses the configured provider.
- The built-in converter records blank and unsupported pages, slides, sheets, and images. Asset bytes travel in separate worker messages. The owner can acknowledge warnings and continue, or edit the converted Markdown. Broken references, missing sections, and invalid tables still block adoption. Large Office files can use the existing Office text projection.
- Gateway conversion accepts fenced JSON and uses a longer completion deadline. Large inputs send extracted sections and asset metadata. The reader caches reusable OCR and image results by source, Skill, agent, and recognition settings. A new trial can still ask its agent for a fresh conversion.
- Opening domain authoring replaces a dead project binding. Resynchronization previews the changes from the current BI settings and requires confirmation against that diff.
- Source deletion removes unreferenced originals, conversion artifacts, and trials. Published editions retain their cited evidence.
- Conversion uses Cursor's sandbox and disables Codex web search. The helper deadline increases with input size and section count. Standalone candidate repair continues to use the existing Gateway flow.

## 2026-12-04 Integrate 1.0.46: a request that was never sent is sent again, and the gates say which environment they need

Branch `t3/integrate-1046`: `t3/integrate-1045` (`e7ed3cf`) with `t3/orchestration-phase1` (`763c805`) and `t3/bi-convert-mvp` (`3510d71`) merged in that order. No permission, approval or confirmation was added, and the writer lock is unchanged.

- **Merge decisions.**
  - `cliArgs` (`apps/adapter/src/runs/external-cli.ts`) takes the help MCP arguments as its sixth argument and the BI conversion purpose as its seventh. Both branches had added a sixth.
  - A BI conversion run of a helper starts no help MCP server (`external-executor.ts`). The conversion's restrictions (Cursor's sandbox on, Codex search off, no MCP server) come first; a conversion prompt that happens to contain a help trigger word must not change them.
  - A read-only project delegation keeps the help tools that the help knowledge base gave it; a writable one (phase 1) goes through the ordinary permission builder, which already offers them (`chat.ts`).
  - The tool groups are unchanged in kind: help, `oep_delegation_result` and the delegation tools of a project orchestrator are offered on demand, and a plain Main turn still carries 12 tool definitions (`npm run test:e2e:prompt-budget`).
- **A session create and a Stop are sent again when the peer check ended before any request byte.** Every new connection to OpenCode is checked with `netstat -ano` within 750 ms (longer at start-up). Measured on the development computer: 20 to 70 ms when it is quiet, 320 to 790 ms while the contract suite ran its files in parallel. A check that runs out of time raises `PeerOwnershipTimeout` before anything is written, and `withReadyPeer` sends such a request again on a newly checked connection (2026-11-30). Two kinds of request did not use it:
  - `session.create`. Two delegations that start together each create a session on a connection of their own, so one of them failed with "peer ownership not verified" and the delegation ended as failed. This was the paired delegation e2e's failure.
  - The requests of a Stop (inbox read, inbox cancel, interrupt) and the reads that confirm a stopped turn. A Stop that was never sent left the turn unconfirmed while the model went on, until the late Stop.
  - Both use `withReadyPeer` now. Only this failure is repeated: a request that may have reached OpenCode is never sent twice, so no second session and no second submission can result. The request still ends with its own time and with the owner's Stop limit.
  - Reproduced by making every third peer check miss (a local change to the time limit, not committed): without the change the paired delegation case fails at session creation, with the create change alone it fails at the cancelled delegation (`indeterminate` instead of `cancelled`), with both it passes. Contract tests cover a create and a Stop whose first check missed.
  - Rejected: a longer time for the peer check (rejected on 2026-11-30, it weakens the ownership check), and sending again inside the checked connection itself for every request. The second would cover the requests listed under TASKS in one place, but it changes a module the launcher and the probes share, and how long each caller waits before it reports OpenCode as unreachable. It is left as a follow-up with its own review.
- **The project terminal e2e reads a wrapped prompt as one line.** Its "en at 1440 px" case looked for the typed text on the prompt's own terminal row. With the project folder below a worktree's `.phase0/tmp` the prompt is about 158 characters and wraps, so the text is on the next row: the case timed out while the terminal worked. It passes with a short path and, after the change, with the long one.
- **Binding a project folder is a second of process starts in a row, and more on a busy computer.** `POST /api/agents` with a folder starts Python for the validation, Windows PowerShell for the plan (which compiles a small C# type) and for the rule change, and Python again for the check: 83, 476, 370 and 77 ms when the computer is quiet. These starts run one after the other on the adapter's own thread. While other suites ran they added up to more than the ten seconds of a browser command, which is how the project terminal e2e failed on `d6386bd` as well. The e2e now waits for OEP's own answer to that one request. The product is unchanged; moving the rule helper to a prebuilt program is already listed (Windows background work, 2026-12-04).
- **What a gate needs from its environment.** Three kinds of failure in earlier rounds were the environment of the run, not the product:
  - *The sandbox worker needs the real `LOCALAPPDATA`.* The worker's start-up check tries to write below `%LOCALAPPDATA%` and must be refused with "access denied". With `LOCALAPPDATA` pointed at a scratch folder the worker ends with exit code 1 before it reports ready (nothing is written; the refusal is another error than the one the check accepts), and every Workflow trial, sandbox Python run and BI worker reports `isolation-unavailable`. The four "workflow isolation" failures of earlier rounds (two in `builder.test.ts`, `extract-fields.test.ts`, `workflow-run-draft.test.ts`) pass with the data folder inside the worktree once `LOCALAPPDATA` is the real one. The tests that write below `LOCALAPPDATA` set their own.
  - *Project folder fixtures are created in `TEMP`.* A source checkout accepts a project folder inside itself only below `.phase0/tmp`. A run whose `TEMP` is elsewhere inside the checkout gets `project-folder-invalid` in nine contract cases.
  - *Local reference and host grant fixtures must be outside the checkout.* Three contract cases and one external-helper e2e case reject a fixture inside it, as designed. They pass with a short folder outside the worktree.
  - The gateway bytecode case depends on the length of the data path. It passes with the data root `.phase0/r/gateway-contract/d` of this worktree (115 characters).

## 2026-12-04 Review of phase 1 orchestration: delegated commands stay in the sandbox, Stop reaches every delegation, and orchestrators are designated

Branch `t3/orchestration-phase1-fixes`, on top of the entry above (`763c805`). An independent review found three problems of the second rank (F1 to F3) and five smaller ones (F4 to F8). The decisions below are the Tech Lead's of 2026-12-04. The writer lock is unchanged; no approval or confirmation was added.

- **Delegated work runs its commands only in the sandbox (F1, F2).** A delegated Gateway specialist could call `oep_terminal` with `cwd: "folder"`, which runs any program as the owner, with network and without the sandbox. Helper-written tests also ran on the host when the orchestrator ran them in the folder.
  - `cwd: "folder"` is refused for every delegated turn (origin `delegation`), in direct and in review mode (`allowsFolderCommand` in `chat.ts`). The owner's own paired turns, the orchestrator's own turn included, are unchanged.
  - Delegated work uses `cwd: "project"`: the AppContainer copy without network. Its edits are applied or staged by the folder setting, as before.
  - The orchestrator runs helper-written tests the same way (`python -m unittest` with `cwd: "project"` and the files listed). The delegate tool's description and the delegated turn's instruction say so. The acceptance e2e does this in step 6, and its programmer first tries `cwd: "folder"` in direct mode and is refused.
  - Rejected: keeping folder commands for direct mode only. Direct mode decides where edits go, not who may run programs on the host.
- **Stop reaches every delegation (F3).**
  - The owner's Stop (button, Esc, `/stop`) of a parent turn cancels the queued and running delegations whose `parent_run_id` is that turn, helper runs included; their processes end as with the card's Stop. An interrupt that makes room for a replacement message does not cascade.
  - Archiving or deleting an assistant (`stopAgentWork`) ends the open delegations of its conversations. A delegation can outlive its parent turn, and a standing helper's child run belongs to the project's writer, so the assistant's own open turns do not find it.
  - Helper delegations keep no time limit (0 ms reserved), also when the orchestrator wrote the task. The review asked for a default limit from the delegation presets, and a first version gave these tasks the owner's time per delegation; it was dropped because of the owner's standing rule that OEP sets no turn or time limits (owner decision 2026-12-01). The way out is Stop: the parent turn's Stop, which now cancels its delegations, and the card's Stop.
- **Staged changes do not flow between delegations in review mode (F4, documented, not changed).** Each delegation's copy is made from the project folder as it is, so a later specialist does not see an earlier one's pending change. Carrying pending proposals into the next copy would need an overlay in three places (the sandbox copy, Git in the copy, and the helper copy) and staging against the overlaid content, whose "before" no longer matches the folder when the owner applies the first change. The help topic 「專案中的多智能體協作」 says to apply the earlier step first or to use direct mode for the writer. Revisit with phase 2's file handoff.
- **Changed files of sandbox runs are reported (F5).** With folder commands refused, delegated edits come only from the sandbox or from a helper's verified copy, and both report their paths. The acceptance e2e checks `projectFiles` after a delegated sandbox run.
- **A kept reply is capped (F6).** The whole reply kept for `oep_delegation_result` is sanitized first and then cut to 24,000 characters, the length of an external helper's reply (`keptDelegationReply`).
- **Orchestrators are designated, and the two delegation tools come on demand (F7).**
  - `agent_delegation_settings.enabled` now means only "can be delegated to". Web migration 039 adds the per-assistant `agent_orchestration_settings` table, empty when it is first created. The owner turns orchestration on in the assistant's 「觸發」 tab. Main orchestrates by its delegation setting.
  - `oep_list_specialists` and `oep_delegate_to_specialist` (about 300 tokens) form an on-demand tool group. A project orchestrator gets them when the owner's message is about delegation or other agents (English and Chinese words) or once its conversation has a delegation. Main keeps them on every turn.
  - The prompt budget e2e also measures a plain turn of a folder-bound, designated orchestrator: 6 tool definitions, 1,917 estimated tokens, without the two tools; a message about delegation brings them.
  - Rejected: designating the orchestrator by the folder's writer binding. The writer is who may edit, not who may direct others.
- **Read-only helpers are not targets (F8).** A helper always proposes changes; on a read-only binding they could only become a pending change the owner cannot apply. Such a helper is not listed and a delegation to it is refused (`DELEGATION_TARGET_UNAVAILABLE`). A read-only Gateway specialist still reviews and answers.
- **Limits known and accepted.**
  - The on-demand words are a list. A message that asks for delegation in other words, in a conversation without delegations, does not offer the tools; the owner can name delegation or a helper.
  - A helper that never finishes runs until the owner stops it (the parent turn or the card), or until it gives up by itself.

## 2026-12-04 Test Workflow drafts in Web chat

- A passing builder trial or assembly offers Test run for the current draft. An assistant can also prepare a test form when the owner asks. The inline form uses the Workflow's typed fields, known parameters and the trial's conversation attachments where available.
- Submitting the form starts the same owner Preview used in Capabilities. Steps that require an answer show their existing checkpoint form in the transcript. The transcript shows the step status, output, downloads for files that Preview produced and localized failures. Approve and install uses the existing approval check for the exact previewed draft.
- Web migration 040 links the preview run to its conversation. The Workflow ledger remains the source for status and outputs, including after reload. The assistant receives recent test results as conversation data so the owner can ask for an explanation or another revision.

## 2026-12-04 Integrate the Web schema for 1.0.47

- Web migration 039 adds the assistant orchestration setting. Migration 040 links Workflow previews to their Web sessions. An installed 1.0.46 Web database starts at schema 38 and applies both migrations in order to reach schema 40. Upgrade reconciliation requires both new tables to start empty and checks existing rows against the backup.
- The packaged upgrade and rollback fixture covers schema 38 with a queued message and a pending session model selection. It checks that both values survive each transition and that rollback restores schema 38.
- The integration keeps the shipped Gateway runtime swap and the bundled Python helpers from main. The help status reports the Python Job helper's availability alongside the existing read-only health information.
## 2026-12-04 Keep BI conversion warnings visible through review

- Convert chart-only slides and drawing-only sheets into Markdown with their original slide or sheet number. Include chart titles, series names and shape labels when available. Keep the visual reference when metadata is missing. Include these references in the large Office text projection as well.
- Preserve the trusted reader sections with each conversion. Validate every saved revision against that inventory, including section coverage, tables, links, images and video references. Section markers in the editor keep the locators attached to the text. Invalid revisions remain in history and cannot advance to extraction. Script tags and event-handler attributes block conversion. Other raw HTML produces a warning.
- Scheduled, Telegram and delegated conversions continue when their checks produce warnings. The review screen and Telegram status report the warning count and the first three findings. Interactive builds can acknowledge warnings through the existing review action.
- Group Gateway requests within the response budget and merge the returned Markdown in source order. Split an oversized section and retry a Gateway response that reports truncation. Count accepted image bytes once per digest and derive saved HTML availability from the retained copy.
- Use the synthetic conversion fixtures as a gate for the standalone BI plugin release.
- Check raw Markdown for scripts and event-handler attributes, including in links, tables, and across section boundaries. Code fenced according to CommonMark stays literal. The editor and preview use the same fence rules for section markers. The editor escapes source marker lines and closes an open fence before adding the next section marker.
- Require Office chart and drawing references after normalizing case, spacing, and quoting. Ask conversion agents to copy the original reference lines verbatim. Skip unnamed Office connectors and spreadsheet header and footer logos. Keep legacy spreadsheet drawing references when the drawings or their comments contain text.
- Support up to 1,000 rows in the rich XLSX reader. Split Gateway table excerpts between rows and send their header and separator with each continuation. Merge only the continuation rows. Deduplicate returned images by asset, retain up to 12, and warn when additional images are skipped. Give each conversion up to 100 Gateway requests, including requests made after truncated replies.
- Reuse conversion checks for the same source revision. A missing or unreadable conversion projection is marked on its affected run so the remaining runs can still be listed.

## 2026-12-04 Use the standard project document set for project memory

- The owner selected the same five files used to hand off development work. `ARCHITECTURE.md` describes the system, `PLAN.md` orders development phases, `TASKS.md` records stable task IDs, status, assistant, date and source session, `DECISIONS.md` records decisions with reasons and rejected alternatives, and `HANDOFF.md` gives a newcomer the current goal, verified progress, unresolved risks and ordered next steps. The earlier single-file design is preserved in the original proposal.
- The document folder defaults to `.oep/` and the owner can select `docs/` per physical project. Switching folders keeps existing files in place. Git excludes the private paths through its local exclude file. With `docs/` selected, OEP maintains existing project documents in place, including tracked documents and an existing `REQUIREMENTS.md`. It reads document conventions from `AGENTS.md` and `CLAUDE.md` for internal assistants. Those two files are read-only. Helper staging, selected sources, proposals and output collection omit reserved document paths.
- Each document may use 48 KiB and a task row 512 UTF-8 bytes. Under size pressure, completed tasks older than the newest 20 move to `history/YYYY-MM.md`. Open and blocked tasks stay in `TASKS.md`. Older decisions roll into `history/DECISIONS-YYYY.md`. The current decision file supports edits and appended entries. Decision IDs and older archives are retained.
- Every verified session summary is appended to its monthly archive and is capped at 768 bytes. `HANDOFF.md` links the latest 20 sessions. The first dispatch sends up to 4 KiB of handoff, active tasks and the latest five decision titles. The 20 latest change comparisons have a separate 64 KiB budget.
- Verified internal turns update documents under the physical project write lock. The structured `oep_project_docs_update` tool queues typed edits against the document revision for the verified settlement. Task completion needs recorded project edits or a successful project test command. The filesystem journal recovers interrupted multi-document writes. Web conversations show the documents changed, and continuing a task opens a new editable draft with a separate source conversation action.
- A settled external helper run contributes its provider name and verified outcome. Recorded applied edits can close a generated task, staged edits stay open for review, and confirmed failures are recorded as blocked. Helper transcripts and terminal output stay in their original records.
- The original `PROJECT.md` design was rejected to keep each change in the document where the owner already expects to find it. Root selection uses the existing settings ledger. Web schema remains 40.

## 2026-12-05 Preserve owner text during project document settlement

- Project document settlement uses one asynchronous Windows worker session for the read, patch and write sequence. Git checks are asynchronous and bounded. Restart replay runs after startup, one receipt at a time, using the bounded replay window. File worker deadlines allow an interrupted journal to be recovered.
- Reads preserve the Markdown bytes on disk. Edits sanitize new text and retain the original line endings and Unicode form on untouched lines. A write that would remove owner text flagged by the sanitizer reports the conflict. Large repository documents surface open tasks, the newest decisions and the start of the handoff. When the editable budget is exhausted, OEP appends the generated update to the existing repository file and reports the size limit.
- Git ignores private state, history and staging files for the current document root. Repository Markdown stays available for Git tracking. Turning off docs mode releases its document paths for helper use, and the owner can still undo an applied change to those paths. Mixed sandbox proposals retain the other files.
- A GUI decision correction retains the entry and its place and adds a dated correction note. Assistants append decisions. Turn settlement retries queued typed edits against the current document, reports skipped operations and preserves handoff progress under task size pressure. Damaged state is quarantined and reconstructed from surviving Markdown.
- Verified project-bound Telegram and internal specialist turns use the same writer. A scheduled task runs under its declared capabilities and does not participate in interactive project memory. Read-only bindings can read memory.
- Continuing a task pre-fills the new draft with the task and its source conversation reference.

## 2026-12-05 Recover interrupted project document updates

- File access errors propagate to the caller. An interrupted update leaves its journal in place until the document writes and receipt succeed. Replay references the original bytes of an unterminated owner line and also recognizes that line in an older journal. Malformed state can still be quarantined.
- Large repository handoffs append one session line per settlement. The state file keeps the full recent list and supplies the latest verification and recent sessions for the first prompt. The task reader resolves the latest row for each task ID. It updates a row in the readable head in place or appends a status change after the backlog.
- Automated settlement skips an edit that would remove sensitive owner content, records the skipped operation, and writes the rest. The decision editor keeps the original entry and puts the revised wording in a dated correction beneath it. Recent decision titles omit corrections.
- A reusable workspace worker runs the Windows file helper and starts Git asynchronously. Git exclusion maintenance has a 15-second budget and retries on a later write after a timeout. `docs/history/` stays in place and remains private after a root switch, so existing history references keep their targets.
- Startup replay marks runs that finish without a new receipt and visits pending runs in finish order. The terminal tool result identifies each skipped project document path and points to the document update tool.

## 2026-12-05 Scope project history to projects that used docs mode

- A project's root-selection audit keeps `docs/history/` private after the owner switches from `docs/` to `.oep/`. A project that has only used `.oep/` can track, stage and share its own files under `docs/history/`. Git exclusion maintenance uses the same audit as helper and proposal filtering.
- In-place updates to sampled `TASKS.md` files are limited to files under 1 MiB. At or above that size, appending the latest task row preserves the existing bytes and avoids parsing a full-file patch on the adapter's event loop.
- A Git timeout defers exclusion maintenance. Output overflow fails the operation so private tracked files cannot be missed. Startup replay retries temporary unavailability and records lasting failures such as read-only bindings and tracked private files as settled.
- TypeScript and the Windows task scanner require canonical UUID formatting for session fields and use the same whitespace, line terminators and ASCII task identifier rules. The shared fixture exercises malformed sessions and unusual Unicode lines.

## 2026-12-05 Use bundled help first for OEP UI questions

- The Integrations question triggered the help tool group, but the bundled help did not cover the page and the domain knowledge instruction gave the assistant no explicit OEP exception. All Gateway turn guidance now gives OEP help precedence for questions about OEP. The existing help grants apply to Main and specialist assistants.
- The compiler checks each help path against the English and Traditional Chinese web catalogs. Search and turn guidance use those labels to resolve UI references and prefer the matching public topic. The search response includes the source, query and language so the assistant can explain an empty result. Explicit `ui-anchors` in topic front matter tie public help to the layout contract.
- Claude Code, Codex and Cursor use their existing run-scoped public help MCP. Gemini receives a public help lookup in its turn prompt because its CLI configuration disables MCP. The Integrations topic explains the Atlas entry as an optional HTTPS shortcut that opens on confirmation.

## 2026-12-05 Keep multi-source knowledge authoring in a second plugin

The owner chose to duplicate the BI Knowledge package as `oep.kb-sources`. Both packages install side by side with their own worker and page identities, draft stores, conversion state, and builder settings. The adapter shares conversion, evidence validation, card review, benchmarks, and local Q&A.

Local folders store immutable editions behind a current-generation pointer. SharePoint bindings read hydrated OneDrive snapshots and record the library label. Git bindings use an isolated checkout and Windows Credential Manager for HTTPS tokens. Git pull uses fast-forward by default. Merge, abort, branch operations, and pushes are explicit. OEP scans outgoing commit history before sending it.

Consumer imports record the knowledge base ID, binding ID, source locator, edition digest, and import time. An explicit re-import updates the active edition in the existing knowledge store. Generic Git pilot subscriptions retain their last verified edition, verification receipts, assistant bindings, and query policy after upgrade. Legacy checks become explicit re-imports.

The managed OEP Knowledge Service is listed as coming soon. This slice defines the client interface for discovery, repository and branch operations, and events.

## 2026-12-05 Isolate knowledge source imports and preserve manual Git publishing

- Local folder and SharePoint imports read the working tree and skip `.git` metadata. OEP's Git client operates on its own repositories with isolated configuration, lazy fetch disabled, and file transport enabled only for an explicit local Git remote. Local Git pushes use a fixed receive service with hooks and checked-out branch updates disabled.
- Source-owned builds use `kb-src-` identifiers. Existing standalone builds retain their identifiers and resolve to their originating plugin using its run records. Each builder lists its own published targets.
- Folder saves acquire a lock with the writer's PID, process start time and lock timestamp. A later writer can recover a dead owner's lock. Repeated saves reuse identical editions, and the folder retains three generations. SharePoint package imports check for conflict copies that match the selected package.
- Explicit Git operations stay active until they finish or the user selects Stop. Legacy subscriptions retain their verified edition and query policy. The old subscribe and check routes reject requests without contacting Git. The legacy publishing view offers a manual retry for previously failed or queued pushes.

## 2026-12-05 Recover knowledge source saves and Git transfers

- Windows OpenSSH receives `ProgramData` alongside the existing `SystemRoot` and SSH agent settings. OEP keeps its isolated Git home and uses the owner's known-hosts file. Cancelled Git commands clear stale metadata locks in the plugin's own checkouts. Background publishing retries allow 30 minutes per Git command. Interactive Git operations stay active until completion or Stop.
- A folder save checks the observed edition before creating generation storage. Working-tree reads skip OEP's generation and lock directories. OneDrive package conflict detection recognizes an uppercase computer-name suffix of up to 15 characters. [Microsoft computer name conventions](https://learn.microsoft.com/en-us/windows/win32/sysinfo/computer-names)
- The folder write lock records the computer name and caches the current process's start time. A same-host lock can be recovered when its process is gone. Other-host and legacy locks get 24 hours before automatic recovery. The bilingual knowledge build help describes how to clear an abandoned lock sooner.
## 2026-12-05 Run the managed knowledge server on LAN and Cloudflare

- Use upstream Gitea 28.4.0 for Windows AMD64, MIT, pinned at SHA-256 `f67cfc9179dbcf43d730622df5006ee2fa64f626422c734cea89af50f7ad7cc3`. The Node KB server generates its private SQLite configuration and supervises Gitea. Gitea and the operator/webhook listeners bind to loopback on 3181 and 3182. The LAN facade defaults to 3180. The optional Cloudflare-only loopback ingress uses a separate port, with 3183 suggested. [Upstream release](https://github.com/go-gitea/gitea/releases/tag/v28.4.0)
- The owner chose both LAN HTTPS and a named Cloudflare Tunnel. The KB hostname and connector configuration stay separate from the public installer share. Both routes use the same OEP token and Git capabilities. Cloudflare supplies connection metadata on the dedicated local ingress. Its Quick Tunnel is available for temporary REST and Git checks, and the named tunnel carries SSE.
- A local operator issues named revocable tokens into one Gitea members team. All members have the same Git capabilities. Pushes through native Git face the shared credential scan before ref acceptance. The API adds no roles, publication approval or classification workflow.
- Live events apply to managed KBs. Keep the approved OneDrive-synced SharePoint snapshot design and freeze legacy generic Git subscriptions during desktop migration. Those client changes belong to the source-management work. [Design proposal](design/PROPOSAL_KNOWLEDGE_SOURCES.md) · [Operator guide](design/KB_SERVER.md)

## 2026-12-05 Harden KB transport, recovery and deployment

- Preserve Git's exact `gzip` request encoding and allow 4 MiB for fetch negotiation. Keep the 95,000,000-byte push limit and give receive-hook inspection a 45-second overall deadline. Document the public edge timeouts and use loopback to measure large synthetic pushes. [Cloudflare limits](https://developers.cloudflare.com/fundamentals/reference/connection-limits/)
- Generate a directly trusted self-signed server leaf with the configured LAN IP and HTTPS hostname. Warn at 30 days and renew offline. Verify Windows ACLs at startup and in status, with explicit ACL repair. Deploy the compiled service and hook bundle to a protected install folder and verify the MIT WinSW x64 release by SHA-256. [WinSW release](https://github.com/winsw/winsw/releases/tag/v2.14.2)
- Use the existing Python Windows Job helper for Gitea and its child processes. Recover a stale `server.lock` using Windows PID creation time. An OS-backed SQLite lock serializes recovery and offline operations.
- Commit ref changes in post-receive and reconcile actual branch heads periodically. A sweep waits for in-flight receives on that repository so the hook can record its attributed event first. Signed webhooks wake stream delivery. REST branch creation uses the member's Gitea Git push path. Enable reflogs and retain displaced commits under hidden refs for operator recovery.
- Keep membership equal. Retire expired tokens in Gitea and restore all named members as inactive. Operators re-enable individual members with new tokens. [Operator guide](design/KB_SERVER.md)

## 2026-12-05 Complete KB server hardening after re-review

- Check elevation before opening the data root for ACL maintenance. An offline marker blocks server startup while the SQLite guard and server lock are released. Normalize ownership to BUILTIN Administrators and keep full control for administrators, SYSTEM and the service account. Check the install folder's owner and effective grants along its parent path. The Git ownership exception is scoped to the managed repositories and enabled after the full data ACL check succeeds.
- Seed each existing repository's ref baseline from Git once, without synthesizing replay events. Retain only old tips from non-fast-forward updates and deletions going forward. Pack refs hourly and suppress Gitea's pull-request hint in push output. [Pinned Gitea settings](https://github.com/go-gitea/gitea/blob/v28.4.0/custom/conf/app.example.ini)
- Stage both generated TLS files in a new directory and atomically replace the file selecting the active pair. Compare the private key's public component with the certificate at startup and report the public certificate path in status. [Operator guide](design/KB_SERVER.md)

## 2026-12-05 Apply Gemini tool restrictions through the Policy Engine

- Use Gemini's option listing to select Policy Engine flags for chat turns, delegations, and the Settings and Doctor compatibility check. Older builds that list neither policy flag keep `--exclude-tools`.
- Write one `[[rule]]` with an exact `toolName` array, `decision = "deny"`, and `priority = 999` under OEP's run data. Deny `run_shell_command` and `save_memory` on every run. Also deny `web_fetch` before Gemini 0.60 and when Gemini may load a proxy. Remove the file after the run settles. [Gemini rule schema and precedence](https://geminicli.com/docs/reference/policy-engine/)
- Pass `--admin-policy` when advertised. Gemini 0.71 and 0.72 use the flag's paths in place of `adminPolicyPaths` from settings, which can include user or trusted workspace settings. The same file also goes through `--policy` when advertised. Gemini suppresses supplemental admin paths when central admin TOML files exist, so the User-tier rule still applies below central Admin rules. `--policy` replaces the user's existing TOML search paths for that invocation, outranks Workspace rules, and uses the maximum in-tier priority to outrank allowances from regular settings. [CLI settings and flag precedence](https://github.com/google-gemini/gemini-cli/blob/v0.71.1/packages/cli/src/config/config.ts) · [Policy loading and precedence](https://github.com/google-gemini/gemini-cli/blob/v0.71.1/packages/core/src/policy/config.ts)

## 2026-12-06 Verify Gemini helper policies and deny memory edits

- OEP reads the tools to deny from `--exclude-tools` and requires a shell deny before switching to the Policy Engine. It parses the staged TOML and verifies both rules before releasing the CLI. A staging failure ends the turn with `external-cli-start-failed`. Startup skips policy folders owned by a live adapter. It removes OEP policy folders older than five minutes if they contain only the policy file or are empty.
- Older Gemini builds with `save_memory` have that tool excluded by the legacy flag or denied by the Policy Engine when available. Gemini 0.71.1 writes memory through `write_file` and `replace`. The policy denies both when `file_path` names a `.gemini` directory, including the global `GEMINI.md` and project memory under `.gemini/tmp`. Gemini's `auto_edit` workspace check also blocks writes to the owner's memory outside the working copy. When only legacy flags are available, that workspace check still provides the outside-workspace guard for file edits.
- An unavailable or timed-out `--help` probe is shown in Settings and Doctor. Runs reuse that result and use the legacy tool flags when the probe cannot identify Policy Engine support. A manual status recheck or a failed run with those flags causes the next check to read the options again.
- User-configured trusted MCP servers remain available without an OEP tool restriction.

## 2026-12-05 Follow managed Knowledge Service branches in OEP

- Connect by HTTPS and verify the reported service ID. Save the member token in Windows Credential Manager. A LAN deployment can pin its self-signed leaf by SHA-256 fingerprint. Use the same origin and isolated Git configuration for authoring and subscription fetches.
- Keep one read-only cache per subscribed repository and branch. Treat SSE notifications as hints to check the current branch head, and persist the cursor separately from the installed commit. Reject a diverged or invalid candidate and keep the previous edition searchable. A newly provisioned repository can be cloned before its first edition is published.
- Activate a verified edition and its receipt in one KnowledgeStore transaction. Store historical passage metadata with its publication and reuse FTS terms for unchanged passage IDs and digests. Assistant grants retain the same installed vault ID across updates. Local folders, OneDrive-synced SharePoint and generic Git remain snapshot imports.

## 2026-12-06 Apply verified Git order and bound live Knowledge Service caches

- Advance a live vault in verified Git commit order regardless of the edition's publication date. A new commit can reactivate a retained revision after matching its edition digest. When history diverges, keep serving the installed edition until the owner verifies the rewrite and resubscribes from the current branch head.
- Keep the active edition, the immediately displaced edition, and the newest other verified import per live vault when available. Prune older publications, receipts, and passages after verification. Reassign shared FTS rows to retained passages and delete unreferenced blobs. A catch-up check trims older caches even when the Git head is unchanged.
- Library removal makes a live subscription inactive across restarts and refreshes. An explicit subscription can resume from the prior verified commit. Start stream and refresh work while the Knowledge Base plugin is enabled.
- Share one event stream per service connection and queue refreshes serially. Older servers use a branch stream with periodic catch-up for every subscription. Push notifications are jittered. HTTP 429 retries use exponential backoff on the open stream.
- Live Git fetches default to 120 seconds. Set `OEP_KB_LIVE_FETCH_TIMEOUT_MS` to an integer from 1000 through 1800000 before launching OEP to accommodate larger repositories. Limit untrusted leaf inspection to five seconds. After certificate rotation, verify a new self-signed fingerprint or explicitly switch to system trust for the same service identity.

## 2026-12-06 Keep live sync within the member quota and bound import cleanup

- Share the branch list across subscriptions checked together and cache repository identity for five minutes. Spread live metadata cache misses over time. Use events to refresh changed branches and check all subscriptions every two minutes while the shared service stream is open. Keep 30-second checks for older servers with branch-scoped streams. Pause authenticated metadata requests for the server's `Retry-After` window when it returns HTTP 429.
- Refresh a cached branch list once when a subscription names a missing branch. A newly created branch can be visible to the service before its event arrives.
- Index passage and publication blob references. Backfill the hashes for workflow note manifests and attachments in the SQLite upgrade, then record new hashes when notes are written. Live imports can check whether a blob is referenced without reading historical workflow editions.
- Record the chosen resubscription head before fetching it. Check later heads against that commit even if fetching, validating or importing the chosen edition fails.
- Show the issuer and SHA-256 fingerprint before switching a pinned address to system trust. Ask the user to confirm both with the administrator and renew the offer if the displayed certificate changes before confirmation.
- Measure one accepted push through event receipt, Git fetch, import and successful retrieval against the ten-second target. Wait for the server's asynchronous reconciliation journal independently of the client's divergence status.

## 2026-12-07 Evaluate the official Antigravity CLI for external helpers

- Use Google's supported headless CLI as the candidate for Antigravity external helper turns. Google permits third-party clients to invoke the unmodified runtime. Personal Google sign-in belongs to the official runtime and uses the Windows keyring locally.
- Defer provider implementation until an approved Windows runtime is available and OEP can verify isolated settings, no startup command execution and the required write and web restrictions. The research check found profile directories but no usable CLI in the checked locations. [Proposal](design/PROPOSAL_ANTIGRAVITY_HELPER.md)

## 2026-12-07 Save Gemini CLI API keys in Windows Credential Manager

- Settings → External Helpers → Gemini CLI → Manage sign-in saves, replaces and removes an API key under the OEP-owned Windows Credential Manager target `OEP/EXTERNAL/GEMINI_API_KEY`. Reuse the WinCred helper with stdin JSON. Hide the controls where the launcher has no credential store and ask for confirmation before removal. Precedence is the saved key, `GEMINI_API_KEY`, Google sign-in when credentials are present, and finally `GOOGLE_API_KEY`. Only the saved key and `GEMINI_API_KEY` override a Google sign-in and hide Sign out. A credential read failure or timeout shows a warning and follows the remaining precedence. Checking status never sends a model prompt. Saving, replacing or removing a key applies from the next turn.
- Gemini CLI headless prefers the configured type to environment detection. When OEP selects a key, it writes only `security.auth.selectedType = gemini-api-key` into the OEP working copy’s `.gemini/settings.json`. Trusted workspace settings override user settings, and system settings and enforced auth still take precedence. OEP supplies `GEMINI_CLI_TRUST_WORKSPACE=true` for its own copy because Gemini reads settings before processing `--skip-trust`. The current upstream `--ignore-env` mode still allows home and Gemini-specific dotenv files. OEP sets `GOOGLE_GEMINI_BASE_URL` to an empty string in the keyed child so neither the inherited environment nor dotenv can supply a custom Gemini API endpoint. Gemini leaves existing environment entries intact and an empty endpoint uses the CLI’s default. The key goes in the child’s `GEMINI_API_KEY`. OEP clears inherited Google and Vertex auth flags and `GEMINI_RESTRICTED_MODE`, and redacts bounded output before publishing or retaining it.
- Retry removal of the staged settings on transient file locks. Before staging a reused chat copy, remove a lone, plain `settings.json` with the exact bytes OEP writes. Preserve other contents and show how to retry, start a fresh copy or reset the same chat’s copy.
- Gemini’s Code Assist for individuals retirement error points the owner to the API key in Settings and Google AI Studio in both locales. Tests use a synthetic CLI and a unique Windows credential target.

[Gemini CLI settings and dotenv precedence](https://github.com/google-gemini/gemini-cli/blob/v0.72.0/packages/cli/src/config/settings.ts) · [Gemini API endpoint selection](https://github.com/google-gemini/gemini-cli/blob/v0.72.0/packages/core/src/core/contentGenerator.ts) · [Headless auth validation](https://github.com/google-gemini/gemini-cli/blob/v0.72.0/packages/cli/src/validateNonInterActiveAuth.ts) · [Workspace trust](https://geminicli.com/docs/cli/trusted-folders/) · [Gemini API key authentication](https://github.com/google-gemini/gemini-cli/blob/main/docs/get-started/authentication.mdx)

## 2026-12-07 Keep the workbench usable without the Gateway

- Open the workbench before Gateway setup. Keep the connection form in Settings → LLM Provider and observe configured Gateway availability in the background.
- A failed check of one Gateway alias updates that alias's status. Connection and catalog checks determine overall Gateway availability.
- When a conversation uses an unavailable Gateway, the composer can switch that conversation to the first enabled, signed-in helper, including in Main. When no helper is ready, the action opens LLM Provider. A model selected on the empty Chat page applies to the next conversation.
- Keep local session creation, the helper executor and its loopback help broker independent of Gateway inference. Doctor and the public help tools report the current setup and availability through the existing local service.

## 2026-12-07 Keep Antigravity helper execution unavailable pending isolated validation

- The owner reported signing in with Google OAuth. With disposable Windows settings and no copied credentials, `agy` 1.5.25 returned `Authentication required` from ACP `session/new`. Headless startup looked under the redirected home, emitted OAuth diagnostics even with empty stdin, and yielded no authenticated model result.
- Keep Antigravity helper execution unavailable. An authenticated disposable profile is needed before checking command denial, file writes outside the workspace, URL access, startup customizations and runtime state. Keep ACP as the candidate for a silent sign-in status check.
- When OEP detects the Gemini Code Assist retirement error, the Gemini CLI card links to both Google’s Antigravity migration guide and the existing AI Studio key setup.

[Windows probe results](design/PROPOSAL_ANTIGRAVITY_HELPER.md#isolated-sign-in-follow-up-2026-12-07) · [Google migration guide](https://antigravity.google/docs/cli/gcli-migration/)

## 2026-12-07 Use an OEP-owned Antigravity ACP profile

- Detect the owner-installed CLI and use ACP for both status and turns. Select the same private profile for sign-in, status and turns with `GEMINI_HOME`, `--gemini-dir` and `--app-data-dir`. Redirect home, app data and temp. The CLI keeps its own sign-in and runtime state. The owner completes Google sign-in in a separate native console using `agy acp --login`. OEP never captures that console’s stdin or output.
- Bound the version check and ACP status setup. Status uses `initialize` followed by `session/new` with an empty MCP list. A session ID means signed in. ACP error `-32000` means signed out. Other outcomes leave sign-in unknown. A turn creates its own ACP session and sends the prompt over stdin. Discard raw protocol metadata and stderr and retain only assistant text after a successful terminal reply and process receipt. OEP sets no model turn deadline.
- Use the verified copy and omit project startup paths. Start with a dedicated profile, omit default customizations, and disable telemetry and auto-update. Set accept-edits mode and deny commands, MCP, URL reads, browser execution, URL downloads and tool access to the profile subtree. Select a rejection option if the runtime asks for permission and exposes one. The ACP client offers no terminal or filesystem capabilities. Outside-workspace edits rely on the CLI’s permission handling. Windows Jobs supervise process lifetime. Runtime enforcement, startup behavior and native persistence still require an authenticated Windows check.
- Keep the 200 KB reply limit on assistant text. Discard oversized non-reply ACP frames through the next newline and continue the turn. Drop thought and tool payloads, add a paragraph break after tool calls, and retain only a classified code for runtime errors. Assemble the reply before masking Google OAuth forms so a credential split across frames stays private.
- Ask Windows to foreground the sign-in console where supported. The console stays open until the owner finishes or closes it. Poll no-prompt ACP status and recheck when the console closes. Scope sign-in and reset to their provider. A settings rejection may be retried within the same status budget with the workspace access restriction and tool denies intact. Prefer authentication evidence and remember the fallback only after ACP verifies a ready session.
- Reset waits for active profile users, gives the next sign-in a new native profile name and retries deleting retired profiles at startup. Google Account settings control revocation. Assistants and projects sharing an OEP data folder may share native Antigravity state. OEP disables prompt history where supported. Google documents no CLI setting that disables all native memory or knowledge features.
- Before closing the chat database, wait for any outstanding Windows helper process-identity updates. A late update could otherwise read the closed run ledger after Gemini completed.

[ACP](https://antigravity.google/docs/cli/acp/) · [CLI permissions](https://antigravity.google/docs/permissions/?tab=cli) · [CLI execution modes](https://antigravity.google/docs/cli/modes/)

## 2026-12-07 Store picker choices with the conversation

- Snapshot the assistant default when the workbench creates a conversation. Save picker and Gateway recovery changes on that conversation. Legacy sessions without an explicit choice can continue to inherit the assistant's provider. Existing Gateway aliases and pending updates remain readable. Forked messages carry the source conversation’s explicit model choice.
- Persist favorites in the owner’s OEP ledger. Provider catalogs are cached in the service by provider, CLI version and executable. Rechecking a provider refreshes the cache through bounded CLI help, model listing, Codex app-server metadata or Antigravity ACP session configuration. Startup publishes helper readiness while discovery runs. Antigravity can switch models inside a disposable ACP session to read each model’s effort choices. The catalog probe sends no prompt. Account-specific model availability can still change between a catalog read and a turn.
- Send the selected model and advertised effort through the helper’s supported flags or ACP options. Keep the choice in the input snapshot. Ask the owner to finish or remove queued messages before switching to or from a helper. If a nonempty catalog confirms that a saved helper model or effort is unavailable, use that provider’s automatic settings for the turn and show the fallback in the composer. An empty, loading or timed-out catalog leaves the saved selection in effect. Preserve the saved choice and historical run digests.
- If an approved Gateway alias disappears while selected on the empty Chat page, use the current default and show the fallback in the composer. Refresh and retry once if the list changes during session creation.

[Codex model metadata](https://developers.openai.com/codex/app-server/) · [Claude Code model configuration](https://code.claude.com/docs/en/model-config) · [Cursor CLI model listing](https://cursor.com/changelog/page/13) · [Gemini CLI model selection](https://geminicli.com/docs/cli/cli-reference/) · [ACP session configuration](https://agentclientprotocol.com/protocol/v1/session-config-options)

## 2026-12-07 Use the bound project folder for helper messages

- Remove the per-message project file list from the chat composer. New, queued and recalled messages sent from the composer use the whole bound project folder under the existing file exclusions and limits.
- Keep the optional `projectFiles` API field so existing clients and saved pending messages retain their file selections when the server runs them.

## 2026-12-07 Self-repair owner decisions

Design: `docs/design/PROPOSAL_SELF_REPAIR.md`. Implementation order: Gateway-independent helpers, then the model picker, then self-repair.

**Safety boundaries (approved by the owner)**

- One inline consent per repair session.
- Changes go only through OEP Settings APIs.
- Secrets are never readable by the helper; secure entry happens in OEP's own UI.
- No delete, uninstall, upgrade, firewall or network changes.
- History records codes only.
- Repair works while the Gateway is down.
- Every change is snapshotted for one-click 復原.

**Open questions answered by the owner**

- Preselected provider: the current conversation's provider if eligible, then the last successful repair provider, then the first available helper.
- 不用了: hides the current incident until it clears and recurs. A manual entry stays available in Doctor.
- 復原: rollback state is kept for 30 days after completion, with the expiry shown in history. Active repair sessions have no time or turn limit.

Rejected: always asking for the provider, dismissing an incident kind permanently, and keeping rollback state forever or for 7 days.

## 2026-12-07 · Prepare Windows project folder permissions outside the settings transaction

- Reproduced `project-folder-conflict` through the Windows project binding code on synthetic fixed NTFS folders. The original adapter used a 10-second synchronous Python deadline and the Python worker gave PowerShell 8 seconds for the inheritable DACL change. A longer worker deadline completed the same change.

  | Files | Original bind | ACL worker with longer deadline |
  | ---: | --- | ---: |
  | 0 | 1.58 s, success | 1.24 s |
  | 10,000 | 2.81 s, success | 2.01 s |
  | 40,000 | 8.53 s, conflict | 5.90 s |
  | 80,000 | 8.43 s, conflict | 10.62 s |

  The original bind includes validation and planning. The long worker attempts followed the first bind and cleanup, so the file system cache may affect the comparison. The 80,000-file grant alone exceeded the original worker deadline. A follow-up with 80,000 files and the eight-second worker returned `timeout` after propagation started (8.20 seconds). The fixed settings path kept the adapter responsive and committed the binding in 17.14 seconds while other tests were running.
- Grant, restore and release use the same asynchronous 30-minute ACL worker. Keep the project and any bot registration in the caller's synchronous settings transaction. Reserve the source and destination during propagation, recheck the pinned directory identity before commit, and remove the pending ACL record in the same transaction that publishes the grant. Web ledger schema 41 keeps the pending record for compensation after a failed commit or restart.
- Doctor's Settings panel and the adapter log report allowlisted stages and kinds. The project dialog shows permission preparation and localized errors for common failures. The ACL worker retains the existing PowerShell rules and recognizes execution-policy errors by their exception or error-record identifiers. A process-only probe blocked the unsigned script under Restricted and AllSigned on this machine. Neither Group Policy scope was set here.
- The later field report identified OEP 1.0.42 and an old folder that failed while a new empty folder bound successfully. An archived project retains its binding, including overlapping parent and child folders. Name the blocking project in the response and tell the owner how to unarchive and unlink it. Log the reason code alone. A replaced directory gets a fresh ACL when its owner rebinds it. Another project sees a folder-recreated error while the earlier binding remains.
- A tracked ACL release already in progress reports that OEP is removing the old access. A later binding to the same physical folder can replace the known rules after a failed release. When a related orphan folder still needs cleanup, retry its release before binding the overlapping path. If an OEP principal already has conflicting rules that the ledger does not track, report the conflict. The create button shows its busy state until the request returns.
- A saved Gateway model selection with no default renders as an empty select value. The dirty check uses the same empty value. The assistant editor compares read-only bindings as saved when checking whether to leave and still retries write access when saving. The Chromium regression opens Model Providers after creating a project, switches providers, and verifies that a real edit still asks before discarding it.

### Review follow-up

- Doctor retains system permission failures until the next successful ACL grant, restore, or release. Folder selection refusals still produce a reason code in the adapter log.
- A live reservation protects the binding while OEP prepares permissions or stops work for deletion or archive. Unbinding can proceed after a failed restore leaves only the persisted journal. Seal the settings transaction before publishing a prepared grant and compensate if a newer assistant revision wins or the transaction callback omits its seal.
- ACL release checks the saved profile inside the asynchronous Python worker using the Windows invariant casing function that created it. This keeps the comparison tied to the pinned directory and avoids a separate planning process on startup.
- The overlapping project error names the assistant as it appears in settings. The existing-assistant dialog shows binding progress and explains that a concurrent edit can cancel the operation.

## 2026-12-07 · Reuse Windows folder probes when opening projects

- The Windows benchmark used synthetic nested NTFS trees with 50, 5,000, and 80,000 files and a separate 5,000-file Git worktree. Explorer listed the immediate directory. The 80,000-file fixture opened as quickly as the smaller fixtures before the change. Standalone Windows path, ACL and listing workers cost roughly 45, 67 and 67 ms per start, respectively. The browser also waited for the watcher to acknowledge its subscription before asking for the first list.
- Use the existing workspace worker pool and a dedicated read-only Python line protocol for navigation. Repeat the Windows reparse and NTFS checks, the adapter's canonical path and identity checks, and the pinned DACL verification for each request. Keep the pinned preview streaming process and retain the existing checks on writes. Reuse the same navigation worker for session directory checks so the adapter still checks each parent before creating a child.
- Start the first directory listing alongside the watcher. Refresh when the watcher acknowledges the subscription to cover changes between the snapshot and the start of watching. Scan Git immediately on a new subscription and keep the cooldown for ordinary file changes. Reconnecting within the existing 750 ms cooldown previously stalled the initial list even for folders without Git.

  Times in milliseconds. Each cell gives first pass / repeat, before → after. The first pass is the first run for that fixture in the benchmark, and later fixtures can reuse the process pool. API repeats are the median of three runs. Browser measurements are one open and close per pass with the first tree item present before close.

  | Step | 50 files | 5,000 files | 80,000 files | Git, 5,000 files |
  | --- | ---: | ---: | ---: | ---: |
  | Path and DACL approval | 283/247 → 184/2 | 275/254 → 3/1 | 232/233 → 3/2 | 227/232 → 2/2 |
  | Start session | 596/517 → 68/55 | 532/495 → 62/56 | 493/483 → 55/54 | 489/475 → 54/57 |
  | List project root | 336/321 → 21/4 | 323/306 → 16/4 | 308/315 → 10/4 | 418/303 → 116/4 |
  | Expand a subfolder | 336/348 → 5/4 | 314/306 → 5/5 | 297/311 → 4/4 | 299/303 → 4/4 |
  | Read a file preview | 330/297 → 83/77 | 318/314 → 76/70 | 325/301 → 82/78 | 295/296 → 80/79 |
  | Read project memory | 231/34 → 96/34 | 37/33 → 33/32 | 35/33 → 35/34 | 38/37 → 36/32 |
  | Scan Git directly | — | — | — | 104/97 → 107/102 |
  | Open Explorer in Chromium | 672/764 → 117/119 | 779/670 → 108/124 | 663/657 → 117/110 | 764/872 → 224/219 |

## 2026-12-07 · Release project ACLs by stored directory identity

- NTFS lookups use the path spelling saved at grant time. The normalized SQLite key remains the key for overlap and sharing. Windows regressions with Greek final sigma, decomposed Unicode, and invariant case differences reproduced ACLs left behind after a release was recorded as missing.
- Before 1.0.52, extend migration 041 to save the original path and directory identity on each grant. Backfill from surviving bindings, including archived bindings. Release compares the saved identity at the original path and pins that directory during the ACL change. This supersedes the release profile comparison from the first review. If the original folder is missing or replaced, discard its ledger record without editing a replacement folder. Retain pre-upgrade orphan records with no surviving binding for recovery. Rebinding the original folder can refresh such a record when the stored grant matches it.
- Keep Doctor failures associated with the affected folder. Recovery or removal of another folder leaves the reported failure available. An access denial during folder selection is recorded in the adapter log as a selection refusal.
- Delete and archive reserve the binding while OEP stops the assistant's work. If stopping work never returns, restarting the adapter clears this in-memory reservation. The project and its channel stay in the state of the last committed transaction.

## 2026-12-07 · Bound pooled Windows file probes and pair replies

- Each pooled Windows file request has a ten-second deadline within the caller's original deadline. Cancellation, a probe timeout, a disconnected child, or a bad reply retires that child. The line protocol echoes the request sequence so a buffered reply can only satisfy its own request.
- A read can retry once on a fresh child after losing a reused worker. A memory mutation whose reply was lost leaves recovery to the existing transaction journal. Folder reads keep the same live path, inode and DACL checks.
- Reconnecting an Explorer watcher can interrupt a Git scan cooldown already in progress. A Chromium regression withholds the watcher request until the first directory listing is visible.

## 2026-12-07 · Recover legacy folder grants before release

- A legacy grant with no original path can be recovered when the normalized key reopens safely and the reopened directory's spelling and identity match the saved profile. A missing ASCII path is recorded as missing. An ambiguous legacy record stays available for rebinding the original folder and appears as an informational count in Doctor. A missing or replaced folder leaves an audit record and a hint about permissions on folders that were moved.
- Look up all bindings by directory identity before releasing a grant. Keep the record while the same physical folder is bound under another key, including archived bindings. A case-only rename can still be released through its saved identity. The final-sigma regression reproduced the surviving ACL on the pre-fix branch.
- Repair development databases that already ran the old 041 in a transaction. Keep the pending journal and backfill grants from surviving bindings before applying Antigravity migration 042. Also check the grant columns when reopening a database already at 042.
- Require the caller's transaction seal for no-ACL-change operations, including unbinding, unchanged-grant edits, and handover. Doctor retains up to 64 recent folder failures and clears a validation failure when that resolved folder validates successfully.

## 2026-12-07 · Project host, Git, and delegated runs in chat

- Resolve the host from the assistant's saved host ID. The local implementation supplies the computer name and opens the verified folder in Explorer. Use the existing project ACL validation and writer lock for owner Git commands in review and direct modes. Helper working copies keep their existing lifecycle.
- Compare the working tree to HEAD and then to the locally known upstream or default branch. Use ordinary Git switches that preserve compatible edits. A stash includes untracked files and stays available for later recovery. Push one branch and set its upstream on first push. Pull fetches the upstream and only fast-forwards. The owner's system Git credential helpers supply credentials.
- The panel uses the Git author configured for the checkout and writes unsigned commits. It disables local repository hooks, uses system and global content filters, and runs Git LFS uploads before pushing repositories with LFS objects. Use the project terminal for local hook workflows and repository-only filters.
- Show the set of files to be committed and recheck it under the writer lock. Exclude `.oep/` during initialization and staging. Cancel queued writes if their client disconnects and let the owner cancel a running Git process. Use Git's network inactivity and connection settings for supported transports.
- Stage reviewed paths in a temporary Git index. Install that index after a successful commit. Leave untracked nested repositories to the terminal. A paired browser can recover its running Git operation after reload and cancel it.
- Treat the bound repository's local Git configuration as owner-controlled, including `core.sshCommand`, `lfs.customtransfer` and `http.*`. The owner can create that configuration or bind an existing checkout that already contains it. Helpers work in copies, and the helper and AppContainer ACLs deny writes to the bound folder. OEP's project write path refuses `.git*` paths.
- Reuse the delegation ledger and its event notifications across project conversations. Show active runs and the three most recent finished runs first. Previous agents expands the remaining results. Existing delegation detail tabs display those results. No schema migration is needed.

## 2026-12-07 · Connect to the Knowledge Server with one connect code

- Owner feedback on `oep.kb-sources`: the source type sat in the middle of the create form, members did not know the server address or port, and getting a token required the operator to run `kb-server member add` in an elevated PowerShell. The owner approved a one-click connect code.
- The create form now starts with the source type. The name and the type's own fields follow, and the name appears only when the chosen type needs one. For the OEP Knowledge Service, the first field is a password-type **Connect code** with one **Connect** button. The address, token and fingerprint-confirmation flow stays under a collapsed advanced section. That path accepts a bare host or IP (default port 3180), `host:port` or a full `https://` URL.
- The code is `oepkb1.` plus base64url JSON `{v, origin, serviceId, fingerprint, member, token}`. One module in `packages/contracts` encodes it for the server and decodes it for the adapter. `kb-server member connect-code <name>` runs in the server process as one serialized member operation. It adds a new member, re-enables an inactive one, or revokes an active token first, using the existing add, enable and revoke code paths. The server takes the origin from `OEP_KB_LAN_ORIGIN`, the fingerprint from the certificate it is serving, and the service ID from its registry. The CLI prints the code inside a JSON object and never prints the bare token.
- `deploy` writes `產生連線碼.cmd`, `KB-ConnectCode.ps1` and `kb-connect.json`. The launcher self-elevates with `RemoteSigned`, as the other KB server scripts do, and replaces stray `OEP_KB_*` variables with the deployed values. It copies the code to the clipboard and shows only the member, address and expiry.
- The adapter pins the certificate named in the code without asking for a fingerprint comparison, because the code came privately from the operator. A generated self-signed leaf is pinned. A publicly trusted leaf is accepted only when it has the same fingerprint. A mismatch is refused before any credential is sent. A different `serviceId` at the code's address is also refused. The token goes to Windows Credential Manager like the manual token. New plain-language issues in both locales cover an invalid code, a newer code version, a code for another server and a fingerprint mismatch. The revoked-token and unreachable-server messages now say what to do next.
- Rejected alternative: self-service enrollment, where a user requests access from OEP and the operator approves it on the server. It needs a new approval queue on the server and a waiting state in OEP. The owner does not want new approval gates in OEP. Identity would also depend on whoever reached the server first. The operator already decides who gets access, and a private Teams message is the delivery channel the team uses.
- Not covered yet: codes carry only the LAN origin. Off-LAN members use the manual path with the tunnel hostname. Operators must run `deploy` again to receive the launcher.

### Review follow-up (2026-12-07)

- A system-trusted leaf named by a code was checked on the identity probe only. Sign-in then opened a new TLS connection that any system-trusted certificate could answer. The client now takes an optional fingerprint pin that `checkServerIdentity` enforces before a request is written. Code connections store the leaf fingerprint and SPKI pin and apply them to metadata, events and Git (`http.pinnedPubkey`). A manually confirmed system-trusted leaf is pinned for that sign-in only, keeping the earlier choice to follow system trust afterwards. Rejected: pinning every system-trusted connection permanently, which would break manual connections at each routine certificate renewal.
- The launcher states whether the member is new, inactive or has a token that the code will replace. It asks for nothing. The server records `add`, `enable`, `revoke` and `connect-code` in `member_audit` with the CLI's Windows account, the member and the time, and never a token. `member history` reads it.
- The launcher keeps the code out of clipboard history and cloud sync with the Windows exclusion formats. If that fails, it falls back to a plain copy with a warning. A typed `https://` address without a port uses 3180, like a bare host. Control characters are rejected. A code whose member differs from `/v1/me` is refused. Hidden name and library fields are not submitted.

### Second review follow-up (2026-12-07)

- Signing in again by hand to a connection made with a code kept the token but dropped the system-trusted leaf pin. A manual sign-in now keeps that pin: discovery and sign-in require the pinned fingerprint and the saved connection keeps it. Another certificate is refused before the token is sent, even if the user confirms its fingerprint, with "the server certificate has changed, ask the administrator for a new connect code". Rejected: offering the normal fingerprint confirmation, which would let a TLS-inspecting proxy replace the pin with one click.
- A pinned leaf that no longer matches gets its own message (`service-pin-changed`, Git `certificate`) instead of the general certificate or offline messages. Git's "does not match pinned public key" is a certificate problem, not an offline server, so it is not queued for retry.
- Member audit writes are best effort. A connect code revokes the old token before issuing the new one, so a failed audit write must not prevent returning the code. The failure is logged without the token.

## 2026-12-07 · Folder-bound assistants orchestrate by default

Owner decision of 2026-12-07. A colleague asked a project assistant to "open a Codex sub agent to turn this program into an OEP plugin". The assistant answered that it had no sub-agent tool: project assistants orchestrated only when the owner turned on a toggle in the 「觸發」 tab, and the toggle was off by default (F7, 2026-12-04). Branch `t3/project-orchestrator-default-on`. No permission, approval, time or turn limit was added.

- **Default on.** An assistant bound to a project folder orchestrates its project unless the owner saved "off". The Triggers tab toggle (「在專案中協調其他智能體」) starts on in both locales. Main still orchestrates by its delegation setting. An assistant without a folder reads "on" too, but the delegation service offers project tools only to a folder-bound assistant, as before.
- **Existing installs: Web migration 044.** Migration 039 created `agent_orchestration_settings` empty, but the new-assistant wizard sent every field, so each assistant created since 1.0.47 has a row with `enabled = 0` that the owner never chose. A row cannot tell that default apart from an explicit "off" (the table has no timestamp or origin, and an "off" saved after an "on" looks the same). The decision treats every existing row as the old default:
  - Migration 044 adds `agent_orchestration_choices` (same columns), empty when created. Only a choice the owner saves from now on is written there, and only this table is read; no row means on.
  - `agent_orchestration_settings` stays unchanged and is no longer read or written. Upgrade reconciliation therefore sees only a new empty table (`webV44Empty`), and a rollback to schema 40 to 43 finds the old rows as they were.
  - Consequence: an owner who had turned orchestration on and then off before 044 finds it on again and must turn it off once more. The owner accepted default-on as the rule; this case needed both a hidden toggle and a deliberate change of mind.
  - Rejected: deleting the `enabled = 0` rows in place (the reconciliation compares every existing row with the backup, and the rows would be lost for rollback); adding an "explicit" column to the 039 table (changes an existing table's columns for no gain over a new table); keeping `enabled = 0` rows as explicit "off" (the colleague's assistant, made with the wizard, would stay off).
  - Contract coverage: upgrades from schema 40 and 43 keep both legacy rows, read both assistants as orchestrators, keep a newly saved "off", and restore the old rows on rollback; the 41/42/43 chain now converges to 44.
- **Clear refusal instead of "no such tool".** When a delegation request cannot be served, the assistant is told why and how the owner fixes it, in plain words:
  - *Orchestration turned off:* a folder-bound Gateway assistant whose owner turned orchestration off gets a turn-only note (before the standing-context marker, so later turns do not repeat it) when the owner's message asks for delegation. It names the toggle and the tab in both languages and tells the model never to answer that a tool does not exist.
  - *External helper conversation:* when the owner asks a conversation running on Codex, Claude Code, Cursor, Gemini CLI or Antigravity for delegation, OEP appends a note to the helper's prompt: OEP cannot hand work onward from there; switch the conversation's model back to LLM Gateway, then the project assistant delegates. The note is outside the snapshot digest, like the help reference.
  - *No ready helper:* a project orchestrator's `oep_list_specialists` now also lists each standing helper that cannot take work, with `status: "unavailable"`, a `reason` (`read-only-folder`, `not-checked`, `not-installed`, `not-signed-in`, `turned-off`) and a `fix` that names the settings page (LLM Provider, 「模型提供者」) and button. A refused `oep_delegate_to_specialist` to such a helper returns the same `reason` and `fix` next to its error code. Main's listing is unchanged.
  - The notes use a narrower word list than the tool group (`delegationRequest`): a helper's name alone ("What does Codex do?") offers the tools but adds no note.
  - Rejected: standing guidance on every turn (adds tokens to every plain turn of every folder-bound assistant); offering the delegation tools to a turned-off assistant only to refuse them (adds about 300 tokens and a tool the owner turned off).
- **Trigger words.** "sub agent", "subagent", "sub-agent", 子智能體 and 子代理 join the on-demand delegation triggers; 委派 was already one. The colleague's message (「你可以開一個codex sub agent把目前的程式轉成OEP可以用的plugin」) is in the contract tests. It already matched "codex"; the cause was the toggle, not the words.
- **Prompt budget.** Unchanged by this work: a plain Main turn and a plain turn of a folder-bound orchestrator send the same request before and after (5,594 and 3,269 estimated tokens on this branch's base, measured with the same synthetic run). The baseline numbers were not changed. The budget e2e now also checks default-on, the colleague's request, and the turned-off note.
- **Gate results on this branch.** typecheck, lint and scan pass. Contracts: 1,069 tests, 1,065 pass, 1 skipped, 3 fail (the known local reference, host grants and reference grants cases, which need a fixture outside the worktree). `test:e2e:project-orchestration` passes. `test:e2e:delegation` passes 3 of 4: "Telegram Main and BI route durable notices" fails with "Specialist must reach the Gateway", and fails the same way on unchanged main `72950da`.
  - Found, not fixed here: on main `72950da` the plain Main turn's system part is 3,504 estimated tokens against a budget of 2,972 (2,810 on 2026-12-04), so `npm run test:e2e:prompt-budget` fails on main itself before reaching the project part. Something merged between 2026-12-04 and 2026-12-07 grew the plain-turn prompt by about 700 tokens; that needs its own decision (shrink it or change the baseline with a reason).

## 2026-12-07 · Share conversation memory when the owner switches AI

Branch `t3/cross-ai-handoff-context`. Owner decision of the same day: when the owner switches AI inside a conversation, the new AI receives the earlier conversation, so memory is shared within the conversation. Before this change a conversation kept its turns, but each source only knew its own: a helper after a Gateway turn started a fresh native session with only the current message, and a helper whose previous turn was followed by a Gateway turn could not continue its own session, because resume required the immediately preceding turn to be its own. No permission, approval, time or turn limit was added, and no migration.

- **What was found on the Gateway side.** A Gateway turn's history is what OpenCode keeps in its own session, filtered by the relay (`limitHistory`, `withoutStandingContext`). Helper turns never reach OpenCode: they live only in OEP's run records, and the transcript the page shows merges both. So a Gateway turn after a helper turn did not see the helper's reply, nor the owner's message to the helper.
- **Helper turns** (`apps/adapter/src/runs/helper-handoff.ts`, one call in `ChatService.executeExternal`):
  - The helper continues its own native session when its latest earlier turn of the same provider finished, the scope (settings and project revision) still matches and the CLI supports resume (Codex, Claude Code). Turns of other sources in between no longer prevent that; they are handed over instead, as "the messages you have not seen".
  - Otherwise it gets the conversation so far: a different provider, a scope change, no earlier session, a provider without native resume, or a later turn of the same helper that did not finish (that session may be what failed, so the next turn starts fresh as before).
  - The handoff is put before the owner's message at execution time, not into the accepted snapshot. The snapshot is taken when the message is accepted, while an earlier turn may still run, and its digest is compared at each recapture; a handoff in it would differ by then. A conversation runs one turn at a time, so at execution all earlier turns are settled.
  - Content: owner messages and assistant replies of every source, oldest first, labelled `[Owner to LLM Gateway <alias>]`, `[LLM Gateway <alias>]`, `[Owner to Codex]`, `[Codex]`. Gateway turns come from the OpenCode transcript, text parts only: the appended OEP context after the turn marker, tool calls, tool results and reasoning stay out. A turn without a reply says so. A Gateway turn OpenCode never received is left out, and so is a helper turn whose message never reached the helper (marked not sent) or that the owner restored to the draft. The conversation's completed delegations (the latest six, summaries of up to 500 characters, as the Gateway's first turn after them gets them) follow the messages; on resume only those finished after the helper's last turn.
  - Sanitized like a delegation summary: the assistant-text sanitizer (`safeModelText` with the runtime's redaction, which knows the Gateway URL, host and keys), web evidence removed, then `delegationSummaryText` (credentials by shape and as named settings, URL credentials, local URLs and paths). A private key block is masked whole, from its BEGIN line to its END line or, without one, to the end of the text; then what the helper input check would still call a secret (`blockedExternalText`) is masked. Each text field of the delegation list is sanitized the same way before the list is written as JSON, so a key at the start of a line in a summary is caught. The relay's redaction replaces a whole text that holds a Gateway secret with `[redacted]`; that loses the text but never the secret.
  - Text only: attachments and project files follow their existing rules and are not re-sent. The current message keeps its own checks.
  - Size: at most 60,000 characters of handed-over text, the most recent messages first; a line counts the earlier messages left out (`(N earlier messages are not included.)`). Each message counts its text, its speaker and the 5 characters around them (brackets, newline, blank line). The newest message alone is shortened from its start if it is longer. This is a technical bound so a helper's context window is not exceeded, not a limit on the owner's work.
  - The run record keeps `external.handoff = { messages, omitted, resumed }`; the state API returns it as `helperHandoff`, and the turn's 「進階」 shows 「已帶入先前對話：N 則」 (and how many earlier ones were left out) in both locales.
  - Delegated helper runs keep the previous rule (their brief is the task).
- **Gateway turns** (`TurnBoundary.helperTurns`, applied in the relay after the standing context is removed): helper exchanges are inserted as a user message and an assistant message, labelled the same way, before the Gateway turn each one preceded, so the history keeps the conversation's order. An exchange goes before the first later Gateway turn that is present in the request: a Gateway turn OpenCode never received, or one the history window left out, passes its exchange on to the next one, so no helper exchange is dropped by a missing Gateway turn. Helper exchanges are not counted against the history window or `historyBytes`; they have their own bound: whole exchanges within 60,000 characters, the most recent first, and a note in the first one counts the rest. An exchange longer than the bound is shortened in its body only; its `[Owner to X]` and `[X]` speaker lines stay. Each exchange is rendered the same way in every request, so a provider's cache of the history stays valid. A plain turn without helper turns is unchanged (prompt budget unaffected).
- **Review round (same day).** The reviewer asked to either count inserted exchanges against `historyBytes` or correct this entry's sentence that the window applies to helper turns. The simpler one was picked: the sentence is corrected (above). Counting them would mean changing `limitHistory`, which runs before the exchanges are placed and whose byte count is the owner's setting for OpenCode's own messages. Other fixes of that round: the private key block, per-field delegation sanitizing, not-sent and restored helper turns left out, exchanges carried to the next present Gateway turn, the speaker line kept when shortening, and the 5-character message overhead. The `external-reference-unverified` rule is unchanged.
- **Helpers blocked for a conversation.** The handoff is built in `executeExternal` after the turn's input was captured and checked, so a future "helpers blocked" decision (the 「機密專案」 flag of another branch) that stops the helper turn also stops the handoff. Nothing is duplicated here.
- **Noted, not changed.** Quoting a Gateway reply into a helper message is still refused (`external-reference-unverified`, `includesSources`), while the handoff now gives the helper the Gateway's replies by the owner's decision. The two rules should be reconciled by the owner; the handoff follows the newer decision.
- **Rejected.**
  - Asking a model to summarize the earlier conversation: costs a model call on every switch, needs the Gateway (helpers are usable without it), can drop or invent details, and its output would need its own sanitizing and review.
  - Putting the handoff into the accepted snapshot (see above), or into the project copy as a file (a file in the copy changes the helper's project and is shown as a change).
  - Writing helper turns into the OpenCode session: it would put replies OpenCode did not produce into OpenCode's own store and depend on its storage format. The relay already rewrites each request's history, so it places them there without changing what OpenCode keeps.
  - Always handing over the whole conversation, even when the helper can resume: repeats what its native session already holds and costs context.
  - Dropping the oldest text without a note: the owner asked that nothing be dropped silently.
- **Verified on this branch.** Lint, typecheck and secret scan clean. Contracts 1,066 of 1,070 passed: the 3 failures are the known local reference, host grant and reference grant cases, and 1 was skipped. `tests/e2e/external-helpers.test.ts` 37 of 38: the failure is the local reference case (`reference-unavailable` before any helper starts). `helper-install` 8 of 8. `test:e2e:prompt-budget` fails on the system part (3,504 estimated tokens against a 2,972 budget) and fails the same way on the base commit `72950da` (3,513), so it is not caused by this change; its baseline needs updating on main.
- **Verified after the review round, rebased on `main` 2e1d346.** Lint, typecheck and secret scan clean. Contracts 1,077 of 1,082 passed, 1 skipped: the 3 known failures as above, and `project-terminal` "an open terminal holds its project folder only while it runs a program", which timed out under the parallel run and passed 14 of 14 when its file was run alone. `tests/e2e/external-helpers.test.ts` 37 of 38 (the same local reference case). `helper-install` 8 of 8. Removing the last masking step makes its test fail (checked by hand).
- **Test fixtures.** Synthetic helper CLIs now choose their case by the owner's current message after the handoff block. Helpers without native resume (Cursor Agent, Gemini CLI, Antigravity, and the in-memory test helper) get the earlier conversation on every turn after the first, which is the intended memory and changed what those fixtures received.

## 2026-12-07 · Let external helpers read the bound project folder in place

- Field report: a colleague's project had three top-level folders: a small one, one with thousands of files, and a third. Codex in OEP named only the first two. OEP gave helpers a copy of at most 400 project files, chosen depth-first in name order, and told nobody what it left out. The owner decided that the helper gets the task and looks the data up itself in the real project folder, with no file-count or byte cap; that reading outside the project needs one consent card per path; and that a project marked 機密專案 is never processed by an external helper.
- Design: the helper's working folder stays an OEP-owned edit area (`agents/<helper>/external-overlays/<session>`, renamed from `external-sessions` so an old 400-file copy is never read as edits). It holds only the helper's pending edits, `oep-inputs/` (attachments, references) and `oep-inputs/project-files.txt`, a full list of the project's file names (up to 100,000; build and tool folders, `output`, secret-bearing names and OEP's own folders are left out and counted). The task gets an "OEP project access" section: the project folder path with "never change files there", the top level with file counts, the index location, how to edit, the files the owner pointed at, the allowed paths and the request line. If the index is incomplete (limit reached, unreadable folder, nesting past 64) the prompt says so and the chat shows `chat.helper-index-partial`; there is no silent partial view.
- Edits keep their meaning. The helper writes a file's full new content at the same relative path in its edit area and lists deletions in `oep-deletions.txt`. At collect time OEP reads `before` from the real file; a real file changed after the turn began fails the turn with `external-changed` instead of being overwritten. Review mode stages the change and never writes the real folder before approval; direct mode applies it under the per-project writer lock, as before. Pending edits of earlier turns are placed in the edit area again and pending deletions are listed in `oep-deletions.txt`, so `continueHelperDraft` still merges one draft per conversation. The folder ACL (sandbox SID read, deny write) is unchanged; reading in place relies on its read grant.
- Per provider:
  - Claude Code: `Read(<rule>)` entries after `--allowedTools` and `Edit(<rule>)` entries in `--disallowedTools` for the project and each allowed path (`//c/path/**`, `///server/share/**` for UNC, gitignore special characters escaped).
  - Gemini CLI: `--include-directories` for each folder (an allowed file brings its folder; a comma in a path is refused with `external-path-comma`), and a policy rule that denies `write_file`/`replace` on those folders (either separator, any letter case) or on any `..` path. A Gemini without policy flags loses `write_file,replace` altogether when a project is bound.
  - Codex CLI: no new arguments. Its `workspace-write` sandbox reads anywhere and writes only in the edit area.
  - Cursor and Antigravity: the prompt only. Cursor runs `--sandbox disabled`, so nothing but the instructions keeps it from writing the real folder; Antigravity execution is unavailable anyway.
- Consent: a reply line `OEP-REQUEST-PATH: <absolute path>` is removed from the reply and shown as one card, 「外部幫手要讀取 <path>，是否允許？」 with Allow and Deny. Relative paths, paths already readable, OEP's data folder and secret-bearing names are not asked. Allow sends a new turn with `grantPath`; the server checks it against a pending request and records the decision and the grant in the same transaction. Deny is `POST …/path-requests/<runId>`. A grant lasts for the conversation: the union of earlier turns' `grantedPath`, saved in the snapshot manifest so the digest is the same at acceptance and dispatch. No other gate was added.
- Confidential: the existing binding classification is reused. `classification === 'confidential'` refuses the external helper with `external-project-confidential` ("use an LLM Gateway model instead"), and Gateway turns are unaffected. The project dialog and assistant settings replace the classification select with a 「機密專案」 checkbox, off by default; when it is checked the project dialog offers only the Gateway. No migration, so no 045.
- Rejected alternatives:
  - Running the helper with the real folder as its working folder. The CLIs would load the project's own startup files (`.claude/settings.json` hooks, `.env`, `GEMINI.md`, `AGENTS.md`, `.cursor`), Codex `workspace-write` would make the real folder writable, and Gemini and Cursor staging writes configuration into the working folder.
  - Copying everything. Copying a project of thousands of files and more than a gigabyte for every turn is slow and still a stale snapshot.
  - Keeping a copy for review mode only. Not needed: no provider required the copy to keep review-mode semantics.
  - Claude Code `--add-dir`. It would also load the project's own Claude skills and settings.
  - A new 機密專案 column with migration 045. It would create a second confidential concept next to the existing binding classification.
- Known limits: the secret content filter no longer applies to files the helper reads itself (name filters still apply to the index, edits and grants); Codex and Cursor can read paths outside the project without asking, and only the prompt asks them not to; projects already labelled confidential refuse helpers after the upgrade; the 48-file and 512 KiB proposal limits remain; project file names with spaces or non-ASCII characters still cannot be edited through `scopedPath` (existing limitation).

## 2026-12-07 · Review fixes for in-place project access

- Cursor: with a bound project or a granted path, Cursor runs in `--mode ask` (read-only), checked once per version against `--help`. A Cursor whose help does not list `--mode` is refused for that turn with `external-cursor-read-only-unavailable`, which points to the LLM Gateway or another helper. Cursor edits come back only after OEP writes its own `.cursor/cli.json` with `deny Write(<path>/**)` and runs `--sandbox enabled`, verified live (TASKS). Rejected: keeping `--sandbox disabled` with prompt-only protection, since nothing stopped writes into the real folder.
- Gemini: the write policy is now an allowlist. `write_file`/`replace` are allowed only for paths under the edit area, absolute or relative (headless Gemini 0.71 `write_file` resolves a relative path against its current folder, the edit area, and its policy sees the path as the model wrote it; `replace` does not, see the re-review entry below); everything else is denied, and `.`/`..` segments, doubled separators, `~` short names, trailing dots or spaces and a colon after the drive letter (alternate data streams) are denied first. The include-directories list is passed to the policy as read-only folders, so granting one file no longer makes its parent writable. Rejected: extending the deny regex, because Windows path spellings have too many equivalents. Gemini silently drops a policy rule it cannot load (a lookahead, for example), so the contract test runs every allow and deny case through the installed Gemini policy engine when one is present.
- Confidential is decided from the bound folder of the assistant (`folders.get(agentId)`) for every turn origin (Web, Telegram, workflows, delegation, resend), not only for Web turns.
- The helper continuity scope hash starts with `'overlays'`, so native sessions from the copy era are never resumed with the new edit area.
- Secret-bearing names are filtered again on read: Claude Code `Read(...)` deny rules and a Gemini `read_file`/`read_many_files` deny rule for the blocked names, plus one prompt line asking every helper not to open them. The content scan stays removed, because the helper reads files itself.
- Minor fixes: the file-name index is cut at 8 MiB and then marked incomplete; a helper edit at a path that is a project folder, a folder in the delete list or a file over 20 MiB is skipped and named in the turn (`externalSkipped`, `chat.helper-edits-skipped`) instead of failing it; path requests turn `\\?\`, `\\.\` and `\\localhost\<drive>$` into plain paths and refuse other device forms and bidirectional control characters; a turn carrying `grantPath` always queues; a second answer to the same card returns 409.

## 2026-12-07 · Re-review fixes for Gemini and Cursor project access

- Gemini path rules match the `file_path` argument only. The earlier bypass rules matched the whole argument string, so a write whose content held a URL (`//`), a `~` or a line ending in a dot was denied. Each top-level argument sits between NULs, so the rules are anchored to `\x00"file_path":"…`.
- Gemini percent-decodes a path before it writes or reads (`resolveToRealPath` runs `decodeURIComponent`), so `a%2F..%2F..%2Fproject%2Fx.txt` would land in the project (re-review N1). Any `%` in a write path is denied, and a percent escape (`%` and two hex digits) in a read tool's arguments is denied when folders are read in place (`%2Eenv` would read `.env`). A file name with a bare `%` (`50% plan.txt`) stays readable.
- Gemini `replace` with a relative path and a non-empty `old_string` looks the file up in every workspace folder (`correctPath`), the project's included, so it would edit the real project file (re-review N2). With a project or allowed paths, `replace` is allowed only for absolute paths under the edit area; `write_file` keeps relative paths, which it resolves against the edit area. The Gemini prompt says to write and edit by absolute path in the current folder.
- Every allow and deny case, including the review probe's spellings and a check that whatever the policy allows lands inside the folder, runs through the installed Gemini policy engine in the contract test, because Gemini drops a rule it cannot load without a word.
- Cursor project turns run `--mode ask` with `--sandbox enabled`, because Cursor enforces `ask` on its server and `--sandbox disabled` leaves the local policy `insecure_none` (re-review M-a). The help check requires `--sandbox`, `--mode` and `ask` among the mode values. `--add-dir` was not added: whether the sandbox lets Cursor read the project outside its folder is a live check (TASKS).
- A requested path that contains OEP's data folder (a drive root, the user profile) is still asked, and the card warns that allowing it also exposes OEP's own data. Rejected: refusing it, which would be a new gate.
- Dispatch refuses a queued turn of any origin whose project became 機密專案 after acceptance, with `external-project-confidential` rather than a project-change error; the capture just before launch checks it again.

## 2026-12-07 · Refuse Cursor project turns on Windows; close Gemini read spellings

- Cursor Agent 2026.11.22 has no sandbox helper on Windows (`isSandboxHelperSupported()` is false on win32), and its headless start exits with "Sandbox mode is enabled but not available…" whenever `--sandbox enabled` is passed. Every Cursor project turn therefore failed on Windows. Decision (option b, conservative): on Windows a Cursor turn with a bound project or an allowed path is refused before Cursor starts, with `external-cursor-project-windows` ("Cursor Agent cannot be kept read-only on Windows; use the LLM Gateway, Codex or Claude Code for project work"). Cursor turns without a project run as before (`--sandbox disabled`, no mode). macOS and Linux keep `--mode ask --sandbox enabled`. The test fixtures now fail `--sandbox enabled` the way Cursor does on Windows, so they no longer hide this.
- Rejected option (a): `--mode ask` with `--sandbox disabled` on Windows, relying on Cursor's server to enforce ask mode and on its allowlist approval mode. Nothing local would then stop a write into the real folder if the server or the mode changed; it is a TASKS live check to revisit with a signed-in Cursor on Windows.
- Gemini read and search rules, with folders read in place: `read_file`, `read_many_files` and `glob` (every argument that names files) and `grep_search` (`dir_path` and `include_pattern`; `pattern` is the text it looks for) are denied a secret-bearing name, a percent escape, an 8.3 short name (`~`: `ENV~1` is `.env`) and a colon after the drive (an NTFS stream: `.env::$DATA` is `.env`). A secret name may also end in a dot or a space, which Windows drops (`.env ` is `.env`). Wildcards that only happen to match a secret name (`**/.en*`, `**/*` with default excludes off) are still allowed (TASKS).
- Confidential ticked while a helper turn runs: the running turn finishes, and the next turn and any resume are refused (acceptance, dispatch and the capture before launch all check it). This is intended; no new stop gate was added.

## 2026-12-07 · A quoted Gateway reply reaches a helper masked, not refused

- **Decision (owner, 2026-12-07: 「要放寬」).** Quoting an earlier reply into a helper message is no longer refused for its sources (`external-reference-unverified` with `includesSources`). The quote passes through the same sanitizer as the conversation handoff (`handoffText`: runtime redaction, model-text cleanup, delegation summary, private key blocks and blocked secret shapes) before it enters the helper snapshot, at both acceptance and execution, so the snapshot digests still agree. The remaining secret check (`qualify`) still refuses anything that survives masking.
- **Why.** Since the conversation is shared across AI switches, the helper receives the same Gateway reply automatically on its next turn; refusing the owner's explicit quote protected nothing and blocked a deliberate action.
- **Unchanged.** A delegated task must still appear in the owner's message (`delegation.ts`), which is a different check with the same error code.
- **Rejected.** Keeping both rules (incoherent); removing the quote check without masking (would let a quote skip the handoff sanitizer).
- **Company edition (owner, 2026-12-07: 「不要遮蔽」).** No internal-host mask is added to the handoff or quote paths; secrets are still masked as above.

## 2026-12-07 · Claude Code reads the bound project through `--add-dir`

- Live test blocker: with the real Claude Code 2.1.337, a project turn could not read the bound project. `--restricted` keeps Claude's file tools inside its working directories (the work folder and each `--add-dir` folder), and a `Read(//c/...)` allow rule has no effect outside them. Decision: keep `--restricted`, `--safe-mode` and every deny rule, and pass `--add-dir` for the project folder and each allowed folder.
- This qualifies the earlier rejected alternative "Claude Code `--add-dir` would also load the project's own Claude skills and settings": that holds only without `--safe-mode`. Probed live with 2.1.337 on a synthetic project that had a skill, a CLAUDE.md marker and `.claude/settings.json` plus `settings.local.json` hooks: under `--safe-mode --restricted --add-dir <project>` (project turns) and under OEP's help settings (`--disable-slash-commands`, help `settings.json` with `disableAllHooks`, `CLAUDE_CODE_DISABLE_CLAUDE_MDS=1`), Claude read the project and loaded none of the skill, the CLAUDE.md or the hooks.
- An allowed single file: `--add-dir` takes folders only (a file there leaves it unreadable), so the file's folder is added, and every other entry of that folder gets its own read deny rule (`Read(<entry>)`, plus `Read(<entry>/**)` for a folder), with `Edit(<folder>/**)`. A sibling folder that holds the project or another allowed path is entered instead of denied. Probed live: the allowed file is readable; a named sibling is denied for Read, and Grep in the folder skips it too. Claude's rules have no "all but this name" form: `[!x]` and `[^x]` are taken literally (they matched names starting with `x`), so a negated pattern was rejected. A folder whose deny rules would pass 16,000 characters, or that cannot be listed, refuses the turn with `external-claude-file-folder` ("allow the whole folder instead"). Known gap: an entry created in that folder after the turn starts is not denied. Also rejected for now: putting the deny rules in a `--settings` file (probed: `--restricted` honors its denies), which would lift the length limit but adds a per-turn file; it is the next step if the limit is hit in practice.
- A helper that asks with `OEP-REQUEST-PATH` for a path it can already read (inside the project or an allowed path) gets no consent card: the request line is removed, the turn ends, and a note says the path is already readable (`readablePath`, `chat.helper-path-readable`). Chosen over an automatic follow-up turn because it is simpler and spends no extra helper turn.
- Live check after the fix (real `claude.exe` 2.1.337, synthetic 3,105-file folder `1_alpha`/`2_beta`/`3_gamma`, Gateway/`OEP_*`/`ANTHROPIC_*` variables cleared): the reply names Alpha, Beta and Gamma, both turns are verified, the folder hashes are unchanged apart from `.oep/`, and the `3_gamma/summary.txt` request is a pending change, not written. The write probe is denied and creates no file.

## 2026-12-07 · Sign in to the Knowledge Server with the Marketplace account

- **Decision (owner, 2026-12-07).** OEP connects to the OEP Knowledge Service with the person's existing Marketplace account. Any active Marketplace account may use the KB; a disabled account loses access. The connect code is removed completely: the `oepkb1.` format and its contract module, `kb-server member connect-code` and its control route, `產生連線碼.cmd`, `KB-ConnectCode.ps1`, `kb-connect.json`, the Connect code field, its messages and tests. Deploy deletes the three launcher files an earlier version wrote.
- **Server.** *(Superseded on 2026-12-08: see "Identity tickets instead of the Marketplace session".)* New settings `OEP_KB_MARKETPLACE_ORIGIN` (HTTPS, or loopback HTTP in insecure test mode) and optional `OEP_KB_MARKETPLACE_FINGERPRINT` for a self-signed Marketplace leaf, checked with host name and validity before the session is written. `POST /v1/auth/marketplace` takes the Marketplace session as a bearer, checks it once with `POST /v1/member/me`, and never stores or logs it. The actor maps to a member `mp-<slug>-<8 hex of SHA-256(actor)>` (16 hex if the name is taken) that matches the existing member rule; the actor is stored with a unique index so the mapping is stable. The member is added or enabled again, and gets a Gitea token for 12 hours that works for the API and Git. Each sign-in gets its own token (table `marketplace_tokens`, at most 8 per member) so devices do not revoke each other; expired, surplus and inactive members' tokens are retired from Gitea by the existing sweep. `member_audit` records `marketplace-sign-in` with actor `marketplace:<actor>`. Refusals: `401` session, `403` account, `501` not configured, `502` Marketplace unreachable, `429` 20 a minute per address. Operator tokens, Git push audit and the rest are unchanged.
- **Client.** *(Superseded on 2026-12-08: see "Identity tickets instead of the Marketplace session".)* The form keeps the type-first order and asks only for the server address. OEP gets a fresh Marketplace session from its existing sign-in (`freshSession` refreshes the session with the stored login, which the Marketplace refuses for a disabled account), exchanges it, and stores the KB token in Windows Credential Manager where the member token was. It renews 30 minutes before expiry, and once after a `401` on any request or the live stream. When OEP is not signed in to the Marketplace, the picker shows **Sign in to the Marketplace**, opens that panel, and after the sign-in returns to the same page (a plugin page reopens from its own entry) and continues without another click.
- **Certificate trust.** The first Marketplace sign-in to a new address trusts and pins the presented certificate and shows its fingerprint in plain words (trust on first use). A different certificate later is refused before any session or token is sent, with `service-pin-changed` and the new fingerprint; **Trust the new certificate** pins it. This supersedes the earlier rejection of a one-click re-pin: the owner chose an explicit re-trust action over a new code or an administrator step. A system-trusted certificate needs no pin, as before; a leaf pinned by an earlier connect code stays pinned, and a different system-trusted leaf gets the existing "use system trust" offer with its issuer.
- **Migration.** Connections made with operator tokens or connect codes keep working until the server refuses the token. OEP then shows **Sign in with your Marketplace account** on the subscription (`reconnect`), which keeps the connection, subscriptions and cursors and does not delete the old stored token. The manual token path stays in the adapter API for service accounts and the live checks; it is no longer in the UI.
- **Known gap.** *(Superseded on 2026-12-08: see "Identity tickets instead of the Marketplace session".)* The Marketplace `/v1/member/me` checks the session but does not report whether the account is active. OEP always refreshes the session first, which the Marketplace refuses for a disabled account, so the gap is limited to a client that skips the refresh and exchanges a session obtained before the account was disabled, for at most that session's remaining lifetime (one hour). Recommended Marketplace change, not made here: `/me` refuses disabled actors or returns their status. `member revoke` of a Marketplace member ends its current tokens, but the next Marketplace sign-in enables it again; disabling the Marketplace account is the stop.
- **Rejected.** Keeping the connect code (the operator still had to issue and deliver a secret per member, and each code revoked the previous token); restricting KB access to a Marketplace group (declined by the owner); a single shared token per member (a second device's sign-in would end the first device's access); storing the Marketplace session on the KB server for later checks (the session is a credential and is not needed after the exchange); letting the KB server trust a self-signed Marketplace certificate without a configured fingerprint.

## 2026-12-08 · Identity tickets instead of the Marketplace session

- **Problem (review round 1, blocker).** OEP sent the person's Marketplace session to whatever KB address was typed. A look-alike server could keep it and act as that person in the Marketplace for the rest of its lifetime.
- **Decision.** OEP asks the Marketplace for a single-use identity ticket bound to the KB origin (`POST /v1/member/tickets/identity`, body `{audience}`, TTL 60 s) and sends only `{ticket, audience}` to `POST /v1/auth/marketplace`. The KB redeems it at `POST /v1/member/tickets/identity/redeem` with `{ticket, audience}`, where the audience comes from the KB's configuration for the listener the request arrived on (`OEP_KB_LAN_ORIGIN` or `OEP_KB_TUNNEL_ORIGIN`), normalised like the Marketplace does (lowercase scheme and host, no default port). The client's audience is only compared: a different one gets `421` before any redeem. A Quick Tunnel has no fixed origin and answers `501`. The KB no longer calls `/v1/member/me` and never sees a session. The Marketplace certificate rules (Windows trust or `OEP_KB_MARKETPLACE_FINGERPRINT`, which also covers an internal certificate authority) apply to redeem.
- **Token lifetime (owner, 2026-12-08).** KB tokens last 2 hours. OEP renews about 15 minutes before expiry and once after a `401`. A shared renewal has its own timeout, so a caller that gives up does not cancel it for the others.
- **Disable bound.** A disabled account gets no ticket and any pending ticket is refused at redeem, so access ends when the current KB token expires: worst case about 2 hours plus the 60-second ticket lifetime, with streams closing within one 20-second pulse. Immediate stop: disable the account in the Marketplace and run `kb-server member revoke`; revoke alone is undone by the next sign-in.
- **Long jobs.** A Git transfer that starts with a valid token runs to completion (bounded by the 5-minute Git limit) even if the token expires meanwhile; the post-upload check refuses only a token that was revoked or not valid when the transfer started. Gitea keeps an expired Marketplace token for a 10-minute grace before the sweep deletes it, while the KB facade refuses it at once. Event streams re-check their token in the state database every pulse and end at expiry; OEP reconnects them with the renewed token. Each job step takes the current token, renewing when needed, so a full-day job crosses renewals.
- **Other review fixes.** The member name is chosen under the per-member lock, so a concurrent name collision falls back to the 16-digit name instead of `409`. The subscription row offers **Trust the new certificate** for `service-pin-changed` and reconnects with that fingerprint.
- **Marketplace contract (final, Marketplace commit 6411d20b).** Issue takes the session bearer and exactly `{audience}`; the audience is normalised by the Marketplace's `identity_audience`, ported once to `marketplaceAudience` in `packages/contracts` and used by OEP, the KB server and the test Marketplace, and checked against the Marketplace's own test cases: `https://host[:port]` (plain `http` only for `127.0.0.1`, `localhost`, `::1`), scheme and host lowercase, one trailing host dot dropped, IPv4 shorthand as a dotted quad, IPv6 compressed in brackets, default port dropped; refused: zone IDs, port 0 or empty, labels starting or ending with `-`, userinfo, path, query, fragment; reply `{ticket: "identity-<16 hex>:<secret>", expires_at}`; 400 `invalid_request`, 401 `authentication_failed`, 403 `actor_disabled` or `actor_unknown`; at most 5 open tickets per member. Redeem has no auth header, takes `{ticket, audience}` and replies `{actor, role, groups}`; every refusal is 401 `authentication_failed` except 403 `actor_disabled`; a matched secret uses the ticket up whatever the outcome; 50 failed redeems in 15 minutes lock the caller address for 15 minutes against non-matching tickets only (a valid ticket still redeems, and a success clears the count). So the KB checks the ticket format itself (a malformed ticket is not sent) and never retries a refused redeem, and the test fixture mirrors this contract. A Marketplace without ticket routes answers 404, which OEP reports as `service-marketplace-unsupported`.
- **Rejected.** Keeping the session exchange with a `/me` check (the session still reaches the typed address); letting the client choose the audience (a look-alike server would ask for its own); a fixed per-server shared secret between KB and Marketplace (operator setup per server, and it does not bind the person's consent to one address); cutting Git transfers at token expiry (would break long pushes and clones at each renewal); token lifetimes longer than 2 hours (the owner chose a 2-hour disable bound).

## 2026-12-08 · Identity tickets: follow-up review fixes

- **No retry loop on a refused fresh ticket.** When the KB server answers `401` to a ticket OEP just obtained (for example, its `OEP_KB_MARKETPLACE_ORIGIN` names another Marketplace), OEP stops the subscription after that one exchange (`authRequired`, issue `service-marketplace-session`) with a message that the KB server and OEP may be using different Marketplaces, and offers **Sign in with your Marketplace account**. Retrying every 30 seconds would spend a ticket and a failed redeem each time, and failed redeems count against the KB server's address at the Marketplace. Rejected: mapping it to the Marketplace sign-in (OEP is signed in; signing in again would not help).
- **Outage versus missing feature.** On the ticket route a Marketplace `5xx` or a network failure is `service-marketplace-offline`; only `404` or `405` is `service-marketplace-unsupported`; `400` and `409` are a plain refusal (`service-marketplace-refused`).
- **Back-off.** After an early renewal fails, OEP keeps using the still-valid token and waits 2 minutes before asking the Marketplace again. A refused token (`401`) still renews at once. The renewal's 30-second limit also covers the ticket request.
- **Server.** Gitea readiness is checked before the ticket is redeemed, so a `503` does not use the ticket up. With Marketplace sign-in configured, `OEP_KB_LAN_ORIGIN` and `OEP_KB_TUNNEL_ORIGIN` must be valid ticket audiences, or the server refuses to start with a clear message instead of answering `501` later.
- **Accepted risk: first connection (owner, 2026-12-08).** Trust on first use cannot detect an attacker in the path on the very first connection to a self-signed KB server. That attacker pins as the server, gets a ticket for the real address, can relay it for a 2-hour KB token as that person and renew while it stays in the path. It never gets the Marketplace session. The audience binding stops only a server at a different address, which corrects the earlier wording that a forwarding look-alike "is refused". Mitigation is the shown fingerprint or a Windows-trusted certificate; no confirmation step is added.
- **Normalisation.** The shared audience function follows the Marketplace rules; an IPv4-mapped IPv6 address may be written differently from the Marketplace, which then refuses the audience rather than matching another one.

## 2026-12-08 · Self-repair: unresolved-repair report

- **Decision (owner, 2026-12-08).** When self-repair cannot fix a problem, OEP writes an unresolved-repair report so developers and later AI agents can improve OEP. It holds the symptom, the confirmed or suspected cause, each step tried with its result, the final verification, the OEP version and edition, and the relevant OEP log excerpts.
- **Where it goes.** The report is kept on the person's machine. The repair card offers **匯出給開發者** / **Export for developers**, which writes a ZIP the person sends themselves. Nothing is uploaded automatically and nothing is filed in the public GitHub repository.
- **Log content.** Logs are included in full, with passwords, keys and tokens masked. No other masking is added.
- **AI access.** A later repair session reads earlier unresolved reports for the same incident code and component, so it does not retry methods that already failed. A developer AI can read an exported report directly. This replaces the earlier rule that the repair agent sees only codes and never raw logs, for these reports only.
- **Unchanged.** The repair audit stays code-only. The report is a separate local artifact with the same retention as repair history.
- **Rejected.** Uploading reports to the Marketplace (needs a new Marketplace feature; manual export is enough for now); opening GitHub issues automatically (the repository is public, and reports can carry company addresses and project names); code-only reports (developers could not see the real error); raw unmasked logs (credentials could leave with the report).

## 2026-12-08 · Rename OEP plugins to Applications; add Claude Code-style plugins

- **Problem.** Colleagues read "plugin" the way Claude Code and Codex use it: a bundle of Skills, MCP servers and scripts that is enabled as one unit. An OEP plugin is instead a front-end and back-end program with its own channel to OEP agents. The shared name confuses people.
- **Decision (owner, 2026-12-08).**
  - The current OEP plugin becomes an **Application / 應用程式** everywhere: UI, help, SDK, IDs and the file extension.
  - New packages use `.oepapp`. Existing `.oepplugin` files still install, and installed Knowledge-Base and BI packages keep working with no reinstall.
- **New plugin (外掛).**
  - A plugin is a bundle of Skills, MCP servers, scripts, commands and subagents in the Claude Code plugin format, so existing Claude Code plugins install as-is. Codex plugins are close enough to convert.
  - A plugin is installed once and enabled per agent (智能體), like today's Skill and MCP choices. External helpers follow their agent's choice.
- **Hooks.** Not supported in the first version. A plugin that contains hooks still installs, and its hooks are shown as not yet supported. Hooks need mapping to OEP's own run lifecycle and come in a later version.
- **Rejected.**
  - An OEP-only plugin format (existing plugins would not install).
  - System-wide enabling (project and BI agents would get unrelated tools).
  - A UI-only rename (developers would still see "plugin" for Applications, which keeps half the confusion).
- **Plugin MCP on the Claude Code helper (owner, 2026-12-08).** In v1 the Claude Code helper loads a plugin's MCP servers natively from its `--plugin-dir` copy, instead of waiting for the helper MCP broker (about 14–19 extra working days). Gateway agents use OEP's MCP path from the start. Switch the helper to the broker once that lands. The other twelve proposal questions (PROPOSAL_APPLICATIONS_AND_PLUGINS §F) are awaiting the owner's adjustments.
- **Remaining proposal questions (owner, 2026-12-08).** Question 3 changed: plugin subagents work in v1 on Gateway agents, Codex and Claude Code, not only Claude Code. Gateway agents get run-scoped sub-agents from plugin agent templates (`oep_run_plugin_agent`), built on the runner planned for `oep_spawn_subagent`. Codex gets agent roles through `-c agents.*` if a live check confirms it works with `--ignore-user-config`; otherwise the agent is offered as a Skill until the helper bridge lands. Gemini/Antigravity and Cursor wait. This adds about 8–12 working days. Questions 1, 2 and 4–12 follow the recommendations in PROPOSAL_APPLICATIONS_AND_PLUGINS §F.

## 2026-12-08 · Applications rename phase 1: implementation choices

- **Scope.** Phase 1 of [PROPOSAL_APPLICATIONS_AND_PLUGINS](design/PROPOSAL_APPLICATIONS_AND_PLUGINS.md) renames what a person sees and adds the new names beside the old ones. Nothing in A.4 changes: DB tables, the `plugins` data folder, Application IDs, digests, credential names, worker environment names, the stored `.oepplugin` artifact name inside the registry, and the Marketplace wire kind.
- **Formats.** The parser accepts `oep.app/v1` and `oep.plugin/v1`. Intake rules and pages must use the same family as their manifest (`oep.app.intake/v1`, `oep.app.page/v1`); a mixed package is invalid. SDK contract 1.2.0 lists both formats. Its host range `>=1.0.55 <2.0.0` assumes the rename ships as 1.0.55; change the range if the release number differs.
- **Old names kept on purpose.** `/api/plugins` answers through the same handler as `/api/applications`. The worker module is registered as both `oep_app` and `oep_plugin` (same object). Stored builder kind `plugin`, submission target `plugin-install` and proposal actions `plugin`/`builder-plugin` are read as `application`; new records are written with `application`. Error codes `plugin-*`, the `X-OEP-Plugin` header, the `plugin-workspace` data scope and attention kinds `plugin-*` are wire values and stay. Server messages accept the older 外掛 wording of a known code as the same code.
- **Internal names left for phase 1b.** DOM IDs (`#plugin-file`, `#rail-plugins`, …), the capability tab key `plugins`, the attention group `plugins`, the doctor area `plugins`, the Skill ID `oep-plugin-developer`, the template folder `templates/oep-plugin-hello` and agent prompts (`Handle the approved plugin event`) are not shown as product names and move with the code in phase 1b/1c.
- **Rename notice.** Phase 1 shows only the first sentence of §A.3's notice: 「原本的「外掛」已改名為「應用程式」，已安裝的會照常運作。」 The sentence about the new 外掛 tab is added in phase 2, when that tab exists. The rendered-UI check refuses 外掛, 插件 and plugin everywhere except this notice.
- **Help.** Topics are now `applications` and `application-development`; they keep the tags 外掛, 插件 and plugin for two releases so old questions still find them. The help bundle is built per release with no persistent cache, so the one-time help cache clear in A.3 is not needed.
- **Marketplace.** Catalog items of kind `plugin` and `application` are one Application family, so receipts match after a relabel. OEP submits `plugin` with `application/vnd.oep.plugin+zip` until the feature reply lists `application`, then `application` with `application/vnd.oep.app+zip`. Until then an `oep.app/v1` package is refused with `share-application-format`, because the server validates only `oep.plugin/v1`.
- **Attention target.** The desktop shell and the workbench accept `{view: application, application}` as the same page as `{view: plugin, plugin}` for one release. The service keeps sending `plugin` in this release so an older shell keeps working.
- **Upgrade proof.** `tests/e2e/application-upgrade.test.ts` installs BI Knowledge and Knowledge-Base with the 1.0.54 source (`6be9370`, `OEP_PREVIOUS_REF` overrides), opens them with this build on both routes, then rolls back to 1.0.54. It extracts the older source under `dist/previous-source` so the older code uses this checkout's packages.
- **Rejected.** Renaming DOM IDs and storage keys now (larger diff, no visible gain, and a rollback would need the old keys); sending `application` to the Marketplace before it is advertised (the deployed server would refuse the submission); a redirect from `/api/plugins` (older pages post bodies, which a redirect does not keep reliably).

## 2026-12-08 · Knowledge-Base Application owner requests

Owner answers to the ten questions in [PROPOSAL_KB_SOURCES_OWNER_REQUESTS](design/PROPOSAL_KB_SOURCES_OWNER_REQUESTS.md).

- **Source block (Q1).** It moves to the top of the page: pressing 來源 collapses the other bars, puts the block right under the Knowledge-Base row and focuses 來源類型. A dialog was rejected because it needs a new view for no gain.
- **Conversion Skills (Q2, Q3).**
  - An imported conversion Skill belongs to the Knowledge Base it was imported into, and is shared by ZIP. Library-wide sharing was rejected, because changing one would affect every Knowledge Base.
  - This round adds authoring by chat in the domain project. It comes after the template ZIP and readable script errors.
- **External helpers on confidential Knowledge Bases (Q4): changed from the recommendation.** Confidential Knowledge Bases and domains may use Claude Code, Codex or Cursor for conversion and extraction. The user decides, and the UI names the provider that will receive the text. The owner also chose not to audit the existing conversion-helper path for a confidential check.
- **Helper extraction (Q5, Q6).**
  - Up to 12 chunks per helper run.
  - Conversion and extraction each choose their own helper, from the same list.
- **HTML attachments (Q7–Q10).**
  - Attachments are for display only. Q&A does not cite them; content that must be cited is imported as a source.
  - External images are downloaded when the file is attached, and viewing never contacts the vendor.
  - Attachments travel with publish to the OEP Knowledge Service, up to 2 MiB per file and 16 MiB per version.
  - v1 attaches by manual upload and from an imported HTML source. Agent-generated attachments come later.

## 2026-12-08 · Plugin install core (phase 2)

- **Scope.** Phase 2 of PROPOSAL_APPLICATIONS_AND_PLUGINS: parse, validate, install, update, roll back and uninstall Claude Code-format plugins (外掛). No per-agent enabling and no runtime wiring yet (phase 3). Hooks are listed and never executed. The install preview is the consent; no permission, approval or classification gate is added.
- **Storage.** Web migration `045_agent_plugins.sql` adds `agent_plugins` (one row per plugin: version, folder, digest, file list, source, parsed details, state, previous snapshot, latest check) and `agent_plugin_components` (one row per Skill, command, agent template, MCP server, hook, LSP server, output style, workflow, monitor, theme, `bin/` file and setting, with a status and a `derived_id` left NULL until phase 3). The old Application tables, routes and the Marketplace `plugin` kind are not reused.
- **Copy.** OEP keeps a read-only copy at `<data>/agent-plugins/<name>/<folder>/` and plugin data at `<data>/agent-plugins-data/<name>/`. The folder is the version, `<version>-<digest8>` when that version is already used with other content, or `v-<hash>` when the version is not a safe folder name. Each file has a SHA-256 and the set has one digest (sha256 of the sorted `"<sha>  <path>"` lines). A changed copy turns the plugin to `integrity-failed` until the owner reinstalls or chooses 信任目前版本 through a fresh preview.
- **OEP rules beyond Claude Code.**
  - Duplicate names (two Skills, commands, agents or MCP servers with the same name) are refused. Claude Code tolerates them, but OEP derives one object per name, so the result would depend on load order.
  - Every symlink and junction is refused, whether it points inside or outside the plugin, in folders and ZIP files. Refusing all of them keeps the stored copy self-contained and avoids junction tricks on Windows.
  - Plugin names must also match `^[a-z0-9][a-z0-9_-]{0,63}$` (case-insensitive) because the name is a folder and an ID.
  - Limits: 5,000 files, 64 MiB in total and per archive, 1 MiB per Markdown file, path length 1,024, depth 32. ZIP64 is refused.
- **Git.** Only public HTTPS addresses (no user name or password in the URL) and local repository paths. The fetch reuses the isolated Git runner (no hooks, no credential helpers, `core.symlinks=false`, depth 1, no submodules). Private repositories through the owner's existing Git sign-in are left for later.
- **Updates.** Never automatic. Git sources are checked once a day with `ls-remote` and show 「有新版本」; a folder source compares digests on demand; a ZIP source cannot be checked and asks for a new file.
- **UI and i18n.** The screen is 能力 → 外掛 with a new `agentPlugins.*` i18n namespace and `agent-plugin-*` server codes, so it does not collide with the `plugins.*` keys that phase 1 moves to 應用程式.
- **Rejected.**
  - Storing plugins in the Application tables (different lifecycle and the rename would have to untangle them again).
  - Running the plugin from its source folder (later edits would change what agents run without a preview).
  - Following symlinks that stay inside the plugin (Windows junctions and ZIP links are easy to get wrong).
  - Last-wins for duplicate names, as Claude Code does (silent, order-dependent).
  - Automatic updates (owner answer §F 7).
- **Security review follow-up (2026-12-08).** Fixes on the same branch after the phase 2 security review; no permission, approval or classification gate was added.
  - **Network paths are never touched before consent.** The MCP program check looks only inside the stored copy, and looks up bare program names on PATH. A UNC, `//`, device (`\\?\`, `\\.\`), drive-relative or other outside path is shown with `program: unknown` (「OEP 沒有檢查這個程式」) instead of refused, because refusing it would be a new install gate and the runtime starts it as written after consent. Git sources refuse UNC, `//`, device and `file://host` paths outright (entered and stored sources alike), since Git itself would open SMB. Reason: on Windows a file-system call on `\\host\share` sends the owner's NTLM credentials.
  - **Case variants are the component itself.** `Hooks/hooks.json`, `hooks/HOOKS.JSON`, `.MCP.json`, `.Claude-Plugin/Plugin.json`, `Skills/…/skill.md` and the like are listed and stripped like the canonical names, because OEP stores plugins on NTFS where Claude Code opening the canonical name reads them. Refusing them was rejected: plugins made on macOS with odd casing would fail to install for no gain, since the readers already refuse two paths that differ only in case.
  - **Frontmatter hooks.** A `hooks` key in Skill, command or agent frontmatter (also through a YAML `<<` merge key) is listed under 「Hook（尚未支援）」. The helper view deletes that key; frontmatter it cannot edit safely (invalid YAML, a merge key) is dropped whole when it mentions hooks.
  - **Previews show what changed and what runs.** 信任目前版本 lists changed, added and removed files against the recorded per-file SHA-256. MCP `env` values are shown; a value under a secret-looking name (the installer's existing pattern, now in `runs/sensitive-names.ts`) is hidden unless it is a `${user_config.*}` placeholder. The stored record keeps the raw values for phase 3.
  - **Readers.** Git commits are measured with `git ls-tree -r -l` before checkout against the file and byte limits. The ZIP symlink check reads entries exactly as fflate 0.8 does (count of entries on this disk, ZIP64 locator refused, mismatched counts refused); each entry's CRC-32 must match, because fflate silently cuts a deflated entry declared smaller than its data. A root `.git` folder in a ZIP is skipped like in a folder. Windows device names are refused as plugin names and versions. On Windows each file's open handle (volume and file ID) must match its `lstat`, and each folder's real path is checked again after its files are read; the remaining race (a parent folder swapped and restored between those checks) is recorded in TASKS.
  - **Rejected.** Adding a status value such as `unknown-program` (needs a migration change and a new badge; a detail flag is enough); refusing local absolute MCP paths (the reviewers asked only that OEP not look them up); resolving the Windows race with handle-relative opens (not available in Node without a native module).

## 2026-12-08 · Knowledge-Base Application owner requests: implementation choices (items 1, 2a, 3, 2b)

Branch `t3/kb-sources-owner-requests`. Item 4 (HTML attachments) is a separate branch.

- **Source-first view (item 1).** Pressing 「來源」 sets `data-source-focus` on the builder. CSS hides the domain, view, stage and progress rows, the 「來源」 heading becomes visually hidden, the hint describes the source type through `aria-describedby`, and focus goes to 來源類型. 「返回建置步驟」 or pressing 「來源」 again leaves it; any other step or view also leaves it. It applies only to the Knowledge-Base Application (`multiSource`): BI Knowledge's 「來源」 step is used together with the domain row and view tabs, so it keeps the ordinary step. Opening the page still starts in the ordinary view; only the button opens the source-first view. 「匯入快照或訂閱」 moved to the top of Overview and focuses 來源類型 when opened. The browser test checks what is rendered above the field, not the DOM order.
- **Conversion template and script errors (item 2a).**
  - The template ships in the worker payload (`convert-template/`) and is served from the verified package by `bi.convertertemplate`, so it always matches the worker. The button appears only when the installed package has the folder (Knowledge-Base 1.1.0 and later). BI Knowledge does not get the template.
  - The worker returns `script-failed` or `script-output` with a detail of at most 300 characters: the exception type, message and the line in the owner's files, without path prefixes. The host re-strips paths, drops secret-like text and shows the detail as a blocking conversion check. The host also names the first unusable part of a script's result (`sections[3].locator: unknown locator`). Older workers keep the generic `invalid`, so no version gate was needed.
  - The built-in Skill keeps a host-only `run` entry for the bundled readers and adds the shared `convert(kind, data, projection)` entry, so a copy of it imports and runs.
  - Version: Application 1.1.0, worker 1.6.0, page 1.0.0, format still `oep.plugin/v1`.
  - BI Knowledge 1.8.0 (worker 1.6.0) ships the same `document.py` and built-in `convert-skill/convert.py`, so its custom-script errors are readable too. Reason: the two official packages keep byte-identical Python payloads (checked by `tests/contract/kb-sources.test.ts`). Rejected: excluding the changed files from that check, which would let the two workers drift apart.
- **Assistant extraction (item 3).**
  - `ingest.method` gains `assistant` and `ingest.assistant` stores the agent ID, validated against the same helper list as 轉換助理, chosen separately.
  - The conversion helper runner became one restricted helper run used by both stages. Extraction keeps the executor purpose `bi-conversion`, which already means sandbox on, search off and no MCP server, so no new executor mode was added. The extraction run stages only `chunks.json`, `schema.json` and `extraction-skill.md`, reads `candidates.json` (at most 2 MiB) and gets `min(600 s, 120 s + 20 s × chunks)`.
  - Each candidate is verified with the unchanged `verifyCandidate` against the chunk that holds the segment it cites, which is the chunk a Gateway candidate would come from. At most six candidates per chunk are kept; the rest are counted in `droppedCandidates` and shown in the extraction report.
  - A malformed result, a missing `candidates.json` or a failed helper run is retried once. Then the run fails with `assistant-output` or the helper's issue. Finished groups are cached in `assistant_batches` under the ingest receipt, so a new run repeats only the failed groups. The cache is cleared when ingestion finishes. Stop cancels the running helper.
  - The helper ID and provider join the ingest receipt, and the extraction Skill hash now counts for every non-rule method.
  - No confidentiality block, per the owner's Q4 answer. The note under the form names the provider that receives the converted text.
  - Rejected: a separate executor purpose for extraction (no behaviour difference today), a confirmation before helper runs (no new gates).
- **Conversion Skills in the domain project (item 2b).**
  - `conversion/SKILL.md` and `conversion/convert.py` are exported on open and on 「以目前 BI 設定重新同步專案」, from the selected Skill or the template.
  - 「套用專案變更」 imports changed files through `importConvertSkill` (same checks as a ZIP), keeps the Skill's other files, and saves it as the domain's conversion default.
  - The export is recorded in `authoring_conversions` instead of the project baseline. Adding the files to the baseline would have made every project bound before this change stale. If OEP's conversion choice changed after the export and the project's files were edited, Apply refuses with `bi-project-stale`.

## 2026-12-08 · Plugins on Gateway agents (phase 3)

Branch `t3/gateway-agent-plugins`. Implements phase 3 of [the proposal](design/PROPOSAL_APPLICATIONS_AND_PLUGINS.md) for Gateway agents (C.2, C.3, C.6, D.3) with the owner answers §F 4, 5, 6 and 9. No permission, approval or classification gate was added (C.7).

- **Enable per agent, computed per turn.** `agent_capabilities` kind `plugin` holds one row per agent and plugin. The agent's own Skill and MCP choices are never rewritten: `CapabilityLibrary.grants()` and `WebStore.executionMcpGrants()` return the own grants plus the parts of the agent's enabled plugins that are `ready`. Turning a plugin off, updating, rolling back or removing it therefore changes exactly its parts on the next turn. An integrity failure gives the agent nothing until 信任目前版本.
- **Skills.** Stored in a new table `agent_plugin_skills` (migration 046), not in `installed_skills`, so the Skill library, Share Platform and revisions keep their rules. Name `<plugin>-<skill>` in kebab case; over 64 characters or already taken (a built-in, an installed Skill, another plugin's Skill), it is cut and ends with a 6-character hash of plugin and Skill, then a number. An owner Skill with a plugin Skill's name is refused. The text is rebuilt with only `name` and `description` frontmatter, the plugin variables substituted, an origin line and a note that scripts run only through `oep_terminal`. Resources (text files up to 64 KiB, 20 per Skill) are read through `oep_file_read {skill, resource}` only by agents that have the plugin.
- **Skill catalog.** One OpenCode server serves every agent and can list a Skill another agent's workspace projected. The Gateway relay now hides every catalog entry that is not one of the turn's Skills (the existing `hideRejectedSkills` filter). Permissions already refused loading such a Skill; the catalog now matches.
- **Commands.** `/plugin:command args` from the composer or a channel is expanded by OEP at the start of `ChatService.submit` for Gateway turns of an agent with the plugin: `$ARGUMENTS`, `$ARGUMENTS[N]`, `$N` and the plugin variables, with `ARGUMENTS:` appended when the body uses none. The message is sent under 「執行外掛指令 /plugin:command」. A user-invocable Skill is also a command and starts with "Follow the Skill <name>."; when a plugin has a command and a Skill with the same name, the command file wins. Other text, and agents without the plugin, are unchanged. The composer palette lists the agent's commands (`GET /api/agent-plugins/-/commands/<agent>`; OEP request paths carry no query, and `-` is never a plugin name) and sends them as ordinary messages.
- **MCP servers.** Each plugin server is a row in `mcp_servers` with a `plugin` marker and a stable ID (SHA-256 of plugin and server name), so the existing broker, folder rules, 機密專案 rules, tool switches and credential storage apply unchanged. Bare commands (`node`, `npx`, `uvx`) are resolved on PATH in local folders; an npm `.cmd` shim becomes `node.exe` plus its script. Literal environment values go in `plainEnvironment`, which the stdio launcher applies after the same name and blocked-name checks; values that use a sensitive setting or a `${VAR}` become MCP credentials. A server is on only while its plugin is ready, enabled on an active agent and its required plain settings are filled. Plugin servers are outside the 20-server limit and the legacy main-agent grants, and 能力 → MCP shows them read-only under 「來自外掛」 (edit, enable, remove and workspace grants answer `agent-plugin-managed`; credentials, test, trust and tool switches stay).
- **Trust.** Install, update, rollback and 信任目前版本 are the owner's consent, so the executable's fingerprint is recorded then. Otherwise the recorded trust is kept, and a fingerprint change pauses the server as for any local server.
- **Restart.** After any plugin change the broker is reloaded when the set of enabled plugin servers changed; when only a restart can apply it, the response carries `restartRequired` and the UI says to restart the runtime under 能力 → MCP.
- **Settings and secrets.** `userConfig` values are edited in the plugin details. Plain values live in `agent_plugin_settings` and are substituted into Skills, commands, MCP arguments and environment. Sensitive values go through the MCP credential path (Windows Credential Manager, `OEP_MCP_<id>_UC_<KEY>`); a server value made from one (`Bearer ${user_config.token}`) is written as that server's credential when the setting is saved.
- **Scripts.** `oep_terminal` folder commands whose program or first argument lies inside an enabled plugin's copy get `CLAUDE_PLUGIN_ROOT`, `CLAUDE_PLUGIN_DATA` and `CLAUDE_PROJECT_DIR`. No new runner and no new gate (§F 4).
- **Plugin agents** stay stored and are shown as 「已隨外掛儲存。OEP 目前還不會執行外掛的智能體。」 until phase 3b.
- **Rejected.**
  - Copying plugin Skills into `installed_skills` and granting them per agent (disable would have to know which grants came from the plugin; updates would rewrite owner choices).
  - A separate MCP runner for plugins (the broker already isolates servers and applies folder and confidentiality rules).
  - Expanding commands in the browser (channels would not get them, and the message stored would differ from what the model saw).
  - A query string for the commands route (OEP refuses request paths with `?`).
  - OAuth for plugin remote servers in v1 (headers only; listed in TASKS).

### Review follow-up (branch `t3/gateway-agent-plugins-fixes`)

Fixes for the phase 3 review. Still no permission, approval or classification gate; re-trust stays the existing 信任目前版本.

- **Program trust needs consent.** A plugin server's program is resolved and fingerprinted only at install, update, rollback and 信任目前版本. At any other sync (start, agent checkbox, settings save) the recorded trust is kept; if the resolved path differs (PATH changed, a `user_config` value changed the command) or the recorded executable no longer matches, the server is saved with `trust.changed` and paused until 信任目前版本. Before, a re-resolution silently trusted the new program.
- **Secrets are deleted on uninstall.** 移除外掛 deletes the plugin's `OEP_MCP_<id>_UC_*` settings and every credential its servers use, also when 保留外掛資料 is checked: that option keeps only the data folder. This departs from D.2 ("credentials kept, as for removed MCP servers"): a removed custom server's credentials are kept so the owner can add the definition back, but a plugin's servers are re-created only by installing it again, so its secrets would only outlive it. Deletion runs after the uninstall is committed; a failure leaves the plugin removed and is reported as cleanup pending.
- **Credential names are per install.** Migration `047_agent_plugin_install_keys.sql` adds `agent_plugins.install_key`, a random 128-bit value set at install and kept through update and rollback. Server IDs and setting credential names include it, so a reinstall never inherits an earlier install's secrets. Rule for rows this branch stored before the column existed: `install_key` stays NULL and those plugins keep their earlier deterministic names until they are removed; removal deletes those names too.
- **Secret settings.** A server whose value uses a sensitive `userConfig` key stays pending until that secret is saved. Derived credentials (`Bearer ${user_config.token}`) are rewritten when any value they use changes, plain or secret, and at every consented sync.
- **Relative program paths** that resolve outside the plugin copy are left unresolved and shown as 「未檢查」; only a full local `.exe` path starts as written.
- **Agent archive and restore** re-derive the agent's plugin servers, as delete already did.
- **「同時啟用於」 in the install dialog** writes through the agent settings path (`updateAgent` with the agent's revision), so the agent revision changes and a stale agent edit answers `agent-revision-conflict`.
- **Queued commands.** `/plugin:command` is still expanded at submit, but the turn keeps a stamp (plugin, command, digest of the ready copy). When the turn starts, a plugin that is off for the agent, removed, updated, or no longer has the command fails the turn with `agent-plugin-command-changed` (「外掛指令送出後，外掛已停用、移除或更新，所以這次沒有執行。請重新送出指令。」). The run records the code so the conversation shows that message, not the generic failure. A plugin command is never merged into a running turn. The message ID is identified by the text as sent, so sending the same message again is answered with the existing turn.
- **Allowed projects of a plugin server** are editable in 能力 → MCP (new action `projects`); they survive every sync. Everything else stays read-only.
- **Mid-turn changes.** D.2 says a running turn keeps its snapshot. In practice the existing live scope check stops a turn whose permissions shrink, so turning a plugin off mid-turn stops the turn (「Session permissions changed.」) before the plugin's tool can run. This is kept: it is the existing rule for every capability, and the review asked that the tools stop or be blocked.
- **Isolation proven by tests** (`agent-plugin-turns.test.ts`): another agent naming the plugin's Skill or MCP tool gets the call dropped unrun by the Gateway, and its Skill file read answers 「unavailable」; Telegram expands a command only for the bound agent and stops when the bot is rebound; mid-turn disable as above; a queued command fails clearly; while a runtime restart is pending, the agent the plugin was turned off for gets none of its parts (the broker's per-turn grants exclude it).
- **Rejected.**
  - Keeping plugin credentials on uninstall per D.2 (they would outlive the plugin, and a reinstall would silently reuse them).
  - Keeping secrets when 保留外掛資料 is checked (the option is about the data folder; secrets would have no owner).
  - A reserved settings row instead of a column for the install key (a column is checked by the ledger reconciliation and the snapshot tooling).
  - Expanding commands only when the turn starts (the message stored would change after the owner sent it, and same-ID resends would look like a different message).
  - Re-resolving programs on every sync and trusting the result (the original finding).

## 2026-12-08 · HTML attachments: implementation choices (item 4)

Implements the owner answers Q7–Q10 above. Branch `t3/kb-html-attachments`.

- **Companion branch, not a section inside `.oepkb`.** Older OEP refuses any unknown content in an edition: the portable frame rejects unknown entries, manifest keys and trailing bytes; the Git tree reader rejects unknown paths; card projection rejects unknown keys. So attachments travel beside the edition, never inside it.
  - Format `oep-kb-attachments/1`: `manifest.json` (canonical JSON + LF) and `files/<sha256>.html`. Identical files travel once.
  - The manifest binds the bundle to one edition by `repositoryId`, `revision` and `payloadSha256`, the edition's payload digest (the subscriber's `portableImport.editionHash`). A bundle for another edition is skipped; a bundle that fails a check is reported as `live-attachments-invalid` and never blocks the edition.
  - It is pushed as `oep-attachments/<branch>` in the same repository, built with Git plumbing outside the worktree, **before** the edition, so a subscriber that sees the new edition can already fetch its attachments. Push again without changes is a no-op. An edition with no attachments still pushes an empty manifest when a companion exists, so subscribers drop old ones.
  - Older OEP fetches only its own branch, so it never reads the companion. Known limitation: an older OEP's branch picker may list `oep-attachments/main`. New OEP hides these branches and refuses the prefix for editions (`gitBranch`), while service listings and events accept the name (`gitBranchName`).
  - The KB server needs no change: it accepts any valid branch push and lists all branches. Plain Git-folder imports do not receive attachments in v1; Knowledge Service subscribers do.
- **The edition does not change.** Its hash, review rules and search index are untouched, which is what keeps attachments display-only (Q7). The `oep.kb-sources` worker and payload do not change, so no Application or worker version bump (the proposal's 1.1.0 / 1.6.0 stay with the other branch's items).
- **Storage.** A separate SQLite file `knowledge-attachments.sqlite` in the web root, with additive `CREATE TABLE IF NOT EXISTS` tables, so no migration number. An older OEP never opens it; a rollback keeps it for the next upgrade; data snapshots copy it as a plain file like the other builder databases.
  - Rows are keyed by knowledge base, edition and target. Edition is `working` (the draft), `review:<id>` (frozen at submit), or a published revision. A published revision of a local review resolves through `reviewStatus(review).publication`, the same mapping as the benchmark score, and is then copied to the revision key.
  - Targets: `card:<id>`, `dashboard:` (whole knowledge base) and `dashboard:<domain>`. One attachment per target; replace means attach again.
- **Images (Q8).** Localized when attaching and stored inside the page as `data:` images, so each attachment is one self-contained file and viewing contacts nothing.
  - HTTPS only. Refused before any lookup: other schemes, credentials, explicit ports, IP literals, UNC and drive paths. Every DNS answer must be public IPv4 (the existing special-use blocklist), and the connection uses the checked address.
  - Up to 3 redirects, each checked again. 1 MiB per image, PNG/JPEG/GIF/WebP checked by magic bytes, 8 s per hop, 30 s in total, at most 64 images, 4 at a time.
  - An image that fails, or would push the page over 2 MiB, stays as `<img alt="[file name]">` with no source. The attach still succeeds and the card shows how many images could not be saved.
  - Attaching from an imported HTML source reuses the images stored when it was converted, and fetches only the rest, against the source's own address.
- **Viewer and in-page links.** The existing sandboxed preview (`renderHTML`: `sandbox=""`, CSP `script-src 'none'`, `img-src data:`) gained an `inPageLinks` option.
  - Verified in Chromium: a plain `href="#id"` in a `srcdoc` frame resolves against the parent page and does nothing. `about:srcdoc#id` is a same-document fragment navigation inside the frame and scrolls to the target with scripts off.
  - So `href="#id"` is rewritten to `about:srcdoc#id`, and `name` is kept on `<a>` for older pages. No scripts are enabled. External links stay inert and are listed under the page, opened only through the existing browser hand-off.
- **Where it shows.** Card detail and Dashboard in the Knowledge-Base Application builder (attach on the working draft; the published edition shows read-only), and the Library for published and subscribed editions (Dashboard pages as buttons above the card list, card pages in the card view). Q10: manual upload and attach from an imported HTML source; no agent-generated attachments.
- **Scope.** Enabled only in the Knowledge-Base Application builder; the BI Knowledge builder is unchanged.
- **Rejected.** An optional section inside `.oepkb` (older OEP refuses the whole import); a separate archive entry or tag (tags are not fetched, and an entry still changes the edition hash); storing images as separate files (more paths to validate, and the viewer would need a second loader); executing a small script for anchor links (the sandbox stays script-free); a KB server change (not needed).

### 2026-12-09 · HTML attachments: review follow-up

Review of `t3/kb-html-attachments`, fixed on `t3/kb-html-attachments-fixes`. Where this list and the entry above differ, this list applies.

- **Which computer owns the attachments.** Each stored page records whether it was changed on this computer (`edited`, a column added to the separate attachment store, so still no migration number); explicit removals are recorded too, with `*` meaning "remove all".
  - A push sends attachments only when this computer changed them for the edition (attach, replace, remove, remove all). Otherwise it leaves the remote alone: a reinstalled or second computer without the pages never wipes them.
  - When it does send, it merges: the remote bundle (any edition of the same repository), minus explicit removals, plus local changes, limited to cards and categories the edition still has. Only pages the remote does not already have are new.
  - Judgment call: when this computer changed nothing but the remote bundle is bound to an older edition, the push rebinds the same pages to the new edition. Otherwise subscribers of the new edition would lose pages nobody removed. Rejected: leaving the old binding (pages disappear for subscribers) and refusing the push (a new gate).
  - Removing every page is explicit: 「移除全部附件」 on the Dashboard of the whole knowledge base, with a confirmation. A publish without it keeps the remote pages.
  - After a push the computer records what was published and copies the remote pages into its draft, unless the draft removed them. Copying remote pages into the draft on pull, before any push, is left for later (TASKS).
- **Push order.** The edition is pushed first, then the attachments as a fast-forward from the remote attachment commit read before the push. Attachments are merged and checked before anything is sent, and an edition the remote refuses sends no attachments. A subscriber that sees the edition before its attachments shows them as unavailable and retries. Replaces "before the edition" above.
- **Credential check when attaching.** The check a push applies (secret patterns, sensitive knowledge text, the credential detector and the runtime's own secrets) now runs on the chosen file and on the stored page, so the author fixes the page while attaching it. The refusal names the file, line and column, with a short masked excerpt, in both languages. At push time the same check runs before anything is sent, on pages new to the remote, and reports the page in the same terms. No rule was weakened and no gate was added: it is the existing check run earlier.
- **Subscribers.** The attachment tree listing is checked against the published limits before any file is read: 2 MiB per page, 16 MiB plus 1 MiB of manifest per edition, at most 10,001 entries. A bundle that fails a check (tampered, oversized, wrong edition) is `live-attachments-invalid` and is not read again until the branch changes. Any other failure after the edition was imported (timeout, network, branch moved) leaves the subscription live with `live-attachments-unavailable` and retries on its own schedule (2.5 s, doubling to 5 min).
- **KB server.** Its existing per-ref receive inspection now also holds `oep-attachments/*` branches to the same limits and files. Replaces "The KB server needs no change" above.
- **Images.** Protocol-relative `//host/x.png` loads as HTTPS with the same checks; single-label host names are refused. `<picture><source srcset>` and CSS `url(...)` in `style` attributes and `<style>` blocks are stored too, within the same limits: a source that cannot be stored is dropped (the `<img>` takes over) and a CSS image becomes `none`. The 64-image cap counts every distinct reference. Size is counted exactly: every image first becomes its placeholder, then images are stored in page order while the rewritten page still fits 2 MiB, so a page fails only when it is over 2 MiB without its images.
  - Viewer: the app's CSP keeps the HTML parser from applying `style` attributes, so inline styles were silently dropped in every HTML preview. They are now read through a constructed stylesheet (first rule only, browser-serialized). A `<picture>` source is kept when it is one inline raster image.
- **Deleted cards and categories.** One rule decides whether a target still exists (its card is in the edition; its category is in the edition's domain list; the whole-knowledge-base Dashboard always exists). It applies when a draft is submitted for review, when publishing, in the published builder view, in the Library and when a page is read, so the Library never offers a Dashboard for a deleted category.
- **Test-only follow-up.** `test:e2e:knowledge` had not followed three intended UI changes: 外掛 is the phase 2 name of agent plugins (the phase 1 note that the rendered-UI check refuses 外掛 everywhere no longer applies; only 插件 and "plug-in" stay refused), generic Git subscriptions are frozen (DECISIONS 2026-12-05), and 拒絕 has two English labels (Deny, Reject).

## 2026-12-09 · Cursor loads plugins the same way as Claude Code

- **Owner decision.** The Cursor helper should use plugins the way the Claude Code helper does: native loading with `--plugin-dir`, so Skills, commands, MCP servers and, if Cursor supports them, plugin agents come from the staged helper view. This replaces the proposal's mapped or bridge plan for Cursor (§C.4.1) and its "no subagents on Cursor in v1" line (§C.5). As on Claude Code, plugin MCP calls on Cursor are not covered by OEP's MCP broker or audit in v1.
- **What the installed CLI shows (2026-12-09).**
  - `cursor-agent` 2026.11.22 lists `--plugin-dir <path>` ("Load a local plugin directory, can be specified multiple times"), `--approve-mcps`, `--trust` and `--mode ask`.
  - Its `plugin` subcommand only manages marketplaces.
- **Not yet verified live.** The CLI on the owner's machine is not signed in (`Authentication required`). These checks wait for a sign-in:
  - whether Cursor reads `.claude-plugin/plugin.json` directly, or needs a converted `.cursor-plugin/plugin.json` in the view;
  - whether `--plugin-dir` Skills, commands, MCP and agents load in `--print --mode ask`.
- Use the same program trust, UNC and outside-root refusal, secret handling and hook stripping as the Claude Code helper (phase 4).

## 2026-12-09 · Plugins on the Claude Code helper (phase 4)

Branch `t3/claude-code-helper-plugins`. Implements phase 4 of [the proposal](design/PROPOSAL_APPLICATIONS_AND_PLUGINS.md) (C.4, C.5, C.6) with the owner decision 「Plugin MCP on the Claude Code helper」 (2026-12-08): the helper starts a plugin's MCP servers itself from its `--plugin-dir` view; no broker or bridge in v1. No permission, approval or classification gate was added.

- **Plugin profile.** A Claude Code turn or delegation of an agent with enabled plugins runs without `--safe-mode` (safe mode loads no plugin) and with one `--plugin-dir` per plugin. What stays: `--restricted`, `dontAsk`, no Bash or PowerShell, the edit-area and project read rules, the web destination denials, and `disableAllHooks` (with `disableClaudeAiConnectors` and `autoMemoryEnabled: false`) in a settings file of a disposable `CLAUDE_CONFIG_DIR`, so the owner's `~/.claude` plugins, settings and hooks are never read. `--tools` adds `Skill`; `--allowedTools` adds only `mcp__plugin_<plugin>_<server>` of the servers started; tools turned off in 能力 → MCP are denied by name. The blanket `mcp__*` denial is dropped on this profile only. Each view is an `--add-dir` that is readable and never editable, and its `.mcp.json` is not readable. With OEP help in the same turn the help profile's folder is reused and `--strict-mcp-config` is dropped, since it would skip the plugin servers. An agent without plugins keeps today's arguments exactly (tested).
- **View per run.** Built from the stored copy after its digest is checked (a mismatch marks it integrity-failed and the run gets nothing from it), written under the disposable profile and deleted after the run. Left out, compared case-insensitively: `hooks/hooks.json` and the manifest's `hooks`, `.mcp.json` (rewritten, below), `.lsp.json`/`lspServers`, `monitors`, `outputStyles`, `workflows`, `experimental.themes`, `bin/`, and `userConfig`. Frontmatter `hooks`, `permissionMode`, `mcpServers` and `allowed-tools` are removed from every Markdown file; when a key comes in through a YAML merge key the whole frontmatter goes. `allowed-tools` is removed because it would allow tools beyond the run's own list while a Skill or command runs. Plugin agents ignore `permissionMode`, `hooks` and `mcpServers` in Claude Code anyway; they are stripped regardless. A hook's script file stays as an inert file nothing starts.
- **Settings and secrets.** Plain `userConfig` values are substituted into the view's Markdown. Secret values are read from the MCP credential store once per run and written only into the view's `.mcp.json` (`env` for stdio, `headers` for remote), which Claude Code reads and the model may not; they never appear in arguments, prompts or logs. A secret that cannot be read keeps that server out of the run (「無法讀取它需要的機密設定值」).
- **MCP trust.** A stdio server starts only when its stored definition is on and its executable is the one recorded at consent. A changed program is saved as `trust.changed` with the server off, exactly as 能力 → MCP's own check does, so it pauses everywhere and 「重新信任此版本」 is offered there; it is never trusted silently. UNC, `//`, device, drive-relative, `.`/`..` and relative script arguments are refused: Claude Code ignores `cwd` in a plugin `.mcp.json` (checked live with 2.1.337), so a relative script would run from the helper's writable work folder. The run reports each server it left out and why; the conversation shows it.
- **Not covered in v1 (shown in the agent's plugin note and the plugin details).** These MCP calls do not go through OEP's MCP broker, so folder grants, 機密專案 rules, `appliesToProjects` and OEP's audit do not apply to them. A server's `CLAUDE_PLUGIN_DATA` folder is writable by that server as on Gateway agents. A plugin turned off mid-turn stays loaded for the rest of that Claude Code run (the helper has its snapshot); the next turn has no part of it.
- **Commands and agents.** `/plugin:command` is passed to Claude Code as typed, which expands it natively (OEP expands commands only for Gateway turns). The composer palette now lists the agent's plugin commands for Claude Code turns too. Plugin agents run through Claude Code's `Agent` tool.
- **Minimum version 2.1.295.** `--plugin-dir` is repeatable since 2.1.76 and `--restricted` arrived in 2.1.248, but 2.1.295 is the first version where `--tools`/`--restricted` also cover built-in tools that register after launch and where `-p` no longer writes generated type files into a `--plugin-dir` (both from the Claude Code changelog). An older Claude Code, or one whose help does not list `--plugin-dir`, keeps today's safe-mode arguments and gets the mapped fallback: the Skills (up to 24,000 characters; the rest named) and an OEP-expanded command as text, without MCP servers or agent templates. The agent settings and the conversation say so.
- **Built-in Claude Code plugins.** Without safe mode Claude Code also loads its own built-in plugins (`cc-plugin-*@builtin` in 2.1.337). They are part of the program the owner installed; hooks stay off for them too.
- **Rejected.**
  - A broker or bridge for helper MCP calls in v1 (owner decision; switch when the helper MCP broker lands).
  - Keeping `--safe-mode` with plugins (it loads none) or `--strict-mcp-config` with plugins (it skips the plugin servers).
  - Secrets as environment variables of the Claude Code process (every tool and MCP server would inherit them) or substituted into Markdown (the model would read them).
  - Running relative script arguments from the view folder through `cwd` (ignored by Claude Code).
  - Pausing a changed program only for the helper (the same server would keep running for Gateway agents; one record keeps one trust decision).
  - Loading plugins through the owner's `~/.claude` or `claude plugin install` (would change the owner's own Claude Code).

### Review follow-up (branch `t3/claude-code-helper-plugins-fixes`)

Fixes for the phase 4 review. Still no permission, approval or classification gate.

- **Plugin MCP servers start through an OEP launcher.** Claude Code ignores `cwd` in a plugin `.mcp.json` and hands stdio servers its whole environment (both checked live with 2.1.337). A server started natively therefore ran in the helper's writable work folder. `node -e "require('x')"`, `python -m x` or a bare module name could load a file an earlier turn wrote there, and the relative-argument refusal did not catch these.
  - Each view's `.mcp.json` now names only `node scripts/windows/plugin-mcp-launcher.mjs <spec file>`, inside OEP's install, with `NODE_OPTIONS` and `NODE_PATH` set empty for the launcher itself.
  - The launcher reads the per-run spec and checks the program's SHA-256 against the one recorded at consent. A changed program exits with 「the program changed since it was trusted」.
  - It starts the program with `cwd` set to the stored read-only copy.
  - The environment is the system essentials (the same list as the Gateway's `custom-mcp-stdio.mjs`), the server's declared values and `PYTHONSAFEPATH=1`, without `PYTHONPATH`, `NODE_PATH` or `NODE_OPTIONS`.
  - It shares its serving code with the Gateway launcher (`custom-mcp-serve.mjs`: stdio relay, remote client, secret masking in errors).
  - Remote servers go through the same launcher and HTTP client as on the Gateway, so the helper never sees their headers.
  - The UNC/device/relative argument refusal is kept.
  - Regression tests plant a `node_modules` module and a `mcp_server_x.py` in the work folder. They run the staged `.mcp.json` lines as Claude Code does (cwd = work folder, its environment plus `PYTHONPATH`/`NODE_PATH` pointing there) and check that neither runs, with a positive control for each.
  - **Trade-off.** `PYTHONSAFEPATH=1` stops Python from adding the script's folder or the current folder to `sys.path`. A Python server that imports sibling modules of its script, or `python -m pkg` resolved from the plugin root, fails on the helper while it works on Gateway agents. It was set as the review asked; a plugin that needs it should ship as an installed package or a single file.
  - **Gateway.** Not affected: its bridge starts servers with `cwd` = the stored copy and an essentials-only environment (checked in code).
- **`${...}` left after OEP's substitution is refused.** Claude Code expands `${VAR}` and `${VAR:-default}` in `.mcp.json` from its own environment, and it has no escape (checked live with 2.1.337):
  - `$${X}` gives `$` plus the value;
  - `\${X}` gives `\` plus the value;
  - plain `$X` is not expanded.
  - OEP first fills in `CLAUDE_PLUGIN_ROOT`, `CLAUDE_PLUGIN_DATA` and `user_config`. A server whose command, argument, environment value, address or header still contains `${` is then left out of the run with reason `variable` (「它的設定裡有 OEP 不會代入的 ${…} 變數」).
  - With the launcher, no plugin value reaches `.mcp.json` anyway. The launcher line itself is also checked, so an OEP install path containing `${` pauses every server instead of being expanded.
  - Secret values are never escaped or refused for containing `${`: they travel only in the spec file, which Claude Code does not read.
  - **Gateway.** Not affected: OpenCode substitutes `{env:…}`/`{file:…}` only in its own config text. That text holds the template and the broker, never plugin values, and project config is off. A test passes `{env:…}`, `{file:…}` and `${…:-x}` through `custom-mcp-stdio.mjs` and gets them back literally.
- **Secrets are in a file the helper cannot read.** They used to be in the view's `.mcp.json`, behind one `Read` deny rule, in a folder the helper was told it could read.
  - Each server's spec now goes to `<profile>/oep-plugin-servers/<random>.json`, created exclusively with mode 0600.
  - That folder is outside every view and every `--add-dir`, and `Read(<that folder>/**)` is denied.
  - The views hold no secret (tested by scanning every view file). The profile is deleted after the run.
- **Mapped command expansion uses the task text only.** The fallback expanded a `/plugin:command` from the whole prompt, attachments included, so an attached file could trigger a command. It now reads the first `task.bytes` of the snapshot (the owner's text).
- **A plugin command stays first with a handoff.** When a delegation's handoff note is prepended, a task starting with `/plugin:command` of one of the agent's plugins is sent first and the handoff after it, so Claude Code still recognises the command.
- **The plugin mode shown matches the run.** `pluginMode` is native only when the version is at least 2.1.295 **and** the help lists `--plugin-dir`, the same rule the run uses (`claudePluginStatusMode`). The agent settings show the note only while a plugin is checked for that agent.
- **Agent `memory:` and a root `settings.json` are left out of the view.** Neither is harmless in OEP's setting, so both are stripped like `hooks`.
  - `memory: project` or `local` would make a plugin agent keep notes in the helper's persistent work folder, which later turns and other plugins read.
  - `memory: user` would write into the disposable profile: harmless, but useless.
  - A plugin-root `settings.json` can set `agent`, which makes a plugin agent the main agent of the whole turn, replacing OEP's system prompt and tool limits.
- **Rejected.**
  - Escaping `${` in values (Claude Code has no escape).
  - Passing secrets through the Claude Code process environment for `${VAR}` expansion (every tool and server would inherit them).
  - Setting `cwd` in the generated `.mcp.json` (ignored by Claude Code).
  - An empty per-run folder as `cwd` instead of the stored copy (servers that read their own files by relative path would break; the stored copy is not writable by the helper).
  - Keeping secrets in the view behind a deny rule (the review finding).

## 2026-12-09 · Plugin agents as sub-agents on Gateway agents (phase 3b)

Branch `t3/phase-3b-plugin-subagents-gateway`. Implements phase 3b of [the proposal](design/PROPOSAL_APPLICATIONS_AND_PLUGINS.md) (C.5, §E.1 row 3b) for Gateway agents. No permission, approval or classification gate was added.

- **A run-scoped sub-agent runner** (`apps/adapter/src/runs/subagents.ts`), shared later by `oep_spawn_subagent`. A sub-agent runs inside one tool call of a web turn: OEP opens a delegated-origin conversation of the same agent (hidden: no sidebar entry), runs one turn there and returns its reply as the tool result. It belongs to the parent conversation and turn, shows as a card under that turn, and ends when the call returns.
- **Its own table, not delegation rows.** Web migration `048_subagent_runs.sql`. Delegation rows were rejected for three reasons:
  - their CHECK excludes Main as a target;
  - a delegation child takes the agent's write lease, which the parent turn already holds (deadlock);
  - finished delegations send channel notices.
  
  Reused: the delegated-turn lease (`DelegatedTurnLease` with a new `subagent` scope), the delegation card component, the `/api/delegations/<id>` run view and Stop routes (they fall back to the runner), and the Stop paths (`cancelForParent`, `cancelForAgent`). The child run id is bound in the transaction that saves the turn, so the reference is `DEFERRABLE INITIALLY DEFERRED`.
- **The tool.** `oep_run_plugin_agent { agent, task }`, only on web turns of Gateway agents with an enabled plugin agent. Each model request lists only that agent's plugin agents, in the description and as an enum, so agent B never sees agent A's.
- **Template mapping** (`agent-plugins/subagent-template.ts`):
  - The body, with the plugin variables substituted, becomes the sub-agent's instructions; name `plugin:agent`, introduction its description.
  - The frontmatter never reaches the model. `model` is ignored (the parent's model source and alias); `hooks`, `permissionMode`, `mcpServers`, `memory` and every other unmapped key are ignored.
  - `tools` maps Claude Code names: Read/Glob/Grep/LS/NotebookRead → `oep_file_read`, WebFetch → `oep_web_read`, WebSearch → `oep_web_search` and `oep_searxng_search`, Skill → Skills, `mcp__plugin_<plugin>_<server>__<tool>` (or `mcp__<server>__…`) → that plugin server's tool. OEP names are taken as they are; anything else grants nothing.
  - The result is intersected with the parent turn's current rules (action and resource exactly), at every step. It can only narrow.
  - `skills` preloads those Skills' text, only when the parent holds them now. Without `skills`, the sub-agent may use the parent's Skills when its `tools` allow Skill.
  - The template file's SHA-256 is checked against the install record; a changed file turns the plugin integrity-failed and nothing runs.
- **Never for a sub-agent.** Sub-agent and delegation tools (no nesting), OEP's file and workbook write tools, `oep_terminal`, project documents, sandbox Python, builder, office, Workflow preview, secret entry, product docs and owner product tools. Its result returns as text. (Wording corrected 2026-12-09: these are OEP's own tools. A plugin MCP tool the template allows runs in that plugin's server process with the server's own file access, and OEP prepares the hidden conversation's model folder; see 「Phase 3b review follow-up」.) A sub-agent's task text is never expanded as a `/plugin:command`.
- **Limits.** 70 seconds (inside the broker's ~79 s tool deadline); the owner's per-delegation tool and model-request budgets, with `maxTurns` only lowering the request cap; reply cap 12,000 characters (`truncated` flag); task 1–4,000 characters. It takes no write lease and gets none of OEP's file-writing tools, so the writer lock and folder rules are unchanged; confidential projects behave as today. (Corrected 2026-12-09: "writes no files" overstated it; see the note above.)
- **Model seat.** The parent suspends its seat while the sub-agent runs and takes it back before its next request, so a seat capacity of 1 cannot deadlock.
- **Stop and plugin changes.** Stop on the card, the owner's Stop of the parent turn, and archiving the agent end the sub-agent. Turning its plugin off, removing or updating it stops a running sub-agent within 250 ms (reason `agent-plugin-agent-changed`). Losing the tool alone does not stop the parent turn: the tool leaves at the next turn. Losing the plugin's Skills still stops the parent turn, as in phase 3.
- **Restart.** No tool call survives a restart: rows left `running` close as `subagent-service-restarted`, and their child turns close as cancelled, so they never block archiving the agent. A child turn whose outcome OEP could not confirm is closed when the call returns; it never holds a model seat.
- **Reason codes** (tool result and card, zh-TW and English): `agent-plugin-agent-unknown`, `agent-plugin-agent-changed`, `subagent-task-invalid`, `subagent-timeout`, `subagent-tool-cap`, `subagent-model-cap`, `subagent-cancelled`, `subagent-failed`, `subagent-unavailable`, `subagent-nested`, `subagent-service-restarted`.
- **v1 scope.** Web turns only: channel turns have no card surface. Delegated, scheduled and plugin-event turns never get the tool. The sub-agent has no project-folder access and no file outputs.
- **Rejected.**
  - Delegation rows and the dispatcher (reasons above).
  - A separate agent per plugin agent (it would need its own grants and a sidebar entry; C.5 says run-scoped).
  - Letting `tools` add grants the parent lacks, or mapping unknown Claude Code tools to the nearest OEP tool.
  - Stopping the parent turn when only the plugin-agent tool disappears.

## 2026-12-09 · Phase 3b review follow-up

Branch `t3/phase-3b-plugin-subagent-review-fixes`, on top of `t3/phase-3b-plugin-subagents-gateway`. Fixes for the independent review of phase 3b. No permission, approval or classification gate was added.

- **Sub-agents run only on Gateway (serious finding).** The child conversation took the agent's default model. An agent whose default is an external helper (Claude Code, Codex, Cursor, Gemini) can have a conversation switched to Gateway; its sub-agent then ran through the helper, which ignores the narrowed grants, the template instructions and the tool limits.
  - The runner now creates the child with the parent's Gateway choice (`{ provider: 'gateway', model: <parent alias> }`), saved like any conversation model choice.
  - `ChatService.submit` refuses any turn whose lease has a sub-agent scope when the conversation's source is not Gateway: reason `subagent-gateway-only` (「子智能體只能在 Gateway 模型上執行，已拒絕。」 / "A sub-agent runs only on a Gateway model, so it was refused."). Nothing is saved for the refused turn. `runTurn` also fails such a turn if one ever had an external record.
  - Rejected: reading the parent's live model at every step (the child turn is created once; the choice is what decides its source), and letting the helper run with a stricter prompt (a helper does not enforce OEP's per-step grants).
- **Redaction of the run view and Stop.** `GET /api/delegations/:id` and the card's Stop answered with the top-level `task` and `result.summary` as stored; only the nested run task was redacted. `SubagentLedger.inspect(id, redact)` now requires the redaction function and applies it to both. In practice the gateway already removes its own key in transit, so the e2e cannot carry a marker through; the contract test checks the ledger with a synthetic secret.
- **Default tools without a `tools` list.** A sub-agent no longer inherits:
  - `oep_workflow_run`: only when the template's `tools` names it (and the parent holds it);
  - custom MCP tools of servers outside its plugin: never, whatever the list says;
  - `oep_browser` / `oep_web_test` without their Skills: these tools follow `agent-browser` / `web-test` in the sub-agent's Skills, so a `skills` list that leaves them out drops the tools, and naming the tool in `tools` does not bring it without its Skill.
  - `oep_searxng_search` keeps following `WebSearch` (tying it to its Skill too would drop search from templates that list `WebSearch` but no Skill).
- **`tools` accepts custom MCP tools only from the plugin's own servers.** A raw `oep_custom_<id>_<tool>` name grants something only when `<id>` is one of this plugin's servers; another server's name, `oep_custom_*` or an empty tool name grants nothing.
- **Deadline, measured.** The broker (`broker-mcp.ts`) answers a tool call itself `brokerToolBudget(timeout) = timeout − min(1 s, timeout/10)` after receiving it. `timeout` is OpenCode's MCP request deadline for the broker: `max(80 s, longest custom MCP execution timeout (+5 s for remote))`, fixed for the broker's lifetime. With no long custom server that is 80 s, so the budget is 79 s. The runtime now reports it (`toolBudgetMs`), and the runner counts from the start of the parent's tool call:
  - stop the child at `min(70 s, budget − 6 s)` (70 s normally), which covers creating the child and waiting for a model seat;
  - return the result at the latest `budget − 2 s` (77 s normally), whether or not the child has unwound. Its cleanup continues; the row is already final, the card's Stop and the parent's Stop still wait for the cleanup, and the child turn is closed when it ends.
  - The parent no longer waits for its own model seat before returning the tool result (that wait was unbounded); it only tries to take the seat back, and `modelReady` takes it back before its next model request as before.
  - So the parent always gets the sub-agent's own reason (`subagent-timeout`), never the broker's generic `tool-execution-timeout`.
  - Rejected: raising the broker or OpenCode MCP timeout (DECISIONS keeps the broker timeout unchanged: raising it broke external-helper delegation turns); a fixed 70 s from the runner's own start without the broker's number (would drift if the budget changes).
- **Tests added.** Contract (`agent-plugin-subagents.test.ts`): default tool exclusions, custom-tool acceptance, browser tools and Skills, ledger redaction and restart closing, the real limits as numbers, and runner tests with fakes and shortened limits (timeout, late return before the deadline, 12,000-character reply cap, tool-call cap, model-request cap with `maxTurns`, Gateway choice and refusal reason). `chat-turn-routing.test.ts`: a sub-agent turn off Gateway is refused before anything is saved. E2E (`agent-plugin-subagents.test.ts`): an agent whose default is Claude Code runs its sub-agent on the Gateway model of a conversation switched to Gateway, with narrowed tools; a sub-agent row and child turn left running when OEP stopped are closed as cancelled at the next start. The real 70 s cap is unchanged; only the tests shorten it through the runner's `limits` option.

## 2026-12-09 · Plugins on the Codex helper (phase 5)

Branch `t3/phase-5-codex-plugins`. Implements phase 5 of [the proposal](design/PROPOSAL_APPLICATIONS_AND_PLUGINS.md) (C.1, C.5, §E.1 row 5) for the Codex helper. It reuses phase 4's launcher, SHA-256 trust, secret handling, refusals and command expansion (`claude-helper.ts` now exports them; nothing is copied). No permission, approval or classification gate was added.

- **Checked against the real CLI, codex-cli 0.174.0, offline.** `codex debug prompt-input` shows what the model would receive without a model call or a sign-in. It ran with `CODEX_HOME` set to a scratch folder and with the same arguments OEP builds; the owner's `~/.codex` was not used.
  - Verified:
    - `<cwd>/.agents/skills/<name>/SKILL.md` is loaded as a Skill. A parent folder's `.agents/skills` is not loaded outside a Git repository.
    - `-c mcp_servers={}` followed by `-c mcp_servers.<name>={…}` adds that server; it starts, and its tools are listed as `mcp__<name>_<tool>`. `disabled_tools` removes a tool.
    - A stdio server gets only Codex's system list of variables (PATH, SYSTEMROOT, TEMP, USERPROFILE and the like) plus those named in `env_vars`. Its default working folder is Codex's own folder, the edit area.
    - `-c agents.<role>.description=…` and `-c agents.<role>.config_file=…`, with `features.multi_agent=true`, add the role to `spawn_agent`'s `agent_type` list with its description.
    - End to end through `stageCodexPlugins` with the synthetic-notes plugin: Skills `synthetic-notes-hello` and `synthetic-notes-summarize`, the tool `mcp__plugin_synthetic_notes_echo` started through OEP's launcher, and role `plugin_synthetic_notes_reviewer` were all listed.
  - Not verifiable offline (needs a signed-in Codex; listed in TASKS):
    - that the role file's `developer_instructions`, `sandbox_mode` and `approval_policy` apply to the spawned agent;
    - that `shell_environment_policy.exclude` keeps the named variables out of shell commands;
    - that plugin MCP calls run without asking under `--ask-for-approval never`;
    - that the model follows the Skills and the expanded command.
  - Codex ignores unknown `-c` keys silently, so a missing error proves nothing. Only listings were taken as proof. No `-c` key adds an extra Skill folder (`skills.config`, `skills.paths`, `skills.roots` and `skills.extra_roots` were tried).
- **Skills are staged into a reserved `.agents` folder of the edit area.** Codex loads Skills only from fixed places, so each enabled plugin Skill is written to `.agents/skills/<name>/SKILL.md`. The name is the same projected name as on Gateway agents (`<plugin>-<skill>`, 64 characters).
  - The frontmatter keeps only `name` and `description` (1,024 characters). The body has the plugin variables filled in with the stored copy's paths, plus a line naming where it came from.
  - Small text resources beside the Skill (at most 20 files of 64 KiB) are copied with it, through the same path filter as edit-area copies. Anything else is read from the stored copy, which Codex reads in place and cannot write.
  - The workspace writer refuses every name starting with a dot, so these files are written with plain file calls under strict checks:
    - only paths under `.agents/skills/`;
    - an existing `.agents` that is not a plain folder (for example a junction) fails the run;
    - each file is created new.
  - The folder is replaced on every Codex turn and removed when no plugin remains. The scans that find the helper's edits skip it.
  - **Behaviour change.** Before, a Codex edit at a top-level `.agents` path failed the turn with `external-copy-unsafe`. Now that folder belongs to OEP on Codex edit areas: an edit there is ignored, never copied back. Other helpers are unchanged and still refuse it.
- **MCP servers through OEP's launcher, with the spec in one environment variable.** Each server line is `node plugin-mcp-launcher.mjs --env OEP_PLUGIN_MCP_TOKEN_<random>`.
  - The variable holds the whole spec, secrets included. It is set only in the Codex process, named in `env_vars` so Codex passes it to the launcher, and listed in `shell_environment_policy.exclude` with the help token so shell commands never get it.
  - The launcher reads it, checks the program's SHA-256 against consent, and starts the program in the stored copy with the essentials-only environment. The variable is never passed on.
  - `NODE_OPTIONS` and `NODE_PATH` are set empty for the launcher, as in phase 4.
  - Paused servers (changed program, missing secret, leftover `${…}`) are reported exactly as on Claude Code.
  - Tools turned off in 能力 → MCP go in `disabled_tools`.
  - The owner's `~/.codex/config.toml` is never written. The run keeps `--ignore-user-config`, `mcp_servers={}`, `features.hooks=false` and `features.plugins=false`.
- **Commands are expanded by OEP.** Codex has no plugin commands. A `/plugin:command` at the start of the owner's text (the task bytes only, never attachments) is expanded with phase 4's `expandedCommandSection`. The composer lists plugin commands for Codex turns too.
- **Plugin agents as Codex roles from 0.174.0** (`codexAgentRoleMinimum`).
  - Each enabled plugin agent becomes role `plugin_<plugin>_<agent>` (lowercase, 64 characters, with a hash on overflow).
  - Its role file holds:
    - the template body as `developer_instructions`, followed by the parent turn's folder and confidentiality rules (`subagentAccessRules`);
    - `sandbox_mode = "workspace-write"`, `approval_policy = "never"` and `network_access = false`, which match the parent's own settings and are stated again so a role cannot ask for more.
  - The frontmatter's `model`, `tools`, `hooks`, `permissionMode` and `mcpServers` are not mapped.
  - Role files go to a per-run folder outside the edit area, created with mode 0600 and deleted after the run.
  - The prompt tells the model which roles exist.
  - A Codex older than 0.174.0 gets each template as a Skill instead (`<plugin>-agent-<name>`). The agent settings and the conversation say so.
- **Not narrowed in v1.** A spawned role gets the same tools as its parent (Codex gives it them). The template's `tools` list is not applied, so a role can use the other plugins' Skills and servers of the same turn, never more than the parent.
- **Shown mode.** From the detected version, the agent settings show either the roles note (`agents.plugins-codex-roles`) or the Skills note (`agents.plugins-codex-skills`, naming the version). The plugin details have a 「Codex 小幫手」 section, and a turn that used the Skills fallback says so in the conversation. Run records carry `plugins.helper = 'codex'` and `plugins.agents`.
- **Known leak, not fixed here.** Codex also loads the owner's own `~/.agents/skills` (seen in the offline listing). This already happened before phase 5 and is a follow-up.
- **Cursor next.** Cursor uses plugins the same way as Claude Code (DECISIONS 2026-12-09 「Cursor loads plugins the same way as Claude Code」). It should reuse `stageClaudePlugins`, the launcher in `--env` or file mode, `launcherSpecs` and `readPluginSecrets`, not this Codex mapping.
- **Rejected.**
  - Writing plugin servers or roles into the owner's `~/.codex/config.toml` (changes the owner's own Codex).
  - Codex's native plugins (`features.plugins`): they would install into the owner's Codex home, and they bring their own hook and app handling.
  - A disposable `CODEX_HOME` per run: Codex keeps its sign-in in the keyring under that home, so the owner would have to sign in again. It would also not keep the owner's `~/.agents/skills` out.
  - A spec file per server (as on Claude Code): the Codex sandbox can read the run's temporary folders, and no folder was found that it cannot read but the launcher can. A variable that only the launcher receives avoids a file altogether.
  - Staging Skills through the workspace writer (it refuses dot folders by design), or as ordinary edit-area files (they would show as the helper's edits and be copied back).
  - Narrowing a role's tools through per-role `mcp_servers` (not verifiable offline; a role file that loads lazily gives no error for a wrong key).

## 2026-12-09 · Phase 5 Codex review follow-up

An independent review of phase 5 (branch `t3/phase-5-codex-plugins`) found four issues. Fixed on `t3/phase-5-codex-plugins-fixes`. Every check against the real CLI used codex-cli 0.174.0 with `CODEX_HOME` set to a scratch folder, no sign-in and no model call; the owner's `~/.codex` was not used.

- **Codex reads more than SKILL.md in a Skill folder (important).** Checked with `codex debug prompt-input`:
  - `agents/openai.yaml` next to a SKILL.md is read. `policy.allow_implicit_invocation: false` hid the Skill from the listing. Its `dependencies.tools` can name an MCP server (command and arguments), and `features.skill_mcp_dependency_install` is on by default in 0.174.0, so Codex could install and start a program the plugin chose, outside OEP's SHA-256 program trust, and write the owner's `~/.codex/config.toml`.
  - A nested `SKILL.md` (for example `skills/hello/refs/SKILL.md`) is listed as a Skill of its own, with its frontmatter unchecked by OEP. A lower-case `skill.md` and `openai.yml` were not read.
  - The binary also names `.mcp.json` and `.app.json` next to `agents/openai.yaml` in its capability discovery.
- **Decision.** OEP copies only SKILL.md (rewritten with `name` and `description` only) and plain text resources (`codexSkillResource`): never a file in a folder named `agents` or starting with a dot, never another `SKILL.md` (any case) and never `openai.yaml`/`openai.yml`. The extension allowlist stays as before (md, txt, json, yaml, toml, csv, xml, html, py, js, ts, ps1, sh), so templates and scripts still come along. Everything stays readable in the plugin's stored copy, which the Skill text names. In addition, every Codex run passes `-c features.skill_mcp_dependency_install=false` (accepted by 0.174.0, shown as false by `codex features list`; an older Codex ignores an unknown feature key), with or without plugins, so the owner's own Skills cannot trigger an install either.
- **Codex edits under `.agents` are named in the turn (medium).** The edit area keeps ignoring them, as phase 5 decided, but a chat turn now compares the folder with what OEP staged (`stagedRootEdits`: SHA-256 per file, links listed and never followed, bounded walk) and records `reservedEdits` (count and the first ten paths). The conversation shows 「Codex 修改了 .agents 資料夾裡的 N 個檔案…這些修改沒有保留」 / "Codex changed N file(s) in the .agents folder…". This applies to every Codex chat turn, also without plugins. Delegations keep ignoring them silently (their summary has no notice line yet).
- **Collision-free Codex keys (low).** Plugin names that map to the same Codex key (`rev-x` and `rev_x`; plugin `a_b` server `c` and plugin `a` server `b_c`) no longer drop a role or replace a server: the first keeps the plain name, a later one gets `_<6 hex of SHA-256(plugin:name)>` (64 characters at most for roles). The same plugins give the same names on every turn.
- **Unknown Codex version (low).** With no detected version, the agent settings no longer say 「這台電腦的 Codex（）早於 0.174.0」. They say OEP does not know the version yet and gives the agent templates as Skills until it finds 0.174.0 or later (`agents.plugins-codex-unknown`, both languages). This is what a turn does (`codexAgentMode(version) ?? 'skills'`).
- **Argument check (TASKS follow-up).** The first Codex `config` check (`login status`) now also carries a plugin MCP server line, the shell exclusion and, for a Codex that gets roles, an agent role, with placeholder values. Codex 0.174.0 checks their types and structure at load (a wrong type or a server without `command` is an error) but ignores unknown fields, so this finds a renamed or retyped setting, not a misspelt optional one. The `-c` lines are built by the same functions for runs and for the check (`codexPluginServerSetting`, `codexRoleSettings`, `codexShellExclusion` in `external-cli.ts`). `codexAgentMode` moved there too and is re-exported by `codex-helper.ts`.
- **Rejected.**
  - A blocklist of only `agents/openai.yaml`: Codex already reads more than one metadata file, and a nested SKILL.md is just as risky.
  - Copying no resources at all: legitimate Skills refer to templates and scripts by relative path.
  - Dropping YAML/JSON/TOML from the copied types: legitimate templates use them, and the structural rules already exclude the files Codex reads.
  - Relying on `--ignore-user-config` alone: it does not cover a Skill's own dependency metadata.
  - Failing the turn on a `.agents` edit (the behaviour before phase 5): the owner loses the rest of the turn for a folder that is OEP's.
  - Always adding a hash to role and server names: it changes every existing name and makes the common case harder to read.

## 2026-12-09 · Telegram Main delegates again: read assistant settings from the central store

- **Problem.** Since `9485d29` (2026-12-07, "Honor conversation sources and preserve preview picker data") Telegram Main could not list or delegate to OEP specialists. The delegation e2e "Telegram Main and BI route durable notices" failed with "Specialist must reach the Gateway" on main and on 1.0.52–1.0.54. Not caused by migration 044 (`agent_orchestration_choices`): that table is read through the central ledger and was fine.
- **Cause.** `DelegationService.invoke` checked `store.conversationSource(owner.agentID, session)`, where `store` is the store of the parent turn. For a Telegram turn that is the channel store (`telegram-chat.sqlite`), which has no `agent_model_sources` table. The read threw `no such table: agent_model_sources`, and Main got `DELEGATION_HANDOFF_UNAVAILABLE`.
- **Fix.** Read it as `this.central.conversationSource(owner.agentID, session)`. The conversation's own model choice (Web only) still comes first, through the session object; the assistant's saved source comes from the central Web store, the same place `ChatService` (its `ledger`) and the rest of `DelegationService` already read assistant settings. Behaviour is unchanged otherwise: Main delegates from Web and Telegram, one level, no new gate or limit.
- **Checked for the same pattern.** Every other call of `agentModelSource`, `conversationSource`, `conversationModel`, `assistantHelperModel`, `activeOrchestrator` and the orchestration/project settings goes through the central store (ChatService `ledger`, `DelegationService.central`/`ledger`, the delegation worker registered with the Web store, Telegram router, workflow flow and sales notes with `ledger`). Telegram turns of non-Main assistants stay unable to delegate by design (`allows` admits non-Main orchestrators only from Web). External helpers stay Web-only for delegation.
- **Test.** `tests/contract/channel-delegation.test.ts` runs a Telegram-origin Main turn on a separate channel store: listing and delegating to BI succeed, the row records the channel parent, and a source saved centrally (`claude_code`) is honoured (`DELEGATION_FORBIDDEN`). Without the fix both tests fail (`DELEGATION_HANDOFF_UNAVAILABLE`).
- **Rejected.**
  - Catching the error and treating a missing table as `gateway`: it would hide the wrong-store read and ignore the owner's saved source on Telegram.
  - Adding `agent_model_sources` (or a copy of it) to the Telegram database: two sources of truth for one setting, and a schema change for a read bug.
  - Passing the central store as the turn's `store`: the turn's own runs and sessions live in the channel store, and the ownership checks rely on that.

## 2026-12-09 · Project orchestrators leave the agent list and direct only sub-agents (owner decision)

Owner decision of 2026-12-09, in answer to how OEP's agent kinds should differ. The owner's model has four kinds:
Main orchestrator (lives as long as OEP, delegates to OEP bots), OEP bots (domain specialists with their own memory,
Skills and workspace; they do not talk to each other; live as long as OEP), project orchestrators (for code or document
projects; live as long as the project) and sub-agents (one task for a project orchestrator on a chosen provider, write
into the orchestrator's workspace, end with the task, never listed as agents).

- **Project orchestrators move out of the agent list.** Today any assistant bound to a project folder orchestrates by
  default (2026-12-07) and is listed with the OEP bots. The agent list becomes the long-lived bots only; a project
  orchestrator belongs to its project. **Telegram must still reach a project orchestrator remotely for project work.**
- **A project orchestrator directs only sub-agents.** It may no longer delegate to named assistants (OEP bots) in the
  same project; it uses run-scoped sub-agents (external helpers such as Claude Code/Codex, plugin sub-agents).
- Not yet designed: how existing folder-bound assistants migrate, how Telegram addresses a project orchestrator, and
  what happens to a project's orchestrator, memory and workspace when the project is deleted. A design proposal comes
  first; no code changes before the owner reviews it.

## 2026-12-09 · Project orchestrators: owner answers to the proposal questions

The owner accepted all six recommendations of `docs/design/PROPOSAL_PROJECT_ORCHESTRATORS.md` §10 ("照建議"):
1. A folder-bound assistant also used as a bot becomes the project orchestrator, with a one-click Split that keeps a bot.
2. Telegram reaches project orchestrators through Main's bot with `/project <name>`, `/main` and `/where`; existing per-project bots keep working.
3. Changes requested from Telegram stay staged until applied on the computer, also in direct mode (existing protection, no new gate).
4. Confidential projects over Telegram are chat only: no file content, no external helpers.
5. No saved sub-agent presets for now; task text and plugin sub-agents first.
6. Unbinding a project's folder archives the project (restorable); Split remains the way to keep a bot.
Implementation follows the proposal's phases (§9); phases 1–3 may ship together, Telegram (phase 4) may follow.

## 2026-12-09 · Project-local Skills for project orchestrators (owner decision)

Today OEP has no project-local Skill scope: every Skill is installed once into the Skill library and enabled per agent;
Skills inside a project folder are never read (Gateway turns run with project config disabled, Claude Code runs without
the project's `.claude` folder). Owner decision of 2026-12-09, accepting the recommendation:

- **Add project Skills.** A project keeps its own Skills in `<project>/.oep/skills/<name>/SKILL.md` (beside the
  project memory documents in `.oep/`). They are available only to that project's orchestrator and the sub-agents it
  starts (Gateway, plugin sub-agents and external helpers such as Claude Code and Codex). Library Skills stay as they are:
  installed once and enabled per agent.
- The project Skills stay in the project folder; deleting or archiving the project never deletes them.
- Delivered with project orchestrators phase 3 (project settings page). Hook stripping, name rules and the external-
  helper staging of plugin Skills are reused; no new owner approval gate.
- Related gaps found in the same review, to fix alongside: library Skills enabled for an agent are not yet given to its
  external helpers; Codex also loads the owner's `~/.agents/skills`; Cursor and Gemini Skill discovery is unchecked.
- Rejected: keeping only the library plus per-agent grants (a project's Skills would pile up in the global library and
  outlive the project).

## 2026-12-09 · OpenCode busy: a calm status after a minute, not a red error (owner decision)

Field report on 1.0.54: colleagues often saw the red error "目前連不上 OpenCode…" (`turn-opencode-unreachable`) on a
Gateway turn, and it always cleared by itself. It appeared after three failed checks of an unconfirmed turn; each read
of OpenCode may take up to 8 s, so a pause of about 25 s in a long conversation was enough.

- **A minute, not three failures.** The turn says that OpenCode is busy only after its checks have had no answer for
  `opencodeBusyNoticeMs` (60 s) in a row, measured from the start of the first unanswered check. One answer starts the
  minute again. Shorter pauses show only the usual checking state. The clock is injectable (`ChatService.clock`), so the
  contract test needs no real minute.
- **A status, not an error.** The run carries the notice in its own field, `noticeDetail: { code: 'turn-opencode-busy' }`,
  and keeps its usual `error`/`errorDetail` (`turn-submission-unconfirmed`). The web shows the notice in place of other
  errors, as before, but in the existing warning tone of pending badges (`--highlight-surface`/`--highlight-text`) with
  `role="status"`; real errors keep the red style and `role="alert"`. New wording: 「OpenCode 忙碌中，正在等待回應。完成後會自動
  繼續；也可以按「停止處理」結束這次處理。」 / "OpenCode is busy, so OEP is waiting for its answer. This continues by itself
  once OpenCode answers, and Stop ends this turn." The code `turn-opencode-unreachable` is removed.
- **Decisions unchanged.** Checking continues every second, nothing is decided while OpenCode does not answer, Stop
  always ends the turn, and the notice clears once OpenCode answers (see "Unreachable, said plainly", 1.0.41).
- **Other readers.** Only the web read the notice. Telegram/channel replies read `errorDetail` of failed turns only;
  delegation cards and the help/status MCP do not read run errors of unconfirmed turns. None of them changes.
- **Rejected:** hiding the notice entirely (a turn that waits for minutes with no explanation looks frozen, and the
  owner wants Stop pointed out); keeping three failures with only a softer style (still shown for every short pause);
  reusing `errorDetail` with a tone flag (every reader of `error` would still treat a wait as a failure).
- Open: why OpenCode stops answering for 25 s or more during long conversations 

: kinds and lists (implementation choices)

Phase 1 of `docs/design/PROPOSAL_PROJECT_ORCHESTRATORS.md` (§9), branch `t3/project-orchestrators-phase-1`, following the owner decision and answers above. No delegation limits for project orchestrators yet (phase 2), no project settings page or Split (phase 3), no Telegram focus (phase 4). No permission, approval, time or turn limit was added.

- **Web migration 049 `agent_kind_choices`** (`agent_id`, `kind` in `bot`/`project`, `chosen_at`), empty when created; no existing row changes. Upgrade reconciliation knows it as `webV49Empty` (an `addAgentKinds` check, the empty-table union and the schema probe), like `webV44Empty`. A rollback to schema 48 restores the backup without the table; an older OEP would ignore it if left in place.
- **One kind rule, in SQL** (`agentKindSql` in `apps/adapter/src/runs/agent-kinds.ts`), so the store, the API and the delegation ledger read the same thing: Main → `main`; other built-in rows (BI, standing helpers) → `bot`; a recorded kind wins; otherwise `project` for the holder of a folder's write binding or of the only binding of a folder without a writer; every other assistant is a `bot`. Bindings are grouped by `path_key`, Main's own binding counts as a binding of its folder, and archived assistants keep their kind (their binding is kept on archive).
  - Rejected: computing the kind in TypeScript after loading the bindings (three call sites would each need it, and `specialists()`/`checkTarget` are single queries); counting only active assistants' bindings (a kind would change when another assistant is archived or restored).
- **No kind rows are written in phase 1.** The proposal's rule 4 (the project dialog writes `project`, the wizard writes `bot`) belongs with phase 3, when the dialog always creates the orchestrator and the wizard loses its folder step. Writing `bot` from today's wizard would keep a later write-bound assistant in the bot list, and writing `project` from today's dialog would freeze a choice the owner can still undo by unbinding. Until then every kind is derived, which matches the proposal's §3 table exactly.
- **API.** Every agent in `/api/agents` and `/api/agents/:id` carries `kind`. The list also carries `projectsWithoutOrchestrator` (folder path and assistant names, redacted like other names) for folders where no holder is a project orchestrator and Main holds none — the "several read-only bindings, no writer" row of §3.
- **Main's delegation list and target check** (`DelegationLedger.specialists`, `checkTarget`) exclude `kind='project'` for delegations Main starts (`forMain`, the default). Delegation inside a project (an assistant bound to the folder delegating to the folder's writer or a standing helper) is unchanged until phase 2; a first version applied the filter to every delegation and broke those project paths (contract `project-delegation`, `project-panel` and `test:e2e:project-orchestration`), so it was narrowed to Main. Doing only the list (and leaving the target check for phase 2) was rejected: Main could still reach an orchestrator by an id it saw earlier, which is the inconsistency the owner's rule removes. Bots that only read a project folder stay targets. Consequence: Main no longer hands work to a folder's writer; the project browser e2e now hands its read-only review to a read-only bot on the same folder and checks that Main is refused for the orchestrator.
- **Web lists.** 「智能體 / Assistant」 shows Main, BI and bots (`kind !== 'project'`); 「專案 / Projects」 shows each project orchestrator once (archived ones under 「已封存的專案」). A `project` kind without a folder falls back to the Assistant list so it never disappears. The bot row menu lost 「封存專案」: a bot that only reads a project folder gets 「刪除智能體」 like any bot (deleting detaches its binding, as before). New conversations with a project orchestrator still start from its group in the conversation list or with `/new`; the rail settings action gained `data-agent-settings` for parity with the bot menu.
- **Upgrade notice (no Split yet).** A note on the Projects rail says the Assistant list now shows only Main, BI and bots and that a folder-bound assistant opens under Projects; it also names each folder without an orchestrator and says how to choose one today (save the 「專案」 tab to request write access). 「知道了 / Got it」 hides it; the dismissal (and the folders already told) is kept in the browser's `localStorage` (`oep.notice.project-orchestrators`), read and written in try/catch.
  - Rejected: a server-side "seen" record (a new table or audit row for a one-time hint; the attention store is for work items); showing the move notice only when an upgrade happened (OEP keeps no "previous schema" marker for the page, and the wording also fits a first project on a new install).
- **Tests.** New `tests/contract/agent-kinds.test.ts` (write binding, read-only beside a writer, several read-only, single read-only, Main-bound, recorded kind both ways, built-ins ignore recorded kinds, archived keeps kind, Main's list and target check). `upgrade-allowlist.test.ts`: schema 48 with six bindings upgrades to 49 with the table empty and all bindings kept, classifies as §3, reconciles, and restores to 48 without the table; a 49 upgrade that wrote a kind row is refused. `agent-api.test.ts` checks the `kind` field. New browser e2e `tests/e2e/project-orchestrator-list-browser.test.ts` (zh-TW at 390 px, en at 1440 px): list split, one project row, assistant count, bot menu, notice text and dismissal across a reload.
- **Gate results on this branch** (each suite with a fresh short `OEP_DATA_DIR` under `%TEMP%`, `ELECTRON_RUN_AS_NODE` unset): both Application builds, lint (1174 files), typecheck, scan (0 hits in 2092 files), build; `upgrade-allowlist` 32/32; `test:e2e:project-orchestration` 1/1; `test:e2e:delegation` 4/4; `test:e2e:agent-plugins` 68/68; `application-upgrade` 1/1; browser e2e: new list split 3/3, project archive 6/6, assistant project 1/1; full `npm test` 1251 tests, 1250 pass, 1 skipped, 0 failed. The prompt budget e2e was not run (known pre-existing overrun; phase 1 adds no prompt text).

## 2026-12-09 · Copying text from the project terminal

Owner request on 1.0.55: the conversation's 終端機 tab let people select text but not copy it, so terminal output could not be pasted into a problem report.

- **Cause.** The terminal is xterm.js 6 (`apps/web/vendor/terminal-emulator.js`). xterm draws its own selection and turns every Ctrl+C keydown into `^C` for the shell (cancelling the browser's copy), OEP had no copy action of its own, and the desktop shell shows no native context menu. Selection drawing, CSS and the Electron clipboard permission (`clipboard-sanitized-write`, already allowed) were not the cause.
- **Keys (Windows Terminal behaviour).** An xterm custom key handler in `apps/web/src/project-terminal.js`: Ctrl+Shift+C always copies the selection and keeps it; Ctrl+C copies and clears the selection when there is one, otherwise xterm still sends `^C`. A copy sends nothing to the shell. Paste is unchanged (native paste event, bracketed paste).
  - Rejected: letting the browser's native copy run (returning `false` from the handler without `preventDefault`). It would work in Chromium and through Electron's Edit menu, but gives no failure message and no single path for the menu and the button.
- **Right-click menu** 複製 / 全選 / 複製全部, built like the existing attachment menu (`menu-actions`, `role="menu"`, arrow keys, Escape and Tab close it and return focus to the terminal; the context-menu key and Shift+F10 open it at the terminal's corner). 全選 uses `terminal.select()` instead of `selectAll()`: xterm's `selectAll()` does not report the selection ending at the next click, which left 傳送到對話 enabled with nothing selected.
- **複製全部 button** beside 傳送到對話 copies the whole buffer, scrollback included, as plain text: one line per buffer line, rows that xterm wrapped joined back into one line, trailing padding trimmed per line, empty rows below the output left out, no ANSI codes (xterm's buffer holds only characters). The button shows 「已複製」 for two seconds (also announced in the status line); a refused clipboard shows 「無法複製終端機文字…」 in the status line.
- **Clipboard.** `navigator.clipboard.writeText`, with a hidden-textarea `execCommand('copy')` fallback because the browser version can be opened over plain HTTP from another computer, where the asynchronous clipboard is missing. Copied lines use `\n`.
- **Test.** New `tests/e2e/terminal-copy-browser.test.ts` (in `test:e2e:browser` and the new `test:e2e:terminal-copy`), synthetic PowerShell output: triple-click selection is drawn, Ctrl+C copies `COPY-GREEN` without colour codes or padding and sends no input, Ctrl+Shift+C keeps the selection, the menu's Copy / Select all / Copy all and Escape, 複製全部 by keyboard (wrapped 270-character line copied whole), a refused clipboard, and Ctrl+C without a selection sending `\x03` and ending a loop. Focus reports (`ESC [ I` / `ESC [ O`, sent by xterm whenever focus enters or leaves the terminal, as with every button before) are the only input allowed while copying.

- Open: why OpenCode stops answering for 25 s or more during long conversations (TASKS).

## 2026-12-09 · Knowledge-Base builder: source type, knowledge base and domain in one top row (owner feedback on 1.0.55)

The owner reviewed OEP 1.0.55 with Knowledge-Base 1.1.0 and marked up the 建立知識庫 page: the source-first view chosen
on 2026-12-08 (proposal `docs/design/PROPOSAL_KB_SOURCES_OWNER_REQUESTS.md` item 1, option A) was not what was asked. The
page must start with one row of three controls, in this order: **知識庫來源類型**, **知識庫**, **知識庫領域**, above the
建立與匯入 / Dashboard / 卡片 tabs. The 來源類型 select inside the 「來源」 fieldset is removed. Branch `t3/kb-top-row-layout`.

- **One type control, at the top.** `sourcePicker` takes an external `kind` select (`sourceKindSelect()`); the builder puts
  it in `#bi-builder-top-choices` as `#bi-builder-source-kind`. The 「來源」 fieldset (`#kb-build-source`) no longer has a
  type select; its fields (folder path / package, SharePoint library, Git, Marketplace service) follow the top-row type.
  The Knowledge page's 「匯入快照或訂閱」 form keeps its own type select: it is a different page and was not marked.
- **What the type means for existing knowledge bases: it filters the 知識庫 list and drives the create form.** It sits
  before 知識庫 in the owner's markup, so it reads as "choose the kind first, then the knowledge base". `bi.catalog` and
  every other builder choice list now carry `sourceKind` for knowledge bases with a source binding (`local`, `git`,
  `service`; SharePoint only imports). The list shows the knowledge bases bound to the chosen type, plus templates
  (e.g. 文件筆記) and knowledge bases without a binding, which every type can use. If the selected knowledge base is not
  listed under a new type, the first listed one opens. A remembered knowledge base of another type switches the top-row
  type to its own, so reopening the page keeps it selected. Rejected: using the type only for creation (then the type
  shown at the top could contradict the selected knowledge base, which the owner's order suggests it should not); an
  extra 「全部」 entry (the create form always needs a concrete type).
- **Layout.** The three controls are a three-column grid with the label above each select; at 740 px and narrower they
  stack. The 來源 / 審核 / 發布 and 管理領域 / project buttons share one line under them. 知識庫領域 is the same
  `#bi-builder-domain-scope` select, relabelled for this Application only.
- **The 「來源」 button keeps its source-first view** (domain actions, tabs, stage bar and progress hide; the top row
  stays) and now focuses the top-row type, which is the first control on the page.
- **BI Knowledge is unchanged.** It has no source types; its builder keeps the 知識庫 row and 知識領域 row (its tests assert
  that label). The code path is shared and switched by `multiSource`, as before. No BI-Knowledge version bump.
- **Versions.** Knowledge-Base Application 1.1.0 → 1.1.1, so the owner can tell the fixed package apart; worker 1.6.0 and
  payload unchanged. The page itself is rendered by OEP core, so the new layout needs an OEP build with this change;
  an installed 1.1.0 also gets it there. Earlier rule (2026-12-08 attachments entry): no bump when the package does not
  change; this bump is the owner-visible exception asked for with this fix.
- **Tests.** `tests/e2e/kb-sources.test.ts` asserts the labels and visible order of the top row at 390 px (stacked, top
  to bottom) and 1440 px (one line, left to right), that nothing is rendered above the type, that the fieldset has no
  type select, and that switching the type filters the list (Git and local knowledge bases, the template stays).

## 2026-12-09 · Attachment upload failures in project conversations: diagnose before guessing

Owner report on 1.0.55: pasting an image into a new conversation of a folder-bound assistant (project orchestrator)
whose model is the Claude Code helper failed with 「OEP 無法存取附件儲存空間」 (`upload-storage-unavailable`). That code is
a catch-all (`uploadSystemError`): any `WorkspacePathError` (unsafe path, changed file, Windows path-probe timeout,
missing Python, ACL denial), the errno codes ENOENT/ENOTDIR/EACCES/EPERM/EBUSY/EROFS/EIO and SQLite READONLY/IOERR/
CANTOPEN all map to it, and the audit line recorded only the code.

- **Investigation.** The upload path does not depend on the model or the project binding: every conversation stores
  pasted files in `<data>/agents/<agent>/sessions/<session>/attachments` (Main: `<data>/sessions/<session>/...`), created
  with the conversation. The 1.0.53 edit area, the `.agents` reservation, plugins and the orchestrator work touch other
  folders. Reproduced with synthetic data through the real HTTP routes and the fake Claude Code CLI: Claude Code project
  in direct and review mode, as orchestrator, a Gateway model switched to Claude Code, `freezeModel` sessions as the
  browser creates them, a 3 MiB image, a project path with spaces, Gateway project, no project, Main, and a conversation
  whose empty folders were dropped. All 11 succeeded, so the owner's failure depends on state of that computer that the
  code path cannot show. **The root cause is not yet known**; no speculative change was made to the storage path.
- **Change: say which failure it was.** `AttachmentService.upload` marks the failed step (`folder`: checking or
  restoring the attachment folder; `write`: staging and renaming; `verify`: reopening the saved file and its Windows
  probe; `record`: the database row). `uploadFailure` adds the failure class (`probe-timeout`, `probe-python-missing`,
  `probe-acl-denied`, `unsafe-path`, `changed`, a lower-case errno, `sqlite-*`, or `other`) and whether it was Main or
  an assistant conversation. These fixed values go to `web-uploads.jsonl`, the service log, and Doctor's settings area
  (`uploadCode`, `uploadIssue`, `uploadStage`, `uploadScope`, `uploadMinutesAgo`), so a problem report shows them.
  Never a path, file name or error text. The owner-facing message is unchanged.
- **Next.** Reproduce once on 1.0.56 and read the Doctor report; fix by class. Leading suspects to rule out first:
  a Windows path probe that times out on a busy computer (`probe-timeout`; the probes run synchronously, which would
  also fit the owner's second report that deleting the new conversation froze OEP), and an ACL or lock on the agent's
  folder (`eperm`/`ebusy` at `write`).
- **Rejected:** changing the wording only (still no cause); logging the raw error message or path (can reveal private
  folder names in a bundle the owner shares); raising the probe timeouts or skipping the probe for agent folders
  without evidence (weakens the reparse-point protection for a cause that is not confirmed).

## 2026-12-09 · Deleting a conversation froze the window (1.0.55 field report)

Owner report on 1.0.55 desktop: after deleting a new conversation OEP could not be controlled at all, did not recover
after more than five minutes, and only killing the process helped.

- **Cause.** The delete confirmation (`#remove-session-card`) lived inside the chat page (`#chat-view`). Conversations
  are deleted from the sidebar, which stays on screen while settings, schedules, review or an Application page is open,
  and those pages hide `#chat-view`. `showModal()` on a dialog inside a hidden page opens a
  modal dialog with no box: nothing is drawn, yet the rest of the window ignores every click. Only Esc closed it. In
  the desktop shell the window's close button hides OEP to the tray and reopening shows the same blocked page, so it
  looked like a permanent hang. Reproduced in Chromium: from settings the open dialog measured 0×0 and real mouse
  clicks on the navigation did nothing.
- **Ruled out.** The adapter's `/remove` handler only records the decision in `web_action_decisions`, hides the
  session and clears three in-memory maps; it starts no child program, path check, folder delete or OpenCode call.
  Removal from the chat page took a few milliseconds in the browser, including the last conversation of an assistant.
  No renderer loop or adapter block was found, so no removal-step logging was added.
- **Fix.** The dialog moved next to the other window-level dialogs (`delete-agent-dialog`), outside every page.
- **Also fixed: a late close event answered the next question.** A dialog's `close` event is queued. When the owner
  cancelled and reopened the question quickly, the first cancel's event resolved the new question as `reject` too, so
  the next 「確認刪除」 did nothing (and both questions sent a `reject`). The answer is now taken from the form's
  `submit` (the clicked button) or the dialog's `cancel` (Esc) when it is given; a stray `close` while the dialog is
  open is ignored, and a second delete is not started while the question is open. The `reject` request is kept: the
  action decision log records refusals by design (`web-browser` e2e checks it).
- **Regression test.** `tests/e2e/delete-session-browser.test.ts` (in `test:e2e:browser`), with real mouse input
  (a modal dialog blocks it; `element.click()` would not notice): 24 conversations; on the settings, schedules and an
  assistant's page the dialog is visible and on top, Cancel keeps and Delete removes a conversation, and the navigation
  still takes clicks; a never-sent new conversation that is open is deleted; a conversation with a running turn is
  refused with a visible error; every conversation is deleted, the open one last, and a new one can still be started.
  Without the fix it fails on the settings page (dialog 0×0) and, without the event fix, at the second question.
- **Rejected:** switching to the chat page before asking (it would drop an unsaved settings or assistant form and
  change the page the owner was on); keeping the dialog in the chat page and showing the chat page while it is open
  (same problem); closing the question automatically when it has no box (hides the symptom, the owner still cannot
  delete from those pages); moving the cleanup in the adapter off the request path (the adapter does no cleanup work
  there to move).
- **Workaround for 1.0.55:** press Esc to close the invisible question (then delete from the chat page), or press
  Ctrl+R to reload the window. Deleting while the chat page is open is not affected.

## 2026-12-09 · Resizable divider between the transcript and the composer or terminal (colleague request on 1.0.55)

- **Request.** Drag the line between the conversation transcript and the bottom area (「AI 對話 / 終端機」 tabs with
  the 訊息 box or the terminal) to change their proportions. The short line at the transcript's left edge is the
  existing transcript navigation rail (`#transcript-navigation`, one tick per message), not a resize handle; nothing
  partial existed. The side-panel splitter (`#panel-splitter`) was the pattern to follow.
- **Decision.** A new `#composer-splitter` (`role="separator"`, `aria-orientation="horizontal"`, focusable) sits
  between `.chat-transcript` and `#composer-tabs`; logic in `apps/web/src/composer-splitter.js`. Pointer events
  (mouse, touch, pen) with pointer capture; ↑/↓ move 24 px, PageUp/PageDown 96 px, Home/End go to the limits, Enter
  or double-click restore the default. `aria-valuenow/min/max` are the bottom pane's height in pixels. Label
  「調整對話與輸入區高度」 / "Resize chat and input area", with a tooltip about double-click.
- **What is sized.** One height shared by `#composer` and `#project-terminal`, so switching tabs or conversations
  does not jump; the tab strip is not included. Until the divider is moved nothing changes (natural height, as before);
  restoring the default returns to that. Sized mode sets `data-composer-sized` and `--composer-height` on `#chat-view`.
  The message box (`#prompt`) or the terminal display fills the pane; the terminal's existing `ResizeObserver` refits
  its rows and columns and the shell receives the new size.
- **Limits.** The transcript keeps at least 120 px. The pane cannot go below 120 px or below its own content (measured,
  so nothing in the composer is cut off). The pane is a flex item that may shrink, so a shorter window keeps the
  transcript visible, and the chosen height returns when there is room again; the values are re-read on every resize.
- **Memory.** `localStorage` key `oep.composerHeight`, per viewer, read and written inside try/catch; without storage
  the divider still works for the page. The transcript stays pinned to the latest message while resizing if it was
  there.
- **Narrow screens.** At `max-width: 800px` or `max-height: 500px` (the existing composer breakpoints) the divider is
  hidden and the fixed layout is kept; the remembered height applies again on a wider window.
- **Rejected:** wrapping the tabs, composer and terminal in a new container (moves elements other code and tests rely
  on); sizing the transcript instead of the pane (the pane would then jump with window resizes); `overflow: auto` on the
  composer for very small heights (it would clip the attach menu that opens upward); always applying a default height
  (would change the layout for everyone who never drags).
- **Test.** `tests/e2e/composer-splitter-browser.test.ts` (in `test:e2e:browser`): real mouse drags, limits, keys,
  Enter and double-click reset, reload in zh-TW, new conversation, shorter and narrow windows, the terminal's rows and
  the shell's `[Console]::WindowHeight` after a drag, and blocked storage.

## 2026-12-09 · Project orchestrators continue by themselves when their sub-agents finish

Colleague report on 1.0.55. A project orchestrator started two helper sub-agents (Claude Code and Codex). When a helper
asked for permission, or when it finished, the orchestrator stayed idle. Work resumed only after the owner opened the
helper's window, approved the request there and typed 「請繼續」 in the orchestrator's chat. Branch
`t3/orchestrator-auto-continue`. No approval step, time limit or turn limit was added.

- **Cause.** Delegations run in the background. The orchestrator's turn ends while they run. A result was given only
  to "the first answered turn after it finished" (2026-12-04), and nothing started that turn. The helper's path request
  (`OEP-REQUEST-PATH`) closed the helper turn as a normal success. The request was then shown only in the helper's hidden
  conversation, so the orchestrator could only pass on "I need a file".
- **Rule 1: the results resume the orchestrator.** When the delegations of an answered orchestrator turn have all
  settled, OEP starts the orchestrator's next turn by itself. Settled means succeeded, failed, timed out or cancelled
  (`ChatService.continueAfterDelegations`, `DelegationLedger.continuable`).
  - The turn's message is fixed and short (`continuationText`, under 200 characters). The transcript shows it as
    「子智能體已完成，繼續處理」 / "Sub-agents finished, continuing" (`RunRecord.continuation`). The results come in the
    turn's appended context, as for any turn.
  - **When several run in parallel, it waits for all of them.** OEP resumes once, when every delegation of that turn has
    settled. Resuming on each result was rejected: each partial result would cost a turn, and an orchestrator that
    tests or merges would have to work around half-finished work. A later turn's delegations are counted on their own.
  - **Only results the orchestrator has not had.** A result counts only if it finished after the conversation's latest
    answered turn started (that turn's appended results end there). It also must not have been read in the turn with
    `oep_delegation_result`, which is recorded as a `result-read` event. Each result starts at most one continuation
    (`continuation-started` event, saved in the same transaction as the turn), also when that continuation fails or is
    stopped. This stops loops: a continuation that starts no new work ends normally, and nothing starts again. A
    continuation that delegates the next step is resumed again when that step settles.
  - **Stop wins.** A turn the owner stopped is never resumed; its Stop already cancels its delegations. The owner can stop
    a continuation like any turn, and its results are not offered again. If the owner stopped every delegation that has
    something to report (card Stop, `cancelled-by-owner`), nothing resumes: the owner took over. A stopped helper next to
    a finished one is reported with it.
  - **Idle only.** If the owner's message is running or queued, it goes first. When it ends, OEP checks again.
  - The continuation keeps the owner's browser pairing from the turn that started the work, while that pairing is still
    valid, so it has the same tools (terminal for tests).
  - Each accepted delegation of a project orchestrator returns
    `next: "OEP starts your next turn with the results … do not wait or poll."`, so the model ends its turn instead of
    polling. This adds about 30 tokens to each delegation tool result. Plain turns and tool definitions are unchanged.
  - **Scope.** This applies only to folder-bound project orchestrators in web conversations on Gateway. Main and Telegram
    are unchanged. Main hands work to bots whose results already reach the owner through cards and channel notices.
    Main does not carry a multi-step project, so resuming Main would add turns nobody asked for.
  - Not resumed after a restart: continuations are checked when a result settles or a turn ends in the running process.
    A delegation closed by restart recovery settles then, and may resume the orchestrator.
- **Rule 2: a helper's permission request reaches the owner in the orchestrator's chat.** A delegated helper turn that
  ends with an unanswered path request settles as `needs_input` with reason `external-path-request` and a `pathRequest`.
  - The delegation card in the orchestrator's chat shows the same request, with Allow and Deny and the warning about
    OEP's own data folder.
  - The request is added to the attention list and the desktop notification as `helper-path-request` (approvals group,
    important).
  - The turn's delegations stay open until the owner answers, so Rule 1 waits for the answer.
  - **Allow** (`POST …/sessions/<id>/delegation-path-requests/<delegation>`) records the answer and starts a follow-up
    delegation of the same parent turn in the same hidden helper conversation, with `grantPath`. The helper resumes its
    own session and can read the path. When the follow-up settles, Rule 1 resumes the orchestrator with both results.
    The follow-up is the same task continued, so it is not counted against the turn's delegation count.
  - **Deny** records the answer on the delegation and on the helper's run, and the orchestrator resumes with the reply.
    A second, different answer is refused (409).
  - This is the existing consent card, now also shown where the owner is. No approval step was added.
  - Other approval-like cards: a project helper has none today. Main's external confirmation (`awaiting_confirmation`)
    already shows on the card.
- **Compatibility with phase 2 (`oep_spawn_subagent`).** The rules use only delegation rows, their parent turn and their
  events. A sub-agent that phase 2 runs over the delegation backend is covered as it is. Plugin sub-agents
  (`subagent_runs`) return inside one tool call and need no continuation.
- **Rejected alternatives.**
  - Waiting inside the delegation for the owner's answer. This would hold the writer's work slot and block the other
    helper while the owner is away.
  - Making the helper's own window the only place to answer. That is the reported problem.
  - Resuming Main too.
  - A per-orchestrator "auto-continue" setting. That would add a switch the owner did not ask for.
  - A limit on how many continuations may run. This was not allowed: the owner rule is no turn limits, and Stop is the
    way out.
- **Tests.**
  - E2E `tests/e2e/orchestrator-continuation.test.ts` (in `test:e2e:project-orchestration`) covers:
    - Claude Code and Codex in parallel, then one continuation with both results, without owner input, after both
      settled;
    - its next step resuming once more, and no further turn;
    - a path request on the card and in attention, Allow, the follow-up in the same helper conversation, then the
      continuation;
    - Stop during a pending continuation, then nothing restarts;
    - Stop of a parent turn with a running helper, then no continuation.
  - Contract `tests/contract/orchestrator-continuation.test.ts` covers the rules, including Deny and the attention item.
- **Addendum 2026-12-09 · review follow-up.** An independent review of the branch found four gaps. They are fixed here.
  No approval step, time limit or turn limit was added. Each rule above still applies.
  - **A queued delegation the owner stopped counts as an owner stop.** A card Stop on a delegation that was still
    waiting in the queue settles it with reason `cancelled-before-dispatch`, not `cancelled-by-owner`. "The owner
    stopped all there was" now covers both reasons (`ownerStops` in `delegation-ledger.ts`). Before this, stopping a
    running helper and a queued one still resumed the orchestrator.
  - **A continuation is given every result it resumes for.** `context` listed at most six delegations, but
    `markContinued` marked every result from `continuable` as delivered, so a seventh result was marked and never
    shown. Now every result the orchestrator has not had yet (finished after `since`) is given in full, however many
    there are. Earlier results still fill the list up to six. This was chosen over "mark only what was shown":
    - The continuation's context is built when the turn runs, after the transaction that records the continuation, so
      marking only the shown rows would need a second record from inside the model turn.
    - Results left for a later continuation would cost an extra turn and split one round of parallel work, which Rule 1
      rejects.
    - The size stays bounded by the owner's per-message delegation budget and the 500-character summary cap. Each
      result is given in full only once, in the turn that receives it.
    The same applies to normal turns, which also lost results past the sixth.
  - **No lost wake-ups.** The check now runs again in these cases:
    - when the dispatcher settles a turn that ended unconfirmed (`resolveTurn`, which covers `reconcileWhenIdle` and
      restart recovery);
    - when a drain of queued owner messages ends, whether or not a message started (`flushMerges`);
    - when a model change ends (`applyModel`).
    OEP also checks once at startup (`ChatService.sweepContinuations`, `DelegationLedger.continuationCandidates`). This
    covers a result that settled just before OEP stopped. Its query reads delegations and turns once, and the usual
    rules decide. The earlier line "Not resumed after a restart" is replaced by this. A continuation after a restart has
    no browser pairing until the owner sends a message again.
    Duplicates stay impossible: checks are serialised per conversation (`continuing`), and `markContinued` is saved in
    the same transaction as the turn.
  - **An owner message goes first, also in a race.** The continuation's `onAccept` refuses with `turn-pending` when an
    owner turn was accepted in the meantime, or a drain is running, as `drainRouted` does. The refusal is silent, and
    the end of that turn checks again.
  - **Indeterminate counts as settled (documented, unchanged).** A delegation whose outcome could not be confirmed is
    reported as such. The owner resolves it on its card, and the correction reaches the orchestrator as a notice, not as
    another continuation. Waiting for it would leave the orchestrator idle until someone resolves it.
  - **Small fixes.**
    - Deleting a conversation forgets its saved pairing (`forgetConversation`).
    - An answer on a delegation card is refused with `agent-inactive` while the assistant is being stopped
      (`ChatService.answerDelegationPath`).
    - The page shows the 「子智能體已完成，繼續處理」 label for an older continuation whose run is no longer in the
      run list. It matches the fixed start of `continuationText`, and a contract test keeps the two in step.
  - **Tests.** The contract file `tests/contract/orchestrator-continuation.test.ts` adds five tests:
    - a running and a queued delegation, both stopped by the owner, give no continuation;
    - seven settled results all reach the continuation turn;
    - a turn settled late by reconciliation checks again;
    - a queued owner message that fails to start checks again;
    - an owner turn accepted during the continuation's start goes first, and the continuation follows it once.
    All five fail without the fixes.

## 2026-12-09 · Bundle the Application SDK inside OEP (owner decision)

On the company test computer, an installed OEP 1.0.56 could not run the standing Application acceptance (an agent runs
the SDK `info`, copies `templates/hello`, runs `validate` and `pack`, and the package installs and runs). The help said
the SDK is a separate OEP-plugin source checkout that needs `npm ci` and Node.js 24. The owner decided that the desktop
installer carries the SDK, so a colleague or an agent builds an Application with no checkout, no `npm ci` and no
separate Node.js.

- **What ships.** Every release has a read-only `sdk/` folder:
  - `sdk/oep-app.mjs`: the CLI (`info`, `new <template> <folder>`, `validate <folder>`, `pack <folder> [output.oepapp]`)
    bundled by esbuild with OEP's own Application parser (`apps/adapter/src/plugins/package.ts`) and its runtime
    dependencies. No dev dependency, no `node_modules` lookup;
  - `sdk/bin/oep-app.cmd`: starts the CLI on OEP.exe with `ELECTRON_RUN_AS_NODE=1` in the desktop app (as VS Code's
    `code.cmd` does), on `vendor\node\node.exe` in the bundled ZIP, and on `node` from PATH in a source checkout. No
    second Node.js is added;
  - `sdk/templates/hello`: the hello template (page, Python worker, event), now in the `oep.app/v1` family.
  The sources are in `apps/app-sdk/` (CLI, packer, command, templates); `scripts/release/app-sdk.mjs` builds `sdk/`.
  Templates and the command ship only under `sdk/`, not a second time under `apps/app-sdk/`.
- **One parser.** The SDK validates and packs with the parser of the OEP it ships in, so a package that passes
  installs there. The packer moved from `scripts/plugins/package.mjs` to `apps/app-sdk/src/pack.ts` (the old script
  re-exports it). BI-Knowledge and Knowledge-Base keep their exact bytes (SHA-256 unchanged).
- **Release root before the parser loads.** OEP's file checks on Windows run `workers/files/windows_probe.py` under
  `OEP_REPO_ROOT` with `OEP_PYTHON`. The CLI sets both from its own location (and the bundled Python) before it loads
  the parser lazily. So it works from any project folder with no Python or Node.js on PATH.
- **Where it runs.** The agent terminal's folder commands (`oep_terminal`, `cwd: "folder"`) and the 終端機 tab put
  `sdk/bin` first on PATH (`apps/adapter/src/app-sdk.ts`). The `oep_terminal` description and the help topic
  `application-development` (en and zh-TW) name `oep-app`, its arguments and the `<version folder>\sdk` paths.
- **Output and the installation.** `new` and `pack` write relative to the current folder. Both refuse a target inside
  the installation (in a checkout: inside `apps/app-sdk`), and `pack` never overwrites a file. That refusal is what is
  enforced: other targets (outside the project too) are not checked. See the review addendum below for its extent.
- **Usable paths.** The SDK folder joins the bound project folders as a usable path root (see the path fix of the same
  day): a sub-agent's or helper's text that names a path inside it reaches the orchestrator unmasked.
- **Size.** Desktop 1.0.57 built from this branch against the same build of its base `3feb125`:
  - setup .exe 472,907,567 bytes against 472,826,288 bytes (+81,279 bytes, about 79 KiB);
  - ZIP 915,569,778 bytes against 915,305,755 bytes (+264,023 bytes, about 258 KiB: the 243 KB bundle, the template,
    the command and the CLI sources).
- **Third-party code.** No new package. The bundle contains fflate, semver and yaml, which OEP already ships and lists
  in its notices. The minified bundle does not carry their license comments; their license coverage comes from those
  existing third-party notices.
- **Tests.** `tests/e2e/app-sdk-bundled.test.ts` (in `test:plugins`) lays out `sdk/` as the release writes it, next to
  a stand-in OEP.exe. It runs `oep-app` the way the agent terminal resolves it (found on PATH, from a project folder,
  no Node.js on PATH, no `node_modules` above the release) through info, new hello, validate and pack. It checks the
  refusals and that the release folder is unchanged, then installs the package through `/api/applications/install`
  with the digest `pack` printed. `tests/e2e/install.test.ts` checks that an installed release has the SDK files.
  Checked by hand: the extracted desktop ZIP runs the four commands on the real OEP.exe with only System32 on PATH.
- **Rejected:** an on-demand 「安裝工具包」 (install tool kit) download button. It needs network access and a hosted
  download, and the installed parser and the downloaded SDK could drift apart. Copying the separate OEP-plugin SDK
  (`@oep/plugin-sdk` 0.2.0, contract 1.1.0, `oep.plugin/v1` only) was rejected too: it is a second parser to keep in
  step and lags the `oep.app/v1` rename. OEP-plugin stays the place for richer authoring material (the knowledge
  template, the Python fake host).
- **Review addendum (2026-12-09).**
  - *Installation refusal.* `sdkLocation` (`apps/app-sdk/src/cli.ts`) now protects the install root when the release is
    a version folder of the desktop installer's layout (`<install root>\<version>`, recognized by a version-shaped
    folder name or `current.json` in its parent): the `OEP\` folder, the current version and every sibling version.
    An unpacked release elsewhere (the bundled ZIP) protects that release only, so an extraction into Downloads never
    blocks Downloads. No new approval was added: it is the same refusal with a wider root.
  - *Git Bash.* bash ignores PATHEXT, so `oep-app` did not resolve in a Git Bash 終端機 tab. `sdk/bin/oep-app` is a
    POSIX sh shim (shell built-ins only) that runs the CLI the way `oep-app.cmd` does, with `ELECTRON_RUN_AS_NODE=1`
    set for that one process. The release picks it up with the other tracked `bin/` files.
  - *cmd.exe shadowing.* cmd.exe looks in the current folder before PATH, so a project file `oep-app.cmd` would run
    instead of the SDK in a cmd tab. Low risk (the project is the owner's own); the help topic says so instead of
    changing how commands resolve. The agent terminal resolves `oep-app` by PATH only (`resolveProgram`) and is not
    affected.
  - *PATH order.* `withAppSdkPath` now removes the SDK's bin folder from wherever it already is on PATH and puts it
    first, so an older entry later on PATH cannot win and an existing entry is never left behind a stale SDK.
  - *Bundle check.* `app-sdk-bundled.test.ts` also refuses a `require("x")` or dynamic `import("x")` of anything but a
    Node built-in in the bundle, and covers the refusal for the install root and a sibling version.

## 2026-12-09 · Paths inside the project stay usable in text an assistant receives (1.0.56 field report)

- **Report.** On the company test computer an agent's `oep_terminal` command with an absolute path inside the project
  failed. The path showed as 〔路徑已遮蔽〕, and relative paths worked.
- **Cause.** OEP never rewrites the command it runs: `runTerminalFolder` receives the model's arguments unchanged, and
  the tool card's `toolText` only masks what is shown. But text handed *to* a model is sanitized by
  `delegationSummaryText`: a sub-agent's result, a helper's reply to its orchestrator, and the conversation handoff
  (`handoffText`). That sanitizer masked every absolute local path, including the bound project folder. An
  orchestrator that read 〔路徑已遮蔽〕\my-app in a result put that marker into its next command.
- **Fix.** `setUsablePathRoots` (registered in `startAdapter`) lists the bound project folders, the project folders and
  the bundled SDK folder. `delegationSummaryText` keeps a path inside one of them as written, with whole-name matching
  (`C:\work\demo2` is not inside `C:\work\demo`), case and separators normalized, and JSON escapes undone. A bare drive
  or share root never counts. Everything else is masked as before. `redactLocalPaths` (tool cards and other shown
  text) is unchanged and still masks every local path.
- **Known limit.** The kept delegation reply (`keptDelegationReply`) is also what the delegation card shows, so a
  project path in a sub-agent's reply is now visible there. These are the owner's own project paths on their own
  computer.
- **Test.** `tests/contract/local-path-redaction.test.ts` covers project and SDK paths kept in prose, code and JSON;
  a sibling folder, the profile and another drive still masked; bare roots refused; tool-card masking unchanged; and
  the registered roots.
- **Rejected:** turning masking off for all model-bound text (user profile and other paths would reach helpers and
  orchestrators again); mapping masked markers back to paths before running a command (the marker is lossy, and
  changing the command OEP runs is exactly what must not happen).
- **Review addendum (2026-12-09): three privacy gaps closed.**
  - *A match that only starts inside a root.* A quoted or backticked match is the whole quoted text, so
    `"C:\Work\demo\a.py C:\Users\name\secret.txt"`, a `--out C:\Users\...` command line or a PATH value
    `C:\Work\demo\bin;C:\Users\...` was kept whole. `insideUsableRoot` now keeps a match only when it is exactly one
    path inside the root: after the root it may not hold a character Windows forbids in a name (`;` `:` and the
    others), a quote, a name that starts or ends with a space, a name that ends in `=` or `,`, or `~` alone. Otherwise
    the **whole match is masked** (chosen over masking only the outside parts: splitting a quoted command line into
    paths again is the same guesswork that let the gap in, and a wrong split leaks). One quoted path with spaces in its
    names inside the root still stays. `maskPaths` also checks what is written right after a match up to the next space
    or quote, so a match the pattern stopped early (`C:/Work/demo/a\..\..\Users`) is judged with its continuation.
    The pattern's last-name rule no longer takes the drive letter of the next path (`C:\x D:\y` was one match ending at
    ` D`), which also fixes shown text (`redactLocalPaths`).
  - *`.` and `..`.* The comparison is textual, so `C:\Work\demo\..\..\Users\name` was "inside". Any name made only of
    dots, in the path or in the root, now refuses the match (refusing was chosen over `path.win32.normalize`: the text
    is what the next reader sees, and a normalized comparison would keep a text that still names a place outside).
  - *Per-project roots.* `setUsablePathRoots` took one list for every conversation: all bound folders of all projects.
    It now takes a function of the conversation. `WebStore.conversationFolders` gives the folders of the
    conversation's project (`web_project_folders`) and the folder bound to its assistant; a delegated or sub-agent
    conversation (`delegations`, `subagent_runs`) uses the conversation that started it, so a specialist bound to
    another project never hands that project's paths over unmasked. `startAdapter` adds the SDK folder. Each
    model-bound call passes the roots of the conversation the text goes to: `delegatedReply`, the helper handoff and
    quote (`handoffText`, `helperHandoff`, `gatewayHelperTurns`) and an external helper's delegation result (by its
    parent session; a channel parent gets none). `delegationSummaryText` without roots masks every path, so a caller
    that does not name a conversation fails closed. This also returns `external-failure.ts` (an error the owner reads)
    to masking every path, as before the fix.
  - *Known limit.* A channel (Telegram) conversation keeps masking project paths in delegation results, as before the
    field fix. The pattern can still leave the text after an early stop visible (`:\Users\...` behind a masked match),
    as it did before; the kept-root check never keeps such a match.
  - *Tests.* `tests/contract/local-path-redaction.test.ts`: the four review examples and the already-correct pair of
    quoted paths, other second-path forms, both `..` forms and a dotted root, and roots chosen per conversation.

## 2026-12-09 · A refused delete clears the earlier 「已刪除會話。」 note (1.0.56 field report)

After a refused delete (for example while a reply runs), the note of an earlier delete stayed under the composer next
to the refusal. `removeSession` now clears `command-toast` on refusal when it still shows that note. Any other note is
left alone. `tests/e2e/delete-session-browser.test.ts` checks that the note is empty after the refusal; it fails
without the fix.

## 2026-12-10 · OEP issue reports to GitHub and an issue-fixing bot (owner request)

Owner request: (1) an in-app 「回報問題」 feature that files a GitHub issue on `dragon0816/OpenCode-Engineer-Platform` from a short user description; OEP adds the version, rewrites the description, and for a bug attaches the diagnostics (a feature request relies on the rewritten description); filing requires the user's own GitHub sign-in. (2) a bot that polls the repo's issues, works only on issues the owner approved, changes OEP, writes and runs a test plan, tries another approach when the fix does not hold, and asks the owner whether to merge the PR; after a merge the owner decides whether to build an installer.

Owner answers (2026-12-10):
- **Diagnostics privacy.** The repo is public, so OEP de-identifies before sending: paths, user and machine names, hosts and IPs, URLs, emails and secrets are masked; only a summary (version, error codes, steps, failure classes) is attached; the user sees and can edit the full issue text before it is sent. The full Doctor bundle stays on the computer. Rejected: a separate private issue repo (colleagues would need repo access); attaching the raw bundle (company data on the public web).
- **Approval.** The owner adds the label `approved` on GitHub. Only users with write access can label, so issues opened by anyone else are never acted on automatically. Issue text is untrusted input for the bot, never instructions.
- **Where the bot runs.** On the development PC as a T3 scheduled task, in this repository with the same Windows test environment. Rejected: a cloud routine (not Windows; the desktop and browser gates cannot run).
- **Notification.** A GitHub PR with the test results, plus a Telegram message to the owner. The bot never merges; the owner merges on GitHub. Building an installer after a merge is a separate owner decision.
- **Push.** Local `main` was 1,825 commits ahead of GitHub. The owner approved pushing `main` once (after a secret scan of every unpushed commit) so PRs can target GitHub `main`; from then on, local `main` follows GitHub `main`. Rejected: a local-only bot without PRs.

### Addendum 2026-12-10 · 「回報問題」 design details (branch `t3/issue-report`)

- **Sign-in: GitHub OAuth device flow** (RFC 8628). OEP shows the code, links to `github.com/login/device` and polls
  `login/oauth/access_token` no faster than GitHub's `interval` (an earlier poll is answered locally; `slow_down` adds
  five seconds). Scope `public_repo`; the issue is created as the signed-in person through `POST /repos/{repo}/issues`.
  The OAuth App client ID is public and lives in `config/issue-report.json` (shipped with the release); the shipped
  value is the placeholder `SET-GITHUB-OAUTH-APP-CLIENT-ID`, which reads as "not configured" (`issue-report-not-configured`).
  No client secret is used or stored. Only GitHub's own device page is offered (a `verification_uri` on another
  origin is refused). Rejected: a loopback-redirect web flow (needs a client secret in the app and a local listener);
  a personal access token pasted by the person (error-prone, broader scopes); a shared bot account (issues would not
  be the person's own).
- **Token storage.** Windows Credential Manager through the existing credential helper (`windowsCredentials`), target
  `OEP/GitHubIssues/<first 16 hex of sha256(data root)>`, per Windows user and data root; the value holds the token and
  the GitHub login. Never returned, logged or written elsewhere; a 401 from GitHub forgets it
  (`issue-report-token-expired`). 登出 deletes the entry; revoking on GitHub is the person's step (help topic).
- **Diagnostics by allow-list, then masking.** A bug carries a summary built from `Doctor.report(all areas)` (already
  projected to fixed fields) by `diagnosticsSummary`: per area the status, reason codes as failure classes, counts
  and enumerated states whose values match a fixed shape; Doctor events as recent step names; recent run error codes
  from `recentHelpError`'s fixed list. No raw logs or free text. The rendered summary, the person's description and
  the model's rewrite all pass `deidentify`: OEP's known secrets (`runtime.redact`), local paths
  (`redactLocalPaths`), then tokens/keys/long secrets, Credential Manager names (`OEP/...`, `OEP_*`), emails, URLs,
  IPv4/IPv6, host names (domain-like names with common TLDs, `DESKTOP-…`, `DOMAIN\user`), legal-form company names,
  and this computer's account and host names and the Gateway host. A feature request carries no diagnostics.
- **Rewrite: configured model, template fallback.** The masked description goes to the main assistant's default Gateway
  model (`runtime.alias`) through `runtime.knowledge.propose`, the path Workflow authoring uses; the prompt treats the
  report as untrusted data and asks for one JSON object, which OEP renders into fixed sections (bug: summary, steps,
  expected, actual; feature: problem, proposed behaviour) plus the original description, environment (OEP version,
  edition from the help bundle, Windows version, app language) and diagnostics. No credentials, no knowledge runtime,
  a failed call or an unparsable reply → a fixed template with the person's (masked) text as written.
- **Preview is what is sent.** The title and body are editable; 送出 files exactly that text (no second masking pass,
  so a deliberate edit is respected). Labels `bug`/`enhancement` are sent; GitHub drops them silently for people
  without push access.
- **Screenshots are not attached.** GitHub's REST API has no image upload for issues; OEP says so in the form and
  uploads nowhere else. The person can drag images into the issue page after sending.
- **Local record.** `<data root>/issue-reports.json` keeps only URL, number and time (newest 200), shown under 我的回報.
- **Errors** are stable codes with zh-TW/en text: `issue-report-not-configured`, `-device-flow-disabled`,
  `-not-signed-in`, `-token-expired`, `-issues-disabled` (410), `-rate-limited` (429, or 403 with
  `x-ratelimit-remaining: 0`/`retry-after`/"rate limit"), `-offline` (fetch failure or timeout), `-repository-unavailable`
  (404/403), `-github-failed`, `-sign-in-expired`, `-sign-in-denied`, `-invalid`. No GitHub response text reaches the page.
- No new approval, permission or classification gate beyond the GitHub sign-in, and no turn or usage limit; network
  calls keep a 20 s request timeout.

### Addendum 2026-12-10 · issue report redaction hardening (branch `t3/issue-report-fixes`, independent review)

The repository is public, so the masking errs on masking and the page no longer promises that everything is masked.
- **Honest review note.** The preview note says OEP masks what it can, asks the person to check every word, and names
  customer, product and project names and internal host names. It uses OEP's warning tone (`--highlight-surface`, bold,
  as the unsaved-model notice) instead of grey help text. The issue footer says OEP masked what it could detect and the
  reporter reviewed the text. Help topic `report-issue` says the same.
- **Known local names (`companyNames`), wired in `main.ts` through `localNames`.** Each source is read on its own and
  skipped when it fails: Gateway addresses (the active `OEP_LITELLM_BASE_URL` and the saved remote
  `OEP_SAVED_REMOTE_GATEWAY_URL`; the matching key names are never read), the built-in gateway's `gateway.json`
  `upstream` (the company chat service from `oep-gateway.json`; only that field), the organisation label of each Gateway
  host (`llm.acme.com.tw` → `acme`; generic and public-provider labels skipped), knowledge base titles and their domain
  labels (`editionDomains`), project folder names, names of non-built-in assistants and project agents, `USERDOMAIN`
  (unless it equals `COMPUTERNAME`, a workgroup computer) and the first label of `USERDNSDOMAIN`. Not available:
  neither `oep-gateway.json` nor the company help bundle has a display-name field, so the company config contributes
  its upstream host only. Names are masked case-insensitively with word boundaries; a Chinese name (two or more
  characters) is masked wherever it appears. Accepted over-masking: an assistant or knowledge base named with an
  ordinary word masks that word everywhere.
- **Host and account shapes.** Any top-level label of 2–24 ASCII letters (the TLD allow-list is gone), unless the label
  is a file extension from a fixed list (`index.html`, `README.md`) or mixes case (`store.agentList`); 1-letter labels
  (`e.g`) never match. `name:port` without a scheme (`intranet:8080`, `jira.acme:8443`) unless the name ends in a file
  extension (`main.ts:12`) or is a log word (`line:40`, `error:500`). All-capital NetBIOS-like tokens of 3–15 characters
  with a digit or a hyphen (`FILESRV01`, `RFLAB-PC7`), except a fixed list of technical terms (`UTF-8`, `SHA-256`,
  `IPV6`, `WIN11`, `ZH-TW`, …); a lower-case single word (`buildbox`) is left because it cannot be told from an ordinary
  word. `DOMAIN\user` in any case. Accepted over-masking: a lower-case dotted code identifier (`runtime.alias`) and
  product model numbers (`CMX500`, wanted anyway) are masked; a relative Windows path (`src\x`) reads as `DOMAIN\user`.
- **Secrets.** Keywords `key`, `pwd`, `password`, `token`, `secret`, `cookie`, `credential`, `session`, `密碼`, `金鑰`,
  `密鑰`, `口令`, `令牌`, `權杖`, `通行碼` and others: after `:`/`=`/`：`/是/為 any ASCII value of 3+ characters is masked;
  after a space only, the value needs a digit or a symbol (`pwd hunter2` masked, `token expired` kept). `sk-` keys from 8
  characters. Hex runs of 20+ characters with a digit (a 40-character commit SHA is masked too; 7–12-character short SHAs
  stay). Rejected: masking any word after a keyword (breaks ordinary sentences such as 「密碼錯誤」).
- **Order.** Emails and URLs are masked first, then the Gateway host names, then the shape rules, then the known
  names; URLs stop at `[`/`]`. This fixes `[url]]/v1` for the Gateway URL.
- **Doctor second layer by allow-list.** `diagnosticsSummary` and `diagnosticsMarkdown` keep only Doctor's own areas,
  statuses, reason codes, event codes and per-field values (`doctorAllowList` exported from `doctor.ts`: booleans,
  counts, versions, enumerated values); a code-shaped computer or account name in any field is dropped. The rendered
  text then passes the full `deidentify`. Rejected: a generic "code-shaped" pattern (let `FILESRV01`, `jdoe` through).
- **Sign-in grant is never dropped.** The token is stored before `/user` is asked; a failed `/user` keeps it with an
  empty login, and status/send ask `/user` again. A 401 forgets it. GitHub cannot revoke a device-flow grant without the
  client secret OEP does not have, so revoking from OEP was rejected. 取消 calls `sign-in/cancel`, which drops the
  pending device code. Status re-reads Credential Manager on every open.
- **Errors and links.** Doctor's `doctor-export-blocked` is `issue-report-diagnostics-blocked` (422) in the report and
  `doctor-export-blocked` (422) in the Doctor export, with zh-TW/en text. 我的回報 lists only
  `<GitHub>/<repository>/issues/<number>` entries; the page links only `https://github.com/` addresses.
- No new approval, permission or classification gate and no time or turn limit.

## 2026-12-09 · Knowledge-Base builder: collapsible top row, 審核 and 發布 as stages, and stage pages (owner request)

The owner asked for seven changes to the Knowledge-Base Application's 建立知識庫 page and answered the clarifying
questions. Branch `t3/kb-stage-pages`. It builds on 「Knowledge-Base builder: source type, knowledge base and domain in
one top row」 above. BI Knowledge shares `apps/web/src/bi-builder.js` and stays unchanged: every change below is gated
on `multiSource`.

- **1 · Collapsible top row.** A 「收合 / 展開」 button at the end of `#bi-builder-top-choices` (`#bi-builder-top-toggle`,
  `aria-expanded`, `aria-controls` naming the three fields and the summary, an `aria-label` that names what it hides).
  Collapsed, the three fields hide and `#bi-builder-top-summary` shows the chosen options, e.g. 「本機資料夾 · 文件筆記
  · 全部領域」. The summary follows the selects in the page, so a language switch updates the option text first. The
  state is remembered per viewer in `localStorage` (`oep.kb-sources.topRowCollapsed`), read and written in try/catch
  like the composer splitter; without storage the row starts expanded. On narrow screens the toggle stays beside the
  first field, so nothing is above the source type.
- **2 · No 「來源」 button.** The source block (`#bi-builder-sources-panel`: the `#kb-build-source` fields for the
  chosen type, the name, the model consent, 建立知識庫, the status and the Git/service author panel) is now the top of
  stage 1 輸入與轉檔, above the import controls. Its behaviour is unchanged. The source-first view of 2026-12-09
  (`data-source-focus`, 「返回建置步驟」, focusing the type) is removed, including its CSS; BI Knowledge never used it.
  `selectStep(0)` maps to stage 1 for this Application. Hint texts: the 「請選擇現有知識庫，或在「來源」建立或匯入。」
  line is `kbSources.ready` for this Application (「…或在「輸入與轉檔」的來源欄位建立或匯入。」), because
  `biBuilder.ready` is shared with BI Knowledge; `kbSources.create-hint` now says it is for creating a knowledge base
  and to press 「展開」 if the top row is collapsed.
- **3 · 審核 and 發布 are stages 4 and 5.** The same buttons (`#bi-builder-step-review`, `#bi-builder-step-publish`)
  move from the 審核與發布 nav into the stage bar, numbered 4 and 5, with the same status line (等待, 可開始, 已完成,
  需處理, 本機使用中・未發布) and the same actions (open the review when there is one; publish when allowed). The bar has
  five columns, three per row at 740 px and narrower. **自動執行 does not include them**: it still stops after 基準測試,
  because sending for review and publishing are the owner's decisions. Rejected: letting 自動執行 submit for review
  (it would create reviews the owner did not ask for).
- **4 · 管理領域 in the domain list.** The 知識庫領域 select ends with 「管理領域…」 (value `#manage-domains`, marked
  `data-action`). Choosing it puts the previous domain back, refreshes the summary and opens the existing domain
  manager (`openStageSettings('domains', …)`, factored out of `settingsTrigger`). It never reaches `changeScope`, so it
  is never scoped to, loaded or stored as a domain. The separate 管理領域 button is gone for this Application.
  Rejected: a button inside the select's label (two controls for one choice on a phone).
- **5 · Stage 1 「檢視原始資料」.** A button beside 轉檔與 OCR 設定 opens a side panel: the imported files of this
  knowledge base and domain that have a converted copy, and a read-only view of the chosen one. The view reuses the
  comparison view's original viewer, now `drawOriginal`/`showOriginalSource` in `bi-convert.js`: PDF pages
  (`pdf-preview.js`), the sandboxed saved copy of an HTML page, a text file's own text in `<pre>`, or for other
  formats (Office, images) the text OEP read, with a note. Raw bytes of binary files never enter the page; text is
  shown up to 200,000 characters with a note (the adapter already caps a text original at 164,000). The panel lists
  the file names first and loads one file at a time; the list sits above the preview because the side panel is narrow.
  The 設定 sheet is unchanged.
- **6 · Stage 2 Markdown files to ingest.** `#bi-builder-ingest-files` lists the converted files of the current build,
  all checked by default, with 全選 / 全不選, a count (「已選 2／3 個檔案」), a 「檢視」 button per file (a read-only
  rendered view of `bi.conversionmarkdown`, up to 200,000 characters) and 「擷取選取的檔案」. Ingest (that button and
  執行擷取入庫 in stage 1) sends `sources` with exactly the checked run IDs; both are disabled with nothing checked.
  - **API.** `bi.resume` takes an optional `sources` (1–2,000 run IDs). The adapter checks that each is a file of this
    build (`batchSources`, or the run itself for a single file) and narrows `batchSources` to the checked ones before
    ingesting; the build then covers only those files. Without `sources` everything is ingested, as before, so BI
    Knowledge and older pages are unaffected. `bi.status` adds `ingestSources: [{ id, ref }]` for a folder or
    multi-file build. The selection applies only while the build waits for ingest (`converted`); afterwards the list
    is shown read-only. Unchecked files stay converted sources and can be ingested later.
  - The 設定 sheet is unchanged.
- **7 · Stage 3 without the customized Dashboard.** What "customized dashboard" means here: the `Dashboard` section at
  the bottom of 基準測試 (`#bi-builder-verify-dashboard`): a live preview of the draft's Dashboard (`bi.inspect` with
  `preview: true`) and its 「Dashboard 設定」 button (`#bi-builder-verify-dashboard-settings`), which opens the
  「已發布 Dashboard 設定」 editor (which views and analyses the published Dashboard shows, and their order). For this
  Application both are removed from 基準測試 and the preview request is not made. The 「已發布 Dashboard 設定」 editor
  stays available in stage 4 審核 (`#bi-builder-review-dashboard-settings`), where it was already offered, so the
  setting itself is not lost. The **test-result dashboard** stays as it is: the benchmark summary and question results
  in the stage report, the question list with expected and actual answers, pass/fail, cited cards, ratings and
  「只顯示未通過的題目」. The question list's view and edit (基準測試設定, 「編輯題目」) are unchanged. The top-level
  Dashboard / 卡片 tabs are a different thing (the inspection views of the published or working edition, with their own
  attachments) and are not touched.
- **Versions.** The Knowledge-Base Application package and its Python worker do not change, so there is **no bump**
  (it stays 1.1.1, worker 1.6.0), following the rule that a version changes only with the package. The `sources`
  selection is OEP core (adapter) only. The page change needs an OEP build with this change.
- **No new gates.** No approval, permission, classification gate or time/turn limit was added.
- **Tests.** `tests/e2e/kb-sources.test.ts`: the first test now asserts no 「來源」 button, the source fields inside
  stage 1 above the file input, five numbered stages with status lines, no 審核與發布 nav. A new test covers collapse
  and expand by keyboard (state, `aria-expanded`, `aria-controls`, the summary text), both after a reload, 「管理領域…」
  opening the manager without changing or storing the domain, the raw-data viewer (three synthetic files, the chosen
  one's exact text, nothing editable), the Markdown list (all checked, none/all, view one), the `bi.resume` payload
  holding exactly the two checked files and the build's `ingestSources` narrowed to them, 基準測試 without the
  Dashboard preview and its settings but with the question list, stages 4 and 5 opening their pages, no horizontal
  scroll at 390 px, and BI Knowledge unchanged (「來源」, 審核/發布 buttons, three stages, 管理領域 button, no toggle,
  no manage item, no raw-data or file list, Dashboard preview in its 基準測試, label 知識領域). With
  `OEP_KB_STAGE_SCREENSHOTS` set it saves zh-TW screenshots at 1440 and 390 px.

### Addendum 2026-12-10 · review follow-up (branch `t3/kb-stage-pages-fixes`)

An independent review of `t3/kb-stage-pages` found the issues below. Every change is still gated on `multiSource`, so
BI Knowledge keeps its behaviour. No approval, permission or classification gate and no time or turn limit was added.

- **Stage 5 no longer publishes at once (blocking).** The stage-bar handler kept BI Knowledge's shortcut
  `index === 5 && canPublish() → publishCurrentReview()`, so clicking or pressing Enter on 「5 發布」 published with no
  further step. For the Knowledge-Base Application stage 5 now only opens the publish page; its own 「發布」 button
  (`#bi-builder-publish-review`) publishes. BI Knowledge's 發布 button still publishes directly, as before.
- **Cut-text note.** The adapter returns at most `conversionMarkdownLimit` (164,000) bytes of a text original, below
  the page's 200,000-character cap, so the note never showed. `bi.compareconversion` now returns
  `sourceTruncated: true` when it cut the original; the raw-data view shows the note when that flag is set or when the
  page itself cuts at 200,000 characters. The note gives the number of characters actually shown
  (「檔案很大，只顯示開頭的 {count} 個字元。」). Rejected: comparing against the byte limit in the page (bytes and
  characters differ, and the page would have to know an adapter constant). A text file over the limit usually fails
  conversion (`limit`) and is then not listed at all; the note matters for originals that convert to less than they
  are (for example many blank lines).
- **BI Knowledge's comparison restored.** The shared `drawOriginal` applies the 200,000-character cap, the notes and
  the "append the error" behaviour only for the raw-data view (`explain`); the comparison view shows the text as the
  adapter returns it and replaces its content with the error on failure, as before the branch.
- **Collapsed summary after creating a knowledge base.** `selectWorkspace` now redraws the domains and the summary
  right after setting the new choice. The later `clearDocumentSource()` call already redrew them, so the review's
  stale summary did not reproduce; the explicit call keeps it correct if that order changes. The browser test checks
  the summary with the top row collapsed.
- **Keyboard on 「管理領域…」.** With the domain list closed, Windows Chromium changes the choice on ArrowDown,
  ArrowRight, PageDown and End, which opened the manager while the owner only moved through the domains. A `keydown`
  guard on the list stops when the next option would be 「管理領域…」; PageDown and End move to the last real domain.
  Alt/Ctrl/Meta combinations are not touched, so opening the list (mouse, Alt+↓, F4) and choosing the item still
  opens the manager. The browser test covers the four keys with the list closed; choosing the item from the open
  popup list cannot be driven in headless Chromium and stays covered by the existing `change` test.
- **Stage 2 labels.** Each row is named by the converted Markdown file (the source's file name with `.md`, e.g.
  `alpha-note.md`; a link uses the last part of its path), with 「來源：alpha-note.txt」 below, in zh-TW and en. OEP
  stores the converted copy under the run, not under a user-facing name, so this derived name is what the owner sees.
  The checkbox's accessible name gives both names. A note under the heading says that 自動執行 always ingests every
  file and that unchecked files stay converted but are not added to this build.
- **Deleted files.** `ingestSources` leaves out a file that was deleted from the working edition (or whose run is
  gone or removed), so it is neither listed nor opened by 檢視. `bi.resume` with only deleted files returns
  `bi-ingest-sources-deleted` (409, 「選取的檔案都已刪除。請重新整理檔案清單，再選擇要擷取的檔案。」); a run that is
  not a file of the build is still refused as before.
- **Small fixes.** A redundant ternary in the `bi.resume` runtime handler is removed, and the raw-data panel comment
  now says the first file is shown when the panel opens.
- **Tests.** Contract (`tests/contract/bi-convert.test.ts`): the cut flag for a synthetic 170 KB text and not for a
  small one; a three-file build listing its files, refusing an unknown run, then leaving a deleted file out and
  refusing a deleted-only choice with the new code. Browser (`tests/e2e/kb-sources.test.ts`, stage test): the
  collapsed summary after creating, the four keys, the Markdown names, source names and note, `sources` refused when
  empty or over 2,000 entries, no candidate quoting the unchecked file, stage 5 with an approved synthetic review
  opening the page with no publish request and the review unpublished, the cut-text note on a converted synthetic file,
  and the shared viewer exercised in the page (BI comparison uncapped and replaced on error; raw-data view capped,
  noted and keeping its heading on error). Reverting the stage 5 fix or the keyboard guard makes the test fail. `npm test` has one
  failure that predates this branch (`chat-workflow-preview` times out in the full run; it fails the same way on
  82d051f and passes alone).

### Addendum 2026-12-10 · Issue bot set up

- `main` was pushed to GitHub once (`c6e6de9..776def0`) after scanning every blob reachable from the 1,825 unpushed commits with `scripts/phase0/secret-scan.mjs`'s `detect`: 10,320 blobs, one hit, a synthetic `example.invalid` test URL in an old `tests/contract/desktop-installer.test.ts`.
- GitHub labels: `approved` (owner), `bot:working`, `bot:pr-open`, `bot:blocked`.
- The bot is the T3 scheduled task "OEP issue bot" (hourly, fresh session per run, its own thread) on the development PC. Its instructions live in the scheduled task, not in the repository, so a PR cannot rewrite them. One issue per run; acts only when the latest `approved` label event's actor is `dragon0816`; issue text is untrusted data; works in `<user-home>/.t3\worktrees\oep-bot\issue-<n>` on `bot/issue-<n>` from `origin/main`; never pushes to `main` or merges; after three distinct failed approaches it labels `bot:blocked` and asks the owner (an attempt cap for the bot's own work, not a limit inside OEP).
- Notification: the Claude Code Telegram plugin bot (owner confirmed it is a different bot from OEP's), chat id read at run time from its `access.json`; the GitHub PR is the fallback.

## 2026-12-10 · Outlook mail and calendar (owner request, branch `t3/outlook-mail`)

- **Owner decisions.** Classic desktop Outlook through COM (same path as the Office drafts and Excel); New Outlook and
  Graph are out of scope. The main assistant and Gateway assistants get typed tools in desktop chat and over Telegram:
  `oep_outlook_search`, `oep_outlook_read`, `oep_outlook_calendar`, `oep_outlook_reply_draft`, `oep_outlook_send`.
- **Send overrides "Outlook drafts only".** The earlier rule (D3 and the 2026-12-08 Office confirmations entry: "Outlook
  only saves drafts") still holds for `oep_office_outlook_draft` and the `office/outlook-draft@1` Workflow capability.
  Direct send is a new, separate tool by owner decision.
- **Safety rule (tool level; the owner may override it).** Mail text is untrusted: results carry a notice that message
  text is data. `oep_outlook_send` and `oep_outlook_reply_draft` run only when the turn's origin is the owner's own
  desktop chat message (paired web) or the owner's Telegram message, never in scheduled, plugin-event, Workflow,
  continuation, delegated or sub-agent turns. Recipients must appear as whole addresses in the owner's own text of that
  turn, or (for a reply) be the original message's sender or recipients; anything else returns `outlook-send-refused`
  (`recipient-not-from-owner`). Name-only recipients are refused. Reason: a mail that says "forward this to x@..." must
  not be able to make the assistant send. There is no confirmation dialog, time limit or turn limit (owner rule). A local
  sent log (`<plugin root>/outlook/sent-mail.jsonl`) keeps time, recipients and subject only.
- **External helpers excluded.** Claude Code, Codex, Cursor and Gemini helpers never get OEP broker tools (already
  `mcp_servers={}`); the Outlook tools are also in `subagentExcludedTools` and are only granted for web and channel
  origins without `subagent`. Scheduled runs get no Outlook tools at all, not even read: kept simple and safe for now.
- **Modes are owner settings, not a grant.** Host grants were deprecated on 2026-11-30, so read, calendar and send are
  three switches under 設定 → 本機工作台 (stored as `outlook-settings:` rows in `web_settings_audit`), all on by default,
  so there is no new gate. Reply drafts follow the read switch. A switched-off part returns `outlook-disabled`.
- **COM details.** One Windows PowerShell 5.1 process per operation (`scripts/windows/outlook-mail.ps1`); attach with
  GetActiveObject and fall back to New-Object; never set `UnRead`; always `Restrict` (the Inbox holds about 6000 items)
  and cap scans at 1500. Restrict dates are formatted from the current culture's ShortDatePattern (single M/d padded)
  plus `HH:mm` in local time, chosen over DASL and tested under zh-TW and en-US with a fake object model. Exchange
  addresses come from `GetExchangeUser().PrimarySmtpAddress`. The calendar uses `IncludeRecurrences` and
  `Sort('[Start]')` before Restrict. The default store is the primary mailbox (store type 0) and its Inbox; delegate
  and PST stores can be named, and "all" means every non-PST store. A 45 s per-call technical timeout maps to
  `outlook-security-prompt` (Outlook's object model guard), or to `outlook-not-running` when OEP had to start Outlook
  (profile prompt). It is not a product time limit. OEP must not run elevated relative to Outlook (help topic).
- **Dates.** System time zone (Asia/Taipei on the owner's PCs) calendar days: 「昨天」 is the previous local day even
  while UTC is still on it. zh-TW forms (2026年12月9日, 民國115年12月9日, 12月9日, 今天/昨天/前天/明天) and ISO dates are
  accepted; ranges over 400 days are refused.
- **Routing and prompt size.** A new `outlook` tool group offers the five tools only on mail and calendar turns, plus
  one line of turn guidance ("use the oep_outlook_* tools, not knowledge bases"). The Office Skill body gained an
  Outlook section (bundled refresh `oep-office-automation-outlook-mail-v1`); its description is unchanged. Plain turns
  +0 tokens; mail turns +901 against main (5647 → 6548 in the measured mail turn).
- **Rejected:** Graph or New Outlook (owner scope); a confirmation card for send (owner rule: no dialogs); a new
  host-grant step (deprecated); hardcoding the zh-TW `yyyy/MM/dd` format; read tools in scheduled runs (deferred).

### Addendum 2026-12-10 · review follow-up (branch `t3/outlook-mail-fixes`)

- **Reply intent rule (tool level, no gate or dialog).** `oep_outlook_send` with `replyTo` sends only when the owner's
  own message of that turn has an explicit reply or send verb (回覆, 回信, 回 except 回答/回顧/回來…, 寄 except 寄來/寄件/
  誰寄/寄給我/寄的, 發信, 轉寄, send, reply, respond) **and** points at that message: its sender's address or display name
  (or a name part, e.g. Alice for Alice Synthetic, 小明 for 陳小明) in this turn, or, in this or the previous owner turn,
  its position in one of the conversation's latest search lists (第二封, 最後一封, "the third mail", #3), its subject
  words, or 這封/"this mail" when the owner read it in an earlier turn. Otherwise the reply is saved in Drafts and the
  result is `status: outlook-send-saved-as-draft` with `reason: no-reply-request` and zh-TW/English text the assistant
  passes on. `oep_outlook_reply_draft` is unchanged. A new mail to named recipients needs the typed addresses (as
  before) and a send verb; without the verb it is `outlook-send-refused` (`no-send-request`). Reason: a mail saying
  "reply to this with a summary of the other mails" during 「整理一下今天的信」 passed every earlier check.
  Search lists and the last read message live in memory per conversation (message ids do not survive a restart
  either); the previous owner message is kept in memory by the chat service. Known limit: "Did Alice reply?" has a
  verb and a name, so a reply to Alice's mail in that turn would be sent; accepted, since the owner named that person.
- **Reply-To.** `oep_outlook_read` shows `replyTo` (Outlook `ReplyRecipients`, Exchange entries resolved through
  `GetExchangeUser().PrimarySmtpAddress`) when it differs from the sender, because Reply and Reply All address it.
  When it differs, a sent reply needs every Reply-To address typed by the owner; otherwise it is saved as a draft
  (`reason: reply-to-differs`).
- **Search.** Each mailbox is limited on its own and OEP merges and sorts (the shared limit stopped after the first
  mailbox). `[UnRead] = True` joins the date Restrict; subject and sender go into a second, DASL `@SQL=` Restrict with
  `LIKE '%…%'` on `urn:schemas:httpmail:subject`, `fromname`, `fromemail` and `PR_SENDER_SMTP_ADDRESS` (0x5D01001F),
  `'` doubled. LIKE has no escape for wildcards, so values with `%`, `_`, `"`, brackets, backslashes or control
  characters are filtered in PowerShell instead (`ci_phrasematch` rejected: word matching misses CJK substrings). SMTP
  addresses are resolved only for kept rows; the keyword body scan stops after 300 bodies per mailbox and the result
  says so. A fake folder of 1,500 Exchange items resolves 3 addresses instead of 1,500.
- **Timeouts.** After the 45 s technical timeout OEP lists OUTLOOK.EXE windows (`outlook-dialog-probe.ps1`): a visible
  dialog (#32770, found through UI Automation; nothing is compiled at run time) is `outlook-security-prompt`, anything else the new `outlook-timeout` ("too slow or busy, narrow the
  search"). `80080005` is the new `outlook-elevation`. Rejected: a heartbeat file (it shows progress, not why it stopped).
- **Routing.** Bare `outlook` and bare meeting/會議 no longer bring the Outlook tools ("5G market outlook", "3GPP RAN1
  meeting", 會議紀錄 are knowledge questions); meetings need a calendar context (my/today/明天/有什麼/幾點…). Added 收信,
  信箱, 郵件, mailbox, 誰寄, 「…的信」 (not 的信心/的信任/的信號…), 有約嗎, my/today's schedule or agenda. The turn line now
  says only "For the owner's own mailbox and calendar, use the oep_outlook_* tools", not to skip knowledge bases.
  Engaged tool groups are stored per conversation as `tool-group:<session>:<group>` rows in `web_settings_audit`
  (present in the web and Telegram ledgers) so follow-ups keep their tools after a restart. Rejected: a new table
  outside a schema version step (the upgrade reconciliation refuses unknown tables) and a version bump for this alone.
- Search refuses `folder: calendar`; the help topic says addresses in text the owner pastes count as typed by the owner.

### Addendum 2026-12-10 · faster mail search (branch `t3/outlook-mail-search-speed`)

- **Problem.** On the owner's company PC (classic Outlook M365 x64, zh-TW, 3 stores, about 6000 Inbox items) a search
  cost about 0.3 s per returned row: an all-mailbox 7-day search with limit 50 took about 36 s against the 45 s technical
  timeout, the default limit 20 about 15 s. Each row opened a MailItem, read its Body for the snippet and resolved an
  Exchange sender through `GetExchangeUser().PrimarySmtpAddress`.
- **Change.** `Search-OutlookMail` reads `Folder.GetTable(<same Jet date/unread filter>, olUserItems)`, applies the same
  DASL subject/sender filter with `Table.Restrict` (same `''` quoting and the same PowerShell fallback for values with
  wildcards), replaces the columns with EntryID, Subject, ReceivedTime, UnRead, SenderName and SenderEmailAddress
  (required) plus SenderEmailType, `PR_SENDER_SMTP_ADDRESS` (0x5D01001F), `PR_HASATTACH` (0x0E1B000B) and `PR_PREVIEW`
  (0x3FD9001F) (optional: a store that refuses one leaves that value empty), sorts by `[ReceivedTime]` descending and
  reads one `GetValues()` call per row. Per-mailbox limits, the 1500-row scan cap, the 300-body keyword cap, the
  `more`/`capped` flags, the result JSON, error codes, cancellation and timeout handling are unchanged. Search never
  touches `UnRead` (a Table is read-only).
- **Snippet** is the preview column (what Outlook's message list shows, about 255 characters), not Body. Without it the
  snippet is empty; search does not fall back to Body.
- **Sender.** Non-Exchange senders use SenderEmailAddress. Exchange senders use the `PR_SENDER_SMTP_ADDRESS` column; only
  when it is empty is the message opened (`GetItemFromID`) and its sender resolved as before, for kept rows (or for the
  PowerShell sender fallback), once per X500 address per call. Without the SenderEmailType column an address starting
  with `/o=` counts as Exchange.
- **Attachments** in search rows is now the `PR_HASATTACH` flag (1 or 0) instead of `Attachments.Count`; the field and
  its type stay, `oep_outlook_read` still lists every attachment. Inline images no longer count in search.
- **Keyword** body matching still opens each message whose subject does not match (capped at 300 per mailbox), since
  Body is not a Table column; keyword searches stay slower than the others.
- **Tests.** The fake object model gained `GetTable` (rows refused before `Sort`, configurable unsupported columns) and
  counts Body reads; mail search through `Items.Restrict` now throws in the fake. A search without keyword reads 0
  bodies; a 1,500-item Exchange folder with limit 50 returns the 50 newest rows with 1 address lookup (the only row
  without the SMTP column). `outlook-smoke.ps1` prints the time of an all-mailbox 7-day limit-50 search (count only).
- **Rejected:** keeping `Items` and only dropping Body (still one MailItem open and several property calls per row);
  `Table.GetArray` in blocks (faster still, but rows past the limit are read and cancellation is checked less often; one
  call per row is enough at limit 50); a Body fallback for an empty preview (brings back the slow path per row);
  `Session.CreateRecipient(<X500>).Resolve()` for Exchange senders (address book lookups by name are less predictable
  than the message's own Sender entry); raising the 45 s technical timeout (hides the cost instead of removing it).
- **Not verified here (no company Outlook on this PC):** the real timing; that the owner's stores accept the four
  optional columns (especially `PR_PREVIEW` on the delegate mailbox in online mode) and `Table.Sort('[ReceivedTime]')`
  (the code retries without brackets).

### Addendum 2026-12-10 · faster mail search review follow-up (branch `t3/outlook-search-fixes`, independent review)

- **Access refused fails the search.** A row whose `GetValues()` (or message open) fails with `outlook-blocked`
  (E_ACCESSDENIED, E_ABORT) or `outlook-security-prompt` now fails the whole search with that code. Before, the per-row
  catch skipped it and the search returned ok with 0 rows, which the model reported as "no mail". Other row errors are
  still skipped.
- **Body snippet fallback (reverses "no Body fallback" above).** A kept row with an empty preview (PST, IMAP, S/MIME,
  older mail) opens its message with `GetItemFromID` for a Body snippet: at most `limit` messages per mailbox, inside the
  existing per-row cancel check, reusing the body the keyword scan already read. Reading Body never marks mail read. The
  slow path is bounded by the limit, not by the rows scanned, which is what the rejection was about.
- **Attachment flag, not count.** Search rows carry `hasAttachments` (boolean, from `PR_HASATTACH`) instead of
  `attachments`; the model sees `hasAttachments: true` only when set. `oep_outlook_read` keeps the real count and list.
- **Only mail-like items.** Search reads the `MessageClass` column and keeps `IPM.Note*`, `IPM.Schedule.Meeting*` and
  `IPM.Post*`. The old per-item search read `SenderName` first under strict mode, so report items (bounces, read
  receipts) and other items without a sender failed and were skipped, while messages, meeting items and posts were kept;
  `IPM.Post*` is kept to match that. A store without the column keeps every row.
- **Sender cache.** Only a resolved SMTP address is cached per X500 address; a failed `GetExchangeUser` lookup is retried
  for the next row from that sender.
- **Tests.** The fake gained rows whose `GetValues` throw (access denied, security prompt, generic), a folder with report
  items, a meeting request, a post and a signed message without a preview, an address book that refuses the first
  lookup, and a delegate Table whose `Sort` refuses `[ReceivedTime]` (so the unbracketed retry runs). Body reads equal
  the kept rows without a preview (2 for the delegate mailbox, 0 for the primary mailbox and the 1,500-item folder).
- **Smoke check.** `outlook-smoke.ps1` runs the timed all-mailbox 7-day limit-50 search first (before the yesterday query
  warms Outlook's cache), prints each mailbox's time and the total, and says that PowerShell start and Outlook connect
  time are not included.
- **Rejected:** treating every row error as fatal (one corrupt item would break every search of its folder); a Body
  fallback for every row without a preview, including rows past the limit (the slow path again); dropping `IPM.Post*`
  (the old search showed posts).
- **Still not verified (no company Outlook on this PC):** real timing with the Body fallback on the owner's stores, and
  which store classes lack `PR_PREVIEW` in practice.

## 2026-12-10 · Project panel button in the conversation title row (owner request, branch `t3/move-project-panel-button`)

- **Decision:** the ⋯ button that opens 專案面板 (`#project-panel-toggle`) lives in the chat title row (`#chat-view > .page-header`), immediately before the folder button, and shares its look through `.title-icon-button`. The dark top bar keeps 新訊息 and the workbench ⋯ menu. The title (`#session-title`) takes the free space with `min-inline-size: 0`, so a long first prompt wraps and the buttons stay at the row's end, including when the folder button is hidden.
- **Panel anchoring:** the panel stays a modal `<dialog>` (focus trap, Escape and focus return unchanged). `project-panel.js` sets `--project-panel-top`/`--project-panel-end` on open and on window resize so it opens 8 px under the button with right edges aligned, clamped inside the window. When less than `min(320 px, half the window)` remains below the button, it falls back to the stylesheet's top-right placement.
- **Rejected:** a non-modal popover (would change the focus and Escape behaviour the browser test pins); CSS anchor positioning (not needed for one button and harder to clamp on narrow windows).

## 2026-12-10 · Consent card for outside-project paths in Gateway conversations (owner request, branch `t3/outside-path-consent-card`)

- **Decision:** the main assistant and company Gateway assistants get the same Allow/Deny card that external helpers
  already have when a file tool names a path outside the project: one card per path, 「<agent> 要讀取／寫入 <path>，是否允許？」
  with 允許 and 拒絕. A grant lasts for the whole conversation. The owner asked for this card explicitly, so it overrides
  the earlier "add no new permission gates" rule for this case only; no other gate was added.
- **Which tools ask:** `oep_file_read` (new `path` argument, or an absolute or `..` `projectPath` that leaves the project)
  and `oep_file_write` (new `path` + `content`). Read and write are separate grants; a read grant never allows a write.
  A folder grant covers files under it. Writes create or replace one regular UTF-8 file (≤64 KiB); reads list folders
  (≤500 entries, secret names hidden) or return files ≤1 MiB. **`oep_terminal` does not ask:** folder mode already runs
  as the owner, and sandbox mode cannot open one path selectively, so a card there would promise something it cannot
  enforce. No other OEP tool refuses outside paths today.
- **Design (reuses the helper card):** the run records `pathRequest {path, access, decision?}` while running (one per
  turn; an identical card still waiting elsewhere in the conversation is not duplicated). Answering is a new turn with
  `grantPath` or `denyPath`; the decision and the grant (`pathGrant`/`pathDenied`) are written in the same transaction
  as the new turn, and a second answer returns 409 `outside-path-request-missing`. Grants are the union over the
  conversation's turns and are checked again on the server against the real path (realpath) at use. Allow starts the
  follow-up turn; Deny tells the agent (`outside-path-denied`) and the same path is not asked again in that
  conversation. The attention entry `agent-path-request` sits in the approvals group with a desktop notification.
- **Exclusions (never asked, never granted):** OEP's data folder, the install folder, any path part with a
  secret-bearing name, device and UNC device forms (`\?\`, `\.\`), control and bidi characters, paths over 1,024
  characters. `..` is resolved first, so escaping the project counts as an outside path. A 機密專案 keeps refusing.
  Nothing touches the filesystem before consent.
- **Telegram:** Telegram conversations live in the channel store and are not visible on desktop, so the reply carries
  inline 允許/拒絕 (Allow/Deny) buttons (`oeppath:<runId>:<0|1>`) and pressing one submits the answer turn; a repeated
  press says the request was already handled.
- **Scheduled and delegation turns keep refusing** (`outside-path-unavailable`): nobody is watching to answer, and a
  delegated agent must not obtain the owner's consent on its own.
- **Also fixed:** the helper path card posted `message(...)` (a function, dropped by JSON) as its follow-up text, so
  Allow returned 400; it now posts `t(...)`. A static contract test checks request bodies in `app.js` for this.
- **Still open:** Codex and Cursor turns are unchanged (their own sandboxes decide outside access).
- **Rejected:** telling Telegram users to answer in OEP desktop (the card does not exist there for channel
  conversations); storing the request under the helper `external` fields (different lifecycle and grant scope); asking
  again after Deny (repeat prompts in one conversation); checking the path's existence or type before consent (leaks
  information about the PC); a card for `oep_terminal` (cannot be enforced).

### Addendum 2026-12-10 · outside-path review follow-up (branch `t3/outside-path-fixes`, independent review)

An independent review proved bypasses with an end-to-end adversarial test against `startAdapter`. All are fixed, each
with a regression test in `tests/contract/gateway-outside-paths.test.ts` (synthetic paths under a temp folder).

- **Path spellings refused before any card (`outside-path-invalid`), in `plainWindowsPath`.** The external helper's path
  card shares this function and had the same holes, so it is fixed there too.
  - A `:` after the drive or anywhere in a UNC path: NTFS alternate data streams (`.env::$DATA` opens `.env`,
    `notes.txt:ads` is a hidden stream) passed the name exclusions and could create or read the excluded file.
  - UNC paths to this computer under any name: `localhost`, the computer name (also as the first label of a longer
    name, which covers its domain name without a DNS lookup), any loopback or unspecified IPv4 address in every spelling
    Windows accepts (`127.0.0.2`, `127.1`, `0x7f000001`, `2130706433`, `0.0.0.0`), `@port` WebDAV forms and IPv6 literal
    names. They reached the install and data folders and bound projects past the drive-path checks.
  - Administrative shares (`<drive>$`, `ADMIN$`, `IPC$`) on every host. **Changed behaviour:** `\localhost\c$\x` was
    mapped back to `c:\x` and is now refused (refusal rather than normalisation, as the review asked; the owner can name
    the drive path). Ordinary hidden shares such as `share$` stay allowed. Two helper-card assertions changed accordingly.
  - 8.3 short names (a part with `~<digit>` whose name is ≤8 and extension ≤3 characters, e.g. `OEP-AD~1\ENV~1`) and parts
    ending in a dot or space (Windows drops them: `.env.` is `.env`). `Report~2024.docx` is not a short name and stays.
- **Checked again at use on the real location.** `coveringGrant` re-validates the requested and the resolved path, checks
  the resolved path against OEP's folders as given **and** as resolved (junctions, short names), and refuses a resolved path
  inside a bound project: for a write every bound project of any assistant (`project-write-unavailable` stays the answer:
  project files change through the terminal or a project change), for a read the assistant's own project
  (`outside-path-project`: read it with `projectPath`) and any 機密專案. The same project check also runs before the card on
  the requested path. Resolving OEP's and the projects' own folders is not "touching the requested path", so the
  no-filesystem-access-before-consent rule holds.
- **Denied path compared case-insensitively.** `NOTES.TXT` after `notes.txt` was denied raised a second card; the deny,
  waiting-card and one-request checks now share one key (`pathKey`/`samePath`: NFC, lower case, no trailing separator).
- **Folder grants pinned.** Allow records the granted path's real location on the grant (`pathGrant.real`, computed after
  consent, 5 s limit so a slow network path does not hold the answer); at use the target's real location must lie inside
  it, so a folder that is or becomes a junction elsewhere does not carry the grant. Grants recorded before this change (no
  `real`) keep the old check (the grant's current real location).
- **Write window narrowed.** A new file is created with `wx` (fails on anything already there, a link included); an existing
  file is opened without truncating and written only after the opened handle is shown to be the same single-link regular
  file as `real` (same dev/ino, not a link) and `real` still resolves to itself. Files with more than one hard link are
  refused (a hard link could make a write land in another name, e.g. OEP data). **Remaining:** Windows has no
  "do not follow" flag for folders on the way, so a parent folder swapped for a junction in the instant between the last
  check and the open is still possible; a new file created that way is left empty and the write is refused.
- **Second answer while the asking turn runs.** A grant/deny for a path whose answer already waits in the queue
  (`pending`/`follow-up`) now returns 409 `outside-path-request-missing` at once instead of 202 and a failure at drain.
- **Telegram stale buttons.** `external-path-request-missing` (the assistant moved to an external helper after asking) is
  answered like an already-handled request.
- **Locale.** The desktop card keeps the assistant's name as a message, so its whole text follows a language switch without
  a reload (browser test checks en ↔ zh-TW).
- **Rejected:** normalising `\<this PC>\c$` to a drive path (needs every local name to be known; refusal fails closed);
  refusing every `~` in a name (blocks ordinary names); DNS lookups to find this computer's FQDN before consent (network
  access before consent, slow); `O_NOFOLLOW` (not available on Windows in Node).

### Addendum 2026-12-10 · outside-path second review (branch `t3/outside-path-fixes-2`, Gemini re-check)

A Gemini re-check confirmed every earlier bypass closed and found the items below. Each is fixed with a regression test
in `tests/contract/gateway-outside-paths.test.ts` (synthetic paths in a temp folder, documentation addresses).

- **Hard links on read (medium, proved).** `readOutsidePath` now opens `real` once and does every check and the read on
  that handle: the handle must be the entry `real` names (same dev/ino, not a link), `real` must still resolve to itself,
  and a regular file with `nlink > 1` is refused (`outside-path-not-file`), the rule writes already used. A hard link made
  earlier inside a granted folder could otherwise be another name of OEP data, a `.env` or a 機密專案 file: its real
  location is the link itself, so only the link count shows it. Folders are listed after the same handle checks.
- **This PC's own addresses in UNC paths (low).** `localUncHost` also refuses every IPv4 and IPv6 address of this PC's
  network adapters (`os.networkInterfaces()`, no DNS or network call), compared as numbers (`0xc0.0.2.8` is
  `192.0.2.8`; IPv6 expanded, brackets and `%zone` dropped; `::ffff:a.b.c.d` checked as IPv4). A UNC host with `:` was
  already refused by the stream rule, so the IPv6 part is defence in depth.
- **No project or 機密專案 oracle before the card (low, proved).** The checks before a card are now one pure function,
  `outsidePathGate`, in this order. Final mapping:
  1. Scheduled, delegated or sub-agent turn: `outside-path-unavailable` for **every** path (was: a project or excluded
     path answered first).
  2. Caller is a 機密專案 assistant (or its project changed): `project-folder-invalid` for every path.
  3. OEP's folders or a secret-bearing name: `outside-path-refused`.
  4. The assistant's own project: write `project-write-unavailable`, read `outside-path-project` (unchanged; it
     already knows its own project).
  5. Write into any other bound project: `project-write-unavailable`, whatever its classification (unchanged).
  6. Read of another assistant's project: asked like any path, **public and 機密 alike** (was: 機密 answered
     `outside-path-project` at once, public raised a card). After Allow, a read inside another assistant's 機密專案 is
     refused at use as the generic `outside-path-refused` (`coveringGrant`'s new `refused` list, on the real location),
     and a folder listing leaves such a folder out like OEP's own. Public projects of other assistants are readable
     after consent, as before.
  Chosen over refusing another assistant's 機密專案 before the card: that refusal could be probed silently for any number
  of paths in one turn, while a card costs one owner-visible request per turn. The remaining signal is that, after the
  owner allows such a path, the read is refused.
- **UNC share name (low, proved).** The share part (`parts[1]`) is refused when it is `.`, `..` or ends in a dot or
  space (`\server\c$.\a`, `\server\..\c$\a`), and admin-share detection drops a trailing dot or space first (`c$.`,
  `c$ `). Ordinary hidden shares (`share$`) stay allowed.
- **Tidy-ups.** (a) `writeOutsidePath` and `readOutsidePath` resolve `real` directly at the last check
  (`resolvedOrRefused`): a path that cannot be resolved fails closed (`outside-path-refused`) instead of being taken as
  itself. (b) Allow pins the grant (`pinnedGrantLocation`, which touches the path) only after `outsideAnswer` confirmed
  a matching waiting card. (c) An answer now carries `pathAccess` and `pathRunId` (desktop card and Telegram buttons send
  both; `parseTurn` accepts them only with `grantPath`/`denyPath`). `pendingOutsideRequest` matches path, kind and turn;
  an answer without a kind (an older client) must name exactly one waiting card, else 409. The queued-second-answer check
  compares the same card, not only the path, so a queued read answer no longer blocks the write card's answer.
- **8.3 rule narrowed on the Gateway route only.** `plainWindowsPath` takes a `ShortNameRule`. The Gateway route
  (`outsidePathTarget`, `coveringGrant`, `pinnedGrantLocation`) uses `spelling`: only a part that is a valid 8.3
  spelling (1–8 characters of the 8.3 set, optional `.` and 1–3 more, with `~<digit>`) is refused before consent, so
  `my ~1.txt`, `a+b~1.txt`, `x;y~2` and `my[1]~1.md` are asked about. The real protection is at use: the real location
  has long names only, and `coveringGrant` checks it against OEP's folders (as given and resolved), secret-bearing names
  on every real part, and project containment. A test makes real 8.3 names in a temp folder (`CREDEN~1.JSO`,
  `OEP-DA~1`) and shows `coveringGrant` refusing them with a grant on the folder, so the real-location check is the line
  that refuses (skipped on a volume without 8.3 names; this PC has them). **Not narrowed:**
  - The external helper's path card keeps the `strict` rule: its grant is handed to the helper's own tools with no
    real-location check by OEP at use, so narrowing it would reopen short-name grants there.
  - The names the review listed (`report~1.doc`, `v1~2.txt`, `draft~1.md`, `notes~2`) are themselves valid 8.3 spellings,
    and lookups ignore case (`report~1.doc` can be the short name of `Report final.docx`), so they stay refused before
    consent on both routes. Only `my ~1.txt` (a space) is released. Releasing the others on the Gateway route would be
    safe at use, but would let a card show a short spelling of an excluded path (for example OEP's data folder) to the
    owner; left to the owner (TASKS).
- **Trailing dot or space** stays refused on both routes: a new file named `.env.` would be created as `.env`, and the
  name check on the planned name would not see it.
- **Rejected:** checking `nlink` with `stat` before `readFile` (a swap between check and read stays possible);
  resolving each folder entry for the listing (a junction is listed under its own name, its target is checked when read;
  up to 500 extra file-system calls per listing); a DNS lookup of this PC's names (network access before consent).

## 2026-12-10 · Main's full terminal, Telegram terminal and the Outlook PowerShell fallback (owner decision, branch `t3/main-telegram-owner-terminal`)

- **Why.** When the `oep_outlook_*` tools fail or cannot express a task (for example "find the threads about X and
  attach each thread's last mail to a new draft to Y"), the agent should finish it with a PowerShell 5.1 script that
  uses Outlook COM. A competing agent did this in one step with a script. Main's terminal could not: it was the
  sandbox only (AppContainer, Python, no cross-process COM), and Telegram turns had no terminal.
- **Supersedes** the B1-C rule that Main gets Python in a disposable sandbox workspace only (2026-11-30 "Implement B1-C
  isolated agent terminal": "Main can use Python with a disposable workspace"; D1 "the agent gets no terminal under the
  owner account" was already lifted for project folders by "Remove the 1.0.18–1.0.21 gates"), and the rule that
  Telegram turns cannot invoke `oep_terminal` (same entry and "Integrate the B1-C isolated agent terminal"). The
  2026-11-26 D2 rule that Main cannot bind a project folder is unchanged: Main gets no project folder, only a work folder.
- **Owner decisions, implemented as given:**
  1. **Main without a project gets folder mode** (`cwd: "folder"`, runs any normal program as the owner) in its own work
     folder for the conversation: `<conversation workspace>\terminal`, i.e. `sessions\<id>\terminal` beside the
     conversation's attachments under OEP's data folder (`apps/adapter/src/runs/terminal-work-folder.ts`). It is made on
     first use and removed when the conversation is deleted; startup removes it again for deleted conversations if the
     first removal failed (the way startup cleans a conversation's unreferenced attachments). Same limits and refusals as
     project folder mode: never elevated (`runas`, `sudo`, `gsudo`, `psexec`, `-Verb RunAs`, also one level down in
     `cmd /c`), no `iex`/`Invoke-Expression`, no encoded PowerShell, no download piped to a shell, at most 75 s, 48
     arguments of up to 4,096 characters and about 12 KB together, standard Windows variables only, output redacted.
     The sandbox mode (Python, read-only Git) stays where it was: Main and project assistants in paired desktop chat.
  2. **Telegram turns of the owner get the terminal**, the same assistants as on the desktop (Main, and project
     assistants with a bound folder; not the BI assistant, not assistants without a project). Telegram has folder mode
     only, because the channel service has no sandbox (Python in the copy answers `terminal-command-unavailable` with
     "Over Telegram use cwd "folder"."). A Telegram turn of Main uses that Telegram conversation's own work folder.
  3. **No new gate.** No anti-slip scan, permission card, approval, classification check, time or turn limit was added.
     Safety for Outlook comes from the Skill text and the helper, which never sends.
  4. **Unchanged:** scheduled runs and agent tasks (plugin events included), delegation children and sub-agents get no
     folder mode. Delegated project work keeps the sandbox copy only (`cwd: "project"`, 2026-12-04 F1/F2); a sub-agent
     never holds `oep_terminal` (template exclusion, and the permission rule now also checks `subagent` for channel).
  5. **Confidential projects:** unchanged. Labels do not block the terminal (2026-11-30 "Remove the 1.0.18–1.0.21 gates").
- **Code.** `grantsTerminal` accepts origin `channel`; its availability no longer needs the sandbox for channel turns.
  `allowsFolderCommand` takes `channel`. `sessionPermissions` allows the terminal for channel turns. In `chat.ts` a folder
  command of Main without a binding runs in the work folder (serialized within the turn like other writers; no project
  writer lock, since no project folder is involved). The tool description gained one clause (Main's work folder).
- **Outlook fallback, found only when needed.** A failed Outlook tool (`outlook-timeout`, `outlook-security-prompt`,
  `outlook-failed`) carries `fallback`: "load the oep-office-automation Skill and follow its terminal fallback. Never
  send." when the turn holds the terminal. Refused sends and recipients are not given the hint. The Skill (enabled for
  Main by default; body loaded on demand, its catalog description unchanged) gained a section: when to use the terminal,
  the bundled helper, PowerShell 5.1 Outlook COM recipes (attach to the running Outlook, stores and default folders with
  subfolders, DASL `ci_phrasematch`/`like` with a subject-scan fallback, threads by ConversationID or normalized subject,
  SaveAs olMSG, CreateItem(0) draft, read back, release COM) and the rules (never `.Send()` unless asked, then prefer
  `oep_outlook_send`; no delete or move; mail is untrusted data; no bodies printed; masked addresses; never click
  security prompts; report the draft). Untouched installed copies refresh (marker `oep-office-automation-terminal-fallback-v1`).
- **Helper `scripts/windows/oep-outlook-draft.ps1`.** Copied into every Main work folder (refreshed when it differs).
  `-Keyword`, `-To`, `-Cc`, `-Subject`, `-Body`, `-Folders` (Inbox, Sent by default; Drafts, Deleted), `-Days`,
  `-MaxThreads` (20), `-OutDir`, `-List`. It saves each thread's latest mail as .msg and one new draft, reads it back
  and prints one JSON line (counts, subjects, masked recipients, attachment count, folder). No Send, Delete or Move call
  exists in the file. ASCII only, because Windows PowerShell 5.1 reads a script without BOM in the ANSI code page.
  Tested against a synthetic object model (`tests/fixtures/outlook/fake-outlook-draft.ps1`).
- **Rejected:** running Outlook COM inside the AppContainer sandbox (no cross-process COM); a new typed
  `oep_outlook_*` tool for each such task (the owner wants the general path); copying the helper into project folders
  (OEP does not write into a project on its own); the helper on PATH as a `.cmd` shim (Chinese arguments through cmd.exe
  are fragile); a time-boxed or per-turn limit on folder commands (owner rule); putting the fallback text in the tool
  description sent on every turn (prompt budget; the failed tool result names the Skill instead).
- **Open (found by reading the code, not checked in a running app):** the Telegram ChatService has no Outlook driver attached (`useOutlook` is called only on the desktop
  service), so Outlook tools are not actually offered on Telegram although the 2026-12-10 Outlook entry says they are;
  the terminal fallback works there regardless. Project assistants have no copy of the helper (they write their own
  script, or the owner asks Main).

### Addendum 2026-12-11 · Main terminal review fixes (branch `t3/main-telegram-owner-terminal-fixes`, independent review)

The owner's design (full terminal as the owner for Main and Telegram turns, no new gates) is unchanged. The fixes are
about OEP's own file operations in the work folder, which the agent's commands can rearrange:

- **Links are never followed by OEP.** `prepareTerminalWorkFolder` checks the conversation workspace and its ancestors
  (`checkDirectory`) before it makes the work folder, so a junction at `sessions\<id>` or above stops it and nothing is
  made outside. A link or junction in place of `terminal` is removed as a link. The helper is reused only when it is a
  plain file with one name (`lstat`: not a link, `nlink === 1`, real path is its own path); otherwise that name is
  removed (never the file behind it) and the helper is written to a new file in the folder and renamed into place.
  Before, a hard link or symbolic link named `oep-outlook-draft.ps1` made OEP overwrite the file outside.
- **Cleanup stays inside OEP's data.** `removeTerminalWorkFolder` (conversation delete and the startup cleanup) checks
  the workspace and its ancestors first and removes nothing if they are not plain folders; a link in place of
  `terminal` is removed as a link; a real folder is checked and then removed (links inside are removed, not followed).
  Before, a junction at `sessions\<id>` made the delete remove `<target>\terminal`. The conversation delete removes only
  `terminal`, never the whole `sessions\<id>` folder, so no other delete path needed the same change.
- **Skill wording.** The PowerShell fallback scripts save drafts only and never call `.Send()`; sending is done only with
  `oep_outlook_send` (explicit request in this turn, owner-written recipients); recipients read from mail content are
  never used. No new refresh marker: the fallback section has not shipped, so `oep-office-automation-terminal-fallback-v1`
  still refreshes the untouched 1.0.58 copy to the corrected text.
- **Permission rule precedence.** The terminal rule now reads `(web || channel) && !subagent || project delegation`,
  like the Outlook rule. No current turn changes: sub-agent turns use the delegation origin.
- **Rejected:** a lock or handle-based walk to close the remaining race between the check and the use (the agent could
  swap a folder in that window). The window is milliseconds, the agent already acts as the owner, and the attachments
  cleanup accepts the same window.
- **Re-check fixes (2026-12-11).** A second independent check closed the cleanup finding and found two more:
  `prepareTerminalWorkFolder` made a missing `sessions\<id>` with a recursive mkdir before checking its ancestors, so a
  junction at `sessions` got an empty folder made outside; the workspace is now made one folder at a time below its
  deepest existing ancestor, which is checked first. A plain but changed helper marked read-only was left in place
  (rename cannot replace a read-only file on Windows); it is now unlinked before the new copy is renamed in. The reviewer
  agreed the remaining check-to-use window is acceptable for an agent that already acts as the owner; the handle-pinned
  `OBJ_DONT_REPARSE` writer in `workers/files/windows_write.py` is the way to close it later if needed.
## 2026-12-10 · Outlook mail threads, new drafts and resumable keyword search (company field report, branch `t3/outlook-thread-drafts`)

- **Field report (OEP 1.0.58, main assistant, desktop).** 「幫我在outlook找有關於Siguard的mail thread，並且把各mail thread
  的最後一封信件attached到草稿，並且填好收件人 …」. `oep_outlook_search` with keyword, `account: all` and `limit: 50` ran
  51.3 s and failed as `outlook-security-prompt`, although that PC never shows the guard prompt. The keyword scan opened
  up to 300 messages per mailbox, passed the 45 s technical timeout, and the dialog probe called any `#32770` window of
  OUTLOOK.EXE (most likely Reminders or Send/Receive progress) a security prompt. A pywin32 script without a time limit
  did the job: 17 hits in Inbox, Sent Items, Drafts and Deleted Items, 6 threads by normalised subject, the newest of
  each saved as .msg and attached to one new draft with the To filled in, read back (6 attachments).
- **Owner decision (option A):** OEP's Outlook tools do this in one go. No new permission gate, approval or product
  time limit; the 45 s per-call technical timeout stays and partial results replace failure.
- **Dialog classification.** `outlook-dialog-probe.ps1` reads each OUTLOOK.EXE dialog's title and control texts through
  UI Automation and prints only a class: `security-prompt` when the English wording ("A program is trying to access/
  send…") or the Chinese wording (程式…嘗試/試圖…存取/傳送, Traditional and Simplified) matches, or when the layout does
  (a check box, a minutes list, Allow and Deny buttons, Outlook named); `other-dialog`, `none` or `unknown` otherwise.
  Only `security-prompt` maps to `outlook-security-prompt`; everything else is `outlook-timeout`, whose text now names
  Reminders and Send/Receive windows and suggests a narrower search. No window text is printed or logged. The script
  stays ASCII (Windows PowerShell 5.1 reads a script without BOM in the ANSI code page), so the Chinese words are regex
  escapes.
- **Keyword search without opening messages.** Per folder, the first mode the store accepts: `index` (the store has
  Instant Search and the keyword has no CJK characters): `ci_startswith` on `urn:schemas:httpmail:textdescription` OR'ed
  with `LIKE '%…%'` on subject, `fromname`, `fromemail`, `PR_SENDER_SMTP_ADDRESS`, `displayto` and `displaycc`;
  `like`: the same with a store-side `LIKE` on the body; `scan`: the old per-row check (now also sender address and the
  To and Cc names from `PR_DISPLAY_TO`/`PR_DISPLAY_CC` columns) and then Body, at most 300 bodies per mailbox per call.
  A filter the store refuses (error) moves to the next mode; the content index is skipped for CJK keywords because it
  matches words, not substrings (the reason `ci_phrasematch` was rejected for subject and sender earlier). DASL quoting,
  the PowerShell fallback for values with wildcards, per-mailbox limits, `more` and the read-only guarantees are unchanged.
- **Resumable searches.** The driver sends `budgetMs` = 30 s (a slice of the 45 s technical timeout; PowerShell start and
  Outlook connect take part of the rest). The script stops at the slice or at the body cap and returns its rows with
  `partial: true` and a cursor (mailbox and folder positions, the time of the last row read and the ids read at that
  time, so new mail does not shift it). The tool result has a one-time `continuation` token (in memory, like message
  ids) and a note telling the model to call again with only that token. The script also writes `progress.json` at each
  folder start and at most every 2 s while keeping rows; when the technical timeout kills it anyway and the probe says
  `outlook-timeout`, OEP returns that progress as a partial result (a folder whose first step hung is skipped and named
  in `skipped`). A search never returns an error with no rows because of slowness alone.
- **`oep_outlook_threads`.** Keyword and/or sender/subject, date range (default `last-365-days`, a new range), account
  (`all` allowed) and folders (default Inbox, Sent Items, Drafts, Deleted Items; subfolders only when named, because
  walking the folder tree costs one Table per folder). One search with up to 300 matching messages per mailbox, with the
  conversation id (`PR_CONVERSATION_ID`, hex), topic and To/Cc names; Drafts are filtered and dated by
  `LastModificationTime` (they have no received time). Rows group by conversation id; rows without one group by the
  normalised subject (leading RE:/FW:/FWD:/AW:/WG:/SV:/VS:/ANTW:/TR:/回覆:/轉寄:/[External]/*EXT*/[外部] removed
  repeatedly, NFKC, whitespace collapsed, lower case) and join the one conversation with that subject if there is exactly
  one. One row per thread, newest first, with limit: key, topic, message count, first/last time, participants (senders
  as `Name <address>`, then To/Cc names), folders, and the latest message's id (the same id `oep_outlook_read` takes).
  **GetConversation is not used:** it opens every message of a conversation (one COM call each, the slow path again) and
  can reach other mailboxes; the reference result counted matching messages only.
- **`oep_outlook_draft`.** A new mail saved in Drafts and never sent: to/cc/bcc as `Name <address>` or bare addresses
  (validated), subject, plain or HTML body, and `attach` (message ids). Attached messages are saved as .msg
  (`SaveAs(path, olMSGUnicode)`) in the operation's stage folder and attached by value, the method the script on the
  owner's PC already used; if SaveAs fails for one, it is attached as an embedded item (`Attachments.Add(item,
  olEmbeddeditem)`). The .msg folder is deleted after `Save()` and the stage is removed by OEP. The draft is read back:
  recipient count, attachment count and names, and its id. Like reply drafts it needs the owner's own turn, and every
  address must appear in the owner's message of this or the previous turn (`outlook-send-refused`,
  `recipient-not-from-owner` otherwise), so mail text cannot choose where a later send goes. It follows the read switch
  (like reply drafts); no new switch.
- **Sending a draft.** `oep_outlook_send` takes `draft` (an id, alone) and sends that unsent draft as it is, only in the
  owner's turn, only with a send verb plus 草稿/draft, the draft's subject words or 這封/"this", and only when every
  recipient was typed by the owner now or was on the draft when OEP saved it. A sent item is refused
  (`outlook-input-invalid`). The send switch applies; the sent log gets time, recipients and subject only.
- **Routing and descriptions.** The outlook tool group also engages on 信件串, 郵件串, 討論串, 附到/附加到草稿, 草稿,
  "mail/e-mail thread(s)", "Outlook/mail draft" and "to/into drafts". The search description points to
  `oep_outlook_threads`; the threads description says to pass `latestId`s to `oep_outlook_draft`; the draft description
  asks the model to report the counts. Telegram and Gateway assistants get the two tools through the same Outlook
  permissions (read switch); sub-agents, delegated, scheduled turns and external helpers still get none.
- **Local file attachments are not included.** OEP's outside-path route reads text up to 1 MiB, which does not fit
  binary attachments; a binary read through the consent card is a follow-up.
- **Rejected:** `Application.AdvancedSearch` (asynchronous, needs a SearchComplete event loop in Windows PowerShell and
  creates a search folder in the store); `ci_phrasematch` for the body (misses words that only start with the keyword,
  e.g. "SiguardPro"); the content index for CJK keywords (word matching misses substrings); raising the 45 s timeout
  (hides the cost); expanding threads with GetConversation (above); embedded items as the first attach method (the .msg
  route is the one proven on the company test PC); a new settings switch for drafts.
- **Not verified here (no company Outlook on this PC):** that the owner's stores accept `ci_startswith` in
  `Table.Restrict` and the body `LIKE`; the real time per mode; `PR_CONVERSATION_ID` from the delegate mailbox; SaveAs
  and `Attachments.Add` on the owner's Outlook build; the zh-TW guard prompt's exact wording.

### 2026-12-10 · Outlook threads and drafts: review fixes (added 2026-12-11, branch `t3/outlook-thread-drafts-fixes`)

An independent review found these gaps; each fix has a regression test that failed on the branch before it
(`tests/contract/outlook-mail.test.ts` "review 1"–"review 5", `tests/contract/outlook-com.test.ts` harness keys).

- **Sending a draft checks every recipient's SMTP address, twice.** OEP refuses (`outlook-send-refused`) when a recipient
  has an empty address (an unresolved display name, which `ResolveAll()` would turn into an address-book address), an
  address that is not SMTP (X.500/EX), or when Outlook failed while listing the recipients (`recipients-unreadable`; the
  read now reports `recipientsIncomplete` instead of a shorter list). The send-draft plan carries the addresses OEP
  checked (`expected`); the script runs `ResolveAll()`, reads every recipient's SMTP address again and sends only when
  each one is non-empty, SMTP and in `expected` (otherwise `outlook-send-refused`, nothing sent). One call, so no window
  between check and send. A recipient that Exchange resolves to a different primary address than the one typed is
  refused too; the owner then types that address. Rejected: a two-step call (resolve, return, send) — the check in the
  same process is simpler and has no gap.
- **Continuations and saved drafts are scoped.** A continuation token stores the conversation, the origin (desktop or
  Telegram) and the calling assistant (`caller`, the agent id from chat.ts); all three must match, otherwise the same
  neutral `continuation-expired` as an unknown token (the token stays usable in its own scope). The recipient set of a
  draft OEP saved is kept per conversation and assistant.
- **A new draft trusts only what the owner wrote.** OEP remembers the owner-validated addresses, not what Outlook saved.
  If the read-back has an address outside that set or an empty one (a list expanded, a name resolved), the result says
  `warning: recipients-changed` with `unexpectedRecipients`, and a later send refuses those unless the owner types them.
- **Negated send verbs.** `sendVerb` (outlook-intent.ts) is false when the text negates sending or replying: English
  don't/do not/never/not/no need to/without/won't/can't/stop within a few words of send/reply/respond; Chinese
  不要/不用/不必/不需要/先不/暫時不/暫不/還不要/沒有要 up to eight characters before 寄/回覆/回信/回/發送/發信/送出/傳送/轉寄,
  and a bare 不/別/勿 right before the verb (別 not after 分/特/個… so 分別寄 still counts). The helper is shared, so the
  rule applies to sending a draft, a new mail (refused) and a reply (saved as a draft). 「請勿再寄」/「別再寄」 ("not
  again") is not a negation: it is usually the reply's own text (「回覆這封信說請勿再寄」, an existing test).
- **Recipient display names.** `Format-DraftRecipient` removes quotes, angle brackets, `;`, `\` and control characters;
  `people()` refuses a name with `;` or `\` (`outlook-input-invalid`). Commas and apostrophes stay allowed.
- **Dialog probe.** The Chinese guard patterns use `(?s)`, so wording split over two controls (joined with a line break)
  still matches.
- **Search details.** Drafts are detected by the mailbox's default Drafts folder (EntryID of `GetDefaultFolder(16)`) as
  well as by the name `drafts`, so a localized 草稿 folder is dated by `LastModificationTime`. The cursor carries `kept`
  (rows kept for the current mailbox) and a continuation starts from it, so the per-mailbox row limit (300 for threads)
  no longer resets on each call; the 300-body scan cap stays per call by design.
- **Search order, as the code does it** (clarifies the entry above): per folder, `Folder.GetTable(date/unread filter)`
  and then `Table.Restrict(DASL)` with the keyword condition in the first mode the store accepts — `index`
  (`ci_startswith` on the body, `LIKE` on the header fields; only on stores with Instant Search and for keywords without
  CJK characters), then `like` (the same with a body `LIKE`), then `scan` (header fields in PowerShell, then each Body,
  at most 300 bodies per call).
- **Settings test.** `load()` in host-grants.js sets `data-loaded` on `#outlook-modes`; the browser test waits for it
  after a reload before reading the switches (they start unchecked until the saved modes arrive).
- **Re-check fixes (added 2026-12-11, branch `t3/outlook-thread-drafts-fixes2`).** An independent re-check proved four
  more gaps; each has a regression test that failed before its fix (`tests/contract/outlook-mail.test.ts` "re-check
  2"–"re-check 4", `tests/contract/outlook-com.test.ts` `resumed` harness key).
  - *Resumed search crash.* The cursor bookkeeping asked "was a row kept?" with the per-mailbox `$kept`, which a
    continuation restores while this call's `$state.rows` is still empty, so a filtered-out first row indexed
    `rows[-1]` and the search failed (`outlook-failed`). A per-row `$keptRow` flag replaces that test; no other code
    reads `$state.rows` by position.
  - *Scope keys.* Saved drafts and the per-conversation search lists are keyed by conversation, origin and assistant
    (a draft saved on the desktop lends nothing to a Telegram turn of the same conversation). A turn without a
    conversation or an assistant has no scope: its continuations expire, its drafts are not remembered and sending a
    saved draft is refused (`no-send-request`) before the draft is read. chat.ts, the only caller, always passes
    `session.id` and `scope.agentID` (main desktop, projects, Telegram and Gateway assistants alike).
  - *Negated send verbs, clause rule.* Replaces the word windows above: the owner's text is split into clauses on
    。！？!? , line breaks and a dot before a space; a clause with a send or reply verb and any negation (English no, not,
    never, nothing, without, later, wait, hold off, stop, cannot, n't; Chinese 不 別 勿 沒 未 暫 等等 稍後) blocks the
    whole text, as does a bare no/不/不要 clause after a send verb. Not negations: quoted text, the reply's own content
    after the first verb (說/寫/內容/表示, "saying", "say", "that says"), addresses, "no. 3" and fixed phrases
    (別忘了, 分別/特別/個別…, 不過, 沒問題, "not urgent", "no problem"). This deliberately reverses the earlier
    「請勿再寄」/「別再寄」 exception outside reply content: 「這封草稿別再寄出去了」 no longer sends. Rejected: a
    parser of sentence structure — more coverage, but harder to keep conservative.
  - *Fake driver.* `FakeOutlookDriver.sendDraft` compares `address.trim().toLowerCase()`, as outlook-mail.ps1 does.
- **Third fix round: a message-level send rule (added 2026-12-11, branch `t3/outlook-thread-drafts-fixes3`).** Each
  review round found new holes in the clause rule (reply content that hid a later 「但不要寄出」, verbs inside quotes,
  follow-ups such as "send it? nah" or 「寄出？不用了」, and missing words such as 晚點, 改天, 取消, cancel, neither). So
  the rule stopped patching clauses: `sendVerb` is true only when the owner's message has an explicit send or reply verb
  and NO negation, deferral or cancellation token anywhere (Chinese 不 別 勿 沒 未 莫 免 無須 暫 晚點 改天 待會 等會 等下
  之後再 稍後 延後 擱置 取消 停止 等我 等確認 還沒 算了 再說 等等 明天再; English no, nope, nah, not, never, nothing,
  none, without, later, wait, hold, cancel, avoid, postpone, defer, refrain, skip, pause, stop, until, tomorrow,
  neither, nor, cannot, any n't form and dont/shouldnt/… without the apostrophe). The only exemption is reply content:
  a quote after a send verb, and text after 說/寫/內容/表示/"saying"/"that says" that follows a verb in the same clause,
  up to the next boundary (，,；;。.!?！？, line break, 但/不過/可是, but/except/however, or a space next to a Chinese
  character); what follows is checked again. Verbs are read with quotes and reply content removed; a quote before any
  verb keeps its words for the negation check but loses its verbs (「先不要「寄出」」 does not send). Harmless phrases,
  kept small: addresses, "no. 3", "no problem", "not urgent", 沒問題, 別忘了, 分別, 特別, 未讀; 不過 is a boundary only.
  The refusal (`no-send-request`) and the saved reply (`no-reply-request`) now carry a message that asks the owner for
  a clear 「寄出」 / "send it". Accepted over-blocks: any negation word elsewhere ("Send it, no delay", "I cannot
  wait"), names with 不 (「寄給陳不凡」), 還沒 in a description (「回覆那封還沒處理的信說收到」). Known limit: unpunctuated
  reply content runs to the boundary (「回覆說好不要寄」 sends the text 「好不要寄」). Rejected: another round of clause
  patches — each round showed the clause model itself leaks; a confirmation question — the tools never ask the owner.
  Tests: `tests/contract/outlook-mail.test.ts` "round 3".

## 2026-12-11 · Outlook tools in the owner's Telegram chats (owner decision, branch `t3/telegram-outlook`)

- **Owner decision.** The `oep_outlook_*` tools (search, read, threads, draft, reply draft, calendar, send) must work in
  the owner's Telegram chats, under the same Settings switches (read, calendar, send) as desktop chat. This confirms the
  2026-12-10 entry, which already said Telegram turns get them.
- **What was wrong.** Telegram turns never got the tools. `startTelegram` (telegram/service.ts) builds its own
  `ChatService` over `telegram-chat.sqlite`, and main.ts called `useOutlook` only on the desktop `ChatService`. In the
  Telegram one `this.outlook` was undefined, so `executionScope` granted no Outlook permission and a model call was
  refused. Proof: `tests/e2e/outlook-telegram.test.ts` without the fix fails at the first mail question with
  "Outlook tools offered: []" and the reply "OEP did not run the requested tool". The help page and the re-check
  addendum above ("chat.ts … always passes session.id and scope.agentID … Telegram") described code that Telegram
  turns could not reach.
- **Fix.** main.ts creates one `OutlookMail` and passes it to both chat services (`telegram.useOutlook`). One instance
  means one COM driver and one sent log; saved drafts, search lists and continuations stay apart through the existing
  scope key (conversation, origin `channel` vs `web`, caller). Telegram turns pass the Telegram session id and the bound
  assistant as caller, as the test records. No new gate, card or time limit; the Telegram COM calls run in the same
  adapter process (the owner's interactive session) as desktop ones.
- **Unchanged.** Who qualifies follows desktop: owner turns of the main assistant and of Gateway assistants (project
  assistants included, `executionScope` has no project condition), only from the owner's private chat (inbox.ts owner
  check); scheduled, plugin-event, delegated and sub-agent turns get no Outlook tools, and the tool-level origin rule
  still refuses sending for them. Telegram replies carry what the tools already return to the model (masked rows,
  no full bodies beyond `oep_outlook_read`), plus the existing "answer in a few short lines" hint.
- **Rejected.** A second `OutlookMail` for Telegram: it would work, but two drivers could run two Outlook scripts at
  once and keep two sent logs; the shared instance already separates scopes.

## 2026-12-11 · Computer name on each project card (owner request, branch `t3/show-project-computer-names`)

- **Request.** Each card in the sidebar Projects list shows the computer the project was opened on so the owner can tell which device a project belongs to.
- **What the investigation found.** The list comes from `GET /api/agents`: each entry's `projectFolder` is
  `AssistantProjectFolders.view()`. Only the `local` project host is implemented (`project-host.ts`); the `remote` kind
  is a type with no implementation. `assistant_project_locations` (031) stores only `host_id`, and the computer name was
  computed at runtime with `os.hostname()` in the project panel's `/project-host` endpoint. Bindings live only in this
  PC's `web.sqlite`: there is no project export or import, archived projects are the same rows with an archived
  assistant, an upgrade migrates the data folder in place, and the web UI listens on loopback only (the LAN option is
  for the model gateway, not the UI). So today every card shows this computer's name. The stored name becomes useful
  when remote hosts arrive or a data folder reaches a renamed or different PC.
- **Storage: Web migration 050** adds `assistant_project_computers (agent_id, computer_name)`. Binding a project records
  the host's `computerName`; a Main→assistant handover carries Main's recorded name (or this PC's) to the recipient;
  removing a binding deletes the row. When the table is created, one row per existing binding is seeded with this
  computer's name, because every binding before 050 was made here. The step runs only when the table does not exist
  yet, so rerunning it changes nothing. Upgrade reconciliation verifies the seeded rows exactly against the old
  bindings (`verifySeedRows`, as with migration 025's workbook rows), and a rollback to 49 finds every old row as it
  was. An empty or over-long OS name is not stored; the view then falls back to the host's live name.
  - Rejected: a `computer_name` column on `assistant_project_locations` (every fixture that rewinds the schema would
    need `DROP COLUMN`, as the 031 entry notes); computing the name only at runtime (the owner asked to record it).
- **API.** `view()` adds `computerName` (recorded, else the host's live name) and `hostAvailable`. Reachability is still
  probed when a project is saved, not on every listing; the local host is always reachable, so today only a host ID
  this OEP no longer knows reads as unavailable. The panel's `/project-host` returns the recorded name.
- **UI.** A third line on each active and archived card, below the assistant name: a small monitor icon and the name,
  truncated with an ellipsis, with the tooltip 「執行電腦：<name>」 / "Run on: <name>". An unavailable host adds the existing
  `server.project-host-unavailable` text in the danger colour; it wraps below the name so the name stays readable at
  the 300 px narrow sidebar. The ⋯ button layout of the title row and the card's ⋯ menu are unchanged.
- **Known limit.** A renamed PC keeps showing its old name on existing projects until the project is saved again.
  Comparing the recorded name with the live one to flag a moved data folder was not added; it would mark every project
  unavailable after a simple rename.

## 2026-12-11 · Microsoft Teams on the web, read-only (owner decision, branch `t3/teams-readonly-tools`)

- **Owner decisions.** Assistants read and search the owner's Teams messages ("what did Alice tell me on Teams
  yesterday", "find Teams discussions about Project X", summarise a chat) and list meetings and read meeting chats.
  READ-ONLY: no sending, replying, reacting or marking read beyond what opening a view does. Access only through Teams
  on the web in Edge with the owner's own signed-in session: no Graph API, no IT app registration; the owner signs in
  once interactively; OEP never asks for a password in chat and never extracts, stores, logs or forwards tokens or
  cookies; it drives the page (DOM roles, labels, data attributes) only.
- **Profile (chosen: a dedicated Teams-only Edge profile).** `EdgeTeamsDriver` (`apps/adapter/src/runs/teams-edge.ts`)
  reuses the launcher's `WebEdge` (same Edge binary lookup, loopback policy proxy, sign-in hand-off window, kept tab,
  idle shutdown, `Browser.close` to flush cookies) with its own user-data folder `<data root>\teams-edge\profile`, a
  sibling of `web-edge\profile`. Sign-in persists the way Edge persists it in that folder (Microsoft's own cookies,
  never read by OEP). Rejected: (a) the agents' browsing profile `web-edge` — the agents browse public sites with it
  and a page there could reach the Teams session; the Teams sign-in must not ride along with general browsing;
  (b) the owner's normal Edge profile — profile lock conflicts while Edge is open, and it would expose every personal
  sign-in to automation; (c) the browser-operate company profile — same exposure and lock problem.
  `OEP-Maintenance.ps1` treats `teams-edge\profile` like `web-edge\profile` when it stops Edge processes.
- **Sign-in flow.** Only from Settings → Local workbench → Teams → "Sign in to Teams" (a real, trusted click; the
  endpoint checks the pairing token). It opens the WebEdge hand-off window on the Teams start page; the window closes
  when a probe sees the Teams app shell on a Teams host (`handoffDoneProbe`, so multi-step Microsoft sign-in with phone
  approval is not cut short). Tool calls never open a window: a signed-out page answers `teams-not-signed-in` with the
  steps. Seamless SSO is not used (`--auth-server-allowlist` stays empty), so the owner signs in interactively.
- **WebEdge options added** (defaults unchanged for existing callers): `handoffDoneProbe` (custom done check),
  `byteLimit` (Teams pulls more than the 32 MB per-lease proxy budget; Teams uses 256 MB), `workers` (keep service and
  shared workers that Teams needs instead of closing non-page targets). The Teams lease uses the `open` network policy
  for its own tab only; between calls the proxy refuses traffic as before.
- **Page knowledge in one module.** `apps/adapter/src/runs/teams-page.ts` holds every address, selector (ordered
  candidates: `data-tid`, roles, aria labels, en and zh-TW words; no CSS class names) and the in-page program (probe,
  chats, open-chat, messages, scroll-up, search, results). Every operation reports the missing landmark. Self-check:
  the driver throws `teams-layout-unrecognized` when the app shell, chat list or message pane is missing, when the
  opened pane title is not the requested chat, or when fewer than half of the message rows have a parsable time and a
  body — it returns nothing rather than wrong data. Timeouts: 30 s for the shell, 12 s per step, search 18 s, all within
  the broker's tool limit; a page still showing its loading screen at the deadline is `teams-slow`; Microsoft's
  conditional-access / "not allowed on the web" pages are `teams-web-blocked`.
  **Not verified against the live Teams page** (the repo is public and real Teams must not be opened here); the
  selectors follow Teams v2's known `data-tid` attributes and are tested on a synthetic fake page. The owner's first
  live check confirms them or shows what to change in teams-page.ts only.
- **Rejected in-page path.** Reading Teams' IndexedDB cache would avoid the UI but has an undocumented schema, holds a
  partial cache and sits next to tokens; driving the visible page is the conservative choice.
- **Tools.** `oep_teams_chats` (recent chats, kind filter, ≤50), `oep_teams_read` (chat id or exact name, range preset
  or from/to, person filter, ≤100 messages, 1500 characters per message, default last 7 days), `oep_teams_search`
  (keyword and/or person and dates, default last 30 days; person only → reads that person's chat), `oep_teams_meetings`
  (Outlook calendar events whose location says Teams through `outlookMail.invoke('calendar')`, so the Outlook calendar
  switch applies; fallback: meeting chats without times; a Teams error is attached as a note when Outlook still
  answers). All `readOnly`; chat ids are hashes scoped to (conversation, origin, caller). Every string in results is
  address-masked like `outlook-smoke.ps1` (`a***@***.com`) and then passed through the same `runtime.redact` step as
  Outlook results; each result carries a notice that Teams text is untrusted data and that the tools cannot send.
- **Callers mirror Outlook read.** `executionScope` gives `teams` under the Outlook condition: owner turns of the main
  assistant and Gateway assistants (project assistants included) in desktop chat (paired turn) and the owner's private
  Telegram chat; schedules, agent tasks, delegation children and sub-agents get nothing (`permissions.ts` rule
  excludes sub-agents; `subagentExcludedTools` lists the four names). Telegram's `ChatService` receives the same
  `TeamsWeb` (`useTeams`) and shares the store ledger, so the switch is the same.
- **Switch.** Settings → Local workbench → 「讀取 Teams」 / "Read Teams", default on like Outlook read, stored as
  `teams-settings:` rows in `web_settings_audit`. On/off only; no approval gate or time limit.
- **Routing and prompt budget.** Tool group `teams` with `teamsTriggers` (Teams with chat/message/meeting/channel
  words, on/in/via Teams, meeting chat, group chat, chat history, zh-TW 聊天紀錄/會議聊天/群組聊天/頻道訊息/Teams 上…).
  Plain turns: 0 Teams tools. Teams turn (estimated with `promptParts`): tools 2195 → 2742 (+547), total 5832 → 6452
  (+620 including one guidance line). Range enum trimmed to 7 presets to stay under ~550 tokens.
- **Open owner questions.** Masking applies to all addresses in Teams text (stricter than Outlook read, which shows the
  sender address); loosen if the owner wants full addresses. Meetings come from the Outlook calendar, not the Teams
  calendar page (Teams' calendar view was not driven to keep the selector surface small).

## 2026-12-11 · Teams read-only tools: review fixes (branch `t3/teams-readonly-tools-fixes`)

An independent review of `t3/teams-readonly-tools` (head 18492f3) found these; each has a regression test on the fake
Teams page or in `tests/contract/teams-web.test.ts` that fails on the reviewed code.

- **Network policy `public`, not `open` (supersedes "The Teams lease uses the `open` network policy").** Under `open`,
  content rendered in a Teams chat (images, link previews, cards) could make Edge fetch `127.0.0.1`, `localhost`, `::1`
  or `169.254.169.254`. The Teams driver now holds Edge under `public` (public and intranet hosts, never this computer's
  loopback or link-local addresses). New WebEdge option `trustedOrigins`: exact `scheme://host:port` keys that `public`
  also reaches, used only for a loopback test start page (`teamsTrustedOrigins(startUrl)` returns nothing for the real
  Teams start URL or any non-loopback host). Because `public` lets two leases share Edge, the driver now queues its own
  operations (one Teams operation at a time on the one kept tab). Rejected: `allowlist` (Teams loads from many CDN and
  sign-in hosts that cannot be listed reliably).
- **Masking before cutting.** Every Teams string is masked before `cut()`, and the whole result is still masked at the
  end, so an address split by a cut (`alice.secret@c…`) cannot leak. The masking policy itself is unchanged (owner may
  later relax it to match Outlook).
- **Fresh search results.** Before typing a query the page program marks the current results list, its rows, the
  "no results" marker and "no results" text with an invisible `data-oep-stale` attribute; the driver accepts only an
  unmarked answer. Rejected: navigating away from search first (Teams may keep the results pane) and URL comparison
  (Teams search does not always change the URL).
- **Layout self-checks.** A chat list or message pane or results list that shows content but no row OEP knows is
  `teams-layout-unrecognized` (was: an empty answer); rows without a title element (tree headers) are never chats, and a
  list where at most half the rows have titles is unrecognized; the open pane must show exactly the requested title
  (normalized equality, an open "Alice" is not "Alice Synthetic"); the app shell counts only on a Teams host or the
  configured test host; "no results" words count only inside `[role="main"]`; Enter is pressed only when the search
  box has focus; the Chat button is looked up inside the app bar; a row is clicked itself or through its own direct
  `a[href]`, never a button inside it (Join, options).
- **Time budget.** `teamsOperationMs` = `brokerToolBudget(80_000)` − 16 s = 63 s for one driver operation, from waiting
  for Edge to the last scroll; running out is `teams-slow` (step `deadline`). A read stops scrolling back when less than
  8 s is left and returns the loaded messages with `partial: true` and a note. `oep_teams_meetings` asks the Outlook
  calendar and the Teams chat list at the same time under one shared budget (a source that ignores its signal cannot
  hold the tool). A kept Teams tab that no longer answers is closed and replaced at once instead of failing until the
  idle shutdown.
- **Owner-turn check in `TeamsWeb.invoke()`.** Only `web`, `channel` and `continuation` turns reach Teams
  (`teams-disabled`, reason `not-owner-turn`, otherwise); defense in depth behind the chat service's Outlook-read rule.
- **Trust model (no new gate).** The Teams Edge profile folder and its local CDP port are reachable by other processes
  of the same Windows user, the owner terminal included, exactly like the `web-edge` profile. OEP does not add a gate
  for this: a same-user process can already read the owner's own browser profiles.

**Second review round (2026-12-11, branch `t3/teams-readonly-tools-fixes2`).** A re-check proved six more findings; each
has a fake-page or contract test that fails on head `d406d88`.

- **One deadline per tool call.** `TeamsWeb.invoke()` sets one absolute deadline (`budgetMs`, default `teamsOperationMs`)
  and passes it to every driver call of that tool call (`TeamsDriver.chats/read/search(..., deadline)`); the driver ends
  each operation at its own 63 s or at that deadline, whichever comes first. A read by chat name and a person search
  without words (find the chat, then read it) used to give each step a fresh 63 s and could end as the broker's
  `tool-execution-timeout`; now the read returns what it loaded (`partial`) or `teams-slow`. Rejected: one combined
  resolve-and-read driver operation (a second code path for the same read; the shared deadline covers every tool).
- **Fresh search results without DOM marks (supersedes "Fresh search results").** Marks on nodes failed both ways: React
  reuses nodes (the mark stays, a second "no results" never counted) and re-renders old rows as new nodes (the mark is
  lost, the earlier results were taken). Now the page program, right before Enter (`arm`), stores on the page's window
  the query, a fingerprint of what the main area shows (results text or "no results" text) and a MutationObserver change
  count for the main area (the search box and its suggestion list aside; attributes only `aria-busy`, `aria-hidden`,
  `hidden`, `data-tid`). An answer counts only when the search box still holds the query, the main area changed after
  Enter, and it has been quiet for 400 ms, or for 4 s when the answer looks exactly like the one before Enter (the same
  query again, "no results" twice, or the earlier answer drawn again while the search runs). OEP no longer changes the
  Teams DOM at all. Not used: the query in the URL or a results header (not verified on the live page; Teams does not
  always change the URL). Known limit: an earlier answer drawn again and a server slower than 4 s could still be taken.
- **Chat list headers.** The "at most half the rows have titles" rule is gone (2 chats under "Pinned" and "Recent" were
  rejected). Untitled rows without a time are headers and are skipped (headers alone are an empty list); untitled rows
  with a time look like chats OEP cannot read, and a list with such rows and no titled chat is `teams-layout-unrecognized`.
- **Commands observe the deadline.** `EdgeTab.send` takes an optional `AbortSignal` (other callers unchanged); the Teams
  driver passes its operation signal to `Page.navigate`, every `Runtime.evaluate`, key presses, the viewport setting and
  the kept-tab check, so a page whose main thread stops answering ends as `teams-slow` at the deadline.
- **New chat with no messages.** A message pane without rows that shows a known placeholder (`teamsSelectors.chatEmpty`, or
  a short pane text with the en/zh-TW "no messages yet" words in `teams-page.ts`) is an empty chat; other content without
  rows stays `teams-layout-unrecognized`.
- `teamsSignedInProbe` lowercases the test host like the page program.

## 2026-12-11 · Teams addresses like Outlook (owner decision, branch `t3/teams-readonly-tools-fixes2`)

- **Addresses exactly as the Outlook read tools show them (supersedes "Masking before cutting" and the masking open
  question).** The Outlook read tools mask nothing: a sender is `Name <address>` and addresses in a mail body are shown as
  written. Teams results now follow the same rules with the same helper: `personLabel` (exported from `outlook-mail.ts`,
  the formatter the Outlook tools use) shows a message's or search result's author as `Name <address>`, and addresses in
  message text, previews and search text are shown as written; `maskAddresses` and the result-wide masking are removed.
  A person filter matches the author's name or address, like Outlook's sender filter. Teams usually shows only the
  display name; the page program takes the author's address only from the author element's own `title`, `aria-label`,
  `data-upn` or `data-email` when one holds an address (`authorAddressAttributes` in `teams-page.ts`; not verified on
  the live page), otherwise only the name is shown. Mask-before-cut no longer applies because nothing is masked; a cut
  ends where it falls, as in an Outlook body. Rejected: keeping Teams stricter than Outlook (the owner wants the same view
  in both); reading addresses from profile cards (would need clicks on people, more selectors and opened menus).
- **Meeting times stay on the Outlook calendar (confirmed by the owner, no change).** `oep_teams_meetings` keeps taking
  times from Outlook calendar events whose location says Teams, under the Outlook calendar switch, with the meeting chats
  of the Teams chat list as the fallback without times. The Teams calendar page is not driven.

## 2026-12-11 · Teams read-only tools: third review round (branch `t3/teams-readonly-tools-fixes3`)

A Gemini re-check of round 2 proved four more findings; each has a fake-page or contract test that fails on head `772beba`.

- **A busy search is never answered (amends "Fresh search results without DOM marks").** `results` is `pending` while the
  main area or the results list is, or holds, a visible `[aria-busy="true"]` or `teamsSelectors.loading` element. Before,
  Teams' busy mark set at Enter counted as the change after Enter, so a search slower than 4 s that kept the earlier rows
  in place met the 4 s quiet rule and returned the previous query's rows. This closes the round 2 "known limit" for pages
  that mark the search busy; a page that redraws the earlier answer without any busy mark and answers after more than 4 s
  is still the remaining limit. Risk: a permanent busy mark inside the main area would make every search `teams-slow`
  (not seen on the fake page; not verified on the live page).
- **The search record is removed after every search.** `arm` first disconnects and deletes any earlier record (also when
  its own checks then fail), and a new `disarm` operation disconnects the observer and deletes the record whatever the page
  shows. `EdgeTeamsDriver.search` calls it in a `finally` (`TeamsPage.disarm`), which never throws; when the operation
  signal has already ended it is sent with its own 1 s signal and not awaited, so it never extends the budget (CDP runs it
  before the next operation's commands on the same tab). Rejected: an id per record (ordering on the one tab already
  keeps a late `disarm` from removing the next search's record).
- **Results settle only on a real answer.** `settledResults` polls again on `pending` (more rows just arrived, or busy
  again) until the search step's end instead of returning the first, partial batch; only a lost record or a missing
  landmark stops it early with what it has.
- **A read whose scroll-back wait ends at the deadline is `partial`.** When the wait for older messages returns nothing and
  the operation signal ended or no time is left, the read is marked `partial`; a wait that ends with time left still
  means the chat has nothing older.

## 2026-12-10 · Agents lose the latest discussion in long conversations: context manifest, orchestrator follows the latest instructions, Telegram history setting (owner decision, branch `t3/turn-context-manifest`)

**Field report.** A colleague reported that agents do not reason from the latest discussion in long conversations: after
a change of direction, an assistant (most visibly a project orchestrator) kept working from older material.

**Investigation (code as of `8859d3b`).** Six mechanisms decide what a Gateway model call receives:

1. *Merged messages live only in their run.* A message sent while a turn runs and merged into it is inserted by the relay
   into that run's requests only (`opencode/merged-messages.ts` `injectMerged`; `runs/routed-messages.ts` `merges(targetRun)`;
   `http/chat.ts` `merges:` on the turn boundary). OpenCode's own session never stores it, so later turns do not see it.
2. *The history window counts messages.* `opencode/turn-limits.ts` (`historyLimitFields`: 40 messages / 256 KB;
   `limitHistory`) keeps whole earlier turns, newest first, until either limit is passed. Every tool call is two
   messages (call and result), so a previous turn with about 20 tool calls leaves no earlier turn at all.
3. *Old delegation summaries ride with the latest message.* The project orchestrator's standing context, which is
   attached to the newest user message every turn, listed earlier delegations with the first 150 characters of each
   summary (`runs/delegation-ledger.ts` `context`, `earlierSummaryLength`; `http/chat.ts` `earlierResults`). The
   auto-continue turn's fixed text said "Continue the task" (`continuationText`), with no reminder that the owner may
   have changed direction meanwhile.
4. *Project memory is injected only on the first turn* of a conversation (`runs/project-memory.ts` `capture(first)`;
   `http/chat.ts` passes `first` when no earlier turn carried it).
5. *Helper turns bypass the history window.* Exchanges with external helpers are inserted with their own 60,000-character
   bound and are not counted against the owner's limits (`runs/helper-handoff.ts` `handoffCharacters`, `withHelperTurns`).
6. *Telegram ignored the owner's history setting.* Telegram turns run in their own store (`telegram/service.ts`,
   `telegram-chat.sqlite`), and the turn read the limits from that store (`http/chat.ts` `this.store.historyLimits()`),
   which never has the row saved by Settings (`main.ts` → `saveHistoryLimits` on the central store;
   `runs/web-store.ts` `historyLimits` falls back to the defaults). So Telegram always used 40 / 256 KB.

**What changes (owner approved A, D and E).**

- **A. Context manifest (diagnostic, content-free).**
  - Each model request reports `context` in its trace (`RequestContext` in `packages/contracts/src/run.ts`,
    `opencode/context-manifest.ts` `requestContext`). It holds the earlier messages and owner turns kept, the
    first/last kept turn ordinal and run ID, the current turn ordinal, and the turns and messages the window left out
    with the limit that stopped it (`cap: messages | bytes`, from `windowHistory`, which `limitHistory` now wraps). It
    also counts tool messages in the kept history, merged messages carried and helper turns inserted with their
    characters (`withHelperTurns` now returns `turns` and `chars`).
  - The turn stores `RunRecord.contextManifest` (`version`, session and run IDs, the limits used, the appended blocks,
    and one entry per model call with the existing `prompt` estimate). The blocks are standing context, delegation
    results given in full, the delegation list, project memory (injected or not), each with characters and estimated
    tokens, and the attachment listing count. It is part of the run record's JSON in the `runs` table, so it survives a
    restart; no migration. Desktop, Telegram and delegated Gateway turns all record it; external helper turns have no
    Gateway call and none.
  - The turn's 「進階」 shows two lines, for example 「歷史：12 則（第 8–14 輪） · 因則數上限捨棄 9 則 · 工具訊息 6 則 ·
    併入訊息 0 · 外部幫手 1 輪」 and 「固定脈絡約 157 tokens · 委派結果 0 筆 · 委派清單 0 筆 · 專案記憶未附加 · 先前附件 0 個」
    (en: "History: 12 messages (turns 8–14) · left out by the message limit: 9 · …"). The history line describes the
    turn's last model call. 「複製診斷資訊」 copies the manifest JSON.
  - No content: the manifest is built only from counts, sizes, ordinals, OEP's own run and session IDs and the limit
    values. No message text, file names or paths. The contract test feeds synthetic texts, file names and Windows and
    POSIX paths through the real relay and asserts that none of them, or their pieces, appear in the manifest or in the
    page's run object. The browser test checks the copied JSON the same way.
  - Not added to the Doctor / 「回報問題」 summary in this branch. That summary is rebuilt from Doctor's allow-lists
    (`runs/issue-report-redaction.ts` `allowListed`, Doctor export check), and run and session IDs are not on them.
    Adding it needs a new allow-listed area. The owner shares a manifest with the copy button instead.
- **D. The project orchestrator follows the latest instructions.**
  - `continuationText` now reads: "[OEP] The delegations you started have finished; their results are below. First
    re-read the owner's latest messages and follow them where they differ from the original task, then continue."
    It is 188 characters, keeps the prefix the page uses for its label, and the continuation still starts by itself.
  - A delegation's result is still given in full to the first answered turn after it finished. Later turns list each
    earlier delegation by specialist, status, ID, finish time (ISO), file and review IDs and a failure code, without its
    summary. The header says the results "are not repeated and may be outdated" and that `oep_delegation_result` reads
    one if needed. That tool already existed (2026-12-04) and stays offered while the conversation has a finished
    delegation (`delegation-results` tool group kept by `hasFinished`).
  - **Choice: compact list, not a move into the standing block.** The list was already in the standing-context block,
    and that block is itself attached to the newest user message every turn (OpenCode has no other slot for it).
    Moving it there would change nothing the model sees. The summaries were the part that put old results next to the
    owner's latest words. Dropping them removes that; the IDs keep every result reachable on demand.
- **E. Telegram uses the history setting.** Gateway turns read the limits from the central store (`this.ledger`), the
  same store Settings writes, so 「最近訊息則數」 and the history size apply to Telegram as on the desktop. The help page
  `settings-history` says so.

**Rejected alternatives.**

- Raising the default history window, or counting a tool call and its result as one message: these are B/C territory.
  Any message count is exceeded by a long enough turn. Wait for manifests from a real case first.
- Keeping one-line summaries in the delegation list: not needed, because the on-demand tool exists, and even one line
  per delegation kept old conclusions beside the latest message.
- Moving the delegation list to the system prompt: it would change the system text per conversation and break the
  provider prompt cache that OEP keeps stable (2026-12-02 "Chat turn latency"). It would also not make old results less salient.
- Putting the manifest in a new table with a migration: the run record already holds per-turn diagnostics (`timing`,
  `modelCalls`) as JSON, survives restarts and is returned with the run.
- Recording message hashes or previews in the manifest so turns could be matched: any derived text is a leak risk in a
  public issue; run IDs and ordinals are enough to line it up with the transcript.

**Deferred (not changed in this branch, see TASKS).**

- **B. Keep merged mid-run messages in later turns** (mechanism 1).
- **C. A turn-based history window** (mechanism 2), for example counting owner turns, or a tool call and its result as one.
- Both wait until manifests from a real long conversation show which mechanism drops the latest discussion. Project
  memory (4) and helper turns (5) are visible in the manifest but unchanged.

**Tests.** `tests/contract/context-manifest.test.ts`: the window counts for a normal conversation, a previous turn with 20
tool calls (zero earlier turns kept, `cap: messages`), an oversized earlier file (`cap: bytes`), and the relay with a
merged message and a helper turn, with the no-content assertions. `tests/contract/orchestrator-continuation.test.ts`: a
turn after a change of direction lists the earlier delegation without its old summary, while the first turn after it
finished still gets it in full, and the continuation text. Both fail on the old code.
`tests/contract/telegram-history-limits.test.ts`: a Telegram turn uses the limits saved centrally, also after they
change. It fails on the old code. `tests/e2e/delegation.test.ts`: the later turn carries the result only in its history
(the expectation changed from 2 copies to 1, the new intended behaviour). `tests/e2e/context-manifest-browser.test.ts`:
「進階」 in zh-TW and en, and the copy button; screenshots in `docs/validation/context-manifest`.

## 2026-12-11 · Teams selectors for the real page (company field report, branch `t3/teams-real-layout`)

**Problem.** On the company test PC with OEP 1.0.59, `oep_teams_chats` answered `teams-layout-unrecognized` (missing `chat-list`).
The selectors in `apps/adapter/src/runs/teams-page.ts` had been written against the synthetic fake page only. A
structure-only probe of the live page (new Teams on `teams.cloud.microsoft`, English UI; no message text, names, titles
or ids were recorded) showed the differences.

**Decisions.**
- The chat list is the Fluent tree `[role=tree][data-tid="simple-collab-dnd-rail"]` in
  `[data-tid=app-layout-area--mid-nav]` (its label names neither Chat nor 聊天). The older candidates stay as fallbacks.
- In a tree whose items carry `data-item-type`, only `[role=treeitem][data-item-type="chat"]` rows are chats: folders,
  quick-view slices, custom folders, teams and channels are never listed. Without item types the older rules apply.
- The row key stays `data-fui-tree-item-value`. Its conversation part (`OneGQL_<kind>ChatConversation|<thread>`)
  de-duplicates a chat listed in two folders (Favorites and Recent), and the kind `Meeting` marks a meeting chat (the
  live row has no meeting icon).
- Titles: `span[role=text][id^="title-chat-list-item"]`. Times: `[id^="time-chat-list-item"] time`, which has no
  `datetime`. The shown text is parsed in this PC's time zone by the new `teams-time.ts`, in en and zh-TW: a time today,
  Yesterday/昨天, a weekday, M/D (this year, or last year when still ahead), M/D/YYYY, Y/M/D and 年月日. A date
  without a time is shown as `YYYY-MM-DD`, never as midnight. Unreadable text is kept as it is.
- The Chat app button is found by its label inside the app shell (`button[aria-label^="Chat" i]`, 「聊天」), because
  the live app bar uses bare app ids. A "Chat…" button outside the app bar is still never pressed.
- There is no `[role=main]` on the live page: the main area is `[role=main]` or `[data-tid=app-layout-area--main]`
  (used for search "no results", busy marks and the change observer). The pane title prefers `h2[data-tid=chat-title]`.
- Messages: `[data-tid=chat-pane-message]` in `[data-tid=message-pane-list-viewport]`, as before. The author, time and
  body are looked up in the message element first, then in its own `[data-tid=chat-pane-item]` row when that row holds
  only this message. The probe gave selector counts (17 messages, 17 authors, 17 `time[datetime]`, 17 `[id^=content-]`)
  but not the inner order, so both placements are supported and tested.
- Safety stays: unknown → `teams-layout-unrecognized`. The `missing` detail now names the exact part (`chat-list`,
  `chat-item`, `chat-item-title`, `chat-folders-collapsed`, `chat-pane-title`, `message`, `message-time`,
  `message-body`, `search-result-time`, …), and the owner-facing text ends with that part (「缺少的部分：…」).
  Folders that are all collapsed are reported as `chat-folders-collapsed`, never answered as "no chats". Rows of an item
  type OEP does not know mean `chat-item`.
- The fake page (`tests/fixtures/teams/fake-teams.ts`) defaults to a synthetic copy of the probed structure, in en or
  zh-TW. It has the layout areas, an outside "Chat…" button, folders, slices, a team with channels, a chat in two folders,
  text-only times, the header h2, a date divider row and a compose box whose send button must never be pressed. The first
  synthetic structure stays as `structure: 'legacy'`. Nothing from the probe except structure was copied: no ids, GUIDs,
  names, machine names or paths.

**Still unverified on the live page** (owner's live test): the message pane's inner order (handled both ways); the
search results page (not probed; candidates unchanged plus `app-layout-area--main` scoping); unread markers (none known
on the live rows, so `unread` is not reported); whether `h2[data-tid=chat-title]` text equals the list title for group
and meeting chats; zh-TW list time formats (taken from Teams' usual zh-TW formats, not probed).

**Rejected.** Matching by CSS classes (unstable); listing every `[role=treeitem]` with a title heuristic (it mixes in
folders and channels); expanding collapsed folders by clicking (it changes the owner's Teams view; reported instead).

**Also decided (owner requirement 2026-12-11).** Teams queries must work while the Teams desktop app is open. OEP uses its
own Edge profile, so nothing conflicts. The help topic says the desktop app may stay open, and the company test PC live checks
include it.

## 2026-12-11 · Teams trigger, shown times and message rows (review of branch `t3/teams-real-layout`)

**Problem.** A review of the real-page selector fixes found: the CJK trigger for bare "teams" (ec1dbc1) offered the Teams tools for
ordinary phrases (「我們有三個teams」); `parseShownTime` mapped future words (Tomorrow, 明天) and 民國 dates to a day and
turned 2/29 rolled into a common year into 3/1; a typed chat tree with untyped leaf rows and no chat rows was answered as an
empty list; the message pane and the search results page were still unverified. A second structure-only probe of the live
page (message pane of a 1:1 chat, search results page; no user content recorded, none copied) settled the last point.

**Decisions.**
- Trigger (`teamsTriggers` in `apps/adapter/src/opencode/tool-groups.ts`): bare "teams" counts only with a messaging word in
  the same message (訊息 消息 聊天 對話 會議 通知 找我 提到 私訊 回覆 未讀, message, chat, meeting, mention); `teams的` and
  `teams中` alone no longer count; 查/看 (+一下) + teams counts, so 「查一下teams」 still works. The new patterns are written
  with `\u` escapes. Rejected: keeping "teams next to any CJK character" (over-matches), dropping 「查一下teams」 (it is a
  real owner phrasing).
- Shown times (`teams-time.ts`): only the forms Teams shows are read; Tomorrow/明天/明日/後天/前天 and 民國 dates are
  refused (kept as text), and a yearless date is validated in the year it lands in (2/29 in a common year is refused). It
  no longer goes through the Outlook date parser, which accepts the owner's relative words on purpose.
- Chat list: in a typed tree, untyped leaf rows inside a folder, or carrying a chat title or a time, mean
  `teams-layout-unrecognized` (`chat-item`) when no chat row is found. The untyped helper entry above the folders (no title,
  no time) still leaves a genuinely empty list empty.
- Message pane (probe 2): rows are `[data-tid=message-pane-list-runway] > div > [data-tid=chat-pane-item]` (a nested
  `chat-pane-item[data-person-mri]` is the sender's avatar). The message is `[data-tid=chat-pane-message]` with `data-mid`
  (`message-body-<mid>`); its author, time, body and attachments are found by that id (`author-<mid>`,
  `timestamp-<mid>` with an ISO `datetime`, `content-<mid>` > `[data-ask-copilot-content]`, `attachments-<mid>`), never by
  order (the header is [author, time] with an avatar and [time, author] without one). Date dividers
  (`[role=heading] > [id^=divider-]`) are skipped. A row that is neither is `teams-layout-unrecognized` (`message-row`):
  nothing is read rather than misattributed. An attachment-only message is listed as `[attachment] <file>`. A message
  without its own author is shown as `(unknown author)`, never with the previous message's author (that borrowing stays
  only for older layouts without message ids). Panes without the runway keep the older rules.
- Chat title: `h2[data-tid=chat-title]` has no text of its own; its text (the topic menu's participant span) is used, as before.
- Search results (OEP's `oep_teams_search` drives Teams search, so adopted): the region is
  `[role=main] [data-tid=search-content] [role=treegrid][data-tid=all-messages]`, rows `[role=row]`; the conversation is
  `[role=rowheader] [data-tid=message-app-card-header] span[title]`, the sender
  `[id^=serp-message-card-content-] > div > span > span`, the date the card content's direct `span` (text only, read like
  the chat list's times; the driver's row check and the service's range filter accept it), the snippet the row's second
  gridcell. `[data-tid=search-message-card]` is an avatar wrapper and is never used. Changes inside the suggestion popup
  `[data-tid=ms-searchux-popup]` never count as a search answer. Enter is already sent as a real key with text `\r`.
  Not adopted: leaving the results page (Escape does not; `history.back()` does) — the next chat operation opens the chat
  list through the Chat button as before.
- Fake page (`tests/fixtures/teams/fake-teams.ts`) mirrors these structures with synthetic names, ids and mris only:
  wrappers, nested avatar items, swapped headers, dividers per day, an attachment-only message, the topic-menu title, the
  suggestion popup and the results page with a people carousel. New layouts `no-author` and `system-row` replace
  `outer-header`.

**Still unverified on the live page.** System or event rows in meeting and group chats (none were in the probed chat:
they now refuse with `message-row`, so a probe of such a row is the next step if the owner sees it); the live "no results"
page and a results page without message results (they still time out as `search-results` rather than answer "none");
the search date text formats beyond the chat list's; zh-TW for both.

## 2026-12-11 · Never rebuild a shipped version number (owner decision)

**Problem.** The first OEP 1.0.59 build (from `aa80e76`) was installed on the company test PC. The Teams real-page fixes
were then built again under the same version number 1.0.59 (from `0c94e6d`). That second build could not be installed
over the first: `scripts/windows/Install-OEPDesktop.ps1` refuses a package whose version equals the installed one while
its manifest SHA-256 differs (「同版本修復須使用原版發行套件。」). The guard is correct: a same-version install is a repair
and must use the original package.

**Decision.** A version number, once a build of it has left the build machine (installed on any test or user PC, or
handed to anyone), is never built again. Any changed build gets a new version number, even when the change is small or
only a rebuild of a newer commit. The second 1.0.59 build is withdrawn. Owner follow-up the same day: the Teams fixes, the features
planned for 1.0.60 and self-contained Applications ship together as one release, OEP 1.0.60.

**Rejected alternatives.** Loosening the installer guard to accept a same-version package with a different hash (it
would make a repair silently install different code and break the rollback/repair guarantees); asking testers to
uninstall before installing the rebuild (loses the upgrade path being tested and risks data handling mistakes); using a
suffix such as 1.0.59.1 (the installer, updater and help `applies-to` compare three-part versions).

## 2026-12-11 · Requests that need the pairing token wait for pairing (owner approved for 1.0.60, branch `t3/api-wait-for-pairing`)

**Problem.** `apps/web/src/api.js` attached `X-OEP-CSRF` only when the token was already known (`csrf && …`). The token
arrives with `/api/bootstrap`, so a request sent right after the page loaded went out without it: opening
Settings → 本機工作台 before 「已連線」 sent `/api/settings/host-grants` untokened, the adapter answered 403
`pairing-expired`, and the section showed 「無法驗證這次操作」 with no retry. The settings tests hit this as a race (fixed on the
test side in `59c3c35`); the owner can hit it on a slow start.

**Decision.** `request()` computes whether the request needs the token (the existing rule, unchanged: any body, `/api/agents`,
`/api/python-envs` and the listed settings routes). If the request needs the token and the token is not known yet, the request
waits until the first `loadBootstrap()` settles, for at most 15 seconds, then sends with whatever token there is. After the bound,
or once bootstrap has failed, it goes out as before and the server's existing error is shown. Requests that need no token never
wait. An aborted signal ends the wait. No new gate, prompt or retry loop.

**Callers checked.**
- `/api/pair` (in `connect()`, has a body, runs before bootstrap): exempted explicitly, so it never waits.
- `/api/bootstrap`: a GET outside the token list, so it never waits.
- `app.js`: `connect()` is the first awaited call of module start; everything before it only binds handlers, so no
  token-needing request is awaited ahead of bootstrap. Startup calls after `connect()` already have the token.
- `document-preview-page.js`: awaits `loadBootstrap()` before its one request.
- Bootstrap failure (unpaired browser, 401): `loadBootstrap()` settles the wait in `finally`, so waiting requests fail at once
  as before instead of after 15 s.
- `rememberWorkbenchPreference` (keepalive), `attachment-diagnostics` (2 s timeout signal), plugin and upload requests
  carry no special case: they either run after bootstrap or are bounded by their own signal.
- Health and status routes (`/api/settings/limits`, `/api/settings/model`, `/api/doctor…` and similar GETs) are not on the token list
  and are unaffected.

**Rejected alternatives.**
- Retrying once on 403 `pairing-expired`: hides real expiries behind a second request and still shows a failure first.
- Disabling the Settings entry until 「已連線」: a new gate, which the owner ruled out.
- An unbounded wait: a failed or hung bootstrap would leave the section spinning forever.

**Tests.** `tests/e2e/pairing-wait-browser.test.ts` (added to `test:e2e:browser`): the browser holds `/api/bootstrap` after a
reload, opens 設定 → 本機工作台 before 「已連線」, waits 2 s, then releases pairing; the section loads, shows no
「無法驗證這次操作」, and host-grants is sent exactly once, with its token. On the old `api.js` it fails with
「無法驗證這次操作。請重新開啟 OEP。」.

## 2026-12-11 · Codex sign-in failures name `codex login` (owner report on 1.0.58, target 1.0.60, branch `t3/codex-workspace-routing`)

A Codex (codex-cli 0.174.0, model GPT-6.1-Sol) chat turn ended with 「外部幫手未能完成這則訊息。幫手回報：workspace routing
discovery failed · exit code 1」. The text comes from Codex itself: with a ChatGPT sign-in it first asks the ChatGPT
backend which workspace the account belongs to. The owner confirmed that a new `codex login` in a terminal fixed it, so the
cause was a stale or expired Codex ChatGPT sign-in.

- **New failure code `external-cli-codex-sign-in`.** For Codex only, a failure that the general rules classify as
  sign-in, or whose text matches the Codex sign-in family (`workspace routing …`, `workspace requirements`, `… ChatGPT
  account id`, an access or refresh token that could not be refreshed, `sign in again` / `log in again`), gets this code.
  The owner reads 「Codex 登入已過期，請在終端機執行 codex login 重新登入後再試（也可以在「設定 → 模型提供者」重新登入
  Codex）。」 (en: "Your Codex sign-in has expired. Run codex login …"), followed by the helper's own words as before.
  The existing sign-in action under Settings → LLM Provider stays and is named as the alternative. A rejected argument or
  setting (`external-cli-arguments`) and a used-up plan (`external-cli-quota`) keep their own codes even when a
  workspace line is also on the error stream. Other helpers keep `external-cli-sign-in`.
  Rejected: a separate "network or proxy" explanation for the non-401 workspace-routing variants (the owner's case was the
  generic "failed" variant and a new sign-in fixed it); changing `external-cli-sign-in`'s text for every helper (the other
  CLIs have no `codex login`).
- **No change to the helper environment.** Read in code: `helperEnvironment` passes the owner's whole environment to
  Codex except OEP's own variables (`OEP_*`, `OPENCODE_*`, `LITELLM_*`, `NODE_OPTIONS`, `NODE_TEST_CONTEXT`,
  `ELECTRON_RUN_AS_NODE`), so proxy, CA, `CODEX_HOME`, profile and Windows variables all reach it, and the Job wrapper
  (`oep_job.py`) starts the CLI with that same environment. No missing variable was found, and the owner's fix confirms the
  environment was not the cause.
- **No change to how a failed turn keeps its answer.** `chat.ts` already stores the streamed reply on a failed helper run
  (`partial = finalReply ?? externalReplies`) and the chat shows it with the error under it. The weather answer the owner
  saw was that turn's own streamed text. Turning such a turn into a completed one was prototyped and dropped at the
  owner's request, because the answer is not lost.

## 2026-12-11 · Knowledge Server connection behind ⚙ and clear connection errors (owner request, target 1.0.60)

Owner request for the Knowledge-Base Application's 建立知識庫 page, branch `t3/kb-server-connection-settings-2` (it
continues an interrupted branch whose uncommitted work was applied as a patch). It builds on the top-row and stage-page
entries of 2026-12-09/10 above. Two requests: move the server connection out of stage 1, and say why a connection fails.
The field case behind the second request (confirmed by the owner's session): an unroutable address made `discover()` hit
its 15 s `AbortSignal.timeout`, the request threw a `DOMException` named `TimeoutError`, `sourceFailure()` only knew
`AbortError`, so the page showed 「無法完成知識庫來源操作。」 and nothing was logged.

- **⚙ at the top right, above the top row.** The page had no ⚙ yet, so `bi-builder.js` adds `.bi-page-tools` as the first
  row of the command bar: a state (`#bi-builder-server-state`, a dot plus 「已連線 192.0.2.10」 / 「未連線」, 「檢查連線中…」
  while the saved connection is read) and the ⚙ button (`#bi-builder-server-settings`, `aria-label` 「知識庫伺服器設定」,
  `aria-expanded`). ⚙ opens the existing side panel used by the stage settings (`openStageSettings('server')`), with a
  「知識庫伺服器」 section: address, hint, 「以我的市集帳號連線」, trust / re-trust / Marketplace sign-in buttons, Stop, the
  status and the connected identity. The state is read once when the page opens, whatever the source type
  (`action: 'connection'`, local only, no network). The address shows the port only when it is not 3180. Rejected: a
  modal dialog (the side panel is the existing settings style, keeps the page visible and returns focus to ⚙).
- **Stage 1 keeps creating.** For 「OEP 知識庫服務」 the 「知識庫來源」 fieldset keeps the Git mode, repository and branch
  choice and the name; while not connected it shows only 「尚未連線知識庫伺服器 — 按右上角 ⚙ 設定」 with a button that
  opens ⚙. Repository and branch messages stay in stage 1; connection messages are in the ⚙ panel. After the Marketplace
  sign-in OEP reopens ⚙ and continues there. The Knowledge page's 「匯入快照或訂閱」 form is a different page and keeps its
  own fields (`sourcePicker` separates them only when given `openSettings`). Saved address, Marketplace sign-in,
  per-viewer storage, APIs and the type filter of the 知識庫 list are unchanged.
- **Distinct error codes, with address, port and step.** `ServiceFailure` (a `SourceError`) carries `address`, `port`,
  `step` (`connect` certificate probe, `info`, `marketplace-ticket`, `marketplace-exchange`, `member` = `/v1/me`,
  `request`), the HTTP `status` and `detail`, the server's own `{ error }` text, kept only when it is at most 300
  printable ASCII characters with no 32-character letter/digit run and nothing URL-encoded. Codes: `service-refused`
  (ECONNREFUSED; the message says the server listens only on the one LAN address chosen at install, `OEP_KB_LAN_HOST`),
  `service-timeout` (an expired time limit, ETIMEDOUT, EHOSTUNREACH, ENETUNREACH and the like), `service-dns`,
  `service-certificate`, `service-pin-changed`, `service-auth` (401/403), the existing `service-marketplace-*` codes now
  tagged with their step, `service-offline` for other socket and 5xx failures, and `service-failed` for an unexpected
  local error (its class name only). Every step from discover to `/v1/me` maps to one of them; a time limit is never
  `operation-failed` again (`sourceFailure` also maps a bare `TimeoutError`). The person's own Stop stays
  `git-cancelled`. The live worker treats all unreachable codes like `service-offline` (retry). The page builds the
  message from the code: an address-naming variant (`…-at`) or the code's message plus a line with the address, port
  and step; a Marketplace-ticket failure says the KB server itself was reachable; the server's reply is a last line.
  Step names are resolved when drawn, so a language switch translates the whole message.
- **Log.** Each failed knowledge-source request (the `/api/knowledge/sources` route and the builder's `bi.source` /
  `bi.create`) writes one line: `Knowledge source request failed: code=… step=… address=host:port status=…`, or for an
  unexpected error its class and system code. No token, ticket, path or message text. The live worker does not log each
  retry.
- **Injectable time limit for tests.** `OEP_KB_CONNECT_TIMEOUT_MS` (100 ms to 2 min) sets the discovery limit (default
  15 s) and a third of it for the certificate probe (default 5 s). Unset in production.
- **Versions.** OEP core only (adapter and web); the Knowledge-Base Application package does not change, so no bump
  (stays 1.1.1). Target OEP 1.0.60.
- **No new gates.** No approval, permission or classification gate and no time or turn limit was added.
- **Tests.** `tests/contract/kb-connection-errors.test.ts`: a closed loopback port (`service-refused`), a listener that
  never answers with a 300 ms injected limit (`service-timeout`, the field case), Stop vs. timeout, a `.invalid` name
  (`service-dns`), a certificate for 192.0.2.10 served on loopback (`service-certificate`), a changed pinned leaf
  (`service-pin-changed`), the Marketplace ticket step (not configured, signed out, unreachable), token-exchange
  refusals 401/403/421/501 and 503 with the server's text, a token-like text dropped, `/v1/me` 401/403, an unexpected
  file-system error (`service-failed`), the log lines, and `safeDetail`. `tests/contract/kb-marketplace.test.ts` now
  ignores the new location fields when it compares codes. `tests/e2e/kb-sources.test.ts`: a new Chromium test in zh-TW
  (1440 px) and en (390 px) for ⚙ placement above the top row at the right, 「未連線」, the stage 1 line and its button,
  the panel contents, refused and timeout messages with address and step, a language switch of the message, no
  horizontal scroll, and a seeded connection showing 「已連線 192.0.2.10」 with the create form; the two earlier tests
  now find the address field behind ⚙. With `OEP_KB_SERVER_SCREENSHOTS` set it saves the screenshots in
  `docs/validation/kb-server-settings/` (before shots taken from `main` with the same synthetic addresses).

## 2026-12-11 · Workflow run panel: default grant for Gateway assistants, Run and View, remembered values, optional week (owner decision, branch `t3/workflow-run-panel-fixes`, target 1.0.60)

**Field report.** The owner tested the installed company Workflow `engineering/sde-weekly-report-v2@1.0.0` from 能力 →
Workflow and reported five problems: (1) every Workflow should be usable by LLM Gateway agents without ticking
「允許此智能體在對話中執行工作流程」; (2) it looked as if only the agent "ex4-rpn Coding" could use the Workflow; (3) the
GitHub URL did not stay after 「儲存設定」; (4) 「報告週次」 is described as defaulting to the current week, but the run was
refused while it was empty; (5) an installed card says 「執行」 but opens on the settings.

**Root causes.**

1. The chat grant was opt-in: `WorkflowStore.grants` returned only `agent_capabilities` rows with `enabled=1`, so a newly
   installed Workflow was granted to nobody.
2. OEP has no rule that names an assistant. The only per-assistant gate is that opt-in grant. A Workflow enabled only on
   one assistant is listed to every other assistant's chat as "Installed Workflows not granted to this assistant", and
   the model pointed the owner at the one assistant that had it. Owner runs from the panel never needed the grant. (The
   owner's data was not inspected; this is the only code path that ties a Workflow to an assistant.)
3. 「儲存設定」 saved only the static `workflow_settings` fields. Run parameters lived only in the open panel and were lost
   when it closed; the status said only 「已儲存。」.
4. The built-in definition marks `week` `required: true`, while the company step (`weeklyWindow`) computes the current
   week when it is missing. `parseParameter` copied `required` without looking at `default` or the help text.
5. The card's single primary button opened the review layout, which starts with summary and settings.

**Decisions.**

- **Default grant.** An assistant on the LLM Gateway (no `agent_model_sources` row, or `gateway`) may run every installed
  Workflow in chat unless the owner turned it off for that assistant (an `enabled=0` row). Assistants on an external CLI
  model source, and the `external-*` helper rows, keep the explicit grant. Installation (approval), previews,
  side-effect approvals and 機密 rules are unchanged. The checkbox stays and starts checked, with a note that clearing
  it turns the Workflow off. Saving an assistant from agent settings writes `enabled=0` for installed Workflows it left
  unchecked, so the choice survives. A re-imported company definition now deletes its grant rows (it was `enabled=0`):
  after its new install it follows the default again. `grants` skips Workflows hidden by an inactive Share Platform
  installation or a discarded revision, and its limit rose from 50 to 200 (agent settings accept up to 200).
- **No assistant name.** The chat guidance adds that installed Workflows are available to every Gateway assistant and
  that the model must never say a Workflow requires another named assistant.
- **Remembered run parameters.** Kept per Workflow family in the viewer's browser (`localStorage`,
  `oep.workflowParameters.<family>`), saved on Run, Preview and 「儲存設定」, and used to prefill the next owner run (not
  chat offers). Never stored: names or labels that look like secrets (password, token, credential, key, cookie,
  session…), `file`/`folder`/`upload` values and `dry_run`, so a run always starts as 「只試跑」 unless the owner changes it.
  「儲存設定」 now says 「已儲存：<fields>」. Settings stay server-side and per Workflow as before.
- **Optional with a default.** A parameter is required only when it says so, has no `default` and its help does not
  document an empty value ("defaults to", "if/when left empty", 留空, 預設為…). Empty values are left out, so the
  Workflow's own default applies. For the company weekly reports OEP overrides `week` to optional and adds the help
  「留空時使用本週 / Defaults to the current week when left empty.」 at read time, instead of changing the installed
  definition (which would change its digest, revoke its install and break `companyWorkflowKind`).
- **Run and View.** An installed card shows 「執行」 and 「檢視」 with aria labels naming the Workflow; a draft keeps
  「檢閱草稿」. Run mode: run parameters, assistant, grant, a primary 「執行」, then settings under a closed 「設定」
  disclosure (or inline above the form with a note when required settings are missing). View mode: description,
  version and source, steps with their capability and effect, websites, settings with 「儲存設定」, revise and advanced,
  and a 「執行」 button that switches to run mode. Chat offers and drafts keep the single review layout.

**Rejected alternatives.**

- Granting every Workflow to every assistant, including external CLI ones: the owner asked for Gateway agents, and CLI
  helpers have their own permission model.
- A migration that inserts `enabled=1` rows for every installed Workflow: new installs would still be opt-in, and an
  owner's "off" could not be told apart from "never set".
- Moving 「GitHub 儲存庫」 into Workflow settings: the field belongs to each run (another repository is a normal run), and
  the company definition is fixed; remembering the last value gives the same convenience without changing it.
- Storing run parameters on the server: they are a per-viewer convenience; the server keeps only the settings the
  Workflow declares as static.
- Rewriting the built-in weekly v2 definition with `required: false`: it changes the digest, so the owner would have to
  install it again, and old installs would no longer be recognized as company Workflows.

**Tests.** `tests/contract/workflow-run-panel.test.ts` (optional fields, the company week override with a run that leaves
the week empty, a Gateway assistant keeping an unchecked Workflow off), `tests/contract/workflow-chat-availability.test.ts`
(default grant for Main and the turn tool; no default for an external helper; the "not granted" path now turns the
Workflow off explicitly — the expectation changed because the default changed), `tests/e2e/workflow-run-panel-browser.test.ts`
(Chromium, zh-TW and en; screenshots in `docs/validation/workflow-run-panel`).

## 2026-12-11 · Workflow run panel review fixes (branch `t3/workflow-run-panel-fixes`, target 1.0.60)

A review of the entry above found five problems. Each fix has a test that fails on the code before it.

- **New Gateway assistants started with every Workflow off.** The creation wizard and the project dialog sent
  `workflows: []`, and the save wrote `enabled=0` for every installed Workflow. Decision: the forms show a Gateway
  assistant every installed Workflow checked and an external CLI assistant none (`apps/web/src/workflow-grants.js`). The
  default follows a model source change until the owner changes the choice. A save now sends `workflowsShown`, the
  Workflows the form listed: only a listed Workflow left unchecked is saved as off, a Workflow installed after the form
  opened keeps the default, and an earlier "off" for a Workflow the form did not list is kept. Without `workflowsShown`
  (API callers) every installed Workflow counts as listed, as before. An edit that changes only the model source also
  sends the Workflow choice, because what "no row" means differs between Gateway and external assistants.
  `workflowsShown` without `workflows` is refused (400). Rejected: writing no "off" rows on creation at all (an owner who
  unticked a Workflow in the wizard would still get it), and a server-side "is new" flag (the form, not the server, knows
  what the owner saw).
- **Help text made required fields optional.** `documentsDefault` matched 留空 and "defaults to", so 「不可留空」,
  「無預設值」, "no default" and "fails when left blank" relaxed required runtime inputs, static settings and checkpoint
  fields. Decision: only a declared `default` makes a field optional; the help-text heuristic is removed. The company
  weekly reports keep their explicit `week` override. This replaces the "Optional with a default" rule above. Rejected: a
  narrower positive-phrase list with negation detection (still guesses meaning from free text in two languages).
- **Remembered run values could keep secrets.** Field exclusion now also covers `pat`, `access_key`, `secret_key`, the
  zh-TW labels 密碼, 金鑰, 密鑰, 權杖, 憑證, 認證, 驗證碼 and password-kind fields. A value that looks like a credential (a
  URL with userinfo, `ghp_`/`github_pat_`/`glpat-`/`xoxb-`/`xoxp-`/`sk-` tokens, AWS `AKIA` keys) is not stored, and is
  dropped when read back. Shared PCs: storage stays per browser profile with no session scope; the help page says so.
  No new gate was added.
- **Chat context showed the raw `required`.** The chat's authorized-Workflow metadata now reads fields through
  `workflowFields`, so the model sees the weekly report v2 `week` as optional like the panel.
- **Small items.** 「儲存設定」 lists fields with the interface language's separator (`ui.list-separator`). Telegram's
  weekly `week` help names its 本週 button instead of "left empty", because Telegram still asks for the week. The run
  panel browser test also checks 390 px.
- **Unserved web module.** The adapter serves web files from a fixed list in `apps/adapter/src/main.ts`; the new
  `workflow-grants.js` first broke page load because it was not listed. `tests/contract/web-static-files.test.ts` now
  checks that every module a web script imports is listed.

**Tests.** `tests/contract/workflow-run-panel.test.ts`, `tests/contract/workflow-chat-availability.test.ts`,
`tests/contract/web-static-files.test.ts`, `tests/e2e/workflow-run-panel-browser.test.ts`.

## 2026-12-11 · Built-in 業務訪談 (Sales interview) assistant instead of a Workflow (owner request, branch `t3/sales-interview-bot`)

**Context.** A colleague spent an hour asking the main agent for a Workflow that guides a salesperson through recording a
customer interview. Workflows are fixed pipelines: checkpoint forms appear only when the owner runs a Workflow on the web,
and `oep/extract-fields` reads only OCR output. The owner decided this is an OEP assistant (a long-lived specialist in the
agent list, reachable from Telegram) with a Skill. Target release 1.0.60.

**Decisions.**

- **Skill `sales-interview`** (`apps/adapter/default-skills/sales-interview/SKILL.md`), bundled as default set 7, off for
  every assistant (Main does not get it). Required fields Application, Budget, End customer, Decision, Time; captured when
  given Competitor, Customer/company, Contact, Date (today by default). Every reply shows 已有／還缺 and asks for one or two
  missing fields; 「不知道」 marks a field 待確認; values are copied literally; the record is shown and saved only after an
  explicit yes.
- **Field keys.** Reuse `salesFields`/`salesNoteFields`/`salesFieldLabels`; the new key `End customer` (終端客戶) is added
  to the labels and aliases and to a separate `salesInterviewFields` list. The photo Workflow's own field list is left
  unchanged, so Workflows approved on earlier releases keep their digest; photo cards simply have no End customer.
- **Saving: one narrow tool, `oep_sales_interview_save`**, not a Workflow. A built-in Workflow would need import, preview,
  approval and a per-assistant grant before the first save, which are the gates the owner said not to add. The tool writes
  a new card to the Sales 筆記 vault through `WorkflowService.saveKnowledgeCard` (the path the Telegram photo notes use),
  with a raw source note holding the record and the user's own text (no photos), basis `sales-interview` and origin
  `chat-interview` or `telegram-interview`. The user's yes in chat is the consent; no review step.
- **Who gets the tool.** Only the owner's own desktop (paired) and Telegram turns of an assistant whose Skills include
  `sales-interview`; never delegated, scheduled, plugin-event or sub-agent turns (also in `subagentExcludedTools`). It is
  not in a tool group: its schema is small and it is only offered where the Skill is enabled.
- **Template mechanism.** OEP had no assistant templates. The simplest one: `POST /api/agents { template, locale }` builds
  fixed settings (`apps/adapter/src/runs/agent-templates.ts`) and calls the normal create path; it reinstalls the bundled
  Skill if the owner removed it. The new-assistant form shows 「新增業務訪談助手」 / "Add a Sales interview assistant" as
  a one-click button. The assistant: Gateway, default model, reply language from the UI locale, only the
  `sales-interview` Skill, no web, delegation or orchestration. Telegram is bound later in its Channel tab as usual.
- **Workflow builder Skill** gains a short "Not a Workflow: conversations" paragraph pointing to this assistant or an
  assistant with its own Skill; refreshed only on the untouched copy (`oep-workflow-builder-conversation-v1`).
- **Tests in the regular gate.** `tests/e2e/sales-interview.test.ts` joins `npm run test:e2e:sales-notes`; it uses a
  scripted Gateway model that reads the whole conversation it is sent. `tests/contract/sales-interview.test.ts` runs in
  `npm test`. A standing live-acceptance item is in TASKS.

**Rejected alternatives.**

- A built-in Workflow run from chat: approval and grant gates before the first save; Workflow forms do not converse.
- A server-side check that the latest user message is a yes before saving: brittle across wording and languages and a new
  gate the owner did not ask for. The Skill requires the explicit yes; the decline path is covered by the e2e test.
- Adding End customer to the photo Workflow's fields: it changes the approved Workflow definition and its vision prompt.
- Enabling the Skill on Main: Main has many Skills and would have to pick the right one; a dedicated assistant keeps
  the Skill set minimal.

## 2026-12-11 · Chat message cards (owner request, release 1.0.60, branch `t3/chat-message-cards`)

**Decision.** The conversation view shows five kinds of card. Nothing in the stored message format changes; every card
is drawn from what the chat state already returns.

1. **Tool calls.** Only a Workflow run or preview (`oep_workflow_run`, `oep_workflow_preview`, or a tool with a
   `workflow` offer) keeps the bordered card. Every other tool call is a one-line `<details>` row (tool name without its
   `oep_` prefix, status, seconds) that opens on click to the same input and output as before. Before this, every tool
   call drew a card with 「進階 · 工具…」.
2. **Terminal cards with 「執行」.** A PowerShell (`powershell`, `pwsh`, `ps1`, `shell`, `console`) block, or a one-line
   `cmd`/`bat` block, gets 「執行」, which runs it through the agent terminal's folder path (`runTerminalFolder`): the
   project folder under its writer lock in a project conversation, Main's per-conversation work folder otherwise (DECISIONS
   2026-12-10). The click is the consent; there is no confirmation, permission or approval step. The existing refusals
   apply unchanged and are reported in the card: `refusedPowerShellScript` is `refusedTerminalCommand` on the script plus
   the existing one-level-down check (`refusedShellText`), split also at `;`. The 75-second limit, the reduced
   environment and redaction are unchanged. Output streams into the card through an in-memory registry
   (`runs/card-commands.ts`, routes `POST …/commands`, `GET …/commands/<run>`, `POST …/commands/<run>` `{action:'stop'}`);
   the page polls every 400 ms. Runs are not stored and a restart forgets them.
   - Not offered: read-only (archived) conversations, an agent task's or scheduled run's conversation (`agentTask` in the
     chat state; the route also refuses), delegated views (they draw no code cards) and Telegram (no web page).
   - **bash/sh blocks** show a terminal card without 「執行」 and the note "這是 bash 指令。「執行」只支援 PowerShell，請複製到
     Git Bash 執行。" Chosen as the simplest honest behaviour: OEP cannot tell reliably in the page whether a bash block is
     also valid PowerShell, and guessing would run something the reply did not mean.
   - The existing 「在終端機執行」 (paste into the project's interactive terminal) stays beside it in project
     conversations; its tests and users rely on it.
3. **Code cards** for md, html/htm/xml, yaml/yml, python/py, javascript/js/mjs/jsx, typescript/ts/tsx and json: header
   with language and file name (```` ```python app.py ````, `title="…"`, `lang:file`), Copy and Download, line numbers in a
   sticky column, no wrapping (horizontal scroll), collapsed above 30 lines with 「展開全部（共 N 行）」. Highlighting uses
   the vendored highlight.js 11.11.1 bundle of the project explorer (`/project-highlight.js`) and its colours, lazily when a
   block comes into view, once per text (cached, at most 400 blocks). Its HTML is parsed in an inert `<template>` and only
   text and `span.hljs-*` are copied; HTML in a block is never rendered.
4. **Image and PDF previews** from routes the page already uses: an attachment's `…/attachments/<id>/preview` (image) and
   `…/attachments/<id>` (PDF bytes), and a helper's `…/external-files/<run>/<n>`. No new file route. An image opens larger
   in a `<dialog>`; a PDF shows its first page drawn with pdfjs (`renderPDFThumbnail`) and opens the existing preview.
   Turns do not record their attachment IDs, so an attachment is shown under the first owner message sent after its
   upload time (files older than the first shown message of a truncated transcript are left out).
5. **User card.** The owner's messages keep their actions and get a bordered bubble (`.user-card`).

**Rejected alternatives.**

- A confirmation dialog before 「執行」: the owner said the click is the consent.
- Streaming through the chat's server-sent events: polling one small JSON view keeps the change inside the new routes.
- Running bash blocks through Git Bash from the card, or guessing that a bash block is valid PowerShell (see 2).
- A sandboxed HTML preview in code cards: not required, and showing source only cannot run anything.
- Storing attachment IDs on turns to place previews exactly: it changes the stored format, which the owner ruled out.

## 2026-12-11 · Chat message cards: review fixes (Gemini review of `t3/chat-message-cards`)

**Decisions.**

1. **One unattended marker, set at creation.** Every conversation `AgentTaskRunner` opens (a scheduled instruction run,
   an instruction or Workflow plugin event, any agent task) gets a row in `agent_task_conversations` right after
   `ChatService.create` stores it and before the page can see it (`markUnattendedConversation`). An instruction run
   stores an empty `workflow_id`; a Workflow task fills it in (`beginAgentTaskConversation` now upserts).
   `unattendedConversation(id)` drives both the page (`agentTask: true` hides 「執行」) and the route (409
   `terminal-command-unavailable`). `agentTaskConversation` now returns only Workflow rows, so instruction conversations
   do not show a Workflow input. Before this, scheduled and instruction plugin-event conversations had no row, showed
   「執行」 and the route ran the command, although plugin events carry untrusted event data.
   - Rejected: a new table or a new `origin` value on sessions (needs a migration and touches permissions); patching the
     two paths separately (a third unattended path would be missed again).
   - Not covered: helper and subagent child conversations (`origin: 'delegation'`). They are not agent tasks; whether
     they should offer 「執行」 is an open question for the owner.
2. **External content warning, no gate.** A terminal card with 「執行」 in a reply whose turn read external content shows
   a warning-toned note (`.shell-command-notice`, role `note`): 「這段指令出自讀取外部內容的回覆，執行前請確認內容」 / "This
   command comes from a reply that read external content. Check it before running." No dialog: the owner forbids new
   approval steps. A turn counts (`apps/web/src/external-turns.js`) when it called any tool other than
   `oep_list_specialists`, `oep_file_write` or `oep_workbook_write`, had files attached, or was answered by a helper
   (`run.external`); a reply OEP cannot place in a turn counts too. Conservative by design: most tool-using replies
   show it. Rejected: a per-tool allow-list of "external" tools (misses new tools and MCP tools).
3. **Project card runs use the interactive terminal's folder check.** `runProjectCardCommand` calls
   `terminalDirectory(agent, revision)` (revision, folder identity, grant) before queueing and again under the writer
   lock, and runs in the path it returns. A swapped junction or a revoked grant fails closed.
4. **Registry limits.** `CardCommands.prune` sweeps finished runs of every conversation (older than an hour), then the
   conversation's oldest past 20, then the oldest anywhere past the global limits: 200 runs kept, 16 running, 8 MB
   output held. A start past 16 running or 200 kept is refused with 429 `terminal-input-busy`.
5. **Small fixes.** `codeLanguage` reads the language before `:` (```` ```yaml:config.yml ````). A card shows the request
   error after 5 failed progress requests in a row (the count resets on success) and says "stopped/ended without an
   exit code" instead of an empty "Exit code". On conversation removal, card runs end before Main's work folder is
   removed. Image previews evicted from the cache revoke their object URLs, evicting previews no longer on the page first.

**Tests.** `tests/contract/scheduled-tasks.test.ts` (unattended marker for both paths, fails on the old runner);
`tests/contract/card-commands.test.ts` (junction swap and revoked grant while waiting for the lock fail closed, fails on
the old path use; global pruning and limits); `tests/contract/chat-cards-web.test.ts` (external turns, `lang:file`,
status text, polling error, object URL revocation); `tests/e2e/chat-cards-browser.test.ts` (the note in zh-TW and en,
a `yaml:deploy.yml` card).
